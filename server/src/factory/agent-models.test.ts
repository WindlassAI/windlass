/**
 * `modelsAt` lists, for every agent at every place, what the launch holds a model to there: the account's list for
 * Windlass (signin.ts `modelsOf`), and for another agent the list user.ts `makeSession` makes (its expressions below),
 * none where the launch refuses the agent, and none known while a machine's catalog is not read. The web's reader
 * (`agentModelsAt`, which the pickers read) gives the same list, over the account shapes paying.test.ts enumerates.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type {
	HarnessId,
	HarnessOptions,
	MachineSummary,
	ModelList,
	ModelPlanStatus,
	ModelProvider,
	ModelProviderStatus,
	PayWithChoice,
	PlanProvider,
} from "../contract.js";
import { PAY_WITH_HARNESSES, narrowingChoice } from "../pay-with.js";
import { standInModels, unpaidPlanModels } from "../account-models.js";
import { hostedCredentialsOf } from "../paying.js";
import { credentialsOf, hostedPays } from "../sandbox/availability.js";
import {
	ACCOUNT_AGENTS,
	type AcpProfile,
	type HostedCredential,
	availableCatalog,
	hostedCatalog,
	initialHarnessModels,
	machineHarnesses,
	windlassModels,
} from "../sandbox/harnesses.js";
import { agentModelsAt } from "../../../web/src/lib/availability";
import { hostedCredentialsFrom } from "../../../web/src/lib/connections";
import { type MachineAgent, modelsAt, placeListOf, runnable } from "./agent-models.js";

type KeySpec = { provider: ModelProvider; ok?: boolean; windlass?: string[]; models?: string[] };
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
	// A key that pays but lists no model: its agent's default alone runs.
	[{ provider: "anthropic", models: [] }],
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
	models: key.models ?? MODELS[key.provider],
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
/**
 * A machine's agents as summaries list them, each catalog behind its digest: read, unreadable, not read, none named,
 * OpenCode held to its providers (some, and none of its catalog's), and no agent at all.
 */
const MACHINE: MachineAgent[] = [
	{ id: "claude", optionsDigest: "d0", catalog: options(["default", "opus"]) },
	{ id: "codex", optionsDigest: "d1", catalog: options(["gpt-6.1-sol"]) },
	{
		id: "opencode",
		keyRelay: true,
		machineProviders: ["chatgpt", "free"],
		platformKeys: ["anthropic"],
		optionsDigest: "d2",
		catalog: options(["google/gemini-3-pro", "openai/gpt-6.1-sol", "opencode/zen", "anthropic/claude-sonnet-5-5"]),
	},
];
const VARIANTS: MachineAgent[][] = [
	MACHINE,
	[{ id: "claude" }, { id: "codex", optionsDigest: "d3", catalog: null }, { id: "opencode", optionsDigest: "d4" }],
	[
		{
			id: "opencode",
			keyRelay: true,
			machineProviders: ["groq"],
			optionsDigest: "d5",
			catalog: options(["openai/gpt-6.1-sol"]),
		},
	],
	[],
];

/**
 * What user.ts `makeSession` makes the agent's list of at a machine, and that it refuses: a catalog named by digest
 * and not read is refused ("could not be read"), so no list is known; an agent the machine does not offer is refused.
 */
function launchOnMachine(agents: readonly MachineAgent[], id: HarnessId) {
	const offered = agents.find(agent => agent.id === id);
	if (!offered) return { none: "not-offered" };
	const catalog = offered.optionsDigest ? offered.catalog : undefined;
	if (offered.optionsDigest && !catalog) return undefined;
	return initialHarnessModels(availableCatalog(catalog ?? undefined, offered));
}

/** Pay with as saved: the defaults, then every plan agent on "Key only", then on "Plan only". */
const PAY_WITH: (PayWithChoice[] | undefined)[] = [
	undefined,
	...(["key", "plan"] as const).map(payWith =>
		PAY_WITH_HARNESSES.map(harness => ({ harness, payWith, whenLimited: null, keyIfStopped: false, updatedAt: 1 })),
	),
];

/**
 * What user.ts `makeSession` takes on Hosted: it refuses an agent nothing pays for under Pay with (`availability`, then
 * `hostedPays` with the model chosen), and holds a model to its credentials' catalog. Before, `modelsAt` gave a refused
 * agent its default, and listed models Pay with leaves unpaid: it now lists none, and says when the choice is why.
 */
function launchOnHosted(
	id: AcpProfile["id"],
	credentials: readonly HostedCredential[],
	payWith: PayWithChoice[] | undefined,
) {
	const paying = credentialsOf(credentials, payWith);
	if (!hostedPays(id, undefined, paying)) {
		const narrowed = narrowingChoice(payWith, id);
		return narrowed && hostedPays(id, undefined, credentialsOf(credentials))
			? { none: "unpaid", payWith: narrowed }
			: { none: "unpaid" };
	}
	const catalog = initialHarnessModels(hostedCatalog(id, credentials));
	return { ...catalog, models: catalog.models.filter(model => hostedPays(id, model.id, paying)) };
}

/** A summary carrying the agents, as the web lists it; the page has a catalog where it read one. */
const summaryOf = (agents: readonly MachineAgent[]) =>
	({ machineId: "m1", harnesses: agents.map(({ catalog: _catalog, ...entry }) => entry) }) as unknown as MachineSummary;

