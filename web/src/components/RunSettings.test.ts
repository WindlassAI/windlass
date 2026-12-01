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
import { chooseOption } from "../test/select";
import { DefaultAgent, RepositoryOverrides } from "./RunSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shows a repository's inherited place and agent with their source, overrides one, and goes back to the default", async () => {
	const client = withChatgpt(createMockClient({ pace: 0 }));
	const auth = {
		token: "mock:user:u_over:ada@example.com",
		profile: { uid: "u_over", email: "ada@example.com", demo: false },
	};
	const user = client.user(auth);
	await user.saveAccountDefaults({
		place: { machine: "m_nas" },
		placeFallback: "wait",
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
	const row = (title: string) =>
		[...host.querySelectorAll<HTMLElement>(".run-row")].find(
			r => r.querySelector(".run-row-title")?.textContent === title,
		)!;
	const press = async (scope: HTMLElement, label: string) => {
		await act(async () => [...scope.querySelectorAll("button")].find(b => b.textContent === label)!.click());
		await settle();
	};
	try {
		await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Page) })));
		await settle();
		expect(row("Place").textContent).toContain("nas · waits when offline");
		expect(row("Place").textContent).toContain("your default");
		// Folded: nothing to edit until it is overridden.
		expect(row("Place").querySelector(".select")).toBeNull();
		await press(row("Place"), "Override for this repository");
		await chooseOption(row("Place").querySelector<HTMLElement>(".select")!, "hosted");
		await settle();
		expect((await user.repository(7103)).defaults.place).toBe("hosted");
		expect(row("Place").textContent).toContain("Hosted");
		expect(row("Place").textContent).toContain("set for this repository");
		await press(row("Place"), "Use your default");
		expect((await user.repository(7103)).defaults.place).toBeNull();
		expect(row("Place").textContent).toContain("your default");
		// The agent is the last field of its row, after the model and effort.
		const agentSelect = () => [...row("Agent").querySelectorAll<HTMLButtonElement>("button.select")].at(-1)!;
		const chooseAgent = async () => {
			await press(row("Agent"), "Override for this repository");
			await chooseOption(agentSelect(), "claude");
			await settle();
		};
		await chooseAgent();
		expect((await user.repository(7103)).defaults.harness).toBe("claude");
		// The model comes first; the agent is the last field, optional, and "Automatic" clears the one named.
		expect(row("Agent").querySelector(".select")!.id).toMatch(/-model$/);
		expect(agentSelect().labels?.[0]?.textContent).toBe("Agentoptional");
		await chooseOption(agentSelect(), "");
		await settle();
		expect((await user.repository(7103)).defaults.harness).toBeNull();
		expect(agentSelect().textContent).toContain("Automatic (Windlass)");
		await chooseOption(agentSelect(), "claude");
		await settle();
		await press(row("Agent"), "Use your default");
		expect(row("Place").textContent).not.toMatch(/Strict|Open/);
		await press(row("Place"), "Override for this repository");
		// The machine it already inherits can be pinned: choosing it saves it for the repository.
		await chooseOption(row("Place").querySelector<HTMLElement>(".select")!, "m_nas");
		await settle();
		await chooseAgent();
		await press(row("Agent"), "Use your default");
		expect(row("Place").textContent).toContain("set for this repository");
		expect((await user.repository(7103)).defaults.place).toEqual({ machine: "m_nas" });
		expect(row("Agent").textContent).toContain("Windlass");
		expect(row("Plans & reviews").textContent).toContain("your default");
		await press(row("Plans & reviews"), "Override for this repository");
		await press(row("Plans & reviews"), "Same as building");
		await act(async () =>
			document.querySelector<HTMLElement>('[role="menuitemradio"][data-value="openai/gpt-6-sol"]')!.click(),
		);
		await settle();
		expect(host.querySelector(".run-said")?.textContent).toBe("Saved.");
		expect((await user.repository(7103)).defaults).toMatchObject({ model: null, reviewModel: "openai/gpt-6-sol" });
		expect(row("Plans & reviews").textContent).toContain("set for this repository");
		await press(row("Plans & reviews"), "Use your default");
		expect(row("Plans & reviews").textContent).toContain("your default");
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
		return createElement(DefaultAgent, { account: useAccount() });
	}
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	try {
		await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Page) })));
		for (let i = 0; i < 20; i++) await act(async () => void (await new Promise(r => setTimeout(r, 2))));
		expect(host.textContent).toContain("Claude Code plans, reviews and summarizes its own work.");
		expect(host.textContent).toContain(
			"With automatic approval on, Windlass checks its plans where something pays for Windlass, and it checks them itself where nothing does.",
		);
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
	const row = (title: string) =>
		[...host.querySelectorAll<HTMLElement>(".run-row")].find(
			r => r.querySelector(".run-row-title")?.textContent === title,
		);
	try {
		await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Page) })));
		for (let i = 0; i < 20; i++) await act(async () => void (await new Promise(r => setTimeout(r, 2))));
		expect(row("Agent")?.textContent).not.toContain("Automatic (");
		expect(row("Agent")?.textContent).toContain("GPT-5.5 Terra isn't offered on Hosted any more");
		// One sentence with the display name: the raw id is not said, and "Pick another model" is the button.
		expect(row("Agent")?.textContent).not.toContain("openai/gpt-5.5-terra");
		expect(row("Agent")?.textContent).not.toContain("paid the same way");
		const pick = row("Agent")?.querySelector<HTMLButtonElement>('[data-action="pick-model"]');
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
