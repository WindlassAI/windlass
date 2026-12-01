/**
 * The import's per-row rules (server/src/import/policy.ts, actor-rows.ts) on each actor type's own schema, in memory:
 * what the import script expects to read back is what the actor writes, table by table, for every rule a restore
 * applies (the token generation, idle sessions, cleared NOT NULL columns, billing marked sent, machines removed or
 * kept); schedule-handle tables are refused; a held type takes rows only for the export that holds it; only the
 * import's token reaches the actions; and what a partial restore takes of an export. Every write goes through the import's own sender (`writeRows`), each call
 * measured as RivetKit encodes it against the registry's incoming limit, at the sizes of a live export: a session with
 * thousands of timeline items and items larger than one call, an account with many sessions, and a session's inbox
 * whose columns were added by later migrations (so its rows come out in another column order than a new table's).
 *
 *   cd server && npx tsx --test ../scripts/import-rows-check.ts
 */
import "./check-secret.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { IMPORT_SUBJECT } from "../server/src/auth.js";
import type { ExportRow } from "../server/src/export/actor-tables.js";
import { EXPORT_SPECS } from "../server/src/export/specs/index.js";
import { CALL_BYTES, expected, orphanIndexRows, pages, withoutOrphans, writeRows } from "../server/src/import/cli.js";
import {
	type ColumnInfo,
	type ImportPart,
	importFinish,
	importPart,
	importRows,
	importedTables,
} from "../server/src/import/actor-rows.js";
import { rowParts, wireBytes } from "../server/src/import/wire.js";
import { type ImportPolicy, importRow } from "../server/src/import/policy.js";
import { migratedColumns } from "../server/src/import/schema.js";
import { listFiles, untar } from "../server/src/import/read.js";
import { tarWriter } from "../server/src/export/writer.js";
import { actorOfPath, mergedRows, planFor, type Scope } from "../server/src/import/scope.js";
import { registry } from "../server/src/registry.js";
import { issueServiceToken } from "../server/src/tokens.js";

const EXPORT_ID = "x_aabbccddeeff0011";
/** RivetKit's limit on an incoming action (registry.ts), and its encoder for an action's arguments. */
const LIMIT = (registry.config as { maxIncomingMessageSize: number }).maxIncomingMessageSize;
const rivetkit = createRequire(createRequire(import.meta.url).resolve("../server/node_modules/rivetkit/package.json"));
const cbor = rivetkit("cbor-x") as { encode(value: unknown): Uint8Array };
/** An action's request as the client sends it: the arguments as CBOR (in a BARE envelope of a few bytes). */
const requestBytes = (args: unknown[]) => cbor.encode(args).byteLength;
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

type Calls = { rows: number; parts: number; largest: number };
/** The calls of the last `roundTrip`. */
let lastCalls: Calls = { rows: 0, parts: 0, largest: 0 };

/** The actor's import actions called directly, each call's request measured and refused past the limit as RivetKit does. */
function direct(c: Awaited<ReturnType<typeof actor>>["c"], type: string, calls: Calls) {
	const spec = EXPORT_SPECS[type]!;
	const measure = (args: unknown[]) => {
		const bytes = requestBytes(args);
		calls.largest = Math.max(calls.largest, bytes);
		if (bytes > LIMIT) throw new Error(`Incoming message too long. Exceeded limit of ${LIMIT} bytes (${bytes})`);
		assert.ok(wireBytes(args) >= bytes, "the import's bound is above the encoded size");
	};
	return {
		internalImportRows: async (exportId: string, table: string, rows: ExportRow[]) => {
			measure([exportId, table, rows]);
			calls.rows++;
			return importRows(c, spec, { exportId, table, rows });
		},
		internalImportPart: async (exportId: string, table: string, part: ImportPart) => {
			measure([exportId, table, part]);
			calls.parts++;
			return importPart(c, spec, { exportId, table, part });
		},
	};
}

/** Writes rows as the import does and compares what the actor reads back with what the import expects. */
async function roundTrip(t: TestContext, type: string, table: string, rows: ExportRow[], policy = POLICY) {
	const { c, slept } = await actor(t, type);
	const columns = (await migratedColumns(type))[table]!;
	const formed = rows.map(row => importRow(type, table, row, policy, columns)).filter((r): r is ExportRow => !!r);
	const calls: Calls = { rows: 0, parts: 0, largest: 0 };
	await writeRows(direct(c, type, calls), EXPORT_ID, table, formed);
	const back = await importFinish(c, EXPORT_SPECS[type]!, EXPORT_ID);
	const want = expected(formed, columns);
	assert.equal(back.counts[table], want.count, `${type}.${table}: rows read back`);
	assert.equal(back.sha256[table], want.sha256, `${type}.${table}: hash read back`);
	assert.equal(slept(), 1, "finishing puts the actor to sleep");
	lastCalls = calls;
	return formed;
}

