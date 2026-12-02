/**
 * Pay with (the Connections page): for each agent that can pay with a plan, whether its turns pay with the
 * plan, then the key at its limit (the default, and the key also where the plan stops if that box is ticked); only the
 * plan; or only the key, and what a turn does when the plan is limited. Kept in the
 * user's actor (`pay_with`). Browser-safe: the web reads the same rule (`payWithFor`) to say what will happen.
 */

import {
	type CredentialRef,
	HARNESS_IDS,
	type HarnessId,
	type ModelPlanStatus,
	type ModelProvider,
	type PlanHealth,
	PLAN_NAMES,
	type PlanProvider,
	PAY_WITH,
	type PayWith,
	type PayWithChoice,
	type PayWithPatch,
	PROVIDER_NAMES,
	type TurnOrigin,
	WHEN_LIMITED,
	WHEN_LIMITED_DEFAULTS,
	type WhenLimited,
} from "./contract.js";
import type { DefaultsDb } from "./repository-defaults.js";
import {
	type CheckedProvider,
	canonicalModelId,
	ON_CONNECTIONS,
	type OnPage,
	DEFAULT_AGENT,
	harnessName,
	hostedKeyMessage,
	hostedPayer,
	keyProviders,
	listedHarness,
	machineHarness,
	modelIdParts,
	planAllowedAt,
	planProviders,
	providerOf,
	windlassKeyModel,
} from "./sandbox/harnesses.js";

export const PAY_WITH_TABLE =
	"CREATE TABLE IF NOT EXISTS pay_with (harness TEXT PRIMARY KEY, pay_with TEXT NOT NULL, when_limited TEXT, key_if_stopped INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)";
/** Columns added to `pay_with` since it was made, for the user actor's column checks: an older row reads as off. */
export const PAY_WITH_COLUMNS = [["pay_with", "key_if_stopped", "INTEGER NOT NULL DEFAULT 0"]] as const;

/** The agents a plan can pay for, by their records' plan providers: each has a Pay with choice. */
export const PAY_WITH_HARNESSES: readonly HarnessId[] = HARNESS_IDS.filter(id => planProviders(id).length > 0);

export class PayWithProblem extends Error {}

const isPayWith = (value: unknown): value is PayWith => (PAY_WITH as readonly unknown[]).includes(value);
const isWhenLimited = (value: unknown): value is WhenLimited => (WHEN_LIMITED as readonly unknown[]).includes(value);

const defaultChoice = (harness: HarnessId): PayWithChoice => ({
	agent: harness,
	payWith: "plan-then-key",
	whenLimited: null,
	keyIfStopped: false,
	updatedAt: null,
});

export function payWithPatchOf(raw: unknown): Required<PayWithPatch> {
	const input = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<Record<keyof PayWithPatch, unknown>>;
	const harness = PAY_WITH_HARNESSES.find(id => id === input.agent);
	if (!harness) throw new PayWithProblem("Choose an agent that can pay with a plan.");
	if (!isPayWith(input.payWith))
		throw new PayWithProblem("Choose what pays: the plan, the key, or the plan then the key.");
	const whenLimited = input.whenLimited ?? null;
	if (whenLimited !== null && !isWhenLimited(whenLimited))
		throw new PayWithProblem("Choose what happens when the plan is limited: wait, use the key, or ask.");
	const keyIfStopped = input.keyIfStopped ?? false;
	if (typeof keyIfStopped !== "boolean") throw new PayWithProblem("Say whether your key pays if the plan stops.");
	// The box is under "Plan first, then key" only: elsewhere it is off.
	return {
		agent: harness,
		payWith: input.payWith,
		whenLimited,
		keyIfStopped: input.payWith === "plan-then-key" && keyIfStopped,
	};
}

type Row = {
	harness: string;
	pay_with: string;
	when_limited: string | null;
	key_if_stopped: number;
	updated_at: number;
};

