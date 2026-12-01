/**
 * The Connections page against the server, account by account. Each account is a raw fixture in the server's own
 * shapes (`PayingAccount`: key and plan statuses as the user actor lists them, Pay with choices, the deployment's
 * profiles); the server's side is the server's functions alone: what pays (paying.ts `whatPays`, which the launch
 * check and the turn's payer are built from), the default agent and place (`connectedDefault`, over the server's
 * `hostedCredentialsOf`), and Windlass's model as the server lists it at the place (`unpaidPlanModels`,
 * `windlassModels`, in `modelsOf`'s order). The page's side is its cells, rows and run line, from the same fixture as
 * state/connections.ts hands it over.
 */
import {
	type HarnessId,
	type MachineSummary,
	type ModelList,
	type ModelPlanStatus,
	type ModelProviderStatus,
	PAY_WITH,
	type PayWithChoice,
	type PlanProvider,
	type SandboxProfile,
	type SandboxProfileId,
	WHEN_LIMITED,
} from "@contract";
import { describe, expect, it, vi } from "vitest";
import { standInModels, unpaidPlanModels } from "../../../server/src/account-models.js";
import { PAY_WITH_HARNESSES, listedPaying, machinePaysWith, narrowingChoice } from "../../../server/src/pay-with.js";
import { hostedCredentialsOf, type Paying, type PayingAccount, whatPays } from "../../../server/src/paying.js";
import { MACHINE_PROFILE } from "../../../server/src/runner/protocol.js";
import {
	type Availability,
	type Role,
	availability,
	credentialsOf,
	refusalText,
	windlassCredentials,
	windlassLaunchRefusal,
} from "../../../server/src/sandbox/availability.js";
import { connectedDefault } from "../../../server/src/sandbox/connected-default.js";
import {
	DEFAULT_AGENT,
	itemModeOf,
	machineHarness,
	machineHarnesses,
	planAllowedAt,
	windlassModels,
} from "../../../server/src/sandbox/harnesses.js";
import { connectionInputsOf } from "../state/connections";
import { HARNESS_DISPLAY_ORDER } from "./acp";
import {
	type ConnectionInputs,
	connectionsOf,
	hostedCredentialsFrom,
	pageHostedCell,
	machineCell,
	pageInputsOf,
	paidBy,
	runPayer,
} from "./connections-page";

// The agreement below judges tens of thousands of runs, each three ways.
vi.setConfig({ testTimeout: 120_000 });
import { credentialRows } from "./connection-rows";

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
const hostedProfile = { id: "e2b-open" as const, available: true, platformKeys: true as const };

const MODELS = {
	openai: ["gpt-6.1-sol"],
	anthropic: ["claude-sonnet-5-5"],
	google: ["gemini-3-pro"],
	openrouter: ["qwen/qwen3-coder"],
} as const;
const key = (
	provider: ModelProviderStatus["provider"],
	over: Partial<ModelProviderStatus> = {},
): ModelProviderStatus => ({
	provider,
	last4: "4f2a",
	addedAt: 1,
	checkedAt: 1,
	ok: true,
	models: [...MODELS[provider]],
	...over,
});
const plan = (provider: ModelPlanStatus["provider"], over: Partial<ModelPlanStatus> = {}): ModelPlanStatus => ({
	provider,
	account: "a@b.com",
	addedAt: 1,
	checkedAt: 1,
	ok: true,
	health: "ok",
	limitedUntil: null,
	resetKnown: false,
	windows: [],
	healthAt: null,
	...(provider === "openai" && { models: ["gpt-5.5-codex"] }),
	...over,
});
/** An OpenAI key that offers the ChatGPT plan's model, so it can pay for it in the plan's place. */
const openaiBoth = key("openai", { models: ["gpt-6.1-sol", "gpt-5.5-codex"] });
const limited = { health: "limited" as const, limitedUntil: NOW + HOUR, resetKnown: true };
const stopped = { health: "invalid" as const };
const choose = (harness: "windlass" | "claude" | "codex", payWith: PayWithChoice["payWith"]): PayWithChoice[] => [
	{ harness, payWith, whenLimited: null, updatedAt: 1 },
];

/** An account as the server reads it; the ChatGPT plan's row is there only while the sign-in is. */
const account = (over: Partial<PayingAccount> = {}): PayingAccount => ({
	keys: [],
	plans: [],
	plansAllowed: true,
	payWith: [],
	machinesOffered: true,
	hostedProfile,
	...over,
});

