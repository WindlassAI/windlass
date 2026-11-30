/**
 * A plan's limit on Connections (screens/Connections.tsx, "Pay with"): the plans turns can pay with,
 * the key beside each and the Pay with choice that governs it, and what that choice does at the limit, as the turn's
 * start decides it (`payWithFor`, `decidePayer`). Pure: no React, no client.
 */
import {
	type HarnessId,
	type MachineSummary,
	type ModelPlanStatus,
	type ModelProviderStatus,
	type PayWithChoice,
	PLAN_NAMES,
	type PlanProvider,
	type TurnOrigin,
} from "@contract";
import {
	decidePayer,
	PAY_WITH_HARNESSES,
	type PayerDecision,
	payWithFor,
	planWithoutChoice,
} from "../../../server/src/pay-with.js";
import { payWithCause, payWithChange } from "../../../server/src/pay-with.js";
import {
	hostedKeyMessage,
	planAllowedAt,
	planProviders,
	windlassKeyModel,
} from "../../../server/src/sandbox/harnesses.js";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "./acp";
import { SOURCE_NAMES } from "./models";

import { PLAN_ORDER } from "./connection-rows";
import { type ConnectionInputs, machineCell, type PayPlace, usablePlan } from "./connections-page";

/** A plan's limit on Connections: one provider's plan, the key beside it, and the Pay with choice that governs it. */
export interface LimitRow {
	provider: PlanProvider;
	/** The plan agent whose stored Pay with choice this is (server/src/pay-with.ts keys it by agent). */
	harness: HarnessId;
	/** The agents that run on this plan with no choice of their own (`payWithFor` decides for them). */
	fixed: HarnessId[];
	/**
	 * The plan, where turns can pay with it (`usablePlan`): on Hosted, or else on the user's machines, where the plan
	 * agent pays through the platform there (`where`); null where a choice saved earlier outlived it.
	 */
	plan: ModelPlanStatus | null;
	/** Where the choice applies: Hosted, or only the user's own machines (the ChatGPT plan with plans off). */
	where: PayPlace;
	key: ModelProviderStatus | null;
	/** Whether the key can stand in for the fixed agents' model at the plan's limit (`windlassKeyModel`). */
	fixedKey: boolean;
	/** Whether the plan may pay where the choice applies (`planAllowedAt`): the turn's sentence offers it only then. */
	planMay: boolean;
	/** Whether there is anything to choose: a plan and a key, or a choice saved earlier that is not the default. */
	choosable: boolean;
}

/**
 * A row per plan turns can pay with, in plan order, with the Pay with choice of the agent it pays for: the plan on
 * Hosted, or, where it pays only on the user's own machines, the plan agent on one of `machines` that pays through the
 * platform there (agent-session.ts `machinePaysWith`); and one per choice saved earlier that is not the default, plan
 * or not, so that it can be seen and undone. The page shows a card only for a choosable one; a lone plan's own row
 * says what its limit does. `model`: the model the fixed agents run with nothing chosen.
 */
export function limitRows(
	inputs: ConnectionInputs,
	choices: readonly PayWithChoice[],
	context: { machines?: readonly MachineSummary[]; model?: string | null } = {},
): LimitRow[] {
	const keys = inputs.keys.filter(one => one.ok);
	return PLAN_ORDER.flatMap(provider => {
		const harness = PAY_WITH_HARNESSES.find(one => planProviders(one).includes(provider));
		if (!harness) return [];
		const hosted = usablePlan(provider, "hosted", inputs);
		const throughPlatform = (context.machines ?? []).some(
			machine => machineCell(harness, machine, inputs).account === true,
		);
		const plan = hosted ?? (throughPlatform ? usablePlan(provider, "machine", inputs) : null);
		const choice = choices.find(one => one.harness === harness);
		const changed = choice !== undefined && (choice.payWith !== "plan-then-key" || choice.whenLimited !== null);
		// No card for a plan that cannot pay (not connected, or its check failed): a saved choice is undone on the row
		// it sets aside instead.
		if (!plan) return [];
		// Windlass on a machine follows no Pay with there (agent-session.ts `machineChatgptPlan`).
		const fixed = hosted
			? HARNESS_DISPLAY_ORDER.filter(one => planWithoutChoice(one) && planProviders(one).includes(provider))
			: [];
		const key = keys.find(one => one.provider === provider) ?? null;
		return [
			{
				provider,
				harness,
				fixed,
				plan,
				where: hosted || !plan ? ("hosted" as const) : ("machine" as const),
				key,
				fixedKey: !!context.model && windlassKeyModel(context.model, keys) !== null,
				planMay: planAllowedAt(provider, inputs.plans.allowed, !hosted && plan !== null),
				choosable: (plan !== null && key !== null) || changed,
			},
		];
	});
}

