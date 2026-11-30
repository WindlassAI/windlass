// @vitest-environment jsdom
import { StrictMode, act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMockClient } from "../api/mock";
import { loadAuth, saveAuth } from "../lib/authStore";
import { lastAppHref, navigate, pageFrom, rememberAppPage } from "../lib/router";
import { AppProvider, useApp } from "../state/app";
import { withChatgpt } from "../test/connected";
import { chooseOption, optionsOf } from "../test/select";
import { Machines } from "./Machines";
import { Settings } from "./Settings";
import { SERVER_SECRET_NOTE } from "@contract";
import { SettingsSecrets } from "../components/Secrets";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

HTMLDialogElement.prototype.showModal ??= function () {
	this.open = true;
};
HTMLDialogElement.prototype.close ??= function () {
	this.open = false;
};

it.each([true, false])(
	"keeps the session on cancel and signs out with revoke API tokens set to %s",
	async revokeApiTokens => {
		const client = createMockClient({ pace: 0 });
		const login = async () => {
			const { url, redirectPrefix } = await client.login.start();
			return client.login.finish(redirectPrefix + "?code=settings&state=" + new URL(url).searchParams.get("state"));
		};
		const auth = await login();
		const before = await client.user(auth).apiTokens();
		expect(before.length).toBeGreaterThan(0);
		saveAuth("mock", auth);
		const host = document.body.appendChild(document.createElement("div"));
		const root = createRoot(host);
		const Screen = () => (useApp().auth ? createElement(Settings) : createElement("p", null, "Signed out"));
		const click = async (label: string, container: ParentNode = host) => {
			const button = Array.from(container.querySelectorAll("button")).find(one => one.textContent === label);
			expect(button, label).toBeDefined();
			await act(async () => button!.click());
		};
		try {
			await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Screen) })));
			await click("Sign out everywhere");
			const checkbox = () => document.querySelector<HTMLInputElement>('dialog input[type="checkbox"]')!;
			expect(checkbox()?.labels?.[0]?.textContent).toContain("Also revoke all API tokens");
			expect(checkbox().checked).toBe(true);
			expect(document.querySelector("dialog")?.textContent).toMatch(/paired machines keep working/i);
			expect(document.querySelector('dialog a[href="/machines"]')?.textContent).toBe("Machines");
			await act(async () => checkbox().click());
			await click("Cancel", document);
			expect(await client.user(auth).apiTokens()).toEqual(before);
			expect(loadAuth("mock")).toEqual(auth);
			await click("Sign out everywhere");
			expect(checkbox().checked).toBe(true);
			if (!revokeApiTokens) await act(async () => checkbox().click());
			await click("Sign out everywhere", document.querySelector("dialog")!);
			expect(loadAuth("mock")).toBeNull();
			expect(host.textContent).toBe("Signed out");
			await expect(client.user(auth).me()).rejects.toMatchObject({ code: "unauthorized" });
			expect(await client.user(await login()).apiTokens()).toEqual(revokeApiTokens ? [] : before);
		} finally {
			act(() => root.unmount());
			host.remove();
			client.dispose();
			localStorage.clear();
		}
	},
	15_000,
);

it.each([false, true])(
	"shows linked identities and protects the last sign-in method (Google configured: %s)",
	async google => {
		const client = createMockClient({ pace: 0 });
		const github = await client.login.start("github");
		const auth = await client.login.finish(github.url);
		const info = await client.info();
		vi.spyOn(client, "info").mockResolvedValue({
			...info,
			googleLogin: google ? true : undefined,
			github: { slug: "windlass", url: google ? "https://github.example.test" : "https://github.com" },
		});
		if (google) {
			const link = await client.login.start("google", auth);
			await client.login.finish(link.url, auth);
		}
		saveAuth("mock", auth);
		const host = document.body.appendChild(document.createElement("div"));
		const root = createRoot(host);
		try {
			await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Settings) })));
			const rows = Array.from(host.querySelectorAll('[aria-label="Sign-in methods"] li'));
			expect(rows.map(row => row.querySelector(".provider-name")?.textContent)).toEqual(
				google ? ["GitHub", "Google"] : ["GitHub"],
			);
			const githubRow = rows[0]!;
			expect(githubRow.textContent).toContain("@ada");
			expect(githubRow.textContent).not.toContain("github.com");
			const unlink = githubRow.querySelector("button")!;
			if (google) {
				expect(githubRow.textContent).toContain("github.example.test");
				expect(rows[1]?.textContent).toContain("ada@example.com");
				await act(async () => unlink.click());
				expect(host.querySelector("dialog")?.textContent).toContain("Unlink GitHub?");
				await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-autofocus]")!.click());
				expect(await client.user(auth).linkedLogins()).toHaveLength(2);
				await act(async () => unlink.click());
				await act(async () => host.querySelector<HTMLButtonElement>("dialog .button-danger")!.click());
				expect(host.querySelector("dialog")).toBeNull();
				expect(githubRow.textContent).toContain("not linked");
				expect(githubRow.textContent).not.toContain("@ada");
				expect(githubRow.querySelector("button")?.getAttribute("aria-label")).toBe("Link GitHub");
			}
			const lastAction = rows.at(-1)!.querySelector("button")!;
			expect(lastAction.disabled).toBe(true);
			expect(document.getElementById(lastAction.getAttribute("aria-describedby")!)?.textContent).toMatch(
				/link another sign-in method/i,
			);
		} finally {
			act(() => root.unmount());
			host.remove();
			client.dispose();
			localStorage.clear();
		}
	},
);