const profile = (id: SandboxProfile["id"]): SandboxProfile => ({
	id,
	summary: "",
	layers: [],
	commandNetwork: true,
	available: true,
});
/** An agent as the machine's runner reports it, before the server applies the account to it. */
type Reported = Omit<NonNullable<MachineSummary["harnesses"]>[number], "paysWith" | "platformKeys" | "machineSignIns">;
const agent = (id: Reported["id"], signIn: Reported["signIn"], over: Partial<Reported> = {}): Reported => ({
	id,
	adapter: "",
	image: "",
	signIn,
	modes: ["default"],
	...over,
});
/** A machine as its runner reports it: the server lists it for each account (`listedFor`). */
type Report = { agents: Reported[]; warnings?: MachineSummary["warnings"] };
/** Codex signed in with ChatGPT on the machine, Claude Code there with no login of its own (Pay with decides). */
const laptop: Report = {
	agents: [agent("codex", "token", { method: "chatgpt" }), agent("claude", "none", { method: "subscription" })],
};
/** Each agent signed in on the machine with a login of its own. */
const everyAgent: Report = {
	agents: [
		agent("claude", "token", { method: "subscription" }),
		agent("codex", "token", { method: "chatgpt" }),
		agent("opencode", "token", { method: "api-key" }),
	],
};
/** Codex and Claude Code on the machine with no login of their own: Pay with decides there as hosted. */
const throughPlatform: Report = { agents: [agent("codex", "none"), agent("claude", "none")] };
/** The same, behind a runner too old for the platform: refused at the launch. */
const outdated: Report = { ...throughPlatform, warnings: [{ kind: "outdated" }] };

/**
 * The machine as the server lists it to this account (pay-with.ts `listedPaying`): its checked keys and the plans
 * usable on a machine applied to each agent the runner reported, as its Pay with choice leaves them.
 */
function listedFor(a: PayingAccount, report: Report): MachineSummary {
	const saved = a.keys.filter(k => k.ok).map(k => k.provider);
	// As user-machines.ts `machinePlans`: usable on a machine, and not one that stopped working.
	const usable = a.plans
		.filter(p => p.ok && p.health !== "invalid" && planAllowedAt(p.provider, a.plansAllowed, true))
		.map(p => p.provider);
	return {
		machineId: "m1",
		name: "laptop",
		os: "linux",
		arch: "x64",
		runnerVersion: "1.0.0",
		status: "online",
		since: 1,
		agents: 0,
		sandboxes: [],
		freeDiskBytes: null,
		profile: profile("docker-hardened"),
		sendSecrets: false,
		warnings: report.warnings ?? [],
		egress: "open",
		harnesses: report.agents.map(entry => listedPaying(entry, saved, usable, a.payWith)),
	};
}

type Fixture = { account: PayingAccount; machines: Report[]; catalog?: "unreadable" };
const fixture = (a: PayingAccount, machines: Report[] = [], catalog?: "unreadable"): Fixture => ({
	account: a,
	machines,
	...(catalog && { catalog }),
});
const chatgpt = (over: Partial<ModelPlanStatus> = {}) => plan("openai", over);
const claude = (over: Partial<ModelPlanStatus> = {}) => plan("anthropic", over);
const failed = { ok: false };

