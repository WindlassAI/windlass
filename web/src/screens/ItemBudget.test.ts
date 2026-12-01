// @vitest-environment jsdom
/**
 * The item page's Cost section by who paid: a plan's work is said at its value, never against the budget; a key's turns
 * count toward it; a mixed item says both, and which turns counted.
 */
import type { AuthResult, ItemSummary } from "@contract";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockClient, type MockClient } from "../api/mock";
import { saveAuth } from "../lib/authStore";
import { AppProvider } from "../state/app";
import { Item, useItem } from "./Item";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom lays nothing out: the conversation's scrolling to its end has nothing to do.
Element.prototype.scrollTo ??= () => {};

let host: HTMLElement;
let root: Root;
let client: MockClient;
let items: ItemSummary[];

async function wait(steps = 8): Promise<void> {
	for (let step = 0; step < steps; step++) await act(async () => void (await vi.advanceTimersByTimeAsync(400)));
}

/** Signs in to the mock and renders `screen` in the app's context, once the lists are known. */
async function render(
	screen: () => ReturnType<typeof createElement>,
	options: Parameters<typeof createMockClient>[0] = {},
): Promise<void> {
	client = createMockClient({ origin: "http://localhost:5173", ...options });
	const begun = client.login.start();
	await vi.advanceTimersByTimeAsync(1000);
	const { redirectPrefix, url } = await begun;
	const finished = client.login.finish(`${redirectPrefix}?code=abc&state=${new URL(url).searchParams.get("state")}`);
	await vi.advanceTimersByTimeAsync(1000);
	const auth: AuthResult = await finished;
	saveAuth("mock", auth);
	const listed = client.user(auth).listItems();
	await vi.advanceTimersByTimeAsync(1000);
	items = await listed;
	function Screen() {
		return screen();
	}
	act(() => root.render(createElement(AppProvider, { client, children: createElement(Screen) })));
	await wait();
}

beforeEach(() => {
	vi.useFakeTimers();
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
});

afterEach(() => {
	act(() => root.unmount());
	host.remove();
	client.dispose();
	saveAuth("mock", null);
	vi.useRealTimers();
});

async function costOf(title: string): Promise<string> {
	await render(() => {
		const item = items.find(one => one.title === title)!;
		return createElement(Item, { page: useItem(item.id, true) });
	});
	return host.querySelector('section[aria-labelledby="item-cost"]')?.textContent ?? "";
}

describe("the item page's cost by who paid", () => {
	it("says a plan's work at its value, beside the budget and never against it", async () => {
		const cost = await costOf("Migrate the docs search to the new index");
		expect(cost).toContain(
			"About $15 of work at API prices, paid by your ChatGPT plan. Plan turns don't count toward its $5 budget.",
		);
		expect(cost).not.toContain("Paid with API keys");
		expect(host.textContent).not.toContain("Give it $");
	});

	it("on a mixed item, holds the key's part to the budget and says the plan's part apart", async () => {
		const cost = await costOf("Show the tide station's local time");
		expect(cost).toContain("Paid with API keys$1.44 of $5 budget");
		expect(cost).toContain(
			"About $1.98 of work at API prices, paid by your ChatGPT plan. Only the 1 turn paid with your Anthropic key counts toward its $5 budget.",
		);
	});

	it("on a key-only item, says only the budget", async () => {
		const cost = await costOf("Stop the station import from timing out");
		expect(cost).toContain("Paid with API keys$4.69 of $5 budget");
		expect(cost).not.toContain("of work at API prices, paid by");
	});
});
