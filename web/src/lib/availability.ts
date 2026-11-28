import type { HarnessId, MachineSummary, SandboxProfileId } from "@contract";
import { availability, refusalText } from "../../../server/src/sandbox/availability.js";

/**
 * Why a work item cannot run this agent on the machine, as the server will say it when the item is filed: the rule
 * and what to do about it. Null when it can. With a profile: in that isolation; without: in any the machine has.
 */
export function itemAgentProblem(machine: MachineSummary, agent: HarnessId, profile?: SandboxProfileId): string | null {
	const verdict = availability({
		agent,
		role: "quick",
		place: { kind: "machine", machine },
		...(profile && { profile }),
		// A machine's report already says what pays for its agents.
		credentials: { keys: [] },
	});
	return verdict.ok ? null : refusalText(verdict);
}
