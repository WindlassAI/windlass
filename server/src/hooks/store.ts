/**
 * A user's webhooks (contract/hooks.ts), kept by their `user` actor as API tokens are (api-tokens.ts).
 *
 * A webhook's address ends in `<uid>.<secret>`: the secret is 32 random bytes (base64url), and the user's id is in
 * front of it so that whichever server takes the delivery knows which `user` actor to ask, without a directory of
 * every webhook. Only that actor can say whether the address is good: it keeps the SHA-256 of that part and never
 * the address, so whoever reads its storage cannot post to one. The address is shown once, when the webhook is
 * made, and works until the webhook is revoked, which deletes its row.
 *
 * A signing secret is kept sealed for this user and this webhook, beside who signs with it (`signer`): a delivery's
 * signature is checked with the secret itself, so a digest would not do. A webhook gets a Windlass secret unless its
 * owner gives a sender's own (Sentry, PagerDuty) or asks for none; an unsigned webhook's deliveries file drafts.
 * Each good signature is remembered for as long as it could pass (`hook_seen`), so the same delivery sent again is
 * not taken twice.
 */

import { createHash, randomBytes } from "node:crypto";
import type { RawAccess } from "rivetkit/db";
import {
	type CreateHookInput,
	type GithubId,
	type Hook,
	type HookPreset,
	HOOK_SIGNERS,
	type HookSigner,
	HOST_IDS,
	type HostId,
	type ItemMode,
	MAX_HOOK_NAME_CHARS,
	MAX_HOOKS,
} from "../contract.js";
import { isBranchName } from "../github/git.js";
import { isGithubId } from "../github/ids.js";
import { MINUTE_MS } from "../http-limits.js";
import { openSecret, sealSecret } from "../repo-secrets.js";
import { serverSealer } from "../signin/seal.js";
import { checkSignature, type SignatureResult } from "./signature.js";

const HOOK_TABLES = [
	`CREATE TABLE IF NOT EXISTS hook (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		repository TEXT NOT NULL,
		branch TEXT NOT NULL,
		mode TEXT NOT NULL,
		digest TEXT NOT NULL UNIQUE,
		signing TEXT,
		signer TEXT,
		created_at INTEGER NOT NULL,
		used_at INTEGER,
		window_count INTEGER NOT NULL DEFAULT 0,
		problem TEXT
	)`,
	// A delivery taken and not filed yet: the task it makes, and which filing of its alert it is (`base` + `generation`).
	`CREATE TABLE IF NOT EXISTS hook_delivery (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		hook TEXT NOT NULL,
		alert TEXT NOT NULL,
		base TEXT NOT NULL UNIQUE,
		generation INTEGER NOT NULL,
		preset TEXT NOT NULL,
		task TEXT NOT NULL,
		at INTEGER NOT NULL,
		due_at INTEGER NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		start INTEGER NOT NULL DEFAULT 0
	)`,
	// Repeats of an alert whose item is still open: how many, and when the item was last told.
	"CREATE TABLE IF NOT EXISTS hook_repeat (base TEXT PRIMARY KEY, item TEXT NOT NULL, times INTEGER NOT NULL, noted_at INTEGER NOT NULL)",
	// The good signatures of deliveries taken, until they could no longer pass: the same delivery again is not taken.
	"CREATE TABLE IF NOT EXISTS hook_seen (hook TEXT NOT NULL, digest TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (hook, digest))",
];

/** Makes the tables, and adds the columns later versions added to tables an older version made. */
export async function prepareHookTables(db: Pick<RawAccess, "execute">): Promise<void> {
	for (const table of HOOK_TABLES) await db.execute(table);
	const has = async (table: string, column: string) =>
		(await db.execute<{ name: string }>(`PRAGMA table_info(${table})`)).some(row => row.name === column);
	if (!(await has("hook", "signer"))) {
		await db.execute("ALTER TABLE hook ADD COLUMN signer TEXT");
		// Before there was a choice, every secret was Windlass's own.
		await db.execute("UPDATE hook SET signer = 'windlass' WHERE signing IS NOT NULL");
	}
	// A delivery taken before this was known is filed as a draft.
	if (!(await has("hook_delivery", "start")))
		await db.execute("ALTER TABLE hook_delivery ADD COLUMN start INTEGER NOT NULL DEFAULT 0");
}

/** A user id as the platform makes them (signin/material.ts): letters, digits, `_` and `-`. */
const UID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const SIGNING_PREFIX = "whsec_";
/** What a signing secret is sealed under, where a repository secret names its repository. */
const SEAL_SCOPE = "inbound-webhook";

