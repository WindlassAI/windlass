// The platform's command sandbox for checks (`isolatedCommand`) and the snapshot that says what a turn changed.
// The snapshot cases run bash, git and python3 on this machine in a temporary repository: no Docker, no network.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { WindlassEvent } from "../contract.js";
import type { ExecResult } from "./api.js";
import { CODEX } from "./harnesses.js";
import { type ChecksNote, HOME_MASKS, isolatedCommand, PlatformChecks, unknownChangeWords } from "./platform-checks.js";

/** Whether bwrap can make a sandbox here (it needs unprivileged user namespaces); the sandbox cases are skipped where not. */
const bwrap = spawnSync("/usr/bin/bwrap", ["--unshare-all", "--ro-bind", "/", "/", "--", "/bin/true"]).status === 0;

/** A workspace with a repository and a home for `isolatedCommand`, and a way to run a check in them. */
function sandboxed() {
	const root = mkdtempSync(join(tmpdir(), "wlp-isolated-"));
	const cwd = join(root, "w");
	const home = join(root, "home");
	mkdirSync(cwd);
	mkdirSync(home);
	execFileSync("git", ["init", "-q"], { cwd });
	const run = (command: string) => {
		const got = spawnSync("bash", ["-c", isolatedCommand(cwd, command, CODEX.readOnlyInWorkspace, home)], {
			cwd,
			encoding: "utf8",
		});
		return { code: got.status, out: got.stdout + got.stderr };
	};
	return { root, cwd, home, run, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("only names at the workspace's top can be kept read-only, and .git always is", () => {
	assert.throws(() => isolatedCommand("/w", "true", ["../etc"]));
	assert.throws(() => isolatedCommand("/w", "true", ["a/b"]));
	assert.throws(() => isolatedCommand("/w", "true", [".."]));
	assert.ok(isolatedCommand("/w", "true").includes("/w/.git"));
	assert.ok(
		HOME_MASKS.includes(".claude") && HOME_MASKS.includes(".local/share/windlass") && HOME_MASKS.includes(".ssh"),
	);
});

test("a check writes the workspace and /tmp, reads the home, and changes nothing the agent's sandbox keeps", {
	skip: !bwrap,
}, () => {
	const box = sandboxed();
	try {
		writeFileSync(join(box.home, "readable"), "home-ok");
		const allowed = box.run(`cat ${box.home}/readable && touch made /tmp/x && test "$XDG_CACHE_HOME" = /tmp/.cache`);
		assert.equal(allowed.code, 0, allowed.out);
		assert.match(allowed.out, /home-ok/);
		assert.ok(existsSync(join(box.cwd, "made")));
		const home = box.run(`touch ${box.home}/x`);
		assert.notEqual(home.code, 0, "the home is read-only");
		// .git is there: it cannot be written, moved or removed.
		const git = box.run("touch .git/x || mv .git .g || rm -rf .git; test -d .git && ! test -e .git/x");
		assert.equal(git.code, 0, git.out);
		assert.ok(existsSync(join(box.cwd, ".git", "HEAD")));
		// Missing names cannot be made, a link included, and nothing is left behind.
		const missing = box.run("mkdir -p .codex/x; mkdir -p .agents/skills; ln -s /etc .aws; true");
		assert.equal(missing.code, 0);
		for (const name of [".codex", ".agents", ".aws"]) assert.equal(existsSync(join(box.cwd, name)), false, name);
	} finally {
		box.done();
	}
});

test("a protected name that is a link: a check that replaces it fails, and the link is put back", {
	skip: !bwrap,
}, () => {
	const box = sandboxed();
	try {
		mkdirSync(join(box.cwd, "shared"));
		symlinkSync("shared", join(box.cwd, ".agents"));
		const kept = box.run("true");
		assert.equal(kept.code, 0, kept.out);
		const replaced = box.run("rm .agents && mkdir -p .agents/skills && echo hi > .agents/skills/x");
		assert.equal(replaced.code, 1);
		assert.match(replaced.out, /The check replaced \.agents, which it may not change; the platform put it back\./);
		assert.ok(lstatSync(join(box.cwd, ".agents")).isSymbolicLink());
		assert.equal(readlinkSync(join(box.cwd, ".agents")), "shared");
	} finally {
		box.done();
	}
});

test("a masked home path is hidden, and one that is a link to outside the sandbox does not stop it", {
	skip: !bwrap,
}, () => {
	const box = sandboxed();
	try {
		mkdirSync(join(box.home, ".ssh"));
		writeFileSync(join(box.home, ".ssh", "id"), "SECRET-KEY");
		mkdirSync(join(box.home, "dotfiles"));
		writeFileSync(join(box.home, "dotfiles", "npmrc"), "SECRET-TOKEN");
		symlinkSync("dotfiles/npmrc", join(box.home, ".npmrc"));
		symlinkSync(join(box.root, "elsewhere", "netrc"), join(box.home, ".netrc"));
		mkdirSync(join(box.root, "elsewhere"));
		writeFileSync(join(box.root, "elsewhere", "netrc"), "SECRET-NETRC");
		const read = box.run(`cat ${box.home}/.ssh/id ${box.home}/.npmrc ${box.home}/.netrc 2>/dev/null; true`);
		assert.equal(read.code, 0, read.out);
		assert.doesNotMatch(read.out, /SECRET/);
	} finally {
		box.done();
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

/** A gate where checks run `isolated`, as for Codex on Strict, recording what it emits. */
function isolatedGate(cwd: string) {
	const { handle } = localHandle(cwd);
	const notes: ChecksNote[] = [];
	const events: WindlassEvent[] = [];
	const gate = new PlatformChecks(
		handle,
		saved,
		(event, note) => {
			events.push(event);
			if (note) notes.push(note);
		},
		{ agent: CODEX.name, isolated: true, readOnly: CODEX.readOnlyInWorkspace },
	);
	const ran = () =>
		(events.find(e => e.type === "checks.finished")?.data?.evidence as { checks: unknown[] } | undefined)?.checks
			.length ?? 0;
	return { gate, notes, events, ran };
}

test("a .git/config that names a filter is not run: the snapshot says nothing, and every check runs", {
	skip: !bwrap,
}, async () => {
	const cwd = repository();
	const mark = `${cwd}.filter-ran`;
	try {
		const { gate, notes, events, ran } = isolatedGate(cwd);
		const config = join(cwd, ".git", "config");
		writeFileSync(config, `${readFileSync(config, "utf8")}[filter "x"]\n\tclean = touch ${mark}\n`);
		writeFileSync(join(cwd, ".gitattributes"), "* filter=x\n");
		writeFileSync(join(cwd, "a.txt"), "two\n");
		await gate.begin();
		assert.equal(await gate.settle(true, 3), null);
		assert.equal(existsSync(mark), false, "the filter never ran");
		assert.equal(events.filter(e => e.type === "snapshot.taken").length, 0);
		assert.equal(ran(), 2, "every check ran");
		assert.ok(notes.at(-1)?.text.startsWith(unknownChangeWords({ unsafe: "filter.x.clean" })), notes.at(-1)?.text);
		assert.equal(gate.ended, "passed");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
		rmSync(mark, { force: true });
	}
});

test("where checks run isolated, the platform's workspace git reads what changed, and only the check covering it runs", {
	skip: !bwrap,
}, async () => {
	const cwd = repository();
	try {
		const { gate, events, ran } = isolatedGate(cwd);
		await gate.begin();
		mkdirSync(join(cwd, "new"));
		writeFileSync(join(cwd, "new", "file.txt"), "x\n");
		await gate.settle(true, 1);
		assert.equal(events.filter(e => e.type === "snapshot.taken").length, 2);
		assert.equal(ran(), 1);
		assert.equal(gate.ended, "passed");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("a nested repository: the note says so, and a turn with no tool call runs no check", {
	skip: !bwrap,
}, async () => {
	const cwd = repository();
	try {
		execFileSync("git", ["init", "-q", join(cwd, "vendor", "lib")]);
		const busy = isolatedGate(cwd);
		await busy.gate.begin();
		await busy.gate.settle(true, 1);
		assert.equal(busy.ran(), 2, "every check ran");
		assert.match(busy.notes.at(-1)?.text ?? "", /^The workspace holds a submodule or a nested git repository/);
		const idle = isolatedGate(cwd);
		await idle.gate.begin();
		assert.equal(await idle.gate.settle(true, 0), null);
		assert.equal(idle.ran(), 0);
		assert.equal(idle.gate.ended, "not_needed");
		assert.equal(
			idle.notes.at(-1)?.text,
			`${CODEX.name} made no tool call in this turn, so the platform ran no check.`,
		);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