/** One choice per plan agent, in `PAY_WITH_HARNESSES` order: the saved one, or the defaults (also for a row no longer valid). */
export async function readPayWith(db: DefaultsDb): Promise<PayWithChoice[]> {
	const rows = await db.execute<Row>(
		"SELECT harness, pay_with, when_limited, key_if_stopped, updated_at FROM pay_with",
	);
	return PAY_WITH_HARNESSES.map(harness => {
		const row = rows.find(one => one.harness === harness);
		if (!row || !isPayWith(row.pay_with) || (row.when_limited !== null && !isWhenLimited(row.when_limited)))
			return defaultChoice(harness);
		return {
			agent: harness,
			payWith: row.pay_with,
			whenLimited: row.when_limited,
			keyIfStopped: row.pay_with === "plan-then-key" && row.key_if_stopped === 1,
			updatedAt: row.updated_at,
		};
	});
}

export async function savePayWith(db: DefaultsDb, patch: PayWithPatch, now = Date.now()): Promise<PayWithChoice[]> {
	await db.execute(
		"INSERT OR REPLACE INTO pay_with (harness, pay_with, when_limited, key_if_stopped, updated_at) VALUES (?, ?, ?, ?, ?)",
		patch.agent,
		patch.payWith,
		patch.whenLimited,
		patch.payWith === "plan-then-key" && patch.keyIfStopped ? 1 : 0,
		now,
	);
	return readPayWith(db);
}

/** Which of the plan and the key a run was decided to pay with (decideRun): the turn holds to it. */
export type Via = "plan" | "key";

/** The payer kind of a run's payer (`SessionSummary.payer`); undefined for a machine's own login, or none recorded. */
export const viaOf = (payer: string | null | undefined): Via | undefined =>
	payer?.startsWith("key ") ? "key" : payer?.startsWith("plan ") ? "plan" : undefined;

/** Whether a plan can pay for a turn of `harness` decided to pay `via`: any of an agent a plan pays for, unless a key was. */
export function planPays(harness: HarnessId | undefined, via?: Via): boolean {
	return PAY_WITH_HARNESSES.includes(harness ?? DEFAULT_AGENT) && via !== "key";
}

/**
 * Pay with as `decidePayer` applies it. `keyAtLimitOnly`: under "Plan first, then key" (the default, saved or not) the
 * key pays only at the plan's limit (asked for, offered on the item's banner, or "use my key"), never by itself where
 * the plan cannot pay at all (`keyStandsIn`).
 */
export interface PayRule {
	payWith: PayWith;
	whenLimited: WhenLimited;
	keyAtLimitOnly?: true;
}

/**
 * Whether the key pays by itself where the plan cannot pay at all: it stopped working, its check failed, or it may not
 * pay at this place (`WLP_PLAN_USERS`). Only under "Plan first, then key" with "If the plan stops, let my key pay" ticked
 * (`keyIfStopped`), for every agent alike (decided by the owner, 2026-12-01): unticked, the turn is refused and says why. A run with no
 * plan to pay for it was decided to pay with the key (`Via`), so this never stands between a key-only account and its key.
 */
export function keyStandsIn(choices: readonly PayWithChoice[], harness: HarnessId): boolean {
	return choices.some(one => one.agent === harness && one.payWith === "plan-then-key" && one.keyIfStopped);
}

/**
 * The rule a hosted turn of `harness` follows at its start (`decidePayer`): what pays, and what a limited plan does.
 * `hasKey`: whether the user has a saved key that can run the turn's model for this agent.
 */
export function payWithFor(
	choices: readonly PayWithChoice[],
	harness: HarnessId,
	origin: TurnOrigin,
	hasKey: boolean,
): PayRule {
	// No plan can pay for it, so only a key does; a key is never "limited" in this sense.
	if (!PAY_WITH_HARNESSES.includes(harness)) return { payWith: "key", whenLimited: "wait" };
	const choice = choices.find(one => one.agent === harness) ?? defaultChoice(harness);
	// Key only: the plan never pays, so its limit never matters. Plan only: the key is never used, nor offered.
	// Without a saved key there is nothing to switch to or ask about.
	if (choice.payWith !== "plan-then-key" || !hasKey) return { payWith: choice.payWith, whenLimited: "wait" };
	return {
		payWith: choice.payWith,
		whenLimited: choice.whenLimited ?? WHEN_LIMITED_DEFAULTS[origin],
		...(!keyStandsIn(choices, harness) && { keyAtLimitOnly: true as const }),
	};
}

