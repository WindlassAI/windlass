/**
 * The `restore` create input of the actors that only exist with a create grant (`agentSession`, `workItem`, `machine`):
 * the import creates each with its original key and its singleton row (a session's `meta`, an item's `item`, the
 * `machine` row), and nothing else of normal creation runs: no effects, no Jira activation, no expiry, no reservation.
 * The same `onCreate` writes the import hold, so the actor wakes held. Its other rows come through the import actions.
 *
 * An actor whose restore was refused (bad grant, a row for another key) is left without its singleton row, and removes
 * itself on wake as any actor created without a grant does.
 */
import type { RawAccess } from "rivetkit/db";
import { IMPORT_SUBJECT } from "../auth.js";
import type { ExportRow } from "../export/actor-tables.js";
import { type ActorClient, createGrant, grantIsValid, isDuplicateKey } from "../actors/internal.js";
import { issueServiceToken } from "../tokens.js";
import { isRecord } from "../util.js";
import { EXPORT_ID, writeHold } from "./hold.js";
import { insertRows } from "./rows.js";

export type RestoreInput = {
	/** `createGrant(kind, key)`, as for an ordinary creation. */
	grant: string;
	/** `row` is the singleton row of a type that only exists with a grant; the others are only held. */
	restore: { exportId: string; row?: ExportRow };
};

export function isRestoreInput(input: unknown): input is RestoreInput {
	return isRecord(input) && "restore" in input;
}

/**
 * Writes the singleton row and the hold in one transaction, after `check` accepted the row (and possibly rewrote it).
 * Answers whether the actor was restored.
 */
export async function restoreSingleton(
	c: { db: RawAccess; log?: { warn(entry: object): void } },
	kind: string,
	table: string,
	input: RestoreInput,
	check: (row: ExportRow) => ExportRow | null,
): Promise<boolean> {
	const { exportId, row } = input.restore ?? {};
	const accepted = typeof exportId === "string" && EXPORT_ID.test(exportId) && isRecord(row) ? check(row) : null;
	if (!accepted) {
		console.warn(`[wlp] import.restore_refused kind=${kind} table=${table}`);
		return false;
	}
	await c.db.transaction(async tx => {
		await insertRows(tx, table, [accepted]);
		await writeHold(tx, exportId);
	});
	return true;
}

/** A row whose JSON `column` parses to an object; null otherwise. */
export function jsonColumn(row: ExportRow, column: string): Record<string, unknown> | null {
	const value = row[column];
	if (typeof value !== "string") return null;
	try {
		const parsed: unknown = JSON.parse(value);
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

export const RESTORED_KINDS = ["agentSession", "workItem", "machine"] as const;
export type RestoredKind = (typeof RESTORED_KINDS)[number];

/**
 * Creates a restored actor from outside the actors (src/import.ts), with a fresh grant for its key. An actor of that key
 * that exists already is answered as `existed`: a creation retried, or one the stack made itself.
 */
export async function createRestored(
	client: ActorClient,
	kind: RestoredKind,
	key: string[],
	exportId: string,
	row: ExportRow,
): Promise<"created" | "existed"> {
	const input: RestoreInput = { grant: createGrant(kind, key), restore: { exportId, row } };
	try {
		await client[kind].create(key, { input, params: { token: issueServiceToken(IMPORT_SUBJECT) } });
		return "created";
	} catch (error) {
		if (isDuplicateKey(error)) return "existed";
		throw error;
	}
}

/**
 * For a type made by `getOrCreate` (user, the inboxes, githubHooks, slackWorkspace): an import's create input holds it
 * from its very first start, before its first wake. Any other input, or none, does nothing.
 */
export async function holdOnCreate(c: { key: string[]; db: RawAccess }, kind: string, input: unknown): Promise<void> {
	if (!isRestoreInput(input)) return;
	const exportId = input.restore?.exportId;
	if (typeof exportId === "string" && EXPORT_ID.test(exportId) && grantIsValid(input.grant, c.key, kind))
		await writeHold(c.db, exportId);
}

/** The import's handle on a held type made by `getOrCreate`: created held, or held now if it was there already. */
export async function createHeld(client: ActorClient, kind: string, key: string[], exportId: string) {
	const params = { token: issueServiceToken(IMPORT_SUBJECT) };
	const input: RestoreInput = { grant: createGrant(kind, key), restore: { exportId } };
	const actor = client[kind].getOrCreate(key, { createWithInput: input, params });
	await actor.internalImportHold(exportId);
	return actor;
}