test("modelsAt lists for every agent, on Hosted and on machines, what the launch runs there, as the web reads it", () => {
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
					for (const payWith of PAY_WITH)
						for (const { id } of Object.values(machineHarnesses)) {
							const where = `${id} on Hosted: ${said}, pay with ${JSON.stringify(payWith)}`;
							const list = modelsAt({ credentials, ...(payWith && { payWith }) }, "hosted")[id];
							assert.deepEqual(list, launchOnHosted(id, credentials, payWith), where);
							if (list && "models" in list)
								assert.ok(
									list.models.some(m => m.id === list.defaultModel),
									where,
								);
							// The pickers read it with the choices the page has.
							const web = { keys, plans: { allowed: plansAllowed, plans }, chatgpt: signedIn, canConnectChatgpt: true };
							const read = {
								list: null,
								inputs: { ...web, ...(payWith && { payWith }) },
								credentials: hostedCredentialsFrom(web),
							};
							assert.deepEqual(
								agentModelsAt(read, id, { onMachine: false, machine: null }),
								runnable(list),
								`web ${where}`,
							);
						}
					for (const { id } of Object.values(machineHarnesses)) {
						// A machine's list is the catalog its digest names, as the launch reads it; a summary's inline
						// options, which no summary carries, are no longer read.
						assert.deepEqual(machine[id], launchOnMachine(agents, id), `${id} on the machine: ${said}`);
						assert.equal(id in anyMachine, false, `${id} has no list until a machine is named`);
					}
					assert.deepEqual(modelsAt(sources, { machine: "unknown" }), anyMachine);

					// The web's reader, from what the pages read: the account's list, its connections, the machine's
					// summary and the catalogs it read. Before, it gave no list where `modelsAt` gave the default alone,
					// and read a summary's inline options without holding them to the machine's providers.
					const inputs = { keys, plans: { allowed: plansAllowed, plans }, chatgpt: signedIn, canConnectChatgpt: true };
					const read = { list: account, inputs, credentials: hostedCredentialsFrom(inputs) };
					const summary = summaryOf(agents);
					for (const agent of [...ACCOUNT_AGENTS, ...Object.values(machineHarnesses).map(({ id }) => id)]) {
						const catalog = agents.find(one => one.id === agent)?.catalog ?? undefined;
						const at = {
							hosted: { onMachine: false, machine: null },
							machine: { onMachine: true, machine: summary, catalog },
							anyMachine: { onMachine: true, machine: null },
						};
						assert.deepEqual(
							agentModelsAt(read, agent, at.hosted),
							runnable(hosted[agent]),
							`web ${agent} hosted ${said}`,
						);
						assert.deepEqual(
							agentModelsAt(read, agent, at.machine),
							runnable(machine[agent]),
							`web ${agent} m1 ${said}`,
						);
						assert.deepEqual(
							agentModelsAt(read, agent, at.anyMachine),
							runnable(anyMachine[agent]),
							`web ${agent} any machine ${said}`,
						);
					}
					cases++;
				}
	assert.equal(cases, KEYS.length * PLANS.length * 2 * VARIANTS.length);
});

test("each agent's list on a machine is unknown, none or known, as the launch finds it", () => {
	const at = { machine: "m1" };
	const lists = (agents: MachineAgent[]) => modelsAt({ machines: { m1: agents } }, at);
	// Not read yet, and unreadable: no list is known, and the launch says to try again.
	assert.equal("claude" in lists([{ id: "claude", optionsDigest: "d" }]), false);
	assert.equal("claude" in lists([{ id: "claude", optionsDigest: "d", catalog: null }]), false);
	// The runner does not offer the agent: none runs there.
	assert.deepEqual(lists([]).claude, { none: "not-offered" });
	// A catalog none of whose models the owner's providers there serve: the agent's default alone, as the launch takes.
	const groq: MachineAgent = { id: "opencode", keyRelay: true, machineProviders: ["groq"], optionsDigest: "d" };
	assert.deepEqual(
		lists([{ ...groq, catalog: options(["openai/gpt-6.1-sol"]) }]).opencode,
		initialHarnessModels(undefined),
	);
	// Its runner names no catalog: the default alone.
	assert.deepEqual(lists([{ id: "codex" }]).codex, initialHarnessModels(undefined));
	assert.equal(runnable({ none: "unpaid" }), null);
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

test("a key lists its agent's models on Hosted where no plan of the agent is connected, with no Pay with saved", () => {
	// SPEC: "on Hosted: plan then key by default"; decision A refuses only a stopped or switched-off plan.
	const credentials = hostedCredentialsOf([keyStatus({ provider: "anthropic" })], [], true);
	const claude = runnable(modelsAt({ credentials }, "hosted").claude);
	assert.ok(
		claude?.models.some(m => m.id === "sonnet"), // in Claude Code's own spelling
		JSON.stringify(modelsAt({ credentials }, "hosted").claude),
	);
	// A stopped plan beside the key, with nothing saved: none (decision A).
	const stopped = hostedCredentialsOf(
		[keyStatus({ provider: "anthropic" })],
		[planStatus({ provider: "anthropic", health: "invalid" })],
		true,
	);
	assert.equal(runnable(modelsAt({ credentials: stopped }, "hosted").claude), null);
});
