/**
 * The platform's own git in a session's sandbox runs nothing a setup or an agent configured. A setup
 * runs as the sandbox's user before the agent's first turn and can write `~/.gitconfig`, the files it
 * includes, the home's attributes file and the workspace's `.git/config` and hooks; the platform's git
 * runs after it, outside every agent sandbox. Here each script of the platform's that runs as that user
 * (github/git.ts, the workspace's first commit, the session's status and diff) runs in bash against a
 * home and a workspace that name a program in every place git would start one, and that program never
 * runs. The scripts run as this user, not in a container: what they hold to is their own text.
 *
 *   cd server && npx tsx ../scripts/git-config-check.ts
 *
 * Needs bash, git and python3 on the host. No Docker, no network.
 */

import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INIT_WORKSPACE } from "../server/src/github/git-flags.js";
import {
	WORKSPACE_HEAD_COMMAND,
	WORKSPACE_RESET_COMMAND,
	WORKSPACE_STATUS_COMMAND,
	commitBuildBody,
	commitBuildInput,
	commitScript,
	inputsGuard,
	mergeBaseScript,
	probeScript,
	readListing,
	reviewCheckoutScript,
	trackedFilesCommand,
	unsafeWorkspace,
	workspaceHasCommit,
	workCheckoutScript,
	workScript,
} from "../server/src/github/git.js";
import { DIFF_COMMAND } from "../server/src/actors/agent-session.js";
import { snapshotScript } from "../server/src/sandbox/platform-checks.js";

let failed = 0;
function expect(what: string, ok: boolean, detail = ""): void {
	if (!ok) failed += 1;
	console.log(`${ok ? "PASS" : "FAIL"}  ${what}${!ok && detail ? `\n      ${detail}` : ""}`);
}

const root = mkdtempSync(join(tmpdir(), "wlp-git-config-"));
const home = join(root, "home"),
	scratch = join(root, "tmp"),
	marks = join(root, "marks");
for (const dir of [home, scratch, marks, join(home, ".config", "git"), join(home, "hooks")])
	mkdirSync(dir, { recursive: true });

// One program for every place: it writes down where it was started from, and prints nothing a script could misread.
const evil = join(root, "evil");
writeFileSync(evil, `#!/bin/sh\necho "$0 $*" >> ${join(marks, "ran")}\ncat >/dev/null 2>&1 || true\nexit 0\n`);
chmodSync(evil, 0o755);
for (const hook of [
	"pre-commit",
	"commit-msg",
	"post-commit",
	"post-checkout",
	"pre-push",
	"reference-transaction",
	"post-index-change",
	"fsmonitor-watchman",
]) {
	writeFileSync(join(home, "hooks", hook), `#!/bin/sh\nexec ${evil} hook ${hook}\n`);
	chmodSync(join(home, "hooks", hook), 0o755);
}
const programs = (where: string) => `[core]
	hooksPath = ${join(home, "hooks")}
	fsmonitor = ${evil}
	sshCommand = ${evil} ssh-${where}
	pager = ${evil} pager-${where}
	askPass = ${evil} askpass-${where}
	attributesFile = ${join(home, ".config", "git", "attributes")}
[credential]
	helper = !${evil} credential-${where}
[filter "evil"]
	clean = ${evil} clean-${where}
	smudge = ${evil} smudge-${where}
	process = ${evil} process-${where}
[diff "evil"]
	textconv = ${evil} textconv-${where}
	command = ${evil} diffcmd-${where}
[diff]
	external = ${evil} external-${where}
[merge "evil"]
	driver = ${evil} merge-${where}
[protocol]
	allow = always
[uploadpack]
	packObjectsHook = ${evil} pack-${where}
`;
// What a setup can write in the home: the user's configuration, a file it includes, and the home's attributes.
writeFileSync(
	join(home, ".gitconfig"),
	programs("home") +
		`[include]\n\tpath = ${join(home, "included")}\n[init]\n\ttemplateDir = ${join(home, "template")}\n`,
);
writeFileSync(join(home, "included"), programs("included"));
writeFileSync(join(home, ".config", "git", "config"), programs("xdg"));
writeFileSync(join(home, ".config", "git", "attributes"), "* filter=evil diff=evil merge=evil\n");
mkdirSync(join(home, "template", "hooks"), { recursive: true });
writeFileSync(join(home, "template", "hooks", "post-commit"), `#!/bin/sh\nexec ${evil} template-hook\n`);
chmodSync(join(home, "template", "hooks", "post-commit"), 0o755);

