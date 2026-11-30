/**
 * What pays for each agent at each place, and the Connections page's rows: each plan and key and what it is used
 * for, the row an agent's link lands on, the line saying what runs work, and the plans whose limit has a choice.
 */
import type { HarnessId, MachineSummary, ModelPlanStatus, ModelProviderStatus } from "@contract";
import { describe, expect, it } from "vitest";
import { standInModels, unpaidPlanModels } from "../../../server/src/account-models.js";
import {
	availability,
	credentialsOf,
	windlassCredentials,
	windlassRefusal,
} from "../../../server/src/sandbox/availability.js";
import { connectedDefault } from "../../../server/src/sandbox/connected-default.js";
import { windlassModels } from "../../../server/src/sandbox/harnesses.js";
import { HARNESS_DISPLAY_ORDER } from "./acp";
import {
	anyAgentConnected,
	cellId,
	type ConnectionInputs,
	connectionsOf,
	connectionsTarget,
	credentialRowFor,
	credentialRows,
	hostedCell,
	limitMeaning,
	limitRows,
	machineCell,
	paidBy,
	paidByWords,
	planBadge,
	runLine,
	runPayer,
	usedByWords,
} from "./connections";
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
	...over,
});
/** The ChatGPT sign-in, which the server keeps as the ChatGPT plan's row; `allowed`: plans on for the account. */
const signedIn = (allowed = true, over: Partial<ModelPlanStatus> = {}): Partial<ConnectionInputs> => ({
	chatgpt: true,
	plans: { allowed, plans: [plan("openai", over)] },
});
const choose = (harness: "claude" | "codex", payWith: "plan" | "key" | "plan-then-key") => [
	{ harness, payWith, whenLimited: null, updatedAt: 1 },
];

