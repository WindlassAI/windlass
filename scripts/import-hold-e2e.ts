/**
 * The import hold through real actors on fake sandboxes: a user and a session that work as before with no hold (also
 * after they slept), then held for an import (turns and new sessions refused with `restoring`, reads answered, a wake
 * that stops at the hold), then released (the next wake runs in full, and turns run again). Then a session restored
 * through the `restore` create input from that session's exported meta: it wakes held and idle and stays, while one
 * created with a grant for another key removes itself.
 *
 *   cd server && npx tsx ../scripts/import-hold-e2e.ts
 *
 * It starts a server of its own on fresh state, on OS-assigned ports. No model is called and nothing leaves the machine.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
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
// The check makes the import's tokens itself, so it shares the server's secret.
process.env.WLP_SECRET = randomBytes(24).toString("hex");
const { createClient } = await import("../server/src/client.js");
const { IMPORT_SUBJECT } = await import("../server/src/auth.js");
const { issueServiceToken } = await import("../server/src/tokens.js");
const { EXPORT_SUBJECT } = await import("../server/src/auth.js");
const { createRestored } = await import("../server/src/import/restore.js");
const { createGrant } = await import("../server/src/actors/internal.js");

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../server");
const {
	engine: ENGINE_PORT,
	http: [HTTP_PORT],
} = await localListeners();
const ENDPOINT = `http://127.0.0.1:${ENGINE_PORT}`;
const API = `http://127.0.0.1:${HTTP_PORT}`;
const PROFILE = "docker-windlass-sandbox" as const;
const EXPORT_ID = `x_${randomBytes(8).toString("hex")}`;
const storage = mkdtempSync(join(tmpdir(), "wlp-import-hold-"));
const env: Record<string, string | undefined> = {
	...process.env,
	WLP_DEMO: "1",
	WLP_SANDBOX: "fake",
	RIVETKIT_STORAGE_PATH: storage,
	RIVET_RUN_ENGINE_PORT: String(ENGINE_PORT),
	WLP_HTTP_PORT: String(HTTP_PORT),
	WLP_FAKE_DELAY_MS: "5",
	WLP_DAILY_SANDBOX_SECONDS: "unlimited",
};
for (const name of ["RIVET_ADMIN_TOKEN", "WLP_PUBLIC_ENDPOINT", "RIVET_ENDPOINT", "RIVET_ENGINE", "PORT"])
	delete env[name];

let failed = 0;
function expect(what: string, ok: boolean, detail = ""): void {
	if (!ok) failed += 1;
	console.log(`${ok ? "ok  " : "FAIL"}  ${what}${!ok && detail ? `\n      ${detail}` : ""}`);
}

let child: ChildProcess | null = null;
let output = "";
async function startServer() {
	const started = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
		cwd: SERVER_DIR,
		env,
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
	await stopEngine(storage, { sig: "SIGKILL" });
	await waitFor(
		"the ports to be free",
		async () => (await portFree(ENGINE_PORT)) && (await portFree(HTTP_PORT)),
		20_000,
	);
}

/** Puts an actor to sleep through the engine, as an operator would; its next call starts it again. */
async function forceSleep(name: string, part: string) {
	const control = (path: string, method = "GET") =>
		fetch(`${ENDPOINT}${path}`, {
			method,
			headers: { Authorization: "Bearer default", "Content-Type": "application/json" },
			body: method === "GET" ? undefined : "{}",
		});
	// An actor created a moment ago can take a moment to be listed.
	const record = await waitFor(
		`the engine to list ${name} ${part}`,
		async () => {
			let cursor = "";
			for (;;) {
				const page = (await (
					await control(`/actors?namespace=default&name=${name}&limit=100${cursor && `&cursor=${cursor}`}`)
				).json()) as { actors: { actor_id: string; key: string }[]; pagination?: { cursor?: string | null } };
				const found = page.actors.find(entry => entry.key.split("/").includes(part));
				if (found) return found;
				cursor = page.pagination?.cursor ?? "";
				if (!cursor || !page.actors.length) return undefined;
			}
		},
		15_000,
		250,
	);
	const slept = await control(`/actors/${record.actor_id}/sleep?namespace=default`, "POST");
	if (!slept.ok) throw new Error(`the engine refused to sleep ${name}: HTTP ${slept.status}`);
	// The engine answers before the actor has stopped: wait for its stop to be seen.
	await new Promise(done => setTimeout(done, 1_500));
}

