// What happens to a case (scripts/resolver-differential.ts): the run decideRun gives it for its role, in the order
// the server asks (an item's builder first, then the step at the builder's place on its agent), as "launched as this
// agent, on this model and effort, paid by this" or "refused" with a code. decideRun's whatPays is the launch check.
import type { DefaultPlace, HarnessId } from "../../server/src/contract.js";
import { runnable, modelsAt } from "../../server/src/factory/agent-models.js";
import {
	type Decision,
	type RunAccount,
	type RunContext,
	type RunRole,
	canonicalLayer,
	decideRun,
	isRefused,
} from "../../server/src/factory/decide-run.js";
import { whatPays } from "../../server/src/paying.js";
import {
	agentModelIds,
	canonicalModelId,
	capabilitiesOf,
	machineHarness,
	planProviders,
} from "../../server/src/sandbox/harnesses.js";
import { type Case, MACHINE_ID, NOW, type RunSettings } from "./space.js";

export interface Outcome {
	state: "launched" | "waits" | "refused";
	code: string | null;
	agent: HarnessId | null;
	place: "hosted" | "machine" | null;
	/** The model as the agent was given it; null is its default. */
	model: string | null;
	/** The model the turn runs: `model`, else the default of the agent's list at the place. */
	runs: string | null;
	effort: string | null;
	/** What pays: "plan openai", "key anthropic", "machine" (a frozen outcome may say "waits plan openai", "asks"); "nothing". */
	payer: string;
	chosen: "" | "model" | "effort" | "model+effort";
	/** Where it ended: at the role's own run, or before it, at the item's builder. */
	stage: "step" | "builder";
	/** The refusal's sentence, for the report (never compared). */
	why?: string;
}

export const encode = (o: Outcome): string =>
	[
		o.state,
		o.code ?? "",
		o.agent ?? "",
		o.place ?? "",
		o.model ?? "",
		o.runs ?? "",
		o.effort ?? "",
		o.payer,
		o.chosen,
		o.stage,
	].join("|");
export function decode(text: string): Outcome {
	const [state, code, agent, place, model, runs, effort, payer, chosen, stage] = text.split("|") as string[];
	const or = <T extends string>(value: string | undefined) => (value ? (value as T) : null);
	return {
		state: state as Outcome["state"],
		code: or(code),
		agent: or<HarnessId>(agent),
		place: or<"hosted" | "machine">(place),
		model: or(model),
		runs: or(runs),
		effort: or(effort),
		payer: payer ?? "nothing",
		chosen: (chosen ?? "") as Outcome["chosen"],
		stage: stage === "builder" ? "builder" : "step",
	};
}

/** The case's account as decideRun reads it. */
export function accountOf(one: Case): RunAccount {
	return {
		paying: one.account,
		machines: one.machines,
		models: place => modelsAt(one.sources, place),
	};
}

/**
 * A layer as main stored it, as the person re-picks it after the deploy: one canonical model, the agent's own where
 * the layer names another agent than Windlass and saved one for it, with its effort.
 */
export function newLayer(layer: RunSettings | undefined): RunSettings | undefined {
	if (!layer) return undefined;
	const { machineModel, machineEffort, ...rest } = layer;
	const other = !!layer.harness && !!machineHarness(layer.harness);
	return {
		...canonicalLayer({ ...rest, ...(other && machineModel ? { model: machineModel } : {}) }),
		...(other && machineEffort && { effort: machineEffort }),
		...(layer.reviewModel && { reviewModel: canonicalLayer({ model: layer.reviewModel }).model }),
	};
}

const placeOf = (place: DefaultPlace): Outcome["place"] => (place === "hosted" ? "hosted" : "machine");

function outcome(one: Case, decided: Decision, chosen: Outcome["chosen"], stage: Outcome["stage"]): Outcome {
	if (isRefused(decided))
		return {
			state: "refused",
			code: decided.code,
			agent: decided.agent,
			place: placeOf(decided.place),
			model: decided.model,
			runs: null,
			effort: null,
			payer: "nothing",
			chosen,
			stage,
			why: decided.refused,
		};
	const list = runnable(accountOf(one).models(decided.place)[decided.agent]);
	return {
		state: "launched",
		code: null,
		agent: decided.agent,
		place: placeOf(decided.place),
		model: decided.model,
		runs: decided.model ?? list?.defaultModel ?? null,
		effort: decided.effort,
		payer: decided.payer ?? "nothing",
		chosen,
		stage,
	};
}

