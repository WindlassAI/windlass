/**
 * One rule for what pays: for every account enumerated (its plan, its keys, whether plans may pay on Hosted, its Pay
 * with and at-the-limit choices, a login kept on the machine), every agent, both places and every kind of work, the
 * launch check (availability.ts, and a machine's listing, `listedPaying`), plan approval (the same check for a part)
 * and the turn's start (pay-with.ts `turnPayerDecision`, and agent-session.ts `turnCredential`'s branches, mirrored
 * below from the pure pieces it calls) agree on whether the run is paid for; the web's Connections cells
 * (`hostedCell`, `machineCell`, `paidByWords`) say what the server decides; and the default (`connectedDefault`) is an
 * agent and place launch accepts, or one whose refusal names the cause.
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
	type SandboxProfileId,
	WHEN_LIMITED,
} from "@contract";
import { describe, expect, it, vi } from "vitest";
import { standInModels, unpaidPlanModels } from "../../../server/src/account-models.js";
import {
	PAY_WITH_HARNESSES,
	type TurnPayerContext,
	listedPaying,
	machinePaysWith,
	turnPayerDecision,
} from "../../../server/src/pay-with.js";
import { MACHINE_PROFILES } from "../../../server/src/runner/protocol.js";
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
	machinePayerProblem,
	planProviders,
	windlassModels,
	windlassProvider,
} from "../../../server/src/sandbox/harnesses.js";
import { type ConnectionInputs, connectionsOf, hostedCredentialsFrom, hostedCell, paidByWords } from "./connections";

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
// Tens of thousands of runs, each judged three ways.
vi.setConfig({ testTimeout: 120_000 });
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
		models: provider === "openai" ? ["gpt-5.5"] : provider === "anthropic" ? ["claude-sonnet-4-5"] : ["gemini-2.5-pro"],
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

const PROFILES = MACHINE_PROFILES.map(id => ({ id, available: true, platformKeys: true as const }));
const HOSTED = [{ id: "e2b-open" as SandboxProfileId, available: true, platformKeys: true as const }];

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
		allowedProfiles: [...MACHINE_PROFILES],
		profiles: PROFILES,
		harnesses: Object.values(machineHarnesses).map(agent =>
			listedPaying(
				{
					id: agent.id,
					signIn: ownLogin ? "token" : "none",
					keyRelay: true as const,
					modes: MACHINE_PROFILES.flatMap(p => itemModeOf(agent.id, p) ?? []),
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
		? { source: "account", models: [{ id: "gpt-5.5", name: null, efforts: [] }], defaultModel: "gpt-5.5", fetchedAt: 0 }
		: standInModels("signed-out");
	const stopped = planStatuses(a).some(p => p.provider === "openai" && p.ok && p.health === "invalid");
	return unpaidPlanModels(a.plansAllowed, onMachine, keys, stopped, signedIn) ?? windlassModels(account, keys);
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
		: ({ kind: "hosted", profiles: HOSTED } as const);
	let verdict: Availability;
	if (!machineHarness(agent)) {
		const credentials = windlassCredentials(connectionsOf(inputs, [], []), onMachine, true);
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

/** What the turn's start reads (user-payer.ts `payerContext`): usable plans allowed where it runs, checked keys. */
function turnContext(a: Account, onMachine: boolean): TurnPayerContext {
	const plans = new Map(
		PLAN_PROVIDERS.map(provider => {
			const plan = planStatuses(a).find(p => p.provider === provider && p.ok);
			const allowed = a.plansAllowed || (onMachine && provider === "openai");
			return [provider, plan && allowed ? { ...plan, generation: "g1" } : null] as const;
		}),
	);
	const keys = keyStatuses(a).filter(k => k.ok);
	return {
		choices: choices(a),
		plans,
		keys: keys.map(k => ({ provider: k.provider, generation: "g1" })),
		offers: keys,
		at: AT,
	};
}

function decided(answer: ReturnType<typeof turnPayerDecision>): Turn {
	const { decision } = answer;
	if ("pay" in decision) return { paid: true, text: "" };
	if ("wait" in decision) return { paid: true, waits: true, text: decision.wait.sentence };
	if ("ask" in decision) return { paid: true, waits: true, text: decision.ask.sentence };
	return { paid: false, text: decision.refuse };
}

