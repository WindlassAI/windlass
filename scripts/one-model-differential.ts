// cd server && npx tsx ../scripts/one-model-differential.ts
//
// One saved model for all agents, against the rule before it: every run the settings below can launch, resolved by
// the resolver as it was (`one-model-before.ts`, a frozen copy; `ONE_MODEL_BEFORE=<a checkout's root>` uses that
// checkout's own module instead) and as it is, and every difference in the launched agent, model, effort or payer put
// in a class the plan intends. A difference in no class fails. `ONE_MODEL_FULL=1` runs the whole space (minutes);
// without it, every `STRIDE`th case, with the counts pinned below.
import assert from "node:assert/strict";
import type { HarnessId, ModelList, PlanSubtask } from "../server/src/contract.js";
import { standInModels, unpaidPlanModels } from "../server/src/account-models.js";
import * as after from "../server/src/factory/resolve-run.js";
import {
	agentModelIds,
	canonicalModelId,
	runnableModelId,
	usesAccountModels,
	windlassModels,
	type HostedCredential,
} from "../server/src/sandbox/harnesses.js";
import * as frozen from "./one-model-before.js";

type Before = Pick<typeof frozen, "resolveRun" | "runFor" | "filedAgentSettings">;
const root = process.env.ONE_MODEL_BEFORE;
const before: Before = root ? await import(`${root}/server/src/factory/resolve-run.ts`) : frozen;
const FULL = process.env.ONE_MODEL_FULL === "1";
const STRIDE = 211;

/** Every `STRIDE`th case: the differences by class, of all and of the accounts that save one agent's models only. */
const SAMPLE = {
	"another agent: a saved model not offered gives way to the default": 93,
	"another agent: a saved model not offered runs as its family, or the next saved layer's": 64,
	"another agent: plans and reviews with the saved planning model": 120,
	"another agent: runs the model saved for Windlass or a third agent": 337,
	"another agent: the effort saved beside a model not offered gives way with it": 40,
	"windlass: a key's model its key no longer lists runs on the plan": 355,
	"windlass: runs the model saved for another agent": 2561,
	"windlass: the effort saved beside the model it runs, saved for another agent": 314,
};
const SAMPLE_ONE_AGENT = {
	"another agent: a saved model not offered gives way to the default": 1,
	"windlass: a key's model its key no longer lists runs on the plan": 11,
	"windlass: runs the model saved for another agent": 10,
};

type Settings = after.RunSettings;
type Agent = HarnessId | undefined;

// What the account connected: the ChatGPT and Claude plans, an OpenAI and an Anthropic key, both, neither, or both
// with plans not allowed to pay on Hosted (`WLP_PLAN_USERS`).
const CONNECTIONS = ["neither", "plan", "key", "both", "plan-off"] as const;
const KEYS: HostedCredential[] = [
	{ provider: "openai", checkedAt: 1, models: ["gpt-6-sol", "gpt-5.5"] },
	{ provider: "anthropic", checkedAt: 1, models: ["claude-sonnet-4-5", "claude-opus-4-1"] },
];
const PLANS: HostedCredential[] = [
	{ provider: "openai", checkedAt: 1, models: ["gpt-6-sol", "gpt-5.5"], plan: true },
	{ provider: "anthropic", checkedAt: 1, models: ["opus", "sonnet"], plan: true },
];
const PLAN_LIST: ModelList = {
	source: "account",
	defaultModel: "gpt-6-sol",
	fetchedAt: 1,
	models: [
		{ id: "gpt-6-sol", name: null, efforts: ["low", "medium", "high"] },
		{ id: "gpt-6-luna", name: null, efforts: ["low"] },
	],
};

