/**
 * The bodies of the import actions every exported actor type carries, `internalImportRows` and `internalImportFinish`,
 * for the import script (src/import.ts) alone: they accept only the import's service token (`IMPORT_SUBJECT`).
 *
 * Rows are written by the actor type's export spec: only tables it exports, never a schedule-handle table (written
 * empty: the actor arms its timers again on its release), never a schedule id. The import script clears in-flight
 * columns and applies the restore's rules before it sends a row (`importForm`, import/policy.ts), so it knows what to
 * expect back.
 * A row too large for one call comes as parts (`internalImportPart`, import/wire.ts), joined and written whole.
 * `internalImportFinish` reads every importable table back, counts and hashes it (`rowLine`: a row's columns in name
 * order, so a table whose columns were added by later migrations hashes as one created whole), and puts the actor to
 * sleep so that its next start loads what was written.
 */
import { createHash } from "node:crypto";
import { UserError } from "rivetkit";
import type { RawAccess } from "rivetkit/db";
import { IMPORT_SUBJECT, requireServiceFor } from "../auth.js";
import { type ExportCursor, type ExportRow, readPage } from "../export/actor-tables.js";
import { exportedTables, type ExportSpec } from "../export/spec.js";
import { EXPORT_ID, HELD_TYPES, type ImportHold } from "./hold.js";
import { ImportRefusal, insertRows } from "./rows.js";
import { type ImportPart, PART_ID } from "./wire.js";

export type { ImportPart } from "./wire.js";

type Db = Pick<RawAccess, "execute">;

/** The tables an import writes: the exported ones, less schedule handles. */
export const importedTables = (spec: ExportSpec) =>
	exportedTables(spec).filter(table => spec.tables[table]!.class !== "handle");

/** A column as `PRAGMA table_info` reports it. */
export type ColumnInfo = { name: string; type: string; notnull: number; dflt_value: string | null; pk?: number };

/**
 * What SQLite stores for a column a row leaves out: its declared default as a literal, or null. A default that is an
 * expression (none of this platform's tables declares one) or a rowid key is not known before the write: answered as
 * undefined.
 */
export function storedDefault(column: ColumnInfo): ExportRow[string] | undefined {
	const declared = column.dflt_value;
	// A rowid key left out takes the next rowid.
	if (column.pk && /^INTEGER$/i.test(column.type.trim())) return undefined;
	if (declared === null || declared.toUpperCase() === "NULL") return null;
	const numeric = /INT|REAL|FLOA|DOUB|NUM/i.test(column.type);
	if (/^[-+]?\d+(\.\d+)?$/.test(declared)) return Number(declared);
	const quoted = /^'(.*)'$/s.exec(declared);
	if (quoted) {
		const text = quoted[1]!.replaceAll("''", "'");
		return numeric && /^[-+]?\d+(\.\d+)?$/.test(text) ? Number(text) : text;
	}
	if (/^(TRUE|FALSE)$/i.test(declared)) return /^TRUE$/i.test(declared) ? 1 : 0;
	return undefined;
}

/**
 * A row as the actor will hold it: every column of the target table, the ones the row leaves out at their defaults
 * (`storedDefault`). With no columns known, the row as it is.
 */
export function storedForm(row: ExportRow, columns: readonly ColumnInfo[]): ExportRow {
	if (!columns.length) return row;
	const out: ExportRow = { ...row };
	for (const column of columns)
		if (!(column.name in out)) {
			const value = storedDefault(column);
			if (value !== undefined) out[column.name] = value;
		}
	return out;
}

/**
 * The line a row is hashed as when an import checks what it wrote: its JSON with the columns in name order. Not in
 * table order: an actor that gained columns through `ALTER TABLE ... ADD COLUMN` has them last, so the same row comes
 * out of the source and of a table created whole in another order (a session's `inbox`).
 */
export function rowLine(row: ExportRow): string {
	const sorted: ExportRow = {};
	for (const column of Object.keys(row).sort()) sorted[column] = row[column]!;
	return `${JSON.stringify(sorted)}\n`;
}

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

/** The longest row an import takes in parts: far past any row a table of this platform holds. */
const MAX_PART_CHARS = 64 * 1024 * 1024;

/** Rows being received in parts, one at most per actor: the import sends one actor's rows in order. */
const staged = new Map<string, { id: string; table: string; count: number; parts: string[]; chars: number }>();

const isPart = (part: unknown): part is ImportPart => {
	if (!part || typeof part !== "object") return false;
	const { id, index, count, data } = part as Record<string, unknown>;
	return (
		typeof id === "string" &&
		PART_ID.test(id) &&
		Number.isSafeInteger(count) &&
		(count as number) >= 1 &&
		Number.isSafeInteger(index) &&
		(index as number) >= 0 &&
		(index as number) < (count as number) &&
		typeof data === "string"
	);
};

/**
 * `internalImportPart`: one piece of a row too large for one call (import/wire.ts). The pieces are kept in memory, in
 * order, and the last one writes the joined row through `importRows`, in its one transaction: until then nothing of
 * the row is written, so an import that stops halfway leaves no part of a row behind. Pieces out of order, or lost
 * because the actor started again between them, fail the row; the import then reports the actor, and a run with
 * `--resume` sends it again.
 */
export async function importPart(
	c: Caller,
	spec: ExportSpec,
	args: { exportId: string; table: string; part: ImportPart },
): Promise<{ inserted: number; skipped: number }> {
	checkImport(c, spec, args.exportId);
	const { table, part } = args;
	if (typeof table !== "string" || !importedTables(spec).includes(table))
		throw new UserError(`${spec.type} imports no table ${String(table)}`, { code: "bad_request" });
	if (!isPart(part)) throw new UserError("That is not a part of a row.", { code: "bad_request" });
	const who = `${spec.type}/${c.key.join("/")}`;
	if (part.index === 0) staged.set(who, { id: part.id, table, count: part.count, parts: [], chars: 0 });
	const row = staged.get(who);
	if (
		!row ||
		row.id !== part.id ||
		row.table !== table ||
		row.count !== part.count ||
		row.parts.length !== part.index
	) {
		staged.delete(who);
		throw new UserError(
			`Part ${part.index + 1} of ${part.count} of a ${table} row came without the parts before it (out of order, or the actor started again); import the actor again.`,
			{ code: "bad_request" },
		);
	}
	row.parts.push(part.data);
	row.chars += part.data.length;
	if (row.chars > MAX_PART_CHARS) {
		staged.delete(who);
		throw new UserError(`A ${table} row longer than ${MAX_PART_CHARS} characters is not imported.`, {
			code: "bad_request",
		});
	}
	if (row.parts.length < row.count) return { inserted: 0, skipped: 0 };
	staged.delete(who);
	let whole: unknown;
	try {
		whole = JSON.parse(row.parts.join(""));
	} catch {
		throw new UserError(`The parts of a ${table} row do not join to a row.`, { code: "bad_request" });
	}
	if (!whole || typeof whole !== "object" || Array.isArray(whole))
		throw new UserError(`The parts of a ${table} row do not join to a row.`, { code: "bad_request" });
	return importRows(c, spec, { exportId: args.exportId, table, rows: [whole as ExportRow] });
}

export type ImportCheck = { counts: Record<string, number>; sha256: Record<string, string> };

/** Counts and hashes every importable table: its rows' lines (`rowLine`) in key order. */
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
				hash.update(rowLine(row));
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
