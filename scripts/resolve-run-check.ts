import assert from "node:assert/strict";
import { test } from "node:test";
import type { HarnessId, PayWithChoice } from "../server/src/contract.js";
import {
	type At,
	type PlaceList,
	type RunContext,
	type RunRole,
	filedAgentSettings,
	gaveWayWords,
	partRun,
	resolveRun,
	runFor,
	savedModelOf,
} from "../server/src/factory/resolve-run.js";

const context: RunContext = {
	deployment: { model: "deployment-model", hostedSize: "small" },
	account: {
		place: { machine: "mac" },
		placeFallback: "hosted",
		harness: "claude",
		model: "windlass-model",
		effort: "low",
		machineModel: "sonnet",
		hostedSize: "large",
	},
	repository: {
		harness: "opencode",
		machineModel: "openai/repo-model",
		machineEffort: "high",
	},
	item: { hostedSize: "small" },
};

test("each field has its own precedence and source", () => {
	const run = resolveRun(context, "builder");
	assert.deepEqual(run, {
		place: { machine: "mac" },
		fallback: "hosted",
		agent: "opencode",
		model: "openai/repo-model",
		effort: "high",
		size: "small",
		payer: "machine",
		sources: {
			place: "account",
			fallback: "account",
			agent: "repository",
			model: "repository",
			effort: "repository",
			size: "item",
			payer: "deployment",
		},
	});
	assert.equal(resolveRun({ deployment: context.deployment }, "planner").model, "deployment-model");
});

test("the plan's critic and setup use the Windlass model", () => {
	for (const role of ["critic", "setup", "environment"] as const) {
		const { agent, model, effort, sources } = resolveRun(context, role);
		assert.equal(agent, "windlass");
		assert.equal(model, "windlass-model");
		assert.equal(effort, "low");
		assert.equal(sources.model, "account");
	}
});

test("setup runs the agent the account's connections pay for, never a saved one", () => {
	const connected = resolveRun({ ...context, deployment: { ...context.deployment, harness: "claude" } }, "setup");
	assert.equal(connected.agent, "claude");
	assert.equal(connected.sources.agent, "deployment");
	assert.notEqual(connected.model, "windlass-model");
	// The critic stays Windlass's whatever is connected.
	assert.equal(resolveRun({ ...context, deployment: { harness: "claude" } }, "critic").agent, "windlass");
});

test("the planner and the reviewer run the agent that builds, on that agent's model", () => {
	const builder = resolveRun(context, "builder");
	for (const role of ["planner", "reviewer"] as const) {
		const run = resolveRun(context, role);
		assert.deepEqual(
			[run.agent, run.model, run.effort, run.sources.agent],
			[builder.agent, builder.model, builder.effort, builder.sources.agent],
		);
		assert.equal(run.agent, "opencode");
		// The planning model is one of Windlass's: it is not handed to another agent's planner or reviewer.
		const planned = resolveRun({ ...context, account: { ...context.account, reviewModel: "windlass-review" } }, role);
		assert.equal(planned.model, builder.model);
		// A Windlass builder plans and is reviewed on Windlass, on the planning model where one is saved.
		const windlass = resolveRun({ account: { model: "astra", reviewModel: "windlass-review" } }, role);
		assert.deepEqual([windlass.agent, windlass.model], ["windlass", "windlass-review"]);
	}
});

test("planning prefers the review model over filed build models and charges its provider", () => {
	const layers: RunContext = {
		account: { model: "astra", effort: "low", reviewModel: "anthropic/claude-opus", reviewEffort: "high" },
		repository: { effort: "medium" },
	};
	for (const role of ["planner", "reviewer", "critic"] as const) {
		const run = resolveRun(layers, role);
		assert.deepEqual(
			[run.model, run.effort, run.sources.model, run.sources.effort, run.payer, run.sources.payer],
			["anthropic/claude-opus", "medium", "account", "repository", "key", "account"],
		);
		const filed = filedAgentSettings(layers, "chosen", null);
		assert.equal(resolveRun({ ...layers, item: filed }, role).model, "anthropic/claude-opus");
		assert.equal(
			resolveRun({ ...layers, repository: { reviewModel: "repo-review" }, item: filed }, role).model,
			"repo-review",
		);
		assert.equal(resolveRun({ ...layers, item: { ...filed, reviewModel: "item-review" } }, role).model, "item-review");
		assert.equal(resolveRun({ item: { model: "stored-build" } }, role).model, "stored-build");
		assert.equal(resolveRun({ ...layers, item: filed }, "builder").model, "chosen");
	}
	for (const role of ["builder", "part", "repair", "setup", "environment"] as const)
		assert.equal(resolveRun(layers, role).model, "astra");
});

