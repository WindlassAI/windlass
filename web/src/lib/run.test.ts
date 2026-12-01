/** The run line's words come from decideRun's answer (server/src/factory/decide-run.ts), read from what the page read. */
import type { AccountDefaults, MachineSummary } from "@contract";
import { describe, expect, it } from "vitest";
import type { ConnectionInputs } from "./connections";
import { payerWords, runAccountFrom, runContext, shownRun } from "./run";

describe("payerWords", () => {
	it("says the payer decideRun chose, and nothing where payment is not judged", () => {
		expect(payerWords("plan openai")).toBe("your ChatGPT plan");
		expect(payerWords("key anthropic")).toBe("your Anthropic key");
		expect(payerWords("machine")).toBe("its own sign-in there");
		expect(payerWords(null)).toBeNull();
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
		sandboxes: [],
		profile: { id: "docker-hardened", available: true },
		harnesses: (["claude", "codex"] as const).map(id => ({
			id,
			adapter: "",
			image: "",
			signIn: signedIn.includes(id) ? "token" : "none",
			method: id === "codex" ? "chatgpt" : "subscription",
		})),
	}) as unknown as MachineSummary;
const nothing: ConnectionInputs = {
	keys: [],
	plans: { allowed: true, plans: [] },
	chatgpt: false,
	canConnectChatgpt: true,
};

describe("the run with only machines linked", () => {
	const mac = machineOf("mac", ["claude"]);
	const nas = machineOf("nas", ["codex"]);
	const account = runAccountFrom({ list: null, inputs: nothing, machines: [mac, nas] });

	it("runs the agent signed in on a machine, paid by that machine", () => {
		const run = shownRun(account, runContext({}));
		expect([run.place, run.agent, run.payer, run.refused]).toEqual([
			{ machine: "m_mac" },
			"claude",
			"machine",
			undefined,
		]);
		expect(run.sources).toMatchObject({ place: "deployment", agent: "deployment" });
	});

	it("keeps a saved place and a chosen agent, and says why where nothing pays", () => {
		const onNas = shownRun(account, runContext({ item: { place: { machine: "m_nas" } } }));
		expect([onNas.place, onNas.agent, onNas.payer]).toEqual([{ machine: "m_nas" }, "codex", "machine"]);
		const chosen = shownRun(account, runContext({ item: { harness: "codex" } }));
		expect([chosen.place, chosen.agent]).toEqual([{ machine: "m_nas" }, "codex"]);
		const hosted = shownRun(account, runContext({ account: { place: "hosted" } as AccountDefaults }));
		expect(hosted.place).toBe("hosted");
		expect(hosted.refused).toBeTruthy();
	});
});