/**
 * What pays for a turn under Pay with, from whether a plan that works (usable, allowed here, not stopped) and a key the
 * agent can use are there: the plan (which, limited or busy, makes the turn wait or ask, but pays), the key, or
 * nothing. The one answer launch (`availability`; a machine's listing, `listedPaying`), plan approval (which asks
 * `availability`) and the turn's start (`decidePayer`) give.
 */
export function payerUnder(
	rule: Pick<PayRule, "payWith" | "keyAtLimitOnly">,
	plan: boolean,
	key: boolean,
): "plan" | "key" | null {
	if (rule.payWith === "key") return key ? "key" : null;
	if (plan) return "plan";
	return rule.payWith === "plan-then-key" && !rule.keyAtLimitOnly && key ? "key" : null;
}

/**
 * The Pay with choice the person saved for `harness` where it narrows what pays: "key" only or "plan" only; else null
 * ("Plan first, then key", ticked or not).
 */
export function narrowingChoice(
	choices: readonly PayWithChoice[] | undefined,
	harness: HarnessId,
): "plan" | "key" | null {
	if (!PAY_WITH_HARNESSES.includes(harness)) return null;
	const payWith = choices?.find(one => one.agent === harness)?.payWith;
	return payWith === "key" || payWith === "plan" ? payWith : null;
}

/** A name with its indefinite article: "an OpenAI", "a Google". */
export const withArticle = (name: string) => `${/^[AEIOU]/i.test(name) ? "an" : "a"} ${name}`;

/**
 * "Claude Code is set to pay with your key only, and no Anthropic key is saved." The cause, as one sentence. `key`:
 * the vendor of the model the key would pay for (Windlass on `anthropic/…` needs an Anthropic key); else the agent's.
 */
export function payWithCause(harness: HarnessId, payWith: "plan" | "key", key?: ModelProvider): string {
	const provider = planProviders(harness)[0];
	const agent = harnessName(harness);
	if (!provider) return `Nothing connected can pay for ${agent}.`;
	return payWith === "key"
		? `${agent} is set to pay with your key only, and no ${PROVIDER_NAMES[key ?? provider]} key is saved.`
		: `${agent} is set to pay with your plan only, and no ${PLAN_NAMES[provider]} can pay.`;
}

/**
 * What to do about it: the other credential, or the choice itself. `where` names where the choice is changed: " on
 * Connections", or a place on that page (" under “Pay with”", " here", or nothing).
 */
export const payWithChange = (payWith: "plan" | "key", where: string = ON_CONNECTIONS) =>
	`${payWith === "key" ? "Add one" : "Connect it"}, or change what pays for it${where}.`;

/** The cause and what to change, as one line (`payWithCause`, `payWithChange`). */
const payWithLine = (harness: HarnessId, payWith: "plan" | "key", where: string, key?: ModelProvider) =>
	planProviders(harness).length
		? `${payWithCause(harness, payWith, key)} ${payWithChange(payWith, where)}`
		: payWithCause(harness, payWith, key);

/** The turn's sentences send the person to "the Connections page"; on that page itself, nowhere. */
const page = (on: OnPage) => (on ? " on the Connections page" : "");

/** A plan the provider refused twice in a row (health "invalid"): a turn refuses it, and launch says the same. */
export const planStopped = (name: string) => `Your ${name} stopped working: the provider refused it twice in a row.`;
export const reconnect = (on: OnPage = ON_CONNECTIONS) => `Reconnect it${page(on)}.`;
/**
 * The fix where a plan of the agent's cannot pay (stopped, check failed, plans off) and a key of its provider is saved:
 * the key pays once the person chooses so under Pay with (decision A: never by itself).
 */
export const letKeyPay = (harness: HarnessId, on: OnPage = ON_CONNECTIONS) =>
	`Let your key pay: tick “If the plan stops, let my key pay” for ${harnessName(harness)} under Pay with${page(on)}.`;

/**
 * Whether Pay with decides a plan agent's turn on a machine, as it does hosted: a plan's token goes to the plan relay
 * there. Only a login of the agent's own kept on the machine wins (`ownMachineLogin`: `windlass-runner login <id>`); an
 * agent the machine does not list (`offered` absent: the platform's own) keeps none there.
 */
export function machinePaysWith(harness: HarnessId, offered: { signIn?: string } | undefined): boolean {
	return PAY_WITH_HARNESSES.includes(harness) && offered?.signIn !== "token";
}

