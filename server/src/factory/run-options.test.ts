/**
 * `runOptions` decides each place × agent × model of a picker once, and its selectors give what the separate
 * decideRun, `offeredModels` and `runEfforts` calls of the launch tray, the settings pages and a plan's parts gave.
 * The account: Hosted and one machine; Windlass, Claude Code and Codex; the ChatGPT plan and an Anthropic key; GPT-6
 * Luna listed only on Hosted, and Opus only on the machine, where Claude Code's own sign-in pays.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { DefaultPlace, HarnessId, MachineSummary } from "../contract.js";
import { canonicalModelId } from "../sandbox/harnesses.js";
import { machineProfile } from "../machines/profiles.js";
import type { PayingAccount } from "../paying.js";
import type { PlaceList } from "./agent-models.js";
import {
	AGENT_ORDER,
	type RunAccount,
	type RunAsk,
	type RunContext,
	type RunOptions,
	type RunRole,
	agentChoices,
	asShown,
	automaticRun,
	chosenEfforts,
	chosenRun,
	decideRun,
	defaultModelRun,
	isRefused,
	offeredAt,
	offeredElsewhere,
	offeredModels,
	placeChoices,
	runEfforts,
	runOptions,
	unpaidAt,
} from "./decide-run.js";

const MACHINE = { machine: "m_box" } as const;
const listOf = (ids: string[], efforts: Record<string, string[]> = {}): PlaceList => ({
	defaultModel: ids[0]!,
	models: ids.map(id => ({ id, efforts: efforts[id] ?? [] })),
});
const EFFORTS = { "gpt-6-sol": ["low", "high"], "anthropic/claude-sonnet-4-5": ["low", "high"] };
const WINDLASS = listOf(["gpt-6-sol", "anthropic/claude-sonnet-4-5"], EFFORTS);
const LISTS: Record<"hosted" | "machine", ReturnType<RunAccount["models"]>> = {
	hosted: {
		windlass: listOf(["gpt-6-sol", "gpt-6-luna", "anthropic/claude-sonnet-4-5"], EFFORTS),
		claude: listOf(["default", "claude-sonnet-4-5"]),
		codex: listOf(["default", "gpt-6-sol"]),
	},
	machine: { windlass: WINDLASS, claude: listOf(["default", "claude-sonnet-4-5", "opus"], { opus: ["low", "high"] }) },
};

const PAYING: PayingAccount = {
	keys: [{ provider: "anthropic", ok: true, last4: "", addedAt: 0, checkedAt: 1, models: ["claude-sonnet-4-5"] }],
	plans: [
		{
			provider: "openai",
			account: null,
			addedAt: 0,
			checkedAt: 1,
			ok: true,
			health: "ok",
			limitedUntil: null,
			resetKnown: false,
			windows: [],
			healthAt: null,
			models: ["gpt-6-sol", "gpt-6-luna"],
		},
	],
	plansAllowed: true,
	payWith: [],
	machinesOffered: true,
};
const BOX = {
	machineId: MACHINE.machine,
	name: "box",
	os: "linux",
	arch: "x64",
	runnerVersion: "9.9.9",
	status: "online",
	since: 0,
	agents: 0,
	sandboxes: [],
	freeDiskBytes: null,
	sendSecrets: true,
	egress: "open",
	warnings: [],
	profile: machineProfile("box", { docker: { ok: true }, egress: "open" } as never),
	harnesses: [{ id: "claude", adapter: "acp", image: "claude", signIn: "token", method: "subscription" }],
} as unknown as MachineSummary;

const ACCOUNT: RunAccount = {
	paying: PAYING,
	machines: [BOX],
	models: place => (place === "hosted" ? LISTS.hosted : typeof place === "object" ? LISTS.machine : {}),
};

const shown = (context: RunContext, role: RunRole = "builder", ask: RunAsk = {}, account = ACCOUNT) =>
	asShown(decideRun(account, context, role, ask));
const withItem = (context: RunContext, item: RunContext["item"]): RunContext => ({
	...context,
	item: { ...context.item, ...item },
});

/** The launch tray's reads, each its own decideRun as StartComposer makes them today. */
function separately(context: RunContext, role: RunRole, ask: RunAsk, account = ACCOUNT) {
	const key = role === "critic" || role === "planner" || role === "reviewer" ? "reviewModel" : "model";
	const run = shown(context, role, ask, account);
	return {
		chosen: run,
		byDefault: shown(withItem(context, { [key]: null }), role, ask, account),
		automatic: shown(withItem(context, { harness: null }), role, ask, account),
		offered: offeredModels(account, context, role, ask),
		refusals: AGENT_ORDER.map(agent => {
			const on = decideRun(account, withItem(context, { harness: agent }), role, ask);
			const own = decideRun(account, withItem(context, { harness: agent, [key]: null }), role, ask);
			const forModel = isRefused(on) && !!on.model;
			const onDefault = forModel && (!isRefused(own) || own.code === "bad_effort");
			// The other places, where the place is fixed (by the ask, or a saved place other than any machine).
			const saved = ask.place ?? [context.item, context.repository, context.account].find(l => l?.place)?.place;
			const fixed = saved && saved !== "any-machine" ? saved : undefined;
			let elsewhere: { place: DefaultPlace; onDefault: boolean } | null = null;
			if (isRefused(on) && !onDefault && fixed)
				for (const place of ["hosted" as const, ...account.machines.map(m => ({ machine: m.machineId }))]) {
					if (JSON.stringify(place) === JSON.stringify(fixed)) continue;
					const at = { ...ask, place };
					const there = decideRun(account, withItem(context, { harness: agent }), role, at);
					if (!isRefused(there)) {
						elsewhere = { place, onDefault: false };
						break;
					}
					const bare = decideRun(account, withItem(context, { harness: agent, [key]: null }), role, at);
					if (there.model && !isRefused(bare)) {
						elsewhere = { place, onDefault: true };
						break;
					}
				}
			return {
				agent,
				refused: shown(withItem(context, { harness: agent }), role, ask, account).refused ?? null,
				onDefault,
				elsewhere,
			};
		}),
		efforts: runEfforts(account, run),
	};
}
const together = (options: RunOptions) => ({
	chosen: chosenRun(options),
	byDefault: defaultModelRun(options),
	automatic: automaticRun(options),
	offered: offeredAt(options),
	refusals: agentChoices(options),
	efforts: chosenEfforts(options),
});

