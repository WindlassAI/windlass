/** The run line's payer: what the Connections page says pays at the run's place, never a payer saved on the item. */
import type { AccountDefaults, MachineSummary, ModelPlanStatus } from "@contract";
import { describe, expect, it } from "vitest";
import type { ConnectionInputs } from "./connections";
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
	keys: [{ provider: "openai", last4: "1hqa", addedAt: 1, checkedAt: 1, ok: true, models: ["m"] }],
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

describe("the agent with nothing saved or chosen", () => {
	it("is the one the account's connections pay for, under any saved or chosen agent", () => {
		expect(runOf({}).agent).toBe("windlass");
		expect(runOf({ connected: { harness: "claude" } }).agent).toBe("claude");
		expect(runOf({ connected: { harness: "claude" } }, "planner").agent).toBe("claude");
		expect(runOf({ connected: { harness: "claude" }, item: { harness: "windlass" } }).agent).toBe("windlass");
		expect(runOf({ connected: { harness: "claude" }, item: { machineModel: "opus" } }).model).toBe("opus");
	});

	it("runs on the machine it is signed in on, under any saved or chosen place", () => {
		const connected = { harness: "claude" as const, place: { machine: "m_mac" } };
		const run = runOf({ connected });
		expect([run.place, run.agent, run.payer]).toEqual([{ machine: "m_mac" }, "claude", "machine"]);
		expect(run.sources).toMatchObject({ place: "deployment", agent: "deployment" });
		expect(runOf({ connected }).place).toEqual(runOf({ connected }, "planner").place);
		// A saved or chosen place wins, and so does an agent, each on its own.
		expect(runOf({ connected, account: { place: "hosted" } as AccountDefaults }).place).toBe("hosted");
		expect(runOf({ connected, item: { place: { machine: "m_nas" } } }).place).toEqual({ machine: "m_nas" });
		const chosen = runOf({ connected, item: { harness: "codex" } });
		expect([chosen.place, chosen.agent]).toEqual([{ machine: "m_mac" }, "codex"]);
	});
});
