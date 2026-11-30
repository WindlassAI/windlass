/**
 * Writes exported rows (export/actor-tables.ts) back into an actor's SQLite: values decoded from their JSON form,
 * columns matched by name against the target table as SQLite reports it. A column the target does not have fails the
 * write, so nothing is dropped unseen; a column the export lacks takes the target's default. A row whose key is there
 * already is left as it is (`ON CONFLICT DO NOTHING`), so writing the same rows twice changes nothing; any other
 * constraint a row breaks fails the write.
 */
import type { RawAccess } from "rivetkit/db";
import type { ExportRow, ExportValue } from "../export/actor-tables.js";

type Db = Pick<RawAccess, "execute">;

export class ImportRefusal extends Error {}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** An exported value as SQLite takes it: tagged integers and blobs back to bigint and bytes. */
export function decodeValue(value: ExportValue | undefined): null | number | string | bigint | Uint8Array {
	if (value === null || value === undefined) return null;
	if (typeof value === "string" || typeof value === "number") return value;
	if (typeof value === "object") {
		if ("$int" in value && typeof value.$int === "string" && /^-?\d+$/.test(value.$int)) return BigInt(value.$int);
		if ("$b64" in value && typeof value.$b64 === "string") return new Uint8Array(Buffer.from(value.$b64, "base64"));
	}
	throw new ImportRefusal("a value that is not in the export's form");
}

export async function columnsOf(db: Db, table: string): Promise<string[]> {
	const info = await db.execute<{ name: string }>(`PRAGMA table_info(${quote(table)})`);
	return info.map(column => column.name);
}

/** Inserts the rows whose key is not there yet; answers how many went in and how many were there already. */
export async function insertRows(
	db: Db,
	table: string,
	rows: readonly ExportRow[],
	columns?: readonly string[],
): Promise<{ inserted: number; skipped: number }> {
	const target = new Set(columns ?? (await columnsOf(db, table)));
	if (!target.size) throw new ImportRefusal(`there is no table ${table}`);
	let inserted = 0;
	for (const row of rows) {
		const names = Object.keys(row);
		const unknown = names.filter(name => !target.has(name));
		if (unknown.length) throw new ImportRefusal(`${table} has no column ${unknown.join(", ")}`);
		const done = await db.execute(
			names.length
				? `INSERT INTO ${quote(table)} (${names.map(quote).join(", ")}) VALUES (${names.map(() => "?").join(", ")}) ON CONFLICT DO NOTHING RETURNING 1 AS n`
				: `INSERT INTO ${quote(table)} DEFAULT VALUES ON CONFLICT DO NOTHING RETURNING 1 AS n`,
			...names.map(name => decodeValue(row[name])),
		);
		inserted += done.length;
	}
	return { inserted, skipped: rows.length - inserted };
}