it("refuses a pending GitHub sign-in and lists only Google after the GitHub App is removed", async () => {
	const configured = createMockClient({ pace: 0 });
	const pending = await configured.login.start("github");
	configured.dispose();
	const client = createMockClient({ pace: 0, github: false });
	await expect(client.login.finish(pending.url)).rejects.toMatchObject({ reason: "invalid_callback" });
	const login = await client.login.start("google");
	saveAuth("mock", await client.login.finish(login.url));
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	try {
		await act(async () => root.render(createElement(AppProvider, { client, children: createElement(Settings) })));
		const names = host.querySelectorAll('[aria-label="Sign-in methods"] .provider-name');
		expect(Array.from(names, row => row.textContent)).toEqual(["Google"]);
	} finally {
		act(() => root.unmount());
		host.remove();
		client.dispose();
		localStorage.clear();
	}
});

/** Renders a screen signed in as a fresh account, with a way to change its selects and wait. */
async function screen(name: string, render: () => ReturnType<typeof createElement>) {
	const client = withChatgpt(createMockClient({ pace: 0 }));
	const auth = {
		token: `mock:user:u_${name}:ada@example.com`,
		profile: { uid: `u_${name}`, email: "ada@example.com", demo: false },
	};
	saveAuth("mock", auth);
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	const settle = async () => {
		for (let i = 0; i < 10; i++) await act(async () => void (await new Promise(r => setTimeout(r, 2))));
	};
	const field = (label: string) =>
		[...host.querySelectorAll<HTMLButtonElement>(".run-default button.select")].find(
			// The label's own words, without an "optional" mark after them.
			el => el.labels?.[0]?.firstChild?.textContent === label,
		);
	const select = async (label: string, value: string) => {
		await chooseOption(field(label)!, value);
		await settle();
	};
	await act(async () => root.render(createElement(AppProvider, { client, children: render() })));
	await settle();
	return {
		client,
		user: client.user(auth),
		host,
		field,
		select,
		settle,
		close: () => {
			act(() => root.unmount());
			host.remove();
			client.dispose();
			localStorage.clear();
		},
	};
}

it("chooses the default agent in Settings → Models, and says what plans and reviews", async () => {
	const s = await screen("agent", () => createElement(Settings));
	try {
		// Nothing is chosen: the agent follows from what is connected, and the model is the first field.
		expect(s.field("Agent")?.dataset.value).toBe("");
		expect(s.field("Agent")?.textContent).toContain("Automatic (Windlass)");
		expect(s.field("Agent")?.labels?.[0]?.textContent).toBe("Agentoptional");
		const fields = [...s.host.querySelectorAll(".run-default .run-fields")[0]!.querySelectorAll(".label")];
		expect(fields.map(label => label.firstChild?.textContent).slice(0, 1)).toEqual(["Model"]);
		expect(fields.at(-1)?.firstChild?.textContent).toBe("Agent");
		expect(s.host.textContent).toContain("The model your work uses");
		expect(s.host.textContent).toContain("Builds with");
		expect(s.host.textContent).toContain("Plans & reviews with");
		const planning = [...s.host.querySelectorAll<HTMLButtonElement>('[data-picker="model"]')][1]!;
		expect(planning.textContent).toBe("Same as building");
		await act(async () => planning.click());
		await act(async () =>
			document.querySelector<HTMLElement>('[role="menuitemradio"][data-value="gpt-6-luna"]')!.click(),
		);
		await s.settle();
		expect((await s.user.account()).defaults).toMatchObject({ model: null, reviewModel: "gpt-6-luna" });
		await s.select("Agent", "claude");
		expect((await s.user.account()).defaults.harness).toBe("claude");
		expect(s.field("Agent")?.dataset.value).toBe("claude");
		expect(planning.textContent).toContain("GPT-6 Luna");
		// Back to automatic: the named agent is cleared, not replaced by another.
		await s.select("Agent", "");
		expect((await s.user.account()).defaults.harness).toBeNull();
		expect(s.field("Agent")?.dataset.value).toBe("");
		expect(s.field("Agent")?.textContent).toContain("Automatic (Windlass)");
		expect(s.host.querySelector("#settings-defaults")).toBeNull();
	} finally {
		s.close();
	}
});

