/**
 * The Connections page against the server, account by account: what each plan and key runs, what pays for each agent
 * on Hosted and on a machine, and the run line's payer, each compared with the server's own functions: the launch
 * check (`availability`, `windlassRefusal`), the turn's payer (user-payer.ts `payerOf`), the default agent and place
 * (`connectedDefault`) and Windlass's model as the server lists it at the place (`modelsOf`, `windlassModelsAt`,
 * `runOf` holding the run to it).
 */
import type { HarnessId, MachineSummary, ModelList, ModelPlanStatus, ModelProviderStatus } from "@contract";
import { describe, expect, it } from "vitest";
import { standInModels } from "../../../server/src/account-models.js";
import { planPays } from "../../../server/src/pay-with.js";
import {
	availability,
	credentialsOf,
	windlassCredentials,
	windlassRefusal,
} from "../../../server/src/sandbox/availability.js";
import { connectedDefault } from "../../../server/src/sandbox/connected-default.js";
import {
	planAllowedAt,
	usesAccountModels,
	windlassModels,
	windlassProvider,
} from "../../../server/src/sandbox/harnesses.js";
import { HARNESS_DISPLAY_ORDER } from "./acp";
import { windlassModelsAt } from "./availability";
import {
	type ConnectionInputs,
	chatgptPlanUsable,
	connectionsOf,
	credentialRows,
	hostedCell,
	machineCell,
	paidBy,
	runPayer,
} from "./connections";
import { runOf } from "./run";

/**
 * The turn's payer (user-payer.ts `payerOf`), loaded by path: the user actor's module is the server's, typechecked by
 * the server's settings, not the web's.
 */
type TurnRef = { provider: string; plan?: true } | null;
type PayerOf = (c: unknown, context: unknown, session: unknown, model: string) => { ref: TurnRef };
const USER_PAYER = new URL("../../../server/src/actors/user-payer.ts", import.meta.url).pathname;
const { payerOf } = (await import(/* @vite-ignore */ USER_PAYER)) as { payerOf: PayerOf };

const profiles = [{ id: "e2b-open" as const, available: true, platformKeys: true as const }];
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
const account = (over: Partial<ConnectionInputs> = {}): ConnectionInputs => ({
	keys: [],
	plans: { allowed: true, plans: [] },
	chatgpt: false,
	canConnectChatgpt: true,
	machinesOffered: true,
	hostedProfiles: profiles,
	...over,
});
/** The ChatGPT sign-in, which pays only while its plan is usable (`chatgptPlanUsable`), as the page reads it. */
const chatgpt = (allowed: boolean, over: Partial<ModelPlanStatus> = {}, keys: ModelProviderStatus[] = []) => {
	const plans = { allowed, plans: [plan("openai", over)] };
	return account({ chatgpt: chatgptPlanUsable(true, plans), keys, plans });
};
/** A Claude plan whose last check Anthropic refused (`claudePlanCheck` writing `check_ok = 0`). */
const refusedClaude = (allowed: boolean, keys: ModelProviderStatus[] = []) =>
	account({ keys, plans: { allowed, plans: [plan("anthropic", { ok: false })] } });
const laptop = {
	machineId: "m1",
	name: "laptop",
	status: "online",
	os: "linux",
	arch: "x64",
	egress: "open",
	warnings: [],
	allowedProfiles: ["docker-hardened", "open"],
	profiles: [
		{ id: "docker-hardened", available: true },
		{ id: "open", available: true },
	],
	harnesses: [
		{ id: "codex", signIn: "token", method: "chatgpt", machineMethod: "chatgpt", modes: ["default"] },
		{ id: "claude", signIn: "none", method: "subscription", modes: ["default"] },
	],
} as unknown as MachineSummary;