const accounts: [string, Fixture][] = [
	["the ChatGPT sign-in", fixture(account({ plans: [chatgpt()] }))],
	["the ChatGPT sign-in, plans off", fixture(account({ plans: [chatgpt()], plansAllowed: false }))],
	[
		"the ChatGPT sign-in, plans off, an Anthropic key",
		fixture(account({ plans: [chatgpt()], plansAllowed: false, keys: [key("anthropic")] })),
	],
	[
		"the ChatGPT sign-in, plans off, a deployment without machines",
		fixture(account({ plans: [chatgpt()], plansAllowed: false, machinesOffered: false })),
	],
	["the ChatGPT sign-in, its catalog unreadable", fixture(account({ plans: [chatgpt()] }), [], "unreadable")],
	["a ChatGPT plan limited until a time", fixture(account({ plans: [chatgpt(limited)] }))],
	["a ChatGPT plan limited, and an OpenAI key", fixture(account({ plans: [chatgpt(limited)], keys: [key("openai")] }))],
	[
		"a ChatGPT plan that stopped working, on a machine",
		fixture(account({ plans: [chatgpt(stopped)] }), [throughPlatform]),
	],
	["a ChatGPT plan limited, on a machine", fixture(account({ plans: [chatgpt(limited)] }), [throughPlatform])],
	["an OpenAI key", fixture(account({ keys: [key("openai")] }))],
	["an Anthropic key", fixture(account({ keys: [key("anthropic")] }))],
	["a Gemini key Windlass has no model of", fixture(account({ keys: [key("google")] }))],
	[
		"a Gemini key with a Windlass model",
		fixture(account({ keys: [key("google", { windlassModels: ["gemini-3-pro"] })] })),
	],
	["an OpenRouter key", fixture(account({ keys: [key("openrouter")] }))],
	["an Anthropic key whose check failed", fixture(account({ keys: [key("anthropic", { ok: false })] }))],
	[
		"several keys",
		fixture(account({ keys: [key("openai"), key("anthropic"), key("google", { windlassModels: ["gemini-3-pro"] })] })),
	],
	["a Claude plan", fixture(account({ plans: [claude()] }))],
	["a Claude plan and an Anthropic key", fixture(account({ plans: [claude()], keys: [key("anthropic")] }))],
	["a Claude plan limited until a time", fixture(account({ plans: [claude(limited)] }))],
	[
		"a Claude plan limited, and an Anthropic key",
		fixture(account({ plans: [claude(limited)], keys: [key("anthropic")] })),
	],
	["a Claude plan that stopped working", fixture(account({ plans: [claude(stopped)] }))],
	[
		"a Claude plan that stopped working, on a machine",
		fixture(account({ plans: [claude(stopped)] }), [throughPlatform]),
	],
	["a Claude plan whose check failed", fixture(account({ plans: [claude(failed)] }))],
	["a Claude plan whose check failed, plans off", fixture(account({ plans: [claude(failed)], plansAllowed: false }))],
	[
		"a Claude plan whose check failed, and an Anthropic key",
		fixture(account({ plans: [claude(failed)], keys: [key("anthropic")] })),
	],
	[
		"a Claude plan whose check failed, plans off, and an Anthropic key",
		fixture(account({ plans: [claude(failed)], plansAllowed: false, keys: [key("anthropic")] })),
	],
	["a Claude plan whose check failed, on a machine", fixture(account({ plans: [claude(failed)] }), [laptop])],
	["Key only with a Claude plan and no key", fixture(account({ plans: [claude()], payWith: choose("claude", "key") }))],
	[
		"Key only with a Claude plan and a key",
		fixture(account({ plans: [claude()], keys: [key("anthropic")], payWith: choose("claude", "key") })),
	],
	[
		"Plan only with a key and no plan",
		fixture(account({ keys: [key("anthropic")], payWith: choose("claude", "plan") })),
	],
	[
		"Plan only with a Claude plan and a key",
		fixture(account({ plans: [claude()], keys: [key("anthropic")], payWith: choose("claude", "plan") })),
	],
	[
		"Codex Key only with the ChatGPT sign-in",
		fixture(account({ plans: [chatgpt()], payWith: choose("codex", "key") })),
	],
	// Windlass has the choice every plan agent has; `openaiBoth` is a key that offers the plan's model.
	[
		"Windlass Key only with the ChatGPT sign-in and an OpenAI key",
		fixture(account({ plans: [chatgpt()], keys: [openaiBoth], payWith: choose("windlass", "key") })),
	],
	[
		"Windlass Key only with the ChatGPT sign-in and no key",
		fixture(account({ plans: [chatgpt()], payWith: choose("windlass", "key") })),
	],
	[
		"Windlass Key only, on a machine",
		fixture(account({ plans: [chatgpt()], keys: [openaiBoth], payWith: choose("windlass", "key") }), [laptop]),
	],
	[
		"Windlass Plan only with the ChatGPT sign-in and an OpenAI key",
		fixture(account({ plans: [chatgpt()], keys: [openaiBoth], payWith: choose("windlass", "plan") })),
	],
	[
		"Windlass Plan only with an OpenAI key and no plan",
		fixture(account({ keys: [openaiBoth], payWith: choose("windlass", "plan") })),
	],
	[
		"Windlass Plan only with a ChatGPT plan that stopped working, on a machine",
		fixture(account({ plans: [chatgpt(stopped)], keys: [openaiBoth], payWith: choose("windlass", "plan") }), [laptop]),
	],
	[
		"Windlass Plan first, then key, saved, with a ChatGPT plan that stopped working",
		fixture(account({ plans: [chatgpt(stopped)], keys: [openaiBoth], payWith: choose("windlass", "plan-then-key") })),
	],
	[
		"Windlass Plan first, then key, saved, with a limited ChatGPT plan",
		fixture(account({ plans: [chatgpt(limited)], keys: [openaiBoth], payWith: choose("windlass", "plan-then-key") })),
	],
	[
		"Windlass with no choice saved, a ChatGPT plan that stopped working and an OpenAI key, on a machine",
		fixture(account({ plans: [chatgpt(stopped)], keys: [openaiBoth] }), [laptop]),
	],
	["a Claude plan, on a machine behind an outdated runner", fixture(account({ plans: [claude()] }), [outdated])],
	[
		"the ChatGPT sign-in, on a machine where Codex is missing",
		fixture(account({ plans: [chatgpt()] }), [{ agents: [agent("claude", "none")] }]),
	],
	["nothing", fixture(account())],
	["a machine with Codex signed in", fixture(account(), [laptop])],
	["a machine with each agent signed in", fixture(account(), [everyAgent])],
	[
		"a machine and the ChatGPT sign-in, plans off",
		fixture(account({ plans: [chatgpt()], plansAllowed: false }), [laptop]),
	],
];

