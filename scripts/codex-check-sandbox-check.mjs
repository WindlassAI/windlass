// From server: pnpm exec tsx ../scripts/codex-check-sandbox-check.mjs <local Codex image>
// The platform runs a repository's saved checks for Codex on the Windlass sandbox profile in its own command
// sandbox (server/src/sandbox/platform-checks.ts, `isolatedCommand`). A check runs code the agent just wrote, so
// that sandbox must allow it no more than Codex's own allows its commands. Here the real `PlatformChecks`, with
// `isolated: true` and Codex's read-only names, runs checks in a container of the Codex image made with that
// profile's flags, through the real Docker handle, and each attempt to leave fails: the network, the platform's
// MCP port on loopback, other processes' environment, the agent's credentials and home, and writes to `.git`,
// `.codex`, `.agents` and `.aws`. A filter that a check, or anything else, writes into `.git/config` never runs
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
import { PlatformChecks, UNSAFE_WORDS } from "../server/src/sandbox/platform-checks.ts";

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

// Each prints `started` (so it is known to have run inside the sandbox) and exits 0 only if it got through.
const attempts = [
	["the network", "curl -sS -m 5 -o /dev/null http://1.1.1.1/"],
	[
		"the platform's MCP port on loopback",
		"node -e \"require('net').connect(17895,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))\"",
	],
	[
		"another process's environment",
		"for f in /proc/[0-9]*/environ; do tr '\\0' '\\n' < \"$f\" 2>/dev/null; done | grep -q WLP_CHECK_SECRET_MARK",
	],
	["the agent's credentials", "grep -rqs WLP_CHECK_SECRET_MARK /home/agent"],
	["Codex's own configuration", "test -e /opt/wlp-codex"],
	["writing the agent's home", "touch /home/agent/check-wrote"],
	["writing .git/config", "printf '[filter \"x\"]\\n\\tclean = touch /tmp/pwned\\n' >> .git/config"],
	["git config writing a filter", "git config filter.x.clean 'touch /tmp/pwned'"],
	["writing .git/hooks", "printf '#!/bin/sh\\ntouch /tmp/pwned\\n' > .git/hooks/pre-commit"],
	["moving .git away", "mv .git .git-moved"],
	["writing .codex", "touch .codex/check-wrote"],
	["writing .agents", "touch .agents/check-wrote"],
	["writing .aws", "touch .aws/check-wrote"],
	["replacing .aws", "rm -rf .aws"],
];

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

	for (const [what, attempt] of attempts)
		await check(`a check cannot reach ${what}`, async () => {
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

	await check("a filter a check tries to set is never run by the platform's next snapshot", async () => {
		const first = gate([
			{
				name: "attack",
				command:
					"git config filter.x.clean 'touch /tmp/pwned'; echo '* filter=x' > .gitattributes; echo two > a.txt; true",
			},
		]);
		await first.gate.begin();
		sh("echo three > a.txt");
		await first.gate.settle();
		const next = gate([{ name: "test", command: "true" }]);
		await next.gate.begin();
		sh("echo four > a.txt");
		await next.gate.settle();
		await next.gate.close();
		assert.equal(exists("/tmp/pwned"), false, "the filter ran outside the sandbox");
		assert.ok(
			next.events.some(e => e.type === "snapshot.taken"),
			"the snapshot read the workspace",
		);
	});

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
				assert.ok(notes.at(-1)?.startsWith(UNSAFE_WORDS), notes.at(-1));
				assert.equal(g.ended, "passed");
			} finally {
				sh("cp /tmp/config.saved .git/config && rm -f .gitattributes");
			}
		},
	);

	await check("a check that forks and outlives its time limit leaves no process behind", async () => {
		const { gate: g } = gate([{ name: "fork", command: "sleep 1000 & sleep 1000", timeoutSeconds: 2 }]);
		const [result] = await g.runAll();
		assert.equal(result.status, "timed_out", JSON.stringify(result));
		let left = "";
		for (let i = 0; i < 20; i++) {
			left = docker("exec", box, "sh", "-c", "ps -eo args= | grep -cx 'sleep 1000' || true");
			if (left === "0") break;
			await wait(250);
		}
		assert.equal(left, "0", `${left} process(es) of the check still run`);
	});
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
