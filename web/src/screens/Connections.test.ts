// @vitest-environment jsdom
/**
 * The Connections page: the plans and keys as the mock has them, connected first and each saying what it is used for;
 * the row a link names, an agent's Hosted link landing on its plan or key; what runs work; each machine's agents; the
 * limit choices saved and read back where a plan and a key meet; and Settings' pointer here.
 */
import type { AuthResult } from "@contract";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockClient, type MockClient } from "../api/mock";
import { App } from "../App";
import { saveAuth } from "../lib/authStore";
import { AppProvider } from "../state/app";
import { chooseOption, optionsOf } from "../test/select";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 30_000 });
HTMLDialogElement.prototype.showModal ??= function () {
	this.open = true;
};
HTMLDialogElement.prototype.close ??= function () {
	this.open = false;
};
Element.prototype.scrollIntoView ??= () => {};
window.scrollTo = () => {};
window.matchMedia ??= ((query: string) => ({
	matches: false,
	media: query,
	onchange: null,
	addEventListener() {},
	removeEventListener() {},
	addListener() {},
	removeListener() {},
	dispatchEvent: () => false,
})) as typeof window.matchMedia;

/** Keys in the shape each provider's check takes, built rather than written out so no key-shaped literal is in the source. */
const anthropicKey = (last = "xxxx") => ["sk", "ant", "api03", "x".repeat(28) + last].join("-");
const openaiKey = (last: string) => ["sk", "proj", "abcdefghijklmnop" + last].join("-");

const ada: AuthResult = {
	token: "mock:user:u_conn:ada@example.com",
	profile: { uid: "u_conn", email: "ada@example.com", demo: false },
};
const demo: AuthResult = { token: "mock:demo:u_demo:", profile: { uid: "u_demo", email: null, demo: true } };
const claudePlan = {
	provider: "anthropic" as const,
	account: "ada@example.com · Max",
	addedAt: 1,
	checkedAt: 1,
	ok: true,
	health: "ok" as const,
	limitedUntil: null,
	resetKnown: false,
	windows: [],
	healthAt: null,
};

/** The mock with a Claude plan connected (the mock connects one only through its command's code). */
function withClaudePlan(base: MockClient): MockClient {
	return {
		...base,
		user: (a: AuthResult) => ({
			...base.user(a),
			modelPlans: async () => {
				const found = await base.user(a).modelPlans();
				return { ...found, plans: [...found.plans, claudePlan] };
			},
		}),
	} as MockClient;
}

let host: HTMLElement;
let root: Root;
let client: MockClient;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	sessionStorage.clear();
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	client.dispose();
	saveAuth("mock", null);
	localStorage.clear();
});

async function settle(steps = 14): Promise<void> {
	for (let step = 0; step < steps; step++)
		await act(async () => void (await new Promise(resolve => setTimeout(resolve, 2))));
}

function render(path: string, who: AuthResult = ada) {
	history.replaceState(null, "", path);
	saveAuth("mock", who);
	root = createRoot(host);
	act(() => root.render(createElement(AppProvider, { client, children: createElement(App) })));
}

const row = (id: string) => host.querySelector<HTMLElement>(`#${id}`);
const tag = (id: string) => row(id)?.querySelector(".provider-state, .conn-state")?.textContent ?? "";
const listIds = () => [...host.querySelectorAll<HTMLElement>(".conn-list > li")].map(li => li.id);
const section = (id: string) => host.querySelector<HTMLElement>(`#connections-${id}`);
const runLine = () => section("runs")?.querySelector(".conn-runs-line")?.textContent ?? "";
const uses = (id: string) => [...(row(id)?.querySelectorAll(".conn-uses > span") ?? [])].map(one => one.textContent);
const button = (scope: ParentNode | null, label: string) =>
	[...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(b => b.textContent?.startsWith(label));

async function enterKey(key: string) {
	const input = document.querySelector<HTMLInputElement>("dialog input")!;
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, key);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
	await act(async () => button(document.querySelector("dialog"), "Save key")!.click());
	await settle();
}

