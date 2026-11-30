/**
 * The application-level export end to end, through real actors on fake sandboxes: a user with a sealed secret and a
 * session that ran a turn, read by src/export.ts as the self-host wrapper runs it (a directory, then a tar stream).
 *
 *   cd server && npx tsx ../scripts/export-e2e.ts
 *
 * It starts a server of its own on fresh state, on OS-assigned ports. No model is called and nothing leaves the machine.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Registry } from "../server/src/client.js";
import type { SessionSnapshot } from "../server/src/contract.js";
import { removeDir, stopEngine } from "./check-cleanup.js";
import { localListeners, portFree } from "./check-listeners.js";
import { waitFor } from "./check-wait.js";
import { loginHttp } from "./login-http.js";

process.env.RIVET_LOG_LEVEL ??= "silent";
const { createClient } = await import("../server/src/client.js");

const SERVER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../server");
const {
	engine: ENGINE_PORT,
	http: [HTTP_PORT],
} = await localListeners();
const ENDPOINT = `http://127.0.0.1:${ENGINE_PORT}`;
const API = `http://127.0.0.1:${HTTP_PORT}`;
const PROFILE = "docker-windlass-sandbox" as const;
const PLAINTEXT = `export-e2e-${randomBytes(6).toString("hex")}`;
const storage = mkdtempSync(join(tmpdir(), "wlp-export-e2e-"));
const out = mkdtempSync(join(tmpdir(), "wlp-export-out-"));
const env: Record<string, string | undefined> = {
	...process.env,
	WLP_DEMO: "1",
	WLP_SANDBOX: "fake",
	WLP_SECRET: randomBytes(24).toString("hex"),
	WLP_COMMIT: "e2e0000000000000000000000000000000000000",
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

/** Runs the export script as the wrapper does; resolves with its stdout. */
function runExport(args: string[]): Promise<{ code: number | null; stdout: Buffer; stderr: string }> {
	return new Promise(done => {
		const run = spawn(process.execPath, ["--import", "tsx", "src/export.ts", "--pause-ms", "0", ...args], {
			cwd: SERVER_DIR,
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		const stdout: Buffer[] = [];
		let stderr = "";
		run.stdout.on("data", chunk => stdout.push(chunk));
		run.stderr.on("data", chunk => {
			stderr += chunk;
		});
		run.on("exit", code => done({ code, stdout: Buffer.concat(stdout), stderr }));
	});
}

const filesUnder = (root: string): string[] =>
	readdirSync(root, { recursive: true, encoding: "utf8" })
		.filter(path => statSync(join(root, path)).isFile())
		.map(path => relative(root, join(root, path)))
		.sort();
const jsonl = (path: string) =>
	readFileSync(path, "utf8")
		.trimEnd()
		.split("\n")
		.map(
			line => JSON.parse(line) as { t: string; table?: string; row?: Record<string, unknown>; [k: string]: unknown },
		);

async function main() {
	await startServer();
	const client = createClient<Registry>({ endpoint: ENDPOINT });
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
		await user.saveAccountSecret({ profile: PROFILE, name: "EXPORT_CHECK", value: PLAINTEXT, scope: "agent" });
		const { id } = await user.createSession({ profile: PROFILE } as never);
		const session = client.agentSession.get([uid, id], { params: { token: auth.token } });
		await session.prompt({ text: "Say hello" } as never);
		const done = await waitFor("the turn to end", async () => {
			const now: SessionSnapshot | undefined = await session.snapshot().catch(() => undefined);
			return now?.summary.status === "idle" && now.timeline.some(item => item.kind === "turn.ended") ? now : undefined;
		});

		// The export actions refuse every token but the export's own.
		const { serviceParams } = await import("../server/src/auth.js");
		const refused = async (call: Promise<unknown>) =>
			call.then(
				() => false,
				() => true,
			);
		expect(
			"the export actions refuse a user token and an ordinary service token",
			(await refused(user.internalExportSchema())) &&
				(await refused(client.user.get([uid], { params: serviceParams() }).internalExportSchema())),
		);

		const dir = await runExport(["--out", out]);
		expect("the export to a directory finishes", dir.code === 0, dir.stderr.slice(-2000));
		const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
		expect(
			"the manifest is complete with no problems",
			manifest.complete === true && manifest.errors === 0,
			readFileSync(join(out, "errors.jsonl"), "utf8"),
		);
		expect("the manifest names the build commit", manifest.platform.commit === env.WLP_COMMIT);
		expect(
			"one user and one session were exported",
			manifest.actorTypes.user?.instances === 1 && manifest.actorTypes.agentSession?.instances === 1,
			JSON.stringify(manifest.actorTypes),
		);
		const userFile = jsonl(join(out, `actors/user/${uid}.jsonl`));
		const sessionFile = jsonl(join(out, `actors/agentSession/${uid}/${id}.jsonl`));
		const secretRow = userFile.find(line => line.table === "account_secret")?.row;
		expect(
			"the account secret is exported as its ciphertext, and its key id is in the manifest",
			typeof secretRow?.sealed === "string" &&
				secretRow.sealed.startsWith("wlps1.") &&
				manifest.sealing.keyIds.includes(secretRow.sealed.split(".")[1]) &&
				manifest.sealing.byColumn["user.account_secret.sealed"] === 1,
			JSON.stringify(manifest.sealing),
		);
		const everything = filesUnder(out)
			.map(path => readFileSync(join(out, path), "utf8"))
			.join("\n");
		expect("the secret's value appears nowhere in the export", !everything.includes(PLAINTEXT));
		const sessionsRow = userFile.find(line => line.table === "sessions" && line.row?.id === id)?.row;
		expect("the user's session index row carries its change mark", typeof sessionsRow?.changed === "number");
		const timeline = sessionFile.filter(line => line.table === "timeline");
		const end = sessionFile.at(-1)!;
		expect(
			"the session's file holds its whole timeline, counted in its end line",
			timeline.length === done.timeline.length && (end.counts as Record<string, number>).timeline === timeline.length,
			`${timeline.length} rows, ${done.timeline.length} in the snapshot`,
		);
		expect(
			"live tables are left out",
			!sessionFile.some(line => line.table === "runner_frames" || line.table === "turn_checkpoint") &&
				!userFile.some(line => line.table === "usage_hold" || line.table === "kept_sandbox"),
		);
		const hashes = Object.entries(manifest.files as Record<string, { sha256: string }>);
		expect(
			"every file's hash matches the manifest",
			hashes.length > 0 &&
				hashes.every(
					([path, file]) =>
						createHash("sha256")
							.update(readFileSync(join(out, path)))
							.digest("hex") === file.sha256,
				),
		);

		const tar = await runExport(["--tar", "--types", "user,agentSession"]);
		expect("the export as a tar stream finishes", tar.code === 0, tar.stderr.slice(-2000));
		writeFileSync(join(storage, "export.tar"), tar.stdout);
		const listed = execFileSync("tar", ["-tf", join(storage, "export.tar")], { encoding: "utf8" })
			.trim()
			.split("\n");
		expect(
			"the tar stream holds the manifest and the actor files, with nothing else on stdout",
			listed.includes("manifest.json") &&
				listed.includes(`actors/user/${uid}.jsonl`) &&
				listed.includes(`actors/agentSession/${uid}/${id}.jsonl`),
			listed.join(", "),
		);
	} finally {
		await client.dispose();
		await stopServer();
		await removeDir(storage);
		await removeDir(out);
	}
}

try {
	await main();
} catch (error) {
	failed += 1;
	console.log(`FAIL  ${error instanceof Error ? error.stack : String(error)}\n${output.slice(-2000)}`);
	await stopServer().catch(() => {});
}
console.log(failed ? `${failed} check(s) failed` : "PASS export end to end");
process.exit(failed ? 1 : 0);
