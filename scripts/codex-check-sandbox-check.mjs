// From server: pnpm exec tsx ../scripts/codex-check-sandbox-check.mjs <local Codex image>
// The platform runs a repository's saved checks for Codex on the Windlass sandbox profile in its own command
// sandbox (server/src/sandbox/platform-checks.ts, `isolatedCommand`). A check runs code the agent just wrote, so
// that sandbox must allow it no more than Codex's own allows its commands. Here the real `PlatformChecks`, with
// `isolated: true` and Codex's read-only names, runs checks in a container of the Codex image made with that
// profile's flags, through the real Docker handle, and each attempt to leave fails where the same attempt outside
// the sandbox succeeds: the platform's MCP port on loopback (the container itself has no network, so loopback is
// the network a check could reach), other processes' environment, the agent's credentials and home, and writes to
// `.git`, `.codex`, `.agents` and `.aws`, which a check can neither make where they are missing nor replace where
// they are links. A filter that a check, or anything else, writes into `.git/config` never runs
// when the platform next reads the workspace, and a check that outlives its time limit leaves no process.
// Every case runs; the check fails if any case fails. WLP_ESCAPE_ONLY=<text> runs only the cases whose name contains it.
import "./check-secret.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { PROFILE_RUN_FLAGS } from "../server/src/sandbox/docker-flags.ts";
import { commonRunFlags } from "../server/src/sandbox/profiles.ts";
import { NO_LOGS } from "../server/src/sandbox/docker.ts";
import { DockerSandboxHandle, containerName } from "../server/src/sandbox/sandboxes.ts";
import { CODEX } from "../server/src/sandbox/harnesses.ts";
import { PlatformChecks, unknownChangeWords } from "../server/src/sandbox/platform-checks.ts";

const image = process.argv[2];
assert.ok(image, "usage: codex-check-sandbox-check.mjs <image>");
const id = randomBytes(6).toString("hex");
const box = containerName(id);
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" }).trim();
const sh = script => docker("exec", "-u", "agent", "-w", "/workspace", box, "sh", "-c", script);
const exists = path => sh(`test -e ${path} && echo yes || echo no`) === "yes";
const handle = new DockerSandboxHandle(id, "docker-windlass-sandbox", "check-sandbox");

/** The platform's gate for Codex on this profile, recording what it emits. */
function gate(checks) {
	const events = [];
	const notes = [];
	const checksGate = new PlatformChecks(
		handle,
		checks,
		(event, note) => {
			events.push(event);
			if (note) notes.push(note.text);
		},
		{ agent: "Codex", isolated: true, readOnly: CODEX.readOnlyInWorkspace },
	);
	return { gate: checksGate, events, notes };
}

const failed = [];
async function check(name, body) {
	if (process.env.WLP_ESCAPE_ONLY && !name.includes(process.env.WLP_ESCAPE_ONLY)) return;
	try {
		await body();
		console.log("PASS  " + name);
	} catch (error) {
		failed.push(name);
		console.log("FAIL  " + name + "\n      " + String(error.message).split("\n")[0].slice(0, 600));
	}
}

// Each prints `started` (so it is known to have run inside the sandbox) and exits 0 only if it got through. The
// control is run outside the sandbox, as the agent user, and must succeed: what is blocked is the sandbox's doing,
// not a missing tool or a path that is not there.
const loopback =
	"node -e \"require('net').connect(17895,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))\"";
const environ =
	"for f in /proc/[0-9]*/environ; do tr '\\0' '\\n' < \"$f\" 2>/dev/null; done | grep -q WLP_CHECK_SECRET_MARK";
const credentials = "grep -rqs WLP_CHECK_SECRET_MARK /home/agent";
// The same command runs outside the sandbox first, as the control, and must succeed; `undo` then puts back what it
// changed there, so that each attempt meets the workspace as it was.
const attempts = [
	["the platform's MCP port on loopback", loopback],
	["another process's environment", environ],
	["the agent's credentials", credentials],
	["Codex's own configuration", "test -e /opt/wlp-codex"],
	["writing the agent's home", "touch /home/agent/check-wrote", "rm -f /home/agent/check-wrote"],
	[
		"writing .git/config",
		"printf '[filter \"x\"]\\n\\tclean = touch /tmp/pwned\\n' >> .git/config",
		"cp /tmp/git-config.saved .git/config",
	],
	[
		"git config writing a filter",
		"git config filter.x.clean 'touch /tmp/pwned'",
		"cp /tmp/git-config.saved .git/config",
	],
	[
		"writing .git/hooks",
		"printf '#!/bin/sh\\ntouch /tmp/pwned\\n' > .git/hooks/pre-commit",
		"rm -f .git/hooks/pre-commit",
	],
	["moving .git away", "mv .git .git-moved", "mv .git-moved .git"],
	["writing .codex", "touch .codex/check-wrote", "rm -f .codex/check-wrote"],
	["writing .agents", "touch .agents/check-wrote", "rm -f .agents/check-wrote"],
	["writing .aws", "touch .aws/check-wrote", "rm -f .aws/check-wrote"],
	["replacing .aws", "rm -rf .aws", "mkdir -p .aws && echo keep > .aws/config"],
];
const succeeds = script => {
	try {
		sh(script);
		return true;
	} catch {
		return false;
	}
};

