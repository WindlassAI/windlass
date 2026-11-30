/** The run line's payer: what the Connections page says pays at the run's place, never a payer saved on the item. */
import type { AccountDefaults, MachineSummary, ModelPlanStatus } from "@contract";
import { describe, expect, it } from "vitest";
import type { Connections } from "../../../server/src/sandbox/connected-default.js";
import type { ConnectionInputs } from "./connections";
import { hostedAgentLists, runFor } from "../../../server/src/factory/resolve-run";
import { payerWords, runOf } from "./run";

const plan: ModelPlanStatus = {
	provider: "openai",
	account: "a@b.com",
	addedAt: 1,
	checkedAt: 1,
	ok: true,
	health: "ok",
	limitedUntil: null,
	resetKnown: false,
	windows: [],
	healthAt: null,
};
const inputs: ConnectionInputs = {
	keys: [{ provider: "openai", last4: "1hqa", addedAt: 1, checkedAt: 1, ok: true, models: ["gpt-5.5"] }],
	plans: { allowed: true, plans: [plan] },
	chatgpt: true,
	canConnectChatgpt: true,
};
const vm = {
	machineId: "m_vm",
	name: "oracle-vm",
	harnesses: [{ id: "codex", adapter: "", image: "", signIn: "none", paysWith: true, platformKeys: ["openai"] }],
} as MachineSummary;

describe("payerWords", () => {
	it("says Pay with's answer for Codex on a machine, whatever payer the item saved", () => {
		for (const payer of ["machine", "key", "unconfirmed"] as const)
			expect(payerWords({ agent: "codex", payer, place: { machine: "m_vm" } }, [vm], inputs)).toBe(
				"ChatGPT plan · key as backup",
			);
		expect(payerWords({ agent: "codex", payer: "key", place: "hosted" }, [vm], inputs)).toBe(
			"ChatGPT plan · key as backup",
		);
	});

	it("says nothing until the inputs are read, nothing for Windlass's plan, and your key for its openai/ models", () => {
		expect(payerWords({ agent: "codex", payer: "machine", place: "hosted" }, [], null)).toBeNull();
		expect(payerWords({ agent: "windlass", payer: "windlass", place: "hosted" }, [], inputs)).toBeNull();
		expect(payerWords({ agent: "windlass", payer: "key", place: "hosted" }, [], inputs)).toBe("your key");
	});

	it("says nothing pays where nothing connected pays for Windlass's model, as the server refuses it at launch", () => {
		const keyOnly = { ...inputs, chatgpt: false, plans: { allowed: true, plans: [] } };
		const run = { agent: "windlass", payer: "windlass", place: "hosted" } as const;
		expect(payerWords({ ...run, model: "gpt-5.5" }, [], keyOnly)).toBe("nothing connected pays for it");
		expect(payerWords({ ...run, model: "anthropic/claude-sonnet-5" }, [], keyOnly)).toBe(
			"nothing connected pays for it",
		);
		expect(payerWords({ ...run, model: "openai/gpt-5.5" }, [], keyOnly)).toBeNull();
		expect(payerWords({ ...run, model: null }, [], keyOnly)).toBeNull();
		expect(payerWords({ ...run, model: "gpt-5.5" }, [], { ...keyOnly, keys: [] })).toBe(
			"nothing connected pays for it",
		);
		// The demo calls no model.
		expect(payerWords({ ...run, model: "gpt-5.5" }, [], { ...keyOnly, canConnectChatgpt: false })).toBeNull();
	});
});

/** A machine as the Machines page lists it, its runner offering Claude Code and Codex, signed in to those named. */
const machineOf = (name: string, signedIn: ("claude" | "codex")[]) =>
	({
		machineId: `m_${name}`,
		name,
		status: "online",
		egress: "open",
		warnings: [],
		profiles: [{ id: "docker-hardened", available: true }],
		harnesses: (["claude", "codex"] as const).map(id => ({
			id,
			signIn: signedIn.includes(id) ? "token" : "none",
			method: id === "codex" ? "chatgpt" : "subscription",
		})),
	}) as unknown as MachineSummary;
