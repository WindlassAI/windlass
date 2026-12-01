// The case space of the resolver differential (scripts/resolver-differential.ts): what an account connected, what it
// saved and chose, the role and the place. Each case is one index of the full cross, read digit by digit; the check
// walks a fixed sample of it. Everything here is data: no rule of the resolver or of the launch is in this file.
import { createHash } from "node:crypto";
import {
	HARNESS_IDS,
	type DefaultPlace,
	type HarnessId,
	type HarnessOptions,
	type MachineSummary,
	type ModelList,
	type ModelPlanStatus,
	type ModelProvider,
	type ModelProviderStatus,
	type PayWith,
	type PayWithChoice,
	type PlanProvider,
} from "../../server/src/contract.js";
import { standInModels } from "../../server/src/account-models.js";
import type { ModelSources } from "../../server/src/factory/agent-models.js";
import type { RunSettings as Settings } from "../../server/src/factory/decide-run.js";
import { machineProfile } from "../../server/src/machines/profiles.js";
import { PAY_WITH_HARNESSES, listedPaying } from "../../server/src/pay-with.js";
import { type PayingAccount, hostedCredentialsOf } from "../../server/src/paying.js";
import type { Role } from "../../server/src/sandbox/availability.js";
import type { Connections } from "../../server/src/paying.js";
import { machineHarness, planAllowedAt, planProviders, windlassModels } from "../../server/src/sandbox/harnesses.js";

/** A layer as main stored it when the outcomes were frozen: another agent's model and effort in their own fields. */
export type RunSettings = Settings & { machineModel?: string | null; machineEffort?: string | null };
const usesAccountModels = (id: HarnessId) => !machineHarness(id);

/** A fixed clock: a limited plan's reset is an hour after it, and nothing here reads the time of day. */
export const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
export const MACHINE_ID = "m_box";
const HOSTED = { id: "e2b-open" as const, available: true, platformKeys: true as const };

// ---- what the account connected: the shapes paying.test.ts and agent-models.test.ts enumerate --------------------

type KeySpec = { provider: ModelProvider; ok?: boolean; windlass?: string[] };
type PlanSpec = { provider: PlanProvider; ok?: boolean; health?: "limited" | "invalid" };