export class HookProblem extends Error {
	constructor(
		readonly code: "bad_input" | "too_many_hooks" | "hook_not_found",
		message: string,
	) {
		super(message);
	}
}

const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** The user the last part of a webhook's address names, and its digest; null for anything not shaped as one. Says nothing of whether it is good. */
export function hookOwner(part: unknown): { uid: string; digest: string } | null {
	if (typeof part !== "string") return null;
	const dot = part.indexOf(".");
	const uid = part.slice(0, dot);
	if (dot < 0 || !UID.test(uid) || !SECRET.test(part.slice(dot + 1))) return null;
	return { uid, digest: digestOf(part) };
}

export interface HookRepository {
	provider: HostId;
	id: GithubId;
	owner: string;
	name: string;
}

type Row = {
	id: string;
	name: string;
	repository: string;
	branch: string;
	mode: string;
	signing: string | null;
	signer: string | null;
	created_at: number;
	used_at: number | null;
	problem: string | null;
};
const COLUMNS = "id, name, repository, branch, mode, signing, signer, created_at, used_at, problem";

/** A webhook as its owner's actor reads it: what the contract shows, and its sealed signing secret. */
export type StoredHook = Hook & { sealed: string | null };

function hookOf(row: Row): StoredHook {
	return {
		id: row.id,
		name: row.name,
		repository: JSON.parse(row.repository) as HookRepository,
		branch: row.branch,
		mode: row.mode as ItemMode,
		signing: row.signing === null ? null : ((row.signer ?? "windlass") as HookSigner),
		createdAt: row.created_at,
		usedAt: row.used_at,
		problem: row.problem,
		sealed: row.signing,
	};
}

/** What the contract shows of a webhook: never its sealed secret. */
const shown = ({ sealed: _sealed, ...hook }: StoredHook): Hook => hook;

export async function listHooks(db: RawAccess): Promise<Hook[]> {
	const rows = await db.execute<Row>(`SELECT ${COLUMNS} FROM hook ORDER BY created_at DESC, id`);
	return rows.map(row => shown(hookOf(row)));
}

export async function readHook(db: RawAccess, id: string): Promise<StoredHook | null> {
	const [row] = await db.execute<Row>(`SELECT ${COLUMNS} FROM hook WHERE id = ?`, id);
	return row ? hookOf(row) : null;
}

/** How a webhook is to be signed: by whom, and the sender's own secret where the sender makes it. */
export type HookSigning =
	| { signer: "windlass"; secret?: undefined }
	| { signer: "sentry" | "pagerduty"; secret: string };

/** A signing choice as given, checked; null for `none`, where `allowNone`. */
export function cleanSigning(signing: unknown, secret: unknown, allowNone: boolean): HookSigning | null {
	const bad = (message: string) => new HookProblem("bad_input", message);
	const signer = signing ?? "windlass";
	if (signer === "none" && allowNone) return null;
	if (!HOOK_SIGNERS.includes(signer as HookSigner))
		throw bad(
			allowNone
				? "Choose who signs the webhook's deliveries: windlass, sentry, pagerduty, or none."
				: "Choose who signs the webhook's deliveries: windlass, sentry or pagerduty.",
		);
	if (signer === "windlass") {
		if (secret !== undefined && secret !== null && secret !== "")
			throw bad("Windlass makes this webhook's signing secret. Leave the secret out.");
		return { signer };
	}
	const given = typeof secret === "string" ? secret.trim() : "";
	const sender =
		signer === "sentry" ? "the client secret of your Sentry integration" : "your PagerDuty subscription's secret";
	if (!/^[\x21-\x7e]{16,256}$/.test(given)) throw bad(`Paste ${sender}: 16 to 256 characters, without spaces.`);
	return { signer: signer as "sentry" | "pagerduty", secret: given };
}

