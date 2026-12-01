import type { HarnessId, HarnessOptions, MachineSummary, PayWithChoice } from "@contract";
import {
	type ListedProfile,
	availability,
	credentialsOf,
	hostedPayProblem,
	refusalText,
	windlassCredentials,
	windlassRefusal,
} from "../../../server/src/sandbox/availability.js";
import {
	DEFAULT_AGENT,
	type HostedCredential,
	NO_HOSTED_PROFILE,
	capabilitiesOf,
} from "../../../server/src/sandbox/harnesses.js";
import { type ModelSources, runnable, modelsAt } from "../../../server/src/factory/agent-models.js";
import { narrowingChoice } from "../../../server/src/pay-with.js";
import type { ModelList } from "@contract";
import { type ConnectionInputs, connectionsOf } from "./connections";

/**
 * Why this agent cannot do this work on the machine, as the server will say it when the work is started: the rule
 * and what to do about it. Null when it can.
 */
function agentProblem(
	role: "session" | "quick" | "part",
	machine: MachineSummary,
	agent: HarnessId,
	payWith?: readonly PayWithChoice[],
): string | null {
	const verdict = availability({
		agent,
		role,
		place: { kind: "machine", machine },
		// A machine's report already says what pays for its agents (Pay with applied, `listedPaying`); the choices
		// name the cause where they leave nothing.
		credentials: { keys: [], ...(payWith && { payWith }) },
	});
	return verdict.ok ? null : refusalText(verdict);
}

/** For a work item, which nobody watches: its agent must be paid for already. */
export const itemAgentProblem = (machine: MachineSummary, agent: HarnessId, payWith?: readonly PayWithChoice[]) =>
	agentProblem("quick", machine, agent, payWith);

/**
 * Why a work item cannot run this agent on Hosted; null when it can. `credentials`
 * are the plans and keys that can pay there.
 */
export function hostedItemAgentProblem(
	profile: ListedProfile,
	credentials: readonly HostedCredential[],
	agent: HarnessId,
	payWith?: readonly PayWithChoice[],
): string | null {
	const verdict = availability({
		agent,
		role: "quick",
		place: { kind: "hosted", profile },
		credentials: credentialsOf(credentials, payWith),
	});
	return verdict.ok ? null : refusalText(verdict);
}

/** For a part of a Plan-first item. */
export const partAgentProblem = (machine: MachineSummary, agent: HarnessId, payWith?: readonly PayWithChoice[]) =>
	agentProblem("part", machine, agent, payWith);

/** For a session a person starts. */
export const sessionAgentProblem = (machine: MachineSummary, agent: HarnessId, payWith?: readonly PayWithChoice[]) =>
	agentProblem("session", machine, agent, payWith);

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
		windlassCredentials(connectionsOf(inputs, [], null), onMachine, inputs.machinesOffered ?? true),
		model || undefined,
	);
}

/**
 * What the server's `modelsAt` reads, from what the pages read: the account's list (null: not given, so that only a
 * list of the keys' models is answered, where the plan does not pay) and its connections.
 */
export function accountSources(list: ModelList | null, inputs: ConnectionInputs): ModelSources {
	const stopped = inputs.plans.plans.some(plan => plan.provider === "openai" && plan.ok && plan.health === "invalid");
	return {
		account: list,
		keys: inputs.keys,
		// The demo cannot connect a plan: its list is the deployment's at every place.
		...(inputs.canConnectChatgpt && {
			chatgpt: {
				plansAllowed: inputs.plans.allowed,
				signedIn: inputs.chatgpt,
				stopped,
				narrowed: narrowingChoice(inputs.payWith, DEFAULT_AGENT),
			},
		}),
	};
}

/**
 * Windlass's models at a place as the server lists them there (`modelsAt`): where the ChatGPT sign-in does not pay
 * (also under Pay with "Key only"), only the keys', a key's model the default, so what is shown is what runs. `list`
 * already follows the choice (the server's `modelsOf`). Null until the list and the connections are read; the
 * account's list as it is for the demo.
 */
export function windlassModelsAt(
	list: ModelList | null,
	inputs: ConnectionInputs | null,
	onMachine: boolean,
): ModelList | null {
	if (!list || !inputs) return null;
	return runnable(modelsAt(accountSources(list, inputs), onMachine ? "any-machine" : "hosted")[DEFAULT_AGENT]);
}

/** What a page read of the account: its model list, its connections, and what pays on Hosted (null while read). */
export interface ModelsRead {
	list: ModelList | null;
	inputs: ConnectionInputs | null;
	credentials?: readonly HostedCredential[] | null;
	/** The saved Pay with choices, where `inputs` is not read (absent: those `inputs` has). */
	payWith?: readonly PayWithChoice[];
}

/** A machine's agents as `modelsAt` reads them, each with the catalog its digest names where the page read it. */
export const machineSources = (
	machine: MachineSummary,
	catalogs: Partial<Record<HarnessId, HarnessOptions>> = {},
): ModelSources["machines"] => ({
	[machine.machineId]: (machine.harnesses ?? []).map(entry => ({ ...entry, catalog: catalogs[entry.id] })),
});

/**
 * The models `agent` offers where a run is placed, as the pickers show them: the server's `modelsAt` over what the
 * page read. Windlass's are the account's there (`windlassModelsAt`); another agent's are its machine's catalog
 * (`catalog`, as the page read it), or Hosted's with no machine. Null where none runs (the pickers say why from
 * availability.ts) and where none is known yet: keys not read, a catalog not read, or "any machine".
 */
export function agentModelsAt(
	read: ModelsRead,
	agent: HarnessId,
	at: { onMachine: boolean; machine: MachineSummary | null; catalog?: HarnessOptions },
): ModelList | null {
	if (capabilitiesOf(agent).models === "account") return windlassModelsAt(read.list, read.inputs, at.onMachine);
	if (at.machine)
		return runnable(
			modelsAt({ machines: machineSources(at.machine, { [agent]: at.catalog }) }, { machine: at.machine.machineId })[
				agent
			],
		);
	const credentials = read.credentials ?? undefined;
	const payWith = read.payWith ?? read.inputs?.payWith;
	return runnable(modelsAt({ credentials, payWith }, at.onMachine ? "any-machine" : "hosted")[agent]);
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
