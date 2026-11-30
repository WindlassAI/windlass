/**
 * Reads an actor's own SQLite for the application-level export: its schema as SQLite reports it, and its exported
 * tables a page at a time in primary-key order, capped by rows and by bytes. Values are copied as they are stored:
 * sealed columns stay ciphertext, JSON in TEXT columns stays a string. Nothing here decrypts or interprets a row.
 */
import type { RawAccess } from "rivetkit/db";
import { exportedTables, type ExportSpec, type TableClass } from "./spec.js";

type Db = Pick<RawAccess, "execute">;

/** A SQLite value as JSON: integers past 2^53 and blobs are tagged so they survive the trip. */
export type ExportValue = null | number | string | { $int: string } | { $b64: string };
export type ExportRow = Record<string, ExportValue>;
/** The primary-key values of the last row of a page (the rowid for a table without a primary key). */
export type ExportCursor = ExportValue[];

export type TableSchema = {
	name: string;
	class: TableClass;
	/** Name and declared type, as `PRAGMA table_info` reports them. */
	columns: [string, string][];
	/** Primary-key columns in key order; empty when the table pages by rowid. */
	pk: string[];
	/** The table's row count when the schema was read, to compare with what was exported. */
	rows: number;
};

export type ExportSchema = {
	type: string;
	version: number;
	tables: TableSchema[];
	/**
	 * For each append-only table (`appendOnly` in the spec), the largest key when the schema was read. Pages read up to
	 * it, so the table is a consistent prefix however long the export takes.
	 */
	bounds: Record<string, number>;
	/** Every row of the spec's `snapshot` tables, read with the bounds in one consistent read. */
	snapshot: Record<string, ExportRow[]>;
};

export type PageOptions = { rows?: number; bytes?: number; upTo?: number };
export type ExportPage = { rows: ExportRow[]; next: ExportCursor | null; bytes: number };

export const PAGE_ROWS = 500;
export const PAGE_BYTES = 2 * 1024 * 1024;
/** What a caller may ask for at most: a page stays well under RivetKit's outgoing message limit (registry.ts). */
export const MAX_PAGE_ROWS = 2_000;
export const MAX_PAGE_BYTES = 8 * 1024 * 1024;
/** Rows read from SQLite per statement while a page fills, so a byte cap stops reading early. */
const CHUNK_ROWS = 50;
const ROWID = "__export_rowid";

export class ExportRefusal extends Error {}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function encodeValue(value: unknown): ExportValue {
	if (value === null || value === undefined) return null;
	if (typeof value === "string") return value;
	if (typeof value === "number") return value;
	if (typeof value === "bigint")
		return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
			? Number(value)
			: { $int: value.toString() };
	if (value instanceof Uint8Array) return { $b64: Buffer.from(value).toString("base64") };
	if (value instanceof ArrayBuffer) return { $b64: Buffer.from(value).toString("base64") };
	if (typeof value === "boolean") return value ? 1 : 0;
	throw new ExportRefusal(`a value of type ${typeof value} has no export form`);
}

function decodeValue(value: unknown): unknown {
	if (value === null || typeof value === "string" || typeof value === "number") return value;
	if (typeof value === "object" && value) {
		if ("$int" in value && typeof value.$int === "string" && /^-?\d+$/.test(value.$int)) return BigInt(value.$int);
		if ("$b64" in value && typeof value.$b64 === "string") return Buffer.from(value.$b64, "base64");
	}
	throw new ExportRefusal("the cursor holds a value that is not an exported one");
}

async function columnsOf(db: Db, table: string) {
	const info = await db.execute<{ name: string; type: string; pk: number }>(`PRAGMA table_info(${quote(table)})`);
	return {
		columns: info.map(column => [column.name, column.type] as [string, string]),
		pk: info
			.filter(column => column.pk > 0)
			.sort((a, b) => a.pk - b.pk)
			.map(column => column.name),
	};
}

async function existingTables(db: Db) {
	const rows = await db.execute<{ name: string }>(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
	);
	return new Set(rows.map(row => row.name));
}

/** The table a caller named, if the spec exports it and it exists; refused otherwise, so no name reaches SQL unchecked. */
async function exportedTable(db: Db, spec: ExportSpec, table: unknown) {
	if (typeof table !== "string" || !exportedTables(spec).includes(table))
		throw new ExportRefusal(`${spec.type} exports no table ${String(table)}`);
	if (!(await existingTables(db)).has(table)) throw new ExportRefusal(`${spec.type} has no table ${table} yet`);
	return table;
}

/**
 * The exported tables' schema, the bounds of the append-only ones and the rows of the snapshot ones. Call it inside the
 * actor's consistent read (a transaction, or the session's queue) so bounds and snapshot agree.
 */
