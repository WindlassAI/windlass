// The snapshot that says what a turn changed, for the platform's checks.
// The snapshot cases run bash, git and python3 on this machine in a temporary repository: no Docker, no network.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WindlassEvent } from "../contract.js";
import type { ExecResult } from "./api.js";
import { CODEX } from "./harnesses.js";
import { PlatformChecks } from "./platform-checks.js";

/** A handle that runs each command with bash in `cwd` on this machine, stopping it as the platform does at its limit. */
function localHandle(cwd: string) {
	const ran: string[] = [];
	return {
		ran,
		handle: {
			cwd,
			run(command: string, options: { timeoutMs?: number } = {}): Promise<ExecResult> {
				ran.push(command);
				return new Promise(resolve => {
					const child = spawn("bash", ["-c", command], { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
					let stdout = "";
					let stderr = "";
					let timedOut = false;
					const stop = (signal: NodeJS.Signals) => {
						try {
							process.kill(-child.pid!, signal);
						} catch {}
					};
					// TERM to the run, then KILL two seconds later (command.ts `runCommand`).
					const timer =
						options.timeoutMs === undefined
							? undefined
							: setTimeout(() => {
									timedOut = true;
									stop("SIGTERM");
									setTimeout(() => stop("SIGKILL"), 2000).unref();
								}, options.timeoutMs);
					child.stdout.on("data", chunk => (stdout += chunk));
					child.stderr.on("data", chunk => (stderr += chunk));
					child.on("close", code => {
						clearTimeout(timer);
						resolve({ exitCode: timedOut ? null : code, stdout, stderr, timedOut, aborted: false });
					});
				});
			},
		},
	};
}

function repository(): string {
	const cwd = mkdtempSync(join(tmpdir(), "wlp-snapshot-"));
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd });
	git("init", "-q", "-b", "main");
	writeFileSync(join(cwd, "a.txt"), "one\n");
	mkdirSync(join(cwd, "docs"));
	writeFileSync(join(cwd, "docs", "guide.md"), "guide\n");
	git("add", "-A");
	git("commit", "-q", "-m", "base");
	return cwd;
}

const saved = [
	{ name: "a", command: "true", when: ["a.txt", "new/**"] },
	{ name: "docs", command: "true", when: ["docs/**"] },
];

test("what a turn changed is read with git and a private index: changed, added and removed files", async () => {
	const cwd = repository();
	try {
		const { handle, ran } = localHandle(cwd);
		const events: WindlassEvent[] = [];
		const gate = new PlatformChecks(handle, saved, event => events.push(event), { agent: CODEX.name });
		await gate.begin();
		mkdirSync(join(cwd, "new"));
		writeFileSync(join(cwd, "new", "file.txt"), "x\n");
		assert.equal(await gate.settle(), null);
		assert.deepEqual(
			ran.filter(command => command === "true"),
			["true"],
			"only the check that covers new/file.txt",
		);
		assert.equal(events.filter(e => e.type === "snapshot.taken").length, 2);
		// A file removed after the base commit, and one put back as it was: only the removal counts.
		const second = new PlatformChecks(handle, saved, () => undefined, { agent: CODEX.name });
		await second.begin();
		rmSync(join(cwd, "docs", "guide.md"));
		writeFileSync(join(cwd, "new", "file.txt"), "x\n");
		ran.length = 0;
		await second.settle();
		assert.deepEqual(ran.filter(command => command === "true").length, 1, "docs ran for the removed guide");
		assert.equal(second.ended, "passed");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