/** The lists a launch at the place reads, as `modelsOf` and `hostedAgentLists` make them. */
function listsAt(connection: (typeof CONNECTIONS)[number], onMachine: boolean): after.PlaceList {
	const plan = connection === "plan" || connection === "both" || connection === "plan-off";
	const keys = connection === "key" || connection === "both" || connection === "plan-off" ? KEYS : [];
	const plansAllowed = connection !== "plan-off";
	const windlass =
		unpaidPlanModels(plansAllowed, onMachine, keys) ??
		windlassModels(plan ? PLAN_LIST : standInModels("signed-out"), keys);
	const paysHosted = [...keys, ...(plan && plansAllowed ? PLANS : [])];
	return onMachine ? windlass : { ...windlass, agents: after.hostedAgentLists(paysHosted) };
}

const AGENTS: Agent[] = [undefined, "windlass", "claude", "codex", "opencode"];
const ACCOUNT_MODELS = [
	undefined,
	"gpt-6-sol",
	"gpt-6-luna",
	"openai/gpt-6-sol",
	"openai/gpt-5.5",
	"anthropic/claude-sonnet-4-5",
	"gpt-gone",
];
const MACHINE_MODELS: Record<string, (string | undefined)[]> = {
	undefined: [undefined],
	windlass: [undefined],
	claude: [undefined, "opus", "claude-sonnet-4-5", "haiku"],
	codex: [undefined, "gpt-5.5", "gpt-gone"],
	opencode: [undefined, "openai/gpt-5.5", "anthropic/claude-sonnet-4-5", "opencode/big-pickle"],
};
const REVIEWS: Settings[] = [
	{},
	{ reviewModel: "gpt-6-luna", reviewEffort: "low" },
	{ reviewModel: "openai/gpt-5.5" },
	{ reviewEffort: "high" },
];
const EFFORTS: Settings[] = [{}, { effort: "high" }, { effort: "low", machineEffort: "high" }];
const REPOSITORIES: (Settings | undefined)[] = [
	undefined,
	{ model: "gpt-6-luna", effort: "low" },
	{ harness: "codex", machineModel: "gpt-5.5" },
];
const ITEM_AGENTS: Agent[] = [undefined, "windlass", "claude", "codex"];
/** What the person chooses when filing, by the agent the item resolves to: nothing, a model, a model and an effort, an effort. */
const CHOICES: Record<HarnessId, [string | null, string | null][]> = {
	windlass: [
		[null, null],
		["openai/gpt-5.5", null],
		["gpt-6-luna", "low"],
		[null, "high"],
	],
	claude: [
		[null, null],
		["sonnet", null],
		["opus", "high"],
		[null, "high"],
	],
	codex: [
		[null, null],
		["gpt-5.5", null],
		["gpt-6-sol", "high"],
		[null, "high"],
	],
	opencode: [
		[null, null],
		["openai/gpt-5.5", null],
		["anthropic/claude-sonnet-4-5", "high"],
		[null, "high"],
	],
};
type Part = Pick<PlanSubtask, "agent" | "needs">;
const ROLES: [after.RunRole, Part | undefined][] = [
	["builder", undefined],
	["planner", undefined],
	["part", undefined],
	["part", { agent: { harness: "codex", model: "gpt-5.5", effort: "high" } }],
	["part", { agent: { harness: "windlass", model: "openai/gpt-5.5" } }],
	["repair", undefined],
	["reviewer", undefined],
	["critic", undefined],
	["summary", undefined],
	["setup", undefined],
	["environment", undefined],
];

interface Case {
	connection: (typeof CONNECTIONS)[number];
	onMachine: boolean;
	account: Settings;
	repository?: Settings;
	itemAgent: Agent;
	choice: number;
	role: after.RunRole;
	part?: Part;
}

function* cases(): Generator<Case> {
	for (const connection of CONNECTIONS)
		for (const onMachine of [false, true])
			for (const harness of AGENTS)
				for (const model of ACCOUNT_MODELS)
					for (const machineModel of MACHINE_MODELS[String(harness)]!)
						for (const review of REVIEWS)
							for (const effort of EFFORTS)
								for (const repository of REPOSITORIES)
									for (const itemAgent of ITEM_AGENTS)
										for (const choice of [0, 1, 2, 3])
											for (const [role, part] of ROLES)
												yield {
													connection,
													onMachine,
													account: {
														...(onMachine && { place: { machine: "m1" } }),
														...(harness && { harness }),
														...(model && { model }),
														...(machineModel && { machineModel }),
														...review,
														...effort,
													},
													repository,
													itemAgent,
													choice,
													role,
													part,
												};
}