/** What a limited plan does to a turn of each origin, as `decidePayer` decides it. */
function atLimit(
	rule: ReturnType<typeof payWithFor>,
	origin: TurnOrigin,
	row: LimitRow,
	hasKey: boolean,
	now: number,
): PayerDecision {
	return decidePayer({
		rule,
		origin,
		plan: { provider: row.provider, health: "limited", limitedUntil: now + 1, resetKnown: true, running: 0 },
		hasKey,
		cap: Number.POSITIVE_INFINITY,
		keyMessage: "",
		at: now,
	});
}

/**
 * What a plan's limit does for `harness`'s turns, as their start decides it (`payWithFor`, `decidePayer`), in a short
 * sentence: an item waits (its banner offering the key where one can pay) and a session's prompt is turned away until
 * the reset, or the person is asked, or the key pays. `who` names the agent where the card covers more than one. Where
 * nothing pays, it says only what the account can do.
 */
export function limitMeaning(
	choices: readonly PayWithChoice[],
	harness: HarnessId,
	row: LimitRow,
	who?: string,
	now = Date.now(),
): string {
	const keyName = SOURCE_NAMES[row.provider];
	const planName = PLAN_NAMES[row.provider];
	// An agent with no choice of its own (Windlass) has the key stand in only for a model the key offers.
	const hasKey = planWithoutChoice(harness) ? row.key !== null && row.fixedKey : row.key !== null;
	const item = payWithFor(choices, harness, "item", hasKey);
	const lead = who
		? `When ${who} runs, `
		: row.where === "machine"
			? `When ${HARNESS_NAMES[harness]} runs on your own machines, `
			: "";
	const said = (sentence: string) => (lead ? lead + sentence : sentence[0]!.toUpperCase() + sentence.slice(1));
	// Where nothing pays, what the turn's start refuses with (`decidePayer`, the turn's key sentence) says what to do.
	const refusal = () => {
		const decision = decidePayer({
			rule: item,
			origin: "item",
			plan: row.plan && { ...row.plan, health: "ok", running: 0 },
			hasKey,
			cap: Number.POSITIVE_INFINITY,
			keyMessage: hostedKeyMessage(harness, undefined, row.planMay),
			at: now,
		});
		return "refuse" in decision ? decision.refuse : "";
	};
	if (item.payWith === "key") {
		if (hasKey) return said(`only your ${keyName} key pays. The plan is not used.`);
		// The choice leaves nothing: the server's sentence for that cause, which says how to undo it here.
		return `${payWithCause(harness, "key")} ${payWithChange("key", " here")}`;
	}
	if (!row.plan) {
		if (item.payWith === "plan") return `${payWithCause(harness, "plan")} ${payWithChange("plan", " here")}`;
		return hasKey
			? said(`no ${planName} can pay, so your ${keyName} key does.`)
			: said(`no ${planName} can pay. ${refusal()}`);
	}
	const itemWords = (decision: PayerDecision) =>
		"pay" in decision
			? `switch to your ${keyName} key`
			: "wait" in decision && decision.wait.keyNow
				? "wait and offer your key"
				: "wait for the reset";
	const sessionWords = (decision: PayerDecision) =>
		"pay" in decision
			? `sessions switch to your ${keyName} key`
			: "ask" in decision
				? "sessions ask you first"
				: "a session's prompt is turned away until then";
	const items = atLimit(item, "item", row, hasKey, now);
	const sessions = atLimit(payWithFor(choices, harness, "interactive", hasKey), "interactive", row, hasKey, now);
	const what =
		"pay" in items && "pay" in sessions
			? `items and sessions ${itemWords(items)}`
			: `items ${itemWords(items)} and ${sessionWords(sessions)}`;
	if (!hasKey) return said(`at its limit, ${what}.`);
	if (item.payWith === "plan" && !item.keyWhenLimited) return said(`only the plan pays. At its limit, ${what}.`);
	return said(`at the plan's limit, ${what}.`);
}
