/** What the launch form says of a place and of the checks a pull request gets. */
import type { MachineSummary } from "@contract";
import { afterEach, describe, expect, it } from "vitest";
import { OPENCODE } from "../../../server/src/sandbox/harnesses.js";
import { machineUnusable, onPullRequest } from "./PlaceChoice";

const machine = (over: Partial<MachineSummary>) =>
	({
		machineId: "m_1",
		name: "Bench",
		status: "online",
		warnings: [],
		harnesses: [],
		profile: { id: "docker-hardened", available: true },
		...over,
	}) as unknown as MachineSummary;

describe("machineUnusable", () => {
	it("takes a connected machine, and says why not for one still connecting or without sandboxes", () => {
		expect(machineUnusable(machine({}), "0.0.0", "item")).toBeNull();
		expect(machineUnusable(machine({ profile: null, status: "waiting" }), "0.0.0", "agent")).toBe("Not connected yet.");
		const busy = machine({ profile: { id: "docker-hardened", available: false } as MachineSummary["profile"] });
		expect(machineUnusable(busy, "0.0.0", "agent")).toBeNull();
		expect(machineUnusable(busy, "0.0.0", "item")).toBe("Can't run sandboxes right now.");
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