const CASES: [string, RunContext, RunRole, RunAsk][] = [
	["nothing chosen", {}, "builder", {}],
	["a model chosen", { item: { model: "anthropic/claude-sonnet-4-5" } }, "builder", {}],
	["an agent chosen", { item: { harness: "claude" } }, "session", { place: "hosted" }],
	["an agent and model saved", { account: { harness: "codex", model: "openai/gpt-6-sol" } }, "builder", {}],
	["the machine's own model", { item: { model: "anthropic/opus" } }, "session", { place: MACHINE }],
	["a model nothing offers", { item: { model: "openai/gpt-gone" } }, "builder", {}],
	["the planning model", { account: { reviewModel: "openai/gpt-6-sol" } }, "critic", {}],
	["any machine", { repository: { place: "any-machine" } }, "builder", {}],
];

test("each selector equals the separate decideRun, offeredModels and runEfforts calls it replaces", () => {
	for (const [name, context, role, ask] of CASES)
		assert.deepEqual(together(runOptions(ACCOUNT, context, role, ask)), separately(context, role, ask), name);
});

test("the offered models are decideRun's for each model listed, and a machine's own model only there", () => {
	const anywhere = runOptions(ACCOUNT, {}, "builder").reach;
	assert.deepEqual(anywhere, ["hosted", MACHINE]);
	const hosted = offeredAt(runOptions(ACCOUNT, {}, "builder", { place: "hosted" })).map(one => one.model);
	assert.ok(!hosted.includes("anthropic/opus"), hosted.join());
	const box = offeredAt(runOptions(ACCOUNT, {}, "builder", { place: MACHINE }));
	assert.deepEqual(
		box.find(one => one.model === "anthropic/opus")?.run.agent,
		"claude",
		JSON.stringify(box.map(one => one.model)),
	);
	// A plan-paid and a key-paid model at Hosted, with the payer decideRun gives.
	const payers = Object.fromEntries(
		offeredAt(runOptions(ACCOUNT, {}, "builder", { place: "hosted" })).map(one => [one.model, one.run.payer]),
	);
	assert.equal(payers["openai/gpt-6-sol"], "plan openai");
	assert.equal(payers["anthropic/claude-sonnet-4-5"], "key anthropic");
});

