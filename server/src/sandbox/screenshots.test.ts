/** Where an agent's sandbox gets its screenshots image: hosted by the deployment's list, on a machine by its runner's word. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { machineScreenshots, reportsScreenshots } from "./harnesses.js";
import { hostedAgentScreenshots, readAgentScreenshots } from "./hosted-settings.js";

test("hosted, only the agents WLP_HOSTED_AGENT_SCREENSHOTS lists have their screenshots image; Windlass always", () => {
	assert.deepEqual(readAgentScreenshots({}), []);
	assert.deepEqual(readAgentScreenshots({ WLP_HOSTED_AGENT_SCREENSHOTS: " codex, claude " }), ["claude", "codex"]);
	assert.throws(() => readAgentScreenshots({ WLP_HOSTED_AGENT_SCREENSHOTS: "claude,windlass" }), /got "windlass"/);
	for (const harness of [undefined, "windlass"]) assert.equal(hostedAgentScreenshots(harness, {}), true);
	assert.equal(hostedAgentScreenshots("claude", {}), false);
	assert.equal(hostedAgentScreenshots("claude", { WLP_HOSTED_AGENT_SCREENSHOTS: "claude" }), true);
	assert.equal(hostedAgentScreenshots("opencode", { WLP_HOSTED_AGENT_SCREENSHOTS: "claude" }), false);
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