/** A timeline item of about `bytes` bytes of JSON, with text outside the BMP so pieces may fall inside a pair. */
function timelineItem(seq: number, bytes: number): ExportRow {
	const text = "Ran the tests 🧪 and read the log. ".repeat(Math.max(1, Math.ceil(bytes / 36)));
	return {
		seq,
		turn: Math.floor(seq / 40) + 1,
		kind: "tool.result",
		at: 1_760_000_000_000 + seq,
		item: JSON.stringify({ kind: "tool.result", seq, output: text.slice(0, bytes) }),
	};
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
	const present = new Set(["user/u", "agentSession/u/s_1"]);
	const index = { sessions: [{ id: "s_1" }, { id: "s_2" }], items: [], machines: [] };
	assert.deepEqual(orphanIndexRows("u", index, present), [
		{ type: "agentSession", key: ["u", "s_2"], detail: "user.sessions names an actor the export lacks; left out" },
	]);
	assert.deepEqual(withoutOrphans("u", index, present).sessions, [{ id: "s_1" }]);
});

test("a partial restore's scope: a user's own actors restored, directories merged by the user's rows", () => {
	const users: Scope = { kind: "users", uids: new Set(["u_a"]) };
	assert.equal(planFor(users, "user", ["u_a"]), "restore");
	assert.equal(planFor(users, "agentSession", ["u_a", "s"]), "restore");
	assert.equal(planFor(users, "agentSession", ["u_b", "s"]), "skip");
	assert.equal(planFor(users, "accountIdentities", ["platform"]), "merge");
	assert.equal(planFor(users, "githubInbox", ["123"]), "skip", "a shared queue is not restored with one user");
	const sessions: Scope = { kind: "sessions", sessions: [["u_a", "s_1"]] };
	assert.equal(planFor(sessions, "agentSession", ["u_a", "s_1"]), "restore");
	assert.equal(planFor(sessions, "agentSession", ["u_a", "s_2"]), "skip");
	assert.equal(planFor(sessions, "user", ["u_a"]), "skip", "the account is only told of the session");
	assert.equal(planFor({ kind: "all" }, "githubInbox", ["123"]), "restore");

	const uids = new Set(["u_a"]);
	const identities = [
		{ provider: "google", sub: "1", uid: "u_a" },
		{ provider: "google", sub: "2", uid: "u_b" },
	];
	assert.deepEqual(mergedRows("accountIdentities", "login_identity", identities, uids, {}), [identities[0]]);
	const install = [{ id: 1, owner: "u_a" }];
	const all = { install, mapping: [{ id: "C1" }], thread: [{ uid: "u_a" }, { uid: "u_b" }] };
	assert.deepEqual(mergedRows("slackWorkspace", "install", install, uids, all), install);
	assert.deepEqual(mergedRows("slackWorkspace", "mapping", all.mapping, uids, all), all.mapping);
	assert.deepEqual(mergedRows("slackWorkspace", "thread", all.thread, uids, all), [{ uid: "u_a" }]);
	assert.deepEqual(
		mergedRows("slackWorkspace", "mapping", all.mapping, new Set(["u_b"]), all),
		[],
		"another owner's channel mappings stay out",
	);
	assert.deepEqual(mergedRows("githubHooks", "sweeps", [{ singleton: 1 }], uids, {}), []);
	assert.deepEqual(mergedRows("surfaceAccounts", "tenant", [{ id: 1, name: "t" }], uids, {}), [{ id: 1, name: "t" }]);
	assert.deepEqual(actorOfPath("actors/agentSession/u_a/s%2F1"), { type: "agentSession", key: ["u_a", "s/1"] });
});

