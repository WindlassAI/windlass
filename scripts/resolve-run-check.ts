// decideRun's rules (the vault's "Run rules - decideRun"), on an account with the ChatGPT plan and an OpenAI and an
// Anthropic key, on Hosted, each agent's list as `modelsAt` gives it, and what pays judged by `whatPays`.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelProvider, PayWithChoice, PlanProvider } from "../server/src/contract.js";
import type { PlaceList } from "../server/src/factory/agent-models.js";
import {
	type Decision,
	type ResolvedRun,
	type RunAccount,
	type RunAsk,
	type RunContext,
	type RunRole,
	asShown,
	decideRun,
	gaveWayWords,
	isRefused,
} from "../server/src/factory/decide-run.js";
import { partRunAt } from "../server/src/factory/placement.js";
import type { PayingAccount } from "../server/src/paying.js";

const listOf = (ids: string[], efforts: Record<string, string[]> = {}): PlaceList => ({
	defaultModel: ids[0]!,
	models: ids.map(id => ({ id, efforts: efforts[id] ?? [] })),
});
const LISTS = {
	windlass: listOf(["gpt-6-sol", "gpt-6-luna", "openai/gpt-6-sol", "openai/gpt-5.5", "anthropic/claude-sonnet-4-5"], {
		"gpt-6-sol": ["low", "high"],
		"anthropic/claude-sonnet-4-5": ["low", "high"],
	}),
	claude: listOf(["default", "sonnet", "opus"], { opus: ["low", "high"] }),
	codex: listOf(["default", "gpt-6-sol", "gpt-5.5"]),
	opencode: listOf(["default", "openai/gpt-5.5", "anthropic/claude-sonnet-4-5"]),
};
const KEY_MODELS: Partial<Record<ModelProvider, string[]>> = {
	openai: ["gpt-6-sol", "gpt-5.5"],
	anthropic: ["claude-sonnet-4-5", "claude-opus-4-1"],
};
function paying(
	keys: ModelProvider[],
	plans: PlanProvider[],
	{ payWith = [], health = "ok" }: { payWith?: PayWithChoice[]; health?: "ok" | "invalid" } = {},
): PayingAccount {
	return {
		keys: keys.map(provider => ({
			provider,
			ok: true,
			last4: "",
			addedAt: 0,
			checkedAt: 1,
			models: KEY_MODELS[provider] ?? [],
		})),
		plans: plans.map(provider => ({
			provider,
			account: null,
			addedAt: 0,
			checkedAt: 1,
			ok: true,
			health,
			limitedUntil: null,
			resetKnown: false,
			windows: [],
			healthAt: null,
			models: provider === "openai" ? ["gpt-6-sol", "gpt-6-luna"] : ["sonnet", "opus"],
		})),
		plansAllowed: true,
		payWith,
		machinesOffered: true,
	};
}
const accountOf = (pays: PayingAccount | null): RunAccount => ({ paying: pays, machines: [], models: () => LISTS });
const ALL = accountOf(paying(["openai", "anthropic"], ["openai"]));
const choice = (payWith: PayWithChoice["payWith"], keyIfStopped = false): PayWithChoice[] => [
	{ harness: "windlass", payWith, whenLimited: null, keyIfStopped, updatedAt: 1 },
];

const decide = (context: RunContext, role: RunRole = "builder", ask: RunAsk = {}, account = ALL) =>
	decideRun(account, context, role, { place: "hosted", ...ask });
function ran(decision: Decision): ResolvedRun {
	assert.ok(!isRefused(decision), JSON.stringify(decision));
	return decision;
}
const runs = (decision: Decision) => {
	const run = ran(decision);
	return [run.agent, run.model, run.effort, run.payer];
};
function refused(decision: Decision, code: string, words: RegExp) {
	assert.ok(isRefused(decision), JSON.stringify(decision));
	assert.equal(decision.code, code);
	assert.match(decision.refused, words);
}

