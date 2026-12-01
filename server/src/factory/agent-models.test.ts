/**
 * `modelsAt` lists, for every agent at every place, exactly what each reader listed before it: the expressions below
 * are those readers' own (signin.ts `modelsOf`, placement.ts's hosted list, user-machines.ts `machineModelLists`),
 * over the account shapes paying.test.ts enumerates.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type {
	HarnessId,
	HarnessOptions,
	ModelList,
	ModelPlanStatus,
	ModelProvider,
	ModelProviderStatus,
	PlanProvider,
} from "../contract.js";
import { standInModels, unpaidPlanModels } from "../account-models.js";
import { hostedCredentialsOf } from "../paying.js";
import {
	ACCOUNT_AGENTS,
	availableCatalog,
	hostedCatalog,
	initialHarnessModels,
	machineHarnesses,
	windlassModels,
} from "../sandbox/harnesses.js";
import { type MachineAgent, modelsAt, placeListOf } from "./agent-models.js";

type KeySpec = { provider: ModelProvider; ok?: boolean; windlass?: string[] };
type PlanSpec = { provider: PlanProvider; ok?: boolean; health?: "limited" | "invalid" };

const MODELS: Record<ModelProvider, string[]> = {
	openai: ["gpt-6.1-sol"],
	anthropic: ["claude-sonnet-5-5"],
	google: ["gemini-3-pro"],
	openrouter: ["qwen/qwen3-coder"],
};
const KEYS: KeySpec[][] = [
	[],
	[{ provider: "anthropic" }],
	[{ provider: "openai" }],
	[{ provider: "google" }],
	[{ provider: "google", windlass: ["gemini-3-pro"] }],
	[{ provider: "anthropic", ok: false }],
	[{ provider: "openai" }, { provider: "anthropic" }],
];
const PLANS: PlanSpec[][] = [
	[],
	[{ provider: "anthropic" }],
	[{ provider: "anthropic", health: "limited" }],
	[{ provider: "anthropic", health: "invalid" }],
	[{ provider: "anthropic", ok: false }],
	[{ provider: "openai" }],
	[{ provider: "openai", health: "limited" }],
	[{ provider: "openai", health: "invalid" }],
];

const keyStatus = (key: KeySpec): ModelProviderStatus => ({
	provider: key.provider,
	last4: "abcd",
	addedAt: 1,
	checkedAt: 1,
	ok: key.ok !== false,
	models: MODELS[key.provider],
	...(key.windlass && { windlassModels: key.windlass }),
});
const planStatus = (plan: PlanSpec) =>
	({
		provider: plan.provider,
		addedAt: 1,
		checkedAt: 1,
		ok: plan.ok !== false,
		models: plan.provider === "openai" ? ["gpt-5.5-codex"] : ["sonnet", "opus"],
		...(plan.health && { health: plan.health }),
	}) as ModelPlanStatus;

const options = (ids: string[], defaultModel = ids[0]!): HarnessOptions => ({
	models: ids.map(id => ({ id, name: null, efforts: id === "opus" ? ["low", "high"] : [] })),
	defaultModel,
	modes: [],
	checkedAt: 7,
});
/** A machine's agents as runners report them: a list in the report, one behind a digest (read, unreadable, not read), none, and OpenCode held to its providers. */
const MACHINE: MachineAgent[] = [
	{ id: "claude", options: options(["default", "opus"]) },
	{ id: "codex", optionsDigest: "d1", catalog: options(["gpt-6.1-sol"]) },
	{
		id: "opencode",
		keyRelay: true,
		machineProviders: ["chatgpt", "free"],
		platformKeys: ["anthropic"],
		options: options(["google/gemini-3-pro", "openai/gpt-6.1-sol", "opencode/zen", "anthropic/claude-sonnet-5-5"]),
	},
];
const VARIANTS: MachineAgent[][] = [
	MACHINE,
	[{ id: "claude" }, { id: "codex", optionsDigest: "d2", catalog: null }, { id: "opencode", optionsDigest: "d3" }],
	[{ id: "opencode", keyRelay: true, machineProviders: ["groq"], options: options(["openai/gpt-6.1-sol"]) }],
	[],
];

/** user-machines.ts `machineModelLists`, as it listed one agent before `modelsAt`: absent where its catalog is not read. */
function machineListBefore(agent: MachineAgent): ModelList | undefined {
	const reported = agent.optionsDigest ? (agent.catalog ?? null) : agent.options;
	return reported === null ? undefined : initialHarnessModels(availableCatalog(reported, agent));
}

