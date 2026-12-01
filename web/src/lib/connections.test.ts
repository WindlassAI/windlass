/**
 * What pays for each agent at each place, and the Connections page's rows: each plan and key and what it is used
 * for, the row an agent's link lands on, the line saying what runs work, and the plans whose limit has a choice.
 */
import type { MachineSummary, ModelPlanStatus, ModelProviderStatus } from "@contract";
import { listedPaying } from "../../../server/src/pay-with.js";
import { planAllowedAt } from "../../../server/src/sandbox/harnesses.js";
import { describe, expect, it } from "vitest";
import {
	cellId,
	chatgptPlanUsable,
	type ConnectionInputs,
	pageHostedCell,
	machineCell,
	paidBy,
	pagePaidByWords,
	planBadge,
	runLine,
	runPayer,
} from "./connections-page";
import { connectionsTarget, credentialRowFor, credentialRows, usedByWords } from "./connection-rows";
import { limitMeaning, limitRows } from "./connection-limits";
// The shared helpers the home screen and the account menu read (#119), tested here beside the page's.
import { anyAgentConnected, connectionsOf, defaultRefusal } from "./connections";
import { clockTime } from "./format";

const key = (provider: ModelProviderStatus["provider"], ok = true): ModelProviderStatus => ({
	provider,
	last4: "4f2a",
	addedAt: 1,
	checkedAt: 1,
	ok,
	models: ["m"],
});
const plan = (provider: ModelPlanStatus["provider"], over: Partial<ModelPlanStatus> = {}): ModelPlanStatus => ({
	provider,
	account: "a@b.com · Max",
	addedAt: 1,
	checkedAt: 1,
	ok: true,
	health: "ok",
	limitedUntil: null,
	resetKnown: false,
	windows: [],
	healthAt: null,
	...over,
});
const inputs = (over: Partial<ConnectionInputs> = {}): ConnectionInputs => ({
	keys: [],
	plans: { allowed: true, plans: [] },
	chatgpt: false,
	canConnectChatgpt: true,
	// As the page has it: the deployment's hosted profile, so that Hosted's launch check is said in its words.
	hostedProfile: { id: "e2b-open", available: true, platformKeys: true },
	...over,
});
/** The ChatGPT sign-in, which the server keeps as the ChatGPT plan's row; `allowed`: plans on for the account. */
const signedIn = (allowed = true, over: Partial<ModelPlanStatus> = {}): Partial<ConnectionInputs> => {
	const plans = { allowed, plans: [plan("openai", over)] };
	// As the page reads it (state/connections.ts): the sign-in pays only while its plan is usable.
	return { chatgpt: chatgptPlanUsable(true, plans), plans };
};
const choose = (harness: "windlass" | "claude" | "codex", payWith: "plan" | "key" | "plan-then-key") => [
	{ harness, payWith, whenLimited: null, updatedAt: 1 },
];