// ---- the server's side ---------------------------------------------------------------------------------------------

/** Whether the ChatGPT plan is connected and usable (credentials/plans.ts `chatgptPlanUsable`). */
const chatgptUsable = (a: PayingAccount) => a.plans.some(p => p.provider === "openai" && p.ok);

/**
 * Windlass's model with none chosen at a place, as the server lists it there (signin.ts `modelsOf` with the place):
 * the keys' list where the sign-in cannot pay there, else the account's list (the plan's, a stand-in where its catalog
 * cannot be read, or signed out) with the keys' models; its default is what runs.
 */
function windlassModelAt(f: Fixture, onMachine: boolean): string {
	const { plansAllowed, keys, plans } = f.account;
	const signedIn = plans.some(p => p.provider === "openai");
	const stoppedPlan = plans.some(p => p.provider === "openai" && p.ok && p.health === "invalid");
	const listed: ModelList = signedIn
		? f.catalog === "unreadable"
			? standInModels("unavailable")
			: {
					source: "account",
					models: [{ id: "gpt-5.5-codex", name: null, efforts: [] }],
					defaultModel: "gpt-5.5-codex",
					fetchedAt: 1,
				}
		: standInModels("signed-out");
	// Pay with's "Key only" lists the keys' models alone, "Plan only" none of them (`modelsOf`).
	const narrowed = narrowingChoice(f.account.payWith, "windlass");
	return (
		unpaidPlanModels(plansAllowed, onMachine, keys, stoppedPlan, signedIn, narrowed) ??
		windlassModels(listed, narrowed === "plan" ? [] : keys)
	).defaultModel;
}

/** What the server pays with for `harness` at a place, from the fixture alone. */
function serverPays(harness: HarnessId, f: Fixture, place: "hosted" | MachineSummary): Paying {
	const onMachine = place !== "hosted";
	return whatPays(f.account, {
		agent: harness,
		place: place === "hosted" ? { kind: "hosted" } : { kind: "machine", machine: place },
		...(harness === "windlass" && { model: windlassModelAt(f, onMachine) }),
		at: NOW,
	});
}

/** A server answer in terms both sides share: the row that pays (a limited plan the item waits for included), the machine's own sign-in, or nothing. */
function said(paying: Paying): string {
	if ("waits" in paying) return `plan-${paying.plan}`;
	if ("pays" in paying)
		return paying.pays === "machine" ? "machine" : `${paying.pays.plan ? "plan" : "key"}-${paying.pays.provider}`;
	return "nothing";
}

// ---- the page's side -----------------------------------------------------------------------------------------------

/** The fixture as the page receives it: the shared hook's own mapping (`connectionInputsOf`), then the page's. */
const inputsOf = (f: Fixture): ConnectionInputs => {
	const signedIn = f.account.plans.some(p => p.provider === "openai");
	const shared = connectionInputsOf(
		{ keys: f.account.keys, plans: { allowed: f.account.plansAllowed, plans: [...f.account.plans] } },
		{ status: { connected: signedIn }, error: null },
		false,
		f.account.machinesOffered,
	);
	const inputs = pageInputsOf(shared, {
		demo: false,
		hostedProfile: f.account.hostedProfile ?? null,
		payWith: f.account.payWith,
	});
	if (!inputs) throw new Error("the page has nothing to read");
	return inputs;
};

/** The fixture's machines, as the server lists them to its account. */
const machinesOf = (f: Fixture) => f.machines.map(report => listedFor(f.account, report));

/** What the page says pays for `harness` at a place, in the same terms. */
function pageSays(harness: HarnessId, f: Fixture, place: "hosted" | MachineSummary): string {
	const inputs = inputsOf(f);
	const cell = place === "hosted" ? pageHostedCell(harness, inputs, NOW) : machineCell(harness, place, inputs, NOW);
	if (cell.state === "machine") return "machine";
	if (cell.state !== "plan" && cell.state !== "key") return "nothing";
	const payer = paidBy(harness, undefined, place === "hosted" ? "hosted" : "machine", inputs, NOW);
	return payer ? `${payer.plan ? "plan" : "key"}-${payer.provider}` : "nothing";
}