const codeOf = (call: Promise<unknown>) =>
	call.then(
		() => "ok",
		(error: { code?: string }) => error?.code ?? String(error),
	);
const count = (text: string) => output.split(text).length - 1;

async function main() {
	await startServer();
	const client = createClient<Registry>({ endpoint: ENDPOINT });
	const importer = () => ({ params: { token: issueServiceToken(IMPORT_SUBJECT) } });
	try {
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
		const { id } = await user.createSession({ profile: PROFILE } as never);
		const session = client.agentSession.get([uid, id], { params: { token: auth.token } });
		const turn = async (text: string) => {
			const before = ((await session.snapshot()) as SessionSnapshot).timeline.filter(
				item => item.kind === "turn.ended",
			).length;
			await session.prompt({ text } as never);
			return waitFor(
				`the turn "${text}" to end`,
				async () => {
					const now: SessionSnapshot | undefined = await session.snapshot().catch(() => undefined);
					const ended = now?.timeline.filter(item => item.kind === "turn.ended").length ?? 0;
					return now?.summary.status === "idle" && ended > before ? now : undefined;
				},
				60_000,
				100,
			);
		};
		const heldUser = () => client.user.get([uid], importer());
		const heldSession = () => client.agentSession.get([uid, id], importer());

		// --- No hold: as before ---------------------------------------------------------------------
		await turn("Say hello");
		expect("with no hold, a turn runs", true);
		expect(
			"with no hold, the import status says so",
			JSON.stringify(await heldUser().internalImportStatus()) === JSON.stringify({ held: null, awaitingWake: false }),
		);
		expect(
			"the import actions refuse a user token and an ordinary service token",
			(await codeOf(user.internalImportHold(EXPORT_ID))) === "forbidden" &&
				(await codeOf(
					client.user.get([uid], { params: { token: issueServiceToken("call") } }).internalImportHold(EXPORT_ID),
				)) === "forbidden",
		);
		expect(
			"the import's token reaches no ordinary internal action",
			(await codeOf(heldUser().internalSnapshotGenerations())) === "forbidden",
		);
		await forceSleep("user", uid);
		await forceSleep("agentSession", id);
		await turn("Say hello again");
		expect(
			"with no hold, an account and a session that slept wake as before and run a turn",
			count("import.held_wake") === 0,
		);

		// --- Held ------------------------------------------------------------------------------------
		const hold = await heldUser().internalImportHold(EXPORT_ID);
		await heldSession().internalImportHold(EXPORT_ID);
		expect("the account and the session are held for the export", hold.exportId === EXPORT_ID);
		expect(
			"a second import cannot take the hold",
			(await codeOf(heldUser().internalImportHold("x_ffffffffffffffff"))) === "import_conflict",
		);
		expect(
			"a held session refuses a turn",
			(await codeOf(session.prompt({ text: "Not now" } as never))) === "restoring",
		);
		expect(
			"a held account refuses a new session",
			(await codeOf(user.createSession({ profile: PROFILE } as never))) === "restoring",
		);
		expect("a held account refuses to delete a session", (await codeOf(user.deleteSession(id))) === "restoring");
		const read = (await session.snapshot()) as SessionSnapshot;
		const listed = await user.listSessions();
		expect(
			"a held session and account still answer reads",
			read.summary.status === "idle" && listed.some(entry => entry.id === id),
		);
		await forceSleep("user", uid);
		await forceSleep("agentSession", id);
		await user.listSessions();
		await session.snapshot();
		await waitFor(
			"both held wakes in the log",
			() =>
				output.includes(`import.held_wake type=user key=${uid} export=${EXPORT_ID}`) &&
				output.includes(`import.held_wake type=agentSession key=${uid}/${id} export=${EXPORT_ID}`),
			10_000,
		).then(
			() => expect("a held account and session wake and stop at the hold", true),
			error => expect("a held account and session wake and stop at the hold", false, String(error)),
		);
		expect(
			"they are still held after the wake",
			(await heldUser().internalImportStatus()).held?.exportId === EXPORT_ID &&
				(await codeOf(session.prompt({ text: "Still not" } as never))) === "restoring",
		);

		// --- Released --------------------------------------------------------------------------------
		expect(
			"a release for another export is refused",
			(await codeOf(heldSession().internalImportRelease("x_ffffffffffffffff"))) === "import_conflict",
		);
		const wakes = count("import.held_wake");
		expect(
			"the session and the account are released",
			(await heldSession().internalImportRelease(EXPORT_ID)).released &&
				(await heldUser().internalImportRelease(EXPORT_ID)).released,
		);
		for (const [name, actor] of [
			["session", heldSession],
			["account", heldUser],
		] as const)
			await waitFor(
				`the ${name} to start again after its release`,
				async () => {
					const status = await actor()
						.internalImportStatus()
						.catch(() => undefined);
					return status && status.held === null && !status.awaitingWake;
				},
				30_000,
				250,
			);
		expect("each release woke its actor again, without the hold", count("import.held_wake") === wakes);
		expect(
			"a second release is a no-op",
			!(await heldUser().internalImportRelease(EXPORT_ID)).released &&
				!(await heldSession().internalImportRelease(EXPORT_ID)).released,
		);
		await turn("Say hello once released");
		expect("a released session runs a turn", true);
		const another = await user.createSession({ profile: PROFILE } as never);
		expect("a released account creates a session", typeof another.id === "string");

		// --- Restored through the create input --------------------------------------------------------
		const exported = await client.agentSession
			.get([uid, id], { params: { token: issueServiceToken(EXPORT_SUBJECT) } })
			.internalExportSchema();
		const [metaRow] = exported.snapshot.meta!;
		const restoredId = `${id}r`;
		const meta = {
			...JSON.parse(String(metaRow!.data)),
			sessionId: restoredId,
			status: "running",
			sandboxId: "sb_gone",
		};
		const row = { id: 1, data: JSON.stringify(meta) };
		expect(
			"a session is created from its exported meta, and a second creation finds it",
			(await createRestored(client, "agentSession", [uid, restoredId], EXPORT_ID, row)) === "created" &&
				(await createRestored(client, "agentSession", [uid, restoredId], EXPORT_ID, row)) === "existed",
		);
		const restored = client.agentSession.get([uid, restoredId], { params: { token: auth.token } });
		await forceSleep("agentSession", restoredId);
		const back = (await restored.snapshot()) as SessionSnapshot;
		expect(
			"the restored session wakes held, idle and without a sandbox, with its title",
			back.summary.status === "idle" &&
				back.summary.title === JSON.parse(String(metaRow!.data)).title &&
				(await client.agentSession.get([uid, restoredId], importer()).internalImportStatus()).held?.exportId ===
					EXPORT_ID &&
				(await codeOf(restored.prompt({ text: "Not yet" } as never))) === "restoring",
		);
		const forgedId = `${id}f`;
		await client.agentSession.create([uid, forgedId], {
			input: { grant: createGrant("agentSession", [uid, `${id}z`]), restore: { exportId: EXPORT_ID, row } } as never,
			params: importer().params,
		});
		expect(
			"a restore with a grant for another key leaves no session",
			(await waitFor(
				"the forged session to be gone",
				async () =>
					(await codeOf(client.agentSession.get([uid, forgedId], { params: { token: auth.token } }).snapshot())) !==
					"ok",
				20_000,
				250,
			).catch(() => false)) === true,
		);
	} finally {
		await client.dispose();
		await stopServer();
		await removeDir(storage);
	}
}

try {
	await main();
} catch (error) {
	failed += 1;
	console.log(`FAIL  ${error instanceof Error ? error.stack : String(error)}\n${output.slice(-3000)}`);
	await stopServer().catch(() => {});
}
console.log(failed ? `${failed} check(s) failed` : "PASS import hold end to end");
process.exit(failed ? 1 : 0);