test("each field has its own precedence and source: item > repository > account > deployment", () => {
	const context: RunContext = {
		deployment: { model: "openai/gpt-6-sol", hostedSize: "small" },
		account: {
			place: "hosted",
			placeFallback: "hosted",
			harness: "claude",
			model: "anthropic/sonnet",
			effort: "low",
			hostedSize: "large",
		},
		repository: { model: "anthropic/opus", effort: "high" },
		item: { hostedSize: "small" },
	};
	const run = ran(decideRun(ALL, context, "builder"));
	assert.deepEqual(
		[run.place, run.fallback, run.agent, run.model, run.effort, run.size, run.payer],
		["hosted", "hosted", "claude", "opus", "high", "small", "key anthropic"],
	);
	assert.deepEqual(run.sources, {
		place: "account",
		fallback: "account",
		agent: "account",
		model: "repository",
		effort: "repository",
		size: "item",
	});
	// Nothing saved: the default agent on its default at the place, paid by the plan.
	assert.deepEqual(runs(decide({})), ["windlass", "gpt-6-sol", null, "plan openai"]);
});

test("planner, reviewer and critic run the nearest planning model with its effort; the other roles the model", () => {
	const layers: RunContext = {
		account: {
			model: "openai/gpt-6-sol",
			effort: "low",
			reviewModel: "anthropic/claude-sonnet-4-5",
			reviewEffort: "high",
		},
		repository: { effort: "medium" },
	};
	for (const role of ["planner", "reviewer", "critic"] as const) {
		const run = ran(decide(layers, role));
		assert.deepEqual(
			[run.model, run.effort, run.payer, run.sources.model, run.sources.effort],
			["anthropic/claude-sonnet-4-5", "high", "key anthropic", "account", "account"],
			role,
		);
		// A nearer planning model wins; with none saved, the model.
		const nearer = { ...layers, repository: { reviewModel: "openai/gpt-6-sol" } };
		assert.equal(ran(decide(nearer, role)).model, "gpt-6-sol", role);
		assert.equal(ran(decide({ account: { model: "openai/gpt-6-luna" } }, role)).model, "gpt-6-luna", role);
	}
	for (const role of ["builder", "session", "part", "repair", "setup"] as const)
		assert.deepEqual(runs(decide(layers, role)), ["windlass", "gpt-6-sol", "low", "plan openai"], role);
});

test("the model picks the agent, Windlass first; a saved agent is kept, except by setup and the critic", () => {
	// Windlass runs the ChatGPT plan's model; only Claude Code runs `opus`.
	assert.equal(ran(decide({ account: { model: "openai/gpt-6-sol" } })).agent, "windlass");
	assert.deepEqual(runs(decide({ account: { model: "anthropic/opus" } })), ["claude", "opus", null, "key anthropic"]);
	// A saved agent runs, on its own spelling of the model.
	assert.deepEqual(runs(decide({ account: { harness: "codex", model: "openai/gpt-5.5" } })), [
		"codex",
		"gpt-5.5",
		null,
		"key openai",
	]);
	// Setup runs what the connections pay for, never the saved agent.
	const claude: RunContext = { account: { harness: "claude" } };
	const setup = ran(decide(claude, "setup"));
	assert.deepEqual([setup.agent, setup.payer], ["windlass", "plan openai"]);
	// The critic runs Windlass where something pays for it, whatever builds; else the builder's agent.
	assert.equal(ran(decide(claude, "critic", { agent: "claude" })).agent, "windlass");
	const keysOnly = accountOf(paying(["anthropic"], []));
	assert.equal(ran(decide({}, "critic", { agent: "claude" }, keysOnly)).agent, "claude");
});

