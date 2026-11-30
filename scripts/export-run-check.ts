/**
 * An export run (server/src/export/run.ts, writer.ts) over in-memory actors: the per-actor file and its end line,
 * table hashes, the manifest's sealing key ids and bucket listing, file splitting, orphan index rows, the tar stream
 * and the engine's key form.
 *
 *   cd server && npx tsx --test ../scripts/export-run-check.ts
 */
import "./check-secret.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { agentSession } from "../server/src/actors/agent-session.js";
import { machine } from "../server/src/actors/machine.js";
import { user } from "../server/src/actors/user.js";
import { REMOVED_MACHINE_KEEP_MS } from "../server/src/contract.js";
import { readPage, readSchema } from "../server/src/export/actor-tables.js";
import { actorKey, actorPath, type ExportHandle, ExportRun, pathPart } from "../server/src/export/run.js";
import { EXPORT_SPECS } from "../server/src/export/specs/index.js";
import { directoryWriter, tarWriter, type WrittenFile } from "../server/src/export/writer.js";
import { sealSecret } from "../server/src/repo-secrets.js";
import { createSealer } from "../server/src/signin/seal.js";

function scratch(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "export-run-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

async function migrated(t: TestContext, definition: { config: unknown }) {
	const sql = new DatabaseSync(":memory:");
	t.after(() => sql.close());
	const execute = async <Row>(query: string, ...args: unknown[]) =>
		sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
	const db = {
		execute,
		transaction: async <T>(fn: (tx: { execute: typeof execute }) => Promise<T>) => fn({ execute }),
	};
	await (definition.config as { db: { onMigrate(db: unknown): Promise<void> } }).db.onMigrate(db);
	return { sql, db };
}

/** A handle that reads the database in process, as the actor's export actions do. */
function handle(type: string, db: Parameters<typeof readSchema>[0], calls: string[] = []): ExportHandle {
	const spec = EXPORT_SPECS[type]!;
	return {
		schema: () => readSchema(db, spec),
		page: (table, after, options) => {
			calls.push(`${table}:${options.upTo ?? "-"}`);
			return readPage(db, spec, table, after, options);
		},
	};
}

const lines = (dir: string, path: string) =>
	readFileSync(join(dir, path), "utf8")
		.trimEnd()
		.split("\n")
		.map(line => JSON.parse(line) as Record<string, unknown>);

test("an actor's file holds its schema, its rows in key order and an end line whose hashes match the rows", async t => {
	const out = scratch(t);
	const { sql, db } = await migrated(t, user);
	const sealer = createSealer(Buffer.alloc(32, 9));
	const sealed = sealSecret(sealer, "u_a", "github:1", "TOKEN", "plaintext-value");
	sql.prepare("INSERT INTO repo_secret VALUES (?,?,?,?,?,?)").run("github:1", "TOKEN", "repo", "setup", sealed, 1);
	sql.prepare("INSERT INTO sessions (id, created_at, summary, changed) VALUES (?,?,?,?)").run("s_1", 1, "{}", 5);
	sql.prepare("INSERT INTO sessions (id, created_at, summary) VALUES (?,?,?)").run("s_gone", 2, "{}");
	sql.prepare("INSERT INTO github_nonce VALUES ('n', 'v', 1, 2)").run();
	sql
		.prepare(
			"INSERT INTO attachments (id, item, session, step_key, sha256, key, bytes, width, height, state, at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
		)
		.run("a_1", "i_1", "s_1", "k", "abc", "attachments/u_a/i_1/a_1.png", 33, 1, 1, "kept", 1);
	for (let id = 1; id <= 7; id++)
		sql
			.prepare("INSERT INTO usage_entry (day, session, hold, kind, seconds, at) VALUES (1, 's_1', ?, 'turn', 1, 1)")
			.run(`h${id}`);
	const calls: string[] = [];
	const run = new ExportRun(directoryWriter(out), {
		page: { rows: 3, bytes: 1 << 20 },
		pauseMs: 0,
		bucketPrefix: "p/",
	});
	run.listedActor("user", ["u_a"]);
	run.listedActor("agentSession", ["u_a", "s_1"]);
	run.listedActor("agentSession", ["u_a", "s_new"]);
	await run.exportActor("user", ["u_a"], handle("user", db, calls));

	const file = lines(out, "actors/user/u_a.jsonl");
	assert.deepEqual(file[0]!.key, ["u_a"]);
	assert.equal(file[0]!.t, "actor");
	const schema = file[0]!.schema as { tables: Record<string, [string, string][]>; bounds: Record<string, number> };
	assert.ok(schema.tables.sessions!.some(([name]) => name === "changed"));
	assert.ok(!("github_nonce" in schema.tables) && !("kept_sandbox" in schema.tables));
	assert.deepEqual(schema.bounds, { usage_entry: 7 });
	// Append-only usage_entry was paged to its bound, three rows at a time.
	assert.deepEqual(
		calls.filter(call => call.startsWith("usage_entry")),
		["usage_entry:7", "usage_entry:7", "usage_entry:7"],
	);
	const rows = file.filter(line => line.t === "row") as { table: string; row: Record<string, unknown> }[];
	assert.deepEqual(
		rows.filter(line => line.table === "sessions").map(line => line.row.id),
		["s_1", "s_gone"],
	);
	assert.equal(rows.find(line => line.table === "repo_secret")!.row.sealed, sealed);
	assert.ok(!readFileSync(join(out, "actors/user/u_a.jsonl"), "utf8").includes("plaintext-value"));
	const end = file.at(-1) as { t: string; counts: Record<string, number>; sha256: Record<string, string> };
	assert.equal(end.t, "end");
	assert.equal(end.counts.usage_entry, 7);
	assert.equal(end.counts.sessions, 2);
	const hash = createHash("sha256");
	for (const line of rows.filter(line => line.table === "sessions")) hash.update(`${JSON.stringify(line.row)}\n`);
	assert.equal(end.sha256.sessions, hash.digest("hex"));

	run.orphans(new Set(["user", "agentSession"]), new Set(["u_a"]));
	const manifest = run.manifest({ exportId: "x_test" }) as ReturnType<ExportRun["manifest"]>;
	assert.deepEqual(manifest.sealing.keyIds, [sealed.split(".")[1]]);
	assert.deepEqual(manifest.sealing.byColumn, { "user.repo_secret.sealed": 1 });
	assert.deepEqual(manifest.actorTypes.user!.instances, 1);
	const written = manifest.files["actors/user/u_a.jsonl"] as WrittenFile;
	assert.equal(
		written.sha256,
		createHash("sha256")
			.update(readFileSync(join(out, "actors/user/u_a.jsonl")))
			.digest("hex"),
	);
	assert.deepEqual(run.bucket, [
		{ key: "attachments/u_a/i_1/a_1.png", size: 33, sha256: "abc", type: "user", actor: ["u_a"] },
	]);
	assert.deepEqual(
		run.problems.map(problem => [problem.kind, problem.key?.join("/")]),
		[
			["orphan-index", "u_a/s_gone"],
			["orphan-actor", "u_a/s_new"],
		],
	);
});

test("a removed machine is no orphan while its actor is kept for its runner; one kept past that is", async t => {
	const out = scratch(t);
	const run = new ExportRun(directoryWriter(out), { page: { rows: 10, bytes: 1 << 20 }, pauseMs: 0, bucketPrefix: "" });
	const { db: index } = await migrated(t, user);
	run.listedActor("user", ["u_a"]);
	await run.exportActor("user", ["u_a"], handle("user", index));
	for (const [id, removedAt] of [
		["m_recent", Date.now() - 60_000],
		["m_stale", Date.now() - REMOVED_MACHINE_KEEP_MS - 3 * 86_400_000],
		["m_live", null],
	] as const) {
		const { sql, db } = await migrated(t, machine);
		sql
			.prepare(
				"INSERT INTO machine (id, name, version, public_key, created, removed_at) VALUES (1, 'Mac', '0.9.0', 'k', 1, ?)",
			)
			.run(removedAt);
		run.listedActor("machine", ["u_a", id]);
		await run.exportActor("machine", ["u_a", id], handle("machine", db));
	}
	run.orphans(new Set(["user", "machine"]), new Set(["u_a"]));
	assert.deepEqual(
		run.problems.map(problem => [problem.kind, problem.key?.join("/")]),
		[
			["orphan-actor", "u_a/m_stale"],
			["orphan-actor", "u_a/m_live"],
		],
	);
});

test("a session's file lists its backup in the bucket and splits past the part size", async t => {
	const out = scratch(t);
	const { sql, db } = await migrated(t, agentSession);
	const meta = { sessionId: "s_1", backup: { windlassSessionId: "w", size: 1234, sha256: "beef", at: 1, turn: 2 } };
	sql.prepare("INSERT INTO meta VALUES (1, ?)").run(JSON.stringify(meta));
	for (let seq = 1; seq <= 40; seq++)
		sql.prepare("INSERT INTO timeline VALUES (?, 1, 'acp', 1, ?)").run(seq, JSON.stringify({ text: "x".repeat(500) }));
	sql.prepare("INSERT INTO runner_frames VALUES (1, 'live')").run();
	const run = new ExportRun(directoryWriter(out), {
		page: { rows: 500, bytes: 4_000 },
		pauseMs: 0,
		bucketPrefix: "p/",
		partBytes: 8_000,
	});
	await run.exportActor("agentSession", ["u_a", "s_1"], handle("agentSession", db));
	const parts = readdirSync(join(out, "actors/agentSession/u_a")).sort();
	assert.ok(parts.length > 1);
	assert.deepEqual(parts[0], "s_1.000.jsonl");
	const all = parts.flatMap(part => lines(out, `actors/agentSession/u_a/${part}`));
	assert.equal(all.filter(line => line.t === "row" && line.table === "timeline").length, 40);
	assert.ok(!all.some(line => line.table === "runner_frames"));
	assert.equal(all.at(-1)!.t, "end");
	assert.deepEqual(Object.keys(run.files).sort(), parts.map(part => `actors/agentSession/u_a/${part}`).sort());
	assert.deepEqual(run.bucket, [
		{ key: "p/sessions/u_a/s_1.tgz", size: 1234, sha256: "beef", type: "agentSession", actor: ["u_a", "s_1"] },
	]);
});

test("an actor that cannot be read leaves nothing counted", async t => {
	const out = scratch(t);
	const run = new ExportRun(directoryWriter(out), { page: { rows: 10, bytes: 1 << 20 }, pauseMs: 0, bucketPrefix: "" });
	const broken: ExportHandle = {
		schema: async () => {
			throw new Error("asleep and refused");
		},
		page: async () => ({ rows: [], next: null, bytes: 0 }),
	};
	await assert.rejects(run.exportActor("user", ["u_b"], broken), /refused/);
	assert.deepEqual(run.files, {});
	assert.deepEqual(run.types, {});
});

test("the tar stream extracts with tar, long names included", async t => {
	const out = scratch(t);
	const chunks: Buffer[] = [];
	const writer = tarWriter({
		write: (chunk, done) => {
			chunks.push(Buffer.from(chunk));
			done();
		},
	});
	const long = `actors/surfaceAccounts/slack/${"T".repeat(120)}.jsonl`;
	await writer.file("manifest.json", Buffer.from('{"ok":true}\n'));
	await writer.file(long, Buffer.from("line\n"));
	await writer.file("empty.jsonl", Buffer.alloc(0));
	await writer.close();
	writeFileSync(join(out, "x.tar"), Buffer.concat(chunks));
	const listed = execFileSync("tar", ["-tf", join(out, "x.tar")], { encoding: "utf8" })
		.trim()
		.split("\n");
	assert.deepEqual(listed, ["manifest.json", long, "empty.jsonl"]);
	execFileSync("tar", ["-xf", join(out, "x.tar"), "-C", out]);
	assert.equal(readFileSync(join(out, long), "utf8"), "line\n");
	assert.equal(readFileSync(join(out, "manifest.json"), "utf8"), '{"ok":true}\n');
	await assert.rejects(writer.file("../escape", Buffer.alloc(0)), /not an export path/);
});

test("keys: the engine's form decodes as RivetKit encodes it, and becomes a safe path", () => {
	assert.deepEqual(actorKey("u_a"), ["u_a"]);
	assert.deepEqual(actorKey("u_a/s_1"), ["u_a", "s_1"]);
	assert.deepEqual(actorKey("slack/T\\/1"), ["slack", "T/1"]);
	assert.deepEqual(actorKey("a/\\0"), ["a", ""]);
	assert.deepEqual(actorKey("/"), []);
	assert.equal(actorPath("surfaceAccounts", ["slack", "T/1"]), "actors/surfaceAccounts/slack/T%2F1");
	assert.equal(pathPart(".."), "%2E%2E");
	assert.equal(pathPart(""), "%00");
	assert.equal(pathPart("a(b)!"), "a%28b%29%21");
});
