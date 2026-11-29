import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { RawAccess } from "rivetkit/db";
import { readRepoAddress } from "./codehost/ref.js";
import { config } from "./config.js";
import { MAX_TITLE_CHARS, type CreatedItemHook, type ItemHook, type ItemHookInput } from "./contract.js";
import { isBranchName } from "./github/git.js";
import { hookDigest } from "./item-hook-payload.js";
import { openSecret, sealSecret } from "./repo-secrets.js";
import { serverSealer } from "./signin/seal.js";

export const ITEM_HOOK_TABLE = `CREATE TABLE IF NOT EXISTS item_hook (
	id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, settings TEXT NOT NULL, signing_key TEXT,
	minute INTEGER, uses INTEGER NOT NULL DEFAULT 0)`;
const MAX_HOOKS = 20;

export class HookProblem extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

type HookSettings = Omit<ItemHook, "id" | "createdAt">;

export function cleanHook(input: ItemHookInput): HookSettings {
	const name = typeof input?.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
	const repository = readRepoAddress(input?.repository);
	const branch = input?.branch ?? "";
	if (
		!name ||
		name.length > MAX_TITLE_CHARS ||
		!repository ||
		(branch !== "" && !isBranchName(branch)) ||
		(input.mode !== "single" && input.mode !== "orchestrate") ||
		(input.signed !== undefined && typeof input.signed !== "boolean")
	)
		throw new HookProblem("bad_input", "Choose a hook name, repository, valid base branch and filing mode.");
	if (input.mode === "orchestrate" && process.env.WLP_FACTORY_ORCHESTRATE === "0")
		throw new HookProblem("bad_input", "Plan first is off. Choose Quick.");
	return { name, repository, branch, mode: input.mode, signed: input.signed === true };
}

export function hookOwner(path: string) {
	const match = /^\/hooks\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.([A-Za-z0-9_-]{43})$/.exec(path);
	return match && { uid: match[1]!, digest: hookDigest(match[0]) };
}

export async function mintHook(
	db: Pick<RawAccess, "execute">,
	uid: string,
	settings: HookSettings,
): Promise<CreatedItemHook> {
	const id = randomBytes(16).toString("hex");
	const hook = { ...settings, id, createdAt: Date.now() };
	const path = "/hooks/" + uid + "." + randomBytes(32).toString("base64url");
	const signingSecret = settings.signed ? randomBytes(32).toString("base64url") : undefined;
	const key = signingSecret && sealSecret(serverSealer(), uid, "item-hook", id, signingSecret);
	const url = new URL(path, process.env.WLP_PUBLIC_URL || `http://localhost:${config.httpPort}`).href;
	const rows = await db.execute(
		"INSERT INTO item_hook(id,digest,settings,signing_key) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM item_hook) < ? RETURNING id",
		id,
		hookDigest(path),
		JSON.stringify(hook),
		key ?? null,
		MAX_HOOKS,
	);
	if (!rows.length) throw new HookProblem("too_many_hooks", `You have ${MAX_HOOKS} hooks. Revoke one first.`);
	return { hook, url, ...(signingSecret && { signingSecret }) };
}

export async function listHooks(db: RawAccess): Promise<ItemHook[]> {
	const rows = await db.execute<{ settings: string }>("SELECT settings FROM item_hook ORDER BY rowid DESC");
	return rows.map(row => JSON.parse(row.settings));
}

export async function admitHook(db: RawAccess, uid: string, digest: string, raw: Buffer, signature: string | null) {
	const minute = Math.floor(Date.now() / 60_000);
	const [row] = await db.execute<{ id: string; settings: string; signing_key: string | null }>(
		`UPDATE item_hook SET uses=CASE WHEN minute=? THEN uses+1 ELSE 1 END, minute=?
		WHERE digest=? AND (minute IS NOT ? OR uses<?) RETURNING id,settings,signing_key`,
		minute,
		minute,
		digest,
		minute,
		config.httpLimits.apiToken,
	);
	if (!row) return (await db.execute("SELECT 1 FROM item_hook WHERE digest=?", digest)).length ? "limited" : "invalid";
	if (row.signing_key) {
		if (!signature || !/^sha256=[a-fA-F0-9]{64}$/.test(signature)) return "invalid";
		const secret = openSecret(serverSealer(), uid, "item-hook", row.id, row.signing_key);
		const expected = createHmac("sha256", secret).update(raw).digest();
		if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"))) return "invalid";
	}
	return JSON.parse(row.settings) as ItemHook;
}