test("what pays follows Pay with, and spelling follows what pays: a plan's model never moves to a key by itself", () => {
	const sol: RunContext = { account: { model: "openai/gpt-6-sol" } };
	// No choice saved: the plan that offers it pays, in the plan's spelling.
	assert.deepEqual(runs(decide(sol)), ["windlass", "gpt-6-sol", null, "plan openai"]);
	// Key only: the key's spelling, on the key.
	const keyOnly = accountOf(paying(["openai"], ["openai"], { payWith: choice("key") }));
	assert.deepEqual(runs(decide(sol, "builder", {}, keyOnly)), ["windlass", "openai/gpt-6-sol", null, "key openai"]);
	// A plan that stopped, with no choice saved: refused, saying what to change; the key pays only once Pay with says so.
	const stopped = accountOf(paying(["openai"], ["openai"], { health: "invalid" }));
	for (const context of [{}, sol, { account: { ...sol.account, harness: "codex" as const } }])
		refused(decide(context, "builder", {}, stopped), "nothing_pays", /ChatGPT plan stopped working.*Reconnect/);
	// The default saved is the same as nothing saved (decision A): refused.
	const savedDefault = accountOf(
		paying(["openai"], ["openai"], { health: "invalid", payWith: choice("plan-then-key") }),
	);
	refused(decide(sol, "builder", {}, savedDefault), "nothing_pays", /ChatGPT plan stopped working.*Reconnect/);
	// "If the plan stops, let my key pay" ticked: the key stands in.
	const thenKey = accountOf(
		paying(["openai"], ["openai"], { health: "invalid", payWith: choice("plan-then-key", true) }),
	);
	assert.deepEqual(runs(decide(sol, "builder", {}, thenKey)), ["windlass", "openai/gpt-6-sol", null, "key openai"]);
	// Nothing the account linked pays for the agent: refused, naming what to link.
	const google = accountOf(paying(["google"], []));
	refused(decide({ account: { harness: "claude" } }, "builder", {}, google), "nothing_pays", /Anthropic key/);
});