/** What `createHook` was asked for, checked as far as its text goes: the repository is checked by its host. */
export function cleanHookInput(input: unknown): {
	name: string;
	repository: { provider: HostId; id: GithubId };
	branch: string;
	mode: ItemMode;
	signing: HookSigning | null;
} {
	const given = (typeof input === "object" && input !== null ? input : {}) as Partial<
		Record<keyof CreateHookInput, unknown>
	>;
	const bad = (message: string) => new HookProblem("bad_input", message);
	const name = typeof given.name === "string" ? given.name.replace(/\s+/g, " ").trim() : "";
	// The name is quoted in the item's log and in what the agent is told of the text's source.
	if (name === "" || name.length > MAX_HOOK_NAME_CHARS || /[“”\p{Cc}\p{Cf}]/u.test(name))
		throw bad(`Name the webhook, in at most ${MAX_HOOK_NAME_CHARS} characters and without quotation marks.`);
	const repository = (typeof given.repository === "object" && given.repository !== null ? given.repository : {}) as {
		provider?: unknown;
		id?: unknown;
	};
	const provider = repository.provider ?? "github";
	if (!HOST_IDS.includes(provider as HostId) || !isGithubId(repository.id))
		throw bad("Choose one of your repositories for the webhook.");
	const branch = given.branch === undefined || given.branch === null ? "" : given.branch;
	if (typeof branch !== "string" || (branch !== "" && !isBranchName(branch)))
		throw bad("Choose one of the repository's branches, or leave the branch out for its default branch.");
	const mode = given.mode ?? "single";
	if (mode !== "single" && mode !== "orchestrate") throw bad("Choose Quick or Plan first for the webhook's items.");
	return {
		name,
		repository: { provider: provider as HostId, id: repository.id },
		branch,
		mode,
		signing: cleanSigning(given.signing, given.secret, true),
	};
}

/** The secret to keep for a signing choice, and the one to show its owner once (a Windlass secret only). */
function secretFor(signing: HookSigning | null): { kept: string | null; shown: string | null } {
	if (signing === null) return { kept: null, shown: null };
	if (signing.signer !== "windlass") return { kept: signing.secret, shown: null };
	const made = SIGNING_PREFIX + randomBytes(32).toString("base64url");
	return { kept: made, shown: made };
}

/**
 * Makes a webhook for `uid`. The row goes in by one statement that counts the user's webhooks in the same step, so
 * webhooks made at the same moment cannot pass MAX_HOOKS together. `address` is the last part of its URL.
 */
export async function createHook(
	db: RawAccess,
	uid: string,
	input: { name: string; repository: HookRepository; branch: string; mode: ItemMode; signing: HookSigning | null },
	now: number,
): Promise<{ hook: Hook; address: string; signingSecret: string | null }> {
	const id = `hook_${randomBytes(8).toString("hex")}`;
	const address = `${uid}.${randomBytes(32).toString("base64url")}`;
	const secret = secretFor(input.signing);
	await db.execute(
		`INSERT INTO hook (id, name, repository, branch, mode, digest, signing, signer, created_at)
		SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM hook) < ?`,
		id,
		input.name,
		JSON.stringify(input.repository),
		input.branch,
		input.mode,
		digestOf(address),
		secret.kept === null ? null : sealSecret(serverSealer(), uid, SEAL_SCOPE, id, secret.kept),
		input.signing?.signer ?? null,
		now,
		MAX_HOOKS,
	);
	const hook = await readHook(db, id);
	if (!hook)
		throw new HookProblem("too_many_hooks", `You have ${MAX_HOOKS} webhooks, which is the most. Revoke one first.`);
	return { hook: shown(hook), address, signingSecret: secret.shown };
}

/** Gives a webhook a new way of signing. Deliveries signed the old way are refused from now on. */
export async function setHookSigning(
	db: RawAccess,
	uid: string,
	id: unknown,
	signing: HookSigning,
): Promise<{ hook: Hook; signingSecret: string | null }> {
	const before = typeof id === "string" ? await readHook(db, id) : null;
	if (!before) throw new HookProblem("hook_not_found", "That webhook does not exist.");
	const secret = secretFor(signing);
	await db.execute(
		"UPDATE hook SET signing = ?, signer = ? WHERE id = ?",
		sealSecret(serverSealer(), uid, SEAL_SCOPE, before.id, secret.kept!),
		signing.signer,
		before.id,
	);
	await db.execute("DELETE FROM hook_seen WHERE hook = ?", before.id);
	return { hook: shown((await readHook(db, before.id))!), signingSecret: secret.shown };
}

/** Revokes a webhook, with the deliveries it took and has not filed. */
export async function revokeHook(db: RawAccess, id: unknown): Promise<void> {
	if (typeof id !== "string") return;
	await db.execute("DELETE FROM hook WHERE id = ?", id);
	await db.execute("DELETE FROM hook_delivery WHERE hook = ?", id);
	await db.execute("DELETE FROM hook_seen WHERE hook = ?", id);
}

