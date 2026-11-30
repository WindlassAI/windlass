import type { HarnessId, MachineSummary, SandboxProfileId } from "@contract";
import {
	type ListedProfile,
	availability,
	credentialsOf,
	refusalText,
} from "../../../server/src/sandbox/availability.js";
import { type HostedCredential, hostedAgentProblem } from "../../../server/src/sandbox/harnesses.js";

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
 * Why an agent cannot run on Hosted, as the pickers say it (`hostedAgentProblem`); null where it can. Keys and plans
 * that could not be read (`keysReading` false, `keys` null) hold nothing: the agent can be chosen, and the server judges
 * what pays when the work is sent.
 */
export function hostedPickerProblem(
	id: Exclude<HarnessId, "windlass">,
	keys: readonly HostedCredential[] | null,
	keyProfile: boolean,
	keysReading: boolean,
): string | null {
	if (keys === null && !keysReading) return null;
	return hostedAgentProblem(id, keys, keyProfile);
}