it("lists what is connected first, says what it is used for, and lands an agent's link on the row that would pay", async () => {
	client = createMockClient({ pace: 0, machine: "none" });
	await client.user(ada).saveModelProvider({ provider: "anthropic", key: anthropicKey() });
	render("/connections#codex-hosted");
	await settle();
	expect(listIds()).toEqual([
		"key-anthropic",
		"plan-openai",
		"plan-anthropic",
		"key-openai",
		"key-google",
		"key-openrouter",
	]);
	expect(tag("key-anthropic")).toBe("Connected");
	expect(uses("key-anthropic")).toEqual([
		"Used by Windlass",
		"Also runs Claude Code and OpenCode",
		"1 model on this key",
	]);
	// Nothing else reads as missing: the rest are plain actions, with no state of their own.
	expect(section("yours")?.textContent).not.toMatch(/not connected|no key/i);
	expect(tag("plan-anthropic")).toBe("");
	expect(button(row("key-openai"), "Add key")).toBeDefined();
	expect(button(row("plan-anthropic"), "Connect")).toBeDefined();
	// Codex has nothing that pays for it: its link lands on the ChatGPT plan, the one to connect for it.
	expect(row("plan-openai")?.getAttribute("aria-current")).toBe("true");
	expect(row("plan-openai")?.className).toContain("conn-target");
	expect(section("runs")?.textContent).toContain("Windlass on");
	expect(section("runs")?.textContent).toContain("Picked from what you connected.");
	expect(section("runs")?.querySelector('a[href="/settings#settings-models"]')).not.toBeNull();
	// A key alone has no plan limit to choose for; no machines, no machine section.
	expect(section("pay")).toBeNull();
	expect(section("machines")).toBeNull();
	expect(document.title).toBe("Connections · Windlass");
	expect(host.querySelector('.topbar-tab[aria-current="page"]')?.textContent).toBe("Connections");

	// An agent that a connection pays for lands on that connection.
	act(() => root.unmount());
	render("/connections#claude-hosted");
	await settle();
	expect(row("key-anthropic")?.getAttribute("aria-current")).toBe("true");
});

it("adds a key from its row, which moves up and says what it is for; a plan's row shows its connect command", async () => {
	client = createMockClient({ pace: 0, machine: "none" });
	render("/connections");
	await settle();
	expect(section("runs")?.textContent).toContain("Connect a plan or add a key above");
	await act(async () => button(row("key-openai"), "Add key")!.click());
	await enterKey(openaiKey("1234"));
	expect(document.querySelector("dialog")).toBeNull();
	expect(listIds()[0]).toBe("key-openai");
	expect(tag("key-openai")).toBe("Connected");
	expect(row("key-openai")?.textContent).toContain("…1234");
	expect(uses("key-openai")).toEqual(["Used by Windlass", "Also runs Codex and OpenCode", "1 model on this key"]);
	expect(runLine()).toMatch(/^Windlass on .+, paid by your OpenAI key\.$/);

	await act(async () => button(row("plan-anthropic"), "Connect")!.click());
	await settle();
	expect(row("plan-anthropic")?.querySelector(".plan-connect pre")?.textContent).toBe(
		"npx @windlassai/cli connect claude",
	);
});

it("shows a key whose check failed as such, and says what runs is not paid for", async () => {
	const base = createMockClient({ pace: 0, machine: "none" });
	await base.user(ada).saveModelProvider({ provider: "google", key: `AIza${"x".repeat(35)}` });
	client = {
		...base,
		user: (a: AuthResult) => ({
			...base.user(a),
			modelProviders: async () => (await base.user(a).modelProviders()).map(one => ({ ...one, ok: false })),
		}),
	} as MockClient;
	render("/connections#windlass-hosted");
	await settle();
	expect(listIds()[0]).toBe("key-google");
	expect(tag("key-google")).toBe("Check failed");
	expect(row("key-google")?.textContent).toContain("The last check failed.");
	expect(row("key-google")?.querySelector(".conn-uses")).toBeNull();
	// Windlass's link lands on the failed key, the one to replace.
	expect(row("key-google")?.getAttribute("aria-current")).toBe("true");
	expect(section("runs")?.textContent).toContain("Connect a plan or add a key above");
});