const accounts: [string, ConnectionInputs, MachineSummary[]][] = [
	["the ChatGPT sign-in", chatgpt(true), []],
	["the ChatGPT sign-in, plans off", chatgpt(false), []],
	["the ChatGPT sign-in, plans off, an Anthropic key", chatgpt(false, {}, [key("anthropic")]), []],
	["a Claude plan whose check failed", refusedClaude(true), []],
	["a Claude plan whose check failed, plans off", refusedClaude(false), []],
	["a Claude plan whose check failed, and an Anthropic key", refusedClaude(true, [key("anthropic")]), []],
	["a Claude plan whose check failed, plans off, and an Anthropic key", refusedClaude(false, [key("anthropic")]), []],
	["a Claude plan whose check failed, on a machine", refusedClaude(true), [laptop]],
	["an OpenAI key", account({ keys: [key("openai")] }), []],
	["an Anthropic key", account({ keys: [key("anthropic")] }), []],
	["a Gemini key Windlass has no model of", account({ keys: [key("google")] }), []],
	["a Gemini key with a Windlass model", account({ keys: [key("google", { windlassModels: ["gemini-3-pro"] })] }), []],
	["an OpenRouter key", account({ keys: [key("openrouter")] }), []],
	["an Anthropic key whose check failed", account({ keys: [key("anthropic", { ok: false })] }), []],
	[
		"several keys",
		account({ keys: [key("openai"), key("anthropic"), key("google", { windlassModels: ["gemini-3-pro"] })] }),
		[],
	],
	["a Claude plan", account({ plans: { allowed: true, plans: [plan("anthropic")] } }), []],
	[
		"a Claude plan and an Anthropic key",
		account({ keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } }),
		[],
	],
	[
		"a Claude plan that stopped working",
		account({ plans: { allowed: true, plans: [plan("anthropic", { health: "invalid" })] } }),
		[],
	],
	["nothing", account(), []],
	["a machine with Codex signed in", account(), [laptop]],
	["a machine and the ChatGPT sign-in, plans off", chatgpt(false), [laptop]],
];

/**
 * The account's Windlass list as the server's `modelsOf` makes it with no place: the plan's while signed in, else
 * signed out.
 */
const accountList = (given: ConnectionInputs): ModelList =>
	windlassModels(
		given.chatgpt
			? {
					source: "account",
					models: [{ id: "gpt-5.5-codex", name: null, efforts: [] }],
					defaultModel: "gpt-5.5-codex",
					fetchedAt: 1,
				}
			: standInModels("signed-out"),
		given.keys,
	);

/** Windlass's model with none chosen at a place: the list the server shows there, the run held to it (`runOf`). */
function windlassModelAt(given: ConnectionInputs, onMachine: boolean): string | undefined {
	const offered = windlassModelsAt(accountList(given), given, onMachine);
	const run = runOf({ item: { harness: "windlass", place: onMachine ? "any-machine" : "hosted" }, offered });
	return run.model ?? offered?.defaultModel;
}

/** What the turn's start pays with (`payerOf`), with what `payerContext` would read for this account at the place. */
function turnPayer(harness: HarnessId, model: string | undefined, given: ConnectionInputs, onMachine: boolean) {
	const okKeys = given.keys.filter(one => one.ok);
	// Windlass on a key's model is paid by that key, which the turn takes with no Pay with rule.
	if (usesAccountModels(harness) && !planPays(harness, model)) {
		const provider = windlassProvider(model);
		return provider && okKeys.some(one => one.provider === provider) ? { provider } : null;
	}
	const usable = (provider: "openai" | "anthropic") => {
		const found = given.plans.plans.find(one => one.provider === provider && one.ok);
		if (provider === "openai" && !given.chatgpt) return null;
		return found && planAllowedAt(provider, given.plans.allowed, onMachine) ? { ...found, generation: "g" } : null;
	};
	const session = {
		id: "s1",
		harness,
		place: { kind: onMachine ? "machine" : "hosted" },
		item: { id: "i1" },
		status: "idle",
	};
	const c = {
		key: ["u_page"],
		vars: { sessions: new Map([["s1", session]]), items: { items: new Map([["i1", { origin: null }]]) } },
	};
	const answer = payerOf(
		c,
		{
			choices: [...(given.payWith ?? [])] as never,
			keys: okKeys.map(one => ({ provider: one.provider, generation: "g" })),
			offers: okKeys,
			keyOnce: new Set(),
			plans: new Map([
				["anthropic", usable("anthropic")],
				["openai", usable("openai")],
			]),
			at: Date.now(),
		},
		session as never,
		model ?? "default",
	);
	return answer.ref ? { provider: answer.ref.provider, ...(answer.ref.plan && { plan: true as const }) } : null;
}