export async function readSchema(db: Db, spec: ExportSpec): Promise<ExportSchema> {
	const present = await existingTables(db);
	const tables: TableSchema[] = [];
	const bounds: Record<string, number> = {};
	const snapshot: Record<string, ExportRow[]> = {};
	for (const name of exportedTables(spec)) {
		if (!present.has(name)) continue;
		const rule = spec.tables[name]!;
		const { columns, pk } = await columnsOf(db, name);
		const [count] = await db.execute<{ n: number }>(`SELECT COUNT(*) AS n FROM ${quote(name)}`);
		tables.push({ name, class: rule.class, columns, pk, rows: Number(count?.n ?? 0) });
		if (rule.appendOnly) {
			const [max] = await db.execute<{ max: number | null }>(
				`SELECT MAX(${quote(rule.appendOnly)}) AS max FROM ${quote(name)}`,
			);
			bounds[name] = Number(max?.max ?? 0);
		}
		if (rule.snapshot) {
			const order = pk.length ? pk.map(quote).join(", ") : "rowid";
			const rows = await db.execute<Record<string, unknown>>(`SELECT * FROM ${quote(name)} ORDER BY ${order}`);
			snapshot[name] = rows.map(encodeRow);
		}
	}
	return { type: spec.type, version: spec.version, tables, bounds, snapshot };
}

function encodeRow(row: Record<string, unknown>): ExportRow {
	const out: ExportRow = {};
	for (const [column, value] of Object.entries(row)) if (column !== ROWID) out[column] = encodeValue(value);
	return out;
}

function limit(value: unknown, fallback: number, max: number) {
	if (value === undefined) return fallback;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new ExportRefusal("bad page limit");
	return Math.min(value, max);
}

/**
 * One page of a table after `after`, in primary-key order: at most `rows` rows and, past the first row, at most `bytes`
 * bytes of JSON. `upTo` keeps an append-only table to the bound its schema read gave. `next` is null on the last page.
 */
export async function readPage(
	db: Db,
	spec: ExportSpec,
	table: unknown,
	after: unknown,
	options: PageOptions = {},
): Promise<ExportPage> {
	const name = await exportedTable(db, spec, table);
	const rule = spec.tables[name]!;
	const maxRows = limit(options.rows, PAGE_ROWS, MAX_PAGE_ROWS);
	const maxBytes = limit(options.bytes, PAGE_BYTES, MAX_PAGE_BYTES);
	const { pk } = await columnsOf(db, name);
	const keys = pk.length ? pk : [ROWID];
	const select = pk.length ? `SELECT * FROM ${quote(name)}` : `SELECT rowid AS ${ROWID}, * FROM ${quote(name)}`;
	const keyOf = (column: string) => (column === ROWID ? "rowid" : quote(column));
	const where: string[] = [];
	const args: unknown[] = [];
	if (options.upTo !== undefined) {
		if (!rule.appendOnly || typeof options.upTo !== "number") throw new ExportRefusal(`${name} has no bound`);
		where.push(`${quote(rule.appendOnly)} <= ?`);
		args.push(options.upTo);
	}
	let cursor: unknown[] | null = null;
	if (after !== null && after !== undefined) {
		if (!Array.isArray(after) || after.length !== keys.length)
			throw new ExportRefusal("the cursor does not fit the key");
		cursor = after.map(decodeValue);
	}
	const order = keys.map(keyOf).join(", ");
	const rows: ExportRow[] = [];
	let bytes = 0;
	let last: ExportCursor | null = null;
	for (;;) {
		const clauses = [...where];
		const bound = [...args];
		if (cursor) {
			clauses.push(
				keys.length === 1
					? `${keyOf(keys[0]!)} > ?`
					: `(${keys.map(keyOf).join(", ")}) > (${keys.map(() => "?").join(", ")})`,
			);
			bound.push(...cursor);
		}
		const want = Math.min(CHUNK_ROWS, maxRows - rows.length);
		const chunk = await db.execute<Record<string, unknown>>(
			`${select}${clauses.length ? ` WHERE ${clauses.join(" AND ")}` : ""} ORDER BY ${order} LIMIT ?`,
			...bound,
			want,
		);
		for (const raw of chunk) {
			const row = encodeRow(raw);
			const size = Buffer.byteLength(JSON.stringify(row));
			if (rows.length > 0 && bytes + size > maxBytes) return { rows, next: last, bytes };
			rows.push(row);
			bytes += size;
			last = keys.map(column => encodeValue(raw[column]));
			cursor = keys.map(column => raw[column]);
		}
		if (chunk.length < want) return { rows, next: null, bytes };
		if (rows.length >= maxRows) return { rows, next: last, bytes };
	}
}

/** The key id of a sealed value (`wlps1.<keyId>.<nonce>.<ciphertext>.<tag>`), read without opening it. */
export function sealedKeyId(value: ExportValue): string | null {
	if (typeof value !== "string") return null;
	const match = /^wlps1\.([^.]+)\./.exec(value);
	return match ? match[1]! : null;
}
