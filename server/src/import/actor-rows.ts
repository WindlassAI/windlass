/**
 * The bodies of the import actions every exported actor type carries, `internalImportRows` and `internalImportFinish`,
 * for the import script (src/import.ts) alone: they accept only the import's service token (`IMPORT_SUBJECT`).
 *
 * Rows are written by the actor type's export spec: only tables it exports, never a schedule-handle table (written
 * empty: the actor arms its timers again on its release), never a schedule id. The import script clears in-flight
 * columns and applies the restore's rules before it sends a row (`importForm`, import/policy.ts), so it knows what to
 * expect back.
 * `internalImportFinish` reads every importable table back, counts and hashes it as the export did, and puts the actor
 * to sleep so that its next start loads what was written.
 */
import { createHash } from "node:crypto";
import { UserError } from "rivetkit";
import type { RawAccess } from "rivetkit/db";
import { IMPORT_SUBJECT, requireServiceFor } from "../auth.js";
import { type ExportCursor, type ExportRow, readPage } from "../export/actor-tables.js";
import { exportedTables, type ExportSpec } from "../export/spec.js";
import { EXPORT_ID, HELD_TYPES, type ImportHold } from "./hold.js";
import { ImportRefusal, insertRows } from "./rows.js";

type Db = Pick<RawAccess, "execute">;

/** The tables an import writes: the exported ones, less schedule handles. */
export const importedTables = (spec: ExportSpec) =>
	exportedTables(spec).filter(table => spec.tables[table]!.class !== "handle");

/** A column as `PRAGMA table_info` reports it. */
export type ColumnInfo = { name: string; type: string; notnull: number; dflt_value: string | null };

/** What a cleared column is written as: null, or for a NOT NULL column its default (0 or "" when it declares none). */
export function clearedValue(column: ColumnInfo | undefined): ExportRow[string] {
	if (!column?.notnull) return null;
	const declared = column.dflt_value;
	if (declared !== null) {
		if (/^-?\d+(\.\d+)?$/.test(declared)) return Number(declared);
		const quoted = /^'(.*)'$/s.exec(declared);
		if (quoted) return quoted[1]!.replaceAll("''", "'");
		if (declared.toUpperCase() !== "NULL") return declared;
	}
	return /INT|REAL|FLOA|DOUB|NUM/i.test(column.type) ? 0 : "";
}

/**
 * A row as an import writes it: the spec's schedule-id and in-flight columns cleared (`clearedValue`, from the table's
 * columns). Pure; the import script applies it whole and then the restore's own rules (import/policy.ts), which may
 * set an in-flight column again (a kept machine's `seen`). The actor clears the schedule ids once more (`handles`):
 * those are never written, whoever sends the row.
 */
export function importForm(
	spec: ExportSpec,
	table: string,
	row: ExportRow,
	columns: readonly ColumnInfo[],
	which: "all" | "handles" = "all",
): ExportRow {
	const rule = spec.tables[table];
	if (!rule) return row;
	const cleared = [...(rule.handles ?? []), ...(which === "all" ? (rule.clear ?? []) : [])].filter(
		column => column in row,
	);
	if (!cleared.length) return row;
	const out = { ...row };
	for (const column of cleared) out[column] = clearedValue(columns.find(info => info.name === column));
	return out;
}

/**
 * Tables that `onMigrate` seeds with a row of its own: the imported row replaces the seed, keeping the larger
 * generation, so a run again after the stack moved on never lowers it.
 */
const SEEDED: Record<string, Record<string, (db: Db, row: ExportRow) => Promise<void>>> = {
	user: {
		token_generation: async (db, row) => {
			const gen = Number(row.gen ?? 0);
			const disconnected = Number(row.disconnected ?? gen);
			await db.execute(
				"UPDATE token_generation SET gen = MAX(gen, ?), disconnected = MAX(disconnected, ?), disconnect_job = NULL WHERE id = 1",
				gen,
				disconnected,
			);
		},
	},
};

type Caller = {
	key: string[];
	conn?: { params: unknown } | null;
	db: RawAccess;
	vars?: unknown;
	sleep(): void;
};

function holdOf(c: Caller): ImportHold | null {
	const vars = c.vars as { importHold?: ImportHold | null } | undefined;
	return vars?.importHold ?? null;
}

/** A held type takes rows only for the export that holds it; the others (directories) take them from any import. */
function checkImport(c: Caller, spec: ExportSpec, exportId: unknown): asserts exportId is string {
	requireServiceFor(c, IMPORT_SUBJECT);
	if (typeof exportId !== "string" || !EXPORT_ID.test(exportId))
		throw new UserError("That is not an export id.", { code: "bad_request" });
	if (!(HELD_TYPES as readonly string[]).includes(spec.type)) return;
	const hold = holdOf(c);
	if (!hold) throw new UserError("Hold the actor for the import first.", { code: "import_not_held" });
	if (hold.exportId !== exportId)
		throw new UserError(`Held for import ${hold.exportId}, not ${exportId}.`, { code: "import_conflict" });
}

function refused(error: unknown): never {
	if (error instanceof ImportRefusal) throw new UserError(error.message, { code: "bad_request" });
	throw error;
}

/** `internalImportRows`: one page of one table, in one transaction. */
export async function importRows(
	c: Caller,
	spec: ExportSpec,
	args: { exportId: string; table: string; rows: ExportRow[] },
): Promise<{ inserted: number; skipped: number }> {
	checkImport(c, spec, args.exportId);
	const { table, rows } = args;
	if (typeof table !== "string" || !importedTables(spec).includes(table))
		throw new UserError(`${spec.type} imports no table ${String(table)}`, { code: "bad_request" });
	if (!Array.isArray(rows)) throw new UserError("Rows are a list.", { code: "bad_request" });
	const seeded = SEEDED[spec.type]?.[table];
	return c.db
		.transaction(async tx => {
			const columns = await tx.execute<ColumnInfo>(`PRAGMA table_info("${table}")`);
			const formed = rows.map(row => importForm(spec, table, row, columns, "handles"));
			if (!seeded) return insertRows(tx, table, formed);
			for (const row of formed) await seeded(tx, row);
			return { inserted: formed.length, skipped: 0 };
		})
		.catch(refused);
}

export type ImportCheck = { counts: Record<string, number>; sha256: Record<string, string> };

/** Counts and hashes every importable table as the export does: its rows' JSON lines in key order. */
export async function readBack(db: Db, spec: ExportSpec): Promise<ImportCheck> {
	const present = new Set(
		(await db.execute<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map(row => row.name),
	);
	const counts: Record<string, number> = {};
	const sha256: Record<string, string> = {};
	for (const table of importedTables(spec)) {
		if (!present.has(table)) continue;
		const hash = createHash("sha256");
		let count = 0;
		let after: ExportCursor | null = null;
		do {
			const page = await readPage(db, spec, table, after, { rows: 2_000, bytes: 8 * 1024 * 1024 });
			for (const row of page.rows) {
				hash.update(`${JSON.stringify(row)}\n`);
				count++;
			}
			after = page.next;
		} while (after);
		counts[table] = count;
		sha256[table] = hash.digest("hex");
	}
	return { counts, sha256 };
}

/** `internalImportFinish`: what the actor holds now, then a sleep so that its next start loads it. */
export async function importFinish(c: Caller, spec: ExportSpec, exportId: string): Promise<ImportCheck> {
	checkImport(c, spec, exportId);
	const check = await readBack(c.db, spec);
	c.sleep();
	return check;
}