// One saved model, read as one id. An account with the ChatGPT plan and an OpenAI and an Anthropic key, on Hosted:
// each agent's list as `modelsAt` gives it; a bare id is paid by the plan and a `provider/model` id by that key.
const listOf = (ids: string[], efforts: Record<string, string[]> = {}): PlaceList => ({
	defaultModel: ids[0]!,
	models: ids.map(id => ({ id, efforts: efforts[id] ?? [] })),
});
const LISTS: At["lists"] = {
	windlass: listOf(["gpt-6-sol", "gpt-6-luna", "openai/gpt-6-sol", "openai/gpt-5.5", "anthropic/claude-sonnet-4-5"], {
		"gpt-6-sol": ["low", "high"],
	}),
	claude: listOf(["default", "sonnet", "opus"], { opus: ["low", "high"] }),
	codex: listOf(["default", "gpt-6-sol", "gpt-5.5"]),
	opencode: listOf(["default", "openai/gpt-5.5", "anthropic/claude-sonnet-4-5"]),
};
const choice = (harness: HarnessId, payWith: PayWithChoice["payWith"]): PayWithChoice[] => [
	{ harness, payWith, whenLimited: null, updatedAt: 1 },
];
const paidBy: At["paidBy"] = (_agent, model) => (model?.includes("/") ? `key ${model.split("/")[0]}` : "plan openai");
const hosted = (more: Partial<At> = {}): At => ({ lists: LISTS, paidBy, ...more });
const launched = (layers: RunContext, role: RunRole = "builder", at: At = hosted()) => {
	const run = runFor(layers, role, at, "hosted");
	return [run.agent, run.model, run.effort];
};

test("every stored field of a saved model reads as one id, whichever agent it was saved for", () => {
	const ids = (layer: Parameters<typeof savedModelOf>[0], scope: HarnessId) =>
		savedModelOf(layer, scope).map(m => m.id);
	assert.deepEqual(ids({ model: "gpt-6-sol" }, "windlass"), ["openai/gpt-6-sol"]);
	assert.deepEqual(ids({ model: "OpenAI/gpt-6-sol" }, "windlass"), ["openai/gpt-6-sol"]);
	// `model` is the account's own agent's under any agent the layer names; `machineModel` is that agent's.
	assert.deepEqual(ids({ harness: "claude", model: "gpt-6-sol", machineModel: "sonnet" }, "claude"), [
		"openai/gpt-6-sol",
		"anthropic/sonnet",
	]);
	assert.deepEqual(ids({ machineModel: "gpt-5.5" }, "codex"), ["openai/gpt-5.5"]);
	assert.deepEqual(ids({ machineModel: "anthropic/claude-x" }, "opencode"), ["anthropic/claude-x"]);
	assert.deepEqual(ids({ model: "default" }, "windlass"), [null]);
});

test("a saved model the agent cannot run at the place gives way, and says so; an item's own choice is kept to be judged", () => {
	const saved: RunContext = { account: { harness: "codex", machineModel: "gpt-gone", machineEffort: "high" } };
	const run = runFor(saved, "builder", hosted(), "hosted");
	assert.deepEqual([run.model, run.effort, run.gaveWay], [null, null, { model: "gpt-gone" }]);
	assert.equal(gaveWayWords(run), "gpt-gone can't run on Codex here, so it runs its default model.");
	// The repository's model gives way to the account's, which runs.
	const layers: RunContext = { account: { model: "gpt-6-luna" }, repository: { model: "gpt-gone" } };
	assert.equal(
		gaveWayWords(runFor(layers, "builder", hosted(), "hosted")),
		"gpt-gone can't run on Windlass here, so it runs gpt-6-luna.",
	);
	// A layer above that sets the model has the last word: what gave way below it is not said.
	const above: RunContext = { account: { model: "gpt-gone" }, repository: { model: "gpt-6-luna" } };
	assert.equal(runFor(above, "builder", hosted(), "hosted").gaveWay, undefined);
	// Chosen for the item, it stays, with no line: the launch refuses it in words.
	const chosen = runFor({ item: { harness: "codex", machineModel: "gpt-gone" } }, "builder", hosted(), "hosted");
	assert.deepEqual([chosen.model, chosen.gaveWay], ["gpt-gone", undefined]);
	// With no place, or no list for the agent, nothing saved is judged.
	assert.equal(resolveRun(saved, "builder").model, "gpt-gone");
	assert.equal(runFor(saved, "builder", { lists: {} }, "hosted").model, "gpt-gone");
});

