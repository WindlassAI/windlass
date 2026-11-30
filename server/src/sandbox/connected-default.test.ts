/**
 * The default agent and place (`connectedDefault`), and the settings' lowest layer built from it
 * (`withConnectedDefault`): one pair that can run, under whatever a saved or chosen setting fixes.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { HarnessId, MachineSummary } from "../contract.js";
import { drafterRefusal, resolveRun, setupContext, withConnectedDefault } from "../factory/resolve-run.js";
import { machineProfiles } from "../machines/profiles.js";
import { reportedCodexModes } from "./codex-modes.js";
import { type Connections, connectedDefault } from "./connected-default.js";
import { windlassCredentials, windlassLaunchRefusal } from "./availability.js";
import { type HostedCredential, listedHarness } from "./harnesses.js";

const claudePlan: HostedCredential = { provider: "anthropic", plan: true, checkedAt: 2 };
const chatgptPlan: HostedCredential = { provider: "openai", plan: true, checkedAt: 2, models: ["gpt-5.5-codex"] };
/** A checked key whose models Windlass lists (an OpenAI key's chat model; Windlass hides the rest of OpenAI's catalog). */
const key = (provider: "anthropic" | "openai" | "google" | "openrouter"): HostedCredential => ({
	provider,
	checkedAt: 1,
	models: [provider === "openai" ? "gpt-5.5" : "m"],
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

/** A deployment's hosted profiles: one without the model relay, one with it. */
const HOSTED: Connections["hosted"] = [
	{ id: "e2b", available: true },
	{ id: "e2b-open", available: true, platformKeys: true },
];
const connections = (
	credentials: HostedCredential[],
	machines: MachineSummary[] = [],
	chatgpt: Partial<Connections["chatgpt"]> = {},
	hosted: Connections["hosted"] = HOSTED,
): Connections => ({
	credentials,
	machines,
	chatgpt: { connected: false, plansAllowed: true, ...chatgpt },
	hosted,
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

test("the default can do the work asked of it: a Plan-first item's planning and parts, not only a Quick build", () => {
	// Codex here may only run in its own sandbox (Strict). The platform runs its saved checks there, so it plans and
	// builds Plan-first parts on that machine as well as Quick items.
	const strictOnly: MachineSummary = { ...machine("nas", ["codex"]), allowedProfiles: ["docker-windlass-sandbox"] };
	const mac = machine("mac", ["claude"]);
	assert.deepEqual(connectedDefault(connections([], [strictOnly]), {}, "quick").place, { machine: "m_nas" });
	assert.deepEqual(connectedDefault(connections([], [strictOnly]), {}, ["planner", "part"]), {
		harness: "codex",
		place: { machine: "m_nas" },
	});
	assert.deepEqual(connectedDefault(connections([], [strictOnly, mac]), {}, ["planner", "part"]), {
		harness: "claude",
		place: { machine: "m_mac" },
	});
	// Through the item's layers: a Plan-first item's default is one its planner and its parts can run.
	const saved = { deployment: {}, account: {}, repository: {} };
	const planned = withConnectedDefault(saved, connections([], [strictOnly, mac]), "planner");
	assert.deepEqual([planned.deployment?.harness, planned.deployment?.place], ["claude", { machine: "m_mac" }]);
	const quick = withConnectedDefault(saved, connections([], [strictOnly, mac]), "builder");
	assert.deepEqual(quick.deployment?.place, { machine: "m_mac" });
});

test("on Hosted, the agent something pays for must also have a hosted profile it can run in", () => {
	// A Claude plan pays for Claude Code, which runs on Hosted only through the model relay.
	const noRelay: Connections["hosted"] = [{ id: "e2b", available: true }];
	const mac = machine("mac", ["claude"]);
	assert.deepEqual(connectedDefault(connections([claudePlan], [mac])), { harness: "claude" });
	assert.deepEqual(connectedDefault(connections([claudePlan], [mac], {}, noRelay)), {
		harness: "claude",
		place: { machine: "m_mac" },
	});
	// No hosted profile available at all: Windlass's sign-in pays on Hosted, and it runs on a machine instead.
	const none: Connections["hosted"] = [{ id: "e2b", available: false }];
	assert.deepEqual(connectedDefault(connections([], [mac], signedInChatgpt, none)), {
		harness: "windlass",
		place: { machine: "m_mac" },
	});
});

test("a session someone waits for starts on an online machine only; unattended work may wait for an offline one", () => {
	const offlineMac = machine("mac", ["claude"], { status: "offline" });
	assert.deepEqual(connectedDefault(connections([], [offlineMac]), {}, "quick").place, { machine: "m_mac" });
	assert.deepEqual(connectedDefault(connections([], [offlineMac]), {}, "session"), { harness: "windlass" });
	// A machine the person names is theirs to choose, online or not.
	assert.deepEqual(connectedDefault(connections([], [offlineMac]), { place: { machine: "m_mac" } }, "session"), {
		harness: "claude",
	});
});

test("a part that names its own agent and no place runs where that agent can, not at the item's place", async () => {
	const { partRun } = await import("../factory/resolve-run.js");
	const mac = machine("mac", ["claude"]);
	const nas = machine("nas", ["codex"]);
	// The item started on Claude Code on “mac”: its lowest layer keeps that.
	const started = {
		deployment: { harness: "claude" as const, place: { machine: "m_mac" } },
		account: {},
		repository: {},
	};
	const given = connections([], [mac, nas]);
	const codex = partRun(started, { agent: { harness: "codex" } }, "part", undefined, given);
	assert.deepEqual([codex.agent, codex.place], ["codex", { machine: "m_nas" }]);
	// A part on the item's own agent stays at the item's place; so does one where no connections were read.
	assert.deepEqual(partRun(started, { agent: { harness: "claude" } }, "part", undefined, given).place, {
		machine: "m_mac",
	});
	assert.deepEqual(partRun(started, { agent: { harness: "codex" } }).place, { machine: "m_mac" });
	// A place saved above the default holds for every part.
	const savedPlace = { ...started, account: { place: { machine: "m_mac" } } };
	assert.deepEqual(partRun(savedPlace, { agent: { harness: "codex" } }, "part", undefined, given).place, {
		machine: "m_mac",
	});
});

test("once the builder exists, the item's agent and place are the builder's, whatever is connected next", async () => {
	const { startedOn } = await import("../factory/resolve-run.js");
	const mac = machine("mac", ["claude"]);
	const saved = { deployment: { hostedSize: "standard" as const }, account: {}, repository: {} };
	// Filed with only Claude Code on “mac”: the builder starts there, and the reviewer waits.
	const filed = withConnectedDefault(saved, connections([], [mac]), "builder");
	assert.equal(resolveRun(filed, "builder").agent, "claude");
	const builder = { place: { kind: "machine" as const, machineId: "m_mac" }, harness: "claude" as const };
	// Before the retry the person connects ChatGPT, which would make Windlass on Hosted the default.
	const retried = withConnectedDefault(startedOn(saved, builder), connections([], [mac], signedInChatgpt), "builder");
	for (const role of ["builder", "reviewer"] as const)
		assert.deepEqual(
			[resolveRun(retried, role).agent, resolveRun(retried, role).place],
			["claude", { machine: "m_mac" }],
		);
	assert.equal(
		resolveRun(withConnectedDefault(saved, connections([], [mac], signedInChatgpt)), "builder").agent,
		"windlass",
	);
});

test("a model chosen with no agent is filed under the agent the default resolves to", async () => {
	const { filedAgentSettings } = await import("../factory/resolve-run.js");
	const mac = machine("mac", ["claude"]);
	const saved = { deployment: {}, account: {}, repository: {}, item: {} };
	// Only Claude Code on “mac”: “opus” is Claude Code's model, and runs.
	const current = withConnectedDefault(saved, connections([], [mac]), "builder");
	const item = { ...saved.item, ...filedAgentSettings(current, "opus", "high") };
	const run = resolveRun({ ...current, item }, "builder");
	assert.deepEqual([run.agent, run.model, run.effort], ["claude", "opus", "high"]);
	// Filed before the default is known, it would be Windlass's model, and Windlass would run it.
	const early = { ...saved.item, ...filedAgentSettings(saved, "opus", "high") };
	assert.equal(resolveRun({ ...current, item: early }, "builder").agent, "windlass");
	// The agent it was filed under is pinned: connecting ChatGPT before a retry does not drop the model.
	const retried = withConnectedDefault({ ...saved, item }, connections([], [mac], signedInChatgpt), "builder");
	const again = resolveRun(retried, "builder");
	assert.deepEqual([again.agent, again.model, again.effort], ["claude", "opus", "high"]);
	// Nothing chosen pins nothing: the default is worked out again.
	assert.deepEqual(filedAgentSettings(current, null, null), { machineModel: null, machineEffort: null });
});

test("repository setup runs the connected agent at the saved place or Hosted, never a saved agent, never a machine the default picks", async () => {
	const setupRun = (saved: Parameters<typeof setupContext>[0], given: Connections | null) =>
		resolveRun(setupContext(saved, given), "setup");
	const run = (given: Connections | null, saved: Parameters<typeof setupContext>[0] = {}) => {
		const found = setupRun(saved, given);
		return [found.agent, found.place];
	};
	// A ChatGPT plan, with plans on: Windlass on Hosted.
	assert.deepEqual(run(connections([], [], signedInChatgpt)), ["windlass", "hosted"]);
	// Plans off and one Anthropic key: the key pays for Windlass.
	assert.deepEqual(run(connections([key("anthropic")], [], { connected: true, plansAllowed: false })), [
		"windlass",
		"hosted",
	]);
	// A Claude plan only: Claude Code.
	assert.deepEqual(run(connections([claudePlan])), ["claude", "hosted"]);
	// One key per provider: each pays for Windlass.
	for (const provider of ["anthropic", "openai", "google", "openrouter"] as const)
		assert.deepEqual(run(connections([key(provider)])), ["windlass", "hosted"]);
	// A Gemini key that gives Windlass no model pays for another agent (the shared default's rule): OpenCode.
	const gemini = connections([{ ...key("google"), windlassModels: [] }]);
	assert.deepEqual(run(gemini), ["opencode", "hosted"]);
	// Nothing paying on Hosted, an agent signed in on a machine: setup stays on Hosted with Windlass, which nothing
	// pays for there, so its launch is refused with what to connect (`windlassLaunchRefusal`, as `makeSession` judges
	// it); it does not start on the machine.
	const mac = machine("mac", ["claude"]);
	const refused = async (given: Connections) => {
		const { standInModels } = await import("../account-models.js");
		const { windlassModels } = await import("./harnesses.js");
		const found = setupRun({}, given);
		const list = windlassModels(standInModels("signed-out"), [...given.credentials]);
		return [found.agent, found.place, windlassLaunchRefusal(windlassCredentials(given, false, true), list, undefined)];
	};
	const unpaid = await refused(connections([], [mac]));
	assert.deepEqual(unpaid.slice(0, 2), ["windlass", "hosted"]);
	assert.match(String(unpaid[2]), /Connections/);
	// Nothing connected: the same.
	assert.deepEqual(await refused(connections([])), unpaid);
	// A saved machine place is kept (as before), with the agent signed in there.
	assert.deepEqual(run(connections([], [mac]), { repository: { place: { machine: "m_mac" } } }), [
		"claude",
		{ machine: "m_mac" },
	]);
	// A saved agent never steers setup.
	assert.deepEqual(run(connections([claudePlan]), { account: { harness: "codex" } }), ["claude", "hosted"]);
	// The demo (no connections): Windlass, at the saved place.
	assert.deepEqual(run(null), ["windlass", "hosted"]);
});

test("an answer to a setup question runs in the drafter's session only while setup would run the same agent, isolation and place", () => {
	const drafter = { harness: "claude" as const, profile: "e2b-open" as const, place: { kind: "hosted" as const } };
	assert.equal(drafterRefusal(drafter, { harness: "claude", profile: "e2b-open", place: { kind: "hosted" } }), null);
	assert.equal(
		drafterRefusal(drafter, { harness: "windlass", profile: "e2b-open", place: { kind: "hosted" } }),
		"Setup now runs on another agent. Run setup again.",
	);
	assert.equal(
		drafterRefusal(drafter, { harness: "claude", profile: "e2b", place: { kind: "hosted" } }),
		"Setup now runs in another isolation or place. Run setup again.",
	);
	assert.equal(
		drafterRefusal(drafter, {
			harness: "claude",
			profile: "e2b-open",
			place: { kind: "machine", machineId: "m_mac" } as never,
		}),
		"Setup now runs in another isolation or place. Run setup again.",
	);
});

test("Windlass is the default only where its launch can pay for a model: a key that gives Windlass none leaves it out", async () => {
	const { standInModels } = await import("../account-models.js");
	const { windlassModels } = await import("./harnesses.js");
	const { windlassCredentials, windlassLaunchRefusal } = await import("./availability.js");
	// Gemini and OpenRouter keys pay for Windlass only with the models their check listed for it.
	const unpaid: Record<string, HostedCredential> = {
		"a Gemini key listing Windlass no model": { provider: "google", checkedAt: 1, models: ["g"], windlassModels: [] },
		"an OpenRouter key listing Windlass no model": {
			provider: "openrouter",
			checkedAt: 1,
			models: ["a/b"],
			windlassModels: [],
		},
		"a key listing no model": { provider: "google", checkedAt: 1, models: [] },
		"a key never checked": { provider: "anthropic", checkedAt: null, models: ["m"] },
		"an OpenAI key listing no chat model": { provider: "openai", checkedAt: 1, models: ["text-embedding-3"] },
	};
	for (const [name, credential] of Object.entries(unpaid)) {
		const given = connections([credential]);
		// What its launch on Hosted would run with nothing chosen, and that nothing pays for it.
		const list = windlassModels(standInModels("signed-out"), [credential]);
		assert.ok(windlassLaunchRefusal(windlassCredentials(given, false, true), list, undefined), name);
		assert.notEqual(connectedDefault(given).harness, "windlass", name);
		// Nor on a machine, where only the ChatGPT plan or a key's model pays for it too.
		const mac = machine("mac", ["claude"]);
		assert.deepEqual(connectedDefault(connections([credential], [mac]), { place: { machine: "m_mac" } }), {
			harness: "claude",
		});
	}
	// OpenCode takes a Gemini or OpenRouter key whatever Windlass lists for it, and is the default there.
	assert.equal(connectedDefault(connections([unpaid["a Gemini key listing Windlass no model"]!])).harness, "opencode");
	// Every provider's key with a model Windlass lists: Windlass, and its launch pays.
	for (const provider of ["anthropic", "openai", "google", "openrouter"] as const) {
		const given = connections([key(provider)]);
		assert.equal(connectedDefault(given).harness, "windlass", provider);
		const list = windlassModels(standInModels("signed-out"), [key(provider)]);
		assert.equal(windlassLaunchRefusal(windlassCredentials(given, false, true), list, undefined), null, provider);
	}
});