test("a saved model the agent can't run gives way to a default paid the same way, and says so; a chosen one is refused", () => {
	// Claude Code runs the family of a full id its list lacks, and says so.
	const family = ran(decide({ account: { harness: "claude", model: "anthropic/claude-opus-4-1" } }));
	assert.deepEqual([family.model, family.gaveWay], ["opus", { model: "anthropic/claude-opus-4-1" }]);
	assert.equal(
		gaveWayWords(family),
		"anthropic/claude-opus-4-1 can't run on Claude Code here, so it runs opus, paid the same way.",
	);
	assert.equal(gaveWayWords(ran(decide({ account: { model: "openai/gpt-6-sol" } }))), null);
	// The Anthropic key alone pays for OpenCode's default as for the saved Opus: it gives way.
	const anthropic = accountOf(paying(["anthropic"], []));
	const opus: RunContext = { account: { harness: "opencode", model: "anthropic/claude-opus-4-1" } };
	const gave = ran(decide(opus, "builder", {}, anthropic));
	assert.deepEqual([gave.model, gave.payer, gave.gaveWay], [null, "key anthropic", { model: opus.account!.model }]);
	// The same model chosen on the item never gives way.
	refused(decide({ item: opus.account }, "builder", {}, anthropic), "bad_model", /isn't offered to OpenCode/);
	refused(decide({ item: { model: "openai/gpt-gone" } }), "bad_model", /gpt-gone/);
});

test("the effort goes with its model: dropped where that model does not take it or gives way; a chosen one refused", () => {
	// Saved beside a model that takes it: kept. Beside one that does not: dropped.
	assert.equal(ran(decide({ account: { model: "openai/gpt-6-sol", effort: "high" } })).effort, "high");
	const luna = ran(decide({ account: { model: "openai/gpt-6-luna", effort: "high" } }));
	assert.deepEqual([luna.model, luna.effort, luna.sources.effort], ["gpt-6-luna", null, "deployment"]);
	assert.equal(ran(decide({ account: { harness: "claude", model: "anthropic/opus", effort: "max" } })).effort, null);
	// Dropped with a model that gives way.
	const anthropic = accountOf(paying(["anthropic"], []));
	const opus = { harness: "opencode" as const, model: "anthropic/claude-opus-4-1", effort: "high" };
	assert.equal(ran(decide({ account: opus }, "builder", {}, anthropic)).effort, null);
	// Chosen for the item, an effort the model does not take is refused.
	refused(decide({ item: { harness: "claude", model: "anthropic/opus", effort: "max" } }), "bad_effort", /max/);
	refused(decide({ item: { model: "openai/gpt-6-luna", effort: "high" } }), "bad_effort", /doesn't take the effort/);
});

test("parts and repairs take their own repository's settings and their own agent, model and effort", () => {
	const context: RunContext = {
		account: { model: "openai/gpt-6-sol" },
		repository: { harness: "codex" },
		repositories: { sibling: { harness: "claude", model: "anthropic/sonnet" } },
	};
	for (const role of ["part", "repair"] as const) {
		const at = (task: Parameters<typeof partRunAt>[2]) => partRunAt(ALL, context, task, role, "hosted");
		assert.deepEqual([at({}).agent, at({}).model], ["codex", "gpt-6-sol"], role);
		assert.deepEqual([at({ repo: "sibling" }).agent, at({ repo: "sibling" }).model], ["claude", "sonnet"], role);
		const own = at({ agent: { harness: "claude", model: "opus", effort: "high" } });
		assert.deepEqual([own.agent, own.model, own.effort, own.sources.model], ["claude", "opus", "high", "item"], role);
	}
});

test("on a machine, its agent's own sign-in pays, and a saved model it doesn't list gives way to its default there", async () => {
	const { caseAt, MACHINE_ID } = await import("./resolver-differential/space.js");
	const { modelsAt } = await import("../server/src/factory/agent-models.js");
	// Nothing connected to the account; each agent signed in on the machine.
	const one = caseAt(Array(16).fill(0));
	const account: RunAccount = { paying: one.account, machines: one.machines, models: p => modelsAt(one.sources, p) };
	const place = { machine: MACHINE_ID };
	const haiku: RunContext = { account: { harness: "claude", model: "anthropic/haiku" } };
	const run = ran(decideRun(account, haiku, "builder", { place }));
	assert.deepEqual(
		[run.agent, run.model, run.payer, run.gaveWay],
		["claude", null, "machine", { model: "anthropic/haiku" }],
	);
	// Chosen on the item, it is refused.
	refused(decideRun(account, { item: haiku.account }, "builder", { place }), "bad_model", /haiku/);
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
	item.resolved = asShown(decideRun(accountOf(null), { repository: { hostedSize: "small" } }, "builder"));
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

test("Windlass's plan models are judged against Windlass's own list, not the plan's checked catalog", () => {
	// The ChatGPT plan's catalog lacks gpt-6-luna, but Windlass lists it from the plan: the plan pays, never the key.
	const pays = paying(["openai"], ["openai"]);
	pays.plans[0]!.models = ["gpt-6-sol"];
	const run = ran(decide({ account: { model: "openai/gpt-6-luna" } }, "builder", {}, accountOf(pays)));
	assert.deepEqual([run.agent, run.model, run.payer], ["windlass", "gpt-6-luna", "plan openai"]);
});

test("a list not known offers nothing it doesn't name on Hosted; a machine's catalog still being read runs the model as saved", async () => {
	// OpenCode with no list on Hosted: a saved model gives way to its default only where that is paid the same way.
	const unlisted = (pays: PayingAccount): RunAccount => ({ paying: pays, machines: [], models: () => ({}) });
	const gone: RunContext = { repository: { harness: "opencode", model: "openai/gpt-gone" } };
	const gave = ran(decide(gone, "builder", {}, unlisted(paying(["openai"], []))));
	assert.deepEqual([gave.model, gave.payer, gave.gaveWay], [null, "key openai", { model: "openai/gpt-gone" }]);
	assert.equal(
		gaveWayWords(gave),
		"openai/gpt-gone can't run on OpenCode here, so it runs its default model, paid the same way.",
	);
	// Its default on the OpenAI key, the saved model on the Anthropic one: refused, saying why.
	const claude: RunContext = { repository: { harness: "opencode", model: "anthropic/claude-gone" } };
	const both = unlisted(paying(["openai", "anthropic"], []));
	refused(decide(claude, "builder", {}, both), "bad_model", /isn't offered to OpenCode on Hosted.*isn't paid the way/);
	refused(decide({ item: gone.repository }, "builder", {}, both), "bad_model", /gpt-gone isn't offered to OpenCode/);
	// A machine's catalog not read yet: the model runs as saved, and the launch holds it to the catalog once read.
	const { caseAt, MACHINE_ID } = await import("./resolver-differential/space.js");
	const { modelsAt } = await import("../server/src/factory/agent-models.js");
	const one = caseAt(Array(16).fill(0));
	const reading: RunAccount = {
		paying: one.account,
		machines: one.machines,
		models: p => {
			const { claude: _unread, ...rest } = modelsAt(one.sources, p);
			return rest;
		},
	};
	const haiku: RunContext = { account: { harness: "claude", model: "anthropic/haiku" } };
	const run = ran(decideRun(reading, haiku, "builder", { place: { machine: MACHINE_ID } }));
	assert.deepEqual([run.agent, run.model, run.payer, run.gaveWay], ["claude", "haiku", "machine", undefined]);
});