test("agent refusals and the automatic pick, for the context's model and for another", () => {
	const options = runOptions(ACCOUNT, { item: { model: "openai/gpt-6-sol" } }, "builder", { place: "hosted" });
	assert.equal(automaticRun(options).agent, "windlass");
	const refusals = Object.fromEntries(agentChoices(options).map(one => [one.agent, one.refused]));
	assert.equal(refusals.windlass, null);
	assert.equal(refusals.codex, null);
	assert.match(refusals.claude ?? "", /Claude Code/);
	// Claude Code is refused only for the model: on its own default it runs, so choosing it switches to that default.
	const onDefault = Object.fromEntries(agentChoices(options).map(one => [one.agent, one.onDefault]));
	assert.equal(onDefault.claude, true);
	assert.equal(onDefault.windlass, false);
	// OpenCode needs an OpenAI key for GPT-6 Sol (no plan pays OpenCode), but the Anthropic key pays for its default.
	assert.match(refusals.opencode ?? "", /OpenAI key/);
	assert.equal(onDefault.opencode, true);
	// FeaturePlan's `agentsFor(…, model)`: the agents a model runs on, as the item's choice.
	const onSonnet = agentChoices(options, "anthropic/claude-sonnet-4-5")
		.filter(one => !one.refused)
		.map(one => one.agent);
	const direct = AGENT_ORDER.filter(
		agent =>
			!isRefused(
				decideRun(ACCOUNT, { item: { harness: agent, model: "anthropic/claude-sonnet-4-5" } }, "builder", {
					place: "hosted",
				}),
			),
	);
	assert.deepEqual(onSonnet, direct);
	assert.ok(onSonnet.includes("windlass") && onSonnet.includes("claude"), onSonnet.join());
});

test("the models offered elsewhere: the machine's for Hosted, Hosted's for the machine, none with no place fixed", () => {
	const fromHosted = offeredElsewhere(runOptions(ACCOUNT, {}, "builder", { place: "hosted" }));
	assert.deepEqual(
		fromHosted.map(one => [one.model, one.places.map(at => at.place)]),
		[["anthropic/opus", [MACHINE]]],
	);
	assert.deepEqual(
		fromHosted[0]!.places[0]!.run,
		shown({ item: { model: "anthropic/opus" } }, "builder", { place: MACHINE }),
	);

	const fromBox = offeredElsewhere(runOptions(ACCOUNT, {}, "builder", { place: MACHINE }));
	const boxOffers = offeredModels(ACCOUNT, {}, "builder", { place: MACHINE }).map(one => one.model);
	const hostedOffers = offeredModels(ACCOUNT, {}, "builder", { place: "hosted" }).map(one => one.model);
	assert.deepEqual(
		fromBox.map(one => one.model),
		hostedOffers.filter(model => !boxOffers.includes(model)),
	);
	assert.ok(fromBox.length > 0);
	for (const one of fromBox)
		assert.deepEqual(
			one.places.map(at => at.place),
			["hosted"],
		);

	assert.deepEqual(offeredElsewhere(runOptions(ACCOUNT, {}, "builder")), []);
	// A place saved on a layer fixes it as the ask does.
	assert.deepEqual(
		offeredElsewhere(runOptions(ACCOUNT, { account: { place: "hosted" } }, "builder")).map(one => one.model),
		["anthropic/opus"],
	);
});

