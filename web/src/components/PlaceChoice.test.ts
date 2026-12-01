/** The harnesses the composer offers on a machine, for an agent and for a work item. */
import type { MachineSummary } from "@contract";
import { afterEach, describe, expect, it } from "vitest";
import { OPENCODE } from "../../../server/src/sandbox/harnesses.js";
import { offeredHarnesses, onPullRequest } from "./PlaceChoice";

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
		profile: { id: "docker-hardened", available: true },
	}) as unknown as MachineSummary;

describe("offeredHarnesses", () => {
	it("lists the agents the machine reports, Codex among them", () => {
		const bench = machine([
			{ id: "claude", signIn: "token" },
			{ id: "opencode", signIn: "none" },
			{ id: "codex", signIn: "token" },
		]);
		expect(offeredHarnesses(bench).map(h => h.id)).toEqual(["claude", "opencode", "codex"]);
	});
});

describe("onPullRequest, by the agent's checks flag", () => {
	// OpenCode is given a record whose engine runs its checks: the lines follow the flag, not the name.
	const kept = OPENCODE.capabilities;
	afterEach(() => {
		OPENCODE.capabilities = kept;
	});

	it("says nothing of the checks for an agent whose engine runs them", () => {
		OPENCODE.capabilities = Object.freeze({ ...kept, checks: "required" as const });
		expect(onPullRequest("opencode")).toBe("");
		expect(onPullRequest("claude")).toBe(
			" The platform runs this repository's saved checks when it ends a turn, and CI's result is on the pull request.",
		);
	});
});