it("says a lone plan's limit in its own row, and chooses what pays only where a plan and a key meet", async () => {
	localStorage.setItem("wlp.mock.plan.u_conn", "1");
	client = createMockClient({ pace: 0, machine: "none" });
	render("/connections#pay-codex");
	await settle();
	// The ChatGPT plan alone: no limit section and no key asked for; one neutral line in the plan's row, which the
	// limit link lands on.
	expect(section("pay")).toBeNull();
	expect(row("plan-openai")?.querySelector(".conn-limit-note")?.textContent).toBe(
		"At its limit, items wait for the reset and a session's prompt is turned away until then.",
	);
	expect(row("plan-openai")?.getAttribute("aria-current")).toBe("true");
	expect(host.textContent).not.toMatch(/no openai key/i);
	expect(uses("plan-openai")).toEqual(["Used by Windlass", "Also runs Codex", "3 models on this plan"]);
	expect(
		[...(row("plan-openai")?.querySelectorAll(".conn-row-meta > span") ?? [])].map(part => part.textContent),
	).toEqual(["Connected as ada@example.com", "Plus"]);
	expect(runLine()).toMatch(/^Windlass on .+, paid by your ChatGPT plan\.$/);

	await act(async () => button(row("key-openai"), "Add key")!.click());
	await enterKey(openaiKey("1234"));
	const card = host.querySelector<HTMLElement>("#pay-codex")!;
	// Each agent on the plan has its own choice. The key stands in for Windlass only on a model it offers, and this
	// one offers none of the plan's: Windlass has nothing to choose, and the plan's row says what its limit does.
	expect(host.querySelector("#pay-windlass")).toBeNull();
	expect(row("plan-openai")?.querySelector(".conn-limit-note")?.textContent).toBe(
		"When Windlass runs, at its limit, items wait for the reset and a session's prompt is turned away until then.",
	);
	// The row is led by its agent, under its plan's heading; the labels name no agent.
	expect(card.querySelector(".conn-pay-agent")?.textContent).toBe("Codex");
	expect(card.getAttribute("aria-label")).toBe("Codex");
	expect(card.closest(".conn-pay-plan")?.querySelector(".conn-pay-head")?.textContent).toMatch(
		/^ChatGPT plan.*ada@example\.com.*OpenAI key …1234$/,
	);
	expect(card.querySelector("label[for='pay-codex-with']")?.textContent).toBe("Pay with");
	const meaning = () => card.querySelector(".conn-pay-meaning")?.textContent;
	// What Codex does once its plan stops working is said too: with nothing saved, it stops and tells you.
	expect(meaning()).toBe(
		"At the plan's limit, items wait and offer your key and sessions ask you first. If the plan stops working, Codex stops and tells you.",
	);
	// Nothing saved yet: the select marks its value as the default.
	expect(card.querySelector<HTMLElement>("#pay-codex-with")?.dataset.value).toBe("default");
	expect(card.querySelector("#pay-codex-with")?.textContent).toBe("Plan first, then key (default)");
	const limited = card.querySelector<HTMLButtonElement>("#pay-codex-limited")!;
	expect(limited.disabled).toBe(false);
	await chooseOption(limited, "key");
	await settle();
	// The default saved with "Use my key": the key pays at the limit, never in place of a plan that stopped.
	expect(meaning()).toBe(
		"At the plan's limit, items and sessions switch to your OpenAI key. If the plan stops working, Codex stops and tells you.",
	);
	// Saved now, and still the default: marked as one, listed once.
	expect(card.querySelector<HTMLElement>("#pay-codex-with")?.dataset.value).toBe("default");
	expect(card.querySelector("#pay-codex-with")?.textContent).toBe("Plan first, then key (default)");
	expect((await client.user(ada).payWith()).find(one => one.harness === "codex")).toMatchObject({
		payWith: "plan-then-key",
		whenLimited: "key",
	});
	await chooseOption(card.querySelector<HTMLButtonElement>("#pay-codex-with")!, "plan");
	await settle();
	// Plan only: the limit choice no longer applies, but the one saved can still go back to the default.
	expect(card.querySelector<HTMLButtonElement>("#pay-codex-limited")!.disabled).toBe(false);
	const saved = (await client.user(ada).payWith()).find(one => one.harness === "codex");
	expect(saved).toMatchObject({ harness: "codex", payWith: "plan", whenLimited: "key" });
	expect(saved?.updatedAt).toEqual(expect.any(Number));

	// Read back on a new visit, the card marked as the others are; the Claude plan is not connected, so no card.
	act(() => root.unmount());
	render("/connections#pay-codex");
	await settle();
	expect(host.querySelector<HTMLElement>("#pay-codex-with")?.dataset.value).toBe("plan");
	expect(host.querySelector("#pay-codex")?.className).toContain("conn-target");
	expect(host.querySelector("#pay-claude")).toBeNull();
	await expect(
		client.user(ada).savePayWith({ harness: "opencode", payWith: "plan", whenLimited: null }),
	).rejects.toMatchObject({ reason: "bad_input" });
});

