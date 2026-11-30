// The platform's command sandbox for checks (`isolatedCommand`) and the snapshot that says what a turn changed.
// The snapshot cases run bash, git and python3 on this machine in a temporary repository: no Docker, no network.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WindlassEvent } from "../contract.js";
import type { ExecResult } from "./api.js";
import { CODEX } from "./harnesses.js";
import { type ChecksNote, HOME_MASKS, isolatedCommand, PlatformChecks, UNSAFE_WORDS } from "./platform-checks.js";

/** The arguments the script would hand to bwrap in `cwd`, with bwrap replaced by printing them. */
function argsIn(cwd: string, readOnly: readonly string[]): string[] {
	const script = isolatedCommand(cwd, "true", readOnly).replace(/^"\$@"/m, `printf '%s\\n' "$@"`);
	return execFileSync("bash", ["-c", script], { cwd, encoding: "utf8" }).trimEnd().split("\n");
}

test("a check sees the system and the home read-only, writes only the workspace and /tmp, and runs as a login shell", () => {
	const script = isolatedCommand("/workspace", "npm test", CODEX.readOnlyInWorkspace);
	const set = script.split("\n")[0]!;
	const order = [
		"--unshare-all",
		"--clearenv",
		"--ro-bind /usr /usr",
		"--ro-bind /etc /etc",
		"--tmpfs /tmp",
		"--ro-bind-try /home/agent /home/agent",
		"--setenv HOME /home/agent",
		"--bind /workspace /workspace",
		"--chdir /workspace",
	].map(part => set.indexOf(part));
	assert.ok(
		order.every(at => at >= 0),
		set,
	);
	assert.deepEqual(
		order,
		[...order].sort((a, b) => a - b),
		"in this order: the home's bind comes before the workspace's",
	);
	// The workspace's read-only names, then the masks, then bwrap: nothing bound after a mask shows what it hides.
	const lines = script.split("\n");
	assert.equal(lines.length, 4);
	assert.match(
		lines[1]!,
		/^for p in \/workspace\/\.git \/workspace\/\.agents \/workspace\/\.codex \/workspace\/\.aws; do/,
	);
	assert.match(lines[1]!, /--ro-bind "\$p" "\$p"/);
	assert.match(lines[2]!, /^for p in \/home\/agent\/\.ssh /);
	for (const path of HOME_MASKS)
		assert.ok(lines[2]!.includes(`/home/agent/${path} `) || lines[2]!.includes(`/home/agent/${path};`), path);
	assert.match(lines[2]!, /--tmpfs "\$p" --remount-ro "\$p"/);
	assert.match(lines[2]!, /--ro-bind \/dev\/null "\$p"/);
	assert.equal(lines[3], `"$@" -- /bin/bash -lc 'npm test'`);
	assert.ok(
		!script.includes("--share-net") && !script.includes("/opt"),
		"no network, and no agent's own configuration",
	);
	// `.git` is the platform's own: kept read-only for any agent.
	assert.match(isolatedCommand("/w", "true").split("\n")[1]!, /^for p in \/w\/\.git; do/);
	assert.throws(() => isolatedCommand("/w", "true", ["../etc"]));
	assert.throws(() => isolatedCommand("/w", "true", ["a/b"]));
	assert.throws(() => isolatedCommand("/w", "true", [".."]));
});

test("only what is there and is no link is bound read-only in the workspace", () => {
	const cwd = mkdtempSync(join(tmpdir(), "wlp-isolated-"));
	try {
		mkdirSync(join(cwd, ".git"));
		writeFileSync(join(cwd, ".codex"), "");
		symlinkSync("/tmp", join(cwd, ".agents"));
		const args = argsIn(cwd, CODEX.readOnlyInWorkspace);
		const bound = args.flatMap((arg, i) => (arg === "--ro-bind" && args[i + 1]!.startsWith(cwd) ? [args[i + 1]] : []));
		assert.deepEqual(bound, [join(cwd, ".git"), join(cwd, ".codex")]);
		assert.equal(args.at(-1), "true");
		assert.deepEqual(args.slice(-4, -1), ["--", "/bin/bash", "-lc"]);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

/** A handle that runs each command with bash in `cwd` on this machine. */
function localHandle(cwd: string) {
	const ran: string[] = [];
	return {
		ran,
		handle: {
			cwd,
			run(command: string): Promise<ExecResult> {
				ran.push(command);
				return new Promise(resolve => {
					const child = spawn("bash", ["-c", command], { cwd, stdio: ["ignore", "pipe", "pipe"] });
					let stdout = "";
					let stderr = "";
					child.stdout.on("data", chunk => (stdout += chunk));
					child.stderr.on("data", chunk => (stderr += chunk));
					child.on("close", code => resolve({ exitCode: code, stdout, stderr, timedOut: false, aborted: false }));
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

test("what a turn changed is read with the platform's workspace git: changed, added and removed files", async () => {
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

test("a .git/config that names a filter is not run: the snapshot says nothing, and every check runs", async () => {
	const cwd = repository();
	const mark = `${cwd}.filter-ran`;
	try {
		const { handle, ran } = localHandle(cwd);
		const notes: ChecksNote[] = [];
		const events: WindlassEvent[] = [];
		const gate = new PlatformChecks(
			handle,
			saved,
			(event, note) => {
				events.push(event);
				if (note) notes.push(note);
			},
			{ agent: CODEX.name },
		);
		const config = join(cwd, ".git", "config");
		writeFileSync(config, `${readFileSync(config, "utf8")}[filter "x"]\n\tclean = touch ${mark}\n`);
		writeFileSync(join(cwd, ".gitattributes"), "* filter=x\n");
		writeFileSync(join(cwd, "a.txt"), "two\n");
		await gate.begin();
		assert.equal(await gate.settle(), null);
		assert.equal(existsSync(mark), false, "the filter never ran");
		assert.equal(events.filter(e => e.type === "snapshot.taken").length, 0);
		assert.equal(ran.filter(command => command === "true").length, 2, "every check ran");
		assert.ok(notes.at(-1)?.text.startsWith(UNSAFE_WORDS), notes.at(-1)?.text);
		assert.equal(gate.ended, "passed");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
		rmSync(mark, { force: true });
	}
});