/** Each key's models. The OpenAI key and the ChatGPT plan offer the same two, so one model has both spellings. */
const KEY_MODELS: Record<ModelProvider, string[]> = {
	openai: ["gpt-6.1-sol", "gpt-5.5-codex"],
	anthropic: ["claude-sonnet-5-5", "claude-opus-5-5"],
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
/** Every agent a plan can pay for, Windlass among them: its choice is read once it has one (PR #175), ignored before. */
const PLAN_AGENTS = HARNESS_IDS.filter(id => planProviders(id).length > 0);
const CHOICES: ({ harness: HarnessId; payWith: PayWith } | null)[] = [
	null,
	...PLAN_AGENTS.flatMap(harness => (["key", "plan"] as const).map(payWith => ({ harness, payWith }))),
];

const keyStatus = (key: KeySpec): ModelProviderStatus => ({
	provider: key.provider,
	last4: "abcd",
	addedAt: 1,
	checkedAt: 1,
	ok: key.ok !== false,
	models: KEY_MODELS[key.provider],
	...(key.windlass && { windlassModels: key.windlass }),
});
const planStatus = (plan: PlanSpec): ModelPlanStatus => ({
	provider: plan.provider,
	account: null,
	addedAt: 1,
	checkedAt: 1,
	ok: plan.ok !== false,
	models: plan.provider === "openai" ? ["gpt-5.5-codex", "gpt-6.1-sol"] : ["sonnet", "opus"],
	health: plan.health ?? "ok",
	limitedUntil: plan.health === "limited" ? NOW + HOUR : null,
	resetKnown: plan.health === "limited",
	windows: [],
	healthAt: null,
});

// ---- the machine: three reports, each agent's models as its runner lists them --------------------------------------

const options = (ids: string[]): HarnessOptions => ({
	models: ids.map(id => ({ id, name: null, efforts: id === "opus" ? ["low", "high"] : [] })),
	defaultModel: ids[0]!,
	modes: [],
	checkedAt: 7,
});
/** The models each machine agent's runner reports, its default first. */
const REPORTED: Record<Exclude<HarnessId, "windlass">, string[]> = {
	claude: ["default", "sonnet", "opus"],
	codex: ["gpt-5.5-codex", "gpt-6.1-sol"],
	opencode: ["openai/gpt-6.1-sol", "anthropic/claude-sonnet-5-5", "anthropic/claude-opus-5-5", "opencode/zen"],
};
type Reported = NonNullable<MachineSummary["harnesses"]>[number];
/** A runner's report with the catalog its digest names already read (user-machines.ts `machineModelLists`). */
type Raw = Omit<Reported, "paysWith" | "platformKeys" | "machineSignIns"> & { catalog?: HarnessOptions | null };
const raw = (id: keyof typeof REPORTED, signIn: Raw["signIn"], extra: Partial<Raw> = {}): Raw =>
	({ id, adapter: "", image: "", signIn, optionsDigest: `d-${id}`, catalog: options(REPORTED[id]), ...extra }) as Raw;
const MACHINES: { name: string; report: Raw[] }[] = [
	{
		name: "each agent signed in there",
		report: [raw("codex", "token", { method: "chatgpt" }), raw("claude", "token"), raw("opencode", "token")],
	},
	{
		name: "no agent signed in there, keys relayed",
		report: [raw("codex", "none"), raw("claude", "none"), raw("opencode", "none", { keyRelay: true })],
	},
	{
		name: "one agent there, its model list not read yet",
		report: [raw("claude", "token", { catalog: undefined, optionsDigest: "d1" })],
	},
];

// ---- what was saved and chosen -------------------------------------------------------------------------------------

type Agent = HarnessId | null;
const AGENTS: Agent[] = [null, ...HARNESS_IDS];
/** Windlass's saved `model`: none, the plan's, a key's pick, another provider's key's, one no list has. */
const SAVED_MODELS = [
	null,
	"gpt-5.5-codex",
	"openai/gpt-6.1-sol",
	"anthropic/claude-sonnet-5-5",
	"anthropic/claude-opus-5-5",
	"gpt-gone",
];
/** Each agent's own model: one its lists can have, and one none has. */
const OWN: Record<HarnessId, [offered: string, gone: string]> = {
	windlass: ["openai/gpt-6.1-sol", "gpt-gone"],
	claude: ["opus", "haiku"],
	codex: ["gpt-6.1-sol", "gpt-gone"],
	opencode: ["anthropic/claude-opus-5-5", "opencode/gone"],
};
const REVIEW: RunSettings[] = [{}, { reviewModel: "openai/gpt-6.1-sol", reviewEffort: "low" }];
/** The last machine agent on record, for a repository that overrides the agent. */
const OTHER = HARNESS_IDS.filter(id => !usesAccountModels(id)).at(-1)!;
const REPOSITORY: (RunSettings | null)[] = [
	null,
	{ model: "anthropic/claude-sonnet-5-5" },
	{ harness: OTHER, machineModel: OWN[OTHER][0] },
];
const PLACES = ["none", "hosted", "machine", "any-machine"] as const;
/** The work, as `availability` names it: a person's session, then each step of an item, and repository setup. */
export const ROLES = ["session", "quick", "planner", "part", "repair", "reviewer", "critic", "setup"] as const;
export type CaseRole = (typeof ROLES)[number] & Role;

/** The dimensions, each with its values in words: the first value is the plain one ("none", nothing saved). */
const DIMENSIONS: { name: string; values: string[] }[] = [
	{
		name: "keys",
		values: KEYS.map(
			keys =>
				keys
					.map(
						k => k.provider + (k.ok === false ? " (check failed)" : "") + (k.windlass ? " (with Windlass models)" : ""),
					)
					.join(" and ") || "none",
		),
	},
	{
		name: "plans",
		values: PLANS.map(
			plans =>
				plans
					.map(p => p.provider + (p.ok === false ? " (check failed)" : p.health ? ` (${p.health})` : ""))
					.join(" and ") || "none",
		),
	},
	{ name: "plans on Hosted", values: ["allowed", "not allowed"] },
	{ name: "Pay with", values: CHOICES.map(c => (c ? `${c.harness}: ${c.payWith} only` : "the defaults")) },
	{ name: "place", values: [...PLACES] },
	{ name: "machine", values: MACHINES.map(m => m.name) },
	{ name: "account agent", values: AGENTS.map(a => a ?? "none") },
	{ name: "account model", values: SAVED_MODELS.map(m => m ?? "none") },
	{ name: "account agent's own model", values: ["none", "one it offers", "one no list has"] },
	{ name: "account effort", values: ["none", "high"] },
	{ name: "planning model", values: ["none", "openai/gpt-6.1-sol at low"] },
	{
		name: "repository",
		values: ["no override", "model anthropic/claude-sonnet-5-5", `agent ${OTHER} on ${OWN[OTHER][0]}`],
	},
	{ name: "chosen agent", values: AGENTS.map(a => a ?? "none") },
	{ name: "chosen model", values: ["none", "one the agent offers", "one no list has"] },
	{ name: "chosen effort", values: ["none", "high"] },
	{ name: "role", values: [...ROLES] },
];
const RADICES = DIMENSIONS.map(d => d.values.length);
/** Every combination of the dimensions. */
export const TOTAL = RADICES.reduce((a, b) => a * b, 1);
/** How many cases the check walks, and the step between them: coprime with every radix, so each value recurs evenly. */
export const SAMPLE = 180_000;
const STRIDE = 1_254_927_851;
/** What makes a frozen answer belong to this space: its dimensions, their values, and the walk. */
export const SPACE_HASH = createHash("sha256")
	.update(
		JSON.stringify({ DIMENSIONS, SAMPLE, STRIDE, NOW, KEY_MODELS, REPORTED, OWN, SAVED_MODELS, REVIEW, REPOSITORY }),
	)
	.digest("hex")
	.slice(0, 16);

/**
 * What the frozen outcomes predate, walked for the invariants only (they have no outcome before): a saved "Plan first,
 * then key" with and without its tickbox, an OpenRouter key and its model, a machine offline, a machine whose Claude
 * Code isn't signed in and lists nothing yet. Each case of the frozen space is the one with these all at their first
 * value.
 */
/** Claude Code there, not signed in, keys relayed, its list not read yet: it takes a model as spelled. */
const UNREAD_RELAY = {
	name: "Claude Code there not signed in, keys relayed, its list not read yet",
	report: [raw("claude", "none", { keyRelay: true, catalog: undefined, optionsDigest: "d2" })],
};
const MORE_CHOICES = PLAN_AGENTS.flatMap(harness => [false, true].map(keyIfStopped => ({ harness, keyIfStopped })));
const OPENROUTER = "openrouter/qwen/qwen3-coder";
const EXTRA_DIMENSIONS: { name: string; values: string[] }[] = [
	{
		name: "Pay with, saved",
		values: [
			"as above",
			...MORE_CHOICES.map(
				c => `${c.harness}: plan then key${c.keyIfStopped ? ", “If the plan stops, let my key pay” ticked" : ""}`,
			),
		],
	},
	{
		name: "OpenRouter",
		values: ["none", "an OpenRouter key", `an OpenRouter key, ${OPENROUTER} saved`, `${OPENROUTER} saved, no key`],
	},
	{ name: "machine online", values: ["yes", "offline"] },
	{ name: "machine, instead", values: ["as above", UNREAD_RELAY.name] },
];
const EXTRA_RADICES = EXTRA_DIMENSIONS.map(d => d.values.length);
const EXTRA_TOTAL = EXTRA_RADICES.reduce((a, b) => a * b, 1);
/** How many cases of the whole space (the frozen dimensions and these) the invariants walk besides the frozen sample. */
export const EXTRA_SAMPLE = 40_000;
const EXTRA_STRIDE = 1_000_000_007;

/** The `n`th case of the walk over the whole space, numbered after the frozen sample. */
export function extraCaseOf(n: number): Case {
	let index = (n * EXTRA_STRIDE) % (TOTAL * EXTRA_TOTAL);
	const digits = [...RADICES, ...EXTRA_RADICES].map(radix => {
		const digit = index % radix;
		index = Math.floor(index / radix);
		return digit;
	});
	return caseAt(digits, SAMPLE + n);
}

export interface Case {
	/** Its place in the sample. */
	n: number;
	digits: number[];
	account: PayingAccount;
	connections: Connections;
	machines: MachineSummary[];
	sources: ModelSources;
	/** The saved place, where one is saved: at the account. */
	place: DefaultPlace | null;
	layers: { account: RunSettings; repository?: RunSettings };
	/** What the person chose for this item, part or session: an agent, a model of that agent's, an effort. */
	chosen: { agent: Agent; model: (agent: HarnessId) => string | null; effort: string | null };
	role: CaseRole;
	/** Whether an agent was saved or chosen: the agent that runs is then not the resolver's to pick. */
	override: boolean;
}

function digitsOf(n: number): number[] {
	let index = (n * STRIDE) % TOTAL;
	return RADICES.map(radix => {
		const digit = index % radix;
		index = Math.floor(index / radix);
		return digit;
	});
}

export const caseOf = (n: number): Case => caseAt(digitsOf(n), n);

/** The case of these digits, one per dimension in order: any case of the space, in the sample or not. */
export function caseAt(digits: number[], n = -1): Case {
	const [more = 0, openrouter = 0, offline = 0, unread = 0] = digits.slice(RADICES.length);
	const [k, p, on, pay, where, box, agent, model, own, effort, review, repo, cAgent, cModel, cEffort, role] =
		digits as [
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
			number,
		];
	const keys = [
		...KEYS[k]!,
		...(openrouter === 1 || openrouter === 2
			? [{ provider: "openrouter" as const, windlass: ["qwen/qwen3-coder"] }]
			: []),
	].map(keyStatus);
	const plans = PLANS[p]!.map(planStatus);
	const plansAllowed = on === 0;
	const choice = CHOICES[pay]!;
	const thenKey = more > 0 ? MORE_CHOICES[more - 1]! : null;
	const harnesses = [...new Set([...PAY_WITH_HARNESSES, ...[choice, thenKey].flatMap(c => (c ? [c.harness] : []))])];
	const payWith: PayWithChoice[] = harnesses.map(harness =>
		thenKey?.harness === harness
			? { harness, payWith: "plan-then-key", whenLimited: null, keyIfStopped: thenKey.keyIfStopped, updatedAt: 1 }
			: choice?.harness === harness
				? { harness, payWith: choice.payWith, whenLimited: null, keyIfStopped: false, updatedAt: 1 }
				: { harness, payWith: "plan-then-key", whenLimited: null, keyIfStopped: false, updatedAt: null },
	);
	const credentials = hostedCredentialsOf(keys, plans, plansAllowed);
	const chatgpt = plans.find(plan => plan.provider === "openai" && plan.ok);
	const stopped = chatgpt?.health === "invalid";
	// The machine as the server lists it for this account (user-machines.ts `listMachines`).
	const okKeys = keys.filter(key => key.ok).map(key => key.provider);
	const machinePlans = plans
		.filter(plan => plan.ok && plan.health !== "invalid" && planAllowedAt(plan.provider, plansAllowed, true))
		.map(plan => plan.provider);
	const machine: MachineSummary = {
		machineId: MACHINE_ID,
		name: "box",
		os: "linux",
		arch: "x64",
		runnerVersion: "9.9.9",
		status: offline ? "offline" : "online",
		since: 0,
		agents: 0,
		sandboxes: [],
		freeDiskBytes: null,
		sendSecrets: true,
		egress: "open",
		warnings: [],
		profile: machineProfile("box", { docker: { ok: true }, egress: "open" } as never),
		harnesses: (unread ? UNREAD_RELAY : MACHINES[box]!).report.map(entry =>
			listedPaying(
				entry,
				okKeys,
				machinePlans,
				payWith,
				plans.map(plan => plan.provider),
			),
		),
	};
	// The account's list as signin.ts `modelsOf` reads it: the plan's own, then the keys' models.
	const listed: ModelList = chatgpt
		? {
				source: "account",
				models: [
					{ id: "gpt-5.5-codex", name: null, efforts: ["low", "high"] },
					{ id: "gpt-6.1-sol", name: null, efforts: [] },
				],
				defaultModel: "gpt-5.5-codex",
				fetchedAt: 1,
			}
		: standInModels("signed-out");
	const sources: ModelSources = {
		account: windlassModels(listed, keys),
		chatgpt: { plansAllowed, signedIn: !!chatgpt, stopped },
		keys,
		credentials,
		machines: { [MACHINE_ID]: machine.harnesses ?? [] },
	};
	const place: DefaultPlace | null = [null, "hosted" as const, { machine: MACHINE_ID }, "any-machine" as const][where]!;
	const saved = AGENTS[agent]!;
	// Another agent's own model is saved beside it, in `machineModel`; Windlass has only `model`.
	const machineModel = saved && !usesAccountModels(saved) && own > 0 ? OWN[saved][own - 1] : undefined;
	const account: RunSettings = {
		...(place && { place }),
		...(saved && { harness: saved }),
		...(SAVED_MODELS[model] && { model: SAVED_MODELS[model] }),
		...(openrouter >= 2 && { model: OPENROUTER }),
		...(machineModel && { machineModel }),
		...(effort === 1 && { effort: "high", ...(saved && !usesAccountModels(saved) && { machineEffort: "high" }) }),
		...REVIEW[review],
	};
	const chosenAgent = AGENTS[cAgent]!;
	return {
		n,
		digits,
		account: { keys, plans, plansAllowed, payWith, machinesOffered: true, hostedProfile: HOSTED },
		connections: {
			credentials,
			chatgpt: { connected: !!chatgpt, plansAllowed, ...(stopped && { stopped }) },
			machines: [machine],
			hosted: HOSTED,
			payWith,
		},
		machines: [machine],
		sources,
		place,
		layers: { account, ...(REPOSITORY[repo] && { repository: REPOSITORY[repo] }) },
		chosen: {
			agent: chosenAgent,
			model: runs => (cModel === 0 ? null : OWN[runs][cModel - 1]!),
			effort: cEffort === 1 ? "high" : null,
		},
		role: ROLES[role]!,
		override: !!saved || !!REPOSITORY[repo]?.harness || !!chosenAgent,
	};
}

/** A case in plain words: every dimension that is not at its plain value. Its size is how many those are. */
export function caseWords(one: Pick<Case, "digits">): string {
	const said = [...DIMENSIONS, ...EXTRA_DIMENSIONS].flatMap((d, i) =>
		!one.digits[i] && d.name !== "role" ? [] : [`${d.name}: ${d.values[one.digits[i]!]}`],
	);
	return said.join("; ");
}
export const caseSize = (one: Pick<Case, "digits">): number => one.digits.filter(digit => digit !== 0).length;

/** The pairs of values of two dimensions the sample never puts together; none, for a sample that covers them all. */
export function uncoveredPairs(): string[] {
	const seen = new Set<number>();
	const width = Math.max(...RADICES);
	for (let n = 0; n < SAMPLE; n++) {
		const digits = digitsOf(n);
		for (let a = 0; a < digits.length; a++)
			for (let b = a + 1; b < digits.length; b++)
				seen.add(((a * digits.length + b) * width + digits[a]!) * width + digits[b]!);
	}
	const missing: string[] = [];
	DIMENSIONS.forEach((first, a) =>
		DIMENSIONS.forEach((second, b) => {
			if (b <= a) return;
			for (let x = 0; x < first.values.length; x++)
				for (let y = 0; y < second.values.length; y++)
					if (!seen.has(((a * DIMENSIONS.length + b) * width + x) * width + y))
						missing.push(`${first.name}: ${first.values[x]} with ${second.name}: ${second.values[y]}`);
		}),
	);
	return missing;
}
