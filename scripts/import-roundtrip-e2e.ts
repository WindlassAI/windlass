/**
 * An export imported into an empty stack, end to end, through real actors on fake sandboxes. A first server holds a
 * user with a sealed account secret, an API token and two sessions that ran turns; src/export.ts exports it and the
 * server stops. A second server on fresh state, with the same secret, imports it with src/import.ts:
 *
 * - an import with a sealing ring that lacks the export's key ids is refused before anything is written;
 * - the import reads every actor back as written (counts and hashes), a second run with --resume changes nothing,
 *   and one without it is refused because the stack is no longer empty;
 * - at a live export's sizes: the account has 136 sessions, and one session's exported file is grown to 3,000 more
 *   timeline items (7 MB, items of 100 KB, 400 KB and 1.5 MB: past RivetKit's incoming limit on one call) and inbox
 *   rows in an old session's column order (columns added by later migrations last); all of it reads back as written;
 * - an export of the restored stack carries the same rows, table by table, as the first;
 * - through the ordinary actions: the old token is refused (the generation went up by one), a token of the new
 *   generation lists both sessions with their whole timelines, the API token is kept, the secret opens with the ring;
 * - everything is held (a turn is refused with `restoring`) until --release-only releases it; then a turn runs.
 *
 *   cd server && npx tsx ../scripts/import-roundtrip-e2e.ts
 *
 * It starts its servers on fresh state, on OS-assigned ports. No model is called and nothing leaves the machine.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Registry } from "../server/src/client.js";
import type { SessionSnapshot } from "../server/src/contract.js";
import { removeDir, stopEngine } from "./check-cleanup.js";
import { localListeners, portFree } from "./check-listeners.js";
import { waitFor } from "./check-wait.js";
import { loginHttp } from "./login-http.js";

process.env.RIVET_LOG_LEVEL ??= "silent";
// The check makes tokens and opens sealed values itself, so it shares the servers' secret.
const SECRET = randomBytes(24).toString("hex");
process.env.WLP_SECRET = SECRET;
const { createClient } = await import("../server/src/client.js");
const { EXPORT_SUBJECT } = await import("../server/src/auth.js");
const { issueServiceToken, issueUserToken } = await import("../server/src/tokens.js");
const { openSecret } = await import("../server/src/repo-secrets.js");
const { serverSealer } = await import("../server/src/signin/seal.js");
const { ACCOUNT_SECRET_PROJECT } = await import("../server/src/account-secrets.js");

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../server");
const {
	engine: ENGINE_PORT,
	http: [HTTP_PORT],
} = await localListeners();
const ENDPOINT = `http://127.0.0.1:${ENGINE_PORT}`;
const API = `http://127.0.0.1:${HTTP_PORT}`;
const PROFILE = "docker-windlass-sandbox" as const;
const PLAINTEXT = `roundtrip-${randomBytes(6).toString("hex")}`;
const out = mkdtempSync(join(tmpdir(), "wlp-roundtrip-out-"));
const storages: string[] = [];

let failed = 0;
function expect(what: string, ok: boolean, detail = ""): void {
	if (!ok) failed += 1;
	console.log(`${ok ? "ok  " : "FAIL"}  ${what}${!ok && detail ? `\n      ${detail}` : ""}`);
}

function envFor(storage: string, extra: Record<string, string> = {}) {
	const env: Record<string, string | undefined> = {
		...process.env,
		WLP_DEMO: "1",
		WLP_ITEMS: "1",
		WLP_SANDBOX: "fake",
		WLP_SECRET: SECRET,
		RIVETKIT_STORAGE_PATH: storage,
		RIVET_RUN_ENGINE_PORT: String(ENGINE_PORT),
		WLP_HTTP_PORT: String(HTTP_PORT),
		WLP_FAKE_DELAY_MS: "5",
		WLP_DAILY_SANDBOX_SECONDS: "unlimited",
		...extra,
	};
	for (const name of ["RIVET_ADMIN_TOKEN", "WLP_PUBLIC_ENDPOINT", "RIVET_ENDPOINT", "RIVET_ENGINE", "PORT"])
		delete env[name];
	return env;
}

let child: ChildProcess | null = null;
let storage = "";
let output = "";
async function startServer() {
	storage = mkdtempSync(join(tmpdir(), "wlp-roundtrip-"));
	storages.push(storage);
	output = "";
	const started = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
		cwd: SERVER_DIR,
		env: envFor(storage),
		stdio: ["ignore", "pipe", "pipe"],
	});
	child = started;
	const keep = (chunk: Buffer) => {
		output += chunk.toString("utf8");
	};
	started.stdout?.on("data", keep);
	started.stderr?.on("data", keep);
	started.on("exit", () => {
		if (child === started) child = null;
	});
	await waitFor(
		"the server to answer",
		async () => {
			if (!child) throw new Error(`the server exited while starting:\n${output.slice(-1500)}`);
			return fetch(`${API}/platform/info`).then(
				response => response.ok,
				() => false,
			);
		},
		120_000,
		400,
	);
}
async function stopServer() {
	const running = child;
	if (running) {
		running.kill("SIGTERM");
		await waitFor("the server to exit", async () => child === null, 40_000, 100).catch(() => running.kill("SIGKILL"));
	}
	if (storage) await stopEngine(storage, { sig: "SIGKILL" });
	await waitFor(
		"the ports to be free",
		async () => (await portFree(ENGINE_PORT)) && (await portFree(HTTP_PORT)),
		20_000,
	);
}

/** Runs a server script (src/export.ts, src/import.ts) beside the running server, with its environment. */
function script(file: string, args: string[], extra: Record<string, string> = {}) {
	return new Promise<{ code: number | null; stdout: string; stderr: string }>(done => {
		const run = spawn(process.execPath, ["--import", "tsx", file, ...args], {
			cwd: SERVER_DIR,
			env: envFor(storage, extra),
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		run.stdout.on("data", chunk => {
			stdout += chunk;
		});
		run.stderr.on("data", chunk => {
			stderr += chunk;
		});
		run.on("exit", code => done({ code, stdout, stderr }));
	});
}

const jsonl = (path: string) =>
	readFileSync(path, "utf8")
		.trimEnd()
		.split("\n")
		.map(
			line => JSON.parse(line) as { t: string; table?: string; row?: Record<string, unknown>; [k: string]: unknown },
		);
const endOf = (path: string) =>
	jsonl(path).at(-1) as unknown as { counts: Record<string, number>; sha256: Record<string, string> };
const reportOf = (stdout: string) => JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
const codeOf = (call: Promise<unknown>) =>
	call.then(
		() => "ok",
		(error: { code?: string }) => error?.code ?? String(error),
	);

async function main() {
	// --- The source stack ---------------------------------------------------------------------------
	await startServer();
	let client = createClient<Registry>({ endpoint: ENDPOINT });
	const auth = await waitFor(
		"the demo sign-in",
		() =>
			loginHttp(API)
				.demo()
				.catch(() => false as const),
		90_000,
		500,
	);
	const { uid } = auth.profile;
	const user = client.user.getOrCreate([uid], { params: { token: auth.token } });
	await user.saveAccountSecret({ profile: PROFILE, name: "ROUNDTRIP", value: PLAINTEXT, scope: "agent" });
	const apiToken = await user.createApiToken({ name: "roundtrip", scopes: ["items:read"] });
	const sessions: Record<string, number> = {};
	for (const text of ["Say hello", "Say hello twice"]) {
		const { id } = await user.createSession({ profile: PROFILE } as never);
		const session = client.agentSession.get([uid, id], { params: { token: auth.token } });
		await session.prompt({ text } as never);
		const done = await waitFor(
			"the turn to end",
			async () => {
				const now: SessionSnapshot | undefined = await session.snapshot().catch(() => undefined);
				return now?.summary.status === "idle" && now.timeline.some(item => item.kind === "turn.ended")
					? now
					: undefined;
			},
			60_000,
			100,
		);
		sessions[id] = done.timeline.length;
	}
	// An account as busy as a live one: many sessions, each with a title, so its index is large.
	const started = Date.now();
	for (let n = 0; n < MANY_SESSIONS; n++) {
		const { id } = await user.createSession({ profile: PROFILE } as never);
		await user.renameSession(id, `Session ${n}: tidy the runner logs and fix the flaky deploy check`.slice(0, 80));
	}
	console.log(`      ${MANY_SESSIONS} more sessions in ${Math.round((Date.now() - started) / 1000)}s`);
	const source = join(out, "source");
	const exported = await script("src/export.ts", ["--out", source, "--pause-ms", "0"]);
	expect("the source stack exports", exported.code === 0, exported.stderr.slice(-1500));
	// The first session gets old-order inbox rows, the second the long timeline: a failure of one hides nothing of the other.
	const [oldInbox, grown] = Object.keys(sessions);
	const inboxGrowth = grow(source, uid, oldInbox!, { items: 0, inbox: true });
	const growth = grow(source, uid, grown!, { items: 3_000, inbox: false });
	sessions[grown!] = growth.timeline;
	const manifest = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
	console.log(
		`      source: ${Object.entries(manifest.actorTypes as Record<string, { instances: number; rows: number }>)
			.map(([type, t]) => `${type} ${t.instances}/${t.rows} rows`)
			.join(", ")}`,
	);
	await client.dispose();
	await stopServer();

	// --- The target stack -----------------------------------------------------------------------------
	await startServer();
	client = createClient<Registry>({ endpoint: ENDPOINT });
	const wrongRing = await script("src/import.ts", ["--from", source], {
		WLP_SIGNIN_KEY: randomBytes(24).toString("hex"),
	});
	expect(
		"an import whose sealing ring lacks the export's key ids is refused",
		wrongRing.code !== 0 && wrongRing.stderr.includes("sealing ring lacks key ids"),
		wrongRing.stderr.slice(-800),
	);
	const listed = await fetch(`${ENDPOINT}/actors?namespace=default&name=user&limit=10`, {
		headers: { authorization: "Bearer default" },
	}).then(response => response.json() as Promise<{ actors: unknown[] }>);
	expect("and nothing was written", listed.actors.length === 0, JSON.stringify(listed));

	const imported = await script("src/import.ts", ["--from", source]);
	const report = reportOf(imported.stdout);
	const total = Object.values(manifest.actorTypes as Record<string, { instances: number }>).reduce(
		(sum, t) => sum + t.instances,
		0,
	);
	expect(
		"the import reads every actor back as written",
		imported.code === 0 && report.pass === true && report.actors.imported === total && report.problems.length === 0,
		`${imported.stderr.slice(-1500)}\n${JSON.stringify(report.problems ?? report)}`,
	);
	console.log(
		`      import: ${report.actors?.imported} actors, ${report.rows} rows, ${report.orphans?.length ?? "?"} orphan index rows; ${Object.entries(
			(report.byType ?? {}) as Record<string, { actors: number; rows: number }>,
		)
			.map(([type, t]) => `${type} ${t.actors}/${t.rows}`)
			.join(", ")}`,
	);
	const again = await script("src/import.ts", ["--from", source, "--resume"]);
	expect(
		"a second run with --resume finds everything as written",
		again.code === 0 && reportOf(again.stdout).pass === true,
		again.stderr.slice(-800),
	);
	const notEmpty = await script("src/import.ts", ["--from", source]);
	expect(
		"a run without --resume is refused once the stack is not empty",
		notEmpty.code !== 0 && notEmpty.stderr.includes("not empty"),
		notEmpty.stderr.slice(-600),
	);

	// The restored stack exported again: the same rows, but for what the import changes on purpose.
	const target = join(out, "target");
	const reexported = await script("src/export.ts", ["--out", target, "--pause-ms", "0"]);
	expect("the restored stack exports", reexported.code === 0, reexported.stderr.slice(-800));
	const changed: Record<string, string[]> = {
		user: ["token_generation", "sessions", "api_token"],
		agentSession: ["meta"],
	};
	const differ: string[] = [];
	// Rows compared by column name: a table the source grew by migrations has its added columns last.
	for (const path of Object.keys(manifest.files as Record<string, unknown>).filter(p => p.startsWith("actors/"))) {
		const type = path.split("/")[1]!;
		const before = tablesOf(join(source, path));
		const after = tablesOf(join(target, path));
		for (const table of Object.keys(endOf(join(source, path)).counts)) {
			if (changed[type]?.includes(table)) continue;
			if (EXPORT_HANDLES.has(`${type}.${table}`)) continue;
			const [b, a] = [before[table] ?? { count: 0, sha256: "" }, after[table] ?? { count: 0, sha256: "" }];
			if (b.count !== a.count || (b.count && b.sha256 !== a.sha256))
				differ.push(`${path} ${table}: ${b.count} -> ${a.count}`);
		}
	}
	const grownBack = tablesOf(join(target, growth.path));
	expect(
		`the grown session's timeline (${growth.timeline} items) is all there`,
		grownBack.timeline?.count === growth.timeline,
		JSON.stringify(grownBack),
	);
	const inboxBack = tablesOf(join(target, inboxGrowth.path));
	expect(
		`the other session's inbox rows in an old column order (${inboxGrowth.inbox}) are all there`,
		inboxBack.inbox?.count === inboxGrowth.inbox,
		JSON.stringify(inboxBack),
	);
	expect("an export of the restored stack holds the same rows as the source's", differ.length === 0, differ.join("\n"));
	const genBefore = jsonl(join(source, `actors/user/${uid}.jsonl`)).find(l => l.table === "token_generation")?.row;
	const genAfter = jsonl(join(target, `actors/user/${uid}.jsonl`)).find(l => l.table === "token_generation")?.row;
	expect(
		"the token generation went up by one",
		Number(genAfter?.gen) === Number(genBefore?.gen) + 1,
		`${JSON.stringify(genBefore)} -> ${JSON.stringify(genAfter)}`,
	);

	// Through the ordinary actions.
	expect(
		"the source's token is refused by the restored account",
		(await codeOf(client.user.getOrCreate([uid], { params: { token: auth.token } }).listSessions())) !== "ok",
	);
	const token = issueUserToken(auth.profile, Number(genAfter?.gen));
	const restored = client.user.getOrCreate([uid], { params: { token } });
	const list = await restored.listSessions();
	expect(
		"a token of the new generation lists both sessions",
		Object.keys(sessions).every(id => list.some(s => s.id === id)),
		JSON.stringify(list.map(s => s.id)),
	);
	expect(
		`a token of the new generation lists all ${MANY_SESSIONS + 2} sessions`,
		list.length >= MANY_SESSIONS + 2,
		`${list.length} sessions`,
	);
	for (const [id, length] of Object.entries(sessions)) {
		const snapshot = (await client.agentSession.get([uid, id], { params: { token } }).snapshot()) as SessionSnapshot;
		// A snapshot carries one page of a long timeline: the grown one is compared through the export above.
		expect(
			`session ${id} reads back idle with its whole timeline (${length} items)`,
			snapshot.summary.status === "idle" &&
				(id === grown ? snapshot.timeline.length > 0 : snapshot.timeline.length === length),
			`${snapshot.summary.status}, ${snapshot.timeline.length} items`,
		);
	}
	expect(
		"the API token is kept",
		(await restored.apiTokens()).some(t => t.id === apiToken.token.id),
	);
	const [secretRow] = (
		await client.user
			.get([uid], { params: { token: issueServiceToken(EXPORT_SUBJECT) } })
			.internalExportPage("account_secret", null, {})
	).rows;
	expect(
		"the account secret opens with the restored stack's ring",
		openSecret(serverSealer(), uid, ACCOUNT_SECRET_PROJECT, "ROUNDTRIP", String(secretRow?.sealed)) === PLAINTEXT,
	);
	const [first] = Object.keys(sessions);
	const session = client.agentSession.get([uid, first!], { params: { token } });
	expect(
		"until it is released, a restored session refuses a turn",
		(await codeOf(session.prompt({ text: "Not yet" } as never))) === "restoring",
	);
	const released = await script("src/import.ts", ["--release-only", manifest.exportId]);
	expect("--release-only releases every held actor", released.code === 0, released.stderr.slice(-800));
	await session.prompt({ text: "Say hello after the restore" } as never);
	const after = await waitFor(
		"the turn after the release to end",
		async () => {
			const now: SessionSnapshot | undefined = await session.snapshot().catch(() => undefined);
			return now?.summary.status === "idle" && now.timeline.filter(i => i.kind === "turn.ended").length >= 2
				? now
				: undefined;
		},
		60_000,
		100,
	);
	expect("a released session runs a turn", after.timeline.length > sessions[first!]!);
	await client.dispose();
}

const MANY_SESSIONS = 136;

/** Each table of an export file: its rows counted and hashed with their columns in name order. */
function tablesOf(path: string) {
	const hashes: Record<string, { count: number; hash: ReturnType<typeof createHash> }> = {};
	for (const line of jsonl(path)) {
		if (line.t !== "row") continue;
		const entry = (hashes[line.table!] ??= { count: 0, hash: createHash("sha256") });
		const row = line.row!;
		entry.count++;
		entry.hash.update(
			`${JSON.stringify(
				Object.fromEntries(
					Object.keys(row)
						.sort()
						.map(k => [k, row[k]]),
				),
			)}\n`,
		);
	}
	return Object.fromEntries(
		Object.entries(hashes).map(([t, e]) => [t, { count: e.count, sha256: e.hash.digest("hex") }]),
	);
}

/** A session's inbox columns as an old session holds them: those later migrations added come last. */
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

/**
 * Grows one session's exported file as the drill's real export had them: `items` more timeline items (3,000 are about
 * 7 MB, a few of 100 KB, one of 400 KB and one of 1.5 MB, larger than one call), and with `inbox` rows of turns that
 * ended or were withdrawn, in an old session's column order. The file's end line and the manifest are written again to match.
 */
function grow(source: string, uid: string, id: string, add: { items: number; inbox: boolean }) {
	const manifestPath = join(source, "manifest.json");
	const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
	const path = Object.keys(manifest.files).find(p => p.startsWith(`actors/agentSession/${uid}/`) && p.includes(id))!;
	const lines = jsonl(join(source, path));
	const header = lines[0]! as unknown as { schema: { tables: Record<string, [string, string][]> } };
	const rows = lines.slice(1, -1);
	const last = rows.filter(line => line.table === "timeline").at(-1)!.row!;
	const template = JSON.parse(String(last.item)) as Record<string, unknown>;
	const big = new Map([
		[200, 100_000],
		[1_100, 100_000],
		[1_500, 400_000],
		[2_400, 1_500_000],
		[2_999, 120_000],
	]);
	const text = (bytes: number) =>
		"Ran the tests 🧪 and read the whole log. ".repeat(Math.ceil(bytes / 40)).slice(0, bytes);
	for (let i = 0; i < add.items; i++) {
		const seq = Number(last.seq) + i + 1;
		const item = { ...template, ...("seq" in template && { seq }), output: text(big.get(i) ?? 1_900) };
		rows.push({
			t: "row",
			table: "timeline",
			row: { ...last, seq, at: Number(last.at) + i + 1, item: JSON.stringify(item) },
		});
	}
	const inbox = (n: number) =>
		({
			key: `deliver:i_${n}`,
			item: `i_${n}`,
			title: "Fix the light",
			text: "Build the change the plan describes. ".repeat(50),
			agent: "builder",
			max_steps: 60,
			fetch_base: "main",
			starts_run: 1,
			state: n % 2 ? "ended" : "withdrawn",
			turn: n % 2 ? n : null,
			slot: null,
			ended: n % 2 ? JSON.stringify({ kind: "turn.ended", key: `deliver:i_${n}`, outcome: "done" }) : null,
			at: Number(last.at) + n,
			checkout: null,
			asks_left: 2,
			untrusted: "[]",
			unsandboxed: 0,
			fresh: null,
			budget: null,
		}) as Record<string, unknown>;
	for (const n of add.inbox ? [1, 2, 3] : [])
		rows.push({ t: "row", table: "inbox", row: Object.fromEntries(OLD_INBOX_ORDER.map(k => [k, inbox(n)[k]])) });
	if (header.schema.tables.inbox)
		header.schema.tables.inbox = OLD_INBOX_ORDER.map(
			name => header.schema.tables.inbox!.find(([column]) => column === name) ?? [name, "TEXT"],
		);
	const counts: Record<string, number> = {};
	const hashes: Record<string, ReturnType<typeof createHash>> = {};
	for (const table of Object.keys(endOf(join(source, path)).counts)) {
		counts[table] = 0;
		hashes[table] = createHash("sha256");
	}
	for (const { table, row } of rows) {
		counts[table!] = (counts[table!] ?? 0) + 1;
		(hashes[table!] ??= createHash("sha256")).update(`${JSON.stringify(row)}\n`);
	}
	const end = {
		...lines.at(-1)!,
		counts,
		sha256: Object.fromEntries(Object.entries(hashes).map(([t, h]) => [t, h.digest("hex")])),
	};
	const data = Buffer.from(`${[header, ...rows, end].map(line => JSON.stringify(line)).join("\n")}\n`);
	writeFileSync(join(source, path), data);
	manifest.files[path] = { sha256: createHash("sha256").update(data).digest("hex"), bytes: data.length };
	manifest.actorTypes.agentSession.rows += add.items + (add.inbox ? 3 : 0);
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
	console.log(
		`      grew ${path} to ${counts.timeline} timeline items, ${counts.inbox ?? 0} inbox rows, ${data.length} bytes`,
	);
	return { path, timeline: counts.timeline ?? 0, inbox: counts.inbox ?? 0 };
}

/** Schedule-handle tables: exported for inspection, written empty by an import. */
const EXPORT_HANDLES = new Set(
	Object.entries((await import("../server/src/export/specs/index.js")).EXPORT_SPECS).flatMap(([type, spec]) =>
		Object.entries(spec.tables)
			.filter(([, rule]) => rule.class === "handle" || rule.handles?.length || rule.clear?.length)
			.map(([table]) => `${type}.${table}`),
	),
);

try {
	await main();
} catch (error) {
	failed += 1;
	console.log(`FAIL  ${error instanceof Error ? error.stack : String(error)}\n${output.slice(-3000)}`);
}
await stopServer().catch(() => {});
for (const dir of [...storages, out]) await removeDir(dir);
console.log(failed ? `${failed} check(s) failed` : "PASS import round trip");
process.exit(failed ? 1 : 0);
