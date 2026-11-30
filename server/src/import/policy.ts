/**
 * What an import writes for each exported row: the spec's rules (`importForm`: schedule ids and in-flight columns
 * cleared), then what a restore decides beyond them.
 *
 * - The account's token generation goes up by one, so no token issued before the export works on the restored stack.
 * - A session comes back idle (`scrubSessionMeta`), and so does its summary in the account's index.
 * - Usage already counted for billing is marked as sent: the restored stack does not report it to the provider again.
 * - Machines come back removed, so their owners pair them again; `keepPairings` keeps them, for a restore on the same
 *   domain, and counts the restore as when the runner was last seen so the expiry starts afresh.
 * - API tokens are kept, except when `revokeApiTokens` (a partial restore) leaves them out.
 *
 * Pure: the import computes what it expects to read back from the same function.
 */
import type { ExportRow } from "../export/actor-tables.js";
import { EXPORT_SPECS } from "../export/specs/index.js";
import { type ColumnInfo, importForm } from "./actor-rows.js";
import { scrubSessionMeta } from "./scrub.js";

export type ImportPolicy = {
	/** When the import ran: the removal time of machines that come back removed. One value for a whole run. */
	at: number;
	keepPairings: boolean;
	revokeApiTokens: boolean;
};

function json(value: unknown): Record<string, unknown> | null {
	if (typeof value !== "string") return null;
	try {
		const parsed: unknown = JSON.parse(value);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** The row an import writes, or null for one it leaves out. `columns` are the target table's (import/schema.ts). */
export function importRow(
	type: string,
	table: string,
	row: ExportRow,
	policy: ImportPolicy,
	columns: readonly ColumnInfo[],
): ExportRow | null {
	const spec = EXPORT_SPECS[type];
	if (!spec) return null;
	const out = { ...importForm(spec, table, row, columns) };
	switch (`${type}.${table}`) {
		case "user.token_generation": {
			const gen = Number(out.gen ?? 0) + 1;
			return { ...out, gen, disconnected: gen, disconnect_job: null };
		}
		case "user.billing_usage":
			return { ...out, sent: 1 };
		// Due at once: the account's wake (on its release) sets each removal's schedule again, as it does for a late one.
		case "user.backup_removal":
			return { ...out, due_at: 0 };
		case "user.api_token":
			return policy.revokeApiTokens ? null : out;
		case "user.sessions": {
			const summary = json(out.summary);
			if (summary && summary.status !== "idle") out.summary = JSON.stringify({ ...summary, status: "idle" });
			return out;
		}
		case "agentSession.meta": {
			const meta = json(out.data);
			return meta ? { ...out, data: JSON.stringify(scrubSessionMeta(meta)) } : out;
		}
		case "machine.machine":
			if (!policy.keepPairings) return { ...out, removed_at: out.removed_at ?? policy.at, seen: null };
			return out.removed_at === null || out.removed_at === undefined ? { ...out, seen: policy.at } : out;
		default:
			return out;
	}
}
