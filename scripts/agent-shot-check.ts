/**
 * cd server && WLP_CLAUDE_SHOTS_IMAGE=<image> ... npx tsx ../scripts/agent-shot-check.ts --docker
 *
 * Each ACP agent's screenshots image (sandbox/harness/build.sh with WLP_SANDBOX_VARIANT=shots) takes a
 * screenshot the way its agent's commands do: hosted Docker makes the session's container from it, as for an
 * item that files screenshots, and `wlp-shot` runs in it as the agent user, with a server on loopback, and
 * leaves a PNG in `.wlp-shots/` at the checkout's top. On "Docker, hardened" none of the three agents puts
 * its commands in a sandbox of its own (Claude Code has no sandbox settings, OpenCode none, Codex runs in
 * Container access); the container is the boundary. Codex's own sandbox (the Windlass sandbox profile) has
 * no network and takes no screenshots (`reportsScreenshots`).
 *
 * The image of each agent comes from WLP_CI_<AGENT>_SHOTS_IMAGE (scripts/ci-heavy.mjs builds it), or else
 * from what hosted Docker reads: WLP_<AGENT>_SHOTS_IMAGE or windlass-platform-<agent>-shots:dev. The check
 * gives hosted Docker every agent's screenshots image (`agentScreenshots`), as a deployment that lists them all in
 * WLP_HOSTED_AGENT_SCREENSHOTS does.
 */
import assert from "node:assert/strict";
import { pngHeader } from "../server/src/factory/attachments.js";
import { DockerSandboxes } from "../server/src/sandbox/sandboxes.js";
import { capabilitiesOf, machineHarnesses } from "../server/src/sandbox/harnesses.js";

if (!process.argv.includes("--docker")) {
	console.log("SKIP  agent screenshots: run with --docker against the agents' screenshots images");
	process.exit(0);
}

// The page wlp-shot serves and captures; its server must start inside the same command (wlp-shot --help).
const serve = `require("http").createServer((q, s) => s.end("<!doctype html><h1>Agent screenshot</h1>")).listen(4173, "127.0.0.1")`;
const shoot = `set -eu
git init -q .
printf '%s' '${serve}' > /tmp/serve.cjs
wlp-shot --serve "node /tmp/serve.cjs" --url http://127.0.0.1:4173/ --out agent.png >&2
test -f .wlp-shots/agent.png && ! test -L .wlp-shots/agent.png
head -c 64 .wlp-shots/agent.png | base64 -w0`;

const uid = "u_" + "c".repeat(16);
const sandboxes = new DockerSandboxes({
	machine: null,
	hostedKeys: true,
	agentScreenshots: Object.values(machineHarnesses).map(agent => agent.id),
	dataVolume: async () => {
		throw Error("a hosted harness must not mount user data");
	},
	dropDataVolume: async () => {},
});
for (const agent of Object.values(machineHarnesses)) {
	assert.ok(capabilitiesOf(agent.id).reportScreenshots, `${agent.name} files screenshots`);
	const variable = `WLP_${agent.id.toUpperCase()}_SHOTS_IMAGE`;
	const built = process.env[`WLP_CI_${agent.id.toUpperCase()}_SHOTS_IMAGE`];
	if (built) process.env[variable] = built;
	const id = await sandboxes.create({
		uid,
		sessionId: "s_agent_shot",
		profile: "docker-hardened",
		harness: agent.id,
		screenshots: true,
	});
	try {
		const handle = await sandboxes.connect(id);
		assert.ok(handle, `${agent.name}: the sandbox is there`);
		const tool = await handle.run("test -x /usr/local/bin/wlp-shot", { timeoutMs: 5000 });
		assert.equal(tool.exitCode, 0, `${agent.name}: the image has wlp-shot, which the session tests for`);
		const result = await handle.run(shoot, { timeoutMs: 180_000 });
		assert.equal(result.exitCode, 0, `${agent.name}: wlp-shot failed: ${result.stderr.slice(-2000)}`);
		const header = pngHeader(Buffer.from(result.stdout.trim(), "base64"));
		assert.ok(!("problem" in header), `${agent.name}: ${"problem" in header ? header.problem : ""}`);
		assert.deepEqual(header, { width: 1280, height: 800 });
		console.log(`PASS  ${agent.name}'s screenshots image takes a 1280x800 screenshot in its session container`);
	} finally {
		await sandboxes.destroy(id);
	}
}
