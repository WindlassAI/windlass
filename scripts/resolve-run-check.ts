import assert from "node:assert/strict";
import { test } from "node:test";
import {
	filedChoice,
	hostedAgentLists,
	movesToPlan,
	partRun,
	resolveRun,
	runFor,
	type PlaceList,
	type RunContext,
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
		machineProfile: "docker-hardened",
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
		profile: "docker-hardened",
		size: "small",
		payer: "machine",
		sources: {
			place: "account",
			fallback: "account",
			agent: "repository",
			model: "repository",
			effort: "repository",
			profile: "repository",
			size: "item",
			payer: "deployment",
		},
	});
	assert.equal(resolveRun({ deployment: context.deployment }, "planner").model, "deployment-model");
});

test("the plan's critic, the summary and setup use the Windlass model", () => {
	for (const role of ["critic", "summary", "setup", "environment"] as const) {
		const { agent, model, effort, sources } = resolveRun(context, role);
		assert.equal(agent, "windlass");
		assert.equal(model, "windlass-model");
		assert.equal(effort, "low");
		assert.equal(sources.model, "account");
	}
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
	for (const role of ["planner", "reviewer", "critic", "summary"] as const) {
		const run = resolveRun(layers, role);
		assert.deepEqual(
			[run.model, run.effort, run.sources.model, run.sources.effort, run.payer, run.sources.payer],
			["anthropic/claude-opus", "medium", "account", "repository", "key", "account"],
		);
		const filed = filedChoice(layers, "chosen", null);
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

// One saved model, whichever agent runs: the lists of an account with the ChatGPT plan and an OpenAI and an Anthropic key.
const efforts = ["low", "high"];
const plan: PlaceList = {
	defaultModel: "gpt-6-sol",
	models: ["gpt-6-sol", "gpt-6-luna", "openai/gpt-6-sol", "openai/gpt-5.5", "anthropic/claude-sonnet-4-5"].map(id => ({
		id,
		efforts,
	})),
};
const hosted: PlaceList = {
	...plan,
	agents: hostedAgentLists([
		{ provider: "openai", checkedAt: 1, models: ["gpt-6-sol", "gpt-5.5"] },
		{ provider: "anthropic", checkedAt: 1, models: ["claude-sonnet-4-5"] },
	]),
};
const at = (layers: RunContext, role: Parameters<typeof runFor>[1], list = hosted) => {
	const run = runFor(layers, role, list, "hosted");
	return [run.agent, run.model, run.effort];
};

test("an old row's two models are each its agent's; Windlass's roles run the other agent's where Windlass can", () => {
	const old: RunContext = { account: { harness: "claude", machineModel: "opus", model: "gpt-6-sol" } };
	assert.deepEqual(at(old, "builder", plan), ["claude", "opus", null]);
	for (const role of ["critic", "summary", "setup", "environment"] as const)
		assert.deepEqual(at(old, role), ["windlass", "gpt-6-sol", null], role);
	// Only Codex's model saved: Windlass's roles run it, the plan's spelling first, the key's where only the key lists it.
	assert.deepEqual(at({ account: { harness: "codex", machineModel: "gpt-6-sol" } }, "critic"), [
		"windlass",
		"gpt-6-sol",
		null,
	]);
	assert.deepEqual(at({ account: { harness: "codex", machineModel: "gpt-5.5" } }, "critic"), [
		"windlass",
		"openai/gpt-5.5",
		null,
	]);
	// A model Windlass cannot name (Claude Code's family alias) leaves Windlass on its default; no list judges nothing.
	assert.deepEqual(at({ account: { harness: "claude", machineModel: "opus" } }, "critic"), ["windlass", null, null]);
	assert.equal(resolveRun({ account: { harness: "codex", machineModel: "gpt-6-sol" } }, "critic").model, null);
});

test("another agent runs the one saved model in its own spelling where its list at the place has it", () => {
	// Windlass's key pick, then Claude Code chosen for the item: the family's current model, as a key's catalog lists it.
	const saved: RunContext = { account: { model: "anthropic/claude-sonnet-4-5", effort: "high" } };
	assert.deepEqual(at({ ...saved, item: { harness: "claude" } }, "builder"), ["claude", "sonnet", null]);
	assert.deepEqual(at({ ...saved, item: { harness: "opencode" } }, "builder"), [
		"opencode",
		"anthropic/claude-sonnet-4-5",
		null,
	]);
	// The plan's model on an account without the plan for that agent is not run on a key instead; Codex cannot name Claude's.
	assert.deepEqual(at({ account: { model: "gpt-6-sol" }, item: { harness: "codex" } }, "builder"), [
		"codex",
		null,
		null,
	]);
	assert.deepEqual(at({ ...saved, item: { harness: "codex" } }, "builder"), ["codex", null, null]);
	// A new row keeps the one id in `model` beside its agent, and reads the same.
	assert.deepEqual(at({ account: { harness: "claude", model: "anthropic/sonnet" } }, "builder"), [
		"claude",
		"sonnet",
		null,
	]);
	// Its own saved model that the place's list does not have gives way to the default; on a machine it goes as saved.
	const gone: RunContext = { account: { harness: "codex", machineModel: "gpt-gone", machineEffort: "high" } };
	assert.deepEqual(at(gone, "builder"), ["codex", null, null]);
	assert.deepEqual(at(gone, "builder", plan), ["codex", "gpt-gone", "high"]);
});

test("the planning model serves any agent's planner and reviewer that can run it; the builder keeps its own", () => {
	const layers: RunContext = {
		account: { harness: "opencode", machineModel: "openai/gpt-5.5", reviewModel: "anthropic/claude-sonnet-4-5" },
	};
	for (const role of ["planner", "reviewer"] as const)
		assert.deepEqual(at(layers, role), ["opencode", "anthropic/claude-sonnet-4-5", null], role);
	assert.deepEqual(at(layers, "builder"), ["opencode", "openai/gpt-5.5", null]);
	// Codex cannot name it: its planner keeps the model it builds with.
	const codex: RunContext = { account: { ...layers.account, harness: "codex", machineModel: "gpt-5.5" } };
	assert.deepEqual(at(codex, "planner"), ["codex", "gpt-5.5", null]);
});

test("a choice made when filing is kept as the one saved id under its agent, and judged, not held to the list", () => {
	const filed = filedChoice({ account: { harness: "codex" } }, "gpt-gone", "max");
	assert.deepEqual(filed, { harness: "codex", model: "openai/gpt-gone", effort: "max" });
	assert.deepEqual(at({ account: { harness: "codex" }, item: filed }, "builder"), ["codex", "gpt-gone", "max"]);
	assert.deepEqual(filedChoice({}, "openai/gpt-5.5", null), {
		harness: "windlass",
		model: "openai/gpt-5.5",
		effort: null,
	});
	// What is not an id is kept as given, for launch to refuse in words.
	assert.equal(filedChoice({ account: { harness: "opencode" } }, "big pickle", null).model, "big pickle");
});

test("Windlass's key pick stays on the key though the plan lists the model, and is found as one that will move", () => {
	const both: RunContext = { account: { model: "openai/gpt-6-sol" }, repository: { reviewModel: "gpt-6-luna" } };
	assert.deepEqual(at(both, "builder"), ["windlass", "openai/gpt-6-sol", null]);
	assert.equal(runFor(both, "builder", hosted, "hosted").payer, "key");
	assert.deepEqual(movesToPlan(both, hosted), ["openai/gpt-6-sol"]);
	// The key no longer lists it: the same model on the plan, not the default. Nothing moves then.
	const planOnly = { ...plan, models: plan.models.filter(m => !m.id.includes("/")) };
	assert.deepEqual(at(both, "builder", planOnly), ["windlass", "gpt-6-sol", null]);
	assert.deepEqual(movesToPlan(both, planOnly), []);
	// The key alone lists it, or a plan's model or another provider's is saved: nothing moves.
	const keyOnly = { ...plan, models: plan.models.filter(m => m.id.includes("/")) };
	assert.deepEqual(movesToPlan(both, keyOnly), []);
	assert.deepEqual(
		movesToPlan({ account: { model: "gpt-6-sol", reviewModel: "anthropic/claude-sonnet-4-5" } }, hosted),
		[],
	);
	assert.deepEqual(movesToPlan(both, { ...hosted, standIn: true }), []);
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
