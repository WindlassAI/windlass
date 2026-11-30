/** The harnesses the composer offers on a machine, for an agent and for a work item. */
import type { MachineSummary } from "@contract";
import { afterEach, describe, expect, it } from "vitest";
import { OPENCODE } from "../../../server/src/sandbox/harnesses.js";
import { agentChoices } from "../lib/subtask-agents";
import { itemAgentLine, itemHarnesses, offeredHarnesses, onPullRequest } from "./PlaceChoice";

const machine = (harnesses: { id: string; signIn: string; modes?: string[] }[]) =>
	({
		machineId: "m_1",
		name: "Bench",
		warnings: [],
		// As the server lists a signed-in agent: with the method it signed in by.
		harnesses: harnesses.map(h => ({
			...(h.signIn === "token" && h.id === "codex" && { method: "chatgpt" }),
			...(h.signIn === "token" && h.id === "claude" && { method: "subscription" }),
			...h,
		})),
		profiles: [{ id: "docker-hardened", available: true }],
	}) as unknown as MachineSummary;

describe("itemHarnesses", () => {
	it("offers a work item the signed-in agents work items run, Codex among them", () => {
		const bench = machine([
			{ id: "claude", signIn: "token" },
			{ id: "opencode", signIn: "token" },
			{ id: "codex", signIn: "token" },
		]);
		expect(offeredHarnesses(bench).map(h => h.id)).toEqual(["claude", "opencode", "codex"]);
		expect(itemHarnesses(bench).map(h => h.id)).toEqual(["claude", "opencode", "codex"]);
	});

	it("leaves out an agent the machine does not report signed in", () => {
		expect(
			itemHarnesses(
				machine([
					{ id: "claude", signIn: "none" },
					{ id: "opencode", signIn: "token" },
				]),
			).map(h => h.id),
		).toEqual(["opencode"]);
	});

	it("lists every agent for a Plan-first subtask, Codex among them, and says why one the machine lacks cannot build one", () => {
		const bench = machine([
			{ id: "claude", signIn: "token" },
			{ id: "codex", signIn: "token" },
		]);
		const choices = agentChoices(bench);
		expect(choices.map(choice => choice.id)).toEqual(["windlass", "claude", "codex", "opencode"]);
		expect(choices.map(choice => choice.problem === null)).toEqual([true, true, true, false]);
		expect(choices[3]?.problem).toBe(
			"The runner on “Bench” was not started with OpenCode. Restart it with --harness opencode added.",
		);
	});
});

describe("itemAgentLine", () => {
	it("says every machine agent works without asking", () => {
		expect(itemAgentLine("codex")).toMatch(/^Codex works without asking, and runs Quick\./);
		expect(itemAgentLine("claude")).toMatch(/^Claude Code works without asking, and runs Quick\./);
	});
	it("says the platform runs the repository's saved checks for every machine agent", () => {
		for (const harness of ["claude", "opencode", "codex"] as const)
			expect(itemAgentLine(harness)).toMatch(/The platform runs your repository's saved checks when it ends a turn/);
	});
});

describe("itemAgentLine, by the agent's checks flag", () => {
	// OpenCode is given a record whose engine runs its checks: the lines follow the flag, not the name.
	const kept = OPENCODE.capabilities;
	afterEach(() => {
		OPENCODE.capabilities = kept;
	});

	it("says nothing of the checks for an agent whose engine runs them", () => {
		OPENCODE.capabilities = Object.freeze({ ...kept, checks: "required" as const });
		expect(itemAgentLine("opencode")).toBe("OpenCode works without asking, and runs Quick.");
		expect(onPullRequest("opencode")).toBe("");
		expect(onPullRequest("claude")).toBe(
			" The platform runs this repository's saved checks when it ends a turn, and CI's result is on the pull request.",
		);
	});
});