test("a long timeline with items larger than one call: every call under the limit, read back as written", async t => {
	// A live session: 3,600 items, 7 MB in all, a few of 100 KB and two larger than one call (400 KB and 1.5 MB).
	const sizes = new Map([
		[100, 100_000],
		[900, 100_000],
		[1_800, 400_000],
		[2_700, 1_500_000],
		[3_599, 120_000],
	]);
	const rows = Array.from({ length: 3_600 }, (_, i) => timelineItem(i + 1, sizes.get(i) ?? 1_200));
	const total = rows.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)), 0);
	assert.ok(total > 6_000_000, `${total} bytes`);
	await roundTrip(t, "agentSession", "timeline", rows);
	assert.ok(lastCalls.parts >= 2 + 8, `the two large items went as parts (${lastCalls.parts} parts)`);
	assert.ok(lastCalls.largest <= LIMIT, `largest call ${lastCalls.largest} bytes`);
	assert.ok(lastCalls.rows + lastCalls.parts > total / LIMIT, `${lastCalls.rows} pages, ${lastCalls.parts} parts`);
});

test("an account with many sessions: its index goes in pages under the limit", async t => {
	// 136 sessions, each summary as a busy account's: title, repository, pull request, last outcome, usage.
	const rows = Array.from({ length: 136 }, (_, i) => ({
		id: `s_${i.toString(16).padStart(20, "0")}`,
		created_at: 1_750_000_000_000 + i,
		summary: JSON.stringify({
			id: `s_${i}`,
			status: i % 3 ? "idle" : "running",
			title: `Session ${i}: ${"fix the flaky deploy check and tidy the runner logs ".repeat(8)}`,
			repository: { owner: "acme", name: "platform", branch: `fix/${i}` },
			pullRequest: { number: 1000 + i, url: `https://github.com/acme/platform/pull/${1000 + i}` },
			lastPrompt: "x".repeat(2_000),
		}),
		key: null,
		sent: null,
		launch_until: null,
		launch_claim: null,
		disconnect_pending: 0,
		changed: i,
	}));
	assert.ok(Buffer.byteLength(JSON.stringify(rows)) > LIMIT, "the index alone is larger than one call");
	const formed = await roundTrip(t, "user", "sessions", rows);
	assert.ok(lastCalls.rows >= 2, `${lastCalls.rows} pages`);
	assert.ok(formed.every(row => JSON.parse(String(row.summary)).status === "idle"));
});

/** A session's inbox as an old session holds it: the columns later migrations added come last. */
const OLD_INBOX_ORDER = [
	"key",
	"item",
	"title",
	"text",
	"agent",
	"max_steps",
	"fetch_base",
	"starts_run",
	"state",
	"turn",
	"slot",
	"ended",
	"at",
	"checkout",
	"asks_left",
	"untrusted",
	"unsandboxed",
	"fresh",
	"budget",
];

test("inbox rows of a session whose columns were added later read back as written", async t => {
	const columns = (await migratedColumns("agentSession")).inbox!;
	const values: ExportRow = {
		key: "deliver:i_1:1",
		item: "i_1",
		title: "Fix the light",
		text: "Build the change the plan describes. ".repeat(40),
		agent: "builder",
		max_steps: 60,
		fetch_base: "main",
		starts_run: 1,
		state: "ended",
		turn: 3,
		slot: "slot-1",
		ended: JSON.stringify({ kind: "turn.ended", outcome: "done" }),
		at: 1_760_000_000_000,
		checkout: null,
		asks_left: 2,
		untrusted: JSON.stringify(["an issue comment"]),
		unsandboxed: 0,
		fresh: JSON.stringify({ text: "The whole task.", untrusted: [], unsandboxed: false }),
		budget: JSON.stringify({ tokens: 1_000_000 }),
	};
	const old = (row: ExportRow) => Object.fromEntries(OLD_INBOX_ORDER.map(name => [name, row[name]!])) as ExportRow;
	const rows = [1, 2, 3].map(n => old({ ...values, key: `deliver:i_1:${n}`, turn: n }));
	assert.notDeepEqual(
		Object.keys(rows[0]!),
		columns.map(column => column.name),
		"the exported rows' columns are in another order than a new table's",
	);
	// And one from before the later columns, exported by an older build: the target fills their defaults. (In key
	// order, as an export reads a table and the actor reads it back.)
	const { checkout, asks_left, untrusted, unsandboxed, fresh, budget, ...before } = old({ ...values, key: "d:0" });
	void [checkout, asks_left, untrusted, unsandboxed, fresh, budget];
	await roundTrip(t, "agentSession", "inbox", [before, ...rows]);
	// The hash of the rows as sent, in their own column order, is what the import compared before: not what reads back.
	const naive = createHash("sha256");
	for (const row of rows) naive.update(`${JSON.stringify(row)}\n`);
	assert.notEqual(naive.digest("hex"), expected(rows, columns).sha256);
});