type Launched = Pick<after.ResolvedRun, "agent" | "model" | "effort" | "payer">;
const launched = ({ agent, model, effort, payer }: after.ResolvedRun): Launched => ({ agent, model, effort, payer });

/** The item as filed and launched by one resolver: its settings, with the person's choice stored as that resolver's filing stores it. */
function run(
	one: Case,
	resolver: Pick<typeof after, "resolveRun" | "runFor">,
	filed: (context: after.RunContext, model: string | null, effort: string | null) => Settings,
	list: after.PlaceList,
) {
	const context: after.RunContext = {
		account: one.account,
		repository: one.repository,
		item: { ...(one.itemAgent && { harness: one.itemAgent }) },
	};
	const agent = resolver.resolveRun(context, "builder").agent;
	const [model, effort] = CHOICES[agent][one.choice]!;
	Object.assign(context.item!, filed(context, model, effort));
	return { context, run: resolver.runFor(context, one.role, list, one.onMachine ? "machine" : "hosted", one.part) };
}

/** Every saved value of the layers that names a model, with the agent whose spelling it is in. */
function savedModels(context: after.RunContext): { id: string; from: Agent; field: string }[] {
	let scope: HarnessId = "windlass";
	const found: { id: string; from: Agent; field: string }[] = [];
	for (const layer of [context.account, context.repository, context.item]) {
		if (!layer) continue;
		scope = layer.harness ?? scope;
		// A filing keeps the person's choice for another agent in `model`, as the one saved id.
		const filed = layer === context.item && !usesAccountModels(scope);
		if (layer.model) found.push({ id: layer.model, from: undefined, field: filed ? "filed" : "model" });
		if (layer.reviewModel) found.push({ id: layer.reviewModel, from: undefined, field: "reviewModel" });
		if (layer.machineModel) found.push({ id: layer.machineModel, from: scope, field: "machineModel" });
	}
	return found;
}

/**
 * The class of a difference, by what the plan intends; null for one it does not. `b` and `a` are the run before and
 * after; `context` the settings as the new filing stored them.
 */
function classify(
	one: Case,
	context: after.RunContext,
	b: Launched,
	a: Launched,
	list: after.PlaceList,
): string | null {
	if (a.agent !== b.agent) return null;
	const account = usesAccountModels(a.agent);
	const saved = savedModels(context);
	const own = (account ? list : list.agents?.[a.agent]) ?? null;
	const offered = own?.models.map(m => m.id);
	/** Whether the model that runs is a saved value of `field`, saved for this agent (`mine`) or for another, as the agent names it here. */
	const names = (field: string, mine: boolean) =>
		saved.some(s => {
			if (s.field !== field || (s.from === a.agent || (s.from === undefined && account)) !== mine) return false;
			const id = canonicalModelId(s.from, s.id);
			const here = offered && runnableModelId(a.agent, id, { offered, plan: own?.plan ?? true });
			return agentModelIds(a.agent, id).includes(a.model ?? "") || here === a.model;
		});
	if (a.model !== b.model) {
		// Windlass's `openai/x` whose key no longer lists it runs the same model on the plan, not the default.
		if (
			account &&
			a.model &&
			saved.some(s => s.field !== "filed" && s.from === undefined && s.id === `openai/${a.model}`) &&
			!offered?.includes(`openai/${a.model}`)
		)
			return "windlass: a key's model its key no longer lists runs on the plan";
		if (account && a.model && (names("machineModel", false) || names("filed", true)))
			return "windlass: runs the model saved for another agent";
		if (!account && a.model && offered?.includes(a.model) && names("reviewModel", false))
			return "another agent: plans and reviews with the saved planning model";
		if (!account && a.model && offered?.includes(a.model) && (names("model", false) || names("machineModel", false)))
			return "another agent: runs the model saved for Windlass or a third agent";
		// A saved model its agent's list at the place does not have was launched as saved, and refused there.
		if (!account && b.model && offered && !offered.includes(b.model))
			return a.model && offered.includes(a.model)
				? "another agent: a saved model not offered runs as its family, or the next saved layer's"
				: "another agent: a saved model not offered gives way to the default";
		// Windlass's role on another agent's item: the item's model was chosen for that agent, not for Windlass.
		return null;
	}
	if (a.effort !== b.effort) {
		if (!account && a.effort && offered) return "another agent: the effort saved beside the model it now runs";
		// The effort saved beside a model the agent's list does not have went to launch without it; now both give way.
		const gone = [context.account, context.repository].some(
			layer => layer?.machineEffort === b.effort && layer.machineModel && !offered?.includes(layer.machineModel),
		);
		if (!account && offered && !a.effort && gone)
			return "another agent: the effort saved beside a model not offered gives way with it";
		// The model a Windlass role now reads from another agent's choice is the one it ran already; its effort comes with it.
		const others = [context.account, context.repository, context.item].flatMap(layer => [
			layer?.machineEffort,
			layer?.harness && !usesAccountModels(layer.harness) ? layer.effort : undefined,
		]);
		if (account && a.effort && others.includes(a.effort))
			return "windlass: the effort saved beside the model it runs, saved for another agent";
		return null;
	}
	return null;
}

