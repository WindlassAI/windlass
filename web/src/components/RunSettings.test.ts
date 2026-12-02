// @vitest-environment jsdom
import type { RepositoryDefaults } from "@contract";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { createMockClient } from "../api/mock";
import { saveAuth } from "../lib/authStore";
import { AppProvider, useApp, useAuth } from "../state/app";
import { useAccount } from "../state/hooks";
import { withChatgpt } from "../test/connected";
import { chooseOption, optionsOf } from "../test/select";
import { DefaultRuns, RepositoryOverrides } from "./RunSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A field of the form by its label's words, and its "from your default" or "Use your default". */
function fieldsOf(host: HTMLElement) {
	const field = (label: string) =>
		[...host.querySelectorAll<HTMLElement>(".run-fields .field")].find(
			one => one.querySelector(".label")?.textContent === label,
		)!;
	return {
		field,
		control: (label: string) => field(label).querySelector<HTMLButtonElement>("button.select")!,
		from: (label: string) => field(label).querySelector(".run-from")?.textContent ?? null,
		reset: (label: string) => field(label).querySelector<HTMLButtonElement>(".run-reset"),
	};
}

it("shows a repository's inherited fields dimmed, overrides each in place, and goes back to the default", async () => {
	const client = withChatgpt(createMockClient({ pace: 0 }));
	const auth = {
		token: "mock:user:u_over:ada@example.com",
		profile: { uid: "u_over", email: "ada@example.com", demo: false },
	};
	const user = client.user(auth);
	await user.saveAccountDefaults({
		place: { machine: "m_nas" },
		placeFallback: "wait",
		harness: "claude",
	});
	const start = (await user.repository(7103)).defaults;
	saveAuth("mock", auth);
	function Page() {
		const { client } = useApp();
		const signedIn = useAuth();
		const account = useAccount();
		const [defaults, setDefaults] = useState<RepositoryDefaults>(start);
		return createElement(RepositoryOverrides, {
			account,
			defaults,
			save: change => client.user(signedIn).saveRepositoryDefaults(7103, change),
			onSaved: setDefaults,
		});
	}
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	const settle = async () => {
		for (let i = 0; i < 10; i++) await act(async () => void (await new Promise(r => setTimeout(r, 2))));
	};
	const { control, from, reset } = fieldsOf(host);
	const press = async (button: HTMLButtonElement | null) => {
		await act(async () => button!.click());
		await settle();
	};
	try {
		await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Page) })));
		await settle();
		// Every field is in view, inherited, dimmed, and says so: no rows to open.
		expect(host.querySelector(".run-row")).toBeNull();
		expect(control("Place").textContent).toContain("nas");
		expect(control("Place").className).toContain("is-inherited");
		expect(from("Place")).toBe("from your default");
		expect(control("Model and agent").textContent).toContain("Claude Code");
		expect(control("Model and agent").className).toContain("is-inherited");
		expect(from("Model and agent")).toBe("from your default");
		await chooseOption(control("Place"), "hosted");
		await settle();
		expect((await user.repository(7103)).defaults.place).toBe("hosted");
		expect(control("Place").className).not.toContain("is-inherited");
		expect(from("Place")).toBeNull();
		await press(reset("Place"));
		expect((await user.repository(7103)).defaults.place).toBeNull();
		expect(from("Place")).toBe("from your default");
		// The machine it already inherits can be pinned: choosing it saves it for the repository.
		await chooseOption(control("Place"), "m_nas");
		await settle();
		expect((await user.repository(7103)).defaults.place).toEqual({ machine: "m_nas" });
		expect(host.textContent).not.toMatch(/Strict|Open/);
		// A model the inherited agent can't run says it sets the agent, and picking it saves both: nothing is refused.
		const rows = await optionsOf(control("Model and agent"));
		const other = rows.find(row => row.textContent?.includes("Sets the agent to"));
		expect(other).toBeDefined();
		await act(async () => other!.click());
		await settle();
		const switched = (await user.repository(7103)).defaults;
		expect(switched.model).toBe(other!.dataset.value);
		expect(switched.harness).not.toBeNull();
		expect(switched.harness).not.toBe("claude");
		expect(host.querySelector(".run-section .tone-warn")).toBeNull();
		expect(from("Model and agent")).toBeNull();
		await press(reset("Model and agent"));
		expect((await user.repository(7103)).defaults).toMatchObject({ harness: null, model: null, effort: null });
		expect(control("Model and agent").textContent).toContain("Claude Code");
		// The agent alone, from the menu's row of logos.
		await optionsOf(control("Model and agent"));
		await act(async () => document.querySelector<HTMLButtonElement>('.agent-switch [data-agent="windlass"]')!.click());
		await settle();
		expect((await user.repository(7103)).defaults.harness).toBe("windlass");
		await press(reset("Model and agent"));
		expect((await user.repository(7103)).defaults.harness).toBeNull();
		// Plans & reviews, and what pays: Pay with itself is in Settings → Runs.
		expect(host.querySelector('.run-section[aria-label="Pay with"] a')?.getAttribute("href")).toBe(
			"/settings#settings-runs",
		);
		expect(from("Planning model")).toBe("from your default");
		await act(async () => control("Planning model").click());
		await act(async () =>
			document.querySelector<HTMLElement>('[role="menuitemradio"][data-value="openai/gpt-6-sol"]')!.click(),
		);
		await settle();
		expect(host.querySelector(".run-said")?.textContent).toBe("Saved.");
		expect((await user.repository(7103)).defaults).toMatchObject({ reviewModel: "openai/gpt-6-sol" });
		await press(reset("Planning model"));
		expect((await user.repository(7103)).defaults.reviewModel).toBeNull();
	} finally {
		act(() => root.unmount());
		host.remove();
		client.dispose();
		localStorage.clear();
	}
});

