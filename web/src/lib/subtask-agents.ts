/**
 * Which agent each subtask of a feature runs, as the plan view and its approval card show and change it
 * (`PlanSubtask.agent`). What a place offers is read from the machines the page has: Windlass anywhere,
 * and on a machine every agent a work item may run that its runner reports signed in ("token"). The
 * models and efforts are the account's for Windlass and the machine's catalog for another agent, the
 * lists the server holds a child's session to; a choice is judged with the server's own check
 * (server/src/factory/placement.ts, `agentModelProblem`, through `choosePlacement`).
 */
import type {
	HarnessId,
	HarnessOptions,
	MachineSummary,
	ModelList,
	PayWithChoice,
	PlanSubtask,
	SubtaskAgent,
} from "@contract";
import type { AgentModels } from "../../../server/src/factory/placement.js";
import { runnable, modelsAt } from "../../../server/src/factory/agent-models.js";
import { ACCOUNT_AGENTS, subtaskHarnessProblem, usesAccountModels } from "../../../server/src/sandbox/harnesses.js";
import { HARNESS_NAMES, MACHINE_HARNESS_ORDER } from "./acp";
import { hostedAgentPayProblem, machineSources, partAgentProblem } from "./availability";
import { machineLabel } from "./machines";
import { cleanModelName, modelName } from "./models";

/** One agent a subtask may run at a place, and why it cannot be chosen there, if it cannot. */
export interface AgentChoice {
	id: HarnessId;
	name: string;
	problem: string | null;
}

/**
 * The agents a subtask may run at a place: those the account's own plans and keys pay for (Windlass), with why nothing
 * connected pays for them there (`windlass`), and every other agent, each with why it cannot build a part there where
 * it cannot (availability.ts). Null machine: this platform.
 */
export function agentChoices(
	machine: MachineSummary | null,
	keys: readonly import("../../../server/src/sandbox/harnesses.js").HostedCredential[] | null = [],
	keyProfile = false,
	plansAllowed = false,
	windlass: string | null = null,
	payWith?: readonly PayWithChoice[],
): AgentChoice[] {
	const choices: AgentChoice[] = ACCOUNT_AGENTS.map(id => ({ id, name: HARNESS_NAMES[id], problem: windlass }));
	// Every agent is listed. One that cannot build a part here says why, as the server will when the plan is checked.
	for (const id of MACHINE_HARNESS_ORDER)
		choices.push({
			id,
			name: HARNESS_NAMES[id],
			problem:
				subtaskHarnessProblem(id) ??
				(machine
					? partAgentProblem(machine, id, payWith)
					: hostedAgentPayProblem(id, keys, keyProfile, plansAllowed, payWith)),
		});
	return choices;
}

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

/** The model list an agent offers at a machine (`modelsAt`); null where it offers none, or its catalog is not read yet. */
export function machineModels(
	machine: MachineSummary | null,
	harness: HarnessId,
	catalogs: Catalogs,
): ModelList | null {
	if (!machine || usesAccountModels(harness)) return null;
	const at = { machine: machine.machineId };
	return runnable(modelsAt({ machines: machineSources(machine, catalogs[at.machine]) }, at)[harness]);
}

/**
 * The lists the server's check holds a subtask's choice to (placement.ts, `AgentModels`): the account's
 * for Windlass and each machine agent's catalog. One not read yet is left out, and not judged here.
 */
export function agentModelsOf(
	machines: MachineSummary[] | null,
	catalogs: Catalogs,
	windlass: ModelList | null,
): AgentModels {
	const byMachine: NonNullable<AgentModels["machines"]> = {};
	for (const machine of machines ?? [])
		for (const reported of machine.harnesses ?? []) {
			const list = machineModels(machine, reported.id, catalogs);
			if (list) (byMachine[machine.machineId] ??= {})[reported.id] = list;
		}
	return { windlass, machines: byMachine };
}

/** A subtask's agent in short words: its name, model and effort, each as the page names them. */
export function agentParts(
	agent: SubtaskAgent | undefined,
	list: ModelList | null,
): { name: string; model: string; effort: string | null } {
	const harness = agent?.harness ?? "windlass";
	const model = agent?.model
		? cleanModelName(agent.model, harness === "windlass" ? null : modelName(list, agent.model))
		: harness === "windlass"
			? "the feature's model"
			: "its default model";
	return {
		name: HARNESS_NAMES[harness],
		model,
		effort: agent?.effort ?? null,
	};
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