it("says once, where a secret for MCP servers only is saved, that the agent's commands could still read it: the server's sentence", async () => {
	const s = await screen("secrets", () => createElement(SettingsSecrets, { onChanged: () => undefined }));
	try {
		const notes = () =>
			[...s.host.querySelectorAll(".secret-applies")].filter(note => note.textContent === SERVER_SECRET_NOTE);
		// Nothing saved for MCP servers only: nothing to say.
		expect(notes()).toHaveLength(0);
		expect(SERVER_SECRET_NOTE).toMatch(/a command could still read it/);
	} finally {
		s.close();
	}
	// With two such secrets saved, the sentence is there once.
	const client = withChatgpt(createMockClient({ pace: 0 }));
	const auth = {
		token: "mock:user:u_secrets_saved:ada@example.com",
		profile: { uid: "u_secrets_saved", email: "ada@example.com", demo: false },
	};
	saveAuth("mock", auth);
	for (const name of ["TRACKER_TOKEN", "OTHER_TOKEN"])
		await client.user(auth).saveAccountSecret({ name, value: "made-up-value-0123456789", scope: "setup" });
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	try {
		await act(async () =>
			root.render(
				createElement(AppProvider, {
					client,
					children: createElement(SettingsSecrets, { onChanged: () => undefined }),
				}),
			),
		);
		for (let i = 0; i < 10; i++) await act(async () => void (await new Promise(r => setTimeout(r, 2))));
		expect(
			[...host.querySelectorAll(".secret-applies")].filter(note => note.textContent === SERVER_SECRET_NOTE),
		).toHaveLength(1);
	} finally {
		act(() => root.unmount());
		host.remove();
	}
});

it("chooses the default place on Machines and what happens when it is offline, with no isolation to choose", async () => {
	const s = await screen("place", () => createElement(Machines, { adding: false }));
	try {
		expect(s.field("Runs on")?.dataset.value).toBe("hosted");
		await s.select("Runs on", "m_nas");
		expect(s.field("Isolation")).toBeUndefined();
		await act(async () => [...s.host.querySelectorAll<HTMLInputElement>(".run-fields .segmented input")][1]!.click());
		await s.settle();
		const defaults = (await s.user.account()).defaults;
		expect(defaults).toMatchObject({ place: { machine: "m_nas" }, placeFallback: "hosted" });
		// Agents you start yourself start there too: there is one default place.
		expect(defaults.startPlace).toMatchObject({ kind: "machine", machineId: "m_nas" });
		expect(s.host.textContent).toContain("the item asks whether to wait or run on Hosted");
		await s.select("Runs on", "hosted");
		expect(s.field("Isolation")).toBeUndefined();
		expect((await s.user.account()).defaults.place).toBe("hosted");
	} finally {
		s.close();
	}
});

