/**
 * The Connections page against the server, account by account. Each account is a raw fixture in the server's own
 * shapes (`PayingAccount`: key and plan statuses as the user actor lists them, Pay with choices, the deployment's
 * profiles); the server's side is the server's functions alone: what pays (paying.ts `whatPays`, which the launch
 * check and the turn's payer are built from), the default agent and place (`connectedDefault`, over the server's
 * `hostedCredentialsOf`), and Windlass's model as the server lists it at the place (`unpaidPlanModels`,
 * `windlassModels`, in `modelsOf`'s order). The page's side is its cells, rows and run line, from the same fixture as
 * state/connections.ts hands it over.
 */
import type {
	HarnessId,
	MachineSummary,
	ModelList,
	ModelPlanStatus,
	ModelProviderStatus,
	PayWithChoice,
	SandboxProfile,
} from "@contract";
import { describe, expect, it } from "vitest";
import { standInModels, unpaidPlanModels } from "../../../server/src/account-models.js";
import { hostedCredentialsOf, type Paying, type PayingAccount, whatPays } from "../../../server/src/paying.js";
import { connectedDefault } from "../../../server/src/sandbox/connected-default.js";
import { listedHarness, planAllowedAt, windlassModels } from "../../../server/src/sandbox/harnesses.js";
import { connectionInputsOf } from "../state/connections";
import { HARNESS_DISPLAY_ORDER } from "./acp";
import { type ConnectionInputs, pageHostedCell, machineCell, pageInputsOf, paidBy, runPayer } from "./connections-page";
import { credentialRows } from "./connection-rows";

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
const hostedProfiles = [{ id: "e2b-open" as const, available: true, platformKeys: true as const }];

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
const limited = { health: "limited" as const, limitedUntil: NOW + HOUR, resetKnown: true };
const stopped = { health: "invalid" as const };
const choose = (harness: "claude" | "codex", payWith: PayWithChoice["payWith"]): PayWithChoice[] => [
	{ harness, payWith, whenLimited: null, updatedAt: 1 },
];

/** An account as the server reads it; the ChatGPT plan's row is there only while the sign-in is. */
const account = (over: Partial<PayingAccount> = {}): PayingAccount => ({
	keys: [],
	plans: [],
	plansAllowed: true,
	payWith: [],
	machinesOffered: true,
	hostedProfiles,
	...over,
});

const profile = (id: SandboxProfile["id"]): SandboxProfile => ({
	id,
	name: id,
	summary: "",
	layers: [],
	approval: "auto",
	commandNetwork: true,
	commandsCanReadAccessToken: false,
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
 * The machine as the server lists it to this account (harnesses.ts `listedHarness`): its checked keys and the plans
 * usable on a machine applied to each agent the runner reported.
 */
function listedFor(a: PayingAccount, report: Report): MachineSummary {
	const saved = a.keys.filter(k => k.ok).map(k => k.provider);
	const usable = a.plans.filter(p => p.ok && planAllowedAt(p.provider, a.plansAllowed, true)).map(p => p.provider);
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
		commandSandbox: null,
		freeDiskBytes: null,
		profiles: [profile("docker-hardened"), profile("docker-windlass-sandbox")],
		allowedProfiles: ["docker-hardened"],
		sendSecrets: false,
		warnings: report.warnings ?? [],
		egress: "open",
		harnesses: report.agents.map(entry => listedHarness(entry, saved, usable)),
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
	return (unpaidPlanModels(plansAllowed, onMachine, keys) ?? windlassModels(listed, keys)).defaultModel;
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
		hostedProfiles: f.account.hostedProfiles ?? null,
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
			hosted: hostedProfiles,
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