/** agent-session.ts `turnCredential`, branch by branch, from the pure pieces it calls. */
function turn(
	a: Account,
	agent: HarnessId,
	place: "hosted" | MachineSummary,
	origin: "interactive" | "item",
	ownLogin = false,
): Turn {
	const onMachine = place !== "hosted";
	const context = turnContext(a, onMachine);
	const ask = (model: string) => ({
		harness: agent,
		model,
		origin,
		planAllowed: a.plansAllowed || (onMachine && planProviders(agent)[0] === "openai"),
		running: 0,
		cap: 2,
		keyOnce: false,
	});
	const acp = machineHarness(agent);
	if (!acp) {
		const model = windlassList(a, onMachine).defaultModel;
		const provider = windlassProvider(model);
		if (provider)
			return context.keys.some(k => k.provider === provider)
				? { paid: true, text: "" }
				: { paid: false, text: "no key" };
		const chatgpt = planStatuses(a).find(p => p.provider === "openai" && p.ok);
		// On a machine: `machineChatgptPlan`, the sign-in's generation.
		if (onMachine) return chatgpt ? { paid: true, text: "" } : { paid: false, text: "no sign-in" };
		// Hosted: `chatgptPlanCredential`.
		const answer = turnPayerDecision(context, ask(model));
		if ("pay" in answer.decision && answer.ref && !answer.ref.plan) return { paid: true, text: "" };
		if (!chatgpt || !a.plansAllowed) return { paid: false, text: "unpaid" };
		return decided(answer);
	}
	if (!onMachine) return decided(turnPayerDecision(context, ask("default")));
	// The runner's own report: a login kept on the machine pays there, whatever Pay with says.
	if (machinePaysWith(agent, { signIn: ownLogin ? "token" : "none" }))
		return decided(turnPayerDecision(context, ask("default")));
	const listed = place.harnesses?.find(h => h.id === agent);
	const problem = listed ? machinePayerProblem(listed, "default", listed.platformKeys ?? []) : "absent";
	return problem ? { paid: false, text: problem } : { paid: true, text: "" };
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

const placeOf = (c: Case) => (c.place === "hosted" ? "hosted" : machineOf(c.account, c.place === "machine-own-login"));

describe("launch, plan approval and the turn", () => {
	it("agree on whether every enumerated run is paid for", () => {
		let judged = 0;
		const disagreements: string[] = [];
		for (const c of cases()) {
			const place = placeOf(c);
			const atLaunch = launch(c.account, c.agent, place, c.work.role);
			if (!atLaunch.judged) continue;
			judged++;
			const atTurn = turn(c.account, c.agent, place, c.work.origin, c.place === "machine-own-login");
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

describe("the web's cells", () => {
	it("say what the server decides for every enumerated account, agent and place", () => {
		const wrong: string[] = [];
		for (const account of accounts())
			for (const agent of AGENTS)
				for (const where of ["hosted", "machine", "machine-own-login"] as const) {
					const place = where === "hosted" ? "hosted" : machineOf(account, where === "machine-own-login");
					const atTurn = turn(account, agent, place, "item", where === "machine-own-login");
					const atLaunch = launch(account, agent, place, "quick");
					const words = paidByWords(agent, place, inputsOf(account), AT);
					if (!words) continue;
					// The cell may not say paid where the server refuses, nor unpaid where it pays.
					const server = atLaunch.judged ? atLaunch.paid && atTurn.paid : atTurn.paid;
					if (words.paying !== server)
						wrong.push(
							`${name(account)} ${agent} ${where}: web “${words.words}”, server ${server ? "paid" : "refuses"}`,
						);
				}
		expect(wrong.slice(0, 10)).toEqual([]);
	});

	it("say why for the four accounts the web once called paid", () => {
		const base: Account = {
			plan: "absent",
			plans: "all",
			keys: "absent",
			plansAllowed: true,
			payWith: "unset",
			whenLimited: null,
		};
		const failedCheck = hostedCell("claude", inputsOf({ ...base, plan: "check-failed" }));
		expect(failedCheck.state).toBe("none");
		const plansOff = hostedCell("windlass", inputsOf({ ...base, plan: "usable", plansAllowed: false }));
		expect(plansOff).toMatchObject({ state: "none", unpaid: { words: "your ChatGPT plan is not enabled here" } });
		const stopped = hostedCell("codex", inputsOf({ ...base, plan: "stopped" }));
		expect(stopped).toMatchObject({ state: "bad", unpaid: { words: "its plan stopped working" } });
		const gemini = hostedCell("windlass", inputsOf({ ...base, keys: "no-windlass-model" }));
		expect(gemini).toMatchObject({ state: "none", unpaid: { words: "your keys give it no model" } });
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