/** What the server pays for `harness` with at a place: nothing where the launch check refuses, else the turn's payer. */
function serverPayer(harness: HarnessId, given: ConnectionInputs, place: "hosted" | MachineSummary) {
	const onMachine = place !== "hosted";
	const connections = connectionsOf(given, [], profiles);
	if (usesAccountModels(harness)) {
		const model = windlassModelAt(given, onMachine);
		if (windlassRefusal(windlassCredentials(connections, onMachine, true), model) !== null) return null;
		return turnPayer(harness, model, given, onMachine);
	}
	const launch = availability({
		agent: harness,
		role: "quick",
		place: place === "hosted" ? { kind: "hosted", profiles } : { kind: "machine", machine: place },
		credentials:
			place === "hosted" ? { ...credentialsOf(connections.credentials), payWith: given.payWith ?? [] } : { keys: [] },
	});
	if (!launch.ok) return null;
	// On a machine an agent signed in there pays with its own sign-in.
	return place === "hosted" ? turnPayer(harness, undefined, given, false) : { provider: "machine" };
}

/** The page's payer for an agent at a place, in the same terms. */
function pagePayer(harness: HarnessId, given: ConnectionInputs, place: "hosted" | MachineSummary) {
	const onMachine = place !== "hosted";
	const cell = place === "hosted" ? hostedCell(harness, given) : machineCell(harness, place, given);
	if (!["plan", "key", "machine"].includes(cell.state)) return null;
	if (!cell.account && onMachine) return { provider: "machine" };
	const model = usesAccountModels(harness) ? windlassModelAt(given, onMachine) : undefined;
	const payer = paidBy(harness, model, onMachine ? "machine" : "hosted", given);
	return payer && { provider: payer.provider, ...(payer.plan && { plan: true as const }) };
}

describe("the page says what the server would do", () => {
	it.each(accounts)("for each agent, hosted and on a machine, with %s", (_, given, machines) => {
		for (const harness of HARNESS_DISPLAY_ORDER)
			for (const place of ["hosted" as const, ...machines])
				expect([harness, place === "hosted" ? "hosted" : place.name, pagePayer(harness, given, place)]).toEqual([
					harness,
					place === "hosted" ? "hosted" : place.name,
					serverPayer(harness, given, place),
				]);
	});

	it.each(accounts)("for what each plan and key runs on Hosted, both ways, with %s", (_, given, machines) => {
		for (const row of credentialRows(given, null, machines)) {
			if (row.state !== "on") continue;
			// That credential alone: what the server would pay for with it, Pay with as saved.
			const alone =
				row.kind === "key"
					? {
							...given,
							chatgpt: false,
							plans: { ...given.plans, plans: [] },
							keys: given.keys.filter(one => one.provider === row.provider),
						}
					: {
							...given,
							keys: [],
							plans: { ...given.plans, plans: given.plans.plans.filter(one => one.provider === row.provider) },
						};
			const server = HARNESS_DISPLAY_ORDER.filter(harness => {
				const payer = serverPayer(harness, alone, "hosted");
				return payer?.provider === row.provider && (payer.plan === true) === (row.kind === "plan");
			});
			expect([row.id, [...row.runs, ...row.backupFor].sort()]).toEqual([row.id, server.sort()]);
		}
	});

	it.each(accounts)("for the run line's agent, place and payer, with %s", (_, given, machines) => {
		const chosen = connectedDefault(connectionsOf(given, machines, profiles));
		const run = runOf({ connections: connectionsOf(given, machines, profiles) });
		expect([run.agent, run.place === "hosted" ? "hosted" : "machine"]).toEqual([
			chosen.harness,
			chosen.place ? "machine" : "hosted",
		]);
		const machine = chosen.place ? machines.find(one => one.machineId === chosen.place?.machine) : undefined;
		const place = machine ?? "hosted";
		const model = usesAccountModels(chosen.harness) ? windlassModelAt(given, machine !== undefined) : undefined;
		const line = runPayer(chosen.harness, model ?? null, place, given);
		const server = serverPayer(chosen.harness, given, place);
		expect(line.paid?.paying).toBe(server !== null);
		if (server && server.provider !== "machine")
			expect(line.row).toBe(`${server.plan ? "plan" : "key"}-${server.provider}`);
	});
});
