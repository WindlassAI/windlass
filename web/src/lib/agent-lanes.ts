/**
 * The user's own agents in the Factory, beside the work items: each in the lane its state puts it in. One that asks
 * its user stands under "Needs you", one at work under "In progress", and one that is idle and can be continued
 * among the recent agents. Only one whose last turn failed, could not run or was stopped has ended.
 *
 * A work item's agents are not here: each is part of its item (`ownAgents`).
 */
import type { ItemSummary, RepoAddress, RepositoryStage, SessionSummary } from "@contract";
import { repoAddress } from "../../../server/src/codehost/ref.js";
import { asking } from "./items";
import { ownAgents } from "./repositories";
import type { ItemSource } from "./router";

export type AgentLane = "needs" | "running" | "recent" | "ended";

export function agentLane(session: Pick<SessionSummary, "status" | "lastOutcome">): AgentLane {
	if (session.status === "waiting") return "needs";
	if (session.status !== "idle") return "running";
	const outcome = session.lastOutcome;
	return outcome === "failed" || outcome === "error" || outcome === "stopped" ? "ended" : "recent";
}

/** What the Factory's address filters the agents by. Agents are not filed from anywhere: a "from" filter leaves none. */
export interface AgentFilters {
	repository?: RepoAddress;
	/** The agents on no repository of the user's code host connection: none at all, or a pasted address. */
	none?: boolean;
	from?: ItemSource;
}

export function matchesAgent(session: SessionSummary, filters: AgentFilters): boolean {
	if (filters.from !== undefined) return false;
	if (filters.none) return !session.repository;
	if (filters.repository === undefined) return true;
	return !!session.repository && String(repoAddress(session.repository)) === String(filters.repository);
}

export type AgentLanes = Record<AgentLane, SessionSummary[]>;

/** The user's own agents the filters leave, by lane, each used last first. Null sessions (not read yet) leave every lane empty. */
export function agentLanes(sessions: readonly SessionSummary[] | null, filters: AgentFilters): AgentLanes {
	const lanes: AgentLanes = { needs: [], running: [], recent: [], ended: [] };
	const shown = ownAgents(sessions ?? [])
		.filter(session => matchesAgent(session, filters))
		.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
	for (const session of shown) lanes[agentLane(session)].push(session);
	return lanes;
}

/** How many agents the lanes hold. */
export const agentCount = (lanes: AgentLanes): number =>
	lanes.needs.length + lanes.running.length + lanes.recent.length + lanes.ended.length;

/**
 * How many things wait for the user: the work items that ask, the agents that wait for an answer and the setups
 * whose guide waits for review. The bar's count and the tab's title say it of everything, the Factory's header of
 * what its filters leave, so the two agree when nothing is filtered.
 */
export function needsYou(
	items: readonly ItemSummary[],
	lanes: AgentLanes,
	setups: readonly Pick<RepositoryStage, "stage">[],
): number {
	return asking(items).length + lanes.needs.length + setups.filter(setup => setup.stage === "review").length;
}
