/** What the pickers say of an agent a work item cannot run on a machine: the server's rule, with what to do. */
import type { MachineSummary } from "@contract";
import { describe, expect, it } from "vitest";
import { hostedItemAgentProblem, itemAgentProblem, partAgentProblem } from "./availability";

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

describe("hostedItemAgentProblem", () => {
	const profiles = [
		{ id: "e2b" as const, available: true },
		{ id: "e2b-open" as const, available: true, platformKeys: true as const },
	];
	const keys = [{ provider: "anthropic" as const, checkedAt: 1 }];

	it("is null where a key or plan can pay in an isolation the agent runs in", () => {
		expect(hostedItemAgentProblem(profiles, keys, "claude")).toBeNull();
		expect(hostedItemAgentProblem(profiles, keys, "claude", "e2b-open")).toBeNull();
	});

	it("says so for a saved isolation the agent cannot use on Hosted, and when nothing connected can pay", () => {
		expect(hostedItemAgentProblem(profiles, keys, "claude", "e2b")).toBe(
			"Claude Code runs only in Open isolation on Hosted. Choose Open isolation.",
		);
		expect(hostedItemAgentProblem(profiles, [], "claude")).toBe(
			"Nothing connected can pay for Claude Code on Hosted. Connect a plan or add a key on Connections.",
		);
	});
});

describe("partAgentProblem", () => {
	it("lets every agent build a part, Codex in Open isolation only", () => {
		expect(partAgentProblem(machine(), "claude")).toBeNull();
		expect(partAgentProblem(machine(), "codex")).toBeNull();
		expect(partAgentProblem(machine(), "codex", "docker-hardened")).toBeNull();
		// In Strict Codex's commands run in its own sandbox, where the platform checks nothing of a part's work.
		expect(partAgentProblem(machine(), "codex", "docker-windlass-sandbox")).toBe(
			"Codex runs only in Open isolation on “Bench”. Choose Open isolation.",
		);
	});
});

describe("a hosted agent in the pickers with keys and plans that cannot be read", () => {
	it("holds nothing on what pays, and still says when Hosted has no isolation for it", async () => {
		const { hostedPickerProblem } = await import("./availability");
		const { NO_HOSTED_PROFILE } = await import("../../../server/src/sandbox/harnesses.js");
		expect(hostedPickerProblem("claude", null, true, true, false)).toBeNull();
		expect(hostedPickerProblem("claude", null, false, true, false)).toBe(NO_HOSTED_PROFILE);
		// While the read is still out, it says so.
		expect(hostedPickerProblem("claude", null, true, true, true)).toMatch(/Reading your keys and plans/);
	});
});