/** The case's outcome under decideRun, by the path the server takes for its role; `upTo` its item's builder's. */
export function outcomeOf(one: Case, upTo?: "builder"): Outcome {
	const account = accountOf(one);
	const { role, chosen } = one;
	// The person picks a model from what the picker shows: the agent they named, else the one saved, else Windlass's.
	const shown =
		chosen.agent ??
		(role === "session" ? undefined : (one.layers.repository?.harness ?? one.layers.account.harness)) ??
		"windlass";
	const model = canonicalModelId(chosen.model(shown), shown);
	const chose = [model && "model", chosen.effort && "effort"].filter(Boolean).join("+") as Outcome["chosen"];
	const named = one.place === "hosted" || (one.place && typeof one.place === "object") ? one.place : undefined;
	const saved: RunContext = { account: newLayer(one.layers.account), repository: newLayer(one.layers.repository) };

	if (role === "session") {
		const item = canonicalLayer({ ...(chosen.agent && { harness: chosen.agent }), model });
		const decided = decideRun(account, { item }, "session", {
			...(chosen.agent && { agent: chosen.agent }),
			...(named && { place: named }),
		});
		return outcome(one, decided, chose, "step");
	}
	if (role === "setup") return outcome(one, decideRun(account, saved, "setup"), "", "step");

	// A step of an item: its builder first, on the item's choices; a part's choices are the part's own.
	const ownPart = role === "part" || role === "repair";
	const item = ownPart
		? {}
		: canonicalLayer({
				...(chosen.agent && { harness: chosen.agent }),
				model,
				...(chosen.effort && { effort: chosen.effort }),
			});
	const context: RunContext = { ...saved, item };
	const builder = decideRun(account, context, "builder");
	if (isRefused(builder) || upTo || role === "quick")
		return outcome(one, builder, ownPart ? "" : chose, role === "quick" ? "step" : "builder");
	const ask = { place: builder.place, agent: builder.agent };
	if (role === "critic") {
		const critic = decideRun(account, context, "critic", ask);
		// Its verdict counts only from an agent with the restricted reviewer (user.ts `criticRun`).
		if (!isRefused(critic) && !capabilitiesOf(critic.agent).restrictedReview)
			return { ...outcome(one, critic, chose, "step"), state: "refused", code: "critic_unpaid", payer: "nothing" };
		return outcome(one, critic, chose, "step");
	}
	if (!ownPart) return outcome(one, decideRun(account, context, role as RunRole, ask), chose, "step");
	const agent = chosen.agent
		? {
				harness: chosen.agent,
				...(chosen.model(chosen.agent) && { model: chosen.model(chosen.agent)! }),
				...(chosen.effort && { effort: chosen.effort }),
			}
		: undefined;
	const part = decideRun(account, context, role, { place: builder.place, part: { ...(agent && { agent }) } });
	return outcome(one, part, chose, "step");
}

/**
 * What would pay for `agent` on a model (canonical) at a place, as Pay with orders it: its saved choice, else the plan
 * then the key, each with its own spelling (whatPays held to that payer).
 */
export function payerFor(one: Case, agent: HarnessId, place: "hosted" | "machine", model: string | null): string {
	const machine = place === "machine" ? one.machines.find(m => m.machineId === MACHINE_ID) : undefined;
	const choice = one.account.payWith.find(c => c.harness === agent && c.updatedAt !== null)?.payWith;
	const kinds =
		choice === "key" ? (["key"] as const) : choice === "plan" ? (["plan"] as const) : (["plan", "key"] as const);
	for (const via of kinds) {
		// A plan pays only for its own vendor's models.
		if (via === "plan" && model && !planProviders(agent).some(p => model.startsWith(`${p}/`))) continue;
		const spelled = model ? agentModelIds(agent, model, [via])[0] : undefined;
		if (model && !spelled) continue;
		const paying = whatPays(one.account, {
			agent,
			place: machine ? { kind: "machine", machine } : { kind: "hosted" },
			...(spelled && { model: spelled }),
			at: NOW,
			via,
		});
		if ("pays" in paying)
			return paying.pays === "machine" ? "machine" : `${paying.pays.plan ? "plan" : "key"} ${paying.pays.provider}`;
		if ("waits" in paying) return `plan ${paying.plan}`;
		if ("asks" in paying && paying.plan) return `plan ${paying.plan}`;
	}
	return "nothing";
}