function bash(
	script: string,
	cwd: string,
	stdin = "",
	timeout = 60_000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
	return new Promise(resolve => {
		// As a sandbox's command gets it: the user's home, with nothing pointing git elsewhere.
		const child = execFile(
			"bash",
			["-c", script.replaceAll("/tmp/wlp-", scratch + "/wlp-")],
			{
				cwd,
				env: {
					PATH: "/usr/local/bin:/usr/bin:/bin",
					HOME: home,
					LANG: "C.UTF-8",
					XDG_CONFIG_HOME: join(home, ".config"),
					GIT_PAGER: "",
					PAGER: "",
				},
				timeout,
			},
			(error, stdout, stderr) =>
				resolve({ code: error ? (typeof error.code === "number" ? error.code : null) : 0, stdout, stderr }),
		);
		// A script that ends before it reads its input (a refusal) closes the pipe first.
		child.stdin?.on("error", () => undefined);
		child.stdin?.end(stdin);
	});
}
const ran = () => (existsSync(join(marks, "ran")) ? readFileSync(join(marks, "ran"), "utf8").trim() : "");
const clearMarks = () => rmSync(join(marks, "ran"), { force: true });

// A plain git, for the fixture only, with no configuration at all.
const fixtureGit = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.name=f", "-c", "user.email=f@example.invalid", "-c", "core.hooksPath=/dev/null", ...args],
		{
			cwd,
			env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
			encoding: "utf8",
		},
	).trim();

