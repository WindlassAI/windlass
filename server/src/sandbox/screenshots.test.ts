/** Where an agent's sandbox gets its screenshots image: hosted by the deployment's list, on a machine by its runner's word. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { machineScreenshots, reportsScreenshots } from "./harnesses.js";
import { hostedAgentScreenshots, readAgentScreenshots } from "./hosted-settings.js";

test("hosted, only the agents WLP_HOSTED_AGENT_SCREENSHOTS lists have their screenshots image; Windlass always", () => {
	assert.deepEqual(readAgentScreenshots({}), []);
	assert.deepEqual(readAgentScreenshots({ WLP_HOSTED_AGENT_SCREENSHOTS: " codex, claude " }), ["claude", "codex"]);
	for (const harness of [undefined, "windlass"]) assert.equal(hostedAgentScreenshots(harness, []), true);
	assert.equal(hostedAgentScreenshots("claude", []), false);
	assert.equal(hostedAgentScreenshots("claude", ["claude"]), true);
	assert.equal(hostedAgentScreenshots("opencode", ["claude"]), false);
});

test("a wrong id in WLP_HOSTED_AGENT_SCREENSHOTS stops the server as it starts, naming the ids it takes", () => {
	assert.throws(
		() => readAgentScreenshots({ WLP_HOSTED_AGENT_SCREENSHOTS: "claude,claude-code" }),
		/WLP_HOSTED_AGENT_SCREENSHOTS must list agents among claude, opencode, codex, separated by commas; got "claude-code"/,
	);
	assert.throws(() => readAgentScreenshots({ WLP_HOSTED_AGENT_SCREENSHOTS: "windlass" }), /got "windlass"/);
	// The configuration reads it as it loads, so the boot fails rather than each placement later.
	const server = fileURLToPath(new URL("../..", import.meta.url));
	const boot = spawnSync(
		process.execPath,
		["--import", "tsx", "--input-type=module", "-e", 'await import("./src/config.ts")'],
		{ cwd: server, env: { ...process.env, WLP_HOSTED_AGENT_SCREENSHOTS: "claude-code" }, encoding: "utf8" },
	);
	assert.notEqual(boot.status, 0);
	assert.match(boot.stderr, /WLP_HOSTED_AGENT_SCREENSHOTS must list agents among claude, opencode, codex/);
});

test("on a machine, an agent has screenshots only where its runner says it has the agent's image", () => {
	const agent = { id: "claude", screenshots: true as const };
	assert.equal(machineScreenshots({ screenshots: true }, "windlass"), true);
	assert.equal(machineScreenshots({ screenshots: true, harnesses: [{ id: "claude" }] }, "claude"), false);
	assert.equal(machineScreenshots({ screenshots: true, harnesses: [agent] }, "claude"), true);
	assert.equal(machineScreenshots({ screenshots: false, harnesses: [agent] }, "claude"), false);
	assert.equal(machineScreenshots(undefined, "windlass"), false);
});

test("an agent whose commands run in its own sandbox takes no screenshots there", () => {
	assert.equal(reportsScreenshots("codex", "docker-hardened"), true);
	assert.equal(reportsScreenshots("codex", "docker-windlass-sandbox"), false);
	assert.equal(reportsScreenshots("windlass", "docker-windlass-sandbox"), true);
});
