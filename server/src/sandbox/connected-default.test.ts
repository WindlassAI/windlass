/**
 * The default agent and place (`connectedDefault`), and the settings' lowest layer built from it
 * (`withConnectedDefault`): one pair that can run, under whatever a saved or chosen setting fixes.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { HarnessId, MachineSummary } from "../contract.js";
import { resolveRun, withConnectedDefault } from "../factory/resolve-run.js";
import { machineProfiles } from "../machines/profiles.js";
import { reportedCodexModes } from "./codex-modes.js";
import { type Connections, connectedDefault } from "./connected-default.js";
import { type HostedCredential, listedHarness } from "./harnesses.js";

const claudePlan: HostedCredential = { provider: "anthropic", plan: true, checkedAt: 2 };
const chatgptPlan: HostedCredential = { provider: "openai", plan: true, checkedAt: 2, models: ["gpt-5.5-codex"] };
const key = (provider: "anthropic" | "openai" | "google" | "openrouter"): HostedCredential => ({
	provider,
	checkedAt: 1,
	models: ["m"],
	windlassModels: ["m"],
});

/** A machine whose runner offers Claude Code and Codex, signed in to those named; Codex's method reported unless `codexMethod` is false. */
function machine(
	name: string,
	signedIn: Exclude<HarnessId, "windlass">[],
	more: { status?: MachineSummary["status"]; warnings?: MachineSummary["warnings"]; codexMethod?: boolean } = {},
): MachineSummary {
	const { status = "online", warnings = [], codexMethod = true } = more;
	const allowedProfiles: MachineSummary["allowedProfiles"] = ["docker-hardened", "docker-windlass-sandbox"];
	const sandbox = { ok: true as const };
	const signIn = (id: HarnessId) => (signedIn.includes(id as never) ? ("token" as const) : ("none" as const));
	const base = { adapter: "a", image: "i", keyRelay: true as const };
	return {
		machineId: `m_${name}`,
		name,
		os: "linux",
		arch: "x64",
		runnerVersion: "9.9.9",
		status,
		since: 0,
		agents: 0,
		sandboxes: [],
		commandSandbox: sandbox,
		freeDiskBytes: 100 * 2 ** 30,
		slots: { max: 4, unit: { cpus: 2, memoryBytes: 4 * 2 ** 30, pids: 512 }, busy: 0, queued: 0 },
		sendSecrets: true,
		egress: "open",
		allowedProfiles,
		warnings,
		profiles: machineProfiles(name, {
			docker: { ok: true },
			commandSandbox: sandbox,
			allowedProfiles,
			egress: "open",
		} as never),
		harnesses: [
			listedHarness({ ...base, id: "claude", signIn: signIn("claude") }, [], []),
			listedHarness(
				{
					...base,
					id: "codex",
					signIn: signIn("codex"),
					...(signIn("codex") === "token" && codexMethod && { method: "chatgpt" as const }),
					modes: reportedCodexModes(true),
				},
				[],
				[],
			),
		],
	};
}

const connections = (
	credentials: HostedCredential[],
	machines: MachineSummary[] = [],
	chatgpt: Partial<Connections["chatgpt"]> = {},
): Connections => ({
	credentials,
	machines,
	chatgpt: { connected: false, plansAllowed: true, ...chatgpt },
});
const signedInChatgpt = { connected: true };

test("with nothing fixed: Windlass on Hosted wherever something connected pays for it, else the agent one pays for", () => {
	const agent = (given: Connections) => {
		const found = connectedDefault(given);
		assert.equal(found.place, undefined);
		return found.harness;
	};
	assert.equal(agent(connections([], [], signedInChatgpt)), "windlass");
	assert.equal(agent(connections([])), "windlass");
	for (const provider of ["anthropic", "openai", "google", "openrouter"] as const)
		assert.equal(agent(connections([key(provider)])), "windlass");
	// A Claude plan pays for Claude Code alone.
	assert.equal(agent(connections([claudePlan])), "claude");
	assert.equal(agent(connections([claudePlan], [], signedInChatgpt)), "windlass");
	assert.equal(agent(connections([claudePlan, key("anthropic")])), "windlass");
	// A ChatGPT plan connected for hosted Codex with no Windlass sign-in runs Codex.
	assert.equal(agent(connections([chatgptPlan])), "codex");
});

test("with nothing paying on Hosted: a machine an agent runs on, and that agent", () => {
	const mac = machine("mac", ["claude"]);
	const nas = machine("nas", ["codex"]);
	assert.deepEqual(connectedDefault(connections([], [mac])), { harness: "claude", place: { machine: "m_mac" } });
	assert.deepEqual(connectedDefault(connections([], [nas])), { harness: "codex", place: { machine: "m_nas" } });
	// An online machine first, then by name, whatever order they are listed in.
	assert.deepEqual(connectedDefault(connections([], [nas, mac])).place, { machine: "m_mac" });
	const offlineMac = machine("mac", ["claude"], { status: "offline" });
	assert.deepEqual(connectedDefault(connections([], [offlineMac, nas])).place, { machine: "m_nas" });
	// An offline machine is still the place when it is the only one: the work waits for it.
	assert.deepEqual(connectedDefault(connections([], [offlineMac])).place, { machine: "m_mac" });
	// No agent signed in, or an outdated runner: Windlass on Hosted, refused there with what to connect.
	assert.deepEqual(connectedDefault(connections([], [machine("mac", [])])), { harness: "windlass" });
	const outdated = machine("mac", ["claude"], { warnings: [{ kind: "outdated" }] });
	assert.deepEqual(connectedDefault(connections([], [outdated])), { harness: "windlass" });
	assert.deepEqual(connectedDefault(connections([], [outdated, nas])).place, { machine: "m_nas" });
	// Anything that pays on Hosted wins over a machine's login.
	assert.deepEqual(connectedDefault(connections([], [mac], signedInChatgpt)), { harness: "windlass" });
	assert.deepEqual(connectedDefault(connections([key("anthropic")], [mac])), { harness: "windlass" });
	assert.deepEqual(connectedDefault(connections([claudePlan], [nas])), { harness: "claude" });
});