it("gives Windlass the Pay with row the other agents have, each row led by its agent under its plan's heading", async () => {
	client = createMockClient({ pace: 0, machine: "none", chatgpt: true, keys: "openai" });
	render("/connections#pay-windlass");
	await settle();
	const card = () => host.querySelector<HTMLElement>("#pay-windlass")!;
	const payWith = () => host.querySelector<HTMLButtonElement>("#pay-windlass-with")!;
	const meaning = () => card().querySelector(".conn-pay-meaning")?.textContent;
	// No choice saved: the plan first, the key as the fallback at the plan's limit.
	expect(card().querySelector(".conn-pay-agent")?.textContent).toBe("Windlass");
	expect(card().querySelector("label[for='pay-windlass-with']")?.textContent).toBe("Pay with");
	// With nothing saved its key pays only at the limit: once the plan stops working Windlass stops, and says so.
	expect(payWith().dataset.value).toBe("default");
	expect(payWith().textContent).toBe("Plan first, then key (default)");
	expect(meaning()).toBe(
		"At the plan's limit, items wait and offer your key and sessions ask you first. If the plan stops working, Windlass stops and tells you.",
	);
	// The default is listed once: no second "Plan first, then key" beside it (decided by the owner, 2026-12-01).
	expect((await optionsOf(payWith())).map(one => one.dataset.value)).toEqual(["default", "plan", "key"]);
	// Under "Plan first", one tickbox, off by default: whether the key pays if the plan stops.
	const box = () => card().querySelector<HTMLInputElement>(".conn-pay-stops input[type='checkbox']");
	expect(card().querySelector(".conn-pay-stops")?.textContent).toBe("If the plan stops, let my key pay");
	expect(box()?.checked).toBe(false);
	// Codex, on the same plan, keeps a card and a choice of its own.
	expect(host.querySelector<HTMLElement>("#pay-codex-with")?.dataset.value).toBe("default");
	await chooseOption(payWith(), "key");
	await settle();
	expect(box()).toBeNull();
	expect(meaning()).toBe("Only your OpenAI key pays. The plan is never used, so its limit changes nothing.");
	expect(runLine()).toMatch(/^Windlass on .+, paid by your OpenAI key\.$/);
	expect(host.querySelector<HTMLElement>("#pay-codex-with")?.dataset.value).toBe("default");
	await chooseOption(payWith(), "plan");
	await settle();
	expect(box()).toBeNull();
	expect(meaning()).toBe(
		"Only the plan pays. At its limit, items wait for the reset and a session's prompt is turned away until then. If the plan stops working, Windlass stops and tells you.",
	);
	expect(runLine()).toMatch(/^Windlass on .+, paid by your ChatGPT plan\.$/);
	// The default chosen again saves "Plan first, then key": the same as nothing saved, still listed once.
	await chooseOption(payWith(), "default");
	await settle();
	expect(payWith().dataset.value).toBe("default");
	expect(payWith().textContent).toBe("Plan first, then key (default)");
	expect((await client.user(ada).payWith()).find(one => one.harness === "windlass")?.payWith).toBe("plan-then-key");
	expect(meaning()).toBe(
		"At the plan's limit, items wait and offer your key and sessions ask you first. If the plan stops working, Windlass stops and tells you.",
	);
	expect(box()?.checked).toBe(false);
	// Ticked: saved with the choice, and the only way the key pays once the plan stops working. The limit rule stays.
	await act(async () => box()!.click());
	await settle();
	expect(box()?.checked).toBe(true);
	expect(await client.user(ada).payWith()).toContainEqual(
		expect.objectContaining({ harness: "windlass", payWith: "plan-then-key", keyIfStopped: true, whenLimited: null }),
	);
	expect(payWith().textContent).toBe("Plan first, then key (default)");
	expect(meaning()).toBe(
		"At the plan's limit, items wait and offer your key and sessions ask you first. If the plan stops working, your OpenAI key pays.",
	);
	expect(runLine()).toMatch(/^Windlass on .+, paid by your ChatGPT plan\.$/);

	// Three agents on two plans: each plan is named once, with its account and key, and each row by its agent.
	act(() => root.unmount());
	client = createMockClient({ pace: 0, machine: "none", chatgpt: true, keys: true, claudePlan: true });
	render("/connections");
	await settle();
	const plans = [...host.querySelectorAll<HTMLElement>("#connections-pay .conn-pay-plan")];
	expect(plans.map(plan => plan.querySelector(".conn-pay-head .conn-limit-name")?.textContent)).toEqual([
		"ChatGPT plan",
		"Claude plan",
	]);
	expect(plans.map(plan => [...plan.querySelectorAll(".conn-pay-agent")].map(name => name.textContent))).toEqual([
		["Windlass", "Codex"],
		["Claude Code"],
	]);
	expect(plans[0]?.querySelectorAll(".conn-pay-head .conn-pay-what")).toHaveLength(1);
	expect(plans[0]?.querySelector(".conn-pay-head .conn-pay-what")?.textContent).toMatch(/Plus.*OpenAI key …/);
	expect(plans[0]?.querySelectorAll(".conn-pay .conn-pay-what")).toHaveLength(0);
});

it("pays as the saved Pay with choice says: a Claude plan and a key, key only, Claude Code chosen", async () => {
	const base = createMockClient({ pace: 0, machine: "sources" });
	await base.user(ada).saveModelProvider({ provider: "anthropic", key: anthropicKey("9f3e") });
	await base.user(ada).saveAccountDefaults({ harness: "claude" });
	await base.user(ada).savePayWith({ harness: "claude", payWith: "key", whenLimited: null });
	client = withClaudePlan(base);
	render("/connections");
	await settle();
	expect(runLine()).toBe("Claude Code on its default model, paid by your Anthropic key.");
	expect(section("runs")?.textContent).toContain("You chose this agent.");
	// The key pays, so the key is what Claude Code uses; the plan, which key only rules out, claims nothing.
	expect(uses("key-anthropic")).toEqual([
		"Used by Claude Code",
		"Also runs Windlass and OpenCode",
		"1 model on this key",
	]);
	// The plan pays for nothing: it says why plainly, links to the choice, and is not shown as a working connection.
	// The statement and its control read together: the link goes to the plan's card under Pay with.
	expect(uses("plan-anthropic")).toEqual(["Claude Code is set to pay with your key only. Change it under Pay with"]);
	expect(row("plan-anthropic")?.querySelector(".conn-uses a")?.getAttribute("href")).toBe("#pay-claude");
	expect(tag("plan-anthropic")).toBe("Not in use");
	// A machine's Claude Code that pays as Hosted says the key, not the plan.
	const [mac] = await client.user(ada).machines();
	await act(async () => button(row(`claude-${mac!.machineId}`), "Switch back to your key")!.click());
	await settle(60);
	const claude = row(`claude-${mac!.machineId}`);
	expect(claude?.querySelector(".conn-state")?.textContent).toBe("Same as Hosted");
	expect(claude?.querySelector(".conn-detail")?.textContent).toBe("Anthropic key");
	expect(claude?.querySelector(".conn-own-option")?.textContent).toBe("Your Anthropic key, from Windlass");
	// The saved choice is not the default, so the card stays to undo it.
	expect(host.querySelector("#pay-claude-with")?.getAttribute("data-value")).toBe("key");
	expect(host.querySelector("#pay-claude .conn-pay-meaning")?.textContent).toBe(
		"Only your Anthropic key pays. The plan is never used, so its limit changes nothing.",
	);
});