it("warns of what pays for the agent that plans and reviews, not of Windlass where another agent plans", async () => {
	// Nothing connected: the default builds with Claude Code, signed in on the machine; nothing pays for Windlass.
	const client = createMockClient({ pace: 0 });
	const auth = {
		token: "mock:user:u_plans:ada@example.com",
		profile: { uid: "u_plans", email: "ada@example.com", demo: false },
	};
	saveAuth("mock", auth);
	function Page() {
		return createElement(DefaultRuns, { account: useAccount() });
	}
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	try {
		await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Page) })));
		for (let i = 0; i < 20; i++) await act(async () => void (await new Promise(r => setTimeout(r, 2))));
		expect(host.textContent).toContain("Claude Code plans, reviews and summarizes its own work.");
		expect(host.textContent).toContain("With automatic approval on, its plans are checked for you.");
		expect(host.textContent).not.toContain("Nothing connected can pay for Windlass");
	} finally {
		act(() => root.unmount());
		host.remove();
		client.dispose();
	}
});

it("refuses on a repository's page a saved model no agent lists, with a way to pick another, and swaps in none", async () => {
	// The demo judges no payment; ada/tide-tables saves GPT-5.5 Terra, which no agent's list has: no other model runs in
	// its place (rule 5), and the page says why and opens the model picker.
	const client = createMockClient({ pace: 0 });
	const auth = await client.login.demo();
	const user = client.user(auth);
	const start = (await user.repository(7102)).defaults;
	saveAuth("mock", auth);
	function Page() {
		const { client } = useApp();
		const signedIn = useAuth();
		const [defaults, setDefaults] = useState<RepositoryDefaults>(start);
		return createElement(RepositoryOverrides, {
			account: useAccount(),
			defaults,
			save: change => client.user(signedIn).saveRepositoryDefaults(7102, change),
			onSaved: setDefaults,
		});
	}
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	const row = (title: string) => host.querySelector<HTMLElement>(`.run-section[aria-label="${title}"]`);
	try {
		await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Page) })));
		for (let i = 0; i < 20; i++) await act(async () => void (await new Promise(r => setTimeout(r, 2))));
		expect(row("Builds with")?.textContent).not.toContain("Automatic (");
		expect(row("Builds with")?.textContent).toContain("GPT-5.5 Terra isn't offered on Hosted any more");
		// One sentence with the display name: the raw id is not said, and "Pick another model" is the button.
		expect(row("Builds with")?.textContent).not.toContain("openai/gpt-5.5-terra");
		expect(row("Builds with")?.textContent).not.toContain("paid the same way");
		const pick = row("Builds with")?.querySelector<HTMLButtonElement>('[data-action="pick-model"]');
		expect(pick?.textContent).toBe("Pick another model");
		await act(async () => pick!.click());
		expect(document.querySelector('[role="menuitemradio"][data-value="openai/gpt-6.1-sol"]')).not.toBeNull();
	} finally {
		act(() => root.unmount());
		host.remove();
		client.dispose();
		localStorage.clear();
	}
});
