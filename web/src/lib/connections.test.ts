/**
 * What pays for each agent at each place, and the Connections page's rows: each plan and key and what it is used
 * for, the row an agent's link lands on, the line saying what runs work, and the plans whose limit has a choice.
 */
import type { MachineSummary, ModelPlanStatus, ModelProviderStatus } from "@contract";
import { describe, expect, it } from "vitest";
import {
	anyAgentConnected,
	cellId,
	connectAction,
	type ConnectionInputs,
	connectionsTarget,
	credentialRowFor,
	credentialRows,
	hostedCell,
	limitRows,
	machineCell,
	paidByWords,
	planBadge,
	runLine,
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

describe("a hosted cell", () => {
	it("is not connected and leads to the agent's plan, or to its key where plans are off", () => {
		expect(hostedCell("claude", inputs())).toEqual({
			id: "claude-hosted",
			state: "none",
			label: "Not connected",
			detail: null,
			action: { kind: "plan", provider: "anthropic" },
		});
		const off = inputs({ plans: { allowed: false, plans: [] } });
		expect(hostedCell("claude", off).action).toEqual({ kind: "key", provider: "anthropic" });
		expect(hostedCell("codex", off).action).toEqual({ kind: "key", provider: "openai" });
		expect(hostedCell("opencode", inputs()).action?.kind).toBe("key");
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
		const planOnlyNoPlan = inputs({
			keys: [key("anthropic")],
			payWith: [{ harness: "claude", payWith: "plan", whenLimited: null, updatedAt: 1 }],
		});
		expect(hostedCell("claude", planOnlyNoPlan).state).not.toBe("key");
	});

	it("ignores a plan the account may not use, and says the key pays", () => {
		const off = inputs({ keys: [key("anthropic")], plans: { allowed: false, plans: [plan("anthropic")] } });
		expect(hostedCell("claude", off)).toMatchObject({ state: "key", label: "Anthropic key", detail: "…4f2a" });
	});

	it("says a key whose check failed, and offers to replace it", () => {
		expect(hostedCell("codex", inputs({ keys: [key("openai", false)] }))).toMatchObject({
			state: "bad",
			label: "Key check failed",
			action: { kind: "key", provider: "openai" },
		});
	});

	it("runs Windlass on the ChatGPT sign-in, or on any key", () => {
		expect(hostedCell("windlass", inputs({ chatgpt: true }))).toMatchObject({ state: "plan", label: "ChatGPT plan" });
		expect(hostedCell("windlass", inputs({ keys: [key("google")] }))).toMatchObject({
			state: "key",
			detail: "Gemini",
		});
		expect(hostedCell("windlass", inputs()).action).toEqual({ kind: "plan", provider: "openai" });
		expect(connectAction("windlass", inputs({ canConnectChatgpt: false }))).toEqual({
			kind: "key",
			provider: "openai",
		});
	});
});

const machine = (harnesses: NonNullable<MachineSummary["harnesses"]>): MachineSummary =>
	({ machineId: "m_mac", name: "mac", harnesses }) as MachineSummary;

describe("a machine's cell", () => {
	const hosted = hostedCell("windlass", inputs({ chatgpt: true }));

	it("follows Hosted for Windlass, and says when the agent is not there", () => {
		expect(machineCell("windlass", machine([]), hosted)).toMatchObject({
			id: "windlass-m_mac",
			state: "plan",
			detail: "Same as Hosted",
			action: null,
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
			label: "Sign in needed",
		});
		expect(
			machineCell("claude", machine([{ ...entry, signIn: "unknown", signInReason: "timed out" }]), hosted),
		).toMatchObject({ state: "unknown", detail: "timed out" });
	});

	it("follows Pay with as Hosted for an agent with no login of its own on the machine; a login kept there wins", () => {
		const claudeHosted = hostedCell("claude", inputs({ plans: { allowed: true, plans: [plan("anthropic")] } }));
		const entry = { id: "claude" as const, adapter: "a", image: "i" };
		for (const signIn of ["token", "none"] as const)
			expect(machineCell("claude", machine([{ ...entry, signIn, paysWith: true }]), claudeHosted)).toMatchObject({
				id: "claude-m_mac",
				state: claudeHosted.state,
				label: claudeHosted.label,
				detail: "Same as Hosted",
				action: null,
				followsHosted: true,
				// The other way: a login kept on this machine only.
				ownLogin: { state: "offered", machineId: "m_mac" },
			});
		// A Claude login kept on the machine wins there, and the cell offers the way back.
		expect(machineCell("claude", machine([{ ...entry, signIn: "token" }]), claudeHosted)).toEqual({
			id: "claude-m_mac",
			state: "machine",
			label: "This machine's own login",
			detail: "Stays on this machine",
			action: null,
			ownLogin: { state: "kept", machineId: "m_mac" },
		});
		// Codex keeps no login on a machine: nothing to offer.
		const codexHosted = hostedCell("codex", inputs());
		expect(
			machineCell("codex", machine([{ ...entry, id: "codex", signIn: "none", paysWith: true }]), codexHosted).ownLogin,
		).toBeUndefined();
		// No plan pays for OpenCode: its machine logins, as before.
		expect(
			machineCell("opencode", machine([{ ...entry, id: "opencode", signIn: "none" }]), claudeHosted),
		).toMatchObject({ state: "none", label: "Sign in needed" });
	});
});

it("counts any plan, key, ChatGPT sign-in or signed-in machine agent as an agent connected", () => {
	expect(anyAgentConnected(inputs(), [])).toBe(false);
	expect(anyAgentConnected(inputs({ chatgpt: true }), [])).toBe(true);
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

	it("asks to reconnect a plan its provider refused twice", () => {
		const invalid = plan("anthropic", { health: "invalid" });
		const cell = hostedCell("claude", inputs({ plans: { allowed: true, plans: [invalid] } }), now);
		expect(cell).toMatchObject({
			state: "plan",
			badge: { tone: "bad", text: "Stopped working" },
			action: { kind: "plan", provider: "anthropic", reconnect: true },
		});
		const chatgpt = hostedCell(
			"windlass",
			inputs({ chatgpt: true, plans: { allowed: true, plans: [plan("openai", { health: "invalid" })] } }),
			now,
		);
		expect(chatgpt.action).toEqual({ kind: "plan", provider: "openai", reconnect: true });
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

	it("names the agent connectedDefault picks for each connection, and quietly the others it could run", () => {
		const chatgpt = credentialRows(
			inputs({ chatgpt: true, plans: { allowed: true, plans: [plan("openai", { models: ["a", "b"] })] } }),
		)[0]!;
		expect(chatgpt).toMatchObject({
			id: "plan-openai",
			state: "on",
			usedBy: "windlass",
			alsoRuns: ["codex"],
			models: 2,
		});
		expect(usedByWords(chatgpt)).toEqual({ used: "Used by Windlass · 2 models", also: "Also runs Codex" });
		// Where plans are off the sign-in still runs Windlass, and nothing else.
		const offPlans = credentialRows(inputs({ chatgpt: true, plans: { allowed: false, plans: [] } }))[0]!;
		expect(offPlans).toMatchObject({ usedBy: "windlass", alsoRuns: [] });

		const claude = credentialRows(inputs({ plans: { allowed: true, plans: [plan("anthropic")] } }))[0]!;
		expect(claude).toMatchObject({ id: "plan-anthropic", usedBy: "claude", alsoRuns: [] });
		expect(usedByWords(claude)).toEqual({ used: "Used by Claude Code", also: null });

		const anthropic = credentialRows(inputs({ keys: [key("anthropic")] }))[0]!;
		expect(usedByWords(anthropic)).toEqual({
			used: "Used by Windlass · 1 model",
			also: "Also runs Claude Code, OpenCode",
		});
		const google = credentialRows(inputs({ keys: [key("google")] }))[0]!;
		expect(usedByWords(google)?.also).toBe("Also runs OpenCode");
		// A failed key or one not saved says nothing about use.
		expect(usedByWords(credentialRows(inputs({ keys: [key("google", false)] }))[0]!)).toBeNull();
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
});

describe("what runs your work", () => {
	const run = (
		agent: "windlass" | "claude" | "codex",
		modelId: string | null,
		model: string,
		place: string | null = null,
	) => ({
		agent,
		modelId,
		model,
		place,
	});

	it("names Windlass's payer from its model: the ChatGPT plan, or the key a qualified model runs on", () => {
		expect(runLine(run("windlass", "gpt-6.2-sol", "GPT-6.2 Sol"), inputs({ chatgpt: true }), null)).toBe(
			"Windlass on GPT-6.2 Sol, paid by your ChatGPT plan.",
		);
		expect(runLine(run("windlass", "anthropic/claude-sonnet-5-5", "Claude Sonnet 5.5"), inputs(), "your key")).toBe(
			"Windlass on Claude Sonnet 5.5, paid by your Anthropic key.",
		);
	});

	it("names another agent's payer as the run line does, and the place where it is not Hosted", () => {
		expect(runLine(run("claude", null, "its default model"), inputs(), "Claude plan")).toBe(
			"Claude Code on its default model, paid by your Claude plan.",
		);
		expect(runLine(run("codex", null, "GPT-6.1 Sol", "mac"), inputs(), "this machine's own login")).toBe(
			"Codex on GPT-6.1 Sol, on mac, paid by this machine's own login.",
		);
		expect(runLine(run("codex", null, "its default model"), inputs(), "nothing connected pays for it")).toBe(
			"Codex on its default model. Right now nothing connected pays for it.",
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
		expect(both.map(row => [row.provider, row.harness, row.choosable])).toEqual([
			["openai", "codex", true],
			["anthropic", "claude", false],
		]);
	});

	it("keeps the choice open where one was saved, so it can be undone without the key", () => {
		const saved = [{ ...choices[0]!, payWith: "key" as const }, choices[1]!];
		expect(limitRows(inputs({ plans: { allowed: true, plans: [plan("anthropic")] } }), saved)[0]?.choosable).toBe(true);
	});

	it("has nothing to choose for the ChatGPT sign-in where plans are off: only Windlass runs on it", () => {
		const rows = limitRows(
			inputs({ chatgpt: true, keys: [key("openai")], plans: { allowed: false, plans: [] } }),
			choices,
		);
		expect(rows).toMatchObject([{ provider: "openai", choosable: false }]);
	});
});