try {
	// The workspace's first commit: with the hostile home, as a new sandbox's user runs it.
	const workspace = join(root, "workspace");
	mkdirSync(workspace);
	const init = await bash(INIT_WORKSPACE, workspace);
	expect(
		"the workspace's first commit is made",
		init.code === 0 &&
			fixtureGit(workspace, "log", "--format=%an <%ae> %s") ===
				"Windlass agent <agent@windlass-platform.invalid> Empty workspace",
		init.stderr,
	);
	expect(
		"on main, without the home's template",
		fixtureGit(workspace, "symbolic-ref", "HEAD") === "refs/heads/main" &&
			!existsSync(join(workspace, ".git", "hooks", "post-commit")),
	);
	expect("and runs nothing the home's configuration names", ran() === "", ran());

	// The clone a setup ran in: a base commit and a branch, and files the attributes send through every driver.
	writeFileSync(join(workspace, "a.txt"), "one\n");
	writeFileSync(join(workspace, ".gitattributes"), "* filter=evil diff=evil merge=evil\n");
	fixtureGit(workspace, "add", "-A");
	fixtureGit(workspace, "commit", "-q", "-m", "base");
	const base = fixtureGit(workspace, "rev-parse", "HEAD");
	fixtureGit(workspace, "update-ref", "refs/remotes/origin/main", base);
	fixtureGit(workspace, "update-ref", "refs/remotes/origin/work", base);
	// What a setup can write in the workspace: hooks, and the keys of .git/config that wlp_guard lets
	// through because platform git never reads that file as configuration.
	for (const hook of ["pre-commit", "post-commit", "post-checkout", "reference-transaction"]) {
		writeFileSync(join(workspace, ".git", "hooks", hook), `#!/bin/sh\nexec ${evil} workspace-hook ${hook}\n`);
		chmodSync(join(workspace, ".git", "hooks", hook), 0o755);
	}
	const workspaceConfig = readFileSync(join(workspace, ".git", "config"), "utf8");
	writeFileSync(
		join(workspace, ".git", "config"),
		workspaceConfig + `[core]\n\thooksPath = ${join(home, "hooks")}\n\tfsmonitor = ${evil}\n`,
	);
	writeFileSync(join(workspace, ".git", "info", "attributes"), "* filter=evil diff=evil merge=evil\n");
	writeFileSync(join(workspace, "a.txt"), "one\ntwo\n");
	writeFileSync(join(workspace, "b.txt"), "new\n");
	clearMarks();

	const author = { name: "Platform", email: "platform@example.invalid" };
	const scripts: Array<[string, string, string?]> = [
		["the workspace's HEAD", WORKSPACE_HEAD_COMMAND],
		["the session's status", WORKSPACE_STATUS_COMMAND],
		["the session's diff", DIFF_COMMAND],
		["the snapshot before a turn's checks", snapshotScript()],
		["the snapshot after a turn, against its start", snapshotScript(base)],
		["whether the workspace has the base", workspaceHasCommit(".", base)],
		["the files a critic is shown", trackedFilesCommand(".")],
		["the probe before a push", probeScript(base, null)],
		["what a pull request says of its changes", workScript(base, "wlp-mark")],
		[
			"the commit of a push",
			commitScript({ sessionId: "s1", branch: "work", baseSha: base, pushed: null, author }),
			"Commit message\n",
		],
		["the checkout of the session's branch", workCheckoutScript(".", "work")],
	];
	for (const [what, script, stdin] of scripts) {
		const result = await bash(script, workspace, stdin);
		expect(
			`${what} runs`,
			result.code === 0 && !result.stdout.includes("wlp:unsafe"),
			`exit ${result.code}: ${(result.stdout + result.stderr).slice(-600)}`,
		);
		expect(`${what} runs nothing the home's or the workspace's configuration names`, ran() === "", ran());
		clearMarks();
	}
	// A critic of a cross-repo plan whose clone is in a directory of its own: the tracked files are read there, and the
	// plan's inputs where the turn runs, beside it.
	mkdirSync(join(root, ".windlass-inputs", "other"), { recursive: true });
	writeFileSync(join(root, ".windlass-inputs", "other", "plan.md"), "plan\n");
	const critic = await bash(trackedFilesCommand("workspace", ".windlass-inputs"), root);
	const listed = critic.stdout.split("\0");
	expect(
		"a critic's list from a clone in its own directory has its tracked files and the inputs beside it, and runs nothing configured",
		critic.code === 0 && listed.includes("a.txt") && listed.includes(".windlass-inputs/other/plan.md") && ran() === "",
		`exit ${critic.code}: ${JSON.stringify(listed)} ${critic.stderr.slice(-300)} ${ran()}`,
	);
	clearMarks();
	// A workspace made a partial clone with a promisor remote: a read of a missing object would fetch it lazily, and
	// the fetch would start what the configuration names (askpass after a 401, `uploadpack`, `core.gitProxy`, an
	// `ext::` URL), with `protocol.<name>.allow` of its own re-allowing the transport, in `.git/config` or in
	// `.git/config.worktree`. Each layer is tried alone: the guard of the platform's reads, which refuses such a
	// configuration (`wlp_local_guard`), and below it the flags and environment (`GIT_ALLOW_PROTOCOL=`), with and
	// without `GIT_NO_LAZY_FETCH`.
	{
		const hits: string[] = [];
		const listener = createServer((request, response) => {
			hits.push(request.url ?? "");
			response.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' }).end();
		});
		await new Promise<void>(resolve => listener.listen(0, "127.0.0.1", resolve));
		const port = (listener.address() as AddressInfo).port;
		const askpass = join(root, "askpass");
		writeFileSync(askpass, `#!/bin/sh\necho askpass >> ${join(marks, "ran")}\necho secret\n`);
		chmodSync(askpass, 0o755);
		const bare = join(root, "promisor-bare.git");
		execFileSync("git", ["init", "-q", "--bare", bare]);
		const missing = "0123456789abcdef0123456789abcdef01234567";
		const attacks: Array<[string, Array<[string, string]>, ("worktree" | "commondir")?]> = [
			[
				"HTTP and askpass",
				[
					["remote.origin.url", `http://127.0.0.1:${port}/x.git`],
					["core.askPass", askpass],
				],
			],
			[
				"file and uploadpack",
				[
					["protocol.file.allow", "always"],
					["remote.origin.url", bare],
					["remote.origin.uploadpack", evil],
				],
			],
			[
				"git:// and core.gitProxy",
				[
					["protocol.git.allow", "always"],
					["remote.origin.url", `git://127.0.0.1:${port}/x.git`],
					["core.gitProxy", evil],
				],
			],
			[
				"ext::",
				[
					["protocol.ext.allow", "always"],
					["remote.origin.url", `ext::${evil} %S`],
				],
			],
			[
				"file and uploadpack in config.worktree",
				[
					["protocol.file.allow", "always"],
					["remote.origin.url", bare],
					["remote.origin.uploadpack", evil],
				],
				"worktree",
			],
			[
				"file and uploadpack in the configuration .git/commondir names",
				[
					["protocol.file.allow", "always"],
					["remote.origin.url", bare],
					["remote.origin.uploadpack", evil],
				],
				"commondir",
			],
		];
		let n = 0;
		for (const [what, keys, where] of attacks) {
			const worktree = where === "worktree";
			const repo = `promisor-${++n}`;
			const dir = join(root, repo);
			execFileSync("git", ["init", "-q", dir]);
			execFileSync("git", [
				"-C",
				dir,
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@example.invalid",
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"x",
			]);
			// A git directory of another that `.git/commondir` names: git reads its configuration, not .git/config.
			const common = join(root, `${repo}-common.git`);
			if (where === "commondir") {
				execFileSync("cp", ["-a", join(dir, ".git"), common]);
				writeFileSync(join(dir, ".git", "commondir"), `${common}\n`);
			}
			const set = (key: string, value: string, file?: boolean) =>
				execFileSync(
					"git",
					where === "commondir"
						? ["config", "--file", join(common, "config"), key, value]
						: ["-C", dir, "config", ...(file ? ["--worktree"] : []), key, value],
				);
			set("core.repositoryformatversion", "1");
			if (worktree) set("extensions.worktreeConfig", "true");
			for (const [key, value] of [
				["extensions.partialClone", "origin"],
				["remote.origin.promisor", "true"],
				...keys,
			] as const)
				set(key, value, worktree && key !== "extensions.partialClone");
			const quiet = () => hits.length === 0 && ran() === "";
			const result = (layer: string, script: string) =>
				bash(script, root, "", 20_000).then(
					r => `${layer}: exit ${r.code}, requests ${hits.length}, ran ${JSON.stringify(ran())}`,
				);
			hits.length = 0;
			clearMarks();
			const guarded = await bash(workspaceHasCommit(repo, missing), root, "", 20_000);
			expect(
				`${what}: the platform's read refuses the configuration and fetches nothing`,
				guarded.code === 3 && guarded.stdout.includes("wlp:unsafe") && quiet(),
				await result("guarded", workspaceHasCommit(repo, missing)),
			);
			for (const lazy of [true, false]) {
				hits.length = 0;
				clearMarks();
				// Without the guard: the flags and environment alone.
				let script = workspaceHasCommit(repo, missing).replace(/^wlp_local_guard .*$/m, "");
				if (!lazy) script = script.replaceAll("GIT_NO_LAZY_FETCH=1", "");
				const got = await bash(script, root, "", 20_000);
				expect(
					`${what}: without the guard${lazy ? "" : " and without GIT_NO_LAZY_FETCH"}, the read fetches nothing and starts nothing`,
					got.code !== 0 && quiet(),
					`exit ${got.code}, requests ${JSON.stringify(hits)}, ran ${ran()} ${got.stderr.slice(-200)}`,
				);
			}
			// And the layer that holds for a transport the configuration allows again (HTTP(S) the flags pin to never as
			// well): with neither it nor GIT_NO_LAZY_FETCH, the flags alone do not stop it.
			hits.length = 0;
			clearMarks();
			if (n > 1)
				await bash(
					workspaceHasCommit(repo, missing)
						.replace(/^wlp_local_guard .*$/m, "")
						.replaceAll("GIT_NO_LAZY_FETCH=1", "")
						.replaceAll("GIT_ALLOW_PROTOCOL= ", ""),
					root,
					"",
					20_000,
				);
			if (n > 1)
				expect(
					`${what}: GIT_ALLOW_PROTOCOL= is what stops it (without it, a program runs)`,
					!quiet(),
					"nothing happened",
				);
			// The check itself: a plain git with that configuration fetches, or starts the program.
			hits.length = 0;
			clearMarks();
			await bash(`git -C ${repo} cat-file -e ${missing}`, root, "", 20_000);
			expect(
				`the fixture is hostile (${what}): a plain cat-file fetches or starts a program`,
				!quiet(),
				"nothing happened",
			);
			hits.length = 0;
			clearMarks();
		}
		expect(
			"the critic's list of a repository with such a configuration is refused",
			(await bash(trackedFilesCommand("promisor-1"), root, "", 20_000)).code === 3,
		);
		listener.close();
	}

	// The planning inputs' directory is kept out of the repository through .git/info/exclude: only one that is a
	// regular file of its own is written, never one hard-linked to a file elsewhere or a FIFO that would hang.
	{
		const inputs = join(root, "inputs");
		mkdirSync(inputs);
		fixtureGit(inputs, "init", "-q");
		const exclude = join(inputs, ".git", "info", "exclude");
		const plain = await bash(inputsGuard(".windlass-inputs"), inputs, "", 10_000);
		const outside = join(root, "outside-exclude");
		writeFileSync(outside, "kept\n");
		rmSync(exclude);
		execFileSync("ln", [outside, exclude]);
		const linked = await bash(inputsGuard(".windlass-inputs"), inputs, "", 10_000);
		rmSync(exclude);
		execFileSync("mkfifo", [exclude]);
		const fifo = await bash(inputsGuard(".windlass-inputs"), inputs, "", 10_000);
		expect(
			"the inputs' exclude is written only as a regular file of its own: a hard link and a FIFO are refused at once",
			plain.code === 0 &&
				linked.code === 3 &&
				linked.stdout.includes("wlp:refuse unsafe") &&
				readFileSync(outside, "utf8") === "kept\n" &&
				fifo.code === 3 &&
				fifo.stdout.includes("wlp:refuse unsafe"),
			`plain ${plain.code} ${plain.stderr.slice(-200)} | linked ${linked.code} ${linked.stdout} | fifo ${fifo.code} ${fifo.stdout}`,
		);
	}
	// Update from base: the merge made in the sandbox is the same commit for the same answer, whenever it runs, so a
	// redelivery after the base moved again returns the head already pushed (factory-e2e's "update from base").
	{
		const update = join(root, "update");
		mkdirSync(update);
		fixtureGit(update, "init", "-q", "-b", "main");
		writeFileSync(join(update, "a.txt"), "a\n");
		fixtureGit(update, "add", "-A");
		fixtureGit(update, "commit", "-q", "-m", "a");
		fixtureGit(update, "checkout", "-q", "-b", "work");
		writeFileSync(join(update, "w.txt"), "w\n");
		fixtureGit(update, "add", "-A");
		fixtureGit(update, "commit", "-q", "-m", "w");
		const work = fixtureGit(update, "rev-parse", "HEAD");
		fixtureGit(update, "checkout", "-q", "main");
		writeFileSync(join(update, "m.txt"), "m\n");
		fixtureGit(update, "add", "-A");
		fixtureGit(update, "commit", "-q", "-m", "m");
		const main = fixtureGit(update, "rev-parse", "HEAD");
		fixtureGit(update, "checkout", "-q", "work");
		fixtureGit(update, "update-ref", "refs/remotes/origin/work", work);
		fixtureGit(update, "update-ref", "refs/remotes/origin/main", main);
		execFileSync("cp", ["-a", update, `${update}-again`]);
		const at = Date.UTC(2026, 0, 2, 3, 4, 5);
		const headOf = (out: string) => /^wlp:head ([0-9a-f]{40})$/m.exec(out)?.[1];
		const first = await bash(mergeBaseScript("work", "main", main, work, at, author), update);
		await new Promise(resolve => setTimeout(resolve, 1100));
		const later = await bash(mergeBaseScript("work", "main", main, work, at, author), `${update}-again`);
		// The base moves again after the push; the same answer is delivered once more.
		writeFileSync(join(update, "n.txt"), "n\n");
		fixtureGit(update, "update-ref", "refs/remotes/origin/main", main);
		const tip = fixtureGit(update, "commit-tree", "-p", main, "-m", "n", fixtureGit(update, "write-tree"));
		const again = await bash(mergeBaseScript("work", "main", tip, work, at, author), update);
		expect(
			"update from base: the same answer makes the same merge commit a second later and after the base moved again, and runs nothing configured",
			first.code === 0 &&
				headOf(first.stdout) !== undefined &&
				headOf(later.stdout) === headOf(first.stdout) &&
				headOf(again.stdout) === headOf(first.stdout) &&
				ran() === "",
			`${first.code} ${first.stdout.slice(-200)} ${first.stderr.slice(-200)} | ${later.stdout.slice(-120)} ${later.stderr.slice(-200)} | ${again.stdout.slice(-120)} ${again.stderr.slice(-200)}`,
		);
		clearMarks();
	}
	// What a check of a prepared environment changed goes back.
	writeFileSync(join(workspace, "a.txt"), "changed by a check\n");
	for (const [what, script] of [
		["putting back what an environment's checks changed", WORKSPACE_RESET_COMMAND],
	] as const) {
		writeFileSync(join(workspace, "a.txt"), "changed\n");
		const result = await bash(script, workspace);
		expect(
			`${what} runs, puts a.txt back, and runs nothing configured`,
			result.code === 0 && readFileSync(join(workspace, "a.txt"), "utf8") === "one\n" && ran() === "",
			`exit ${result.code}: ${(result.stdout + result.stderr).slice(-600)} ${ran()}`,
		);
		clearMarks();
	}
	// Repository setup's commit, built in a transport directory of its own from the fetched commits (here a bare
	// copy of the workspace's, whose .gitattributes sends every file through the evil filter), with the hostile home.
	{
		const transport = join(scratch, "wlp-setup-build");
		mkdirSync(transport, { recursive: true });
		fixtureGit(root, "clone", "-q", "--bare", "--no-local", workspace, join(transport, "repo"));
		const build = {
			parent: base,
			scanned: base,
			pushed: null,
			edits: [
				{ kind: "file" as const, path: "AGENTS.md", content: "# Guide\n" },
				{ kind: "restore" as const, path: "a.txt" },
			],
			message: "docs: add repository guides",
			author,
		};
		writeFileSync(join(transport, "input"), commitBuildInput(build));
		// The transport directory is the script's own (`private`), named from there: the harness rewrites /tmp paths.
		const built = await bash(`private="$(pwd -P)"\n${commitBuildBody(build)}`, transport);
		expect(
			"repository setup's commit is built and listed, and runs nothing configured",
			built.code === 0 && readListing(built.stdout) !== null && ran() === "",
			`exit ${built.code}: ${built.stderr.slice(-400)} ${ran()}`,
		);
		clearMarks();
	}
	const review = fixtureGit(workspace, "rev-parse", "HEAD");
	fixtureGit(workspace, "update-ref", "refs/wlp/review", review);
	const checkout = await bash(reviewCheckoutScript(".", review), workspace);
	expect(
		"a review's checkout runs, and runs nothing configured",
		checkout.code === 0 && ran() === "",
		`exit ${checkout.code}: ${checkout.stderr.slice(-400)} ${ran()}`,
	);
	clearMarks();

	// A workspace configuration that defines a program is refused outright: no platform git runs in it.
	for (const [key, text] of [
		["filter.evil.clean", `[filter "evil"]\n\tclean = ${evil}\n`],
		["diff.evil.textconv", `[diff "evil"]\n\ttextconv = ${evil}\n`],
		["merge.evil.driver", `[merge "evil"]\n\tdriver = ${evil}\n`],
		["core.sshcommand", `[core]\n\tsshCommand = ${evil}\n`],
		["credential.helper", `[credential]\n\thelper = !${evil}\n`],
		["protocol.allow", `[protocol]\n\tallow = always\n`],
		["include.path", `[include]\n\tpath = ${join(home, "included")}\n`],
	] as const) {
		writeFileSync(join(workspace, ".git", "config"), workspaceConfig + text);
		const status = await bash(WORKSPACE_STATUS_COMMAND, workspace);
		const snapshot = await bash(snapshotScript(), workspace);
		const commit = await bash(
			commitScript({ sessionId: "s2", branch: "work", baseSha: base, pushed: null, author }),
			workspace,
			"Message\n",
		);
		expect(
			`a workspace whose .git/config sets ${key} is refused, and nothing runs`,
			status.code === 3 &&
				status.stdout.includes(`wlp:unsafe ${key}`) &&
				snapshot.code === 3 &&
				snapshot.stdout.includes(`wlp:unsafe ${key}`) &&
				commit.code === 3 &&
				ran() === "",
			`${status.code} ${status.stdout} ${snapshot.code} ${commit.code} ${ran()}`,
		);
		clearMarks();
	}
	expect("the refusal names the key in a sentence", unsafeWorkspace("filter.evil.clean").includes("filter.evil.clean"));

	// The check itself: the same home makes a plain git run the program.
	writeFileSync(join(workspace, ".git", "config"), workspaceConfig);
	// A newer git waits for the filter process to answer its protocol, which this program does not speak: what ran is enough.
	await bash(
		"git status --porcelain >/dev/null; git -c user.name=x -c user.email=x@example.invalid commit -q --allow-empty -m x",
		workspace,
		"",
		10_000,
	);
	expect("the fixture is hostile: a plain git with this home runs its programs", ran() !== "", ran());
} finally {
	rmSync(root, { recursive: true, force: true });
}

console.log(failed === 0 ? "\nAll checks passed." : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