/**
 * Whether a plan of `harness`'s is connected at all (`connected`: every plan the account connected, whatever its health,
 * its check or whether plans may pay here). Unless "If the plan stops, let my key pay" is ticked (`keyStandsIn`), a
 * connected plan that cannot pay holds the key back and the run is refused; with none connected, the key pays by default (decided by
 * the owner, 2026-12-01).
 */
export function planConnected(harness: HarnessId, connected: readonly PlanProvider[]): boolean {
	return planProviders(harness).some(provider => connected.includes(provider as PlanProvider));
}

/**
 * The rule a launch check applies (`payerUnder`): where no plan of the agent's is connected, the key is not held back,
 * ticked or not.
 */
export const connectedRule = (rule: PayRule, harness: HarnessId, connected: readonly PlanProvider[]) =>
	planConnected(harness, connected) ? rule : { payWith: rule.payWith };

/**
 * A machine's agent as the Machines page lists it (`listedHarness`), with Pay with applied (`payerUnder`): an agent a
 * plan can pay for with no login of its own there pays only with what its choice leaves (`plans` are the plans that
 * work on a machine; `connected`, every plan the account connected, `planConnected`). What launch, plan approval, the
 * default and the web read of a machine.
 */
export function listedPaying<T extends Parameters<typeof listedHarness>[0]>(
	entry: T,
	saved: readonly ModelProvider[],
	plans: readonly PlanProvider[],
	choices: readonly PayWithChoice[],
	connected: readonly PlanProvider[],
): ReturnType<typeof listedHarness<T>> {
	if (!machinePaysWith(entry.id, entry)) return listedHarness(entry, saved, plans);
	const key = !!entry.keyRelay && keyProviders(entry.id).some(provider => saved.includes(provider));
	const plan = planProviders(entry.id).some(provider => plans.includes(provider as PlanProvider));
	const pays = payerUnder(connectedRule(payWithFor(choices, entry.id, "item", key), entry.id, connected), plan, key);
	return listedHarness(entry, pays === "key" ? saved : [], pays === "plan" ? plans : []);
}

/** What a hosted turn's start knows of the plan that could pay for it. Null: none connected, usable, or allowed. */
export interface PlanNow {
	provider: PlanProvider;
	health: PlanHealth;
	limitedUntil: number | null;
	resetKnown: boolean;
	/** The turns it pays for now, this one not among them. */
	running: number;
}

export interface PayerInput {
	rule: PayRule;
	origin: TurnOrigin;
	plan: PlanNow | null;
	hasKey: boolean;
	/** The most turns a plan pays for at once. */
	cap: number;
	/**
	 * The person chose the key for this turn (`payWith: "key"` on a prompt, or `useKeyOnce`'s check), or for an item's
	 * next turn while it waited (`keyQueued`, `useKeyNow`). Either is honoured only while the plan is limited or busy and
	 * Pay with isn't "Plan only"; where the plan can pay, a prompt's choice is refused and an item's turn runs on the plan.
	 */
	keyOnce?: boolean;
	keyQueued?: boolean;
	/** The agent's Pay with as the person set it, where `rule` narrows it (a plan's run under "Key only"). */
	chosen?: PayWith;
	/** The sentence when no key can pay (`hostedKeyMessage`). */
	keyMessage: string;
	/** The sentence when "Plan only" finds no plan. Absent: the generic one. */
	planMessage?: string;
	/** The sentence when the plan stopped working and nothing else pays. Absent: the generic one. */
	stoppedMessage?: string;
	/** Where the sentences send the person (`OnPage`). Absent: Connections. */
	on?: OnPage;
	at: number;
}

/**
 * What pays for a hosted turn, or why it does not start: `plan` or `key`; `wait` until the plan can pay again (an item
 * waits in the turn queue, `retryAt` null: it is tried again soon; a person's prompt is refused with `PLAN_LIMITED`);
 * `ask`, the person chooses between waiting and the key this time (`PLAN_ASK`); `refuse`, nothing can pay.
 */
export type PayerDecision =
	| { pay: "plan" }
	| { pay: "key" }
	| { wait: { sentence: string; retryAt: number | null; limited: boolean; keyNow: boolean } }
	| { ask: { sentence: string; retryAt: number | null } }
	| { refuse: string };