/** Whether the settings save one agent's models only: one agent throughout, and no field of another's. */
function oneAgent(one: Case): boolean {
	const agent = one.account.harness ?? "windlass";
	const layers = [one.account, one.repository ?? {}];
	const others = [one.repository?.harness, one.itemAgent, one.part?.agent?.harness].filter(a => a && a !== agent);
	const foreign = usesAccountModels(agent)
		? layers.some(l => l.machineModel || l.machineEffort)
		: layers.some(l => l.model || l.effort || l.reviewModel || l.reviewEffort);
	return others.length === 0 && !foreign;
}

const classes = new Map<string, number>();
const single = new Map<string, number>();
let singles = 0;
const unexplained: string[] = [];
let total = 0;
let compared = 0;
let differing = 0;
for (const one of cases()) {
	total += 1;
	if (!FULL && total % STRIDE !== 0) continue;
	compared += 1;
	const list = listsAt(one.connection, one.onMachine);
	const was = run(one, before, before.filedAgentSettings, list);
	const now = run(one, after, after.filedChoice, list);
	const b = launched(was.run);
	const a = launched(now.run);
	const alone = oneAgent(one);
	if (alone) singles += 1;
	if (JSON.stringify(a) === JSON.stringify(b)) continue;
	differing += 1;
	const found = classify(one, now.context, b, a, list);
	if (found && alone) single.set(found, (single.get(found) ?? 0) + 1);
	if (found) classes.set(found, (classes.get(found) ?? 0) + 1);
	else if (unexplained.length < 12)
		unexplained.push(JSON.stringify({ one, filed: now.context.item, before: b, after: a }));
}

console.log(`${compared} of ${total} cases compared${root ? ` against ${root}` : ""}; ${differing} differ`);
for (const [name, count] of [...classes].sort()) console.log(`  ${String(count).padStart(8)}  ${name}`);
console.log(`${singles} of them save one agent's models only; of those differ:`);
for (const [name, count] of [...single].sort()) console.log(`  ${String(count).padStart(8)}  ${name}`);
assert.deepEqual(unexplained, [], "a difference the plan does not intend");
// The sample's counts, pinned: a change of the rule shows here as a class that grew, shrank or appeared.
if (!FULL) {
	assert.deepEqual(Object.fromEntries(classes), SAMPLE, "the classes of the sample changed");
	assert.deepEqual(Object.fromEntries(single), SAMPLE_ONE_AGENT, "the classes among one agent's accounts changed");
}
console.log("ok  every difference from the rule before one saved model is one the plan intends");