it("keeps a saved Plan only in view once the plan is gone, says nothing pays, and lands Claude Code's link on it", async () => {
	const base = createMockClient({ pace: 0, machine: "none" });
	await base.user(ada).saveModelProvider({ provider: "anthropic", key: anthropicKey("9f3e") });
	await base.user(ada).saveAccountDefaults({ harness: "claude" });
	await base.user(ada).savePayWith({ harness: "claude", payWith: "plan", whenLimited: null });
	client = base;
	render("/connections#claude-hosted");
	await settle();
	expect(runLine()).toBe(
		"Nothing pays for Claude Code on its default model yet. Its Pay with choice leaves nothing to pay with: see its row above.",
	);
	// The key does not claim Claude Code, which its saved choice rules out; with no plan connected there is no card,
	// so the key's row says it in full and lets the key pay again.
	expect(uses("key-anthropic")).toEqual([
		"Runs Windlass and OpenCode",
		"Claude Code is set to pay with your plan only, and no Claude plan can pay. Connect it, or change what pays for it here. Let your key pay for Claude Code too",
		"1 model on this key",
	]);
	expect(host.querySelector("#pay-claude")).toBeNull();
	expect(row("key-anthropic")?.className).toContain("conn-target");
	await act(async () => button(row("key-anthropic"), "Let your key pay for Claude Code too")!.click());
	await settle();
	expect(runLine()).toBe("Claude Code on its default model, paid by your Anthropic key.");
});

it("names the machine and its own login for an account with only a machine", async () => {
	client = createMockClient({ pace: 0, machine: "sources" });
	render("/connections");
	await settle();
	expect(runLine()).toBe("Claude Code on its default model, on mac-mini, paid by its own sign-in there.");
	expect(section("runs")?.textContent).not.toContain("nothing connected");
	expect(section("runs")?.textContent).toContain("Picked from what you connected.");
	// Nothing is connected on Windlass, and nothing reads as missing.
	expect(section("yours")?.textContent).not.toMatch(/not connected|no key/i);
	expect(section("pay")).toBeNull();
});

it("shows a demo account its keys only, with no plans and no limit section", async () => {
	client = createMockClient({ pace: 0, machine: "none" });
	render("/connections", demo);
	await settle();
	expect(listIds()).toEqual(["key-openai", "key-anthropic", "key-google", "key-openrouter"]);
	expect(section("runs")?.textContent).toContain("Connect a plan or add a key above");
	expect(section("pay")).toBeNull();
});

it("keeps the list after a failed reload, and says the reload failed", async () => {
	const base = createMockClient({ pace: 0, machine: "none" });
	let failing = false;
	client = {
		...base,
		user: (a: AuthResult) => ({
			...base.user(a),
			modelProviders: async () => {
				if (failing) throw new Error("The server did not answer.");
				return base.user(a).modelProviders();
			},
		}),
	} as MockClient;
	render("/connections");
	await settle();
	failing = true;
	await act(async () => button(row("key-openai"), "Add key")!.click());
	await enterKey(openaiKey("1234"));
	expect(section("yours")?.querySelector(".callout")?.textContent).toContain("The server did not answer.");
	expect(button(section("yours"), "Try again")).toBeDefined();
	expect(row("key-openai")).not.toBeNull();
	failing = false;
	await act(async () => button(section("yours")?.querySelector(".callout") ?? null, "Try again")!.click());
	await settle();
	expect(section("yours")?.querySelector(".callout")).toBeNull();
	expect(tag("key-openai")).toBe("Connected");
});

