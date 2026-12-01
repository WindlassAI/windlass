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
	payerUnder,
	payWithFor,
} from "../../../server/src/pay-with.js";
import { payWithCause, payWithChange } from "../../../server/src/pay-with.js";
import {
	hostedKeyMessage,
	planAllowedAt,
	planProviders,
	agentModelIds,
	canonicalModelId,
	capabilitiesOf,
	windlassKeyModels,
} from "../../../server/src/sandbox/harnesses.js";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "./acp";
import { SOURCE_NAMES } from "./models";

import { PLAN_ORDER } from "./connection-rows";
import { type ConnectionInputs, connectedPlan, machineCell, type PayPlace, usablePlan } from "./connections-page";

/** A plan's limit on Connections: one agent's plan, the key beside it, and the agent's Pay with choice. */
export interface LimitRow {
	provider: PlanProvider;
	/** The plan agent whose stored Pay with choice this is (server/src/pay-with.ts keys it by agent). */
	harness: HarnessId;
	/**
	 * The plan, where turns can pay with it (`usablePlan`): on Hosted, or else on the user's machines, where the plan
	 * agent pays through the platform there (`where`); null where a choice saved earlier outlived it.
	 */
	plan: ModelPlanStatus | null;
	/**
	 * The plan as connected where it cannot pay now (its check failed, or plans are off here): its card still offers
	 * Pay with and "If the plan stops, let my key pay", which the run's refusal tells the person to tick (decision A).
	 */
	stopped?: ModelPlanStatus;
	/** Where the choice applies: Hosted, or only the user's own machines (the ChatGPT plan with plans off). */
	where: PayPlace;
	/** The key that can pay in the plan's place: for an agent on the account's models, one that offers its model. */
	key: ModelProviderStatus | null;
	/** Whether the plan may pay where the choice applies (`planAllowedAt`): the turn's sentence offers it only then. */
	planMay: boolean;
	/** Whether there is anything to choose: a plan and a key, or a choice saved earlier that is not the default. */
	choosable: boolean;
}

/**
 * A row per plan turns can pay with and agent it pays for, in plan order, with that agent's Pay with choice: the plan
 * on Hosted, or, where it pays only on the user's own machines, the agent on one of `machines` that pays through the
 * platform there (agent-session.ts `machinePaysWith`); and one per choice saved earlier that is not the default, plan
 * or not, so that it can be seen and undone. The page shows a card only for a choosable one; a lone plan's own row
 * says what its limit does. `model`: the model the agent on the account's models runs with nothing chosen.
 */
export function limitRows(
	inputs: ConnectionInputs,
	choices: readonly PayWithChoice[],
	context: { machines?: readonly MachineSummary[]; model?: string | null } = {},
): LimitRow[] {
	const keys = inputs.keys.filter(one => one.ok);
	const pairs = PLAN_ORDER.flatMap(provider =>
		HARNESS_DISPLAY_ORDER.filter(one => PAY_WITH_HARNESSES.includes(one) && planProviders(one).includes(provider)).map(
			harness => ({ provider, harness }),
		),
	);
	return pairs.flatMap(({ provider, harness }) => {
		const hosted = usablePlan(provider, "hosted", inputs);
		const throughPlatform = (context.machines ?? []).some(
			machine => machineCell(harness, machine, inputs).account === true,
		);
		const plan = hosted ?? (throughPlatform ? usablePlan(provider, "machine", inputs) : null);
		const choice = choices.find(one => one.harness === harness);
		const changed = choice !== undefined && (choice.payWith !== "plan-then-key" || choice.whenLimited !== null);
		// A plan connected that cannot pay now (its check failed, or plans are off here) keeps its card where a key could
		// pay in its place: the run is refused until "If the plan stops, let my key pay" is ticked. None for a plan not
		// connected: a saved choice is undone on the row it sets aside instead.
		const stopped = plan ? null : connectedPlan(provider, inputs);
		if (!plan && !stopped) return [];
		// An agent on the account's models pays with the key only for a model the key offers (pay-with.ts `keyFor`).
		const model = context.model;
		const spelled = agentModelIds(harness, canonicalModelId(model, harness), ["key"]);
		const offered =
			capabilitiesOf(harness).models !== "account" || windlassKeyModels(keys).some(one => spelled.includes(one.id));
		const key = (offered && keys.find(one => one.provider === provider)) || null;
		if (stopped && key === null && !changed) return [];
		return [
			{
				provider,
				harness,
				plan,
				...(stopped && { stopped }),
				where: hosted || !plan ? ("hosted" as const) : ("machine" as const),
				key,
				planMay: planAllowedAt(provider, inputs.plans.allowed, !hosted && plan !== null),
				choosable: key !== null || changed,
			},
		];
	});
}

/**
 * What happens to `harness`'s turns once its plan stops working (or cannot pay where they run), as their start
 * decides it (`payerUnder`): the key pays (only with "If the plan stops, let my key pay" ticked), or the agent stops
 * and says why. Null where the plan never pays ("Key only") or there is none.
 */
export function stoppedMeaning(choices: readonly PayWithChoice[], harness: HarnessId, row: LimitRow): string | null {
	const rule = payWithFor(choices, harness, "item", row.key !== null);
	if (rule.payWith === "key" || !row.plan) return null;
	return payerUnder(rule, false, row.key !== null)
		? `If the plan stops working, your ${SOURCE_NAMES[row.provider]} key pays.`
		: `If the plan stops working, ${HARNESS_NAMES[harness]} stops and tells you.`;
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
	const hasKey = row.key !== null;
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
		if (hasKey) return said(`only your ${keyName} key pays. The plan is never used, so its limit changes nothing.`);
		// The choice leaves nothing: the server's sentence for that cause, which says how to undo it here.
		return `${payWithCause(harness, "key")} ${payWithChange("key", " here")}`;
	}
	if (!row.plan) {
		if (item.payWith === "plan") return `${payWithCause(harness, "plan")} ${payWithChange("plan", " here")}`;
		return payerUnder(item, false, hasKey)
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
	if (item.payWith === "plan") return said(`only the plan pays. At its limit, ${what}.`);
	return said(`at the plan's limit, ${what}.`);
}
