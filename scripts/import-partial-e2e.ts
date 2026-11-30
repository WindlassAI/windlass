/**
 * A partial restore into a live stack, end to end, through real actors on fake sandboxes. A first server holds two
 * users, the first with an API token and two sessions; it is exported and stops. A second server, on fresh state with
 * the same secret, has a live user of its own:
 *
 * - `--uid` is refused without `--into-live`, since the stack is not empty;
 * - with it, only the first user comes back, held, without its API token (a partial restore revokes them); the live
 *   user is not held and works on; a second run finds the restore its own and changes nothing;
 * - `--release-only` with `--uid` releases that user's actors, and their sessions run turns;
 * - a restore of that user again is refused: the account exists now, and a restore never overwrites;
 * - a session deleted after the release comes back with `--session` into the live account, held, in the account's
 *   index, and runs a turn once released; a session whose account is not in the target is refused.
 *
 *   cd server && npx tsx ../scripts/import-partial-e2e.ts
 *
 * It starts its servers on fresh state, on OS-assigned ports. No model is called and nothing leaves the machine.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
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
const SECRET = randomBytes(24).toString("hex");
process.env.WLP_SECRET = SECRET;
const { createClient } = await import("../server/src/client.js");
const { IMPORT_SUBJECT } = await import("../server/src/auth.js");
const { issueServiceToken, issueUserToken } = await import("../server/src/tokens.js");

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../server");
const {
	engine: ENGINE_PORT,
	http: [HTTP_PORT],
} = await localListeners();
const ENDPOINT = `http://127.0.0.1:${ENGINE_PORT}`;
const API = `http://127.0.0.1:${HTTP_PORT}`;
const PROFILE = "docker-windlass-sandbox" as const;
const out = mkdtempSync(join(tmpdir(), "wlp-partial-out-"));
const storages: string[] = [];

let failed = 0;
function expect(what: string, ok: boolean, detail = ""): void {
	if (!ok) failed += 1;
	console.log(`${ok ? "ok  " : "FAIL"}  ${what}${!ok && detail ? `\n      ${detail}` : ""}`);
}

function envFor(storage: string) {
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
	};
	for (const name of ["RIVET_ADMIN_TOKEN", "WLP_PUBLIC_ENDPOINT", "RIVET_ENDPOINT", "RIVET_ENGINE", "PORT"])
		delete env[name];
	return env;
}

let child: ChildProcess | null = null;
let storage = "";
let output = "";
async function startServer() {
	storage = mkdtempSync(join(tmpdir(), "wlp-partial-"));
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

function script(file: string, args: string[]) {
	return new Promise<{ code: number | null; stdout: string; stderr: string }>(done => {
		const run = spawn(process.execPath, ["--import", "tsx", file, ...args], {
			cwd: SERVER_DIR,
			env: envFor(storage),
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
const reportOf = (stdout: string) => JSON.parse(stdout.trim().split("\n").at(-1) ?? "{}");
const codeOf = (call: Promise<unknown>) =>
	call.then(
		() => "ok",
		(error: { code?: string }) => error?.code ?? String(error),
	);

async function main() {
	// --- The source stack: two users ------------------------------------------------------------------
	await startServer();
	let client = createClient<Registry>({ endpoint: ENDPOINT });
	const signIn = () =>
		waitFor(
			"the demo sign-in",
			() =>
				loginHttp(API)
					.demo()
					.catch(() => false as const),
			90_000,
			500,
		);
	const turn = async (token: string, uid: string, id: string, text: string) => {
		const session = client.agentSession.get([uid, id], { params: { token } });
		const before = ((await session.snapshot()) as SessionSnapshot).timeline.filter(i => i.kind === "turn.ended").length;
		await session.prompt({ text } as never);
		return waitFor(
			`the turn "${text}" to end`,
			async () => {
				const now: SessionSnapshot | undefined = await session.snapshot().catch(() => undefined);
				const ended = now?.timeline.filter(i => i.kind === "turn.ended").length ?? 0;
				return now?.summary.status === "idle" && ended > before ? now : undefined;
			},
			60_000,
			100,
		);
	};
	const first = await signIn();
	const second = await signIn();
	const firstUser = client.user.getOrCreate([first.profile.uid], { params: { token: first.token } });
	await firstUser.createApiToken({ name: "partial", scopes: ["items:read"] });
	const ids: string[] = [];
	for (const text of ["Say hello", "Say hello again"]) {
		const { id } = await firstUser.createSession({ profile: PROFILE } as never);
		await turn(first.token, first.profile.uid, id, text);
		ids.push(id);
	}
	const secondSession = await client.user
		.getOrCreate([second.profile.uid], { params: { token: second.token } })
		.createSession({ profile: PROFILE } as never);
	const source = join(out, "source");
	const exported = await script("src/export.ts", ["--out", source, "--pause-ms", "0"]);
	expect("the source stack exports", exported.code === 0, exported.stderr.slice(-1000));
	const manifest = JSON.parse(readFileSync(join(source, "manifest.json"), "utf8"));
	await client.dispose();
	await stopServer();

	// --- The target stack, with a live user of its own ------------------------------------------------------
	await startServer();
	client = createClient<Registry>({ endpoint: ENDPOINT });
	const live = await signIn();
	const liveUser = client.user.getOrCreate([live.profile.uid], { params: { token: live.token } });
	const liveSession = await liveUser.createSession({ profile: PROFILE } as never);

	const uid = first.profile.uid;
	const refused = await script("src/import.ts", ["--from", source, "--uid", uid]);
	expect(
		"a partial restore into a live stack is refused without --into-live",
		refused.code !== 0 && refused.stderr.includes("not empty"),
		refused.stderr.slice(-600),
	);
	const restored = await script("src/import.ts", ["--from", source, "--uid", uid, "--into-live"]);
	const report = reportOf(restored.stdout);
	expect(
		"with --into-live, the user and its sessions are restored and read back as written",
		restored.code === 0 &&
			report.pass === true &&
			report.byType.user?.actors === 1 &&
			report.byType.agentSession?.actors === 2 &&
			report.policy.revokeApiTokens === true,
		`${restored.stderr.slice(-1200)}\n${JSON.stringify(report.problems ?? report)}`,
	);
	console.log(
		`      import: ${Object.entries((report.byType ?? {}) as Record<string, { actors: number; rows: number }>)
			.map(([type, t]) => `${type} ${t.actors}/${t.rows}`)
			.join(", ")}; ${report.conflicts?.length ?? "?"} conflicts`,
	);
	// A service token lasts a minute: each call gets a fresh one.
	const importer = () => ({ params: { token: issueServiceToken(IMPORT_SUBJECT) } });
	expect(
		"the other user of the export is not restored",
		(await codeOf(client.user.get([second.profile.uid], importer()).internalImportStatus())) !== "ok" &&
			(await codeOf(
				client.agentSession.get([second.profile.uid, secondSession.id], importer()).internalImportStatus(),
			)) !== "ok",
	);
	const token = issueUserToken(first.profile, fetchGeneration(source, uid) + 1);
	const restoredUser = client.user.getOrCreate([uid], { params: { token } });
	expect(
		"the restored user is held, without its API tokens",
		(await client.user.get([uid], importer()).internalImportStatus()).held?.exportId === manifest.exportId &&
			(await restoredUser.apiTokens()).length === 0,
	);
	expect(
		"the live user is not held and works on",
		(await client.user.get([live.profile.uid], importer()).internalImportStatus()).held === null &&
			(await turn(live.token, live.profile.uid, liveSession.id, "Say hello live")).summary.status === "idle",
	);
	const again = await script("src/import.ts", ["--from", source, "--uid", uid, "--into-live"]);
	expect(
		"a second run finds the restore its own and passes",
		again.code === 0 && reportOf(again.stdout).pass === true,
		again.stderr.slice(-800),
	);
	const released = await script("src/import.ts", ["--release-only", manifest.exportId, "--uid", uid]);
	expect(
		"--release-only with --uid releases that user's actors",
		released.code === 0 && reportOf(released.stdout).released?.released === 3,
		`${released.stdout.slice(-400)}\n${released.stderr.slice(-400)}`,
	);
	await turn(token, uid, ids[0]!, "Say hello after the restore");
	expect("a released session runs a turn", true);
	const overwrite = await script("src/import.ts", ["--from", source, "--uid", uid, "--into-live"]);
	expect(
		"a restore of the user again is refused: it exists now, and a restore never overwrites",
		overwrite.code !== 0 && overwrite.stderr.includes("never overwrites"),
		overwrite.stderr.slice(-600),
	);

	// --- One session, back into the live account ----------------------------------------------------------
	await restoredUser.deleteSession(ids[1]!);
	await waitFor(
		"the deleted session to be gone",
		async () => (await codeOf(client.agentSession.get([uid, ids[1]!], importer()).internalImportStatus())) !== "ok",
		30_000,
		250,
	);
	const one = await script("src/import.ts", ["--from", source, "--session", `${uid}/${ids[1]}`, "--into-live"]);
	expect(
		"a deleted session comes back with --session, into the live account",
		one.code === 0 && reportOf(one.stdout).pass === true,
		`${one.stderr.slice(-1000)}\n${JSON.stringify(reportOf(one.stdout).problems)}`,
	);
	expect(
		"it is in the account's index and held",
		(await restoredUser.listSessions()).some(s => s.id === ids[1]) &&
			(await client.agentSession.get([uid, ids[1]!], importer()).internalImportStatus()).held?.exportId ===
				manifest.exportId,
	);
	const orphan = await script("src/import.ts", [
		"--from",
		source,
		"--session",
		`${second.profile.uid}/${secondSession.id}`,
		"--into-live",
	]);
	expect(
		"a session whose account is not in the target is refused",
		orphan.code !== 0 && orphan.stderr.includes("restore the account first"),
		orphan.stderr.slice(-600),
	);
	const releasedOne = await script("src/import.ts", [
		"--release-only",
		manifest.exportId,
		"--session",
		`${uid}/${ids[1]}`,
	]);
	expect("the session is released on its own", releasedOne.code === 0, releasedOne.stderr.slice(-400));
	await turn(token, uid, ids[1]!, "Say hello once more");
	expect("and runs a turn", true);
	await client.dispose();
}

function fetchGeneration(dir: string, uid: string): number {
	const line = readFileSync(join(dir, `actors/user/${uid}.jsonl`), "utf8")
		.split("\n")
		.filter(Boolean)
		.map(l => JSON.parse(l) as { table?: string; row?: { gen?: number } })
		.find(l => l.table === "token_generation");
	return Number(line?.row?.gen ?? 0);
}

try {
	await main();
} catch (error) {
	failed += 1;
	console.log(`FAIL  ${error instanceof Error ? error.stack : String(error)}\n${output.slice(-3000)}`);
}
await stopServer().catch(() => {});
for (const dir of [...storages, out]) await removeDir(dir);
console.log(failed ? `${failed} check(s) failed` : "PASS partial import");
process.exit(failed ? 1 : 0);
