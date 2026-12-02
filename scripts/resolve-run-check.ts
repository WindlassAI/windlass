// decideRun's rules (the vault's "Run rules - decideRun"), on an account with the ChatGPT plan and an OpenAI and an
// Anthropic key, on Hosted, each agent's list as `modelsAt` gives it, and what pays judged by `whatPays`.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { DefaultPlace, ModelProvider, PayWithChoice, PlanProvider } from "../server/src/contract.js";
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
	assert.deepEqual(runs(decide({ account: { harness: "codex", model: "openai/gpt-6-sol" } })), [
		"codex",
		"gpt-6-sol",
		null,
		"plan openai",
	]);
	// A model the working plan doesn't list, which Codex names the same way on plan and key: refused, not put on the
	// key; under "Key only" the key pays.
	const codex = { account: { harness: "codex" as const, model: "openai/gpt-5.5" } };
	refused(decide(codex), "bad_model", /^GPT-5\.5 isn't offered to Codex on Hosted.*Pick another model\.$/);
	const codexKey = accountOf(
		paying(["openai", "anthropic"], ["openai"], {
			payWith: [{ harness: "codex", payWith: "key", whenLimited: null, keyIfStopped: false, updatedAt: 1 }],
		}),
	);
	assert.deepEqual(runs(decide(codex, "builder", {}, codexKey)), ["codex", "gpt-5.5", null, "key openai"]);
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

test("no substitution: a saved or chosen model the agent can't run is refused, saying to pick another", () => {
	// Claude Code runs a full id only where its list names it: `opus` never stands in for a saved Opus, whatever version.
	for (const model of ["anthropic/claude-opus-5-5", "anthropic/claude-opus-4-1"])
		refused(
			decide({ account: { harness: "claude", model } }),
			"bad_model",
			/^Claude Opus (4\.1|5\.5) isn't offered to Claude Code on Hosted.*Pick another model\.$/,
		);
	// Its own id runs.
	assert.equal(ran(decide({ account: { harness: "claude", model: "anthropic/opus" } })).model, "opus");
	// OpenCode doesn't list the saved Opus: refused, though the Anthropic key would pay for its default.
	const anthropic = accountOf(paying(["anthropic"], []));
	const opus: RunContext = { account: { harness: "opencode", model: "anthropic/claude-opus-4-1" } };
	for (const context of [opus, { item: opus.account }])
		refused(decide(context, "builder", {}, anthropic), "bad_model", /isn't offered to OpenCode.*Pick another model/);
	// A Claude plan alone, no key: a full id its list doesn't name isn't offered, whichever agent would run it.
	const claudePlan = accountOf(paying([], ["anthropic"]));
	refused(
		decide({ account: { model: "anthropic/claude-sonnet-5-5" } }, "builder", {}, claudePlan),
		"bad_model",
		/^Claude Sonnet 5\.5 isn't offered on Hosted.*Pick another model\.$/,
	);
	refused(decide({ item: { model: "openai/gpt-gone" } }), "bad_model", /GPT-Gone.*Pick another model/);
	refused(decide({ account: { model: "openai/gpt-gone" } }), "bad_model", /GPT-Gone.*Pick another model/);
});

test("an agent chosen nearer than the model runs its own default over an inherited model it can't run (5b)", () => {
	// The account saves an OpenAI model with its effort; a session or item names Claude Code: Claude Code's default runs,
	// and the effort saved beside the OpenAI model goes with it.
	const saved = { model: "openai/gpt-6-sol", effort: "high" };
	for (const context of [
		{ account: saved, item: { harness: "claude" as const } },
		{ account: saved, repository: { harness: "claude" as const } },
	]) {
		const run = ran(decide(context));
		assert.deepEqual([run.agent, run.model, run.effort], ["claude", null, null]);
		assert.equal(run.sources.model, "deployment");
	}
	// Named through the ask (a session's agent), the same.
	assert.equal(ran(decide({ account: saved }, "session", { agent: "claude" })).agent, "claude");
	// An effort chosen beside the agent stays, and is judged against the default it now runs.
	refused(
		decide({ account: saved, item: { harness: "claude", effort: "max" } }),
		"bad_effort",
		/default model doesn't take max effort/,
	);
	// An inherited model nothing pays for on the chosen agent ("Plan only" and a key-only model) gives way the same way
	// where the agent's own default is paid; with nothing paying for the default either, the model's refusal stands.
	const planOnly = accountOf(
		paying(["openai", "anthropic"], ["openai"], {
			payWith: [{ harness: "codex", payWith: "plan", whenLimited: null, keyIfStopped: false, updatedAt: 1 }],
		}),
	);
	const unpaid = ran(
		decide({ account: { model: "anthropic/claude-sonnet-4-5" }, item: { harness: "codex" } }, "builder", {}, planOnly),
	);
	assert.deepEqual([unpaid.agent, unpaid.model, unpaid.payer], ["codex", null, "plan openai"]);
	const nothing = accountOf(
		paying([], [], {
			payWith: [{ harness: "codex", payWith: "plan", whenLimited: null, keyIfStopped: false, updatedAt: 1 }],
		}),
	);
	refused(
		decide({ account: { model: "anthropic/claude-sonnet-4-5" }, item: { harness: "codex" } }, "builder", {}, nothing),
		"nothing_pays",
		/./,
	);
	// The model chosen on the agent's own layer, or nearer, is still refused: no substitution (rule 5).
	refused(decide({ item: { harness: "claude", model: "openai/gpt-6-sol" } }), "bad_model", /Claude Code/);
	refused(
		decide({ account: { harness: "claude" }, repository: { model: "openai/gpt-6-sol" } }),
		"bad_model",
		/Claude Code/,
	);
});

test("the effort goes with its model, and an effort the model does not take is refused, saved or chosen", () => {
	assert.equal(ran(decide({ account: { model: "openai/gpt-6-sol", effort: "high" } })).effort, "high");
	refused(
		decide({ account: { model: "openai/gpt-6-luna", effort: "high" } }),
		"bad_effort",
		/doesn't take high effort/,
	);
	refused(decide({ account: { harness: "claude", model: "anthropic/opus", effort: "max" } }), "bad_effort", /max/);
	refused(decide({ item: { harness: "claude", model: "anthropic/opus", effort: "max" } }), "bad_effort", /max/);
	refused(decide({ item: { model: "openai/gpt-6-luna", effort: "high" } }), "bad_effort", /doesn't take high effort/);
});

test('"Plan only" never lets a key pay, and "Key only" never a plan, whatever the model\'s vendor', () => {
	// Windlass has no Anthropic plan: under "Plan only" a Claude model is refused, not put on the Anthropic key.
	const planOnly = accountOf(paying(["openai", "anthropic"], ["openai"], { payWith: choice("plan") }));
	const sonnet: RunContext = { account: { harness: "windlass", model: "anthropic/claude-sonnet-4-5" } };
	refused(decide(sonnet, "builder", {}, planOnly), "nothing_pays", /./);
	assert.deepEqual(runs(decide({}, "builder", {}, planOnly)), ["windlass", "gpt-6-sol", null, "plan openai"]);
	const keyOnly = accountOf(paying(["openai"], ["openai"], { payWith: choice("key") }));
	assert.equal(ran(decide({}, "builder", {}, keyOnly)).payer, "key openai");
});

test("a refusal held to one payer names the payer missing, not a Pay with choice the person never saved", async () => {
	const { caseAt } = await import("./resolver-differential/space.js");
	const { modelsAt } = await import("../server/src/factory/agent-models.js");
	// An Anthropic key whose check failed and the ChatGPT plan, limited; a Claude model saved, no Pay with saved.
	const digits = Array(16).fill(0);
	[digits[0], digits[1]] = [5, 6];
	const one = caseAt(digits);
	const account: RunAccount = { paying: one.account, machines: [], models: p => modelsAt(one.sources, p) };
	const sonnet: RunContext = { repository: { model: "anthropic/claude-sonnet-5-5" } };
	for (const role of ["setup", "builder"] as const) {
		const decision = decideRun(account, sonnet, role, { place: "hosted" });
		refused(decision, "nothing_pays", /No working Anthropic key is linked for Claude Sonnet 5\.5/);
		assert.doesNotMatch((decision as { refused: string }).refused, /is set to pay with|OpenAI key/);
	}
});

test("held to the key, Windlass on a Claude model names the Anthropic key, and a vendor takes its article", async () => {
	const { whatPays } = await import("../server/src/paying.js");
	const { withArticle } = await import("../server/src/pay-with.js");
	const { caseAt } = await import("./resolver-differential/space.js");
	// The ChatGPT plan alone, on the launch check's Hosted.
	const digits = Array(16).fill(0);
	digits[1] = 5;
	const paid = whatPays(caseAt(digits).account, {
		agent: "windlass",
		place: { kind: "hosted" },
		model: "anthropic/claude-sonnet-5-5",
		via: "key",
	});
	assert.ok("refused" in paid, JSON.stringify(paid));
	assert.match(paid.refused, /Anthropic key/);
	assert.doesNotMatch(paid.refused, /OpenAI key/);
	assert.deepEqual(["OpenAI", "Anthropic", "Google", "OpenRouter"].map(withArticle), [
		"an OpenAI",
		"an Anthropic",
		"a Google",
		"an OpenRouter",
	]);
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

test("on a machine, its agent's own sign-in pays, and a saved model it doesn't list is refused there", async () => {
	const { caseAt, MACHINE_ID } = await import("./resolver-differential/space.js");
	const { modelsAt } = await import("../server/src/factory/agent-models.js");
	// Nothing connected to the account; each agent signed in on the machine.
	const one = caseAt(Array(16).fill(0));
	const account: RunAccount = { paying: one.account, machines: one.machines, models: p => modelsAt(one.sources, p) };
	const place = { machine: MACHINE_ID };
	const haiku: RunContext = { account: { harness: "claude", model: "anthropic/haiku" } };
	assert.deepEqual(runs(decideRun(account, { account: { harness: "claude" } }, "builder", { place })), [
		"claude",
		null,
		null,
		"machine",
	]);
	for (const context of [haiku, { item: haiku.account }])
		refused(decideRun(account, context, "builder", { place }), "bad_model", /Haiku.*Pick another model/);
});

test("a plan's list binds what the plan or a key pays, never the agent's own sign-in on a machine", async () => {
	const { caseAt, MACHINE_ID } = await import("./resolver-differential/space.js");
	const { modelsAt, runnable } = await import("../server/src/factory/agent-models.js");
	const place = { machine: MACHINE_ID };
	const haiku: RunContext = { item: { harness: "claude", model: "anthropic/haiku" } };
	// The differential's case 3351 of its extra walk: a Claude plan listing sonnet and opus, Claude Code signed in on
	// the machine, its list not read yet; haiku chosen. The machine's sign-in pays.
	const reading = caseAt([2, 1, 1, 5, 3, 2, 1, 1, 2, 0, 0, 0, 2, 2, 0, 1, 2, 0, 1, 0]);
	const machines = reading.machines.map(m => ({ ...m, status: "online" as const }));
	const unread: RunAccount = { paying: reading.account, machines, models: p => modelsAt(reading.sources, p) };
	assert.deepEqual(runs(decideRun(unread, haiku, "builder", { place })), ["claude", "haiku", null, "machine"]);
	// Each agent signed in there, its list read and naming haiku; the account's Claude plan lists sonnet and opus only.
	const one = caseAt([0, 1, ...Array(14).fill(0)]);
	assert.deepEqual(
		one.account.plans.map(p => [p.provider, p.models]),
		[["anthropic", ["sonnet", "opus"]]],
	);
	const withHaiku = (p: DefaultPlace) => {
		const lists = modelsAt(one.sources, p);
		const claude = runnable(lists.claude);
		if (p === "hosted" || !claude) return lists;
		return { ...lists, claude: { ...claude, models: [...claude.models, { id: "haiku", efforts: [] }] } };
	};
	const read: RunAccount = { paying: one.account, machines: one.machines, models: withHaiku };
	assert.deepEqual(runs(decideRun(read, haiku, "builder", { place })), ["claude", "haiku", null, "machine"]);
	// On Hosted the plan would pay, and its list doesn't name haiku: refused.
	refused(
		decideRun(read, haiku, "builder", { place: "hosted" }),
		"bad_model",
		/Haiku isn't offered.*Pick another model/,
	);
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
	// OpenCode with no list on Hosted: a saved or chosen model is refused, its default running only with nothing saved.
	const unlisted: RunAccount = { paying: paying(["openai"], []), machines: [], models: () => ({}) };
	const gone: RunContext = { repository: { harness: "opencode", model: "openai/gpt-gone" } };
	for (const context of [gone, { item: gone.repository }])
		refused(decide(context, "builder", {}, unlisted), "bad_model", /GPT-Gone isn't offered to OpenCode on Hosted/);
	assert.deepEqual(runs(decide({ repository: { harness: "opencode" } }, "builder", {}, unlisted)), [
		"opencode",
		null,
		null,
		"key openai",
	]);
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
	assert.deepEqual([run.agent, run.model, run.payer], ["claude", "haiku", "machine"]);
});