/**
 * A plan whose last check its provider refused (credentials/plans.ts `claudePlanCheck` writing `check_ok = 0`): it
 * pays for nothing until a check passes or it is connected again. `where` names where that is done.
 */
export function planCheckFailed(provider: PlanProvider, where: string = ON_CONNECTIONS): string {
	return `Your ${PLAN_NAMES[provider]} failed its last check, so it pays for nothing until a check passes. Check it again or reconnect it${where}.`;
}

const clock = (at: number) => new Date(at).toISOString().slice(11, 16) + " UTC";

/** The rule applied: health and the cap, then the key chosen once where the plan is limited or busy (`keyOnce`). */
export function decidePayer(input: PayerInput): PayerDecision {
	const decision = payerUnderRule(input);
	if (!(input.keyOnce || input.keyQueued) || !input.hasKey || "refuse" in decision) return decision;
	if ("pay" in decision && (decision.pay === "key" || !input.keyOnce)) return decision;
	if ((input.chosen ?? input.rule.payWith) === "plan")
		return {
			refuse: `Pay with is “Plan only” for this agent, so your key can't pay for this turn. Change Pay with${page(input.on ?? ON_CONNECTIONS)} to use it.`,
		};
	if ("pay" in decision)
		return {
			refuse: `Your ${PLAN_NAMES[input.plan!.provider]} can pay for this turn, so your key isn't used. Send it again without choosing the key.`,
		};
	// Limited or busy: the key pays this once.
	return { pay: "key" };
}

/** What pays under the rule, health and the cap alone. */
function payerUnderRule(input: PayerInput): PayerDecision {
	const { rule, origin, plan, hasKey, at } = input;
	const on = input.on ?? ON_CONNECTIONS;
	const name = plan ? PLAN_NAMES[plan.provider] : "plan";
	// What pays under Pay with: the same answer launch gave (`payerUnder`). A stopped plan is a plan that cannot pay.
	const stopped = plan?.health === "invalid";
	const pays = payerUnder(rule, !!plan && !stopped, hasKey);
	if (pays === "key") return { pay: "key" };
	if (pays === null) {
		if (stopped && rule.payWith !== "key")
			return { refuse: input.stoppedMessage ?? `${planStopped(name)} ${reconnect(on)}` };
		if (rule.payWith === "plan")
			return { refuse: input.planMessage ?? `Connect your plan${page(on)} to run this agent here.` };
		return { refuse: input.keyMessage };
	}
	const orKey = rule.payWith === "plan-then-key";
	if (!plan) return { refuse: input.keyMessage };
	const limited = plan.health === "limited" && (plan.limitedUntil ?? 0) > at;
	const busy = !limited && plan.running >= input.cap;
	if (!limited && !busy) return { pay: "plan" };
	if (rule.whenLimited === "key" && hasKey && orKey) return { pay: "key" };
	const retryAt = limited ? plan.limitedUntil : null;
	const sentence = limited
		? plan.resetKnown
			? `Your ${name} is limited until ${clock(plan.limitedUntil!)}.`
			: `Your ${name} reached its limit; it is tried again at ${clock(plan.limitedUntil!)}.`
		: `Your ${name} is already paying for ${plan.running} turns at once, the most it runs together.`;
	const keyNow = hasKey && orKey;
	if (origin === "interactive") {
		if (rule.whenLimited === "ask" && keyNow)
			return { ask: { sentence: `${sentence} Wait, or use your key for this turn?`, retryAt } };
		const again = limited ? "Send the prompt again then." : "Send the prompt again when one of them finishes.";
		return { wait: { sentence: `${sentence} ${again}`, retryAt, limited, keyNow: false } };
	}
	return {
		wait: {
			sentence: `${sentence} This item starts by itself ${limited ? "then" : "when one of them finishes"}.`,
			retryAt,
			limited,
			keyNow,
		},
	};
}

/** A plan as the turn reads it (credentials/plans.ts `usablePlan`): usable, and allowed where the turn runs. */
export type TurnPlan = ModelPlanStatus & { generation: string };

