// The platform's command sandbox for checks (`isolatedCommand`) and the snapshot that says what a turn changed.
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
import { type ChecksNote, HOME_MASKS, isolatedCommand, PlatformChecks, unknownChangeWords } from "./platform-checks.js";

/** Whether bwrap can make a sandbox here (it needs unprivileged user namespaces). In CI it must: ci-heavy.yml sets it up. */
const bwrap = spawnSync("/usr/bin/bwrap", ["--unshare-all", "--ro-bind", "/", "/", "--", "/bin/true"]).status === 0;
if (!bwrap && process.env.CI)
	test("bwrap can make a sandbox on this machine", () =>
		assert.fail(
			"bwrap cannot start here, so the sandbox cases would be skipped: install it and allow user namespaces",
		));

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

/** A workspace with a repository and a home for `isolatedCommand`, and ways to run a check in them. */
function sandboxed() {
	const root = mkdtempSync(join(tmpdir(), "wlp-isolated-"));
	const cwd = join(root, "w");
	const home = join(root, "home");
	mkdirSync(cwd);
	mkdirSync(home);
	execFileSync("git", ["init", "-q"], { cwd });
	/** The sandbox alone, without what the gate does around it. */
	const run = (command: string) => {
		const got = spawnSync("bash", ["-c", isolatedCommand(cwd, command, CODEX.readOnlyInWorkspace, home)], {
			cwd,
			encoding: "utf8",
		});
		return { code: got.status, out: got.stdout + got.stderr };
	};
	/** One check through the gate, which reads the links first and puts things back after. */
	const check = async (command: string, timeoutSeconds?: number) => {
		const gate = new PlatformChecks(
			localHandle(cwd).handle,
			[{ name: "c", command, timeoutSeconds }],
			() => undefined,
			{
				agent: CODEX.name,
				isolated: true,
				readOnly: CODEX.readOnlyInWorkspace,
			},
		);
		const [result] = await gate.runAll();
		return result!;
	};
	return { root, cwd, home, run, check, done: () => rmSync(root, { recursive: true, force: true }) };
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

test("a check writes the workspace and /tmp, reads the home, and cannot write, move or remove .git", {
	skip: !bwrap,
}, () => {
	const box = sandboxed();
	try {
		writeFileSync(join(box.home, "readable"), "home-ok");
		const allowed = box.run(`cat ${box.home}/readable && touch made /tmp/x && test "$XDG_CACHE_HOME" = /tmp/.cache`);
		assert.equal(allowed.code, 0, allowed.out);
		assert.match(allowed.out, /home-ok/);
		assert.ok(existsSync(join(box.cwd, "made")));
		assert.notEqual(box.run(`touch ${box.home}/x`).code, 0, "the home is read-only");
		const git = box.run("touch .git/x || mv .git .g || rm -rf .git; test -d .git && ! test -e .git/x");
		assert.equal(git.code, 0, git.out);
		assert.ok(existsSync(join(box.cwd, ".git", "HEAD")));
	} finally {
		box.done();
	}
});

test("a missing protected name cannot be made, and the gate leaves nothing, after a check stopped at its limit too", {
	skip: !bwrap,
}, async () => {
	const box = sandboxed();
	try {
		const made = await box.check(
			"mkdir -p .codex/x; mkdir -p .agents/skills; ln -s /etc .aws; echo hi > .aws/config; true",
		);
		assert.equal(made.status, "passed", made.output);
		for (const name of [".codex", ".agents", ".aws"]) assert.equal(existsSync(join(box.cwd, name)), false, name);
		// Stopped with TERM, then KILL: the directories it made are still taken away, by a run of their own.
		const stopped = await box.check("sleep 30", 1);
		assert.equal(stopped.status, "timed_out");
		for (const name of [".codex", ".agents", ".aws"]) assert.equal(existsSync(join(box.cwd, name)), false, name);
		// One left over (the platform's own: empty, mode 500) is used again, and taken away after.
		mkdirSync(join(box.cwd, ".codex"), { mode: 0o500 });
		assert.equal((await box.check("true")).status, "passed");
		assert.equal(existsSync(join(box.cwd, ".codex")), false);
	} finally {
		box.done();
	}
});

/** A handle over `localHandle` whose answer to a script that contains `marker` is `answer` instead. */
function answering(cwd: string, marker: string, answer: Partial<ExecResult>) {
	const { handle } = localHandle(cwd);
	return {
		cwd,
		run: (command: string, options?: { timeoutMs?: number }) =>
			command.includes(marker)
				? Promise.resolve({ exitCode: 0, stdout: "", stderr: "", timedOut: false, aborted: false, ...answer })
				: handle.run(command, options),
	};
}

test("a protected name that is a link, or a .git that is no directory: no check starts, and the reason names it", {
	skip: !bwrap,
}, async () => {
	const cases: Array<[string, (cwd: string) => void, RegExp]> = [
		[
			"a direct link",
			cwd => symlinkSync(".claude", join(cwd, ".agents")),
			/^\.agents is a link; checks on this isolation need it to be a real directory or absent\.$/,
		],
		[
			"a chained link",
			cwd => {
				mkdirSync(join(cwd, "real"));
				symlinkSync("real", join(cwd, "mid"));
				symlinkSync("mid", join(cwd, ".agents"));
			},
			/^\.agents is a link/,
		],
		[
			"a link to a nested target",
			cwd => {
				mkdirSync(join(cwd, "cfg", "codex"), { recursive: true });
				symlinkSync("cfg/codex", join(cwd, ".codex"));
			},
			/^\.codex is a link/,
		],
		["a dangling link", cwd => symlinkSync("later", join(cwd, ".aws")), /^\.aws is a link/],
		[
			".git as a link",
			cwd => {
				execFileSync("mv", [join(cwd, ".git"), join(cwd, "g")]);
				symlinkSync("g", join(cwd, ".git"));
			},
			/^\.git is a link/,
		],
		[
			".git as a file",
			cwd => {
				execFileSync("mv", [join(cwd, ".git"), join(cwd, "g")]);
				writeFileSync(join(cwd, ".git"), "gitdir: g\n");
			},
			/^\.git is not a directory/,
		],
	];
	for (const [what, make, reason] of cases) {
		const box = sandboxed();
		try {
			make(box.cwd);
			const result = await box.check("echo ran > ran.txt");
			assert.equal(result.status, "could_not_start", what);
			assert.match(result.startError, reason, what);
			assert.equal(existsSync(join(box.cwd, "ran.txt")), false, `${what}: the check ran`);
		} finally {
			box.done();
		}
	}
});

test("a check that exits 125 is a failure like any other where nothing is wrong with the protected names", {
	skip: !bwrap,
}, async () => {
	const box = sandboxed();
	try {
		const result = await box.check("exit 125");
		assert.equal(result.status, "failed");
		assert.equal(result.exitCode, 125);
	} finally {
		box.done();
	}
});

test("a wrapper that fails before the check starts is a check not started, never a failure of the code", {
	skip: !bwrap,
}, async () => {
	const box = sandboxed();
	try {
		// .codex is missing and cannot be made: the workspace's top is not writable.
		execFileSync("chmod", ["555", box.cwd]);
		const result = await box.check("true");
		execFileSync("chmod", ["755", box.cwd]);
		assert.equal(result.status, "could_not_start", JSON.stringify(result));
		assert.match(result.startError, /could not prepare the workspace's protected names/);
	} finally {
		execFileSync("chmod", ["755", box.cwd]);
		box.done();
	}
});

test("where the protected names cannot be read, no check starts", async () => {
	const cwd = repository();
	try {
		const gate = new PlatformChecks(
			answering(cwd, "wlp:link", { exitCode: 1 }),
			[{ name: "test", command: "true" }],
			() => undefined,
			{ agent: CODEX.name, isolated: true, readOnly: CODEX.readOnlyInWorkspace },
		);
		const [result] = await gate.runAll();
		assert.equal(result?.status, "could_not_start");
		assert.match(result?.startError ?? "", /could not read the workspace's protected names/);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("home masks hide credentials, never cover the workspace, and a link in their way does not stop the sandbox", {
	skip: !bwrap,
}, () => {
	const box = sandboxed();
	try {
		mkdirSync(join(box.home, "dotfiles"));
		writeFileSync(join(box.home, "dotfiles", "npmrc"), "SECRET-TOKEN");
		symlinkSync("dotfiles/npmrc", join(box.home, ".npmrc"));
		mkdirSync(join(box.root, "elsewhere"));
		writeFileSync(join(box.root, "elsewhere", "netrc"), "SECRET-NETRC");
		symlinkSync(join(box.root, "elsewhere", "netrc"), join(box.home, ".netrc"));
		// ~/.ssh is the workspace's tests, and ~/.config is a link: neither is masked, and the sandbox starts.
		mkdirSync(join(box.cwd, "tests"));
		writeFileSync(join(box.cwd, "tests", "a.test"), "a test");
		symlinkSync(join(box.cwd, "tests"), join(box.home, ".ssh"));
		mkdirSync(join(box.root, "config", "gh"), { recursive: true });
		symlinkSync(join(box.root, "config"), join(box.home, ".config"));
		const read = box.run(`cat ${box.home}/.npmrc ${box.home}/.netrc 2>/dev/null; ls tests`);
		assert.equal(read.code, 0, read.out);
		assert.doesNotMatch(read.out, /SECRET/);
		assert.match(read.out, /a\.test/);
	} finally {
		box.done();
	}
});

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
		assert.equal(await gate.settle(), null);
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
		await gate.settle();
		assert.equal(events.filter(e => e.type === "snapshot.taken").length, 2);
		assert.equal(ran(), 1);
		assert.equal(gate.ended, "passed");
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("a nested repository: the note says so, and every check runs", { skip: !bwrap }, async () => {
	const cwd = repository();
	try {
		execFileSync("git", ["init", "-q", join(cwd, "vendor", "lib")]);
		const { gate, notes, ran } = isolatedGate(cwd);
		await gate.begin();
		await gate.settle();
		assert.equal(ran(), 2, "every check ran");
		assert.match(notes.at(-1)?.text ?? "", /^The workspace holds a submodule or a nested git repository/);
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});