test("a machine whose agent cannot do the work there is not the default (its sign-in method, for an item)", () => {
	const unmethodical = machine("mac", ["codex"], { codexMethod: false });
	assert.deepEqual(connectedDefault(connections([], [unmethodical]), {}, "quick"), { harness: "windlass" });
	// A session a person watches asks nothing of the method.
	assert.deepEqual(connectedDefault(connections([], [unmethodical]), {}, "session").place, { machine: "m_mac" });
});

test("a ChatGPT sign-in the user may not use on Hosted pays for Windlass on their machine, not on Hosted", () => {
	const excluded = { connected: true, plansAllowed: false };
	const mac = machine("mac", ["claude"]);
	assert.deepEqual(connectedDefault(connections([], [mac], excluded)), {
		harness: "windlass",
		place: { machine: "m_mac" },
	});
	assert.deepEqual(connectedDefault(connections([], [], excluded)), { harness: "windlass" });
	assert.deepEqual(connectedDefault(connections([], [mac], excluded), { place: "hosted" }), { harness: "windlass" });
});

test("what is fixed is kept, and the rest is what can run with it", () => {
	const mac = machine("mac", ["claude"]);
	const nas = machine("nas", ["codex"]);
	const nothing = connections([], [mac, nas]);
	// A place of Hosted: never a machine's agent there.
	assert.deepEqual(connectedDefault(nothing, { place: "hosted" }), { harness: "windlass" });
	assert.deepEqual(connectedDefault(connections([claudePlan], [mac]), { place: "hosted" }), { harness: "claude" });
	// A machine: the agent signed in on that machine.
	assert.deepEqual(connectedDefault(nothing, { place: { machine: "m_nas" } }), { harness: "codex" });
	assert.deepEqual(connectedDefault(nothing, { place: { machine: "m_mac" } }), { harness: "claude" });
	assert.deepEqual(connectedDefault(connections([key("openai")], [nas]), { place: { machine: "m_nas" } }), {
		harness: "windlass",
	});
	// Any machine: the best one decides the agent; the place stays "any machine".
	assert.deepEqual(connectedDefault(nothing, { place: "any-machine" }), { harness: "claude" });
	// An agent: the machine it is signed in on, else Hosted where it is refused.
	assert.deepEqual(connectedDefault(nothing, { harness: "codex" }), { harness: "codex", place: { machine: "m_nas" } });
	assert.deepEqual(connectedDefault(connections([], [mac]), { harness: "codex" }), { harness: "codex" });
	// Windlass named, with nothing paying for it anywhere: on Hosted, never moved to a machine for another agent.
	assert.deepEqual(connectedDefault(nothing, { harness: "windlass" }), { harness: "windlass" });
	assert.deepEqual(connectedDefault(connections([claudePlan], [mac]), { harness: "windlass" }), {
		harness: "windlass",
	});
	// Both fixed: nothing to decide.
	assert.deepEqual(connectedDefault(nothing, { harness: "codex", place: { machine: "m_mac" } }), { harness: "codex" });
});

test("an item's lowest layer is worked out from the connections of the moment until it starts", () => {
	const mac = machine("mac", ["claude"], { status: "offline" });
	const saved = { deployment: { hostedSize: "standard" as const }, account: {}, repository: {} };
	// Filed with only an offline machine signed in: it waits for that machine.
	const filed = resolveRun(withConnectedDefault(saved, connections([], [mac])), "builder");
	assert.deepEqual([filed.agent, filed.place], ["claude", { machine: "m_mac" }]);
	// Tried again once a plan is connected, or once the machine is removed: Windlass on Hosted.
	const planned = resolveRun(withConnectedDefault(saved, connections([], [mac], signedInChatgpt)), "builder");
	assert.deepEqual([planned.agent, planned.place], ["windlass", "hosted"]);
	const removed = resolveRun(withConnectedDefault(saved, connections([], [])), "builder");
	assert.deepEqual([removed.agent, removed.place], ["windlass", "hosted"]);
	// A saved agent or place fixes its half; the default fills the other half to match.
	const nas = machine("nas", ["codex"]);
	const savedCodex = { ...saved, account: { harness: "codex" as const } };
	assert.deepEqual(resolveRun(withConnectedDefault(savedCodex, connections([], [mac, nas])), "builder").place, {
		machine: "m_nas",
	});
	const savedHosted = { ...saved, repository: { place: "hosted" as const } };
	assert.equal(resolveRun(withConnectedDefault(savedHosted, connections([], [mac, nas])), "builder").agent, "windlass");
	// Once started, the layer it started with is kept; the demo's (no connections) is as saved.
	const started = {
		...saved,
		deployment: { ...saved.deployment, harness: "claude" as const, place: { machine: "m_mac" } },
	};
	assert.equal(withConnectedDefault(started, connections([], [], signedInChatgpt)), started);
	assert.equal(withConnectedDefault(saved, null), saved);
});