test("only the model saved for the agent that runs applies: another agent's is neither borrowed nor said to give way", () => {
	// Claude Code's `opus`: Windlass's critic keeps its default, and says nothing.
	const claude: RunContext = { account: { harness: "claude", machineModel: "opus" } };
	const critic = runFor(claude, "critic", hosted(), "hosted");
	assert.deepEqual([critic.agent, critic.model, critic.gaveWay], ["windlass", null, undefined]);
	// Windlass's model, with a repository on Claude Code and its own `opus`: the builder runs `opus`, and says nothing.
	const both: RunContext = {
		account: { model: "gpt-6-luna" },
		repository: { harness: "claude", machineModel: "opus" },
	};
	const builder = runFor(both, "builder", hosted(), "hosted");
	assert.deepEqual([builder.agent, builder.model, builder.gaveWay], ["claude", "opus", undefined]);
	// Windlass's saved Opus-class model does not reach Claude Code, OpenCode or Codex chosen for the item.
	const windlass: RunContext = { account: { model: "anthropic/claude-sonnet-4-5", effort: "high" } };
	for (const harness of ["claude", "opencode", "codex"] as const)
		assert.deepEqual(launched({ ...windlass, item: { harness } }), [harness, null, null], harness);
	// The planning model saved for Windlass does not reach another agent's planner; one chosen for the item does,
	// where the agent can name it, and is the launch's to judge.
	const planning: RunContext = {
		account: { harness: "opencode", machineModel: "openai/gpt-5.5", reviewModel: "anthropic/claude-sonnet-4-5" },
	};
	assert.deepEqual(launched(planning, "planner"), ["opencode", "openai/gpt-5.5", null]);
	const item = { harness: "opencode" as const, reviewModel: "anthropic/claude-gone" };
	assert.deepEqual(launched({ ...planning, item }, "planner"), ["opencode", "anthropic/claude-gone", null]);
	assert.deepEqual(
		launched({ ...planning, item: { harness: "codex", reviewModel: "anthropic/claude-gone" } }, "planner"),
		["codex", null, null],
	);
});

test("a saved model runs in another spelling only where it is paid as the person asked; a key's pick keeps its key", () => {
	const lists = (windlass: string[]): At["lists"] => ({ ...LISTS, windlass: listOf(windlass) });
	const key: RunContext = { account: { model: "openai/gpt-6-sol" } };
	// Listed as it was saved, it runs as saved: the key's spelling, on the key.
	assert.deepEqual(launched(key), ["windlass", "openai/gpt-6-sol", null]);
	assert.equal(runFor(key, "builder", hosted(), "hosted").payer, "key");
	// The key no longer lists it and the plan does: the same model on the plan, not the default.
	assert.deepEqual(launched(key, "builder", hosted({ lists: lists(["gpt-6-luna", "gpt-6-sol"]) })), [
		"windlass",
		"gpt-6-sol",
		null,
	]);
	// Written `OpenAI/…`, a key's pick finds its key.
	assert.deepEqual(launched({ account: { model: "OpenAI/gpt-6-sol" } }), ["windlass", "openai/gpt-6-sol", null]);
	// The plan's pick the plan no longer lists does not move to the key, which nobody chose: it gives way, and says so.
	const moved = runFor({ account: { model: "gpt-5.5" } }, "builder", hosted(), "hosted");
	assert.deepEqual([moved.model, moved.gaveWay], [null, { model: "gpt-5.5" }]);
	// Where only a key pays for the agent's default too, the key's spelling is how it was going to be paid anyway.
	const keyOnly = hosted({ lists: lists(["openai/gpt-6-sol", "openai/gpt-5.5"]), paidBy: () => "key openai" });
	assert.deepEqual(launched({ account: { model: "gpt-5.5" } }, "builder", keyOnly), [
		"windlass",
		"openai/gpt-5.5",
		null,
	]);
	// Nothing pays for the other spelling, or the place's rules are not known: only as saved.
	assert.deepEqual(launched(key, "builder", hosted({ lists: lists(["gpt-6-sol"]), paidBy: () => null })), [
		"windlass",
		null,
		null,
	]);
	assert.deepEqual(launched(key, "builder", { lists: lists(["gpt-6-sol"]) }), ["windlass", null, null]);
	// A Pay with choice the person saved decides the spelling, either way.
	assert.deepEqual(launched(key, "builder", hosted({ payWith: choice("windlass", "plan") })), [
		"windlass",
		"gpt-6-sol",
		null,
	]);
	assert.deepEqual(
		launched({ account: { model: "gpt-6-sol" } }, "builder", hosted({ payWith: choice("windlass", "key") })),
		["windlass", "openai/gpt-6-sol", null],
	);
});