test("modelsAt lists for every agent, on Hosted and on machines, what each reader listed before it", () => {
	let cases = 0;
	for (const keySpecs of KEYS)
		for (const planSpecs of PLANS)
			for (const plansAllowed of [true, false])
				for (const agents of VARIANTS) {
					const keys = keySpecs.map(keyStatus);
					const plans = planSpecs.map(planStatus);
					const credentials = hostedCredentialsOf(keys, plans, plansAllowed);
					// signin.ts `modelsOf`: the usable ChatGPT plan, the plan's own list, then the keys' models.
					const chatgpt = plans.find(plan => plan.provider === "openai" && plan.ok);
					const signedIn = !!chatgpt;
					const stopped = chatgpt?.health === "invalid";
					const own: ModelList = signedIn
						? {
								source: "account",
								models: [{ id: "gpt-5.5-codex", name: null, efforts: ["low", "high"] }],
								defaultModel: "gpt-5.5-codex",
								fetchedAt: 1,
							}
						: standInModels("signed-out");
					const account = windlassModels(own, keys);
					const sources = {
						account,
						chatgpt: { plansAllowed, signedIn, stopped },
						keys,
						credentials,
						machines: { m1: agents },
					};
					const said = `${JSON.stringify(keySpecs)} ${JSON.stringify(planSpecs)} plans ${plansAllowed ? "on" : "off"}`;

					const hosted = modelsAt(sources, "hosted");
					const machine = modelsAt(sources, { machine: "m1" });
					const anyMachine = modelsAt(sources, "any-machine");
					// Pay with's "Key only" and "Plan only" narrow the list as they narrow what pays; null is no such choice.
					for (const narrowed of [null, "key", "plan"] as const) {
						const chosen = { ...sources.chatgpt, narrowed };
						// As `modelsOf` makes the account's list: under "Plan only" none of the keys' models are in it.
						const listed = windlassModels(own, narrowed === "plan" ? [] : keys);
						const under = { ...sources, account: listed, chatgpt: chosen };
						const windlassBefore = (onMachine: boolean) =>
							unpaidPlanModels(plansAllowed, onMachine, keys, stopped, signedIn, narrowed) ?? listed;
						const lists = {
							hosted: modelsAt(under, "hosted"),
							machine: modelsAt(under, { machine: "m1" }),
							anyMachine: modelsAt(under, "any-machine"),
						};
						for (const agent of ACCOUNT_AGENTS) {
							const where = `${said}, pay with ${narrowed}`;
							assert.deepEqual(lists.hosted[agent], windlassBefore(false), `${agent} on Hosted: ${where}`);
							assert.deepEqual(lists.machine[agent], windlassBefore(true), `${agent} on a machine: ${where}`);
							assert.deepEqual(lists.anyMachine[agent], windlassBefore(true), `${agent} on any machine: ${where}`);
						}
						// With no account list, only the keys' list where the plan does not pay: `modelsOf` asks this first.
						for (const [place, onMachine] of [
							["hosted", false],
							["any-machine", true],
						] as const)
							assert.deepEqual(
								modelsAt({ account: null, chatgpt: chosen, keys }, place),
								Object.fromEntries(
									ACCOUNT_AGENTS.map(agent => [
										agent,
										unpaidPlanModels(plansAllowed, onMachine, keys, stopped, signedIn, narrowed),
									]),
								),
								`unread account at ${place}: ${said}, pay with ${narrowed}`,
							);
					}
					for (const { id } of Object.values(machineHarnesses)) {
						// placement.ts, and user.ts `makeSession`: a hosted agent's list is its credentials' catalog.
						assert.deepEqual(
							hosted[id],
							initialHarnessModels(hostedCatalog(id, credentials)),
							`${id} on Hosted: ${said}`,
						);
						const reported = agents.find(agent => agent.id === id);
						assert.deepEqual(machine[id], reported && machineListBefore(reported), `${id} on the machine: ${said}`);
						assert.equal(id in anyMachine, false, `${id} has no list until a machine is named`);
					}
					assert.deepEqual(modelsAt(sources, { machine: "unknown" }), anyMachine);
					cases++;
				}
	assert.equal(cases, KEYS.length * PLANS.length * 2 * VARIANTS.length);
});

test("the demo's list, and one with no ChatGPT plan to judge, is the account's at every place", () => {
	const account = standInModels("demo");
	for (const place of ["hosted", "any-machine", { machine: "m1" }] as const)
		for (const agent of ACCOUNT_AGENTS) assert.equal(modelsAt({ account }, place)[agent], account);
});

test("a source left out lists nothing, and what an item keeps of a list is what the rule reads", () => {
	assert.deepEqual(modelsAt({}, "hosted"), {});
	assert.deepEqual(modelsAt({}, { machine: "m1" }), {});
	const all = Object.keys(modelsAt({ account: null, credentials: [] }, "hosted")).sort();
	assert.deepEqual(all, (["claude", "codex", "opencode", "windlass"] satisfies HarnessId[]).sort());
	const standIn = standInModels("unavailable");
	assert.deepEqual(placeListOf(standIn), {
		defaultModel: standIn.defaultModel,
		standIn: true,
		models: standIn.models.map(({ id, efforts }) => ({ id, efforts })),
	});
	assert.equal("standIn" in placeListOf(standInModels("demo")), false);
});
