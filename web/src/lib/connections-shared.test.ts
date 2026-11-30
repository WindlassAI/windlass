/**
 * What the composer, run settings, the feature plan and the first-run setup say about what pays is what the server
 * decides: the functions they call from the shared connection libraries (lib/connections.ts `hostedCell` and
 * `paidByWords`, lib/run.ts `payerWords`, lib/availability.ts's launch checks and `windlassProblem`, state/connections.ts
 * `connectionInputsOf`) are run over an enumerated space of accounts and places, and each answer is held to the
 * server's own (paying.ts `whatPays`: the launch check with the inputs the launch passes, then the turn's start). The
 * Connections page has its own library (lib/connections-page.ts) and its own test (connections-server.test.ts).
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
import { standInModels } from "../../../server/src/account-models.js";
import { listedPaying } from "../../../server/src/pay-with.js";
import { type Paying, whatPays } from "../../../server/src/paying.js";
import { machineHarness, planAllowedAt, windlassModels } from "../../../server/src/sandbox/harnesses.js";
import { connectionInputsOf } from "../state/connections";
import { HARNESS_DISPLAY_ORDER } from "./acp";
import { hostedItemAgentProblem, itemAgentProblem, windlassModelsAt, windlassProblem } from "./availability";
import { type ConnectionInputs, hostedCell, hostedCredentialsFrom, paidByWords } from "./connections";
import { payingAccount } from "./connections-page";
import { payerWords } from "./run";

/** A fixed time: no output may depend on the clock (no limited plan is in here, whose badge names a local time). */
const NOW = 1_800_000_000_000;
const PROFILES = [
	{ id: "e2b" as const, available: true },
	{ id: "e2b-open" as const, available: true, platformKeys: true as const },
];

const key = (
	provider: ModelProviderStatus["provider"],
	over: Partial<ModelProviderStatus> = {},
): ModelProviderStatus => ({
	provider,
	last4: "4f2a",
	addedAt: 1,
	checkedAt: 1,
	ok: true,
	models: {
		openai: ["gpt-6.1-sol"],
		anthropic: ["claude-sonnet-5-5"],
		google: ["gemini-3-pro"],
		openrouter: ["qwen/qwen3-coder"],
	}[provider],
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
	...over,
});

const KEYS: ModelProviderStatus[][] = [
	[],
	[key("anthropic")],
	[key("openai")],
	[key("google")],
	[key("google", { windlassModels: ["gemini-3-pro"] })],
	[key("anthropic", { ok: false })],
	[key("openai"), key("anthropic")],
];
const PLANS: ModelPlanStatus[][] = [
	[],
	[plan("anthropic")],
	[plan("anthropic", { health: "invalid" })],
	[plan("anthropic", { ok: false })],
	[plan("openai")],
	[plan("openai", { health: "invalid" })],
	[plan("openai"), plan("anthropic")],
];
const CHOICES: PayWithChoice[][] = [
	[],
	[{ harness: "claude", payWith: "key", whenLimited: null, updatedAt: 1 }],
	[{ harness: "claude", payWith: "plan", whenLimited: null, updatedAt: 1 }],
	[{ harness: "codex", payWith: "key", whenLimited: null, updatedAt: 1 }],
];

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
type Reported = Omit<NonNullable<MachineSummary["harnesses"]>[number], "paysWith" | "platformKeys" | "machineSignIns">;
const reported = (id: Reported["id"], signIn: Reported["signIn"], over: Partial<Reported> = {}): Reported => ({
	id,
	adapter: "",
	image: "",
	signIn,
	modes: ["default"],
	...over,
});
const REPORTS: Reported[][] = [
	[reported("codex", "token", { method: "chatgpt" }), reported("claude", "none")],
	[reported("codex", "none"), reported("claude", "none")],
	[reported("claude", "token"), reported("opencode", "token", { method: "api-key" })],
];
/** A machine as the server lists it to this account. */
const machineFor = (inputs: ConnectionInputs, agents: Reported[], index: number): MachineSummary => ({
	machineId: `m${index}`,
	name: `box${index}`,
	os: "linux",
	arch: "x64",
	runnerVersion: "1.0.0",
	status: "online",
	since: 1,
	agents: 0,
	sandboxes: [],
	commandSandbox: null,
	freeDiskBytes: null,
	profiles: [profile("docker-hardened")],
	allowedProfiles: ["docker-hardened"],
	sendSecrets: false,
	warnings: [],
	egress: "open",
	// As user-machines.ts lists it: the plans usable on a machine (not one that stopped working), Pay with applied.
	harnesses: agents.map(entry =>
		listedPaying(
			entry,
			inputs.keys.filter(k => k.ok).map(k => k.provider),
			inputs.plans.plans
				.filter(p => p.ok && p.health !== "invalid" && planAllowedAt(p.provider, inputs.plans.allowed, true))
				.filter(p => p.provider !== "openai" || inputs.chatgpt)
				.map(p => p.provider),
			inputs.payWith ?? [],
		),
	),
});

/** Every account in the space, as the shared hook hands it over (`connectionInputsOf`). */
function* accounts(): Generator<[string, ConnectionInputs]> {
	for (const [k, keys] of KEYS.entries())
		for (const [p, plans] of PLANS.entries())
			for (const allowed of [true, false])
				for (const [c, payWith] of CHOICES.entries())
					for (const demo of [false, true]) {
						const signedIn = plans.some(one => one.provider === "openai");
						const shared = connectionInputsOf(
							{ keys, plans: { allowed, plans } },
							{ status: { connected: signedIn }, error: null },
							demo,
							true,
						);
						if (!shared) throw new Error("connectionInputsOf gave nothing for a full read");
						yield [`keys ${k} plans ${p} allowed ${allowed} payWith ${c} demo ${demo}`, { ...shared, payWith }];
					}
}

