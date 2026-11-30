import type { HarnessId, MachineSummary, PayWithChoice, SandboxProfileId } from "@contract";
import {
	type ListedProfile,
	availability,
	credentialsOf,
	hostedPayProblem,
	refusalText,
	windlassCredentials,
	windlassRefusal,
} from "../../../server/src/sandbox/availability.js";
import { type HostedCredential, NO_HOSTED_PROFILE } from "../../../server/src/sandbox/harnesses.js";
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
	payWith?: readonly PayWithChoice[],
): string | null {
	const verdict = availability({
		agent,
		role,
		place: { kind: "machine", machine },
		...(profile && { profile }),
		// A machine's report already says what pays for its agents (Pay with applied, `listedPaying`); the choices
		// name the cause where they leave nothing.
		credentials: { keys: [], ...(payWith && { payWith }) },
	});
	return verdict.ok ? null : refusalText(verdict);
}

/** For a work item, which nobody watches: its agent must be paid for already. */
export const itemAgentProblem = (
	machine: MachineSummary,
	agent: HarnessId,
	profile?: SandboxProfileId,
	payWith?: readonly PayWithChoice[],
) => agentProblem("quick", machine, agent, profile, payWith);

/**
 * Why a work item cannot run this agent on Hosted, in the isolation named or in any; null when it can. `credentials`
 * are the plans and keys that can pay there.
 */
export function hostedItemAgentProblem(
	profiles: readonly ListedProfile[],
	credentials: readonly HostedCredential[],
	agent: HarnessId,
	profile?: SandboxProfileId,
	payWith?: readonly PayWithChoice[],
): string | null {
	const verdict = availability({
		agent,
		role: "quick",
		place: { kind: "hosted", profiles },
		...(profile && { profile }),
		credentials: credentialsOf(credentials, payWith),
	});
	return verdict.ok ? null : refusalText(verdict);
}

/** For a part of a Plan-first item. */
export const partAgentProblem = (
	machine: MachineSummary,
	agent: HarnessId,
	profile?: SandboxProfileId,
	payWith?: readonly PayWithChoice[],
) => agentProblem("part", machine, agent, profile, payWith);

/** For a session a person starts. */
export const sessionAgentProblem = (
	machine: MachineSummary,
	agent: HarnessId,
	profile?: SandboxProfileId,
	payWith?: readonly PayWithChoice[],
) => agentProblem("session", machine, agent, profile, payWith);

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
	const stopped = inputs.plans.plans.some(plan => plan.provider === "openai" && plan.ok && plan.health === "invalid");
	return unpaidPlanModels(inputs.plans.allowed, onMachine, inputs.keys, stopped, inputs.chatgpt) ?? list;
}

/**
 * Why an agent cannot run on Hosted, as the server refuses it (`hostedPayProblem`: what pays, Pay with applied, in
 * the turn's words; then whether Hosted has an isolation for it); null where it can. `keys` null while they are read.
 */
export function hostedAgentPayProblem(
	id: Exclude<HarnessId, "windlass">,
	keys: readonly HostedCredential[] | null,
	keyProfile: boolean,
	plansAllowed: boolean,
	payWith?: readonly PayWithChoice[],
	model?: string,
): string | null {
	if (!keys) return "Reading your keys and plans…";
	return (
		hostedPayProblem(id, credentialsOf(keys, payWith), plansAllowed, model) ?? (keyProfile ? null : NO_HOSTED_PROFILE)
	);
}

/**
 * Why an agent cannot run on Hosted, as the pickers say it (`hostedAgentPayProblem`); null where it can. Keys and
 * plans that could not be read (`keysReading` false, `keys` null) hold no judgement of what pays: the agent can be
 * chosen, and the server judges what pays when the work is sent. That Hosted has no isolation for it still holds.
 */
export function hostedPickerProblem(
	id: Exclude<HarnessId, "windlass">,
	keys: readonly HostedCredential[] | null,
	keyProfile: boolean,
	plansAllowed: boolean,
	keysReading: boolean,
	payWith?: readonly PayWithChoice[],
): string | null {
	// Only what pays is left to the server; whether Hosted can run the agent at all does not hang on the keys.
	if (keys === null && !keysReading) return keyProfile ? null : NO_HOSTED_PROFILE;
	return hostedAgentPayProblem(id, keys, keyProfile, plansAllowed, payWith);
}
