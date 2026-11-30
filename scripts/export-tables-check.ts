/**
 * The export's reads of an actor's SQLite (server/src/export/actor-tables.ts) and who may make them
 * (server/src/export/actions.ts), on in-memory databases: paging in key order with row and byte caps, append-only
 * bounds, sealed values left as ciphertext, and an export token that reaches the export actions and nothing else.
 *
 *   cd server && npx tsx --test ../scripts/export-tables-check.ts
 */
import "./check-secret.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { user } from "../server/src/actors/user.js";
import { EXPORT_SUBJECT, requireService, requireServiceConnection, requireServiceFor } from "../server/src/auth.js";
import { exportPage, exportSchema } from "../server/src/export/actions.js";
import { encodeValue, type ExportRow, readPage, readSchema, sealedKeyId } from "../server/src/export/actor-tables.js";
import type { ExportSpec } from "../server/src/export/spec.js";
import { userSpec } from "../server/src/export/specs/user.js";
import { sealSecret } from "../server/src/repo-secrets.js";
import { createSealer } from "../server/src/signin/seal.js";
import { issueServiceToken } from "../server/src/tokens.js";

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

const spec: ExportSpec = {
	type: "test",
	version: 3,
	tables: {
		pairs: { class: "keep" },
		log: { class: "keep", appendOnly: "seq" },
		single: { class: "keep", snapshot: true },
		loose: { class: "queue" },
		cache: { class: "derived" },
		nonce: { class: "transient" },
	},
};

function fill(sql: DatabaseSync) {
	sql.exec(`
		CREATE TABLE pairs (a TEXT NOT NULL, b INTEGER NOT NULL, v TEXT, PRIMARY KEY (a, b));
		CREATE TABLE log (seq INTEGER PRIMARY KEY, item TEXT NOT NULL);
		CREATE TABLE single (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT);
		CREATE TABLE loose (at INTEGER, note TEXT);
		CREATE TABLE cache (k TEXT PRIMARY KEY);
		CREATE TABLE nonce (k TEXT PRIMARY KEY);
		INSERT INTO single VALUES (1, '{"n":1}');
		INSERT INTO cache VALUES ('x');
	`);
	for (const a of ["x", "y", "z"])
		for (let b = 1; b <= 4; b++) sql.prepare("INSERT INTO pairs VALUES (?,?,?)").run(a, b, `${a}${b}`);
	for (let seq = 1; seq <= 10; seq++) sql.prepare("INSERT INTO log VALUES (?, ?)").run(seq, "i".repeat(1000));
	for (let at = 1; at <= 5; at++) sql.prepare("INSERT INTO loose VALUES (?, ?)").run(at % 2, `n${at}`);
}

async function drain(db: Parameters<typeof readPage>[0], table: string, options: Parameters<typeof readPage>[4]) {
	const pages: ExportRow[][] = [];
	let after: unknown = null;
	do {
		const page = await readPage(db, spec, table, after, options);
		pages.push(page.rows);
		after = page.next;
	} while (after);
	return pages;
}

test("the schema lists exported tables only, with SQLite's columns and keys, bounds and snapshot rows", async t => {
	const { sql, db } = database(t);
	fill(sql);
	const schema = await readSchema(db, spec);
	assert.equal(schema.version, 3);
	assert.deepEqual(
		schema.tables.map(table => [table.name, table.pk, table.rows]),
		[
			["log", ["seq"], 10],
			["loose", [], 5],
			["pairs", ["a", "b"], 12],
			["single", ["id"], 1],
		],
	);
	assert.deepEqual(schema.tables.find(table => table.name === "pairs")!.columns, [
		["a", "TEXT"],
		["b", "INTEGER"],
		["v", "TEXT"],
	]);
	assert.deepEqual(schema.bounds, { log: 10 });
	assert.deepEqual(schema.snapshot, { single: [{ id: 1, data: '{"n":1}' }] });
});

test("pages follow the primary key across a composite key, capped by rows", async t => {
	const { sql, db } = database(t);
	fill(sql);
	const pages = await drain(db, "pairs", { rows: 5 });
	assert.deepEqual(
		pages.map(page => page.length),
		[5, 5, 2],
	);
	assert.deepEqual(
		pages.flat().map(row => row.v),
		["x1", "x2", "x3", "x4", "y1", "y2", "y3", "y4", "z1", "z2", "z3", "z4"],
	);
	// A table without a primary key pages by rowid; the rowid is not part of the row.
	const loose = await drain(db, "loose", { rows: 2 });
	assert.deepEqual(
		loose.flat().map(row => row.note),
		["n1", "n2", "n3", "n4", "n5"],
	);
	assert.deepEqual(Object.keys(loose[0]![0]!), ["at", "note"]);
});

test("a page stops at its byte cap, and a row larger than the cap still comes alone", async t => {
	const { sql, db } = database(t);
	fill(sql);
	// Each log row is a little over 1,000 bytes of JSON.
	const pages = await drain(db, "log", { bytes: 2_500 });
	assert.deepEqual(
		pages.map(page => page.length),
		[2, 2, 2, 2, 2],
	);
	for (const page of pages) assert.ok(Buffer.byteLength(JSON.stringify(page)) < 2_600);
	const tiny = await drain(db, "log", { bytes: 10 });
	assert.equal(tiny.length, 10);
	assert.ok(tiny.every(page => page.length === 1));
});

