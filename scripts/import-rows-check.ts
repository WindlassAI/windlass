/**
 * The import's per-row rules (server/src/import/policy.ts, actor-rows.ts) on each actor type's own schema, in memory:
 * what the import script expects to read back is what the actor writes, table by table, for every rule a restore
 * applies (the token generation, idle sessions, cleared NOT NULL columns, billing marked sent, machines removed or
 * kept); schedule-handle tables are refused; a held type takes rows only for the export that holds it; and only the
 * import's token reaches the actions.
 *
 *   cd server && npx tsx --test ../scripts/import-rows-check.ts
 */
import "./check-secret.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { IMPORT_SUBJECT } from "../server/src/auth.js";
import type { ExportRow } from "../server/src/export/actor-tables.js";
import { EXPORT_SPECS } from "../server/src/export/specs/index.js";
import { expected, orphanIndexRows, pages } from "../server/src/import/cli.js";
import { importFinish, importRows, importedTables } from "../server/src/import/actor-rows.js";
import { type ImportPolicy, importRow } from "../server/src/import/policy.js";
import { migratedColumns } from "../server/src/import/schema.js";
import { registry } from "../server/src/registry.js";
import { issueServiceToken } from "../server/src/tokens.js";

const EXPORT_ID = "x_aabbccddeeff0011";
const POLICY: ImportPolicy = { at: 1_000_000, keepPairings: false, revokeApiTokens: false };

async function actor(t: TestContext, type: string, opts: { held?: string | null; subject?: string } = {}) {
	const sql = new DatabaseSync(":memory:");
	t.after(() => sql.close());
	const execute = async <Row>(query: string, ...args: unknown[]) =>
		sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
	const db = {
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
		close: async () => {},
	};
	const definition = (
		registry.config.use as unknown as Record<string, { config: { db: { onMigrate(db: unknown): Promise<void> } } }>
	)[type]!;
	await definition.config.db.onMigrate(db);
	let slept = 0;
	const held = opts.held === undefined ? EXPORT_ID : opts.held;
	const c = {
		key: ["k"],
		conn: { params: { token: issueServiceToken(opts.subject ?? IMPORT_SUBJECT) } },
		db: db as never,
		vars: { importHold: held ? { exportId: held, at: 1 } : null },
		sleep: () => {
			slept++;
		},
	};
	return { c, sql, slept: () => slept };
}

/** Writes rows as the import does and compares what the actor reads back with what the import expects. */
async function roundTrip(t: TestContext, type: string, table: string, rows: ExportRow[], policy = POLICY) {
	const { c, slept } = await actor(t, type);
	const columns = (await migratedColumns(type))[table]!;
	const formed = rows.map(row => importRow(type, table, row, policy, columns)).filter((r): r is ExportRow => !!r);
	for (const page of pages(formed))
		await importRows(c, EXPORT_SPECS[type]!, { exportId: EXPORT_ID, table, rows: page });
	const back = await importFinish(c, EXPORT_SPECS[type]!, EXPORT_ID);
	const want = expected(formed);
	assert.equal(back.counts[table], want.count, `${type}.${table}: rows read back`);
	assert.equal(back.sha256[table], want.sha256, `${type}.${table}: hash read back`);
	assert.equal(slept(), 1, "finishing puts the actor to sleep");
	return formed;
}

test("the token generation goes up by one, over the seed migration writes", async t => {
	const [row] = await roundTrip(t, "user", "token_generation", [
		{ id: 1, gen: 4, disconnected: 3, disconnect_job: "old-schedule" },
	]);
	assert.deepEqual(row, { id: 1, gen: 5, disconnected: 5, disconnect_job: null });
});

test("sessions come back idle with launch state cleared, NOT NULL columns at their defaults", async t => {
	const [row] = await roundTrip(t, "user", "sessions", [
		{
			id: "s_1",
			created_at: 1,
			summary: JSON.stringify({ id: "s_1", status: "running", title: "t" }),
			key: null,
			sent: null,
			launch_until: 9,
			launch_claim: 3,
			disconnect_pending: 7,
			changed: 5,
		},
	]);
	assert.equal(JSON.parse(String(row!.summary)).status, "idle");
	assert.equal(row!.launch_until, null);
	assert.equal(row!.disconnect_pending, 0);
});

test("API tokens are kept with their window reset, or left out on a partial restore", async t => {
	const token = {
		id: "t_1",
		name: "n",
		scopes: "[]",
		digest: "d",
		created_at: 1,
		used_at: null,
		window_count: 9,
	};
	const [kept] = await roundTrip(t, "user", "api_token", [token]);
	assert.equal(kept!.window_count, 0);
	assert.deepEqual(await roundTrip(t, "user", "api_token", [token], { ...POLICY, revokeApiTokens: true }), []);
});

test("billing usage is marked sent; a removal of a deleted session's copy is due at once, with no schedule id", async t => {
	const [usage] = await roundTrip(t, "user", "billing_usage", [
		{ event_id: "e", customer_id: "c", subscription_id: "s", period_start: 1, total: 2, minutes: 3, sent: 0 },
	]);
	assert.equal(usage!.sent, 1);
	const [removal] = await roundTrip(t, "user", "backup_removal", [
		{ session: "s_1", tries: 2, due_at: 5_000_000_000_000, schedule_id: "old", machine: null },
	]);
	assert.equal(removal!.due_at, 0);
	assert.equal(removal!.schedule_id, "");
});

