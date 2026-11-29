/**
 * A user's webhooks (contract/hooks.ts), kept by their `user` actor as API tokens are (api-tokens.ts).
 *
 * A webhook's address ends in `<uid>.<secret>`: the secret is 32 random bytes (base64url), and the user's id is in
 * front of it so that whichever server takes the delivery knows which `user` actor to ask, without a directory of
 * every webhook. Only that actor can say whether the address is good: it keeps the SHA-256 of that part and never
 * the address, so whoever reads its storage cannot post to one. The address is shown once, when the webhook is
 * made, and works until the webhook is revoked, which deletes its row.
 *
 * A signing secret, where the webhook has one, is kept sealed for this user and this webhook: a delivery's
 * signature is checked with the secret itself, so a digest would not do.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { RawAccess } from "rivetkit/db";
import {
	type CreateHookInput,
	type GithubId,
	type Hook,
	type HookPreset,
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

export const HOOK_TABLES = [
	`CREATE TABLE IF NOT EXISTS hook (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		repository TEXT NOT NULL,
		branch TEXT NOT NULL,
		mode TEXT NOT NULL,
		digest TEXT NOT NULL UNIQUE,
		signing TEXT,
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
		attempts INTEGER NOT NULL DEFAULT 0
	)`,
	// Repeats of an alert whose item is still open: how many, and when the item was last told.
	"CREATE TABLE IF NOT EXISTS hook_repeat (base TEXT PRIMARY KEY, item TEXT NOT NULL, times INTEGER NOT NULL, noted_at INTEGER NOT NULL)",
];

/** A user id as the platform makes them (signin/material.ts): letters, digits, `_` and `-`. */
const UID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const SIGNING_PREFIX = "whsec_";
/** What a signing secret is sealed under, where a repository secret names its repository. */
const SEAL_SCOPE = "inbound-webhook";

export class HookProblem extends Error {
	constructor(
		readonly code: "bad_input" | "too_many_hooks",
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
	created_at: number;
	used_at: number | null;
	problem: string | null;
};
const COLUMNS = "id, name, repository, branch, mode, signing, created_at, used_at, problem";

/** A webhook as its owner's actor reads it: what the contract shows, and its sealed signing secret. */
export type StoredHook = Hook & { signing: string | null };

function hookOf(row: Row): StoredHook {
	return {
		id: row.id,
		name: row.name,
		repository: JSON.parse(row.repository) as HookRepository,
		branch: row.branch,
		mode: row.mode as ItemMode,
		signed: row.signing !== null,
		createdAt: row.created_at,
		usedAt: row.used_at,
		problem: row.problem,
		signing: row.signing,
	};
}

/** What the contract shows of a webhook: never its sealed secret. */
const shown = ({ signing: _signing, ...hook }: StoredHook): Hook => hook;

export async function listHooks(db: RawAccess): Promise<Hook[]> {
	const rows = await db.execute<Row>(`SELECT ${COLUMNS} FROM hook ORDER BY created_at DESC, id`);
	return rows.map(row => shown(hookOf(row)));
}

export async function readHook(db: RawAccess, id: string): Promise<StoredHook | null> {
	const [row] = await db.execute<Row>(`SELECT ${COLUMNS} FROM hook WHERE id = ?`, id);
	return row ? hookOf(row) : null;
}

/** What `createHook` was asked for, checked as far as its text goes: the repository is checked by its host. */
export function cleanHookInput(input: unknown): {
	name: string;
	repository: { provider: HostId; id: GithubId };
	branch: string;
	mode: ItemMode;
	signed: boolean;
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
	if (given.signed !== undefined && given.signed !== null && typeof given.signed !== "boolean")
		throw bad("Say yes or no to signing the webhook's deliveries.");
	return {
		name,
		repository: { provider: provider as HostId, id: repository.id },
		branch,
		mode,
		signed: !!given.signed,
	};
}

/**
 * Makes a webhook for `uid`. The row goes in by one statement that counts the user's webhooks in the same step, so
 * webhooks made at the same moment cannot pass MAX_HOOKS together. `address` is the last part of its URL.
 */
export async function createHook(
	db: RawAccess,
	uid: string,
	input: { name: string; repository: HookRepository; branch: string; mode: ItemMode; signed: boolean },
	now: number,
): Promise<{ hook: Hook; address: string; signingSecret: string | null }> {
	const id = `hook_${randomBytes(8).toString("hex")}`;
	const address = `${uid}.${randomBytes(32).toString("base64url")}`;
	const signingSecret = input.signed ? SIGNING_PREFIX + randomBytes(32).toString("base64url") : null;
	await db.execute(
		`INSERT INTO hook (id, name, repository, branch, mode, digest, signing, created_at)
		SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM hook) < ?`,
		id,
		input.name,
		JSON.stringify(input.repository),
		input.branch,
		input.mode,
		digestOf(address),
		signingSecret === null ? null : sealSecret(serverSealer(), uid, SEAL_SCOPE, id, signingSecret),
		now,
		MAX_HOOKS,
	);
	const hook = await readHook(db, id);
	if (!hook)
		throw new HookProblem("too_many_hooks", `You have ${MAX_HOOKS} webhooks, which is the most. Revoke one first.`);
	return { hook: shown(hook), address, signingSecret };
}

/** Revokes a webhook, with the deliveries it took and has not filed. */
export async function revokeHook(db: RawAccess, id: unknown): Promise<void> {
	if (typeof id !== "string") return;
	await db.execute("DELETE FROM hook WHERE id = ?", id);
	await db.execute("DELETE FROM hook_delivery WHERE hook = ?", id);
}

/** Every webhook of the user, as sign-out everywhere revokes them with the API tokens. */
export async function revokeAllHooks(db: Pick<RawAccess, "execute">): Promise<void> {
	await db.execute("DELETE FROM hook");
	await db.execute("DELETE FROM hook_delivery");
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

/** Whether `header` (`sha256=<hex>`) is the HMAC-SHA256 of the raw body under the webhook's signing secret. */
export function signatureMatches(uid: string, hook: StoredHook, body: Buffer, header: string | null): boolean {
	if (hook.signing === null) return true;
	const given = /^sha256=([a-f0-9]{64})$/i.exec(header?.trim() ?? "")?.[1];
	if (!given) return false;
	const secret = openSecret(serverSealer(), uid, SEAL_SCOPE, hook.id, hook.signing);
	return timingSafeEqual(Buffer.from(given, "hex"), createHmac("sha256", secret).update(body).digest());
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
}

type DeliveryRow = Omit<PendingDelivery, "task"> & { task: string };

export async function dueDeliveries(db: RawAccess, now: number): Promise<PendingDelivery[]> {
	const rows = await db.execute<DeliveryRow>(
		"SELECT id, hook, alert, base, generation, preset, task, attempts FROM hook_delivery WHERE due_at <= ? ORDER BY id",
		now,
	);
	return rows.map(row => ({ ...row, task: JSON.parse(row.task) as PendingDelivery["task"] }));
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
