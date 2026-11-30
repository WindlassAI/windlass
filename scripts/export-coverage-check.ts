import "./check-secret.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { coverageProblems, type MigratedTables } from "../server/src/export/coverage.js";
import { exportedTables, isExported, type ExportSpec } from "../server/src/export/spec.js";
import { EXPORT_SPECS } from "../server/src/export/specs/index.js";
import { registry } from "../server/src/registry.js";

/** Runs an actor type's `onMigrate` on an empty in-memory database and reads back what it created. */
async function migrated(definition: unknown): Promise<MigratedTables> {
	const { db: schema } = (definition as { config: { db?: { onMigrate(db: unknown): Promise<void> } } }).config;
	assert.ok(schema, "every actor keeps its state in SQLite");
	const sql = new DatabaseSync(":memory:");
	try {
		const execute = async (query: string, ...args: unknown[]) => sql.prepare(query).all(...(args as SQLInputValue[]));
		await schema.onMigrate({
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
		const names = sql
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")
			.all() as { name: string }[];
		return Object.fromEntries(
			names.map(({ name }) => [
				name,
				(sql.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).map(column => column.name),
			]),
		);
	} finally {
		sql.close();
	}
}

const schemas: Record<string, MigratedTables> = {};
for (const [type, definition] of Object.entries(registry.config.use)) schemas[type] = await migrated(definition);

test("every table of every registered actor has an export rule", () => {
	assert.deepEqual(coverageProblems(EXPORT_SPECS, schemas), []);
});

test("a new table, a new actor type or a stale rule fails the check", () => {
	const spec: ExportSpec = { type: "a", version: 1, tables: { kept: { class: "keep", clear: ["at"] } } };
	assert.deepEqual(coverageProblems({ a: spec }, { a: { kept: ["id", "at"] } }), []);
	assert.deepEqual(coverageProblems({ a: spec }, { a: { kept: ["id", "at"], added: ["id"] } }), [
		"a.added: table has no export rule",
	]);
	assert.deepEqual(coverageProblems({ a: spec }, { a: { kept: ["id", "at"] }, b: {} }), [
		"b: actor type has no export spec",
	]);
	assert.deepEqual(coverageProblems({ a: spec }, { a: {} }), ["a.kept: rule for a table onMigrate does not create"]);
	assert.deepEqual(coverageProblems({ a: spec }, { a: { kept: ["id"] } }), [
		"a.kept: clear names column at, which the table does not have",
	]);
	assert.deepEqual(coverageProblems({ a: spec }, {}), ["a: spec for an actor type that is not registered"]);
});

test("sealed columns and class agree", () => {
	const check = (rule: ExportSpec["tables"][string]) =>
		coverageProblems({ a: { type: "a", version: 1, tables: { t: rule } } }, { a: { t: ["id", "sealed"] } });
	assert.deepEqual(check({ class: "sealed", sealed: ["sealed"] }), []);
	assert.deepEqual(check({ class: "sealed" }), ["a.t: a sealed table must name its sealed columns"]);
	assert.deepEqual(check({ class: "keep", sealed: ["sealed"] }), [
		"a.t: exported with sealed columns, so its class must be sealed",
	]);
	// A skipped table may name its sealed columns for the record: they are never exported.
	assert.deepEqual(check({ class: "transient", sealed: ["sealed"] }), []);
	assert.deepEqual(check({ class: "live", clear: ["sealed"] }), [
		"a.t: export reading rules on a table that is not exported",
	]);
});

test("live, transient and derived tables are not exported", () => {
	for (const [type, spec] of Object.entries(EXPORT_SPECS))
		for (const [table, rule] of Object.entries(spec.tables))
			assert.equal(
				exportedTables(spec).includes(table),
				!["live", "transient", "derived"].includes(rule.class),
				`${type}.${table}`,
			);
	assert.deepEqual(exportedTables(EXPORT_SPECS.login!), []);
	assert.deepEqual(exportedTables(EXPORT_SPECS.connectCodes!), []);
	assert.ok(isExported(EXPORT_SPECS.workItem!.tables.effects!));
	assert.ok(!exportedTables(EXPORT_SPECS.agentSession!).includes("turn_checkpoint"));
});

test("every sealed column the code writes is named", () => {
	// Each actor type's columns called `sealed` or ending in `_sealed`, plus the known others: a new one fails here.
	const known = new Set(["user.hook.signing", "user.setup_notes.decision"]);
	for (const [type, tables] of Object.entries(schemas))
		for (const [table, columns] of Object.entries(tables))
			for (const column of columns) {
				const name = `${type}.${table}.${column}`;
				if (column !== "sealed" && !column.endsWith("_sealed") && !known.has(name)) continue;
				assert.ok(EXPORT_SPECS[type]!.tables[table]!.sealed?.includes(column), `${name} is not named as sealed`);
			}
});