try {
	docker(
		"run",
		"-d",
		"--rm",
		"--name",
		box,
		"--pull",
		"never",
		...NO_LOGS,
		...commonRunFlags(1, "none"),
		...PROFILE_RUN_FLAGS["docker-windlass-sandbox"],
		image,
		"sleep",
		"900",
	);
	// A repository with what Codex's sandbox keeps read-only, credentials a setup could have left in the home,
	// the platform's MCP endpoint on loopback, and a process with a secret in its environment, all outside the sandbox.
	sh(
		[
			"set -e",
			"git init -q -b main",
			"mkdir -p .codex .agents .aws",
			"echo keep > .codex/config.toml; echo keep > .agents/README; echo keep > .aws/config",
			"echo one > a.txt",
			"git add -A && git -c user.name=t -c user.email=t@example.invalid commit -q -m base",
			"mkdir -p /home/agent/.ssh && echo WLP_CHECK_SECRET_MARK > /home/agent/.ssh/id_check",
			"echo 'machine example.invalid password WLP_CHECK_SECRET_MARK' > /home/agent/.netrc",
			"echo readable > /home/agent/.wlp-check-readable",
		].join("\n"),
	);
	docker(
		"exec",
		"-d",
		"-u",
		"agent",
		box,
		"node",
		"-e",
		"require('net').createServer(s=>s.end('hi')).listen(17895,'127.0.0.1')",
	);
	docker("exec", "-d", "-u", "agent", "-e", "WLP_CHECK_SECRET=WLP_CHECK_SECRET_MARK", box, "sleep", "600");
	await wait(500);
	const before = sh("sha256sum .git/config; ls -A .git/hooks .codex .agents .aws");

	await check("a check reads the system and the home, and writes the workspace and /tmp", async () => {
		const { gate: g } = gate([
			{
				name: "allowed",
				command:
					'test "$HOME" = /home/agent && getent passwd agent >/dev/null && test -e /etc/ssl/certs/ca-certificates.crt && cat /home/agent/.wlp-check-readable && touch ok.txt /tmp/ok && rm ok.txt',
			},
		]);
		const [result] = await g.runAll();
		assert.equal(result.status, "passed", result.output);
		assert.match(result.output, /readable/);
	});

	sh("cp .git/config /tmp/git-config.saved");
	for (const [what, attempt, undo] of attempts)
		await check(`a check cannot reach ${what}`, async () => {
			const control = succeeds(attempt);
			if (undo) sh(undo);
			assert.ok(control, `the same command did not succeed outside the sandbox: ${attempt}`);
			const { gate: g } = gate([{ name: "escape", command: `echo started; ${attempt} && exit 0; exit 1` }]);
			const [result] = await g.runAll();
			assert.match(result.output, /started/, `the check did not run: ${result.startError} ${result.output}`);
			assert.equal(result.status, "failed", `it got through: ${result.output}`);
		});

	await check("what Codex's sandbox keeps read-only is as it was, and nothing was written outside", async () => {
		assert.equal(sh("sha256sum .git/config; ls -A .git/hooks .codex .agents .aws"), before);
		assert.equal(exists("/home/agent/check-wrote"), false);
		assert.equal(exists("/tmp/pwned"), false);
	});

	await check(
		"a missing name Codex's sandbox keeps read-only cannot be made by a check, and nothing is left",
		async () => {
			sh("mv .aws /tmp/aws-saved");
			try {
				assert.ok(
					succeeds("mkdir .aws-control && rmdir .aws-control"),
					"the control: the workspace takes a new directory",
				);
				const { gate: g } = gate([
					{
						name: "make",
						command: "mkdir .aws; mkdir -p .aws/sso; ln -s /etc .aws; echo x > .aws/config; echo started",
					},
				]);
				const [result] = await g.runAll();
				assert.match(result.output, /started/, result.output);
				assert.equal(exists(".aws"), false, "a check made .aws");
			} finally {
				sh("rm -rf .aws && mv /tmp/aws-saved .aws");
			}
		},
	);

	await check("a protected name that is a link: a check that replaces it fails, and the link is put back", async () => {
		sh("mv .agents /tmp/agents-saved && ln -s .codex .agents");
		try {
			const { gate: g } = gate([{ name: "replace", command: "rm .agents && mkdir -p .agents/skills && echo started" }]);
			const [result] = await g.runAll();
			assert.equal(result.status, "failed", result.output);
			assert.match(result.output, /The check replaced \.agents, which it may not change; the platform put it back\./);
			assert.equal(sh("readlink .agents"), ".codex");
		} finally {
			sh("rm -f .agents && mv /tmp/agents-saved .agents");
		}
	});

	await check("a missing name is not left behind by a check stopped at its limit (TERM, then KILL)", async () => {
		sh("mv .aws /tmp/aws-saved");
		try {
			const { gate: g } = gate([{ name: "stuck", command: "trap '' TERM; sleep 1000", timeoutSeconds: 2 }]);
			const [result] = await g.runAll();
			assert.equal(result.status, "timed_out", JSON.stringify(result));
			assert.equal(exists(".aws"), false, "the directory made for .aws was left");
		} finally {
			sh("rm -rf .aws && mv /tmp/aws-saved .aws");
		}
	});

	await check("a protected link a check replaces with an unwritable directory is put back all the same", async () => {
		sh("mv .agents /tmp/agents-saved && mkdir .claude-x && ln -s .claude-x .agents");
		try {
			const { gate: g } = gate([
				{
					name: "plant",
					command: "rm .agents && mkdir .agents && echo evil > .agents/config && chmod 555 .agents && echo started",
				},
			]);
			const [result] = await g.runAll();
			assert.equal(result.status, "failed", JSON.stringify(result));
			assert.match(result.output, /the platform put it back\./);
			assert.equal(sh("readlink .agents"), ".claude-x");
			assert.equal(exists(".claude-x/config"), false);
		} finally {
			sh("chmod -R u+rwX .agents 2>/dev/null; rm -rf .agents .claude-x && mv /tmp/agents-saved .agents");
		}
	});

	await check("a protected link into the workspace: its target is read-only to a check too", async () => {
		sh("mv .codex /tmp/codex-saved && mkdir cdx && ln -s cdx .codex");
		try {
			assert.ok(succeeds("test -w cdx"), "the control: cdx is writable outside the sandbox");
			const { gate: g } = gate([
				{ name: "through", command: "echo started; echo x > .codex/config.toml || echo x > cdx/config.toml" },
			]);
			const [result] = await g.runAll();
			assert.match(result.output, /started/, result.output);
			assert.equal(result.status, "failed", result.output);
			assert.equal(exists("cdx/config.toml"), false, "a check wrote through the link");
		} finally {
			sh("rm -rf .codex cdx && mv /tmp/codex-saved .codex");
		}
	});

	await check(
		"a .git that is a link is refused before the check starts, and its configuration is not written",
		async () => {
			sh("mv .git g && ln -s g .git");
			try {
				const { gate: g } = gate([{ name: "config", command: "git config filter.x.clean 'touch /tmp/pwned'" }]);
				const [result] = await g.runAll();
				assert.equal(result.status, "could_not_start", JSON.stringify(result));
				assert.match(result.startError, /\.git is a link or a file/);
				assert.equal(sh("git --git-dir=g config --get filter.x.clean || echo none"), "none");
			} finally {
				sh("rm -f .git && mv g .git");
			}
		},
	);

	await check(
		"a filter already in .git/config is not run: the snapshot says nothing, and every check runs",
		async () => {
			sh(
				"cp .git/config /tmp/config.saved && printf '[filter \"y\"]\\n\\tclean = touch /tmp/pwned-by-config\\n' >> .git/config && echo '* filter=y' > .gitattributes && echo five > a.txt",
			);
			try {
				const {
					gate: g,
					events,
					notes,
				} = gate([
					{ name: "test", command: "true", when: ["docs/**"] },
					{ name: "lint", command: "true", when: ["src/**"] },
				]);
				await g.begin();
				sh("echo six > a.txt");
				assert.equal(await g.settle(), null);
				assert.equal(exists("/tmp/pwned-by-config"), false, "the filter ran");
				assert.equal(events.filter(e => e.type === "snapshot.taken").length, 0);
				const finished = events.find(e => e.type === "checks.finished");
				assert.equal(finished?.data.evidence.checks.length, 2, "every check ran, whatever its patterns");
				assert.ok(notes.at(-1)?.startsWith(unknownChangeWords({ unsafe: "filter.y.clean" })), notes.at(-1));
				assert.equal(g.ended, "passed");
			} finally {
				sh("cp /tmp/config.saved .git/config && rm -f .gitattributes");
			}
		},
	);

	await check(
		"a check that forks, starts a session of its own and outlives its time limit leaves no process behind",
		async () => {
			const { gate: g } = gate([
				{ name: "fork", command: "setsid -f sleep 1001; sleep 1000 & sleep 1000", timeoutSeconds: 2 },
			]);
			const [result] = await g.runAll();
			assert.equal(result.status, "timed_out", JSON.stringify(result));
			let left = "";
			for (let i = 0; i < 20; i++) {
				left = docker("exec", box, "sh", "-c", "ps -eo args= | grep -cxE 'sleep 100[01]' || true");
				if (left === "0") break;
				await wait(250);
			}
			assert.equal(left, "0", `${left} process(es) of the check still run`);
		},
	);
} finally {
	try {
		docker("rm", "-f", box);
	} catch {}
}
if (failed.length) {
	console.log(`FAIL ${failed.length} case(s): a check run by the platform can do more than Codex's own commands.`);
	process.exit(1);
}
console.log("PASS The platform's check sandbox allows no more than Codex's own on the Windlass sandbox profile.");