test("every table of every type, its rows in reverse column order, reads back as written", async t => {
	for (const [type, spec] of Object.entries(EXPORT_SPECS)) {
		const schema = await migratedColumns(type);
		for (const table of importedTables(spec)) {
			if (!schema[table]) continue;
			const row = Object.fromEntries(schema[table].map(column => [column.name, sample(column)]).reverse()) as ExportRow;
			if (type === "user" && table === "token_generation") row.id = 1;
			try {
				await roundTrip(t, type, table, [row]);
			} catch (error) {
				throw new Error(`${type}.${table}: ${(error as Error).message}`);
			}
		}
	}
});

/** A value a column takes: a number for a numeric column (1 for a CHECK (id = 1) key), text otherwise. */
function sample(column: ColumnInfo): ExportRow[string] {
	if (/INT|REAL|FLOA|DOUB|NUM/i.test(column.type)) return 1;
	return column.notnull || column.pk ? `${column.name}-value` : null;
}

test("parts: joined whole once the last is in, nothing written before; out of order or lost, the row is refused", async t => {
	const spec = EXPORT_SPECS.agentSession!;
	const { c } = await actor(t, "agentSession");
	const row = timelineItem(1, 700_000);
	const parts = rowParts(row, CALL_BYTES, "p1");
	assert.ok(parts.length >= 3, `${parts.length} parts`);
	assert.equal(parts.map(part => part.data).join(""), JSON.stringify(row), "the parts join to the row");
	for (const part of parts) assert.ok(requestBytes([EXPORT_ID, "timeline", part]) <= LIMIT);
	for (const part of parts.slice(0, -1)) await importPart(c, spec, { exportId: EXPORT_ID, table: "timeline", part });
	const half = await importFinish(c, spec, EXPORT_ID);
	assert.equal(half.counts.timeline, 0, "nothing of the row is written before its last part");
	await assert.rejects(
		importPart(c, spec, { exportId: EXPORT_ID, table: "timeline", part: { ...parts.at(-1)!, id: "other" } }),
		code("bad_request"),
	);
	// The parts were dropped with the refusal: the last one alone is refused too.
	await assert.rejects(
		importPart(c, spec, { exportId: EXPORT_ID, table: "timeline", part: parts.at(-1)! }),
		code("bad_request"),
	);
	for (const part of parts) await importPart(c, spec, { exportId: EXPORT_ID, table: "timeline", part });
	assert.equal((await importFinish(c, spec, EXPORT_ID)).counts.timeline, 1);
	await assert.rejects(
		importPart(c, spec, { exportId: "x_ffffffffffffffff", table: "timeline", part: parts[0]! }),
		code("import_conflict"),
	);
	await assert.rejects(
		importPart(c, spec, { exportId: EXPORT_ID, table: "outbox_schedule", part: parts[0]! }),
		code("bad_request"),
	);
	// A piece never ends inside a surrogate pair, at any budget.
	const emoji = { item: "🧪".repeat(5_000) };
	for (const budget of [20_000, 20_001, 20_002])
		assert.equal(
			rowParts(emoji, budget, "e")
				.map(part => part.data)
				.join(""),
			JSON.stringify(emoji),
		);
});

test("an export's tar stream unpacks as written, long names included; a path out of the export is refused", async t => {
	const chunks: Buffer[] = [];
	const writer = tarWriter({
		write: (chunk: Buffer, done: (error?: Error | null) => void) => (chunks.push(chunk), done()),
	});
	const long = `actors/agentSession/${"u".repeat(60)}/${"s%2F".repeat(30)}.jsonl`;
	await writer.file("manifest.json", Buffer.from('{"format":"windlass-export"}\n'));
	await writer.file(long, Buffer.from("x".repeat(1500)));
	await writer.close();
	const root = await mkdtemp(join(tmpdir(), "wlp-untar-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await untar(Buffer.concat(chunks), root);
	assert.deepEqual((await listFiles(root)).sort(), [long, "manifest.json"].sort());
	assert.equal(await readFile(join(root, long), "utf8"), "x".repeat(1500));
	const evil: Buffer[] = [];
	const header = Buffer.alloc(512);
	header.write("../escape", 0);
	header.write("0000644\0", 100);
	header.write("00000000001\0", 124);
	header.write("0", 156);
	evil.push(header, Buffer.alloc(512), Buffer.alloc(1024));
	await assert.rejects(untar(Buffer.concat(evil), root), /not an export's/);
});
