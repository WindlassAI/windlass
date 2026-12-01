/**
 * Which agent each subtask of a feature runs, as the plan view and its approval card show and change it
 * (`PlanSubtask.agent`). What a part runs and what its pickers offer are decideRun's (lib/run.ts), over the
 * feature's own run as layers (`featureContext`).
 */
import type { HarnessId, HarnessOptions, MachineSummary, PlanSubtask, SubtaskAgent } from "@contract";
import type { ResolvedRun, RunContext, RunSettings, Source } from "../../../server/src/factory/decide-run";
import { DEFAULT_AGENT, canonicalModelId, capabilitiesOf } from "../../../server/src/sandbox/harnesses.js";
import { HARNESS_NAMES } from "./acp";
import { machineLabel } from "./machines";
import { cleanModelName } from "./models";

/** The machine a subtask prefers, by its name (or the feature's, which it inherits); null for this platform or a name no machine has. */
export function preferredMachine(
	task: PlanSubtask,
	parent: string,
	machines: MachineSummary[] | null,
): MachineSummary | null {
	const bound = task.review?.places[0]?.place;
	if (bound)
		return bound.kind === "hosted" ? null : (machines?.find(machine => machine.machineId === bound.machineId) ?? null);
	const name = task.place?.prefer ?? parent;
	return machines?.find(machine => machineLabel(machine) === name) ?? null;
}

/** The catalogs its digests name, as the page read them, by machine id and agent. */
export type Catalogs = Record<string, Partial<Record<HarnessId, HarnessOptions>>>;

/** A subtask's agent in short words: its name, model and effort. No model: the feature's for an agent on the account's models. */
export function agentParts(agent: SubtaskAgent | undefined): { name: string; model: string; effort: string | null } {
	const harness = agent?.harness ?? DEFAULT_AGENT;
	const model = agent?.model
		? cleanModelName(agent.model)
		: capabilitiesOf(harness).models === "account"
			? "the feature's model"
			: "its default model";
	return { name: HARNESS_NAMES[harness], model, effort: agent?.effort ?? null };
}

/**
 * The feature's own run as layers decideRun reads for its parts: each of its agent, model and effort in the layer it
 * came from, so a part's pickers are judged as the server judges the part.
 */
export function featureContext(run: ResolvedRun | undefined): RunContext {
	const context: RunContext = {};
	if (!run) return context;
	const put = (source: Source, patch: RunSettings) => {
		if (source !== "deployment") context[source] = { ...context[source], ...patch };
	};
	put(run.sources.agent, { harness: run.agent });
	put(run.sources.model, { model: canonicalModelId(run.gaveWay?.model ?? run.model, run.agent) });
	put(run.sources.effort, { effort: run.effort });
	return context;
}

/** The agent a draft names, as the plan saves it. No agent runs the resolved default; Windlass is a choice of its own. */
export function cleanAgent(agent: SubtaskAgent | null | undefined): SubtaskAgent | undefined {
	if (!agent) return undefined;
	return {
		harness: agent.harness,
		...(agent.model && { model: agent.model }),
		...(agent.effort && { effort: agent.effort }),
	};
}

/** A subtask with the person's choice of agent applied. */
export function withAgent(task: PlanSubtask, agent: SubtaskAgent | null | undefined): PlanSubtask {
	const {
		agent: _agent,
		resolved,
		review,
		placementProblem,
		placementCannotRun,
		placementWait,
		requestedLargerSize,
		...rest
	} = task;
	const chosen = cleanAgent(agent);
	return chosen ? { ...rest, agent: chosen } : rest;
}

export const agentChanged = (task: PlanSubtask, agent: SubtaskAgent | null | undefined) =>
	JSON.stringify(cleanAgent(task.agent) ?? null) !== JSON.stringify(cleanAgent(agent) ?? null);