test("an effort the person chose is kept; a saved model that does not take it gives way to one that does, and says why", () => {
	// The saved model takes no effort and the default does: the default runs at the chosen effort.
	const saved: RunContext = { account: { model: "gpt-6-luna" }, item: { harness: "windlass", effort: "high" } };
	const run = runFor(saved, "builder", hosted(), "hosted");
	assert.deepEqual([run.model, run.effort, run.gaveWay], [null, "high", { model: "gpt-6-luna", effort: "high" }]);
	assert.equal(
		gaveWayWords(run),
		"gpt-6-luna does not take the effort you chose (high), so Windlass runs its default model.",
	);
	// A saved model that takes it runs with it; a model the person chose too is kept with it, for the launch to judge.
	assert.deepEqual(launched({ account: { model: "gpt-6-sol" }, item: { harness: "windlass", effort: "high" } }), [
		"windlass",
		"gpt-6-sol",
		"high",
	]);
	assert.deepEqual(launched({ item: { harness: "windlass", model: "gpt-6-luna", effort: "high" } }), [
		"windlass",
		"gpt-6-luna",
		"high",
	]);
	// A saved effort the model that runs does not take goes, where the agent's list says what efforts its models take.
	assert.deepEqual(launched({ account: { harness: "claude", machineModel: "opus", machineEffort: "max" } }), [
		"claude",
		"opus",
		null,
	]);
});

test("a saved model gives way only to a model paid as it would have been; else it is kept, for the launch to refuse", () => {
	const opus: RunContext = { account: { harness: "opencode", machineModel: "anthropic/claude-opus-x" } };
	// Only a Google key: nothing would pay for Opus, and the default would be paid by another provider's key.
	const google = hosted({ paidBy: (_agent, model) => (model === null ? "key google" : null) });
	const kept = runFor(opus, "builder", google, "hosted");
	assert.deepEqual([kept.model, kept.gaveWay], ["anthropic/claude-opus-x", undefined]);
	// The Anthropic key pays for both: it gives way, and says so.
	const anthropic = hosted({ paidBy: () => "key anthropic" });
	const gave = runFor(opus, "builder", anthropic, "hosted");
	assert.deepEqual([gave.model, gave.gaveWay], [null, { model: "anthropic/claude-opus-x" }]);
	// A default that does not take the effort the person chose either: kept, and no line says what would run.
	const noEffort = hosted({ lists: { ...LISTS, windlass: listOf(["gpt-6-luna", "gpt-6-x"]) } });
	const chosen = runFor({ account: { model: "gpt-6-x" }, item: { effort: "high" } }, "builder", noEffort, "hosted");
	assert.deepEqual([chosen.model, chosen.effort, chosen.gaveWay], ["gpt-6-x", "high", undefined]);
});

test("another model of the family running is said; the effort is named as the cause under any spelling", () => {
	const family = runFor(
		{ account: { harness: "claude", machineModel: "claude-opus-4-1" } },
		"builder",
		hosted(),
		"hosted",
	);
	assert.deepEqual([family.model, family.gaveWay], ["opus", { model: "claude-opus-4-1" }]);
	assert.equal(gaveWayWords(family), "claude-opus-4-1 can't run on Claude Code here, so it runs opus.");
	// Listed only as the plan's `gpt-6-luna`, which takes no effort: the effort is why.
	const luna = runFor(
		{ account: { model: "openai/gpt-6-luna" }, item: { effort: "high" } },
		"builder",
		hosted(),
		"hosted",
	);
	assert.equal(
		gaveWayWords(luna),
		"openai/gpt-6-luna does not take the effort you chose (high), so Windlass runs its default model.",
	);
});

test("parts and repairs inherit their repository and keep agent-specific models separate", () => {
	const withSibling = { ...context, repositories: { sibling: { harness: "codex" as const } } };
	for (const role of ["part", "repair"] as const) {
		assert.equal(partRun(withSibling, {}, role).agent, "opencode");
		assert.equal(partRun(withSibling, { repo: "sibling" }, role).model, null);
		const explicit = partRun(withSibling, { agent: { harness: "claude", model: "opus", effort: "max" } }, role);
		assert.deepEqual(
			[explicit.agent, explicit.model, explicit.effort, explicit.sources.model],
			["claude", "opus", "max", "item"],
		);
	}
});