/** What a turn's start reads once (user-payer.ts `payerContext`). */
export interface TurnPayerContext {
	choices: readonly PayWithChoice[];
	plans: ReadonlyMap<PlanProvider, TurnPlan | null>;
	keys: readonly CredentialRef[];
	/** The checked keys' models: whether a key offers Windlass's model in its `openai/` version. */
	offers: readonly CheckedProvider[];
	at: number;
}

/** One turn: its agent and model, and what the actor knows of it that the context does not. */
export interface TurnPayerAsk {
	agent: HarnessId;
	model: string;
	origin: TurnOrigin;
	/** Whether this user may pay with plans (`WLP_PLAN_USERS`): the key sentence offers a plan only where it may pay. */
	plansAllowed: boolean;
	onMachine: boolean;
	/** The turns the agent's plan pays for now, this one not among them, and the most it runs together. */
	running: number;
	cap: number;
	/** The person chose the key for this one turn, or for an item's next turn while it waited (`decidePayer`). */
	keyOnce: boolean;
	keyQueued?: boolean;
	/** What the run was decided to pay with (decideRun): a key's run is the key's, whatever plan is connected. */
	via?: Via;
	/**
	 * Why nothing the account connected pays for this turn, in the launch check's sentence for the same state
	 * (availability.ts `windlassRefusal`), where the launch has one: the turn then says what the launch says.
	 */
	unpaid?: string;
	/**
	 * Whether a plan of the agent is connected at all, usable or not. With none, the key pays where it runs the same
	 * model (decision A: only a connected plan that can't pay holds its key back). Absent: as connected.
	 */
	planConnected?: boolean;
	on?: OnPage;
}

export interface TurnPayerAnswer {
	decision: PayerDecision;
	/** What pays, pinned: the plan or the key, for `pay`; null otherwise. */
	ref: CredentialRef | null;
	/** The plan this agent's turns could pay with, also when it does not pay. */
	plan: PlanProvider | null;
	rule: PayRule;
	/** The key that would pay instead of the plan, where one can. */
	key: CredentialRef | null;
	/** When the key pays for a model the plan lists: the key's version of the same model (`windlassKeyModel`). */
	keyModel?: string;
	/** Whether the turn holds a place under the plan's parallel-turn cap: a plan agent's does. */
	capped: boolean;
}

/** The key that could pay for a turn of `model` instead of the plan, and the model it would run then. */
function keyFor(
	harness: HarnessId,
	model: string,
	context: TurnPayerContext,
	via?: Via,
): { key: CredentialRef; model?: string } | null {
	if (!machineHarness(harness)) {
		// A run decided for the key, or a model named with its provider, runs its key's spelling. One the plan pays runs
		// on the OpenAI key in its `openai/` version, where the key offers it.
		const keyModel =
			// A queued turn whose session has no model yet runs the account's default (no model named).
			via === "key" || (!!model && modelIdParts(model).provider !== undefined)
				? model
				: windlassKeyModel(model, context.offers);
		const key = context.keys.find(ref => ref.provider === providerOf(keyModel));
		if (!key || !keyModel) return null;
		return keyModel === model ? { key } : { key, model: keyModel };
	}
	const keyPayer = hostedPayer(
		harness as Exclude<HarnessId, "windlass">,
		model,
		context.keys.map(ref => ({ provider: ref.provider, checkedAt: null })),
	);
	const key = keyPayer ? context.keys.find(ref => ref.provider === keyPayer.provider) : undefined;
	return key ? { key } : null;
}

/**
 * Pay with for one turn, pure (user-payer.ts `payerOf` is this with what the actor holds): the rule (`payWithFor`)
 * applied to the plan and key this turn has (`decidePayer`, whose first question is `payerUnder`, as launch's is).
 */