test("an append-only table is read up to the bound its schema read gave, however much is written meanwhile", async t => {
	const { sql, db } = database(t);
	fill(sql);
	const { bounds } = await readSchema(db, spec);
	const rows: ExportRow[] = [];
	let after: unknown = null;
	let seq = 11;
	do {
		const page = await readPage(db, spec, "log", after, { rows: 3, upTo: bounds.log });
		rows.push(...page.rows);
		after = page.next;
		// The actor keeps writing between pages.
		sql.prepare("INSERT INTO log VALUES (?, 'later')").run(seq++);
	} while (after);
	assert.deepEqual(
		rows.map(row => row.seq),
		[1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
	);
	await assert.rejects(readPage(db, spec, "pairs", null, { upTo: 3 }), /has no bound/);
});

test("only exported tables can be read, and a cursor must fit the key", async t => {
	const { sql, db } = database(t);
	fill(sql);
	for (const table of ["cache", "nonce", "missing", "pairs; DROP TABLE log", 7])
		await assert.rejects(readPage(db, spec, table, null), /exports no table/);
	await assert.rejects(readPage(db, spec, "pairs", ["x"]), /does not fit/);
	await assert.rejects(readPage(db, spec, "pairs", ["x", { evil: 1 }]), /not an exported one/);
	await assert.rejects(readPage(db, spec, "pairs", null, { rows: 0 }), /bad page limit/);
	// A cursor taken from a page resumes exactly after it.
	const first = await readPage(db, spec, "pairs", null, { rows: 6 });
	assert.deepEqual(first.next, ["y", 2]);
	assert.deepEqual((await readPage(db, spec, "pairs", first.next, { rows: 1 })).rows, [{ a: "y", b: 3, v: "y3" }]);
});

test("values keep their SQLite form: big integers and blobs are tagged", () => {
	assert.equal(encodeValue(5n), 5);
	assert.deepEqual(encodeValue(2n ** 60n), { $int: "1152921504606846976" });
	assert.deepEqual(encodeValue(new Uint8Array([1, 2, 255])), { $b64: "AQL/" });
	assert.equal(encodeValue(null), null);
	assert.equal(encodeValue(1.5), 1.5);
});

test("sealed values are exported as the ciphertext they are stored as, with their key id readable", async t => {
	const { db } = database(t);
	assert.ok("db" in user.config);
	await user.config.db.onMigrate(db as never);
	const sealer = createSealer(Buffer.alloc(32, 7));
	const plaintext = "ghp_export_must_never_open_this";
	const sealed = sealSecret(sealer, "u_a", "github:1", "TOKEN", plaintext);
	await db.execute(
		"INSERT INTO repo_secret (project, name, label, scope, sealed, updated_at) VALUES (?,?,?,?,?,?)",
		"github:1",
		"TOKEN",
		"repo",
		"setup",
		sealed,
		1,
	);
	const page = await readPage(db, userSpec, "repo_secret", null);
	assert.equal(page.rows[0]!.sealed, sealed);
	assert.ok(!JSON.stringify(page).includes(plaintext));
	assert.equal(sealedKeyId(page.rows[0]!.sealed!), sealed.split(".")[1]);
	assert.equal(sealedKeyId("not sealed"), null);
	// Live and transient tables of the real spec are not readable at all.
	await assert.rejects(readPage(db, userSpec, "usage_hold", null), /exports no table/);
	await assert.rejects(readPage(db, userSpec, "github_nonce", null), /exports no table/);
	const schema = await readSchema(db, userSpec);
	assert.ok(schema.tables.some(table => table.name === "sessions"));
	assert.ok(!schema.tables.some(table => table.name === "kept_sandbox"));
});

test("an export token reaches the export actions and no other internal action", async t => {
	const { sql, db } = database(t);
	fill(sql);
	const as = (subject: string) => ({ key: ["u_a"], conn: { params: { token: issueServiceToken(subject) } }, db });
	const exporter = as(EXPORT_SUBJECT);
	const caller = as("call");
	requireServiceFor(exporter, EXPORT_SUBJECT);
	requireServiceConnection(exporter, "call");
	requireServiceConnection(caller, "call");
	assert.throws(() => requireService(exporter), /internal/);
	assert.throws(() => requireServiceFor(exporter, "call"), /internal/);
	assert.throws(() => requireServiceConnection(as("billing"), "call"), /internal/);
	assert.equal((await exportSchema(exporter as never, spec)).tables.length, 4);
	assert.equal(
		(await exportPage(exporter as never, spec, { table: "pairs", after: null, options: { rows: 2 } })).rows.length,
		2,
	);
	await assert.rejects(exportSchema(caller as never, spec), /internal/);
	await assert.rejects(exportPage(caller as never, spec, { table: "pairs", after: null }), /internal/);
	// A refusal of the read itself is a stable UserError for the caller.
	await assert.rejects(exportPage(exporter as never, spec, { table: "cache", after: null }), (error: Error) => {
		assert.equal((error as { code?: string }).code, "bad_request");
		return true;
	});
});