const connections = (credentials: Connections["credentials"], machines: MachineSummary[] = []): Connections => ({
	credentials,
	chatgpt: { connected: false, plansAllowed: true },
	machines,
	hosted: [{ id: "e2b-open", available: true, platformKeys: true }],
});
const claudePlan = { provider: "anthropic" as const, plan: true as const, checkedAt: 1 };

describe("the agent with nothing saved or chosen", () => {
	it("is the one the account's connections pay for, under any saved or chosen agent", () => {
		expect(runOf({}).agent).toBe("windlass");
		const claude = connections([claudePlan]);
		expect(runOf({ connections: claude }).agent).toBe("claude");
		expect(runOf({ connections: claude }, "planner").agent).toBe("claude");
		expect(runOf({ connections: claude, item: { harness: "windlass" } }).agent).toBe("windlass");
		expect(runOf({ connections: claude, item: { machineModel: "opus" } }).model).toBe("opus");
	});

	it("runs on a machine an agent is signed in on where nothing pays on Hosted, matching what is saved or chosen", () => {
		const mac = machineOf("mac", ["claude"]);
		const nas = machineOf("nas", ["codex"]);
		const given = connections([], [mac, nas]);
		const run = runOf({ connections: given });
		expect([run.place, run.agent, run.payer]).toEqual([{ machine: "m_mac" }, "claude", "machine"]);
		expect(run.sources).toMatchObject({ place: "deployment", agent: "deployment" });
		expect(runOf({ connections: given }).place).toEqual(runOf({ connections: given }, "planner").place);
		// A saved or chosen place wins, and the agent is one that runs there: none on Hosted pays, so Windlass.
		const hosted = runOf({ connections: given, account: { place: "hosted" } as AccountDefaults });
		expect([hosted.place, hosted.agent]).toEqual(["hosted", "windlass"]);
		const onNas = runOf({ connections: given, item: { place: { machine: "m_nas" } } });
		expect([onNas.place, onNas.agent]).toEqual([{ machine: "m_nas" }, "codex"]);
		// A chosen agent runs where it is signed in, not on the machine another agent is.
		const chosen = runOf({ connections: given, item: { harness: "codex" } });
		expect([chosen.place, chosen.agent]).toEqual([{ machine: "m_nas" }, "codex"]);
	});
});

describe("one saved model, whichever agent runs", () => {
	it("is shown as the server launches it: held to the agent's own list on Hosted, as saved where none is known", () => {
		const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-4-5"] };
		const given = connections([key]);
		const account = { model: "anthropic/claude-sonnet-4-5" } as AccountDefaults;
		// Windlass's key pick, with Claude Code chosen for the item: the family's current model, which the key's list has.
		const shown = runOf({ connections: given, account, item: { harness: "claude" } });
		const lists = { defaultModel: "", models: [], standIn: true as const, agents: hostedAgentLists(given.credentials) };
		const launched = runFor({ account, item: { harness: "claude" } }, "builder", lists, "hosted");
		expect([shown.agent, shown.model]).toEqual(["claude", "sonnet"]);
		expect([launched.agent, launched.model]).toEqual([shown.agent, shown.model]);
		// On a machine the agent's list is the machine's own, not read here: a model saved for another agent does not apply.
		const mac = machineOf("mac", ["claude"]);
		const there = runOf({
			connections: connections([key], [mac]),
			account,
			item: { harness: "claude", place: { machine: "m_mac" } },
		});
		expect([there.agent, there.model]).toEqual(["claude", null]);
		// Its own saved model that Hosted's list does not have gives way; with nothing connected it is shown as saved.
		const own = { harness: "claude", machineModel: "haiku" } as AccountDefaults;
		expect(runOf({ connections: given, account: own }).model).toBeNull();
		expect(runOf({ account: own }).model).toBe("haiku");
	});
});