test("each choice is decided once, within (1 + places) × (1 + agents) × (2 + models)", () => {
	let calls = 0;
	// decideRun reads what pays exactly once per call (`const { paying } = account`), so reading it counts the calls.
	const counted: RunAccount = {
		...ACCOUNT,
		get paying() {
			calls++;
			return PAYING;
		},
	};
	const options = runOptions(counted, { item: { model: "openai/gpt-6-sol" } }, "builder", { place: "hosted" });
	const read = () => [
		together(options),
		agentChoices(options, "anthropic/claude-sonnet-4-5"),
		offeredAt(options, MACHINE),
		offeredElsewhere(options),
	];
	const first = read();
	assert.equal(calls, options.decided, "one decideRun per decision");
	assert.deepEqual(read(), first);
	assert.equal(calls, options.decided, "a second read decides nothing again");

	const listed = new Set(
		[LISTS.hosted, LISTS.machine].flatMap(lists =>
			Object.entries(lists).flatMap(([agent, list]) =>
				(list && "models" in list ? list.models : []).map(m => canonicalModelId(m.id, agent as HarnessId)),
			),
		),
	);
	const bound = (1 + options.places.length) * (1 + AGENT_ORDER.length) * (2 + listed.size);
	assert.ok(calls <= bound, `${calls} decideRun calls, bound ${bound}`);
	// The tray's reads alone, as runOptions makes them and as the separate calls make them today.
	const tray = runOptions(counted, { item: { model: "openai/gpt-6-sol" } }, "builder", { place: "hosted" });
	calls = 0;
	together(tray);
	const once = calls;
	calls = 0;
	separately({ item: { model: "openai/gpt-6-sol" } }, "builder", { place: "hosted" }, counted);
	assert.ok(once < calls, `${once} calls, separately ${calls}`);
	console.log(
		`tray: ${once} decideRun calls through runOptions, ${calls} separately; every picker: ${options.decided}`,
	);
});

test("no option is a dead end: an agent says where it runs, a place what it changes, a model nothing pays for why", () => {
	// Codex isn't on the machine: refused there, it runs GPT-6 Sol on Hosted, and choosing it moves the run there.
	const onBox = runOptions(ACCOUNT, { item: { model: "openai/gpt-6-sol" } }, "builder", { place: MACHINE });
	const codex = agentChoices(onBox).find(one => one.agent === "codex")!;
	assert.ok(codex.refused);
	assert.deepEqual([codex.onDefault, codex.elsewhere], [false, { place: "hosted", onDefault: false }]);
	// Where the place isn't fixed, nothing is moved: no "elsewhere".
	const loose = runOptions(ACCOUNT, { item: { model: "openai/gpt-6-sol" } }, "builder");
	assert.ok(agentChoices(loose).every(one => one.elsewhere === null));

	// Claude Code on Opus: the machine runs it as chosen; Hosted doesn't list Opus, but Claude Code's default runs there.
	const opus = runOptions(ACCOUNT, { item: { harness: "claude", model: "anthropic/opus" } }, "builder", {
		place: MACHINE,
	});
	const byPlace = Object.fromEntries(placeChoices(opus).map(one => [JSON.stringify(one.place), one]));
	assert.equal(byPlace[JSON.stringify(MACHINE)]?.refused, null);
	assert.ok(byPlace['"hosted"']?.refused);
	assert.deepEqual(byPlace['"hosted"']?.fix, { runs: "claude", model: null });
	// Codex chosen: the machine has no Codex, even on a default, so Automatic runs there instead.
	const codexOnly = runOptions(ACCOUNT, { item: { harness: "codex" } }, "builder", { place: "hosted" });
	const box = placeChoices(codexOnly).find(one => typeof one.place === "object")!;
	assert.ok(box.refused);
	assert.deepEqual(box.fix, { agent: null, runs: "windlass" });
	// An agent saved on a farther layer, which Automatic can't put aside: the fix names the agent that runs there.
	const saved = runOptions(ACCOUNT, { account: { harness: "codex" } }, "builder", { place: "hosted" });
	const savedBox = placeChoices(saved).find(one => typeof one.place === "object")!;
	assert.ok(savedBox.refused);
	assert.deepEqual(savedBox.fix, { runs: "windlass", agent: "windlass" });

	// Windlass held to its plan: Sonnet needs the Anthropic key, so it is listed as unpaid, saying why.
	const planOnly: RunAccount = {
		...ACCOUNT,
		paying: {
			...PAYING,
			payWith: [{ harness: "windlass", payWith: "plan", whenLimited: null, keyIfStopped: false, updatedAt: 1 }],
		},
	};
	const held = runOptions(planOnly, { item: { harness: "windlass" } }, "builder", { place: "hosted" });
	const unpaid = unpaidAt(held);
	assert.deepEqual(
		unpaid.map(one => one.model),
		["anthropic/claude-sonnet-4-5"],
	);
	assert.match(unpaid[0]!.refused, /Plan only/);
	assert.ok(!offeredAt(held).some(one => one.model === "anthropic/claude-sonnet-4-5"));
});
