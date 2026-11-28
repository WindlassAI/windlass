import type { HarnessId, MachineSummary, SandboxProfileId } from "@contract";
import { availability, refusalText } from "../../../server/src/sandbox/availability.js";

/**
 * Why this agent cannot do this work on the machine, as the server will say it when the work is started: the rule
 * and what to do about it. Null when it can. With a profile: in that isolation; without: in any the machine has.
 */
function agentProblem(
	role: "session" | "quick",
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

/** For a session a person starts. */
export const sessionAgentProblem = (machine: MachineSummary, agent: HarnessId, profile?: SandboxProfileId) =>
	agentProblem("session", machine, agent, profile);