test("machines come back removed, or kept with the restore as their last sighting", async t => {
	const machine = {
		id: 1,
		name: "m",
		version: "1",
		public_key: "k",
		created: 1,
		seen: 50,
		removed_at: null,
		remove_sandboxes: 0,
		offset: 0,
		duplicate: null,
		report: null,
		protocol: 2,
		host: null,
	};
	const [removed] = await roundTrip(t, "machine", "machine", [machine]);
	assert.equal(removed!.removed_at, POLICY.at);
	assert.equal(removed!.seen, null);
	const [kept] = await roundTrip(t, "machine", "machine", [machine], { ...POLICY, keepPairings: true });
	assert.equal(kept!.removed_at, null);
	assert.equal(kept!.seen, POLICY.at);
	const [gone] = await roundTrip(t, "machine", "machine", [{ ...machine, removed_at: 7 }], {
		...POLICY,
		keepPairings: true,
	});
	assert.equal(gone!.removed_at, 7, "a machine removed before the export stays removed");
});

test("cleared columns elsewhere: a GitHub sweep in progress, an environment build, an item's schedule", async t => {
	const [sweep] = await roundTrip(t, "githubHooks", "sweeps", [
		{ singleton: 1, last_at: 10, started_at: 20, cursor: "c" },
	]);
	assert.deepEqual(sweep, { singleton: 1, last_at: 10, started_at: 0, cursor: null });
	const [item] = await roundTrip(t, "workItem", "item", [
		{ id: 1, revision: 2, data: "{}", due: '{"id":"x","at":1}', issue_checked_at: 0 },
	]);
	assert.equal(item!.due, null);
});

test("a session's meta is written idle", async t => {
	const [meta] = await roundTrip(t, "agentSession", "meta", [
		{
			id: 1,
			data: JSON.stringify({ uid: "u", sessionId: "s", status: "running", sandboxId: "sb", idleCheck: { id: "x" } }),
		},
	]);
	const data = JSON.parse(String(meta!.data));
	assert.equal(data.status, "idle");
	assert.equal(data.sandboxId, null);
	assert.equal(data.idleCheck, null);
});

test("no schedule-handle table is importable, and every importable table is exported", () => {
	for (const [type, spec] of Object.entries(EXPORT_SPECS))
		for (const table of importedTables(spec)) {
			assert.notEqual(spec.tables[table]!.class, "handle", `${type}.${table}`);
			assert.ok(!["live", "transient", "derived"].includes(spec.tables[table]!.class), `${type}.${table}`);
		}
	assert.ok(!importedTables(EXPORT_SPECS.user!).includes("item_schedule_timer"));
	assert.ok(!importedTables(EXPORT_SPECS.githubInbox!).includes("timer"));
});

const code = (expected: string) => (error: { code?: string }) => error.code === expected;

test("the actions refuse a handle table, another export, an actor not held, and any token but the import's", async t => {
	const spec = EXPORT_SPECS.user!;
	const { c } = await actor(t, "user");
	await assert.rejects(
		importRows(c, spec, { exportId: EXPORT_ID, table: "turn_queue", rows: [] }),
		code("bad_request"),
	);
	await assert.rejects(importRows(c, spec, { exportId: EXPORT_ID, table: "nope", rows: [] }), code("bad_request"));
	await assert.rejects(
		importRows(c, spec, { exportId: "x_ffffffffffffffff", table: "profile", rows: [] }),
		code("import_conflict"),
	);
	await assert.rejects(
		importRows((await actor(t, "user", { held: null })).c, spec, { exportId: EXPORT_ID, table: "profile", rows: [] }),
		code("import_not_held"),
	);
	for (const subject of ["call", "export"])
		await assert.rejects(
			importRows((await actor(t, "user", { subject })).c, spec, { exportId: EXPORT_ID, table: "profile", rows: [] }),
			code("forbidden"),
		);
	// A directory is never held: it takes rows from any import, merged by key.
	const directory = await actor(t, "accountIdentities", { held: null });
	assert.deepEqual(
		await importRows(directory.c, EXPORT_SPECS.accountIdentities!, {
			exportId: EXPORT_ID,
			table: "login_identity",
			rows: [],
		}),
		{ inserted: 0, skipped: 0 },
	);
	// A row with a column the target lacks fails the page, and nothing of it is written.
	await assert.rejects(
		importRows(c, spec, {
			exportId: EXPORT_ID,
			table: "profile",
			rows: [
				{ id: 1, uid: "u", email: null, demo: 0, updated_at: 1 },
				{ id: 2, gone: 1 },
			],
		}),
		code("bad_request"),
	);
	assert.equal((await importFinish(c, spec, EXPORT_ID)).counts.profile, 0);
});

test("pages and orphan index rows", () => {
	const rows = Array.from({ length: 1201 }, (_, i) => ({ seq: i, item: "x" }));
	assert.deepEqual(
		pages(rows).map(page => page.length),
		[500, 500, 201],
	);
	const big = Array.from({ length: 3 }, (_, i) => ({ seq: i, item: "x".repeat(1_500_000) }));
	assert.deepEqual(
		pages(big).map(page => page.length),
		[1, 1, 1],
	);
	assert.deepEqual(
		orphanIndexRows([
			{ type: "user", key: ["u"], rows: { sessions: [{ id: "s_1" }, { id: "s_2" }], items: [], machines: [] } },
			{ type: "agentSession", key: ["u", "s_1"], rows: {} },
		]),
		[{ type: "agentSession", key: ["u", "s_2"], detail: "user.sessions names an actor the export lacks" }],
	);
});