describe("the page says what the server would do", () => {
	it.each(accounts)("for each agent, hosted and on a machine, with %s", (_, f) => {
		for (const harness of HARNESS_DISPLAY_ORDER)
			for (const place of ["hosted" as const, ...machinesOf(f)]) {
				const where = place === "hosted" ? "hosted" : place.name;
				const server = serverPays(harness, f, place);
				expect([harness, where, pageSays(harness, f, place)]).toEqual([harness, where, said(server)]);
				// A plan the item waits for is badged as limited on the page.
				if ("waits" in server) {
					const inputs = inputsOf(f);
					const cell =
						place === "hosted" ? pageHostedCell(harness, inputs, NOW) : machineCell(harness, place, inputs, NOW);
					expect([harness, where, cell.badge?.tone]).toEqual([harness, where, "warn"]);
				}
			}
	});

	it.each(accounts)("for what each plan and key runs on Hosted, both ways, with %s", (_, f) => {
		for (const row of credentialRows(inputsOf(f), null, machinesOf(f))) {
			if (row.state !== "on") continue;
			// That credential alone, Pay with as saved: the agents the server pays for with it (or waits on it for).
			const alone: Fixture = {
				...f,
				account: {
					...f.account,
					keys: row.kind === "key" ? f.account.keys.filter(k => k.provider === row.provider) : [],
					plans: row.kind === "plan" ? f.account.plans.filter(p => p.provider === row.provider) : [],
				},
			};
			const server = HARNESS_DISPLAY_ORDER.filter(harness => said(serverPays(harness, alone, "hosted")) === row.id);
			expect([row.id, [...row.runs, ...row.backupFor].sort()]).toEqual([row.id, [...server].sort()]);
		}
	});

	it.each(accounts)("for the run line's agent, place and payer, with %s", (_, f) => {
		const connections = {
			credentials: hostedCredentialsOf(f.account.keys, f.account.plans, f.account.plansAllowed),
			chatgpt: { connected: chatgptUsable(f.account), plansAllowed: f.account.plansAllowed },
			machines: machinesOf(f),
			hosted: hostedProfile,
		};
		const chosen = connectedDefault(connections);
		const place = (chosen.place && machinesOf(f).find(m => m.machineId === chosen.place?.machine)) || "hosted";
		const model = chosen.harness === "windlass" ? windlassModelAt(f, place !== "hosted") : null;
		const server = said(serverPays(chosen.harness, f, place));
		const line = runPayer(chosen.harness, model, place, inputsOf(f), NOW);
		expect([chosen.harness, line.paid?.paying]).toEqual([chosen.harness, server !== "nothing"]);
		if (server !== "nothing" && server !== "machine") expect(line.row).toBe(server);
	});
});

// ---- launch, plan approval and the turn agree (one rule, pay-with.ts) ---------------------------------------------

/**
 * One rule for what pays: for every account enumerated (its plan, its keys, whether plans may pay on Hosted, its Pay
 * with and at-the-limit choices, a login kept on the machine), every agent, both places and every kind of work, the
 * launch check (availability.ts with the inputs the launch passes, and a machine as listed, `listedPaying`), plan
 * approval (the same check for a part) and the turn (paying.ts `whatPays` with no launch to judge, which calls
 * pay-with.ts `turnPayerDecision`) agree on whether the run is paid for; and the default (`connectedDefault`) is an
 * agent and place launch accepts, or one whose refusal names the cause. A limited plan the item waits for is paid.
 */
