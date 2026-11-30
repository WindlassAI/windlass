import type { HarnessId, MachineSummary, SandboxProfileId } from "@contract";
import {
	type ListedProfile,
	availability,
	credentialsOf,
	refusalText,
	windlassCredentials,
	windlassRefusal,
} from "../../../server/src/sandbox/availability.js";
import { type HostedCredential, NO_HOSTED_PROFILE, hostedAgentProblem } from "../../../server/src/sandbox/harnesses.js";
import { unpaidPlanModels } from "../../../server/src/account-models.js";
import type { ModelList } from "@contract";
import { type ConnectionInputs, connectionsOf } from "./connections";

/**
 * Why this agent cannot do this work on the machine, as the server will say it when the work is started: the rule
 * and what to do about it. Null when it can. With a profile: in that isolation; without: in any the machine has.
 */
function agentProblem(
	role: "session" | "quick" | "part",
	machine: MachineSummary,
	agent: HarnessId,
	profile?: SandboxProfileId,
): string | null {
	const verdict = availability({
		agent,
		role,
		place: { kind: "machine", machine },
		...(profile && { profile }),
		// A machine's report already says what pays for its agents.
		credentials: { keys: [] },
	});
	return verdict.ok ? null : refusalText(verdict);
}

/** For a work item, which nobody watches: its agent must be paid for already. */
export const itemAgentProblem = (machine: MachineSummary, agent: HarnessId, profile?: SandboxProfileId) =>
	agentProblem("quick", machine, agent, profile);

/**
 * Why a work item cannot run this agent on Hosted, in the isolation named or in any; null when it can. `credentials`
 * are the plans and keys that can pay there.
 */
export function hostedItemAgentProblem(
	profiles: readonly ListedProfile[],
	credentials: readonly HostedCredential[],
	agent: HarnessId,
	profile?: SandboxProfileId,
): string | null {
	const verdict = availability({
		agent,
		role: "quick",
		place: { kind: "hosted", profiles },
		...(profile && { profile }),
		credentials: credentialsOf(credentials),
	});
	return verdict.ok ? null : refusalText(verdict);
}

/** For a part of a Plan-first item. */
export const partAgentProblem = (machine: MachineSummary, agent: HarnessId, profile?: SandboxProfileId) =>
	agentProblem("part", machine, agent, profile);

/** For a session a person starts. */
export const sessionAgentProblem = (machine: MachineSummary, agent: HarnessId, profile?: SandboxProfileId) =>
	agentProblem("session", machine, agent, profile);

/**
 * Why Windlass cannot run `model` (absent: the account's default) at a place on what the account connected, as the
 * server says it when the work is started; null when it can, before the connections are read, and for the demo.
 */
export function windlassProblem(
	inputs: ConnectionInputs | null,
	model?: string | null,
	onMachine = false,
): string | null {
	if (!inputs?.canConnectChatgpt) return null;
	return windlassRefusal(
		windlassCredentials(connectionsOf(inputs, [], []), onMachine, inputs.machinesOffered ?? true),
		model || undefined,
	);
}

/**
 * Windlass's models at a place as the server lists them there (`modelsOf` with the place): where the ChatGPT sign-in
 * cannot pay (`unpaidPlanModels`), only the keys', a key's model the default, so what is shown is what runs. Null
 * until the list and the connections are read; the account's list as it is for the demo.
 */
export function windlassModelsAt(
	list: ModelList | null,
	inputs: ConnectionInputs | null,
	onMachine: boolean,
): ModelList | null {
	if (!list || !inputs) return null;
	if (!inputs.canConnectChatgpt) return list;
	return unpaidPlanModels(inputs.plans.allowed, onMachine, inputs.keys) ?? list;
}

/**
 * Why an agent cannot run on Hosted, as the pickers say it (`hostedAgentProblem`); null where it can. Keys and plans
 * that could not be read (`keysReading` false, `keys` null) hold no judgement of what pays: the agent can be chosen,
 * and the server judges what pays when the work is sent. That Hosted has no isolation for it still holds.
 */
export function hostedPickerProblem(
	id: Exclude<HarnessId, "windlass">,
	keys: readonly HostedCredential[] | null,
	keyProfile: boolean,
	plansAllowed: boolean,
	keysReading: boolean,
): string | null {
	// Only what pays is left to the server; whether Hosted can run the agent at all does not hang on the keys.
	if (keys === null && !keysReading) return keyProfile ? null : NO_HOSTED_PROFILE;
	return hostedAgentProblem(id, keys, keyProfile, plansAllowed);
}
