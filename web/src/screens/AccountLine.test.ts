// @vitest-environment jsdom
/**
 * The home screen's account line and the account menu's "Plans and keys" row: whether what the account connected runs
 * anything, as the server's default agent reads it, on the mock's seeded user.
 */
import type { AuthResult } from "@contract";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMockClient, type MockClient, type MockOptions } from "../api/mock";
import { App } from "../App";
import { saveAuth } from "../lib/authStore";
import { AppProvider } from "../state/app";
import { PROVIDERS_CHANGED } from "../state/hooks";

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
	token: "mock:user:u_ada:ada@example.com",
	profile: { uid: "u_ada", email: "ada@example.com", demo: false },
};

let host: HTMLElement;
let root: Root | null;
let client: MockClient;

beforeEach(() => {
	host = document.createElement("div");
	document.body.append(host);
	sessionStorage.clear();
	localStorage.clear();
	root = null;
});

afterEach(() => {
	if (root) act(() => root!.unmount());
	host.remove();
	client.dispose();
	saveAuth("mock", null);
	localStorage.clear();
});

async function settle(steps = 16): Promise<void> {
	for (let step = 0; step < steps; step++)
		await act(async () => void (await new Promise(resolve => setTimeout(resolve, 2))));
}

async function render(options: MockOptions) {
	client = createMockClient({ pace: 0, items: "none", ...options });
	history.replaceState(null, "", "/");
	saveAuth("mock", ada);
	root = createRoot(host);
	act(() => root!.render(createElement(AppProvider, { client, children: createElement(App) })));
	await settle();
}

const line = () => host.querySelector(".home-account")?.textContent ?? "";
const menuRow = () => document.querySelector(".menu-status")?.textContent ?? "";
const openMenu = () => act(() => host.querySelector<HTMLButtonElement>(".account-button")!.click());

it("says an agent is connected where only a machine's signed-in agent runs", async () => {
	await render({ machine: "online" });
	expect(line()).toContain("Agent connected");
});

it("says the connections could not be checked where the machines could not be read, never that nothing is connected", async () => {
	await render({ machine: "failed" });
	// The machines are read twice, two seconds apart, before the read is said to have failed.
	await act(async () => void (await new Promise(resolve => setTimeout(resolve, 2_100))));
	await settle();
	expect(line()).toContain("Your connections could not be checked");
	expect(line()).not.toContain("No plan or key connected");
});

it("says an agent is connected where Hosted runs, though the machines could not be read", async () => {
	localStorage.setItem("wlp.mock.plan.u_ada", "1");
	await render({ machine: "failed" });
	await act(async () => void (await new Promise(resolve => setTimeout(resolve, 2_100))));
	await settle();
	expect(line()).toContain("Agent connected");
});

it("says the last answer was not checked again where a read again does not answer in time", async () => {
	await render({ machine: "online" });
	expect(line()).toContain("Agent connected");
	act(() => root!.unmount());
	root = null;
	client.dispose();
	vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
	try {
		// Nothing pays on Hosted, and the machines are never answered: the answer hangs on them.
		await render({ machine: "loading" });
		expect(line()).toContain("Agent connected");
		expect(line()).not.toContain("not checked again");
		await act(async () => void vi.advanceTimersByTime(15_100));
		await settle();
	} finally {
		vi.useRealTimers();
	}
	expect(line()).toContain("Agent connected");
	expect(line()).toContain("not checked again");
});

it("says nothing is connected only where nothing is", async () => {
	await render({ machine: "none" });
	expect(line()).toContain("No plan or key connected");
});

it("says the ChatGPT plan is off where it is the only connection and plans are off", async () => {
	localStorage.setItem("wlp.mock.plan.u_ada", "1");
	await render({ machine: "none", plansOff: true });
	expect(line()).toContain("Your ChatGPT plan isn't enabled for hosted runs on this account.");
});

it("does not ask for a ChatGPT plan where a Claude plan is connected and plans are off", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
	try {
		await render({ machine: "none", plansOff: true });
		await client.user(ada).approvePlanConnect("KQ2M-8XF4", "anthropic");
		await act(async () => void vi.advanceTimersByTime(3_100));
		await act(async () => void window.dispatchEvent(new Event(PROVIDERS_CHANGED)));
		await settle();
	} finally {
		vi.useRealTimers();
	}
	expect(line()).toContain("Nothing you connected can run an agent yet.");
	expect(line()).not.toContain("ChatGPT");
	expect(line()).not.toContain("No plan or key connected");
});

it("opens the account menu on what the home line already read, without checking again first", async () => {
	await render({ machine: "online" });
	expect(line()).toContain("Agent connected");
	openMenu();
	expect(menuRow()).toContain("connected");
	expect(menuRow()).not.toContain("checking");
});