it("says what could not be read, section by section, and tells what runs only once it has all it needs", async () => {
	const base = createMockClient({ pace: 0, machine: "sources" });
	await base.user(ada).saveModelProvider({ provider: "openai", key: openaiKey("1234") });
	const fail = async () => {
		throw new Error("The server did not answer.");
	};
	/** The run line's problem: the read that failed, with Retry. */
	const problem = () => section("runs")?.querySelector<HTMLElement>("[role=alert]");
	const failing = (over: Record<string, unknown>) =>
		({ ...base, user: (a: AuthResult) => ({ ...base.user(a), ...over }) }) as unknown as MockClient;

	client = failing({ payWith: fail });
	render("/connections");
	await settle();
	expect(section("pay")?.textContent).toContain("What pays at a plan's limit could not be loaded");
	// Without the Pay with choices the line is not guessed from the defaults.
	expect(runLine()).toBe("");
	expect(problem()?.textContent).toContain("Your Pay with choices could not be read: The server did not answer.");
	expect(button(problem() ?? null, "Retry")).toBeDefined();

	act(() => root.unmount());
	client = failing({ machines: fail });
	render("/connections");
	await settle();
	// The machines are read twice, two seconds apart, before the read is said to have failed.
	for (let i = 0; i < 30 && !problem(); i++) await act(async () => void (await new Promise(r => setTimeout(r, 100))));
	// Without the machines the default place cannot be told: no line computed as if there were none.
	expect(runLine()).toBe("");
	expect(problem()?.textContent).toContain("Your machines could not be read");

	act(() => root.unmount());
	client = failing({ models: fail });
	render("/connections");
	await settle();
	expect(runLine()).toBe("");
	expect(problem()?.textContent).toContain("Your models could not be read: The server did not answer.");

	act(() => root.unmount());
	client = failing({ modelProviders: fail });
	render("/connections");
	await settle();
	expect(section("yours")?.textContent).toContain("Your connections could not be loaded");
	// Without the connections, what runs says why it cannot tell rather than loading for ever.
	expect(section("runs")?.querySelector('[aria-label="Loading what runs your work"]')).toBeNull();
	expect(problem()?.textContent).toContain("The server did not answer.");

	// The deployment's own information: what runs says why it cannot tell, rather than loading for ever.
	act(() => root.unmount());
	client = { ...base, info: fail } as MockClient;
	render("/connections");
	await settle();
	expect(problem()?.textContent).toContain("The server did not answer.");
});

it("leaves only the model defaults in Settings, with the way to Connections", async () => {
	client = createMockClient({ pace: 0, machine: "none" });
	render("/settings");
	await settle();
	expect(host.querySelector("#plan-openai")).toBeNull();
	expect(host.querySelector("#key-openai")).toBeNull();
	const moved = host.querySelector("#settings-models");
	expect(moved?.textContent).toContain("moved to Connections");
	expect(moved?.querySelector('a[href="/connections"]')).not.toBeNull();
});

it("badges a limited plan with its reset, and offers to reconnect one that stopped working", async () => {
	localStorage.setItem("wlp.mock.plan.u_conn", "1");
	client = createMockClient({ pace: 0, machine: "none", plans: "limited" });
	render("/connections");
	await settle();
	const limited = row("plan-openai")?.querySelector(".provider-state");
	// The reset is an hour away: after 23:00 that is tomorrow, and the badge then says the day as well.
	expect(limited?.textContent).toMatch(/^Limited until (\d{1,2} \w+, )?\d\d:\d\d$/);
	expect(limited?.className).toContain("ui-status-warn");

	act(() => root.unmount());
	client.dispose();
	client = createMockClient({ pace: 0, machine: "none", plans: "invalid" });
	render("/connections");
	await settle();
	expect(tag("plan-openai")).toBe("Stopped working");
	await act(async () => button(row("plan-openai"), "Reconnect")!.click());
	await settle();
	expect(row("plan-openai")?.querySelector(".plan-connect pre")?.textContent).toBe("npx @windlassai/cli connect codex");
});

it("shows each machine's agents: same as Hosted, its own sign-in, and what is not there", async () => {
	client = createMockClient({ pace: 0, machine: "sources" });
	await client.user(ada).saveModelProvider({ provider: "anthropic", key: anthropicKey() });
	render("/connections");
	await settle();
	const [mac, nas] = await client.user(ada).machines();
	const names = [...host.querySelectorAll(".conn-machine-name")].map(h => h.textContent);
	expect(names).toEqual(["mac-mini", "nas"]);
	expect(tag(`windlass-${mac!.machineId}`)).toBe("Same as Hosted");
	expect(row(`windlass-${mac!.machineId}`)?.textContent).toContain("Your keys");
	expect(tag(`opencode-${mac!.machineId}`)).toBe("Own sign-in");
	expect(row(`codex-${nas!.machineId}`)?.closest(".conn-machine-absent")?.textContent).toContain("not on this machine");
	expect(section("machines")?.textContent).not.toContain("Not connected");
});

