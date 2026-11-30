/**
 * The `restore` create input of `agentSession`, `workItem` and `machine` (server/src/import/restore.ts), run through each
 * actor's own `onMigrate` and `onCreate` on an in-memory database: the singleton row and the hold are written and
 * nothing else (no effects, no events, no timer, no call to another actor); a session comes back idle with no sandbox,
 * an item without its schedule id; a bad grant or a row for another key writes nothing; and the exported rows'
 * values go back as they were written.
 *
 *   cd server && npx tsx --test ../scripts/import-restore-check.ts
 */
import "./check-secret.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { createGrant } from "../server/src/actors/internal.js";
import { encodeValue, type ExportRow } from "../server/src/export/actor-tables.js";
import { insertRows } from "../server/src/import/rows.js";
import { scrubSessionMeta } from "../server/src/import/scrub.js";
import { registry } from "../server/src/registry.js";

function database(t: TestContext) {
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
	return { sql, db };
}

type Definition = {
	config: { db: { onMigrate(db: unknown): Promise<void> }; onCreate(c: unknown, input: unknown): Promise<void> };
};
const definitions = registry.config.use as unknown as Record<string, Definition>;
const EXPORT_ID = "x_00112233445566aa";

/** An actor's context with nothing but its key and database: a schedule, a client or a log line fails the test. */
async function created(t: TestContext, kind: string, key: string[], input: unknown) {
	const { sql, db } = database(t);
	const definition = definitions[kind]!;
	await definition.config.db.onMigrate(db);
	let destroyed = false;
	const forbidden = (what: string) => () => {
		throw new Error(`a restore must not use ${what}`);
	};
	const c = {
		key,
		db,
		destroy: () => {
			destroyed = true;
		},
		schedule: { at: forbidden("the schedule"), after: forbidden("the schedule"), list: forbidden("the schedule") },
		client: forbidden("other actors"),
		log: { error: forbidden("the error log"), warn: () => {} },
	};
	await definition.config.onCreate(c, input);
	const rows = (table: string) => sql.prepare(`SELECT * FROM "${table}"`).all() as Record<string, unknown>[];
	const nonEmpty = (
		sql
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'")
			.all() as {
			name: string;
		}[]
	)
		.map(row => row.name)
		.filter(name => rows(name).length > 0)
		.sort();
	return { rows, nonEmpty, destroyed: () => destroyed };
}

const restore = (kind: string, key: string[], row: ExportRow, grantKey = key) => ({
	grant: createGrant(kind, grantKey),
	restore: { exportId: EXPORT_ID, row },
});

const sessionMeta = (uid: string, sessionId: string) => ({
	uid,
	sessionId,
	title: "Restored",
	status: "running",
	turns: 3,
	lastOutcome: "completed",
	run: { turn: 3 },
	turnStartedAt: 1,
	sandboxId: "sb_live",
	sandbox: "running",
	cloned: true,
	idleCheck: { id: "old-engine-schedule", at: 2 },
	meter: { since: 1 },
	pendingCopy: { to: "m" },
	backup: { windlassSessionId: "w", size: 10, sha256: "ab", at: 3, turn: 2 },
	repo: { owner: "o", name: "r" },
});

test("a restored session holds its idle meta and the hold, and nothing else", async t => {
	const key = ["u_r", "s_r"];
	const made = await created(
		t,
		"agentSession",
		key,
		restore("agentSession", key, { id: 1, data: JSON.stringify(sessionMeta("u_r", "s_r")) }),
	);
	assert.deepEqual(made.nonEmpty, ["import_hold", "meta"]);
	assert.equal(made.rows("import_hold")[0]!.export_id, EXPORT_ID);
	const meta = JSON.parse(String(made.rows("meta")[0]!.data));
	assert.equal(meta.status, "idle");
	assert.equal(meta.lastOutcome, "interrupted", "a turn that was running is recorded as interrupted");
	assert.equal(meta.run, null);
	assert.equal(meta.sandboxId, null);
	assert.equal(meta.sandbox, "none");
	assert.equal(meta.cloned, false);
	assert.equal(meta.idleCheck, null, "no schedule id of the old engine");
	assert.equal(meta.meter, null);
	assert.equal(meta.pendingCopy, undefined);
	assert.deepEqual(meta.backup, sessionMeta("u_r", "s_r").backup, "the backup is kept: the next turn restores from it");
	assert.deepEqual(meta.repo, { owner: "o", name: "r" });
	assert.equal(meta.turns, 3);
});