describe("a hosted cell", () => {
	it("is not connected, with nothing to do from the cell itself", () => {
		expect(hostedCell("claude", inputs())).toEqual({
			id: "claude-hosted",
			state: "none",
			label: "Not connected",
			detail: null,
			action: null,
			why: "nothing connected pays for it",
		});
	});

	it("names the plan first, with the key as its backup", () => {
		const both = inputs({ keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(hostedCell("claude", both)).toMatchObject({
			state: "plan",
			label: "Claude plan",
			detail: "Key …4f2a as backup",
			action: null,
		});
		const planOnly = inputs({ plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(hostedCell("claude", planOnly).detail).toBe("a@b.com · Max");
	});

	it("shows what the saved Pay with choice makes pay, not the default", () => {
		const both = { keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } };
		const keyOnly = inputs({
			...both,
			payWith: [{ harness: "claude", payWith: "key", whenLimited: null, updatedAt: 1 }],
		});
		expect(hostedCell("claude", keyOnly)).toMatchObject({ state: "key", label: "Anthropic key" });
		const planOnly = inputs({
			...both,
			payWith: [{ harness: "claude", payWith: "plan", whenLimited: null, updatedAt: 1 }],
		});
		expect(hostedCell("claude", planOnly)).toMatchObject({ state: "plan", detail: "a@b.com · Max" });
		const planOnlyNoPlan = inputs({ keys: [key("anthropic")], payWith: choose("claude", "plan") });
		expect(hostedCell("claude", planOnlyNoPlan)).toMatchObject({
			state: "none",
			why: "it is set to plan only, and no Claude plan can pay",
		});
	});

	it("ignores a plan the account may not use, and says the key pays", () => {
		const off = inputs({ keys: [key("anthropic")], plans: { allowed: false, plans: [plan("anthropic")] } });
		expect(hostedCell("claude", off)).toMatchObject({ state: "key", label: "Anthropic key", detail: "…4f2a" });
	});

	it("says a key whose check failed, and offers to replace it", () => {
		expect(hostedCell("codex", inputs({ keys: [key("openai", false)] }))).toMatchObject({
			state: "bad",
			label: "Key check failed",
			detail: "OpenAI …4f2a",
		});
	});

	it("runs Windlass on the ChatGPT sign-in, or on any key that offers it a model", () => {
		expect(hostedCell("windlass", inputs(signedIn()))).toMatchObject({ state: "plan", label: "ChatGPT plan" });
		expect(hostedCell("windlass", inputs({ keys: [{ ...key("google"), windlassModels: ["m"] }] }))).toMatchObject({
			state: "key",
			detail: "Gemini",
		});
		expect(hostedCell("windlass", inputs({ keys: [key("google")] })).state).toBe("none");
		expect(hostedCell("windlass", inputs()).state).toBe("none");
	});
});

const machine = (harnesses: NonNullable<MachineSummary["harnesses"]>): MachineSummary =>
	({ machineId: "m_mac", name: "mac", harnesses }) as MachineSummary;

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
		for (const signIn of ["token", "none"] as const)
			expect(machineCell("claude", machine([{ ...entry, signIn, paysWith: true }]), claudeHosted)).toMatchObject({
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
		// Codex keeps no login on a machine: nothing to offer.
		expect(
			machineCell("codex", machine([{ ...entry, id: "codex", signIn: "none", paysWith: true }]), inputs()).ownLogin,
		).toBeUndefined();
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
		const cell = hostedCell("claude", inputs({ plans: { allowed: true, plans: [limited] } }), now);
		expect(cell).toMatchObject({ state: "plan", badge: { tone: "warn", text: "Limited until 14:00" }, action: null });
	});

	it("says a plan its provider refused twice stopped working", () => {
		const invalid = plan("anthropic", { health: "invalid" });
		const cell = hostedCell("claude", inputs({ plans: { allowed: true, plans: [invalid] } }), now);
		expect(cell).toMatchObject({ state: "bad", label: "Claude plan", badge: { tone: "bad", text: "Stopped working" } });
		const chatgpt = hostedCell("windlass", inputs(signedIn(true, { health: "invalid" })), now);
		expect(chatgpt.badge?.text).toBe("Stopped working");
	});
});

describe("what pays, in words, wherever a run is shown", () => {
	const codex = { id: "codex" as const, adapter: "", image: "" };
	const both = inputs({ plans: { allowed: true, plans: [plan("openai")] }, chatgpt: true, keys: [key("openai")] });

	it("says Pay with's answer, hosted and on a machine with no login of its own: never a payer saved on the item", () => {
		expect(paidByWords("codex", "hosted", both)).toEqual({ words: "ChatGPT plan · key as backup", paying: true });
		const onPlan = machine([{ ...codex, signIn: "none", paysWith: true, platformKeys: ["openai"] }]);
		expect(paidByWords("codex", onPlan, both)).toEqual({ words: "ChatGPT plan · key as backup", paying: true });
		const keyOnly = {
			...both,
			payWith: [{ harness: "codex" as const, payWith: "key" as const, whenLimited: null, updatedAt: 1 }],
		};
		expect(paidByWords("codex", "hosted", keyOnly)).toEqual({ words: "OpenAI key", paying: true });
		expect(paidByWords("claude", "hosted", inputs())).toEqual({
			words: "nothing connected pays for it",
			paying: false,
		});
	});

	it("says a login kept on the machine where one is, and nothing for an agent not there", () => {
		const kept = machine([{ id: "claude", adapter: "", image: "", signIn: "token" }]);
		expect(paidByWords("claude", kept, inputs())).toEqual({ words: "this machine's own login", paying: true });
		expect(paidByWords("codex", machine([]), both)).toBeNull();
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
			["plan-openai", { used: "Used by Windlass · 2 models", also: "Also runs Codex" }],
		]);
		// Before the run is known.
		expect(words(credentialRows(chatgpt))).toEqual([
			["plan-openai", { used: "Runs Windlass and Codex · 2 models", also: null }],
		]);
		// Plans off for the account: the sign-in pays nowhere but the user's own machines, for the agents on them.
		expect(words(credentialRows(inputs(signedIn(false))))).toEqual([
			["plan-openai", { used: "Pays only on your own machines", also: null }],
		]);
		const codexMac = machine([{ id: "codex", adapter: "", image: "", signIn: "none", paysWith: true }]);
		expect(words(credentialRows(inputs(signedIn(false)), null, [codexMac]))).toEqual([
			["plan-openai", { used: "Runs Windlass and Codex on your own machines only", also: null }],
		]);
		const bareMac = machine([]);
		expect(
			words(credentialRows(inputs(signedIn(false)), { agent: "windlass", row: "plan-openai" }, [bareMac])),
		).toEqual([["plan-openai", { used: "Used by Windlass on your own machines only", also: null }]]);
		// A Claude plan and an Anthropic key: with nothing chosen Windlass runs, on the key; the plan claims nothing.
		const both = inputs({ keys: [key("anthropic")], plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(words(credentialRows(both, { agent: "windlass", row: "key-anthropic" }))).toEqual([
			["plan-anthropic", { used: "Runs Claude Code", also: null }],
			["key-anthropic", { used: "Used by Windlass · 1 model", also: "Also runs Claude Code and OpenCode" }],
		]);
		// Windlass runs on a Gemini key only where the key offers it a model.
		const google = credentialRows(inputs({ keys: [{ ...key("google"), windlassModels: ["m"] }] }))[0]!;
		expect(usedByWords(google)?.used).toBe("Runs Windlass and OpenCode · 1 model");
		expect(usedByWords(credentialRows(inputs({ keys: [key("google")] }))[0]!)?.used).toBe("Runs OpenCode · 1 model");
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
			"Windlass on the model. Nothing connected can pay for anthropic/claude-sonnet-5-5 with Windlass. Add a key for its provider on Connections, or choose another model.",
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
			"Codex on the model. Right now nothing connected pays for it.",
		);
		expect(line("codex", null, "hosted", inputs({ keys: [key("openai", false)] }))).toBe(
			"Codex on the model. Right now its key failed its check.",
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
		expect(both.map(row => [row.provider, row.harness, row.fixed, row.choosable])).toEqual([
			["openai", "codex", ["windlass"], true],
			["anthropic", "claude", [], false],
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
			"Claude Code on the model. Right now your Claude plan stopped working: reconnect it above.",
		);
		const alone = inputs({ plans: { allowed: true, plans: [invalid] } });
		expect(paidBy("claude", undefined, "hosted", alone)).toBeNull();
		expect(line("claude", alone)).toBe(
			"Claude Code on the model. Right now your Claude plan stopped working: reconnect it above.",
		);
		expect(paidByWords("claude", "hosted", alone)).toEqual({
			words: "your Claude plan stopped working: reconnect it above",
			paying: false,
		});
		expect(credentialRowFor("claude", alone)).toBe("plan-anthropic");
		// Windlass on a ChatGPT plan that stopped working: its keys do not run the plan's models.
		const windlass = inputs({ ...signedIn(true, { health: "invalid" }), keys: [key("google")] });
		expect(line("windlass", windlass, "hosted", "gpt-6.2-sol")).toBe(
			"Windlass on the model. Right now this model needs your ChatGPT plan, which stopped working: reconnect it above, or choose one of your Gemini key's models.",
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
			"Windlass on the model. Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or add a key on Connections.",
		);
		expect(credentialRowFor("windlass", off)).toBe("plan-openai");
		// A key whose models Windlass runs, with the plan's model chosen.
		expect(line("windlass", { ...off, keys: [key("anthropic")] }, "hosted", "gpt-6.2-sol")).toBe(
			"Windlass on the model. Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or choose a model of one of your keys.",
		);
		expect(paidBy("codex", undefined, "hosted", off)).toBeNull();
		const mac = { ...machine([{ id: "codex", adapter: "", image: "", signIn: "none", paysWith: true }]), name: "mac" };
		expect(line("windlass", off, mac, "gpt-6.2-sol")).toBe("Windlass on the model, on mac, paid by your ChatGPT plan.");
		expect(line("codex", off, mac)).toBe("Codex on the model, on mac, paid by your ChatGPT plan.");
		// Not the same as Hosted there, so the machine says so itself.
		expect(machineCell("codex", mac, off)).toMatchObject({ state: "plan", label: "ChatGPT plan", account: true });
		expect(machineCell("codex", mac, off).followsHosted).toBeUndefined();
		// A sign-in whose check did not pass pays nowhere.
		const unchecked = inputs(signedIn(true, { ok: false }));
		expect(line("windlass", unchecked, "hosted", "gpt-6.2-sol")).toBe(
			"Windlass on the model. Right now your ChatGPT plan failed its check: check it again above.",
		);
		expect(line("windlass", unchecked, mac, "gpt-6.2-sol")).toBe(
			"Windlass on the model, on mac. Right now your ChatGPT plan failed its check: check it again above.",
		);
	});

	it("keeps a saved Plan only that outlived the plan in view, with the way to change it", () => {
		const gone = inputs({ keys: [key("anthropic")], payWith: choose("claude", "plan") });
		expect(line("claude", gone)).toBe(
			"Claude Code on the model. Right now it is set to plan only, and no Claude plan can pay.",
		);
		const limits = limitRows(gone, gone.payWith!);
		expect(limits).toMatchObject([{ provider: "anthropic", harness: "claude", plan: null, choosable: true }]);
		expect(limitMeaning(gone.payWith!, "claude", limits[0]!)).toBe(
			"It is set to plan only, but no Claude plan can pay, so nothing does. Choose your key.",
		);
		// The composer's link lands on that card, not on the key, which cannot help.
		expect(connectionsTarget("claude-hosted", gone, limits)).toBe("pay-claude");
		// Plans turned off for the account since: the same.
		const off = { ...gone, plans: { allowed: false, plans: [plan("anthropic")] } };
		expect(line("claude", off)).toBe(
			"Claude Code on the model. Right now it is set to plan only, and no Claude plan can pay.",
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

	it("drops an agent from the row its choice rules out", () => {
		expect(said(inputs(both))).toEqual({
			"plan-anthropic": "Runs Claude Code",
			"key-anthropic": "Runs Windlass, Claude Code and OpenCode · 1 model",
		});
		expect(said(inputs({ ...both, payWith: choose("claude", "key") }))).toEqual({
			"plan-anthropic": null,
			"key-anthropic": "Runs Windlass, Claude Code and OpenCode · 1 model",
		});
		expect(said(inputs({ ...both, payWith: choose("claude", "plan") }))).toEqual({
			"plan-anthropic": "Runs Claude Code",
			"key-anthropic": "Runs Windlass and OpenCode · 1 model",
		});
	});
});

describe("what a plan's limit does, in the card's words", () => {
	const now = new Date(2026, 10, 27, 13, 0).getTime();
	const row = (given: ConnectionInputs, model = "gpt-6.2-sol") => limitRows(given, given.payWith ?? [], { model })[0]!;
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
		expect(limitMeaning([], "codex", row(otherModels), "Codex", now)).toBe(
			"When Codex runs, at the plan's limit, items wait and offer your key and sessions ask you first.",
		);
		expect(limitMeaning([], "codex", row(withKey), "Codex", now)).toBe(
			"When Codex runs, at the plan's limit, items wait and offer your key and sessions ask you first.",
		);
		const planOnly = choose("codex", "plan");
		expect(limitMeaning(planOnly, "codex", row({ ...withKey, payWith: planOnly }), undefined, now)).toBe(
			"Only the plan pays. At its limit, items wait for the reset and a session's prompt is turned away until then.",
		);
		const switches = [{ ...choose("codex", "plan-then-key")[0]!, whenLimited: "key" as const }];
		expect(limitMeaning(switches, "codex", row({ ...withKey, payWith: switches }), undefined, now)).toBe(
			"At the plan's limit, items and sessions switch to your OpenAI key.",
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
			"Used by Claude Code · 1 model",
		);
		const chatgpt = inputs(signedIn(true, { health: "invalid", models: ["a", "b"] }));
		expect(rowWords(chatgpt, "plan-openai")).toBeNull();
		expect(runWords("windlass", chatgpt, "hosted")).toEqual({
			words: "your ChatGPT plan stopped working: reconnect it above",
			paying: false,
		});
	});

	it("says a ChatGPT plan whose check failed is why nothing pays, with a key or without", () => {
		const failed = inputs(signedIn(true, { ok: false }));
		expect(credentialRows(failed)[0]).toMatchObject({ id: "plan-openai", state: "bad", runs: [] });
		expect(hostedCell("windlass", failed)).toMatchObject({ state: "bad", badge: { text: "Check failed" } });
		expect(runWords("windlass", failed, "hosted")?.words).toBe(
			"your ChatGPT plan failed its check: check it again above",
		);
		expect(credentialRowFor("windlass", failed)).toBe("plan-openai");
		const withKey = { ...failed, keys: [key("anthropic")] };
		expect(runWords("windlass", withKey, "hosted")?.words).toBe(
			"this model needs your ChatGPT plan, whose check failed: check it again above, or choose one of your Anthropic key's models",
		);
		// The key's own models do pay.
		expect(runPayer("windlass", "anthropic/claude-sonnet-5-5", "hosted", withKey).paid?.words).toBe("Anthropic key");
	});

	it("judges Windlass on a machine as the server does: the plan whose check passed pays, stopped working or not", () => {
		const invalid = inputs(signedIn(true, { health: "invalid" }));
		const mac = { ...machine([{ id: "codex", adapter: "", image: "", signIn: "none", paysWith: true }]), name: "mac" };
		expect(paidBy("windlass", gpt, "machine", invalid)).toEqual({ provider: "openai", plan: true });
		expect(runWords("windlass", invalid, mac)).toEqual({ words: "ChatGPT plan", paying: true });
		expect(machineCell("windlass", mac, invalid)).toMatchObject({
			state: "plan",
			label: "ChatGPT plan",
			badge: { text: "Stopped working" },
		});
		// Codex there follows Pay with, which minds the plan's health.
		expect(runWords("codex", invalid, mac)?.words).toBe("your ChatGPT plan stopped working: reconnect it above");
		expect(rowWords(invalid, "plan-openai", [mac])).toEqual({
			used: "Runs Windlass on your own machines only",
			also: null,
		});
	});
});

describe("a limit card says only what can be done", () => {
	const keyOnly = (harness: "claude" | "codex") => choose(harness, "key");
	const planOnly = (harness: "claude" | "codex") => choose(harness, "plan");

	it("offers the plan again only where there is one, and connecting it only where the account can", () => {
		const none = inputs({ payWith: keyOnly("claude") });
		const [claude] = limitRows(none, none.payWith!);
		expect(limitMeaning(none.payWith!, "claude", claude!)).toBe(
			"It is set to key only, but no Anthropic key is saved, so nothing pays. Add a key, or connect the plan and choose it.",
		);
		const withPlan = inputs({ payWith: keyOnly("claude"), plans: { allowed: true, plans: [plan("anthropic")] } });
		expect(limitMeaning(withPlan.payWith!, "claude", limitRows(withPlan, withPlan.payWith!)[0]!)).toBe(
			"It is set to key only, but no Anthropic key is saved, so nothing pays. Choose the plan again, or add a key.",
		);
		const off = inputs({ payWith: planOnly("codex"), plans: { allowed: false, plans: [] } });
		expect(limitMeaning(off.payWith!, "codex", limitRows(off, off.payWith!)[0]!)).toBe(
			"It is set to plan only, but no ChatGPT plan can pay, so nothing does. Add your OpenAI key and choose it.",
		);
	});

	it("has a card for Codex on a machine where plans are off and it pays through the platform there", () => {
		const off = inputs({ ...signedIn(false), keys: [key("openai")] });
		expect(limitRows(off, [])).toEqual([]);
		const mac = machine([{ id: "codex", adapter: "", image: "", signIn: "none", paysWith: true }]);
		const [row] = limitRows(off, [], { machines: [mac] });
		expect(row).toMatchObject({ provider: "openai", harness: "codex", fixed: [], where: "machine", choosable: true });
		expect(limitMeaning([], "codex", row!)).toBe(
			"When Codex runs on your own machines, at the plan's limit, items wait and offer your key and sessions ask you first.",
		);
		// Codex with a login of its own there pays with that login: no card.
		const own = machine([{ id: "codex", adapter: "", image: "", signIn: "token" }]);
		expect(limitRows(off, [], { machines: [own] })).toEqual([]);
	});

	it("lands Claude Code's link on its plan that stopped working, though Plan only is saved", () => {
		const broken = inputs({
			payWith: planOnly("claude"),
			plans: { allowed: true, plans: [plan("anthropic", { health: "invalid" })] },
		});
		const limits = limitRows(broken, broken.payWith!);
		expect(limits[0]?.choosable).toBe(true);
		expect(connectionsTarget("claude-hosted", broken, limits)).toBe("plan-anthropic");
		const gone = inputs({ payWith: planOnly("claude") });
		expect(connectionsTarget("claude-hosted", gone, limitRows(gone, gone.payWith!))).toBe("pay-claude");
	});
});

describe("the page and the server", () => {
	const keyOf = (provider: ModelProviderStatus["provider"], models: string[], windlass?: string[]) => ({
		...key(provider),
		models,
		...(windlass && { windlassModels: windlass }),
	});
	const profiles = [{ id: "e2b-open" as const, available: true, platformKeys: true as const }];
	const laptop = {
		machineId: "m1",
		name: "laptop",
		status: "online",
		os: "linux",
		arch: "x64",
		egress: "open",
		warnings: [],
		allowedProfiles: ["docker-hardened", "open"],
		profiles: [
			{ id: "docker-hardened", available: true },
			{ id: "open", available: true },
		],
		harnesses: [
			{ id: "codex", signIn: "token", method: "chatgpt", machineMethod: "chatgpt", modes: ["default"] },
			{ id: "claude", signIn: "none", method: "subscription", modes: ["default"] },
		],
	} as unknown as MachineSummary;
	const anthropicKey = keyOf("anthropic", ["claude-sonnet-5-5"]);
	const accounts: [string, ConnectionInputs, MachineSummary[]][] = [
		["the ChatGPT sign-in", inputs(signedIn()), []],
		["the ChatGPT sign-in, plans off", inputs(signedIn(false)), []],
		["the ChatGPT sign-in, plans off, an Anthropic key", inputs({ ...signedIn(false), keys: [anthropicKey] }), []],
		["an OpenAI key", inputs({ keys: [keyOf("openai", ["gpt-6.1-sol"])] }), []],
		["an Anthropic key", inputs({ keys: [anthropicKey] }), []],
		["a Gemini key Windlass has no model of", inputs({ keys: [keyOf("google", ["gemini-3-pro"])] }), []],
		["a Gemini key with a Windlass model", inputs({ keys: [keyOf("google", ["gemini-3-pro"], ["gemini-3-pro"])] }), []],
		["an OpenRouter key", inputs({ keys: [keyOf("openrouter", ["qwen/qwen3-coder"])] }), []],
		["a Claude plan", inputs({ plans: { allowed: true, plans: [plan("anthropic")] } }), []],
		["nothing", inputs(), []],
		["a machine with Codex signed in", inputs(), [laptop]],
		["a machine and the ChatGPT sign-in, plans off", inputs(signedIn(false)), [laptop]],
	];
	/** Windlass's model with none chosen at a place, as the server lists it there (`modelsOf`). */
	const windlassDefault = (given: ConnectionInputs, onMachine: boolean) =>
		(
			unpaidPlanModels(given.plans.allowed, onMachine, given.keys) ??
			(given.chatgpt ? { defaultModel: "gpt-5.5-codex" } : windlassModels(standInModels("signed-out"), given.keys))
		).defaultModel;
	const serverPays = (harness: HarnessId, given: ConnectionInputs, place: "hosted" | MachineSummary) => {
		const connections = connectionsOf(given, [], profiles);
		const onMachine = place !== "hosted";
		if (harness === "windlass")
			return (
				windlassRefusal(windlassCredentials(connections, onMachine, true), windlassDefault(given, onMachine)) === null
			);
		return availability({
			agent: harness,
			role: "quick",
			place: place === "hosted" ? { kind: "hosted", profiles } : { kind: "machine", machine: place },
			credentials: place === "hosted" ? credentialsOf(connections.credentials) : { keys: [] },
		}).ok;
	};
	const paying = (cell: { state: string }) => ["plan", "key", "machine"].includes(cell.state);

	it.each(accounts)("agree on what each agent runs on with %s", (_, given, machines) => {
		for (const harness of HARNESS_DISPLAY_ORDER) {
			expect([harness, paying(hostedCell(harness, given))]).toEqual([harness, serverPays(harness, given, "hosted")]);
			for (const machine of machines)
				expect([harness, paying(machineCell(harness, machine, given))]).toEqual([
					harness,
					serverPays(harness, given, machine),
				]);
		}
		// Each connected row runs an agent on Hosted only where the server would pay for it with nothing else connected.
		for (const row of credentialRows(given, null, machines)) {
			if (row.state !== "on") continue;
			const alone =
				row.kind === "key"
					? inputs({ keys: given.keys.filter(one => one.provider === row.provider) })
					: { ...given, keys: [] };
			for (const harness of row.runs)
				expect([row.id, harness, serverPays(harness, alone, "hosted")]).toEqual([row.id, harness, true]);
		}
		// The run line's payer is the server's: Windlass's default at the place the default runs.
		const chosen = connectedDefault(connectionsOf(given, machines, profiles));
		const machine = chosen.place ? machines.find(one => one.machineId === chosen.place?.machine) : undefined;
		const model = chosen.harness === "windlass" ? windlassDefault(given, machine !== undefined) : null;
		const run = runPayer(chosen.harness, model ?? null, machine ?? "hosted", given);
		expect(run.paid?.paying).toBe(serverPays(chosen.harness, given, machine ?? "hosted"));
	});
});