test("out of memory keeps the workspace until the owner approves the size and rate", async () => {
	const { createItem, currentKey, advance } = await import("../server/src/factory/blueprint.js");
	const item = createItem({
		id: "i_oom",
		mode: "single",
		reviewer: { off: "deployment" },
		place: { kind: "hosted" },
		budget: { tokens: 10000, hostedSeconds: 600 },
		task: { title: "Build", body: "Build the project", base: "main", acceptance: [] },
	});
	item.resolved = resolveRun({ repository: { hostedSize: "small" } }, "builder");
	const started = advance(item, { kind: "start", at: 1, by: "owner" }).item;
	const key = currentKey(started)!;
	const working = advance(started, { kind: "turn_started", at: 2, key }).item;
	const stopped = advance(working, {
		kind: "turn_ended",
		at: 3,
		key,
		changes: false,
		flags: [],
		report: null,
		verified: null,
		outcome: "error",
		spend: { tokens: 0, hostedSeconds: 1 },
		outOfMemory: { usedMiB: 1023, totalMiB: 1024, size: "small", larger: "standard" },
	});
	assert.match(stopped.item.question!.text, /1×.*not pushed/);
	assert.equal(stopped.item.resolved?.size, "small");
	assert.ok(!stopped.effects.some(e => e.kind === "fresh_sandbox"));
	const answer = advance(stopped.item, {
		kind: "answer",
		at: 4,
		by: "owner",
		choice: "larger_sandbox",
		question: stopped.item.question!.id,
	});
	assert.equal(answer.effects.find(e => e.kind === "fresh_sandbox")?.hostedSize, "standard");
});

test("a payer saved on an item is read and ignored: the place alone says where the credential comes from", () => {
	const on = (place: "hosted" | { machine: string }, payer: "key" | "machine" | "unconfirmed") =>
		resolveRun({ item: { place, harness: "codex", payer } }, "builder");
	for (const payer of ["key", "machine", "unconfirmed"] as const) {
		const machine = on({ machine: "mac" }, payer);
		assert.deepEqual([machine.payer, machine.sources.payer], ["machine", "deployment"]);
		const hosted = on("hosted", payer);
		assert.deepEqual([hosted.payer, hosted.sources.payer], ["key", "deployment"]);
	}
});

test("on a machine, a part is held to what pays there as the launch holds it: the machine, where its agent signs in", async () => {
	const { caseAt, MACHINE_ID } = await import("./resolver-differential/space.js");
	const { modelsAt, runnable } = await import("../server/src/factory/agent-models.js");
	const { shownPartRun } = await import("../server/src/factory/placement.js");
	// Nothing connected to the account: Claude Code is paid only by its own sign-in on the machine, and its `haiku`
	// is not in the machine's list.
	const digits = Array(16).fill(0);
	digits[6] = 2; // account agent: claude
	digits[8] = 2; // its own model: one no list has (`haiku`)
	const one = caseAt(digits);
	const there = modelsAt(one.sources, { machine: MACHINE_ID });
	const models = {
		windlass: runnable(there.windlass),
		machines: { [MACHINE_ID]: { claude: runnable(there.claude)! } },
		paying: one.account,
	};
	const task = { place: { prefer: MACHINE_ID, reason: "" } };
	const placed = shownPartRun(one.layers, task, models, "part", undefined, one.connections);
	assert.deepEqual([placed.agent, placed.model, placed.gaveWay], ["claude", null, { model: "haiku" }]);
	// Without the machine, what pays there is not judged: the saved model is kept, as the launch would not judge it either.
	const unknown = shownPartRun(one.layers, task, models, "part");
	assert.deepEqual([unknown.model, unknown.gaveWay], ["haiku", undefined]);
});

test("an item keeps only what the payer check reads of the account, so a check or a sighting rewrites nothing", async () => {
	const { caseAt } = await import("./resolver-differential/space.js");
	const { keptWindlassLists } = await import("../server/src/factory/placement.js");
	const digits = Array(16).fill(0);
	digits[0] = 6; // an OpenAI and an Anthropic key
	digits[1] = 5; // the ChatGPT plan
	const { account } = caseAt(digits);
	const kept = keptWindlassLists(undefined, {}, account)!.paying!;
	assert.deepEqual(
		kept.keys.map(k => [k.last4, k.addedAt]),
		account.keys.map(() => ["", 0]),
	);
	assert.deepEqual(
		kept.plans.map(p => [p.account, p.windows, p.healthAt]),
		account.plans.map(() => [null, [], null]),
	);
	const later = {
		...account,
		keys: account.keys.map(k => ({ ...k, checkedAt: 99 })),
		plans: account.plans.map(p => ({ ...p, healthAt: 99 })),
	};
	const again = keptWindlassLists({ paying: kept }, {}, later);
	assert.equal(again?.paying, kept, "a later check or sighting rewrote the item");
});