test("a session's restore is refused for a bad grant or another key's meta, and writes nothing", async t => {
	const key = ["u_r", "s_r"];
	const row = { id: 1, data: JSON.stringify(sessionMeta("u_r", "s_r")) };
	for (const [why, input] of [
		["a grant for another key", restore("agentSession", key, row, ["u_r", "s_other"])],
		["a grant for another kind", { ...restore("agentSession", key, row), grant: createGrant("workItem", key) }],
		[
			"meta of another session",
			restore("agentSession", key, { id: 1, data: JSON.stringify(sessionMeta("u_r", "s_x")) }),
		],
		["meta of another user", restore("agentSession", key, { id: 1, data: JSON.stringify(sessionMeta("u_x", "s_r")) })],
		["no export id", { grant: createGrant("agentSession", key), restore: { exportId: "nope", row } }],
	] as const) {
		const made = await created(t, "agentSession", key, input);
		assert.deepEqual(made.nonEmpty, [], why);
	}
});

test("an ordinary session creation is unchanged by the restore branch", async t => {
	const key = ["u_r", "s_new"];
	const made = await created(t, "agentSession", key, {
		grant: createGrant("agentSession", key),
		title: "New",
		place: { kind: "hosted" },
		profile: "docker-windlass-sandbox",
		harness: "windlass",
		model: "m",
		createdAt: 5,
	});
	assert.deepEqual(made.nonEmpty, ["meta"], "no hold on an ordinary creation");
	assert.equal(JSON.parse(String(made.rows("meta")[0]!.data)).title, "New");
});

const itemRow = (uid: string, itemId: string): ExportRow => ({
	id: 1,
	revision: 7,
	data: JSON.stringify({ item: { id: itemId, state: "review" }, meta: { uid } }),
	due: JSON.stringify({ id: "old-engine-schedule", at: 9 }),
	issue_checked_at: 4,
});

test("a restored item holds its row without a schedule id, and the hold; no effect or event", async t => {
	const key = ["u_r", "i_r"];
	const made = await created(t, "workItem", key, restore("workItem", key, itemRow("u_r", "i_r")));
	assert.deepEqual(made.nonEmpty, ["import_hold", "item"]);
	const [item] = made.rows("item");
	assert.equal(item!.due, null);
	assert.equal(item!.revision, 7);
	assert.equal(item!.issue_checked_at, 4);
	for (const [why, input] of [
		["a bad grant", restore("workItem", key, itemRow("u_r", "i_r"), ["u_r", "i_x"])],
		["another item's row", restore("workItem", key, itemRow("u_r", "i_x"))],
		["another user's row", restore("workItem", key, itemRow("u_x", "i_r"))],
	] as const)
		assert.deepEqual((await created(t, "workItem", key, input)).nonEmpty, [], why);
});

const machineRow: ExportRow = {
	id: 1,
	name: "laptop",
	version: "1.2.3",
	public_key: "MCowBQYDK2VwAyEA",
	created: 100,
	seen: null,
	removed_at: 200,
	remove_sandboxes: 0,
	offset: 0,
	duplicate: null,
	report: null,
	protocol: 2,
	host: null,
};

test("a restored machine holds its row and the hold, arms no expiry and asks the account nothing", async t => {
	const key = ["u_r", "m_0123456789abcdef"];
	const made = await created(t, "machine", key, restore("machine", key, machineRow));
	assert.equal(made.destroyed(), false);
	assert.deepEqual(made.nonEmpty, ["import_hold", "machine"]);
	assert.equal(made.rows("machine")[0]!.removed_at, 200);
	const refused = await created(t, "machine", key, restore("machine", key, machineRow, ["u_r", "m_fedcba9876543210"]));
	assert.equal(refused.destroyed(), true, "a machine with a bad grant is removed at once, as before");
	assert.deepEqual(refused.nonEmpty, []);
});

test("rows go back as exported: tagged integers and blobs, defaults for columns the export lacks", async t => {
	const { sql, db } = database(t);
	sql.exec("CREATE TABLE r (id INTEGER PRIMARY KEY, big INTEGER, blob BLOB, text TEXT, added TEXT DEFAULT 'd')");
	const exported = { id: 1, big: encodeValue(2n ** 62n), blob: encodeValue(new Uint8Array([1, 2, 3])), text: "t" };
	assert.deepEqual(await insertRows(db, "r", [exported, exported]), { inserted: 1, skipped: 1 });
	const read = sql.prepare("SELECT * FROM r");
	read.setReadBigInts(true);
	const [row] = read.all() as Record<string, unknown>[];
	assert.equal(row!.big, 2n ** 62n);
	assert.deepEqual([...(row!.blob as Uint8Array)], [1, 2, 3]);
	assert.equal(row!.added, "d");
	await assert.rejects(insertRows(db, "r", [{ id: 2, gone: 1 }]), /no column gone/);
});

test("scrubbing an idle session's meta keeps its last outcome", () => {
	assert.equal(scrubSessionMeta({ status: "idle", lastOutcome: "completed" }).lastOutcome, "completed");
});
