/**
 * What the composer, run settings, the feature plan and the first-run setup show and decide about what pays stays as
 * the base had it: every function they call from the shared connection libraries (lib/connections.ts, lib/run.ts
 * `payerWords`, lib/availability.ts, state/connections.ts `connectionInputsOf`) is run over an enumerated space of
 * accounts, places and runs, and each output must equal the one recorded from the base
 * (`connections-shared.golden.json`, written from `origin/fix/refuse-at-launch`). The Connections page has its own
 * library (lib/connections-page.ts) and is not in here.
 *
 * A temporary guard, for this change only: the follow-up that brings Pay with to the launch and the default changes
 * these outputs on purpose, and replaces this recording with assertions against the server's own answer
 * (paying.ts `whatPays`). Until then, record again only when a change to those screens is meant:
 * `WLP_WRITE_GOLDEN=1 npx vitest run src/lib/connections-shared.test.ts`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type {
	HarnessId,
	MachineSummary,
	ModelPlanStatus,
	ModelProviderStatus,
	PayWithChoice,
	SandboxProfile,
} from "@contract";
import { describe, expect, it } from "vitest";
import { listedHarness, planAllowedAt } from "../../../server/src/sandbox/harnesses.js";
import { connectionInputsOf } from "../state/connections";
import { HARNESS_DISPLAY_ORDER } from "./acp";
import { hostedItemAgentProblem, itemAgentProblem, windlassModelsAt, windlassProblem } from "./availability";
import {
	anyAgentConnected,
	type ConnectionInputs,
	connectionsOf,
	hostedCell,
	hostedCredentialsFrom,
	machineCell,
	paidByWords,
} from "./connections";
import { payerWords } from "./run";

const GOLDEN = new URL("./connections-shared.golden.json", import.meta.url);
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
	harnesses: agents.map(entry =>
		listedHarness(
			entry,
			inputs.keys.filter(k => k.ok).map(k => k.provider),
			inputs.plans.plans
				.filter(p => p.ok && planAllowedAt(p.provider, inputs.plans.allowed, true))
				.map(p => p.provider),
		),
	),
});

/** Every output of the shared functions for one account, in a fixed order. */
function outputs(inputs: ConnectionInputs): unknown[] {
	const machines = REPORTS.map((agents, index) => machineFor(inputs, agents, index));
	const out: unknown[] = [
		anyAgentConnected(inputs, machines),
		anyAgentConnected(inputs, []),
		hostedCredentialsFrom(inputs),
		// What the default reads (machines aside, which are the fixture's own).
		{ ...connectionsOf(inputs, [], PROFILES), hosted: undefined },
	];
	for (const harness of HARNESS_DISPLAY_ORDER as HarnessId[]) {
		const hosted = hostedCell(harness, inputs, NOW);
		out.push(hosted, paidByWords(harness, "hosted", inputs, NOW));
		for (const machine of machines)
			out.push(machineCell(harness, machine, hosted), paidByWords(harness, machine, inputs, NOW));
		for (const place of ["hosted", { machine: "m0" }, { machine: "m1" }, "any-machine"] as const)
			for (const payer of ["unconfirmed", "windlass", "machine", "key"] as const)
				out.push(payerWords({ agent: harness, place, payer, model: "gpt-6.1-sol" }, machines, inputs));
		if (harness !== "windlass") {
			out.push(hostedItemAgentProblem(PROFILES, hostedCredentialsFrom(inputs), harness));
			for (const machine of machines) out.push(itemAgentProblem(machine, harness));
		}
	}
	for (const model of [undefined, "gpt-6.1-sol", "anthropic/claude-sonnet-5-5", "google/gemini-3-pro"])
		for (const onMachine of [false, true]) out.push(windlassProblem(inputs, model, onMachine));
	for (const onMachine of [false, true])
		out.push(
			windlassModelsAt(
				{ source: "account", models: [], defaultModel: "gpt-5.5-codex", fetchedAt: 1 },
				inputs,
				onMachine,
			),
		);
	return out;
}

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

/**
 * The recording, compact: each distinct output once (`values`), each distinct row of outputs once as two base-36
 * digits per output (`rows`), and each account's row (`cases`).
 */
type Golden = { values: string[]; rows: string[]; cases: number[] };
const digits = (n: number) => n.toString(36).padStart(2, "0");
const undigits = (row: string) =>
	Array.from({ length: row.length / 2 }, (_, i) => Number.parseInt(row.slice(2 * i, 2 * i + 2), 36));

describe("the shared connection functions, as the base has them", () => {
	it("give every output the base gave, for every account in the space", () => {
		const cases = [...accounts()].map(
			([name, inputs]) => [name, outputs(inputs).map(v => JSON.stringify(v) ?? "undefined")] as const,
		);
		if (process.env.WLP_WRITE_GOLDEN === "1") {
			const values: string[] = [];
			const seenValue = new Map<string, number>();
			const rows: string[] = [];
			const seenRow = new Map<string, number>();
			const at = (value: string) => {
				if (!seenValue.has(value)) seenValue.set(value, values.push(value) - 1);
				return seenValue.get(value)!;
			};
			const caseRows = cases.map(([, said]) => {
				const row = said.map(value => digits(at(value))).join("");
				if (!seenRow.has(row)) seenRow.set(row, rows.push(row) - 1);
				return seenRow.get(row)!;
			});
			writeFileSync(GOLDEN, `${JSON.stringify({ values, rows, cases: caseRows } satisfies Golden)}\n`);
		}
		const golden = JSON.parse(readFileSync(GOLDEN, "utf8")) as Golden;
		expect(cases.length).toBe(golden.cases.length);
		const differences: string[] = [];
		let compared = 0;
		for (const [i, [name, said]] of cases.entries()) {
			const expected = undigits(golden.rows[golden.cases[i]!]!).map(n => golden.values[n]!);
			expect(said.length).toBe(expected.length);
			for (const [j, value] of said.entries()) {
				compared++;
				if (value !== expected[j]) differences.push(`${name}, output ${j}: base ${expected[j]}, now ${value}`);
			}
		}
		expect(differences.slice(0, 10)).toEqual([]);
		expect(compared).toBeGreaterThan(50_000);
	});
});