it("tells an agent not signed in, a sign-in to do and a check that failed on a machine apart", async () => {
	const base = createMockClient({ pace: 0, machine: "claude-signed-out" });
	// The account's saved default, where the mock would refuse to save it: Claude Code on that machine.
	let chosen: string | null = null;
	client = {
		...base,
		user: (a: AuthResult) => ({
			...base.user(a),
			account: async () => {
				const settings = await base.user(a).account();
				return chosen
					? { ...settings, defaults: { ...settings.defaults, harness: "claude", place: { machine: chosen } } }
					: settings;
			},
			machines: async () =>
				(await base.user(a).machines()).map(machine => ({
					...machine,
					harnesses: machine.harnesses?.flatMap(entry => [
						{ ...entry, signIn: "none" as const, paysWith: undefined },
						{
							...entry,
							id: "codex" as const,
							signIn: "unknown" as const,
							signInReason: "timed out",
							paysWith: undefined,
						},
					]),
				})),
		}),
	} as MockClient;
	localStorage.setItem("wlp.mock.plan.u_conn", "1");
	render("/connections");
	await settle();
	const [nas] = await client.user(ada).machines();
	// Claude Code is not what runs: a quiet fact, nothing to do.
	expect(tag(`claude-${nas!.machineId}`)).toBe("Not signed in");
	expect(row(`claude-${nas!.machineId}`)?.querySelector('a[href="/machines"]')).toBeNull();
	expect(tag(`codex-${nas!.machineId}`)).toBe("Couldn't check");
	expect(row(`codex-${nas!.machineId}`)?.textContent).toContain("timed out");
	expect(row(`opencode-${nas!.machineId}`)?.closest(".conn-machine-absent")).not.toBeNull();

	// Chosen to run there, it asks for the sign-in.
	act(() => root.unmount());
	chosen = nas!.machineId;
	render("/connections");
	await settle();
	expect(tag(`claude-${nas!.machineId}`)).toBe("Sign in needed");
	expect(row(`claude-${nas!.machineId}`)?.querySelector('a[href="/machines"]')?.textContent).toBe("Open Machines");
});

it("a machine's own Claude login: kept and stays there, with the way back; then the two ways and the command", async () => {
	client = createMockClient({ pace: 0, machine: "sources" });
	render(`/connections`);
	await settle();
	const [mac] = await client.user(ada).machines();
	const id = `claude-${mac!.machineId}`;
	expect(tag(id)).toBe("This machine's own login");
	expect(row(id)?.textContent).toContain("Stays on this machine");
	// Nothing on Windlass pays for Claude Code: the way back names no plan the account does not have, and says what
	// pressing it leaves, as a plain consequence, not a warning.
	expect(row(id)?.textContent).not.toContain("plan");
	const consequence = row(id)?.querySelector(".conn-own .field-note");
	expect(consequence?.textContent).toBe("Stopping it leaves nothing to pay for Claude Code there.");
	expect(consequence?.className).not.toMatch(/tone-/);
	await act(async () => button(row(id), "Stop using this machine's login")!.click());
	await settle(60);
	// Nothing pays for it on Hosted either: the machine says so quietly, not that it is missing.
	expect(tag(id)).toBe("Nothing pays yet");
	expect(row(id)?.querySelector(".conn-state")?.className).not.toMatch(/warn|bad/);
	const options = [...(row(id)?.querySelectorAll<HTMLLabelElement>(".conn-own-option") ?? [])];
	expect(options.map(option => option.textContent)).toEqual([
		"What pays on Hosted",
		"This machine's own login — it never leaves this machine",
	]);
	expect(options[0]!.querySelector("input")!.checked).toBe(true);
	expect(row(id)?.querySelector("pre")).toBeNull();
	await act(async () => options[1]!.querySelector("input")!.click());
	expect(row(id)?.querySelector("pre")?.textContent).toBe("npx @windlassai/cli connect claude --this-machine");
	expect(row(id)?.textContent).toContain("Waiting for the machine to report the login");
});

it("a machine's own Codex login: kept with the way back, then offered beside the ChatGPT plan with its command", async () => {
	localStorage.setItem("wlp.mock.plan.u_conn", "1");
	client = createMockClient({ pace: 0, machine: "codex-login", chatgpt: true });
	render(`/connections`);
	await settle();
	const [nas] = await client.user(ada).machines();
	const id = `codex-${nas!.machineId}`;
	expect(tag(id)).toBe("This machine's own login");
	await act(async () => button(row(id), "Switch back to your plan")!.click());
	await settle(60);
	const options = [...(row(id)?.querySelectorAll<HTMLLabelElement>(".conn-own-option") ?? [])];
	expect(options.map(option => option.textContent)).toEqual([
		"Your ChatGPT plan, from Windlass",
		"This machine's own login — it never leaves this machine",
	]);
	await act(async () => options[1]!.querySelector("input")!.click());
	expect(row(id)?.querySelector("pre")?.textContent).toBe("npx @windlassai/cli connect codex --this-machine");
	expect(row(id)?.textContent).toContain("ChatGPT's device sign-in");
});