describe("a hosted cell", () => {
	it("is not connected, with nothing to do from the cell itself", () => {
		expect(pageHostedCell("claude", inputs())).toEqual({
			id: "claude-hosted",
			state: "none",
			label: "Not connected",
			detail: null,
			action: null,
			why: "Nothing connected can pay for Claude Code on Hosted. Connect a plan or add a key on Connections",
		});
	});

	it("names the plan first, with the key as its backup", () => {
		const both = inputs({ keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(pageHostedCell("claude", both)).toMatchObject({
			state: "plan",
			label: "Claude plan",
			detail: "Key …4f2a as backup",
			action: null,
		});
		const planOnly = inputs({ plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(pageHostedCell("claude", planOnly).detail).toBe("a@b.com · Max");
	});

	it("shows what the saved Pay with choice makes pay, not the default", () => {
		const both = { keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } };
		const keyOnly = inputs({
			...both,
			payWith: [{ harness: "claude", payWith: "key", whenLimited: null, updatedAt: 1 }],
		});
		expect(pageHostedCell("claude", keyOnly)).toMatchObject({ state: "key", label: "Anthropic key" });
		const planOnly = inputs({
			...both,
			payWith: [{ harness: "claude", payWith: "plan", whenLimited: null, updatedAt: 1 }],
		});
		expect(pageHostedCell("claude", planOnly)).toMatchObject({ state: "plan", detail: "a@b.com · Max" });
		const planOnlyNoPlan = inputs({ keys: [key("anthropic")], payWith: choose("claude", "plan") });
		expect(pageHostedCell("claude", planOnlyNoPlan)).toMatchObject({
			state: "none",
			why: "Claude Code is set to pay with your plan only, and no Claude plan can pay. Connect it, or change what pays for it under “Pay with”",
		});
	});

	it("ignores a plan the account may not use, and says the key pays", () => {
		const off = inputs({ keys: [key("anthropic")], plans: { allowed: false, plans: [plan("anthropic")] } });
		expect(pageHostedCell("claude", off)).toMatchObject({ state: "key", label: "Anthropic key", detail: "…4f2a" });
	});

	it("says a key whose check failed, and offers to replace it", () => {
		expect(pageHostedCell("codex", inputs({ keys: [key("openai", false)] }))).toMatchObject({
			state: "bad",
			label: "Key check failed",
			detail: "OpenAI …4f2a",
		});
	});

	it("runs Windlass on the ChatGPT sign-in, or on any key that offers it a model", () => {
		expect(pageHostedCell("windlass", inputs(signedIn()))).toMatchObject({ state: "plan", label: "ChatGPT plan" });
		expect(pageHostedCell("windlass", inputs({ keys: [{ ...key("google"), windlassModels: ["m"] }] }))).toMatchObject({
			state: "key",
			detail: "Gemini",
		});
		expect(pageHostedCell("windlass", inputs({ keys: [key("google")] })).state).toBe("none");
		expect(pageHostedCell("windlass", inputs()).state).toBe("none");
	});
});

const machine = (harnesses: NonNullable<MachineSummary["harnesses"]>): MachineSummary =>
	({
		machineId: "m_mac",
		name: "mac",
		status: "online",
		egress: "open",
		warnings: [],
		profile: { id: "docker-hardened", available: true },
		harnesses,
	}) as unknown as MachineSummary;

type RawAgent = Omit<NonNullable<MachineSummary["harnesses"]>[number], "paysWith">;
/**
 * A machine as the server lists it for `given` (pay-with.ts `listedPaying`): from the runner's report of each agent,
 * with the account's saved keys and the plans usable on a machine applied, as the Machines page receives it.
 */
const listedFor = (given: ConnectionInputs, raw: RawAgent[], name = "mac"): MachineSummary => {
	const saved = given.keys.filter(one => one.ok).map(one => one.provider);
	const usable = given.plans.plans
		.filter(one => one.ok && one.health !== "invalid" && planAllowedAt(one.provider, given.plans.allowed, true))
		.filter(one => one.provider !== "openai" || given.chatgpt)
		.map(one => one.provider);
	return { ...machine(raw.map(entry => listedPaying(entry, saved, usable, given.payWith ?? []))), name };
};

describe("a machine's cell", () => {
	const hosted = inputs(signedIn());

	it("follows Hosted for Windlass, and says when the agent is not there", () => {
		expect(machineCell("windlass", machine([]), hosted)).toMatchObject({
			id: "windlass-m_mac",
			state: "plan",
			label: "ChatGPT plan",
			action: null,
			account: true,
			followsHosted: true,
		});
		expect(machineCell("claude", machine([]), hosted)).toMatchObject({
			state: "absent",
			action: { kind: "machines" },
		});
	});

	it("tells its own sign-in, the owner's key, a sign-in to do and a check that failed apart", () => {
		const entry = { id: "claude" as const, adapter: "a", image: "i" };
		const opencode = { ...entry, id: "opencode" as const };
		expect(machineCell("opencode", machine([{ ...opencode, signIn: "token" }]), hosted)).toMatchObject({
			state: "machine",
			label: "Own sign-in",
		});
		expect(
			machineCell("opencode", machine([{ ...opencode, signIn: "token", platformKeys: ["anthropic"] }]), hosted),
		).toMatchObject({ state: "key", label: "Your key", detail: "Anthropic" });
		expect(machineCell("claude", machine([{ ...entry, signIn: "none" }]), hosted)).toMatchObject({
			state: "none",
			label: "Not signed in",
			action: null,
		});
		expect(
			machineCell("claude", machine([{ ...entry, signIn: "unknown", signInReason: "timed out" }]), hosted),
		).toMatchObject({ state: "unknown", detail: "timed out" });
	});

	it("follows Pay with as Hosted for an agent with no login of its own on the machine; a login kept there wins", () => {
		const claudeHosted = inputs({ plans: { allowed: true, plans: [plan("anthropic")] } });
		const entry = { id: "claude" as const, adapter: "a", image: "i" };
		// No login of its own on the machine, as the runner reports it: the server lists it as paying through Pay with.
		for (const signIn of ["none", "unknown"] as const)
			expect(machineCell("claude", listedFor(claudeHosted, [{ ...entry, signIn }]), claudeHosted)).toMatchObject({
				id: "claude-m_mac",
				state: "plan",
				label: "Claude plan",
				detail: "a@b.com · Max",
				action: null,
				followsHosted: true,
				// The other way: a login kept on this machine only.
				ownLogin: { state: "offered", machineId: "m_mac" },
			});
		// A Claude login kept on the machine wins there, and the cell offers the way back to the plan.
		expect(machineCell("claude", machine([{ ...entry, signIn: "token" }]), claudeHosted)).toMatchObject({
			id: "claude-m_mac",
			state: "machine",
			label: "This machine's own login",
			detail: "Stays on this machine",
			action: null,
			ownLogin: { state: "kept", machineId: "m_mac", otherwise: { state: "plan", label: "Claude plan" } },
		});
		// With nothing else connected, the way back leaves nothing paying there.
		expect(machineCell("claude", machine([{ ...entry, signIn: "token" }]), inputs()).ownLogin?.otherwise.state).toBe(
			"none",
		);
		// Codex keeps a login of its own on a machine too (`windlass-runner login codex`): offered beside the ChatGPT
		// plan, and kept, it wins there with the way back.
		const chatgptHosted = inputs(signedIn());
		expect(
			machineCell("codex", listedFor(chatgptHosted, [{ ...entry, id: "codex", signIn: "none" }]), chatgptHosted),
		).toMatchObject({ state: "plan", label: "ChatGPT plan", ownLogin: { state: "offered", machineId: "m_mac" } });
		expect(machineCell("codex", machine([{ ...entry, id: "codex", signIn: "token" }]), chatgptHosted)).toMatchObject({
			id: "codex-m_mac",
			state: "machine",
			label: "This machine's own login",
			ownLogin: { state: "kept", machineId: "m_mac", otherwise: { state: "plan", label: "ChatGPT plan" } },
		});
		// No plan pays for OpenCode: its machine logins, as before.
		expect(
			machineCell("opencode", machine([{ ...entry, id: "opencode", signIn: "none" }]), claudeHosted),
		).toMatchObject({ state: "none", label: "Not signed in" });
	});
});

it("counts any plan, key, ChatGPT sign-in or signed-in machine agent as an agent connected", () => {
	expect(anyAgentConnected(inputs(), [])).toBe(false);
	expect(anyAgentConnected(inputs(signedIn()), [])).toBe(true);
	expect(anyAgentConnected(inputs({ keys: [key("openrouter")] }), [])).toBe(true);
	expect(anyAgentConnected(inputs({ keys: [key("openrouter", false)] }), [])).toBe(false);
	expect(anyAgentConnected(inputs(), [machine([{ id: "codex", adapter: "a", image: "i", signIn: "token" }])])).toBe(
		true,
	);
	expect(cellId("codex", "hosted")).toBe("codex-hosted");
});

describe("whether the default agent launches anywhere", () => {
	const hosted = { id: "e2b-open" as const, available: true, platformKeys: true as const };
	const refusal = (given: ConnectionInputs, machines: MachineSummary[] = [], offered = true) =>
		defaultRefusal(connectionsOf(given, machines, hosted), offered);
	const signedIn = {
		...machine([{ id: "claude", adapter: "a", image: "i", signIn: "token", method: "subscription" }]),
		status: "online",
		egress: "open",
		warnings: [],
		profile: { id: "docker-hardened", available: true },
	} as unknown as MachineSummary;

	it("launches on a ChatGPT plan that may pay, a key Windlass has models for, or a machine's signed-in agent", () => {
		expect(refusal(inputs({ chatgpt: true }))).toBeNull();
		expect(refusal(inputs({ keys: [key("anthropic")] }))).toBeNull();
		expect(refusal(inputs(), [signedIn])).toBeNull();
	});

	it("says the launch check's sentence where nothing connected launches anything", () => {
		expect(refusal(inputs())).toBe(
			"Nothing connected can pay for Windlass. Connect your ChatGPT plan or add a key on Connections.",
		);
		// Signed in to ChatGPT where plans may not pay on Hosted, with no machine: something is connected, nothing runs.
		const off = inputs({ chatgpt: true, plans: { allowed: false, plans: [] } });
		expect(anyAgentConnected(off, [])).toBe(true);
		expect(refusal(off)).toBe(
			"Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or add a key on Connections.",
		);
		expect(refusal(off, [], false)).toBe(
			"Your ChatGPT plan isn't enabled for hosted runs on this account. Add a key on Connections.",
		);
	});
});

describe("a plan's health in its cell", () => {
	const now = new Date(2026, 10, 27, 13, 12).getTime();
	const at = new Date(2026, 10, 27, 14, 0).getTime();

	it("says until when a plan is limited, and whether that is the provider's reset or a try", () => {
		const limited = plan("anthropic", { health: "limited", limitedUntil: at, resetKnown: true });
		expect(planBadge(limited, now)).toEqual({ tone: "warn", text: `Limited until ${clockTime(at, now)}` });
		expect(clockTime(at, now)).toBe("14:00");
		const probe = { ...limited, resetKnown: false };
		expect(planBadge(probe, now)).toEqual({ tone: "warn", text: "Limited · trying again at 14:00" });
		// Past its time it is usable again as far as the page can tell.
		expect(planBadge(limited, at + 1)).toBeNull();
		expect(planBadge(plan("anthropic"), now)).toBeNull();
		const cell = pageHostedCell("claude", inputs({ plans: { allowed: true, plans: [limited] } }), now);
		expect(cell).toMatchObject({ state: "plan", badge: { tone: "warn", text: "Limited until 14:00" }, action: null });
	});

	it("says a plan its provider refused twice stopped working", () => {
		const invalid = plan("anthropic", { health: "invalid" });
		const cell = pageHostedCell("claude", inputs({ plans: { allowed: true, plans: [invalid] } }), now);
		expect(cell).toMatchObject({ state: "bad", label: "Claude plan", badge: { tone: "bad", text: "Stopped working" } });
		const chatgpt = pageHostedCell("windlass", inputs(signedIn(true, { health: "invalid" })), now);
		expect(chatgpt.badge?.text).toBe("Stopped working");
	});

	it("says a key pays for Windlass where the ChatGPT plan stopped, as the launch runs the key's model", () => {
		// The server lists only the keys' models there (`modelsAt`), so a launch with no model runs the key's: the page
		// asks about that model, where it asked about none before (which the check also counts the key paying for).
		const openai = { ...key("openai"), models: ["gpt-6.1-sol"] };
		const stopped = inputs({ ...signedIn(true, { health: "invalid" }), keys: [openai] });
		expect(pageHostedCell("windlass", stopped, now)).toMatchObject({ state: "key", label: "Your keys" });
	});
});

describe("what pays, in words, wherever a run is shown", () => {
	const codex = { id: "codex" as const, adapter: "", image: "" };
	const both = inputs({ plans: { allowed: true, plans: [plan("openai")] }, chatgpt: true, keys: [key("openai")] });

	it("says Pay with's answer, hosted and on a machine with no login of its own: never a payer saved on the item", () => {
		expect(pagePaidByWords("codex", "hosted", both)).toEqual({ words: "ChatGPT plan · key as backup", paying: true });
		const onPlan = listedFor(both, [{ ...codex, signIn: "none" }]);
		expect(pagePaidByWords("codex", onPlan, both)).toEqual({ words: "ChatGPT plan · key as backup", paying: true });
		const keyOnly = {
			...both,
			payWith: [{ harness: "codex" as const, payWith: "key" as const, whenLimited: null, updatedAt: 1 }],
		};
		expect(pagePaidByWords("codex", "hosted", keyOnly)).toEqual({ words: "OpenAI key", paying: true });
		expect(pagePaidByWords("claude", "hosted", inputs())).toEqual({
			words: "Nothing connected can pay for Claude Code on Hosted. Connect a plan or add a key on Connections",
			paying: false,
		});
	});

	it("says a login kept on the machine where one is, and nothing for an agent not there", () => {
		const kept = machine([{ id: "claude", adapter: "", image: "", signIn: "token" }]);
		expect(pagePaidByWords("claude", kept, inputs())).toEqual({ words: "this machine's own login", paying: true });
		expect(pagePaidByWords("codex", machine([]), both)).toBeNull();
	});
});

describe("the Connections rows: each plan and key, and what it is used for", () => {
	const ids = (rows: ReturnType<typeof credentialRows>) => rows.map(row => `${row.id}:${row.state}`);

	it("puts what is connected first, and offers the rest as plain actions", () => {
		expect(ids(credentialRows(inputs()))).toEqual([
			"plan-openai:off",
			"plan-anthropic:off",
			"key-openai:off",
			"key-anthropic:off",
			"key-google:off",
			"key-openrouter:off",
		]);
		const rows = credentialRows(inputs({ keys: [key("google"), key("openrouter", false)] }));
		expect(ids(rows).slice(0, 2)).toEqual(["key-google:on", "key-openrouter:bad"]);
		expect(rows.find(row => row.state === "off")?.usedBy).toBeNull();
		// No ChatGPT sign-in for the demo user; no Claude plan where plans are off.
		expect(ids(credentialRows(inputs({ canConnectChatgpt: false, plans: { allowed: false, plans: [] } })))).toEqual([
			"key-openai:off",
			"key-anthropic:off",
			"key-google:off",
			"key-openrouter:off",
		]);
	});

	const words = (rows: ReturnType<typeof credentialRows>) =>
		rows.filter(row => row.state === "on").map(row => [row.id, usedByWords(row)]);

	it("says what each connection can run, claiming use only for the one behind the run line", () => {
		const chatgpt = inputs({
			chatgpt: true,
			plans: { allowed: true, plans: [plan("openai", { models: ["a", "b"] })] },
		});
		expect(words(credentialRows(chatgpt, { agent: "windlass", row: "plan-openai" }))).toEqual([
			["plan-openai", { used: "Used by Windlass", also: ["Also runs Codex", "2 models on this plan"] }],
		]);
		// Before the run is known.
		expect(words(credentialRows(chatgpt))).toEqual([
			["plan-openai", { used: "Runs Windlass and Codex", also: ["2 models on this plan"] }],
		]);
		// Plans off for the account: the sign-in pays nowhere but the user's own machines, for the agents on them.
		expect(words(credentialRows(inputs(signedIn(false))))).toEqual([
			["plan-openai", { used: "Pays only on your own machines", also: [] }],
		]);
		// Where the deployment pairs no machines, the server's plan-off sentence.
		expect(words(credentialRows(inputs({ ...signedIn(false), machinesOffered: false })))).toEqual([
			["plan-openai", { used: "Your ChatGPT plan isn't enabled for hosted runs on this account", also: [] }],
		]);
		const codexMac = listedFor(inputs(signedIn(false)), [{ id: "codex", adapter: "", image: "", signIn: "none" }]);
		expect(words(credentialRows(inputs(signedIn(false)), null, [codexMac]))).toEqual([
			["plan-openai", { used: "Runs Windlass and Codex on your own machines only", also: [] }],
		]);
		const bareMac = machine([]);
		expect(
			words(credentialRows(inputs(signedIn(false)), { agent: "windlass", row: "plan-openai" }, [bareMac])),
		).toEqual([["plan-openai", { used: "Used by Windlass on your own machines only", also: [] }]]);
		// A Claude plan and an Anthropic key: with nothing chosen Windlass runs, on the key; the plan claims nothing, and
		// for Claude Code the key is only the plan's backup.
		const both = inputs({ keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(words(credentialRows(both, { agent: "windlass", row: "key-anthropic" }))).toEqual([
			["plan-anthropic", { used: "Runs Claude Code", also: [] }],
			[
				"key-anthropic",
				{
					used: "Used by Windlass",
					also: ["Also runs OpenCode", "Backup for Claude Code when the plan can't pay", "1 model on this key"],
				},
			],
		]);
		// Windlass runs on a Gemini key only where the key offers it a model.
		const google = credentialRows(inputs({ keys: [{ ...key("google"), windlassModels: ["m"] }] }))[0]!;
		expect(usedByWords(google)?.used).toBe("Runs Windlass and OpenCode");
		expect(usedByWords(credentialRows(inputs({ keys: [key("google")] }))[0]!)?.used).toBe("Runs OpenCode");
		// A failed key or one not saved says nothing about use.
		expect(usedByWords(credentialRows(inputs({ keys: [key("google", false)] }))[0]!)).toBeNull();
		expect(usedByWords(credentialRows(inputs())[0]!)).toBeNull();
	});
});

describe("an agent's Hosted link on Connections", () => {
	it("lands on the plan or key that pays for it", () => {
		const both = inputs({ chatgpt: true, keys: [key("anthropic")], plans: { allowed: true, plans: [plan("openai")] } });
		expect(credentialRowFor("windlass", both)).toBe("plan-openai");
		expect(credentialRowFor("codex", both)).toBe("plan-openai");
		expect(credentialRowFor("claude", both)).toBe("key-anthropic");
		expect(credentialRowFor("opencode", both)).toBe("key-anthropic");
		expect(credentialRowFor("windlass", inputs({ keys: [key("google")] }))).toBe("key-google");
	});

	it("else on a failed key it would use, else on the one to connect", () => {
		expect(credentialRowFor("codex", inputs({ keys: [key("openai", false)] }))).toBe("key-openai");
		expect(credentialRowFor("claude", inputs())).toBe("plan-anthropic");
		expect(credentialRowFor("claude", inputs({ plans: { allowed: false, plans: [] } }))).toBe("key-anthropic");
		expect(credentialRowFor("windlass", inputs())).toBe("plan-openai");
		expect(credentialRowFor("windlass", inputs({ canConnectChatgpt: false }))).toBe("key-openai");
	});

	it("resolves only the Hosted anchors; any other fragment names its own element", () => {
		expect(connectionsTarget("codex-hosted", inputs({ keys: [key("openai")] }))).toBe("key-openai");
		expect(connectionsTarget("claude-m_mac", inputs())).toBe("claude-m_mac");
		expect(connectionsTarget("plan-openai", inputs())).toBe("plan-openai");
		expect(connectionsTarget("pay-claude", inputs())).toBe("pay-claude");
	});

	it("lands a plan's limit link on the plan's row where the page shows no card for it", () => {
		const lone = inputs({ plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(connectionsTarget("pay-claude", lone, limitRows(lone, []))).toBe("plan-anthropic");
		const both = inputs({ keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(connectionsTarget("pay-claude", both, limitRows(both, []))).toBe("pay-claude");
	});
});

describe("what runs your work", () => {
	const line = (
		agent: "windlass" | "claude" | "codex" | "opencode",
		model: string | null,
		place: "hosted" | MachineSummary,
		given: ConnectionInputs,
		name = "the model",
	) => {
		const { paid } = runPayer(agent, model, place, given);
		return runLine({ agent, model: name, place: place === "hosted" ? null : place.name }, paid);
	};
	const claudeBoth = { keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } };

	it("names Windlass's payer from its model: the ChatGPT plan, or the key a qualified model runs on", () => {
		expect(line("windlass", "gpt-6.2-sol", "hosted", inputs(signedIn()), "GPT-6.2 Sol")).toBe(
			"Windlass on GPT-6.2 Sol, paid by your ChatGPT plan.",
		);
		expect(line("windlass", "anthropic/claude-sonnet-5-5", "hosted", inputs({ keys: [key("anthropic")] }))).toBe(
			"Windlass on the model, paid by your Anthropic key.",
		);
	});

	it("never names a key that is not saved: a qualified model with no key of its provider is not paid for", () => {
		expect(line("windlass", "anthropic/claude-sonnet-5-5", "hosted", inputs(signedIn()))).toBe(
			"Nothing pays for Windlass on the model yet. Add a key for its provider, or choose another model.",
		);
		expect(runPayer("windlass", "anthropic/claude-sonnet-5-5", "hosted", inputs(signedIn())).row).toBeNull();
	});

	it("follows the saved Pay with choice: key only pays with the key, and the plan is not named", () => {
		const keyOnly = inputs({
			...claudeBoth,
			payWith: [{ harness: "claude", payWith: "key", whenLimited: null, updatedAt: 1 }],
		});
		expect(line("claude", null, "hosted", keyOnly)).toBe("Claude Code on the model, paid by your Anthropic key.");
		expect(runPayer("claude", null, "hosted", keyOnly).row).toBe("key-anthropic");
		expect(line("claude", null, "hosted", inputs(claudeBoth))).toBe(
			"Claude Code on the model, paid by your Claude plan · key as backup.",
		);
	});

	it("names the machine and its own login where the run is on a machine", () => {
		const nas = { ...machine([{ id: "claude", adapter: "", image: "", signIn: "token" }]), name: "nas" };
		expect(line("claude", null, nas, inputs())).toBe(
			"Claude Code on the model, on nas, paid by this machine's own login.",
		);
		const mac = { ...machine([{ id: "opencode", adapter: "", image: "", signIn: "token" }]), name: "mac" };
		expect(line("opencode", null, mac, inputs())).toBe("OpenCode on the model, on mac, paid by its own sign-in there.");
		expect(runPayer("claude", null, nas, inputs()).row).toBeNull();
	});

	it("says when nothing pays, and when the key that would has failed its check", () => {
		expect(line("codex", null, "hosted", inputs())).toBe(
			"Nothing pays for Codex on the model yet. Connect a plan or add a key on Connections.",
		);
		expect(line("codex", null, "hosted", inputs({ keys: [key("openai", false)] }))).toBe(
			"Nothing pays for Codex on the model yet. Connect a plan or add a key on Connections.",
		);
	});
});

describe("when a plan hits its limit", () => {
	const choices = [
		{ harness: "claude" as const, payWith: "plan-then-key" as const, whenLimited: null, updatedAt: null },
		{ harness: "codex" as const, payWith: "plan-then-key" as const, whenLimited: null, updatedAt: null },
	];

	it("lists each connected plan under the agent whose choice governs it; a choice only with a key beside it", () => {
		expect(limitRows(inputs({ keys: [key("anthropic")] }), choices)).toEqual([]);
		const claude = limitRows(inputs({ plans: { allowed: true, plans: [plan("anthropic")] } }), choices);
		expect(claude).toMatchObject([{ provider: "anthropic", harness: "claude", key: null, choosable: false }]);
		const both = limitRows(
			inputs({
				chatgpt: true,
				keys: [key("openai")],
				plans: { allowed: true, plans: [plan("openai"), plan("anthropic")] },
			}),
			choices,
		);
		// Each agent on the ChatGPT plan has a row; Windlass's key counts only where it offers Windlass's model.
		expect(both.map(row => [row.provider, row.harness, row.choosable])).toEqual([
			["openai", "windlass", false],
			["openai", "codex", true],
			["anthropic", "claude", false],
		]);
	});

	it("keeps the choice open where one was saved, so it can be undone without the key", () => {
		const saved = [{ ...choices[0]!, payWith: "key" as const }, choices[1]!];
		expect(limitRows(inputs({ plans: { allowed: true, plans: [plan("anthropic")] } }), saved)[0]?.choosable).toBe(true);
	});

	it("has no limit for the ChatGPT sign-in where plans are off: it pays for no hosted turn", () => {
		expect(limitRows(inputs({ ...signedIn(false), keys: [key("openai")] }), choices)).toEqual([]);
	});
});

describe("what pays, as the turn's start decides it", () => {
	const line = (
		agent: "windlass" | "claude" | "codex",
		given: ConnectionInputs,
		place: "hosted" | MachineSummary = "hosted",
		model: string | null = null,
	) =>
		runLine(
			{ agent, model: "the model", place: place === "hosted" ? null : place.name },
			runPayer(agent, model, place, given).paid,
		);
	const invalid = plan("anthropic", { health: "invalid" });

	it("pays with the key, Pay with letting it, once the plan stopped working; else nothing does", () => {
		const withKey = inputs({ keys: [key("anthropic")], plans: { allowed: true, plans: [invalid] } });
		expect(paidBy("claude", undefined, "hosted", withKey)).toEqual({ provider: "anthropic" });
		expect(line("claude", withKey)).toBe("Claude Code on the model, paid by your Anthropic key.");
		expect(credentialRowFor("claude", withKey)).toBe("key-anthropic");
		const planOnly = { ...withKey, payWith: choose("claude", "plan") };
		expect(line("claude", planOnly)).toBe(
			"Nothing pays for Claude Code on the model yet. Your Claude plan stopped working: the provider refused it twice in a row. Reconnect it on the Connections page.",
		);
		const alone = inputs({ plans: { allowed: true, plans: [invalid] } });
		expect(paidBy("claude", undefined, "hosted", alone)).toBeNull();
		expect(line("claude", alone)).toBe(
			"Nothing pays for Claude Code on the model yet. Your Claude plan stopped working: the provider refused it twice in a row. Reconnect it on the Connections page.",
		);
		expect(pagePaidByWords("claude", "hosted", alone)).toEqual({
			words:
				"Your Claude plan stopped working: the provider refused it twice in a row. Reconnect it on the Connections page",
			paying: false,
		});
		expect(credentialRowFor("claude", alone)).toBe("plan-anthropic");
		// Windlass on a ChatGPT plan that stopped working: refused at launch (`plan_stopped`), in this page's form, with
		// what the keys can do instead (a Gemini key runs OpenCode, not the plan's models).
		const windlass = inputs({ ...signedIn(true, { health: "invalid" }), keys: [key("google")] });
		expect(line("windlass", windlass, "hosted", "gpt-6.2-sol")).toBe(
			"Nothing pays for Windlass on the model yet. Your ChatGPT plan stopped working: the provider refused it twice in a row. Reconnect it, or run OpenCode, which takes your keys.",
		);
	});

	it("pays with the key at the plan's limit only where the choice switches to it", () => {
		const now = new Date(2026, 10, 27, 13, 0).getTime();
		const limited = plan("anthropic", { health: "limited", limitedUntil: now + 3_600_000, resetKnown: true });
		const both = inputs({ keys: [key("anthropic")], plans: { allowed: true, plans: [limited] } });
		expect(paidBy("claude", undefined, "hosted", both, now)).toEqual({
			provider: "anthropic",
			plan: true,
			backup: "anthropic",
		});
		const switches = { ...both, payWith: [{ ...choose("claude", "plan-then-key")[0]!, whenLimited: "key" as const }] };
		expect(paidBy("claude", undefined, "hosted", switches, now)).toEqual({ provider: "anthropic" });
	});

	it("never says the ChatGPT sign-in pays on Hosted with plans off, and says it does on a machine", () => {
		const off = inputs(signedIn(false));
		expect(line("windlass", off, "hosted", "gpt-6.2-sol")).toBe(
			"Nothing pays for Windlass on the model yet. Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or add a key.",
		);
		expect(credentialRowFor("windlass", off)).toBe("plan-openai");
		// A key whose models Windlass runs, with the plan's model chosen.
		expect(line("windlass", { ...off, keys: [key("anthropic")] }, "hosted", "gpt-6.2-sol")).toBe(
			"Nothing pays for Windlass on the model yet. Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or choose a model of one of your keys.",
		);
		expect(paidBy("codex", undefined, "hosted", off)).toBeNull();
		const mac = listedFor(off, [{ id: "codex", adapter: "", image: "", signIn: "none" }]);
		expect(line("windlass", off, mac, "gpt-6.2-sol")).toBe("Windlass on the model, on mac, paid by your ChatGPT plan.");
		expect(line("codex", off, mac)).toBe("Codex on the model, on mac, paid by your ChatGPT plan.");
		// Not the same as Hosted there, so the machine says so itself.
		expect(machineCell("codex", mac, off)).toMatchObject({ state: "plan", label: "ChatGPT plan", account: true });
		expect(machineCell("codex", mac, off).followsHosted).toBeUndefined();
	});

	it("keeps a saved Plan only that outlived the plan in view, with the way to change it", () => {
		const gone = inputs({ keys: [key("anthropic")], payWith: choose("claude", "plan") });
		expect(line("claude", gone)).toBe(
			"Nothing pays for Claude Code on the model yet. Its Pay with choice leaves nothing to pay with: see its row above.",
		);
		// No card for a plan that is not connected: the key row says it and lets the key pay again.
		const limits = limitRows(gone, gone.payWith!);
		expect(limits).toEqual([]);
		expect(connectionsTarget("claude-hosted", gone, limits)).toBe("key-anthropic");
		// Plans turned off for the account since: the same.
		const off = { ...gone, plans: { allowed: false, plans: [plan("anthropic")] } };
		expect(line("claude", off)).toBe(
			"Nothing pays for Claude Code on the model yet. Its Pay with choice leaves nothing to pay with: see its row above.",
		);
	});
});

describe("what each row runs, under each Pay with choice", () => {
	const both = { keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } };
	const said = (given: ConnectionInputs) =>
		Object.fromEntries(
			credentialRows(given)
				.filter(row => row.state === "on")
				.map(row => [row.id, usedByWords(row)?.used ?? null]),
		);

	it("names the Pay with choice where it leaves nothing to pay: on the row it sets aside, the agent and its run line", () => {
		// Key only, a Claude plan and no key: the plan row says it is set aside and where to change that.
		const keyOnly = inputs({ plans: { allowed: true, plans: [plan("anthropic")] }, payWith: choose("claude", "key") });
		expect(said(keyOnly)).toEqual({
			"plan-anthropic": "Claude Code is set to pay with your key only.",
		});
		expect(pageHostedCell("claude", keyOnly)).toMatchObject({
			state: "none",
			label: "Set to Key only",
			why: "Claude Code is set to pay with your key only, and no Anthropic key is saved. Add one, or change what pays for it under “Pay with”",
		});
		// The run line refers to the row, which says it in full.
		expect(runPayer("claude", null, "hosted", keyOnly).paid?.words).toBe(
			"Its Pay with choice leaves nothing to pay with: change it under Pay with below",
		);
		// Plan only, a key and no plan.
		const planOnly = inputs({ keys: [key("anthropic")], payWith: choose("claude", "plan") });
		expect(pageHostedCell("claude", planOnly)).toMatchObject({ state: "none", label: "Set to Plan only" });
		expect(usedByWords(credentialRows(planOnly)[0]!)?.also).toContain("Claude Code is set to pay with your plan only.");
	});

	it("drops an agent from the row its choice rules out", () => {
		expect(said(inputs(both))).toEqual({
			"plan-anthropic": "Runs Claude Code",
			"key-anthropic": "Runs Windlass and OpenCode",
		});
		expect(said(inputs({ ...both, payWith: choose("claude", "key") }))).toEqual({
			"plan-anthropic": "Claude Code is set to pay with your key only.",
			"key-anthropic": "Runs Windlass, Claude Code and OpenCode",
		});
		expect(said(inputs({ ...both, payWith: choose("claude", "plan") }))).toEqual({
			"plan-anthropic": "Runs Claude Code",
			"key-anthropic": "Runs Windlass and OpenCode",
		});
	});
});

describe("what a plan's limit does, in the card's words", () => {
	const now = new Date(2026, 10, 27, 13, 0).getTime();
	const row = (given: ConnectionInputs, harness = "windlass", model = "gpt-6.2-sol") =>
		limitRows(given, given.payWith ?? [], { model }).find(one => one.harness === harness)!;
	/** An OpenAI key that offers Windlass's model in its `openai/` version. */
	const openai = { ...key("openai"), models: ["gpt-6.2-sol"] };

	it("says an item waits and a session's prompt is turned away, or the key is offered, asked or used", () => {
		const lone = inputs(signedIn());
		expect(limitMeaning([], "windlass", row(lone), undefined, now)).toBe(
			"At its limit, items wait for the reset and a session's prompt is turned away until then.",
		);
		const withKey = inputs({ ...signedIn(), keys: [openai] });
		expect(limitMeaning([], "windlass", row(withKey), "Windlass", now)).toBe(
			"When Windlass runs, at the plan's limit, items wait and offer your key and sessions ask you first.",
		);
		// A key that does not offer Windlass's model cannot stand in for it (user-payer.ts `keyFor`), only for Codex.
		const otherModels = inputs({ ...signedIn(), keys: [key("openai")] });
		expect(limitMeaning([], "windlass", row(otherModels), "Windlass", now)).toBe(
			"When Windlass runs, at its limit, items wait for the reset and a session's prompt is turned away until then.",
		);
		expect(limitMeaning([], "codex", row(otherModels, "codex"), "Codex", now)).toBe(
			"When Codex runs, at the plan's limit, items wait and offer your key and sessions ask you first.",
		);
		expect(limitMeaning([], "codex", row(withKey, "codex"), "Codex", now)).toBe(
			"When Codex runs, at the plan's limit, items wait and offer your key and sessions ask you first.",
		);
		const planOnly = choose("codex", "plan");
		expect(limitMeaning(planOnly, "codex", row({ ...withKey, payWith: planOnly }, "codex"), undefined, now)).toBe(
			"Only the plan pays. At its limit, items wait for the reset and a session's prompt is turned away until then.",
		);
		const switches = [{ ...choose("codex", "plan-then-key")[0]!, whenLimited: "key" as const }];
		expect(limitMeaning(switches, "codex", row({ ...withKey, payWith: switches }, "codex"), undefined, now)).toBe(
			"At the plan's limit, items and sessions switch to your OpenAI key.",
		);
		// Windlass has the same choices: only its key, or only its plan.
		const keyOnly = choose("windlass", "key");
		expect(limitMeaning(keyOnly, "windlass", row({ ...withKey, payWith: keyOnly }), "Windlass", now)).toBe(
			"When Windlass runs, only your OpenAI key pays. The plan is never used, so its limit changes nothing.",
		);
		const windlassPlan = choose("windlass", "plan");
		expect(limitMeaning(windlassPlan, "windlass", row({ ...withKey, payWith: windlassPlan }), "Windlass", now)).toBe(
			"When Windlass runs, only the plan pays. At its limit, items wait for the reset and a session's prompt is turned away until then.",
		);
	});
});

describe("a plan that does not pay, said the same way in its row and the run line", () => {
	const gpt = "gpt-6.2-sol";
	const runWords = (
		agent: "windlass" | "claude" | "codex",
		given: ConnectionInputs,
		place: "hosted" | MachineSummary,
	) => runPayer(agent, agent === "windlass" ? gpt : null, place, given).paid;
	const rowWords = (given: ConnectionInputs, id: string, machines: MachineSummary[] = [], using = null) =>
		usedByWords(credentialRows(given, using, machines).find(row => row.id === id)!);

	it("runs nothing on a plan that stopped working: the key row is the one used", () => {
		const claude = inputs({
			keys: [key("anthropic")],
			plans: { allowed: true, plans: [plan("anthropic", { health: "invalid" })] },
		});
		expect(rowWords(claude, "plan-anthropic")).toBeNull();
		expect(usedByWords(credentialRows(claude, { agent: "claude", row: "key-anthropic" })[1]!)?.used).toBe(
			"Used by Claude Code",
		);
		const chatgpt = inputs(signedIn(true, { health: "invalid", models: ["a", "b"] }));
		expect(rowWords(chatgpt, "plan-openai")).toBeNull();
		expect(runWords("windlass", chatgpt, "hosted")).toEqual({
			// Refused at launch now, said as this page says it: it does not send the person to the page they are on.
			words: "Your ChatGPT plan stopped working: the provider refused it twice in a row. Reconnect it",
			paying: false,
		});
	});

	it("says a Claude plan whose check Anthropic refused is why nothing pays, and lets its key pay", () => {
		const refused = plan("anthropic", { ok: false });
		for (const allowed of [true, false]) {
			const failed = inputs({ plans: { allowed, plans: [refused] } });
			// Where plans are off the Claude plan is not offered at all; where they are on, its row says the check failed.
			if (allowed) {
				expect(credentialRows(failed)[0]).toMatchObject({ id: "plan-anthropic", state: "bad", runs: [] });
				expect(pageHostedCell("claude", failed)).toMatchObject({ state: "bad", badge: { text: "Check failed" } });
				expect(credentialRowFor("claude", failed)).toBe("plan-anthropic");
			}
			// With plans off the plan cannot pay here whatever its check says: the launch check's sentence.
			expect(runWords("claude", failed, "hosted")?.words).toBe(
				allowed
					? "Your Claude plan failed its last check, so it pays for nothing until a check passes. Check it again or reconnect it above"
					: "Nothing connected can pay for Claude Code on Hosted. Connect a plan or add a key on Connections",
			);
			const withKey = { ...failed, keys: [key("anthropic")] };
			expect(paidBy("claude", undefined, "hosted", withKey)).toEqual({ provider: "anthropic" });
			expect(runWords("claude", withKey, "hosted")?.words).toBe("Anthropic key");
			expect(credentialRowFor("claude", withKey)).toBe("key-anthropic");
		}
	});

	it("judges Windlass on a machine as the server does: Pay with decides there too, and a plan that stopped working pays for nothing", () => {
		const invalid = inputs(signedIn(true, { health: "invalid" }));
		const mac = listedFor(invalid, [{ id: "codex", adapter: "", image: "", signIn: "none" }]);
		const stopped = "Your ChatGPT plan stopped working: the provider refused it twice in a row. Reconnect it";
		expect(paidBy("windlass", gpt, "machine", invalid)).toBeNull();
		expect(runWords("windlass", invalid, mac)).toEqual({ words: stopped, paying: false });
		expect(machineCell("windlass", mac, invalid)).toMatchObject({
			state: "bad",
			label: "ChatGPT plan",
			badge: { text: "Stopped working" },
			why: stopped,
		});
		// Codex there follows Pay with, which minds the plan's health.
		expect(runWords("codex", invalid, mac)?.words).toBe(
			"Your ChatGPT plan stopped working: the provider refused it twice in a row. Reconnect it on the Connections page",
		);
		expect(rowWords(invalid, "plan-openai", [mac])).toBeNull();
	});
});

describe("a limit card says only what can be done", () => {
	const keyOnly = (harness: "claude" | "codex") => choose(harness, "key");
	const planOnly = (harness: "claude" | "codex") => choose(harness, "plan");

	it("has a card only for a plan that can pay, and says there what a choice that leaves nothing does", () => {
		// No plan connected: no card, whatever is saved.
		const none = inputs({ payWith: keyOnly("claude") });
		expect(limitRows(none, none.payWith!)).toEqual([]);
		const off = inputs({ payWith: planOnly("codex"), plans: { allowed: false, plans: [] } });
		expect(limitRows(off, off.payWith!)).toEqual([]);
		// A plan connected, Key only and no key: the card says it in full, where it can be changed.
		const withPlan = inputs({ payWith: keyOnly("claude"), plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(limitMeaning(withPlan.payWith!, "claude", limitRows(withPlan, withPlan.payWith!)[0]!)).toBe(
			"Claude Code is set to pay with your key only, and no Anthropic key is saved. Add one, or change what pays for it here.",
		);
	});

	it("has a card for Codex on a machine where plans are off and it pays through the platform there", () => {
		const off = inputs({ ...signedIn(false), keys: [key("openai")] });
		expect(limitRows(off, [])).toEqual([]);
		const mac = listedFor(off, [{ id: "codex", adapter: "", image: "", signIn: "none" }]);
		const row = limitRows(off, [], { machines: [mac] }).find(one => one.harness === "codex");
		expect(row).toMatchObject({ provider: "openai", harness: "codex", where: "machine", choosable: true });
		expect(limitMeaning([], "codex", row!)).toBe(
			"When Codex runs on your own machines, at the plan's limit, items wait and offer your key and sessions ask you first.",
		);
		// Codex with a login of its own there pays with that login: no card.
		const own = machine([{ id: "codex", adapter: "", image: "", signIn: "token" }]);
		expect(limitRows(off, [], { machines: [own] }).filter(one => one.harness === "codex")).toEqual([]);
	});

	it("lands Claude Code's link on its plan that stopped working, though Plan only is saved", () => {
		const broken = inputs({
			payWith: planOnly("claude"),
			plans: { allowed: true, plans: [plan("anthropic", { health: "invalid" })] },
		});
		const limits = limitRows(broken, broken.payWith!);
		expect(limits[0]?.choosable).toBe(true);
		expect(connectionsTarget("claude-hosted", broken, limits)).toBe("plan-anthropic");
		// With nothing connected at all, the launch refuses before Pay with is read: the plan row, to connect it.
		const gone = inputs({ payWith: planOnly("claude") });
		expect(connectionsTarget("claude-hosted", gone, limitRows(gone, gone.payWith!))).toBe("plan-anthropic");
	});
});
