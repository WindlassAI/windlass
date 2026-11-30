/**
 * The columns of every actor type's tables as this build creates them, read by running each type's `onMigrate` on an
 * empty in-memory database (as scripts/export-coverage-check.ts does). The import script uses them to write cleared
 * columns exactly as the actor will (`importForm`), so that what it expects to read back is what the actor holds.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { registry } from "../registry.js";
import type { ColumnInfo } from "./actor-rows.js";

type Definition = { config: { db?: { onMigrate(db: unknown): Promise<void> } } };

const cache = new Map<string, Record<string, ColumnInfo[]>>();

export async function migratedColumns(type: string): Promise<Record<string, ColumnInfo[]>> {
	const known = cache.get(type);
	if (known) return known;
	const definition = (registry.config.use as unknown as Record<string, Definition>)[type];
	if (!definition?.config.db) throw new Error(`${type} is not a registered actor type with a database`);
	const sql = new DatabaseSync(":memory:");
	try {
		const execute = async (query: string, ...args: unknown[]) => sql.prepare(query).all(...(args as SQLInputValue[]));
		await definition.config.db.onMigrate({
			execute,
			transaction: async <T>(fn: (tx: { execute: typeof execute }) => Promise<T>) => {
				sql.exec("BEGIN");
				try {
					const value = await fn({ execute });
					sql.exec("COMMIT");
					return value;
				} catch (error) {
					sql.exec("ROLLBACK");
					throw error;
				}
			},
		});
		const tables: Record<string, ColumnInfo[]> = {};
		for (const { name } of sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
			name: string;
		}[])
			tables[name] = sql.prepare(`PRAGMA table_info("${name}")`).all() as ColumnInfo[];
		cache.set(type, tables);
		return tables;
	} finally {
		sql.close();
	}
}