/** Every webhook of the user, as sign-out everywhere revokes them with the API tokens. */
export async function revokeAllHooks(db: Pick<RawAccess, "execute">): Promise<void> {
	await db.execute("DELETE FROM hook");
	await db.execute("DELETE FROM hook_delivery");
	await db.execute("DELETE FROM hook_seen");
}

/** Finds the webhook of an address and charges the delivery to its minute, in one write on the owning actor. */
export async function useHook(
	db: RawAccess,
	digest: string,
	now: number,
	limit: number,
): Promise<StoredHook | "limited" | "invalid"> {
	const minute = Math.floor(now / MINUTE_MS) * MINUTE_MS;
	const rows = await db.execute<Row>(
		`UPDATE hook SET used_at = ?,
		window_count = CASE WHEN used_at = ? THEN window_count + 1 ELSE 1 END
		WHERE digest = ? AND (used_at IS NOT ? OR window_count < ?) RETURNING ${COLUMNS}`,
		minute,
		minute,
		digest,
		minute,
		limit,
	);
	if (rows[0]) return hookOf(rows[0]);
	const known = await db.execute("SELECT id FROM hook WHERE digest = ?", digest);
	return known.length ? "limited" : "invalid";
}

/** Whether the delivery is signed as the webhook's signer signs, under its secret (hooks/signature.ts). */
export function checkHookSignature(
	uid: string,
	hook: StoredHook & { signing: HookSigner; sealed: string },
	body: Buffer,
	header: (name: string) => string | null,
	now: number,
): SignatureResult {
	const secret = openSecret(serverSealer(), uid, SEAL_SCOPE, hook.id, hook.sealed);
	return checkSignature(hook.signing, secret, body, header, now);
}

/**
 * Remembers a good signature until `until`, and says whether it is new: false when the same delivery was taken
 * before. Signatures no longer of use are dropped first.
 */
export async function firstSeen(db: RawAccess, hook: string, digest: string, now: number, until: number) {
	await db.execute("DELETE FROM hook_seen WHERE until < ?", now);
	const rows = await db.execute(
		"INSERT INTO hook_seen (hook, digest, until) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING digest",
		hook,
		digest,
		until,
	);
	return rows.length > 0;
}

/** Forgets a signature, for a delivery that was refused after it was remembered: sent again, it is taken. */
export async function forgetSeen(db: RawAccess, hook: string, digest: string): Promise<void> {
	await db.execute("DELETE FROM hook_seen WHERE hook = ? AND digest = ?", hook, digest);
}

/** A delivery taken and waiting to be filed. */
export interface PendingDelivery {
	id: number;
	hook: string;
	/** The alert's key within the webhook, and `base`: the key its filings share, before their generation. */
	alert: string;
	base: string;
	generation: number;
	preset: HookPreset;
	task: { title: string; body: string; acceptance: string[] };
	attempts: number;
	/** Whether its item starts at once: the delivery was signed. An unsigned one files a draft. */
	start: boolean;
}

type DeliveryRow = Omit<PendingDelivery, "task" | "start"> & { task: string; start: number };

export async function dueDeliveries(db: RawAccess, now: number): Promise<PendingDelivery[]> {
	const rows = await db.execute<DeliveryRow>(
		"SELECT id, hook, alert, base, generation, preset, task, attempts, start FROM hook_delivery WHERE due_at <= ? ORDER BY id",
		now,
	);
	return rows.map(row => ({ ...row, task: JSON.parse(row.task) as PendingDelivery["task"], start: row.start === 1 }));
}

/**
 * Counts a repeat of an alert whose item is open, and says whether the item is told now: at once for the first
 * repeat, then at most once in `everyMs`. `times` is how often it repeated since that item was filed.
 */
export async function countRepeat(
	db: RawAccess,
	base: string,
	item: string,
	now: number,
	everyMs: number,
): Promise<{ times: number; tell: boolean }> {
	const [row] = await db.execute<{ times: number; noted_at: number }>(
		`INSERT INTO hook_repeat (base, item, times, noted_at) VALUES (?, ?, 1, 0)
		ON CONFLICT (base) DO UPDATE SET
			times = CASE WHEN item = excluded.item THEN times + 1 ELSE 1 END,
			noted_at = CASE WHEN item = excluded.item THEN noted_at ELSE 0 END,
			item = excluded.item
		RETURNING times, noted_at`,
		base,
		item,
	);
	if (!row || now - row.noted_at < everyMs) return { times: row?.times ?? 1, tell: false };
	await db.execute("UPDATE hook_repeat SET noted_at = ? WHERE base = ?", now, base);
	return { times: row.times, tell: true };
}