export function turnPayerDecision(context: TurnPayerContext, ask: TurnPayerAsk): TurnPayerAnswer {
	const { agent: harness, model, origin } = ask;
	const on = ask.on ?? ON_CONNECTIONS;
	const keyed = keyFor(harness, model, context, ask.via);
	const key = keyed?.key ?? null;
	const capped = !!machineHarness(harness);
	const provider = planProviders(harness)[0] ?? null;
	// A plan pays only for its own vendor's models (the model's one id names the vendor; no model is the agent's
	// default, its plan's). Another vendor's model is never stripped and sent on the plan's token.
	const named = canonicalModelId(model, harness);
	const vendor = named ? modelIdParts(named).provider : undefined;
	const ownVendor = !!provider && (vendor === undefined || vendor === provider);
	const plan = ownVendor && planPays(harness, ask.via) ? (context.plans.get(provider!) ?? null) : null;
	const chosen = payWithFor(context.choices, harness, origin, key !== null);
	// A run decided for the plan on another vendor's model: nothing the run was decided with can pay for it.
	if (ask.via === "plan" && provider && !ownVendor)
		return {
			decision: {
				refuse: `Your ${PLAN_NAMES[provider]} pays only for ${PROVIDER_NAMES[provider]} models, and ${named} is not one. Pick ${withArticle(PROVIDER_NAMES[provider])} model, or start a new session to run it on a key.`,
			},
			ref: null,
			plan: provider,
			rule: chosen,
			key,
			capped,
		};
	// The payer the run was decided to pay with holds (`via`), whatever Pay with says now: a key's run is the key's
	// alone; a plan's run is the plan's, and only where the plan can't pay does Pay with's "when limited" or "If the
	// plan stops, let my key pay" bring in the key. A saved "Key only" never moves a plan's run to the key by itself.
	// With no payer recorded, a run with no plan of the agent connected that the key runs as it is is the key's:
	// nothing stands in for a plan there (`keyStandsIn`).
	const noPlan = !ask.via && ask.planConnected === false && !!keyed && !keyed.model;
	const rule: PayRule =
		ask.via === "key"
			? { payWith: "key", whenLimited: "wait" }
			: ask.via === "plan" && chosen.payWith === "key"
				? { payWith: "plan", whenLimited: "wait" }
				: planPays(harness, ask.via) && ownVendor && !noPlan
					? chosen
					: { payWith: chosen.payWith, whenLimited: chosen.whenLimited };
	// A saved "Key only" or "Plan only" that leaves nothing is the cause, and the sentence names it.
	const narrowed = narrowingChoice(context.choices, harness);
	// A key of the plan's provider is saved (and Plan only is not the choice): where the plan cannot pay, the fix is
	// letting it pay, not adding one.
	const keySaved = !!provider && narrowed !== "plan" && context.keys.some(ref => ref.provider === provider);
	const decision = decidePayer({
		rule,
		origin,
		plan: plan && {
			provider: plan.provider,
			health: plan.health,
			limitedUntil: plan.limitedUntil,
			resetKnown: plan.resetKnown,
			running: capped ? ask.running : 0,
		},
		hasKey: key !== null,
		cap: capped ? ask.cap : Number.POSITIVE_INFINITY,
		keyOnce: ask.keyOnce,
		keyQueued: ask.keyQueued,
		chosen: chosen.payWith,
		// The agent's plan is offered only where it may pay at this place (a ChatGPT plan on a machine always may).
		...(ask.unpaid
			? { stoppedMessage: ask.unpaid }
			: keySaved && {
					stoppedMessage: `${planStopped(PLAN_NAMES[provider!])} ${reconnect(on)} Or: ${letKeyPay(harness, on)}`,
				}),
		keyMessage:
			ask.unpaid ??
			(narrowed === "key"
				? payWithLine(harness, "key", on, providerOf(canonicalModelId(model, harness)))
				: keySaved && rule.keyAtLimitOnly
					? `Your ${PLAN_NAMES[provider!]} can't pay for ${harnessName(harness)} here. ${letKeyPay(harness, on)}`
					: hostedKeyMessage(
							harness,
							model,
							provider ? planAllowedAt(provider, ask.plansAllowed, ask.onMachine) : ask.plansAllowed,
							on,
						)),
		...(narrowed === "plan" && { planMessage: ask.unpaid ?? payWithLine(harness, "plan", on) }),
		on,
		at: context.at,
	});
	let ref: CredentialRef | null = null;
	if ("pay" in decision && decision.pay === "plan" && plan)
		ref = { provider: plan.provider, generation: plan.generation, plan: true };
	if ("pay" in decision && decision.pay === "key") ref = key;
	return {
		decision,
		ref,
		plan: provider,
		rule,
		key,
		...(ref && !ref.plan && keyed?.model && { keyModel: keyed.model }),
		capped,
	};
}