describe("Integrations in Settings", () => {
	async function open(
		client: ReturnType<typeof createMockClient>,
		hash = "",
		provider: "github" | "google" = "github",
	) {
		const { url, redirectPrefix } = await client.login.start(provider);
		const auth = await client.login.finish(
			redirectPrefix + "?code=tracker&state=" + new URL(url).searchParams.get("state"),
		);
		saveAuth("mock", auth);
		history.replaceState(null, "", "/settings" + hash);
		const host = document.body.appendChild(document.createElement("div"));
		const root = createRoot(host);
		await act(async () =>
			root.render(
				createElement(AppProvider, { client, children: createElement(StrictMode, null, createElement(Settings)) }),
			),
		);
		const settle = async () => {
			for (let i = 0; i < 6; i++) await act(async () => void (await new Promise(r => setTimeout(r, 5))));
		};
		await settle();
		return {
			host,
			root,
			auth,
			settle,
			close: () => {
				act(() => root.unmount());
				host.remove();
			},
		};
	}
	const section = (host: HTMLElement) => host.querySelector("[data-testid='linear-settings']") as HTMLElement;
	const choose = (trigger: Element, value: string) => chooseOption(trigger as HTMLElement, value);
	const press = async (scope: ParentNode, label: string) => {
		const button = Array.from(scope.querySelectorAll("button")).find(
			one => one.textContent === label || one.getAttribute("aria-label") === label,
		);
		expect(button, label).toBeDefined();
		await act(async () => button!.click());
	};
	// A card's secondary actions (Disconnect…) are in its ⋯ menu.
	const pressMore = async (scope: ParentNode, name: string, label: string) => {
		await press(scope, `More ${name} actions`);
		const row = Array.from(document.querySelectorAll<HTMLElement>('.ui-pop [role="menuitem"]')).find(
			one => one.querySelector(".ui-item-label")?.textContent === label,
		);
		expect(row, label).toBeDefined();
		await act(async () => row!.click());
	};

	afterEach(() => {
		localStorage.clear();
		history.replaceState(null, "", "/");
	});

	it("offers each API token scope with what it allows, and makes a token with the chosen ones", async () => {
		const client = createMockClient({ pace: 0 });
		const screen = await open(client);
		try {
			await press(screen.host.querySelector<HTMLElement>(".api-tokens")!, "New token…");
			const dialog = document.querySelector<HTMLElement>("dialog")!;
			const options = [...dialog.querySelectorAll<HTMLElement>(".item-scopes .check")];
			expect(options.map(option => option.querySelector(".check-name")?.textContent)).toEqual([
				"File work items",
				"Read work items",
				"Act on work items",
				"Merge work items",
			]);
			for (const option of options) expect(option.querySelector(".check-means")?.textContent).toMatch(/\w.*\.$/);
			const boxes = options.map(option => option.querySelector<HTMLInputElement>("input")!);
			// A new token files and reads, as before: acting and merging are chosen on purpose.
			expect(boxes.map(box => box.checked)).toEqual([true, true, false, false]);
			await act(async () => boxes[2]!.click());
			const name = dialog.querySelector<HTMLInputElement>("input.input")!;
			await act(async () => {
				Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Approver");
				name.dispatchEvent(new Event("input", { bubbles: true }));
			});
			await press(dialog, "Make token");
			await screen.settle();
			const [made] = await client.user(screen.auth).apiTokens();
			expect(made).toMatchObject({ name: "Approver", scopes: ["items:create", "items:read", "items:act"] });
			expect(screen.host.querySelector(".api-tokens .token-meta")?.textContent).toContain(
				"files items, reads items, acts on items",
			);
		} finally {
			screen.close();
		}
	});

	it("connects GitLab independently, saves a project by its full ID, and disconnects", async () => {
		const mock = () => createMockClient({ pace: 0, github: false, items: "off" });
		const firstClient = mock();
		const first = await open(firstClient, "", "google");
		const card = (host: HTMLElement) => host.querySelector<HTMLElement>("#settings-gitlab")!;
		const assign = vi.fn();
		vi.stubGlobal("location", {
			assign,
			origin: "http://localhost",
			pathname: "/settings",
			search: "?mock=1",
			hash: "",
		});
		try {
			await press(card(first.host), "Connect GitLab…");
		} finally {
			vi.unstubAllGlobals();
		}
		const landing = new URL(assign.mock.calls[0]![0]);
		expect(landing.pathname + landing.search).toBe("/settings?mock=1");
		expect(await firstClient.user(first.auth).gitlab()).toEqual({ state: "disconnected" });
		first.close();

		const secondClient = mock();
		const second = await open(secondClient, landing.hash, "google");
		expect(location.hash).toBe("");
		expect(card(second.host).textContent).toContain("No project selected");
		expect(card(second.host).textContent).toMatch(/webhook.*Maintainer/);
		await expect(secondClient.user(second.auth).gitlabComplete(landing.hash.slice(8))).rejects.toThrow();
		const id = "90071992547409931";
		await chooseOption(card(second.host).querySelector<HTMLElement>("#gitlab-project")!, id);
		await press(card(second.host), "Save project");
		expect(await secondClient.user(second.auth).gitlab()).toMatchObject({ project: { id, provider: "gitlab" } });
		second.close();

		const third = await open(mock(), "", "google");
		try {
			expect(card(third.host).querySelector('[role="status"]')?.textContent).toContain("acme/tools/harbor");
			// A chosen project folds the picker away behind its row's Change; Cancel folds it again.
			expect(card(third.host).querySelector("#gitlab-project")).toBeNull();
			await press(card(third.host), "Change the project");
			await third.settle();
			expect(card(third.host).querySelector("#gitlab-project")).not.toBeNull();
			expect(card(third.host).textContent).toMatch(/webhook.*Maintainer/);
			expect(document.activeElement?.id).toBe("gitlab-project");
			await press(card(third.host), "Cancel");
			expect(card(third.host).querySelector("#gitlab-project")).toBeNull();
			vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
			await pressMore(card(third.host), "GitLab", "Disconnect…");
			expect(card(third.host).textContent).toContain("Selected project");
			await pressMore(card(third.host), "GitLab", "Disconnect…");
			expect(card(third.host).textContent).toContain("Connect GitLab…");
		} finally {
			vi.restoreAllMocks();
			third.close();
		}
	});

	it("clears GitLab callback errors and hides GitLab where it is off", async () => {
		for (const [hash, message] of [
			["#gitlab-error=denied", "not given access"],
			["#gitlab=invalid", "Connect GitLab again"],
		] as const) {
			const view = await open(createMockClient({ pace: 0 }), hash);
			try {
				expect(location.hash).toBe("");
				expect(view.host.querySelector('#settings-gitlab [role="alert"]')?.textContent).toContain(message);
			} finally {
				view.close();
			}
		}
		const off = await open(createMockClient({ pace: 0, gitlab: false }));
		try {
			expect(off.host.querySelector("#settings-gitlab")).toBeNull();
		} finally {
			off.close();
		}
	});

	it("takes a GitLab or Slack return that arrives in the page already open", async () => {
		const client = createMockClient({ pace: 0 });
		const view = await open(client, "", "google");
		const api = client.user(view.auth);
		const state = (id: string) => view.host.querySelector(`#${id} .integration-state`)?.textContent;
		expect(state("settings-gitlab")).toContain("Not connected");
		expect(state("settings-slack")).toContain("Not connected");
		// Only the fragment changes: no new page load, so the cards must notice it themselves.
		const gitlab = new URL((await api.gitlabConnect({ origin: "http://localhost" })).url);
		await act(async () => void (location.hash = gitlab.hash));
		await view.settle();
		expect(location.hash).toBe("");
		expect(state("settings-gitlab")).toContain("Connected");
		expect(state("settings-gitlab")).not.toContain("Not connected");
		const slack = new URL((await api.slackConnect({ origin: "http://localhost" })).url);
		await act(async () => void (location.hash = slack.hash));
		await view.settle();
		expect(location.hash).toBe("");
		expect(state("settings-slack")).not.toContain("Not connected");
		view.close();
	});

	it("offers Connect, then shows unmapped teams, a saved mapping, and keeps it on reload", async () => {
		const client = createMockClient({ pace: 0 });
		const first = await open(client);
		expect(section(first.host).textContent).not.toContain("windlass-quick");
		expect(section(first.host).textContent).toContain("Connect Linear…");
		// Begin leaves the account disconnected until Settings redeems the ticket.
		const assign = vi.fn();
		vi.stubGlobal("location", {
			assign,
			origin: "http://localhost",
			pathname: "/settings",
			search: "?mock=1",
			hash: "",
		});
		await press(section(first.host), "Connect Linear…");
		await first.settle();
		vi.unstubAllGlobals();
		const landing = new URL(assign.mock.calls[0]![0]);
		expect(landing.origin + landing.pathname).toBe("http://localhost/settings");
		expect(landing.search).toBe("?mock=1");
		expect(landing.hash).toMatch(/^#linear=.+$/);
		expect(await client.user(first.auth).linear()).toEqual({ state: "disconnected" });
		first.close();

		const second = await open(createMockClient({ pace: 0 }), landing.hash);
		expect(location.hash).toBe("");
		expect(section(second.host).textContent).toContain("Linear is connected.");
		expect(section(second.host).querySelector("details:not([open])")?.textContent).toContain("windlass-quick");
		expect(section(second.host).querySelector("[data-testid='linear-workspace']")?.textContent).toBe(
			"WorkspaceAcmeConnected asAda Lovelace",
		);
		expect(section(second.host).querySelector("[data-testid='linear-team-ENG']")?.textContent).toContain("Not mapped");
		const [team, repository] = Array.from(section(second.host).querySelectorAll("button.select"));
		const save = Array.from(section(second.host).querySelectorAll("button")).find(
			one => one.textContent === "Map team",
		) as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		await choose(team!, "team-eng");
		await choose(repository!, "7101");
		await press(section(second.host), "Map team");
		await second.settle();
		expect(section(second.host).querySelector("[data-testid='linear-team-ENG']")?.textContent).toContain(
			"→acme/harbor",
		);
		expect(section(second.host).querySelector("[data-testid='linear-team-DES']")?.textContent).toContain("Not mapped");
		second.close();

		// A reload: a new client, the same account.
		const third = await open(createMockClient({ pace: 0 }));
		expect(section(third.host).querySelector("[data-testid='linear-team-ENG']")?.textContent).toContain("→acme/harbor");
		await press(section(third.host), "Remove the mapping of Engineering");
		await third.settle();
		expect(section(third.host).querySelector("[data-testid='linear-team-ENG']")?.textContent).toContain("Not mapped");
		const confirmed = window.confirm;
		window.confirm = () => true;
		await pressMore(section(third.host), "Linear", "Disconnect…");
		window.confirm = confirmed;
		await third.settle();
		expect(section(third.host).textContent).toContain("Connect Linear…");
		third.close();
	}, 15_000);

	it("says what went wrong on a failed return from Linear, and shows nothing where the deployment has no Linear", async () => {
		const failed = await open(createMockClient({ pace: 0 }), "#linear-error=access_denied");
		expect(section(failed.host).querySelector("[role='alert']")?.textContent).toContain("Linear was not given access");
		expect(location.hash).toBe("");
		failed.close();
		const invalid = await open(createMockClient({ pace: 0 }), "#linear=invalid");
		expect(location.hash).toBe("");
		expect(section(invalid.host).querySelector("[role='alert']")?.textContent).toContain("Connect Linear again");
		expect(section(invalid.host).textContent).toContain("Connect Linear…");
		invalid.close();
		const off = await open(createMockClient({ pace: 0, linear: false }));
		expect(section(off.host)).toBeNull();
		off.close();
	}, 15_000);

	it("redeems the Jira ticket once, searches writable repositories, and manages the named mapping", async () => {
		const client = createMockClient({ pace: 0 }),
			first = await open(client);
		const section = (host: HTMLElement) => host.querySelector<HTMLElement>("#settings-jira")!;
		const assign = vi.fn();
		try {
			vi.stubGlobal("location", {
				assign,
				origin: "http://localhost",
				pathname: "/settings",
				search: "?mock=1",
				hash: "",
			});
			await press(section(first.host), "Connect Jira…");
		} finally {
			vi.unstubAllGlobals();
			first.close();
		}
		const landing = new URL(assign.mock.calls[0]![0]);
		expect(await client.user(first.auth).jira()).toEqual({ state: "disconnected" });
		history.replaceState(null, "", landing.pathname + landing.search + landing.hash);
		rememberAppPage();
		expect(lastAppHref()).toBe("/settings?mock=1");
		navigate({ name: "docs", slug: "settings" });
		expect(pageFrom()?.href).toBe("/settings?mock=1");
		const reopened = createMockClient({ pace: 0 }),
			user = reopened.user.bind(reopened);
		const complete = vi.fn((ticket: string) => user(first.auth).jiraComplete(ticket));
		vi.spyOn(reopened, "user").mockImplementation(auth => {
			const api = user(auth);
			return {
				...api,
				jiraComplete: complete,
				githubRepositories: async query => {
					const list = await api.githubRepositories(query);
					return query ? list : { ...list, repositories: [], more: true };
				},
			};
		});
		const screen = await open(reopened, landing.search + landing.hash),
			scope = section(screen.host);
		try {
			expect(complete).toHaveBeenCalledTimes(1);
			expect(location.hash).toBe("");
			await choose(scope.querySelector("button.select")!, "site-acme");
			await press(scope, "Connect site");
			await screen.settle();
			expect(scope.querySelector("dl")?.textContent).toBe("SiteAcme acme.atlassian.netConnected asAda Lovelace");
			const [project, repo] = scope.querySelectorAll<HTMLElement>("button.select");
			await choose(project!, "10001");
			const values = async () => (await optionsOf(repo!)).map(row => row.dataset.value);
			expect(await values()).not.toContain("7101");
			const search = document.querySelector<HTMLInputElement>(
				`#${CSS.escape(repo!.getAttribute("aria-controls")!)} input`,
			)!;
			expect(search.placeholder).toBe("Search repositories");
			await act(async () => {
				Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "harbor");
				search.dispatchEvent(new Event("input", { bubbles: true }));
			});
			await vi.waitFor(async () => {
				await screen.settle();
				expect(await values()).toContain("7101");
			});
			await choose(repo!, "7101");
			await press(scope, "Map project");
			expect(scope.querySelector("li")?.textContent).toContain("EngineeringENG→acme/harbor");
			await press(scope, "Remove the mapping of Engineering");
			expect(scope.querySelector("li")?.textContent).toContain("Not mapped");
			vi.spyOn(window, "confirm").mockReturnValue(true);
			await pressMore(scope, "Jira Cloud", "Disconnect Jira…");
			expect(scope.textContent).toContain("Connect Jira…");
		} finally {
			screen.close();
			vi.restoreAllMocks();
		}
	}, 15_000);

	const slack = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-testid='slack-settings']")!;

	it("completes a Slack install, changes a channel’s repository, refuses read-only access, and removes the mapping", async () => {
		const client = createMockClient({ pace: 0 });
		const first = await open(client);
		expect(slack(first.host).textContent).toContain("Connect Slack…");
		const landing = await client.user(first.auth).slackConnect({ origin: location.origin });
		first.close();
		const screen = await open(client, new URL(landing.url).hash);
		try {
			const card = slack(screen.host);
			expect(location.hash).toBe("");
			expect(card.textContent).toContain("Acme Engineering");
			const channel = card.querySelector<HTMLElement>('[aria-label="Slack channel"]')!;
			expect(channel.textContent).toBe("Choose a channel");
			expect((await optionsOf(channel)).map(row => row.querySelector(".ui-item-label")?.textContent)).toEqual([
				"#harbor-engineering",
				"#docs-triage",
			]);
			expect(card.textContent).not.toContain("C08HARB01");
			await choose(channel, "C08HARB01");
			const repository = card.querySelector<HTMLElement>('[aria-label="Repository"]')!;
			expect((await optionsOf(repository)).map(row => row.dataset.value)).not.toContain("7105"); // read-only
			await choose(repository, "7101");
			await press(card, "Map channel");
			await screen.settle();
			expect(card.querySelector('[aria-label="Mapped channels"]')?.textContent).toContain("acme/harbor");
			// A private repository's plans stay out of the channel until the owner allows them.
			const details = () =>
				card.querySelector<HTMLInputElement>('[aria-label="Mapped channels"] input[type="checkbox"]')!;
			expect(details().checked).toBe(false);
			details().click();
			await screen.settle();
			expect(details().checked).toBe(true);
			expect(
				((await client.user(screen.auth).slack()) as { mappings: { details: boolean }[] }).mappings[0]!.details,
			).toBe(true);
			await press(card, "Change mapping for harbor-engineering");
			await choose(card.querySelector('[aria-label="Repository"]')!, "7102");
			await press(card, "Map channel");
			await screen.settle();
			await expect(
				client.user(screen.auth).saveSlackMapping({ channelId: "C08HARB01", repositoryId: 7105 }),
			).rejects.toThrow("write access");
			expect(card.querySelectorAll('[aria-label="Mapped channels"] li')).toHaveLength(1);
			expect(card.querySelector('[aria-label="Mapped channels"]')?.textContent).toContain("ada/tide-tables");
			await press(card, "Remove mapping for harbor-engineering");
			await screen.settle();
			expect(card.querySelector('[aria-label="Mapped channels"] li')).toBeNull();
			const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
			try {
				await pressMore(card, "Slack", "Disconnect…");
			} finally {
				confirm.mockRestore();
			}
			await screen.settle();
			expect(card.textContent).toContain("Not connected");
		} finally {
			screen.close();
			client.dispose();
		}
	});

	const youLine = (host: HTMLElement, surface: string) =>
		host.querySelector<HTMLElement>(`[data-testid='${surface}-link']`)!;
	const notice = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-testid='link-notice']");

	it.each([
		["linear", "linear", "Linked Linear user Ada Lovelace (Acme workspace).", "Ada Lovelace"],
		["jira", "jira", "Linked Jira user Ada Lovelace (Atlassian).", "Ada Lovelace"],
		["gitlab", "gitlab", "Linked GitLab user @ada (gitlab.example.com).", "@ada"],
		["slack-signin", "slack", "Linked Slack user ada (Acme Engineering workspace).", "ada"],
	])("links at once on return from a %s sign-in and names the account", async (kind, surface, said, name) => {
		const client = createMockClient({ pace: 0 });
		const fragment = `#link-return=${kind}.${crypto.randomUUID()}`;
		const screen = await open(client, fragment);
		try {
			const line = youLine(screen.host, surface);
			expect(location.hash).toBe("");
			expect(screen.host.innerHTML).not.toContain(fragment.split(".")[1]!);
			expect(line.querySelector('[role="status"]')?.textContent).toBe(said);
			expect(line.textContent).toContain(`You: linked as ${name}`);
			expect(line.querySelector("[data-link-confirm]")).toBeNull();
			expect((await client.user(screen.auth).linkedAccounts()).accounts.map(a => a.surface)).toEqual([surface]);
		} finally {
			screen.close();
			client.dispose();
		}
	});

	it("names a private Slack link and links it only once confirmed, then unlinks from the ⋯ menu", async () => {
		const client = createMockClient({ pace: 0 });
		const fragment = "#link=slack.T08ACME01." + crypto.randomUUID();
		history.replaceState(null, "", "/settings?mock=1" + fragment);
		rememberAppPage();
		expect(lastAppHref()).toBe("/settings?mock=1");
		const screen = await open(client, fragment);
		try {
			const card = slack(screen.host);
			const line = youLine(screen.host, "slack");
			expect(location.hash).toBe("");
			expect(card.innerHTML).not.toContain(fragment.split("=")[1]!);
			expect(line.textContent).toContain("You: not linked yet");
			const confirmLink = "Link Slack user ada in Acme Engineering to this account";
			expect(document.activeElement?.textContent).toBe(confirmLink);
			expect((await client.user(screen.auth).linkedAccounts()).accounts).toEqual([]);
			await press(line, confirmLink);
			await screen.settle();
			expect(line.querySelector('[role="status"]')?.textContent).toBe(
				"Linked Slack user ada (Acme Engineering workspace).",
			);
			expect(line.textContent).toContain("You: linked as ada in Acme Engineering");
			expect(card.textContent).not.toContain("T08ACME01");
			expect(card.textContent).toContain("Not connected");
			const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
			try {
				await pressMore(card, "Slack", "Unlink me");
			} finally {
				confirm.mockRestore();
			}
			await screen.settle();
			expect(line.textContent).toContain("You: not linked yet");
			expect((await client.user(screen.auth).linkedAccounts()).accounts).toEqual([]);
		} finally {
			screen.close();
			client.dispose();
		}
	});

	it("dismisses a private Slack link that isn’t yours without linking it", async () => {
		const client = createMockClient({ pace: 0 });
		const screen = await open(client, "#link=slack.T08ACME01." + crypto.randomUUID());
		try {
			const line = youLine(screen.host, "slack");
			await press(line, "Not me");
			expect(line.querySelector("[data-link-confirm]")).toBeNull();
			expect((await client.user(screen.auth).linkedAccounts()).accounts).toEqual([]);
		} finally {
			screen.close();
			client.dispose();
		}
	});

	it("shows a notice for a connected source you aren’t linked on, and hides it once you link", async () => {
		const client = createMockClient({ pace: 0 });
		const setup = await open(client);
		const api = client.user(setup.auth);
		const back = new URL((await api.linearConnect({ origin: "http://localhost" })).url);
		await api.linearComplete(back.hash.slice("#linear=".length));
		setup.close();
		const screen = await open(client);
		try {
			expect(notice(screen.host)?.textContent).toContain("Items you file from Linear won’t run until you link.");
			const line = youLine(screen.host, "linear");
			expect(line.textContent).toContain("You: not linked yet: items you file here won’t run.");
			// The return of the sign-in that Link starts (the page already open: only its fragment changes).
			const signIn = new URL((await api.linkAccountStart({ surface: "linear", origin: "http://localhost" })).url);
			await act(async () => void (location.hash = signIn.hash));
			await screen.settle();
			expect(line.textContent).toContain("You: linked as Ada Lovelace in Acme");
			expect(notice(screen.host)).toBeNull();
		} finally {
			screen.close();
			client.dispose();
		}
	});

	it("starts the sign-in that links you right after connecting Linear, whose connection names nobody", async () => {
		const client = createMockClient({ pace: 0 });
		const user = client.user;
		const start = vi.fn();
		vi.spyOn(client, "user").mockImplementation(auth => {
			const api = user(auth);
			return {
				...api,
				linkAccountStart: input => {
					start(input);
					return api.linkAccountStart(input);
				},
			};
		});
		const setup = await open(client);
		const back = new URL((await client.user(setup.auth).linearConnect({ origin: location.origin })).url);
		setup.close();
		const screen = await open(client, back.hash);
		try {
			await vi.waitFor(async () => {
				await screen.settle();
				expect(youLine(screen.host, "linear").textContent).toContain("You: linked as Ada Lovelace");
			});
			expect(start).toHaveBeenCalledWith({ surface: "linear", origin: location.origin });
			expect(notice(screen.host)).toBeNull();
		} finally {
			screen.close();
			client.dispose();
			vi.restoreAllMocks();
		}
	});

	it("links whoever installs Slack", async () => {
		const client = createMockClient({ pace: 0 });
		const setup = await open(client);
		const landing = await client.user(setup.auth).slackConnect({ origin: location.origin });
		setup.close();
		const screen = await open(client, new URL(landing.url).hash);
		try {
			expect(youLine(screen.host, "slack").textContent).toContain("You: linked as your Slack user in Acme Engineering");
			expect(notice(screen.host)).toBeNull();
		} finally {
			screen.close();
			client.dispose();
		}
	});

	it("starts a read-only sign-in from Link and explains a failed one on its card", async () => {
		const client = createMockClient({ pace: 0 });
		const screen = await open(client, "#link-error=gitlab.scope");
		const assign = vi.fn();
		try {
			expect(location.hash).toBe("");
			expect(youLine(screen.host, "gitlab").querySelector('[role="alert"]')?.textContent).toContain(
				"GitLab refused the read-only sign-in",
			);
			const line = youLine(screen.host, "jira");
			vi.stubGlobal("location", { assign, origin: "http://localhost", pathname: "/settings", search: "", hash: "" });
			try {
				await press(line, "Link Jira…");
			} finally {
				vi.unstubAllGlobals();
			}
			expect(new URL(assign.mock.calls[0]![0]).hash).toMatch(/^#link-return=jira\./);
		} finally {
			screen.close();
			client.dispose();
		}
		for (const [hash, surface, message] of [
			["#link-error=linear.denied", "linear", "Linear was not given access, so nothing was linked."],
			["#link-error=slack.other", "slack", "Slack could not be linked. Try again."],
		] as const) {
			const client = createMockClient({ pace: 0 });
			const screen = await open(client, hash);
			try {
				expect(youLine(screen.host, surface).querySelector('[role="alert"]')?.textContent).toContain(message);
			} finally {
				screen.close();
				client.dispose();
			}
		}
	});

	it("offers the private link when Slack has no Sign in with Slack", async () => {
		const client = createMockClient({ pace: 0 });
		const user = client.user;
		vi.spyOn(client, "user").mockImplementation(auth => {
			const api = user(auth);
			return {
				...api,
				linkedAccounts: async () => ({ ...(await api.linkedAccounts()), signIn: ["linear", "jira", "gitlab"] }),
			};
		});
		const screen = await open(client);
		try {
			const line = youLine(screen.host, "slack");
			expect(line.textContent).toContain(
				"Mention Windlass in a mapped channel and open the private link it sends you.",
			);
			expect(line.querySelector("button")).toBeNull();
		} finally {
			screen.close();
			client.dispose();
			vi.restoreAllMocks();
		}
	});

	it("explains Slack callback failure without echoing tickets and hides Slack when off", async () => {
		for (const [hash, message] of [
			["#slack-error=denied", "Slack was not given access"],
			["#slack=invalid-ticket", "Connect Slack again"],
		] as const) {
			const client = createMockClient({ pace: 0 });
			const screen = await open(client, hash);
			try {
				expect(location.hash).toBe("");
				expect(slack(screen.host).querySelector('[role="alert"]')?.textContent).toContain(message);
				expect(screen.host.innerHTML).not.toContain("invalid-ticket");
			} finally {
				screen.close();
				client.dispose();
			}
		}
		for (const options of [{ slack: false }, { items: "off" }] as const) {
			const client = createMockClient({ pace: 0, ...options });
			const screen = await open(client, "?mock=1#link=slack.T123.private-proof");
			try {
				expect(location.hash).toBe("");
				expect(location.search).toBe("?mock=1");
				expect(slack(screen.host)).toBeNull();
			} finally {
				screen.close();
				client.dispose();
			}
		}
	});
});
