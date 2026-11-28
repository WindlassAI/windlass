/** What the pickers say of an agent a work item cannot run on a machine: the server's rule, with what to do. */
import type { MachineSummary } from "@contract";
import { describe, expect, it } from "vitest";
import { itemAgentProblem } from "./availability";

const machine = (own: Partial<MachineSummary> = {}) =>
	({
		machineId: "m_1",
		name: "Bench",
		warnings: [],
		egress: "open",
		allowedProfiles: ["docker-hardened", "docker-windlass-sandbox"],
		profiles: ["docker-windlass-sandbox", "docker-hardened"].map(id => ({ id, available: true })),
		harnesses: [
			{ id: "claude", signIn: "token", method: "subscription" },
			{ id: "codex", signIn: "token", method: "chatgpt", modes: ["agent-full-access", "workspace-write"] },
		],
		...own,
	}) as unknown as MachineSummary;

describe("itemAgentProblem", () => {
	it("is null where the agent can run a work item, in the isolation named or in any", () => {
		expect(itemAgentProblem(machine(), "windlass")).toBeNull();
		expect(itemAgentProblem(machine(), "claude")).toBeNull();
		expect(itemAgentProblem(machine(), "claude", "docker-hardened")).toBeNull();
		expect(itemAgentProblem(machine(), "codex", "docker-windlass-sandbox")).toBeNull();
	});

	it("names the rule and what to do about it", () => {
		expect(itemAgentProblem(machine(), "claude", "docker-windlass-sandbox")).toBe(
			"Claude Code runs only in Open isolation on “Bench”. Choose Open isolation.",
		);
		expect(itemAgentProblem(machine(), "opencode")).toBe(
			"The runner on “Bench” was not started with OpenCode. Restart it with --harness opencode added.",
		);
	});

	it("refuses what the server refuses: a machine with no network, and a sign-in whose method was not reported", () => {
		expect(itemAgentProblem(machine({ egress: "none" }), "windlass")).toBe(
			"Sandboxes on “Bench” have no network, so they can't clone a repository. Restart the runner with --egress restricted, or start without a repository.",
		);
		const unreported = machine({
			harnesses: [{ id: "codex", signIn: "token", modes: ["agent-full-access"] }],
		} as Partial<MachineSummary>);
		expect(itemAgentProblem(unreported, "codex")).toMatch(/^Codex on “Bench” pays with a method it did not report/);
	});
});
