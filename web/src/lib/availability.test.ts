/** What the pickers say of an agent a work item cannot run on a machine: the server's rule, with what to do. */
import type { HarnessOptions, MachineSummary } from "@contract";
import { describe, expect, it } from "vitest";
import type { HostedCredential } from "../../../server/src/sandbox/harnesses.js";
import { agentModelsAt, hostedItemAgentProblem, itemAgentProblem, partAgentProblem } from "./availability";

const machine = (own: Partial<MachineSummary> = {}) =>
	({
		machineId: "m_1",
		name: "Bench",
		warnings: [],
		egress: "open",
		profile: { id: "docker-hardened", available: true },
		harnesses: [
			{ id: "claude", signIn: "token", method: "subscription" },
			{ id: "codex", signIn: "token", method: "chatgpt", modes: ["agent-full-access"] },
		],
		...own,
	}) as unknown as MachineSummary;

describe("itemAgentProblem", () => {
	it("is null where the agent can run a work item", () => {
		expect(itemAgentProblem(machine(), "windlass")).toBeNull();
		expect(itemAgentProblem(machine(), "claude")).toBeNull();
		expect(itemAgentProblem(machine(), "codex")).toBeNull();
	});

	it("names the rule and what to do about it", () => {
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
	const profiles = { id: "e2b-open" as const, available: true, platformKeys: true as const };
	const keys = [{ provider: "anthropic" as const, checkedAt: 1 }];

	it("is null where a key or plan can pay", () => {
		expect(hostedItemAgentProblem(profiles, keys, "claude")).toBeNull();
	});

	it("says so when nothing connected can pay", () => {
		expect(hostedItemAgentProblem(profiles, [], "claude")).toBe(
			"Nothing connected can pay for Claude Code on Hosted. Connect a plan or add a key on Connections.",
		);
	});
});

describe("partAgentProblem", () => {
	it("lets every agent build a part", () => {
		expect(partAgentProblem(machine(), "claude")).toBeNull();
		expect(partAgentProblem(machine(), "codex")).toBeNull();
	});
});

describe("a hosted agent in the pickers with keys and plans that cannot be read", () => {
	it("holds nothing on what pays, and still says when Hosted has no profile for it", async () => {
		const { hostedPickerProblem } = await import("./availability");
		const { NO_HOSTED_PROFILE } = await import("../../../server/src/sandbox/harnesses.js");
		expect(hostedPickerProblem("claude", null, true, true, false)).toBeNull();
		expect(hostedPickerProblem("claude", null, false, true, false)).toBe(NO_HOSTED_PROFILE);
		// While the read is still out, it says so.
		expect(hostedPickerProblem("claude", null, true, true, true)).toMatch(/Reading your keys and plans/);
	});
});

describe("an agent's models in the pickers (`agentModelsAt`, the server's `modelsAt`)", () => {
	const read = (credentials: HostedCredential[] | null) => ({ list: null, inputs: null, credentials });
	const hosted = { onMachine: false, machine: null };
	const catalog = (ids: string[]): HarnessOptions => ({
		models: ids.map(id => ({ id, name: null, efforts: [] })),
		defaultModel: ids[0]!,
		modes: [],
		checkedAt: 7,
	});

	it("lists none where nothing pays on Hosted, and the agent's default where what pays lists no model", () => {
		expect(agentModelsAt(read([]), "claude", hosted)).toBeNull();
		// Before, no list: the launch runs the agent's default here, and the picker now shows it as the one model.
		const unlisted = agentModelsAt(read([{ provider: "anthropic", checkedAt: 1, models: [] }]), "claude", hosted);
		expect(unlisted?.models.map(model => model.id)).toEqual(["default"]);
		const listed = agentModelsAt(
			read([{ provider: "anthropic", checkedAt: 1, models: ["claude-opus-5-5"] }]),
			"claude",
			hosted,
		);
		expect(listed?.models.map(model => model.id)).toEqual(["default", "opus"]);
	});

	it("lists no Hosted models for a run on any machine: they belong to the machine the run is placed on", () => {
		const keys = [{ provider: "anthropic" as const, checkedAt: 1, models: ["claude-opus-5-5"] }];
		expect(agentModelsAt(read(keys), "claude", { onMachine: true, machine: null })).toBeNull();
	});

	it("reads a machine's catalog as the launch does: held to its providers there, none until it is read", () => {
		const opencode = {
			id: "opencode",
			signIn: "token",
			keyRelay: true,
			machineProviders: ["groq"],
			optionsDigest: "d",
		};
		const bench = machine({ harnesses: [opencode] } as unknown as Partial<MachineSummary>);
		const at = (options?: HarnessOptions) => ({ onMachine: true, machine: bench, catalog: options });
		expect(agentModelsAt(read([]), "opencode", at())).toBeNull();
		// Before, no list ("reports its models once it has checked"): none of the catalog's models are its providers',
		// so the launch takes the agent's default alone, and the picker shows that.
		expect(agentModelsAt(read([]), "opencode", at(catalog(["openai/gpt-6.1-sol"])))?.models.map(m => m.id)).toEqual([
			"default",
		]);
		expect(agentModelsAt(read([]), "claude", at(catalog(["opus"])))).toBeNull();
	});
});