it("marks a machine agent that is not there when a link names it", async () => {
	client = createMockClient({ pace: 0, machine: "sources" });
	const [, nas] = await client.user(ada).machines();
	render(`/connections#codex-${nas!.machineId}`);
	await settle();
	expect(row(`codex-${nas!.machineId}`)?.className).toContain("conn-target");
});

it("says the ChatGPT plan pays only on the user's machines where plans are off, and what to do with no machine", async () => {
	localStorage.setItem("wlp.mock.plan.u_conn", "1");
	client = createMockClient({ pace: 0, machine: "none", plansOff: true });
	render("/connections");
	await settle();
	// It pays for nothing the account can run now (no machine): not shown as a working connection.
	expect(tag("plan-openai")).toBe("Not in use");
	expect(uses("plan-openai")).toEqual(["Pays only on your own machines", "3 models on this plan"]);
	expect(runLine()).toBe(
		"Nothing pays for Windlass on GPT-6.1 Sol yet. Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or add a key.",
	);
	expect(section("runs")?.textContent).not.toContain("nothing connected");
});

it("runs Windlass on the key's model where plans are off and a key is saved, as the server lists it on Hosted", async () => {
	localStorage.setItem("wlp.mock.plan.u_conn", "1");
	client = createMockClient({ pace: 0, machine: "none", plansOff: true, keys: true });
	for (const provider of ["openai", "google", "openrouter"] as const)
		await client.user(ada).removeModelProvider(provider);
	render("/connections");
	await settle();
	expect(uses("plan-openai")).toEqual(["Pays only on your own machines", "3 models on this plan"]);
	expect(uses("key-anthropic")[0]).toMatch(/^Used by Windlass/);
	expect(runLine()).toBe("Windlass on Claude Opus 5.5, paid by your Anthropic key.");
});

it("shows a Claude plan whose check Anthropic refused as connected but failed, and holds its key back", async () => {
	client = createMockClient({ pace: 0, machine: "none", claudePlanRefused: true });
	await client.user(ada).saveAccountDefaults({ harness: "claude" });
	render("/connections");
	await settle();
	expect(tag("plan-anthropic")).toBe("Check failed");
	expect(row("plan-anthropic")?.querySelector(".provider-state")?.className).toContain("ui-status-bad");
	expect(button(row("plan-anthropic"), "Check")).toBeDefined();
	expect(button(row("plan-anthropic"), "Reconnect")).toBeDefined();
	expect(uses("plan-anthropic")).toEqual([
		"Your Claude plan failed its last check, so it pays for nothing until a check passes. Check it again or reconnect it.",
	]);
	// A run line like any other, for the plan's agent; the full sentence is on the plan's row only.
	expect(runLine()).toBe(
		"Nothing pays for Claude Code on its default model yet. Your Claude plan failed its last check: see its row above.",
	);
	expect(section("runs")?.textContent).not.toContain("so it pays for nothing");
	expect(section("runs")?.textContent).not.toContain("Connect a plan");

	// With an Anthropic key, the key pays: the plan is not usable, so it is not the key's plan to back up.
	act(() => root.unmount());
	await client
		.user(ada)
		.saveModelProvider({ provider: "anthropic", key: ["sk", "ant", "api03", "x".repeat(32)].join("-") });
	render("/connections");
	await settle();
	// The plan is connected, so with no Pay with choice saved its key does not stand in: the run is refused, and the
	// line says to fix the plan (decided by the owner, 2026-12-01). The key runs only the agents with no plan held.
	expect(runLine()).toBe(
		"Nothing pays for Claude Code on its default model yet. Your Claude plan failed its last check, so it pays for nothing until a check passes. Check it again or reconnect it above.",
	);
	expect(uses("key-anthropic")).toEqual(["Runs Windlass and OpenCode", "1 model on this key"]);
});

it("shows a plan's badge on a machine's agent whose answer there differs from Hosted", async () => {
	localStorage.setItem("wlp.mock.plan.u_conn", "1");
	client = createMockClient({ pace: 0, machine: "sources", plansOff: true, plans: "invalid" });
	render("/connections");
	await settle();
	const [mac] = await client.user(ada).machines();
	const windlass = row(`windlass-${mac!.machineId}`);
	// Windlass on a machine runs on the plan whose check passed, as the server does there; its badge says how it stands.
	expect(windlass?.querySelector(".conn-state")?.textContent).toBe("ChatGPT plan");
	expect(windlass?.querySelector(".conn-badge")?.textContent).toBe("Stopped working");
});

it("shows no card for a plan that is not connected, whatever choice was saved for it", async () => {
	client = createMockClient({ pace: 0, machine: "none" });
	await client.user(ada).saveModelProvider({ provider: "anthropic", key: anthropicKey() });
	await client.user(ada).savePayWith({ harness: "claude", payWith: "plan-then-key", whenLimited: "key" });
	await client.user(ada).removeModelProvider("anthropic");
	render("/connections");
	await settle();
	expect(host.querySelector("#pay-claude")).toBeNull();
	expect(section("pay")).toBeNull();
});