/** Whether the server's answer has something pay (a plan the turn waits for, or asks about, included). */
const paid = (paying: Paying) => !("refused" in paying);
/** Whether the server's launch check lets the run start: refused at the turn only, or not refused at all. */
const launches = (paying: Paying) => !("refused" in paying) || paying.at === "turn";

/**
 * Windlass's model with none chosen at a place, as the web lists it there (`windlassModelsAt`, which the server's
 * `modelsOf` mirrors): the keys' list where the ChatGPT sign-in cannot pay there, else the account's.
 */
function windlassModelAt(inputs: ConnectionInputs, onMachine: boolean): string {
	const account: ModelList = inputs.chatgpt
		? {
				source: "account",
				models: [{ id: "gpt-6.1-sol", name: null, efforts: [] }],
				defaultModel: "gpt-6.1-sol",
				fetchedAt: 1,
			}
		: standInModels("signed-out");
	// The server's list has the keys' models too (signin.ts `modelsOf`: `windlassModels`).
	const listed = windlassModels(account, inputs.keys);
	return windlassModelsAt(listed, inputs, onMachine)?.defaultModel ?? listed.defaultModel;
}

describe("the shared connection functions say what the server decides", () => {
	it("for every account, agent and place: what pays, what launches, and why not", () => {
		const wrong: string[] = [];
		let judged = 0;
		for (const [name, inputs] of accounts()) {
			// The demo pays for nothing and judges nothing (`paymentJudged`): the server is not asked.
			if (!inputs.canConnectChatgpt) continue;
			const account = { ...payingAccount(inputs), hostedProfiles: PROFILES };
			const machines = REPORTS.map((agents, index) => machineFor(inputs, agents, index));
			for (const harness of HARNESS_DISPLAY_ORDER as HarnessId[])
				for (const place of ["hosted" as const, ...machines]) {
					const onMachine = place !== "hosted";
					const where = place === "hosted" ? "hosted" : place.name;
					const windlass = !machineHarness(harness);
					const model = windlass ? windlassModelAt(inputs, onMachine) : undefined;
					const server = whatPays(account, {
						agent: harness,
						place: place === "hosted" ? { kind: "hosted" } : { kind: "machine", machine: place },
						...(model && { model }),
						at: NOW,
					});
					judged++;
					// The composer's words: paid exactly where the server pays.
					const words = paidByWords(harness, place, inputs, NOW);
					if (words && words.paying !== paid(server))
						wrong.push(
							`${name} ${harness} ${where}: says “${words.words}”, server ${paid(server) ? "pays" : "refuses"}`,
						);
					// The run line says what the cell says (and so what the server decides).
					const line = payerWords(
						{
							agent: harness,
							place: place === "hosted" ? "hosted" : { machine: place.machineId },
							payer: "unconfirmed",
							...(model && { model }),
						},
						machines,
						inputs,
					);
					if (!windlass && line !== (words?.words ?? null))
						wrong.push(`${name} ${harness} ${where}: the run line says “${line}”, the cell “${words?.words}”`);
					// The pickers' launch checks: no screen offers a launch the server refuses, nor refuses one it takes.
					const problem = windlass
						? windlassProblem(inputs, model, onMachine)
						: place === "hosted"
							? hostedItemAgentProblem(PROFILES, hostedCredentialsFrom(inputs), harness, undefined, inputs.payWith)
							: itemAgentProblem(place, harness, undefined, inputs.payWith);
					if ((problem === null) !== launches(server))
						wrong.push(
							`${name} ${harness} ${where}: picker ${problem === null ? "offers it" : `refuses “${problem}”`}, server ${launches(server) ? "launches" : "refuses at launch"}`,
						);
				}
		}
		expect(wrong.slice(0, 10)).toEqual([]);
		expect(judged).toBeGreaterThan(5_000);
	});

	it("say why for the four accounts the web once called paid", () => {
		const read = (keys: ModelProviderStatus[], plans: ModelPlanStatus[], allowed = true) => {
			const inputs = connectionInputsOf(
				{ keys, plans: { allowed, plans } },
				{ status: { connected: plans.some(one => one.provider === "openai") }, error: null },
				false,
				true,
			);
			if (!inputs) throw new Error("connectionInputsOf gave nothing for a full read");
			return inputs;
		};
		// A Claude plan whose check failed, and no key: nothing pays, and nothing says the plan does.
		expect(hostedCell("claude", read([], [plan("anthropic", { ok: false })]), NOW).state).toBe("none");
		// A ChatGPT sign-in plans are off for on Hosted.
		expect(hostedCell("windlass", read([], [plan("openai")], false), NOW)).toMatchObject({
			state: "none",
			unpaid: { words: "your ChatGPT plan is not enabled here" },
		});
		// A ChatGPT plan that stopped working, and no key.
		expect(hostedCell("codex", read([], [plan("openai", { health: "invalid" })]), NOW)).toMatchObject({
			state: "bad",
			unpaid: { words: "its plan stopped working" },
		});
		// A Gemini key that lists Windlass no model.
		expect(hostedCell("windlass", read([key("google")], []), NOW)).toMatchObject({
			state: "none",
			unpaid: { words: "your keys give it no model" },
		});
	});
});