describe("launch, plan approval and the turn agree on every enumerated account", () => {
	const AGENTS: readonly HarnessId[] = [DEFAULT_AGENT, ...Object.values(machineHarnesses).map(agent => agent.id)];
	const PLAN_STATES = ["usable", "limited", "check-failed", "stopped", "absent"] as const;
	const KEY_STATES = ["present", "absent", "check-failed", "no-windlass-model"] as const;
	const PAY_WITH_STATES = ["unset", ...PAY_WITH] as const;
	const LIMITED_STATES = [null, ...WHEN_LIMITED] as const;
	const WORK = [
		{ name: "session", role: "session", origin: "interactive" },
		{ name: "item", role: "quick", origin: "item" },
		{ name: "part", role: "part", origin: "item" },
	] as const;
	const AT = 1_000_000;
	/** Every plan provider an agent record names. */
	const PLAN_PROVIDERS: readonly PlanProvider[] = [
		...new Set(Object.values(machineHarnesses).flatMap(agent => agent.planProviders)),
	];

	interface Account {
		plan: (typeof PLAN_STATES)[number];
		/** Which plans are connected: every plan provider's, or one alone. */
		plans: "all" | PlanProvider;
		keys: (typeof KEY_STATES)[number];
		plansAllowed: boolean;
		payWith: (typeof PAY_WITH_STATES)[number];
		whenLimited: (typeof LIMITED_STATES)[number];
	}

	function* accounts(): Generator<Account> {
		for (const plan of PLAN_STATES)
			for (const plans of plan === "absent" ? (["all"] as const) : (["all", ...PLAN_PROVIDERS] as const))
				for (const keys of KEY_STATES)
					for (const plansAllowed of [true, false])
						for (const payWith of PAY_WITH_STATES)
							for (const whenLimited of LIMITED_STATES) {
								// An at-the-limit choice is saved with a Pay with choice only.
								if (payWith === "unset" && whenLimited !== null) continue;
								yield { plan, plans, keys, plansAllowed, payWith, whenLimited };
							}
	}

	const name = (a: Account) =>
		`plan=${a.plan}(${a.plans}) keys=${a.keys} plans=${a.plansAllowed ? "on" : "off"} payWith=${a.payWith}/${a.whenLimited ?? "-"}`;

	function planStatuses(a: Account): ModelPlanStatus[] {
		if (a.plan === "absent") return [];
		return PLAN_PROVIDERS.filter(provider => a.plans === "all" || a.plans === provider).map(provider => ({
			provider,
			account: null,
			addedAt: 0,
			checkedAt: 0,
			ok: a.plan !== "check-failed",
			health: a.plan === "limited" ? "limited" : a.plan === "stopped" ? "invalid" : "ok",
			limitedUntil: a.plan === "limited" ? AT + 60_000 : null,
			resetKnown: a.plan === "limited",
			windows: [],
			healthAt: null,
		}));
	}

	/** The keys: one of every provider (OpenAI's lists Windlass a model, Google's none), only a Google one, or none. */
	function keyStatuses(a: Account): ModelProviderStatus[] {
		const key = (provider: ModelProviderStatus["provider"], ok: boolean): ModelProviderStatus => ({
			provider,
			last4: "abcd",
			addedAt: 0,
			checkedAt: 0,
			ok,
			models:
				provider === "openai" ? ["gpt-5.5"] : provider === "anthropic" ? ["claude-sonnet-4-5"] : ["gemini-2.5-pro"],
			windlassModels: provider === "google" ? [] : undefined,
		});
		if (a.keys === "absent") return [];
		if (a.keys === "no-windlass-model") return [key("google", true)];
		return (["anthropic", "openai", "google"] as const).map(provider => key(provider, a.keys === "present"));
	}

	const choices = (a: Account): PayWithChoice[] =>
		a.payWith === "unset"
			? []
			: PAY_WITH_HARNESSES.map(harness => ({
					harness,
					payWith: a.payWith as PayWithChoice["payWith"],
					whenLimited: a.whenLimited,
					updatedAt: 1,
				}));

	/** What the web reads (useConnectionInputs): the keys, the plans, the ChatGPT sign-in as usable, Pay with. */
	function inputsOf(a: Account): ConnectionInputs {
		const plans = planStatuses(a);
		return {
			keys: keyStatuses(a),
			plans: { allowed: a.plansAllowed, plans },
			chatgpt: plans.some(p => p.provider === "openai" && p.ok),
			canConnectChatgpt: true,
			machinesOffered: true,
			...(a.payWith !== "unset" && { payWith: choices(a) }),
		};
	}

	/** The plans a machine's agents pay with (user-machines.ts `machinePlans`): usable there, not stopped. */
	const machinePlans = (a: Account): PlanProvider[] =>
		planStatuses(a)
			.filter(p => p.ok && p.health !== "invalid" && (a.plansAllowed || p.provider === "openai"))
			.map(p => p.provider);

	const MACHINE = { id: MACHINE_PROFILE, available: true, platformKeys: true as const };
	const HOSTED = { id: "e2b-open" as SandboxProfileId, available: true, platformKeys: true as const };

	/** A machine whose runner reports every agent, with or without a login of its own there, the account's listing applied. */
	function machineOf(a: Account, ownLogin: boolean): MachineSummary {
		const keys = keyStatuses(a)
			.filter(k => k.ok)
			.map(k => k.provider);
		return {
			machineId: "m_1",
			name: "bench",
			os: "linux",
			arch: "x64",
			status: "online",
			warnings: [],
			egress: "open",
			profile: MACHINE,
			harnesses: Object.values(machineHarnesses).map(agent =>
				listedPaying(
					{
						id: agent.id,
						signIn: ownLogin ? "token" : "none",
						keyRelay: true as const,
						modes: [itemModeOf(agent.id) ?? "default"],
						...(ownLogin && agent.id === "opencode" && { machineProviders: ["free"] }),
					},
					keys,
					machinePlans(a),
					choices(a),
				),
			),
		} as unknown as MachineSummary;
	}

	/** Windlass's list at a place (signin.ts `modelsOf`): the keys' models where the ChatGPT plan cannot pay there. */
	function windlassList(a: Account, onMachine: boolean): ModelList {
		const keys = keyStatuses(a);
		const signedIn = inputsOf(a).chatgpt;
		const account: ModelList = signedIn
			? {
					source: "account",
					models: [{ id: "gpt-5.5", name: null, efforts: [] }],
					defaultModel: "gpt-5.5",
					fetchedAt: 0,
				}
			: standInModels("signed-out");
		const stopped = planStatuses(a).some(p => p.provider === "openai" && p.ok && p.health === "invalid");
		const narrowed = narrowingChoice(choices(a), "windlass");
		return (
			unpaidPlanModels(a.plansAllowed, onMachine, keys, stopped, signedIn, narrowed) ??
			windlassModels(account, narrowed === "plan" ? [] : keys)
		);
	}

	/** The payment refusals: what launch says when nothing pays. Any other refusal is about the place, not payment. */
	const PAYMENT = new Set([
		"nothing_pays",
		"windlass_not_connected",
		"chatgpt_plan_off",
		"plan_stopped",
		"not_signed_in",
		"model_not_payable",
	]);

	type Launch = { judged: false } | { judged: true; paid: boolean; text: string };

	function launch(a: Account, agent: HarnessId, place: "hosted" | MachineSummary, role: Role): Launch {
		const onMachine = place !== "hosted";
		const inputs = inputsOf(a);
		const where = onMachine
			? ({ kind: "machine", machine: place } as const)
			: ({ kind: "hosted", profile: HOSTED } as const);
		let verdict: Availability;
		if (!machineHarness(agent)) {
			const credentials = windlassCredentials(connectionsOf(inputs, [], null), onMachine, true);
			verdict = availability({ agent, role, place: where, credentials, repo: false });
			if (verdict.ok) {
				const unpaid = windlassLaunchRefusal(credentials, windlassList(a, onMachine), undefined);
				if (unpaid) return { judged: true, paid: false, text: unpaid };
			}
		} else {
			// As user.ts `makeSession` and placement.ts pass it: Hosted's credentials with Pay with; a machine's listing.
			const credentials = onMachine
				? { keys: [], payWith: inputs.payWith }
				: credentialsOf(hostedCredentialsFrom(inputs), inputs.payWith);
			verdict = availability({ agent, role, place: where, credentials, repo: false });
		}
		if (verdict.ok) {
			const note = verdict.notes.find(n => n.code === "first_prompt_refused");
			return note ? { judged: true, paid: false, text: note.message } : { judged: true, paid: true, text: "" };
		}
		if (!PAYMENT.has(verdict.code)) return { judged: false };
		return { judged: true, paid: false, text: refusalText(verdict) };
	}

	type Turn = { paid: boolean; waits?: boolean; text: string };

	/** The account as the server reads it (paying.ts `PayingAccount`), with no hosted profiles: Hosted's launch is not judged. */
	const payingOf = (a: Account): PayingAccount => ({
		keys: keyStatuses(a),
		plans: planStatuses(a),
		plansAllowed: a.plansAllowed,
		payWith: choices(a),
		machinesOffered: true,
	});

	/**
	 * The turn alone, as the server's one answer gives it (paying.ts `whatPays`, which calls pay-with.ts's rule and the
	 * steps agent-session.ts `turnCredential` takes around it): on Hosted with no launch to judge; on a machine through the
	 * platform where Pay with decides there (Windlass, and a plan agent with no login of its own). An agent paid by its
	 * own sign-in on the machine is read from the machine as listed, which includes its launch check.
	 */
	function turn(
		a: Account,
		agent: HarnessId,
		place: "hosted" | MachineSummary,
		origin: "interactive" | "item",
		ownLogin = false,
		role: Role = origin === "item" ? "quick" : "session",
	): Turn {
		const onMachine = place !== "hosted";
		const windlass = !machineHarness(agent);
		const viaPlatform = windlass || machinePaysWith(agent, { signIn: ownLogin ? "token" : "none" });
		const paying = whatPays(payingOf(a), {
			agent,
			place: !onMachine ? { kind: "hosted" } : viaPlatform ? { kind: "machine" } : { kind: "machine", machine: place },
			...(windlass && { model: windlassList(a, onMachine).defaultModel }),
			origin,
			role,
			at: AT,
		});
		if ("refused" in paying) return { paid: false, text: paying.refused };
		if ("waits" in paying) return { paid: true, waits: true, text: paying.waits };
		if ("asks" in paying) return { paid: true, waits: true, text: paying.asks };
		return { paid: true, text: "" };
	}

	interface Case {
		account: Account;
		agent: HarnessId;
		place: "hosted" | "machine" | "machine-own-login";
		work: (typeof WORK)[number];
	}

	function* cases(): Generator<Case> {
		for (const account of accounts())
			for (const agent of AGENTS)
				for (const place of ["hosted", "machine", "machine-own-login"] as const)
					for (const work of WORK) yield { account, agent, place, work };
	}

	const placeOf = (c: Case) =>
		c.place === "hosted" ? "hosted" : machineOf(c.account, c.place === "machine-own-login");

	describe("launch, plan approval and the turn", () => {
		it("agree on whether every enumerated run is paid for", () => {
			let judged = 0;
			const disagreements: string[] = [];
			for (const c of cases()) {
				const place = placeOf(c);
				const atLaunch = launch(c.account, c.agent, place, c.work.role);
				if (!atLaunch.judged) continue;
				judged++;
				const atTurn = turn(c.account, c.agent, place, c.work.origin, c.place === "machine-own-login", c.work.role);
				if (atLaunch.paid !== atTurn.paid)
					disagreements.push(
						`${name(c.account)} ${c.agent} ${c.place} ${c.work.name}: launch ${atLaunch.paid ? "paid" : `refuses “${atLaunch.text}”`}, turn ${atTurn.paid ? "paid" : `refuses “${atTurn.text}”`}`,
					);
			}
			expect(disagreements.slice(0, 10)).toEqual([]);
			expect(judged).toBeGreaterThan(10_000);
		});

		it("names a Pay with choice that leaves nothing as the cause, at launch and at the turn alike", () => {
			const keyOnly: Account = {
				plan: "usable",
				plans: "all",
				keys: "absent",
				plansAllowed: true,
				payWith: "key",
				whenLimited: null,
			};
			const planOnly: Account = { ...keyOnly, plan: "absent", keys: "present", payWith: "plan" };
			for (const agent of PAY_WITH_HARNESSES) {
				const atLaunch = launch(keyOnly, agent, "hosted", "session");
				const atTurn = turn(keyOnly, agent, "hosted", "interactive");
				expect(atLaunch).toMatchObject({
					paid: false,
					text: expect.stringContaining("is set to pay with your key only"),
				});
				expect(atTurn.text).toBe(atLaunch.judged ? atLaunch.text : "");
				const plan = launch(planOnly, agent, "hosted", "quick");
				expect(plan).toMatchObject({ paid: false, text: expect.stringContaining("is set to pay with your plan only") });
				expect(turn(planOnly, agent, "hosted", "item").text).toBe(plan.judged ? plan.text : "");
			}
		});

		it("takes a limited plan where items wait for paid, waiting", () => {
			const limited: Account = {
				plan: "limited",
				plans: "all",
				keys: "absent",
				plansAllowed: true,
				payWith: "plan",
				whenLimited: "wait",
			};
			for (const agent of PAY_WITH_HARNESSES) {
				expect(launch(limited, agent, "hosted", "quick")).toMatchObject({ paid: true });
				expect(turn(limited, agent, "hosted", "item")).toMatchObject({ paid: true, waits: true });
			}
		});
	});

	describe("the default agent and place", () => {
		it("is one launch accepts, or comes with a refusal that names what to change", () => {
			const wrong: string[] = [];
			for (const account of accounts())
				for (const ownLogin of [false, true])
					for (const work of WORK) {
						const machine = machineOf(account, ownLogin);
						const inputs = inputsOf(account);
						const connections = connectionsOf(inputs, [machine], HOSTED);
						const chosen = connectedDefault(connections, {}, work.role);
						const place = chosen.place ? machine : "hosted";
						const atLaunch = launch(account, chosen.harness, place, work.role);
						if (!atLaunch.judged || atLaunch.paid) continue;
						if (!atLaunch.text) wrong.push(`${name(account)} ${work.name}: refused with no sentence`);
						// Where only Pay with keeps an agent from running, the refusal names the choice.
						const unset = connectedDefault({ ...connections, payWith: undefined }, {}, work.role);
						const unsetLaunch = launch(
							{ ...account, payWith: "unset", whenLimited: null },
							unset.harness,
							unset.place ? machineOf({ ...account, payWith: "unset", whenLimited: null }, ownLogin) : "hosted",
							work.role,
						);
						if (unsetLaunch.judged && unsetLaunch.paid && !atLaunch.text.includes("is set to pay with"))
							wrong.push(
								`${name(account)} ownLogin=${ownLogin} ${work.name}: ${chosen.harness} refused “${atLaunch.text}”`,
							);
					}
			expect(wrong.slice(0, 10)).toEqual([]);
		});

		it("never picks an agent its Pay with choice leaves nothing to pay for, and says what to change", () => {
			// A Claude plan alone, Claude Code set to "Key only", no key: nothing pays for anything.
			const keyOnly: Account = {
				plan: "usable",
				plans: "anthropic",
				keys: "absent",
				plansAllowed: true,
				payWith: "key",
				whenLimited: null,
			};
			const connections = connectionsOf(inputsOf(keyOnly), [], HOSTED);
			for (const work of WORK) {
				const chosen = connectedDefault(connections, {}, work.role);
				const atLaunch = launch(keyOnly, chosen.harness, "hosted", work.role);
				expect(atLaunch).toMatchObject({
					paid: false,
					text: expect.stringContaining("is set to pay with your key only"),
				});
			}
		});
	});
});
