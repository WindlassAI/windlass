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
import { chooseOption } from "../test/select";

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

const ada: AuthResult = {
	token: "mock:user:u_conn:ada@example.com",
	profile: { uid: "u_conn", email: "ada@example.com", demo: false },
};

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

function render(path: string) {
	history.replaceState(null, "", path);
	saveAuth("mock", ada);
	root = createRoot(host);
	act(() => root.render(createElement(AppProvider, { client, children: createElement(App) })));
}

const row = (id: string) => host.querySelector<HTMLElement>(`#${id}`);
const tag = (id: string) => row(id)?.querySelector(".provider-state, .conn-state")?.textContent ?? "";
const listIds = () => [...host.querySelectorAll<HTMLElement>(".conn-list > li")].map(li => li.id);
const section = (id: string) => host.querySelector<HTMLElement>(`#connections-${id}`);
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
	await client.user(ada).saveModelProvider({ provider: "anthropic", key: `sk-ant-api03-${"x".repeat(32)}` });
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
	expect(row("key-anthropic")?.querySelector(".conn-uses")?.textContent).toBe(
		"Used by Windlass · 1 modelAlso runs Claude Code, OpenCode",
	);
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
	await enterKey("sk-proj-abcdefghijklmnop1234");
	expect(document.querySelector("dialog")).toBeNull();
	expect(listIds()[0]).toBe("key-openai");
	expect(tag("key-openai")).toBe("Connected");
	expect(row("key-openai")?.textContent).toContain("…1234");
	expect(row("key-openai")?.textContent).toContain("Used by Windlass");
	expect(row("key-openai")?.textContent).toContain("Also runs Codex, OpenCode");
	expect(section("runs")?.textContent).toContain("paid by your OpenAI key");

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

it("chooses what pays at a plan's limit only where a plan and a key meet, and reads it back", async () => {
	localStorage.setItem("wlp.mock.plan.u_conn", "1");
	client = createMockClient({ pace: 0, machine: "none" });
	render("/connections");
	await settle();
	// The ChatGPT plan alone: nothing to choose, one sentence.
	const plain = host.querySelector<HTMLElement>("#pay-codex")!;
	expect(plain.textContent).toContain("No OpenAI key saved, so a limited plan waits for its reset.");
	expect(plain.querySelector("button")).toBeNull();
	expect(row("plan-openai")?.textContent).toContain("Used by Windlass · 2 models");
	expect(row("plan-openai")?.textContent).toContain("Also runs Codex");
	expect(section("runs")?.textContent).toContain("paid by your ChatGPT plan");

	await act(async () => button(row("key-openai"), "Add key")!.click());
	await enterKey("sk-proj-abcdefghijklmnop1234");
	const card = host.querySelector<HTMLElement>("#pay-codex")!;
	// Windlass, which the plan runs first, follows its own rule; the stored choice is Codex's.
	expect(card.textContent).toContain("Windlass's items wait and offer your key and its sessions ask you first");
	expect(card.textContent).toContain("When Codex runs: pay with");
	expect(card.textContent).toContain("items wait for the reset and sessions ask you first");
	const limited = card.querySelector<HTMLButtonElement>("#pay-codex-limited")!;
	expect(limited.disabled).toBe(false);
	await chooseOption(limited, "key");
	await settle();
	expect(card.textContent).toContain("items and sessions switch to your OpenAI key");
	await chooseOption(card.querySelector<HTMLButtonElement>("#pay-codex-with")!, "plan");
	await settle();
	expect(card.querySelector<HTMLButtonElement>("#pay-codex-limited")!.disabled).toBe(true);
	const saved = await client.user(ada).payWith();
	expect(saved[1]).toMatchObject({ harness: "codex", payWith: "plan", whenLimited: "key" });
	expect(saved[1]?.updatedAt).toEqual(expect.any(Number));

	// Read back on a new visit; the Claude plan is not connected, so it has no row here.
	act(() => root.unmount());
	render("/connections#pay-codex");
	await settle();
	expect(host.querySelector<HTMLElement>("#pay-codex-with")?.dataset.value).toBe("plan");
	expect(host.querySelector("#pay-claude")).toBeNull();
	await expect(
		client.user(ada).savePayWith({ harness: "opencode", payWith: "plan", whenLimited: null }),
	).rejects.toMatchObject({ reason: "bad_input" });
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
	expect(limited?.textContent).toMatch(/^Limited until \d\d:\d\d$/);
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
	await client.user(ada).saveModelProvider({ provider: "anthropic", key: `sk-ant-api03-${"x".repeat(32)}` });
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

it("tells a sign-in to do and a check that failed on a machine apart", async () => {
	const base = createMockClient({ pace: 0, machine: "claude-signed-out" });
	client = {
		...base,
		user: (a: AuthResult) => ({
			...base.user(a),
			machines: async () =>
				(await base.user(a).machines()).map(machine => ({
					...machine,
					harnesses: machine.harnesses?.flatMap(entry => [
						{ ...entry, id: "opencode" as const, signIn: "none" as const, paysWith: undefined },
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
	render("/connections");
	await settle();
	const [nas] = await client.user(ada).machines();
	expect(tag(`opencode-${nas!.machineId}`)).toBe("Sign in needed");
	expect(row(`opencode-${nas!.machineId}`)?.querySelector('a[href="/machines"]')?.textContent).toBe("Open Machines");
	expect(tag(`codex-${nas!.machineId}`)).toBe("Couldn't check");
	expect(row(`codex-${nas!.machineId}`)?.textContent).toContain("timed out");
	expect(row(`claude-${nas!.machineId}`)?.closest(".conn-machine-absent")).not.toBeNull();
});

it("a machine's own Claude login: kept and stays there, with the way back; then the two ways and the command", async () => {
	client = createMockClient({ pace: 0, machine: "sources" });
	render(`/connections`);
	await settle();
	const [mac] = await client.user(ada).machines();
	const id = `claude-${mac!.machineId}`;
	expect(tag(id)).toBe("This machine's own login");
	expect(row(id)?.textContent).toContain("Stays on this machine");
	await act(async () => button(row(id), "Switch back to your plan")!.click());
	await settle(60);
	// Nothing on Windlass pays for Claude Code: the machine says it pays as Hosted, quietly, not that it is missing.
	expect(tag(id)).toBe("Same as Hosted");
	const options = [...(row(id)?.querySelectorAll<HTMLLabelElement>(".conn-own-option") ?? [])];
	expect(options.map(option => option.textContent)).toEqual([
		"Your Claude plan, from Windlass",
		"This machine's own login — it never leaves this machine",
	]);
	expect(options[0]!.querySelector("input")!.checked).toBe(true);
	expect(row(id)?.querySelector("pre")).toBeNull();
	await act(async () => options[1]!.querySelector("input")!.click());
	expect(row(id)?.querySelector("pre")?.textContent).toBe("npx @windlassai/cli connect claude --this-machine");
	expect(row(id)?.textContent).toContain("Waiting for the machine to report the login");
});
