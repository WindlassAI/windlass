/** Which lane of the Factory each of the user's own agents stands in, and which the address's filters leave. */
import type { ItemSummary, SessionRepository, SessionSummary } from "@contract";
import { describe, expect, it } from "vitest";
import { sessionCapabilities } from "../../../server/src/sandbox/harnesses.js";
import { agentCount, agentLane, agentLanes, matchesAgent, needsYou } from "./agent-lanes";

const repository = (id: number, owner: string, name: string): SessionRepository => ({
	provider: "github",
	id,
	owner,
	name,
	branch: "main",
	private: true,
	url: `https://github.com/${owner}/${name}`,
});
const harbor = repository(7101, "acme", "harbor");
const tides = repository(7102, "ada", "tide-tables");

let made = 0;
function session(patch: Partial<SessionSummary> = {}): SessionSummary {
	made += 1;
	return {
		id: `s${made}`,
		capabilities: sessionCapabilities("windlass"),
		title: `Agent ${made}`,
		place: { kind: "hosted" },
		profile: "docker-hardened",
		model: "gpt-6.1-sol",
		mode: "auto",
		availableModes: [],
		repoUrl: null,
		createdAt: made,
		updatedAt: made,
		status: "idle",
		turns: 1,
		lastOutcome: "succeeded",
		sandbox: "none",
		...patch,
	};
}

describe("an agent's lane", () => {
	it("asks under Needs you, works under In progress, and stays recent while it can be continued", () => {
		expect(agentLane(session({ status: "waiting" }))).toBe("needs");
		for (const status of ["starting", "running", "stopping", "paused"] as const)
			expect(agentLane(session({ status }))).toBe("running");
		for (const lastOutcome of ["succeeded", "unresolved", "interrupted", null] as const)
			expect(agentLane(session({ lastOutcome }))).toBe("recent");
	});

	it("has ended only when its last turn failed, could not run or was stopped", () => {
		for (const lastOutcome of ["failed", "error", "stopped"] as const)
			expect(agentLane(session({ lastOutcome }))).toBe("ended");
	});
});

describe("the agents the Factory's filters leave", () => {
	const sessions = [
		session({ id: "harbor-old", repository: harbor, updatedAt: 100 }),
		session({ id: "tides", repository: tides, status: "running", updatedAt: 300 }),
		session({ id: "plain", updatedAt: 900, status: "waiting" }),
		session({ id: "pasted", repoUrl: "https://github.com/acme/harbor.git", updatedAt: 950, lastOutcome: "failed" }),
		session({ id: "harbor-new", repository: harbor, updatedAt: 500 }),
		session({ id: "item", repository: harbor, item: { id: "i1", role: "builder" }, updatedAt: 999 }),
	];
	const ids = (list: readonly SessionSummary[]) => list.map(one => one.id);

	it("leaves out a work item's agents, and puts each lane's used last first", () => {
		const lanes = agentLanes(sessions, {});
		expect(ids(lanes.recent)).toEqual(["harbor-new", "harbor-old"]);
		expect(ids(lanes.running)).toEqual(["tides"]);
		expect(ids(lanes.needs)).toEqual(["plain"]);
		expect(ids(lanes.ended)).toEqual(["pasted"]);
		expect(agentCount(lanes)).toBe(5);
	});

	it("narrows to one repository, or to the agents on none, a pasted address among them", () => {
		expect(ids(agentLanes(sessions, { repository: 7101 }).recent)).toEqual(["harbor-new", "harbor-old"]);
		expect(agentCount(agentLanes(sessions, { repository: 7101 }))).toBe(2);
		const none = agentLanes(sessions, { none: true });
		expect([...ids(none.needs), ...ids(none.ended)]).toEqual(["plain", "pasted"]);
		expect(agentCount(none)).toBe(2);
	});

	it("leaves none under a filter by where work items came from, and none before the list arrived", () => {
		expect(agentCount(agentLanes(sessions, { from: "web" }))).toBe(0);
		expect(agentCount(agentLanes(null, {}))).toBe(0);
	});
});

describe("a repository filter against a GitLab project", () => {
	it("keeps the code hosts apart: a GitLab project with a GitHub repository's number is not that repository", () => {
		const project = session({ repository: { ...harbor, provider: "gitlab" } });
		expect(matchesAgent(project, { repository: 7101 })).toBe(false);
		expect(matchesAgent(project, { repository: "gitlab:7101" })).toBe(true);
		expect(matchesAgent(session({ repository: harbor }), { repository: "gitlab:7101" })).toBe(false);
	});
});

describe("what needs the user, as the bar and the Factory's header count it", () => {
	it("counts the items that ask, the agents that wait for an answer and the guides that wait for review", () => {
		const asks = { question: { kind: "agent_ask", text: "Which one?", askedAt: 1 } } as unknown as ItemSummary;
		const quiet = { question: null } as unknown as ItemSummary;
		const lanes = agentLanes([session({ status: "waiting" }), session({ status: "running" }), session()], {});
		expect(needsYou([asks, quiet], lanes, [{ stage: "review" }, { stage: "running" }, { stage: "ready" }])).toBe(3);
		expect(needsYou([], agentLanes([session({ status: "waiting" })], {}), [])).toBe(1);
	});
});
