// @vitest-environment jsdom
/**
 * The Agents home against the mock: the rail of repositories grouped by owner with their badges,
 * a repository's old addresses landing in it with that repository chosen, the filters and how the
 * browser remembers them, `/` to the rail's search and the arrow keys through it, and Ctrl+B.
 */
import type { AuthResult } from "@contract";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockClient, type MockClient } from "../api/mock";
import { App } from "../App";
import { saveAuth } from "../lib/authStore";
import { AppProvider } from "../state/app";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The whole app renders here: beside the other files on a busy machine, its first render can take longer than the default 5 s.
vi.setConfig({ testTimeout: 30_000 });
// jsdom has no media queries: the theme reads one, and a wide screen matches none of the app's.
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
// jsdom lays nothing out.
Element.prototype.scrollIntoView ??= () => undefined;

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
	root = null;
	localStorage.removeItem("wlp.workspace.filters");
	localStorage.removeItem("wlp.workspace.rail");
	localStorage.removeItem("wlp.workspace.pinned");
	localStorage.removeItem("wlp.workspace.open-quiet");
	localStorage.removeItem("wlp.workspace.folded-owners");
});

afterEach(() => {
	if (root) act(() => root?.unmount());
	host.remove();
	client.dispose();
	saveAuth("mock", null);
});

async function settle(steps = 14): Promise<void> {
	for (let step = 0; step < steps; step++)
		await act(async () => void (await new Promise(resolve => setTimeout(resolve, 2))));
}

async function show(
	path: string,
	items?: "many",
	repoSetup = true,
	setupError = false,
	more: Parameters<typeof createMockClient>[0] = {},
): Promise<void> {
	history.replaceState(null, "", path);
	client = createMockClient({ pace: 0, origin: "http://localhost:5173", items, repoSetup, setupError, ...more });
	saveAuth("mock", ada);
	root = createRoot(host);
	act(() => root?.render(createElement(AppProvider, { client, children: createElement(App) })));
	await settle();
}

const rail = () => host.querySelector('nav.ws-rail[aria-label="Repositories"]') as HTMLElement;
const owners = () =>
	[...rail().querySelectorAll(".ws-rail-group")].map(group => ({
		owner: group.querySelector(".ws-rail-owner-name")?.textContent ?? "",
		// A folded owner keeps its rows mounted (they fold away), inert.
		names: [...group.querySelectorAll(".ws-rail-name")]
			.filter(name => !name.closest("[inert]"))
			.map(name => name.textContent),
	}));
const sections = () =>
	[...rail().querySelectorAll(".ws-rail-group")].map(group => ({
		label: group.querySelector(".ws-rail-label")?.textContent ?? "",
		names: [...group.querySelectorAll("a .ws-rail-name")]
			.filter(name => !name.closest("[inert]"))
			.map(name => name.textContent),
	}));
const quiet = (owner: string) =>
	[...rail().querySelectorAll(".ws-rail-group")]
		.find(group => group.querySelector(".ws-rail-owner-name")?.textContent === owner)
		?.querySelector<HTMLButtonElement>(".ws-rail-more") as HTMLButtonElement;
const row = (name: string) =>
	// A folded row stays mounted (it folds away), inert: it is not there to see.
	[...rail().querySelectorAll<HTMLAnchorElement>("a.ws-rail-row")].find(
		link => link.querySelector(".ws-rail-name")?.textContent === name && !link.closest("[inert]"),
	) as HTMLAnchorElement;
const current = () => rail().querySelector('a.ws-rail-row[aria-current="page"] .ws-rail-name')?.textContent;
const press = (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) =>
	act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })));

describe("the rail", () => {
	it("sorts the repositories by activity under Everything and No repository, each once, with the day's meter at its foot", async () => {
		await show("/?mock=1");
		const tops = [...rail().querySelectorAll(".ws-rail-rows")][0] as HTMLElement;
		expect([...tops.querySelectorAll(".ws-rail-name")].map(name => name.textContent)).toEqual([
			"Everything",
			"No repository",
		]);
		expect(current()).toBe("Everything");
		const all = sections();
		expect(all.map(section => section.label)).toEqual(["Active now", "Recent", "acme"]);
		expect(all[0]?.names).toEqual(expect.arrayContaining(["harbor", "tide-tables"]));
		// Each repository stands once, in the first section it belongs to.
		// Two repositories may share a name (acme/harbor on GitHub, acme/tools/harbor on GitLab): count links.
		const links = [...rail().querySelectorAll<HTMLAnchorElement>(".ws-rail-group a.ws-rail-row")].map(link =>
			link.getAttribute("href"),
		);
		expect(new Set(links).size).toBe(links.length);
		expect(rail().querySelector(".ws-rail-foot")?.textContent).toMatch(/Hosted time today.* kept sandboxes/);
		expect(rail().querySelector(".ws-rail-foot")?.getAttribute("href")).toBe("/usage?mock=1");
	});

	it("shows each repository's state instead of a tile: the drum while it runs, the amber count of what asks, nothing for a quiet one", async () => {
		await show("/");
		const harbor = row("harbor");
		expect(Number(harbor.querySelector(".ws-badge-needs")?.textContent)).toBeGreaterThan(0);
		expect(harbor.querySelector(".ws-state-running")).not.toBeNull();
		expect(harbor.querySelector(".repo-tile")).toBeNull();
		expect(harbor.textContent).toMatch(/needs? you/);
		// Outside its owner's section a row names its owner.
		expect(harbor.querySelector(".ws-rail-owner-prefix")?.textContent).toBe("acme/");
		expect(row("signal-flags").querySelector(".ws-badge-count")).toBeNull();
		expect(row("signal-flags").parentElement?.classList.contains("ws-rail-quiet")).toBe(true);
		expect(harbor.parentElement?.classList.contains("ws-rail-quiet")).toBe(false);
		// Each row has its actions: a pin, a new agent there, and its saved settings.
		const actions = harbor.parentElement?.querySelector(".ws-rail-actions") as HTMLElement;
		expect(actions.querySelector("button")?.getAttribute("aria-label")).toBe("Pin acme/harbor to the top");
		expect([...actions.querySelectorAll("a.ws-rail-action")].map(link => link.getAttribute("href"))).toEqual([
			"/repositories/7101/new",
			"/repositories/7101/settings",
		]);
	});

	it("folds an owner's quiet repositories into one row, which this browser remembers", async () => {
		await show("/");
		const more = quiet("acme");
		expect(more.textContent).toBe("2 quiet");
		expect(more.getAttribute("aria-expanded")).toBe("false");
		expect(row("quay")).toBeUndefined();
		act(() => more.click());
		expect(quiet("acme").getAttribute("aria-expanded")).toBe("true");
		expect(row("quay").querySelector(".ws-badge-saved")?.textContent).toBe("saved");
		expect(row("old-pier")).toBeDefined();
		expect(JSON.parse(localStorage.getItem("wlp.workspace.open-quiet") ?? "[]")).toEqual(["acme"]);
		act(() => quiet("acme").click());
		expect(row("quay")).toBeUndefined();
		expect(localStorage.getItem("wlp.workspace.open-quiet")).toBeNull();
	});

	it("pins a repository to the top from its row, which this browser remembers, and a search shows every match by owner", async () => {
		await show("/");
		const pin = row("signal-flags").parentElement?.querySelector(".ws-rail-actions button") as HTMLButtonElement;
		act(() => pin.click());
		expect(sections()[0]).toEqual({ label: "Pinned", names: ["signal-flags"] });
		expect(
			sections()
				.flatMap(section => section.names)
				.filter(name => name === "signal-flags"),
		).toHaveLength(1);
		expect(JSON.parse(localStorage.getItem("wlp.workspace.pinned") ?? "[]")).toHaveLength(1);
		act(() =>
			(row("signal-flags").parentElement?.querySelector(".ws-rail-actions button") as HTMLButtonElement).click(),
		);
		expect(localStorage.getItem("wlp.workspace.pinned")).toBeNull();
		const search = rail().querySelector(".ws-search input") as HTMLInputElement;
		act(() => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "a");
			search.dispatchEvent(new Event("input", { bubbles: true }));
		});
		// Quiet ones too: a search folds nothing.
		expect(owners().find(group => group.owner === "acme")?.names).toEqual(
			expect.arrayContaining(["harbor", "quay", "old-pier"]),
		);
	});

	it("puts the focus in its search with /, finds by name, opens the first match with Enter, and moves through the rows with the arrow keys", async () => {
		await show("/");
		const search = rail().querySelector(".ws-search input") as HTMLInputElement;
		press("/");
		expect(document.activeElement).toBe(search);
		// In a field, / is a character like any other.
		const composer = host.querySelector(".start textarea") as HTMLTextAreaElement;
		composer.focus();
		press("/", {}, composer);
		expect(document.activeElement).toBe(composer);

		search.focus();
		act(() => {
			const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
			set?.call(search, "tide");
			search.dispatchEvent(new Event("input", { bubbles: true }));
		});
		expect(owners()).toEqual([{ owner: "ada", names: ["tide-tables"] }]);
		press("Enter", {}, search);
		await settle(4);
		expect(location.pathname).toBe("/repositories/7102");

		press("Escape", {}, search);
		expect(owners().length).toBeGreaterThan(1);
		press("ArrowDown", {}, search);
		expect(document.activeElement?.textContent).toMatch(/^Everything/);
		press("ArrowDown", {}, document.activeElement as HTMLElement);
		expect(document.activeElement?.textContent).toMatch(/^No repository/);
		press("End", {}, document.activeElement as HTMLElement);
		expect(document.activeElement).toBe([...rail().querySelectorAll("[data-rail-row]")].at(-1));
		press("Home", {}, document.activeElement as HTMLElement);
		press("ArrowUp", {}, document.activeElement as HTMLElement);
		expect(document.activeElement).toBe(search);
	});

	it("folds away with Ctrl+B and comes back, and the browser remembers it", async () => {
		await show("/");
		press("b", { ctrlKey: true });
		expect(rail().hasAttribute("inert")).toBe(true);
		expect(localStorage.getItem("wlp.workspace.rail")).toBe("folded");
		act(() => (host.querySelector(".ws-unfold") as HTMLButtonElement).click());
		expect(rail().hasAttribute("inert")).toBe(false);
		expect(localStorage.getItem("wlp.workspace.rail")).toBeNull();
	});
});

describe("Everything", () => {
	it("is one feed: Needs you, Working now and Recent, each newest first, the repository a label on each row, and no list by repository", async () => {
		await show("/");
		const pane = host.querySelector(".ws-pane") as HTMLElement;
		expect([...pane.querySelectorAll(".feed-heading")].map(heading => heading.firstChild?.textContent)).toEqual([
			"Needs you",
			"Working now",
			"Recent",
		]);
		expect(pane.textContent).not.toContain("By repository");
		expect(pane.querySelectorAll(".agent-group-head")).toHaveLength(0);
		for (const section of pane.querySelectorAll(".feed")) {
			const times = [...section.querySelectorAll(".feed-time")].map(time =>
				Date.parse(time.getAttribute("datetime") ?? ""),
			);
			expect(times).toEqual([...times].sort((a, b) => b - a));
		}
		// What asks: Answer for an agent, Open for a work item; each with its repository's tile and name, or none.
		const needs = pane.querySelector(".feed-needs") as HTMLElement;
		for (const row of needs.querySelectorAll(".feed-row"))
			expect(row.querySelector(".feed-button")?.textContent).toBe(
				(row as HTMLElement).dataset.kind === "agent" ? "Answer" : "Open",
			);
		expect(needs.querySelectorAll(".feed-row").length).toBeGreaterThan(0);
		const itemRow = needs.querySelector('.feed-row[data-kind="item"]') as HTMLElement;
		expect(itemRow.querySelector(".feed-repo .repo-tile")).not.toBeNull();
		// What it asks is the shared long-text clamp, at two lines, under the agent's line.
		const asked = itemRow.querySelector(".feed-main .long-text-body") as HTMLElement;
		expect(asked.dataset.clamped).toBe("true");
		expect(asked.style.getPropertyValue("--lines")).toBe("2");
		expect(itemRow.querySelector(".feed-repo")?.getAttribute("href")).toMatch(/^\/repositories\/\d+$/);
		// The filter sits on Recent's heading.
		expect(pane.querySelector(".feed-recent .ws-filter-button")).not.toBeNull();
	});
});

describe("a repository's old addresses", () => {
	it("land in the Agents home with the repository chosen, its head, composer and overview", async () => {
		await show("/repositories/7101");
		expect(current()).toBe("harbor");
		expect(host.querySelector(".ws-head .ws-owner")?.textContent).toBe("acme");
		expect(host.querySelector(".ws-head .ws-title")?.textContent).toBe("harbor");
		expect(host.querySelector(".ws-start .start textarea")).not.toBeNull();
		expect([...host.querySelectorAll('[role="tab"]')].map(tab => tab.textContent?.replace(/\d+$/, ""))).toEqual([
			"Overview",
			"Agents",
			"Work items",
		]);
		expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Overview");
		// Not onboarded yet: the card lists the four steps with what is saved, and the head says so beside the name.
		expect(host.querySelector(".ws-head .stage-chip")?.textContent).toBe("Needs onboarding");
		expect(host.querySelector(".ws-head .stage-chip")?.getAttribute("href")).toBe("#repo-setup");
		const setup = host.querySelector("#repo-setup")!;
		for (const words of [
			"Onboard this repository",
			"Install on a fresh checkout",
			"Learn how the code fits together",
			"Your saved setup command runs on a fresh checkout.",
			"Your 2 saved checks must pass in five minutes or less.",
			"Write the guide and open a pull request",
		])
			expect(setup.textContent).toContain(words);
		expect([...setup.querySelectorAll("button")].some(b => b.textContent === "Start setup")).toBe(true);
		expect(host.querySelector("#repo-agents")).not.toBeNull();
		expect(host.querySelector(".ws-items")).not.toBeNull();
		expect(document.title).toBe("acme/harbor · Windlass");
		// The bar says the page is part of Agents.
		expect(host.querySelector('nav[aria-label="Main"] a[aria-current="page"]')?.textContent).toMatch(/^Agents/);
	});

	it("offers small-plan approval once clean items and a working setup earn it", async () => {
		await show("/repositories/7101", "many");
		const setup = host.querySelector("#repo-setup")!;
		const offer = () =>
			[...setup.querySelectorAll("label")].find(l => l.textContent?.includes("This repo earned Small plans"));
		expect(offer()).toBeUndefined();
		const start = [...setup.querySelectorAll("button")].find(b => b.textContent === "Start setup") as HTMLButtonElement;
		await act(async () => start.click());
		await settle();
		// The run opened the guide pull request: the card asks for its review and offers what the record earned.
		expect(setup.textContent).toContain("Your guide is ready to review");
		expect(setup.querySelector(".rob-kicker")?.textContent).toBe("Setup finished");
		expect(setup.textContent).not.toMatch(/Step \d of \d|MCP/);
		expect(setup.querySelector(".rob-foot a")?.textContent).toMatch(/^Review pull request #42/);
		expect(host.querySelector(".ws-head .stage-chip")?.textContent).toBe("Guide to review");
		// The wiring pass ran on an ACP agent: the review says it was read-only by instruction only.
		expect(setup.querySelector(".rob-readonly")?.textContent).toBe(
			"Code reading was read-only by instruction only: the agent could run commands.",
		);
		const toggle = offer()!.querySelector("input")!;
		expect(toggle.checked).toBe(false);
		await act(async () => toggle.click());
		await settle();
		expect(offer()).toBeUndefined();
		expect((await client.user(ada).repository(7101)).defaults.autoApprovePlans).toBe(true);
	});

	it("leave Repo setup out where the deployment does not offer it", async () => {
		await show("/repositories/7101", "many", false);
		expect(host.querySelector(".ws-head .ws-title")?.textContent).toBe("harbor");
		expect(host.querySelector("#repo-setup")).toBeNull();
		expect(host.textContent).not.toContain("Review earned settings");
		expect(host.querySelector(".stage-chip")).toBeNull();
		expect(host.querySelector("#repo-agents")).not.toBeNull();
	});

	it("that finished onboarding say agents can work there, with health and what is worth fixing", async () => {
		await show("/repositories/7106");
		expect(host.querySelector(".ws-head .stage-chip")?.textContent).toBe("Ready");
		const setup = host.querySelector("#repo-setup")!;
		for (const words of [
			"Agents can work here",
			"Trust level",
			"Merged",
			"Pull request #18",
			"94% green",
			"Worth fixing",
		])
			expect(setup.textContent).toContain(words);
		const flaky = [...setup.querySelectorAll(".rob-fix li")].find(li => li.textContent?.includes("e2e (macos)"))!;
		act(() => (flaky.querySelector("button") as HTMLButtonElement).click());
		await settle();
		expect(flaky.querySelector("a")?.textContent).toBe("Open work item");
		// The history the old section led with is still there, folded, with how the code was read.
		const fold = setup.querySelector(".rob-more")!;
		expect(fold.textContent).toContain("CI history (30 days): 94% green on main");
		expect(fold.querySelector(".rob-readonly")?.textContent).toBe(
			"Code reading was read-only by its tools: the agent could only list and read files.",
		);
	});

	it("whose weekly setup runs are on can turn them off from the fold", async () => {
		await show("/repositories/7106");
		const weekly = () =>
			[...host.querySelectorAll("#repo-setup .rob-more label")]
				.find(l => l.textContent?.includes("Run setup weekly"))!
				.querySelector("input") as HTMLInputElement;
		expect(weekly().checked).toBe(true);
		await act(async () => weekly().click());
		await settle();
		expect((await client.user(ada).repository(7106)).readiness.weekly).toBe(false);
		expect(weekly().checked).toBe(false);
	});

	it("whose setup failed say so with the server's words and offer to run it again", async () => {
		await show("/repositories/7108");
		expect(host.querySelector(".ws-head .stage-chip")?.textContent).toBe("Setup failed");
		const setup = host.querySelector("#repo-setup")!;
		expect(setup.querySelector("h2")?.textContent).toBe("Setup did not finish");
		expect(setup.querySelector(".rob-failure")?.textContent).toContain("Nothing on this account pays for Claude Code");
		expect(setup.textContent).not.toContain("Agents can work here");
		expect(setup.textContent).not.toContain("Guide merged");
		expect([...setup.querySelectorAll("button")].some(b => b.textContent === "Run setup again")).toBe(true);
		// The weekly switch saved before the refusal is still there to turn off.
		expect(setup.querySelector(".rob-more")?.textContent).toContain("Run setup weekly");
	});

	it("whose setup run loses its push answer show the failed card, not Ready", async () => {
		await show("/repositories/7101", undefined, true, true);
		const setup = host.querySelector("#repo-setup")!;
		const start = [...setup.querySelectorAll("button")].find(b => b.textContent === "Start setup") as HTMLButtonElement;
		await act(async () => start.click());
		await settle();
		expect(host.querySelector(".ws-head .stage-chip")?.textContent).toBe("Setup failed");
		expect(setup.querySelector(".rob-failure")?.textContent).toContain(
			"The push may not have completed. Run setup again.",
		);
		expect(setup.querySelector(".rob-tiles")).toBeNull();
	});

	it("whose guide pull request was closed unmerged ask for setup again, not Ready", async () => {
		await show("/repositories/7109");
		expect(host.querySelector(".ws-head .stage-chip")?.textContent).toBe("Guide not merged");
		const setup = host.querySelector("#repo-setup")!;
		expect(setup.querySelector("h2")?.textContent).toBe("The last guide pull request was closed without merging");
		expect(setup.textContent).toContain("Closed pull request #31");
		expect(setup.textContent).not.toContain("Guide merged");
		const again = [...setup.querySelectorAll("button")].find(
			b => b.textContent === "Run setup again",
		) as HTMLButtonElement;
		await act(async () => again.click());
		await settle();
		// The new run opens a new pull request rather than reusing the closed one.
		expect(host.querySelector(".ws-head .stage-chip")?.textContent).toBe("Guide to review");
		expect(setup.querySelector(".rob-foot a")?.textContent).toMatch(/^Review pull request #32/);
	});

	it("are offered for onboarding on Home, by way of Connections while nothing can run an agent", async () => {
		await show("/", undefined, true, false, { machine: "none" });
		const action = () => host.querySelector(".home-onboard .home-onboard-actions a") as HTMLAnchorElement;
		expect(action().textContent).toBe("Connect an agent first");
		expect(action().getAttribute("href")).toBe("/connections");
		expect(host.querySelector(".home-onboard-actions span")?.textContent).toContain(
			"no plan, key or signed-in machine",
		);
		await show2("/", { claudePlan: true });
		expect(action().textContent).toMatch(/^Set up /);
		expect(action().getAttribute("href")).toMatch(/^\/repositories\/\d+$/);
	});

	it("open its saved settings and its pull requests in the same place, with the way back to the overview", async () => {
		await show("/repositories/7101/settings");
		expect(current()).toBe("harbor");
		expect(
			host.querySelector(".repo-saved, #defaults, [id='repo-defaults']") ??
				host.querySelector(".ws-pane .usage-section"),
		).not.toBeNull();
		expect(host.querySelector('.ws-head-actions a[aria-current="page"]')?.textContent).toBe("Saved settings");
		expect(host.querySelector(".ws-back a")?.getAttribute("href")).toBe("/repositories/7101");
		expect(document.title).toBe("acme/harbor · Settings · Windlass");
		// The setup card is on the overview, so the chip leads there rather than to this view's own setup section.
		expect(host.querySelector(".ws-head .stage-chip")?.getAttribute("href")).toBe("/repositories/7101");
		act(() => (host.querySelector(".ws-head-actions a") as HTMLAnchorElement).click());
		await settle(4);
		expect(location.pathname).toBe("/repositories/7101/pulls");
		expect(host.querySelector("#repo-pulls")?.textContent).toMatch(/^Open pull requests/);
	});

	it("that launched a new agent there now show it, with the composer focused", async () => {
		await show("/repositories/7101/new");
		expect(current()).toBe("harbor");
		expect(document.activeElement).toBe(host.querySelector(".ws-start .start textarea"));
		await show2("/repositories/7101/settings/new");
		expect(current()).toBe("harbor");
	});

	it("/repositories/none shows the agents on no repository", async () => {
		await show("/repositories/none");
		expect(current()).toBe("No repository");
		expect(host.querySelector(".ws-pane h1")?.textContent).toBe("No repository");
		expect(host.querySelectorAll(".agent-group-head")).toHaveLength(0);
	});
});

/** A second address in the same test: the first app is taken down first. */
async function show2(path: string, more?: Parameters<typeof createMockClient>[0]): Promise<void> {
	if (root) act(() => root?.unmount());
	client.dispose();
	await show(path, undefined, true, false, more);
}

describe("the filters", () => {
	const menuRow = (label: string) =>
		[
			...document.querySelectorAll<HTMLElement>(
				'[role="menuitemcheckbox"], [role="menuitemradio"], [role="menuitem"], [role="option"]',
			),
		].find(element => element.textContent?.includes(label)) as HTMLElement;

	it("are chosen from the list's header, narrow the rail and the lists, and are remembered by the browser", async () => {
		await show("/repositories/7101");
		const before = owners().flatMap(group => group.names);
		const button = host.querySelector(".ws-tabs-row .ws-filter-button") as HTMLButtonElement;
		expect(button.textContent).toBe("Filter");
		act(() => button.click());
		await settle(2);
		for (const group of ["Status", "Agent", "Runs on", "Kind"]) expect(document.body.textContent).toContain(group);
		act(() => menuRow("Needs you").click());
		await settle(2);
		expect(JSON.parse(localStorage.getItem("wlp.workspace.filters") ?? "{}")).toMatchObject({ status: ["needs"] });
		// The saved-only repositories have nothing that asks: they leave the rail.
		const after = owners().flatMap(group => group.names);
		expect(after.length).toBeLessThan(before.length);
		expect(after).not.toContain("quay");
		// The chosen repository stays.
		expect(after).toContain("harbor");
		// Every work item left on the overview asks something.
		const tags = [...host.querySelectorAll(".ws-items .ws-tag")].map(tag => tag.textContent);
		expect(tags.length).toBeGreaterThan(0);
		expect(new Set(tags)).toEqual(new Set(["Needs you"]));
		expect([...host.querySelectorAll(".ws-chip")].map(chip => chip.textContent)).toEqual(["Needs you"]);
	});

	it("come back as the browser kept them, show in the rail's button, and each chip takes its filter off", async () => {
		localStorage.setItem("wlp.workspace.filters", JSON.stringify({ status: [], agent: [], place: [], kind: ["item"] }));
		await show("/");
		expect(rail().querySelector(".ws-filter-button")?.getAttribute("aria-label")).toBe("Filter, 1 on");
		// Only work items: no agent stands in the feed.
		expect(host.querySelectorAll('.feed-row[data-kind="item"]').length).toBeGreaterThan(0);
		expect(host.querySelectorAll('.feed-row[data-kind="agent"]')).toHaveLength(0);
		const chip = host.querySelector(".ws-chip") as HTMLButtonElement;
		expect(chip.textContent).toBe("Work items");
		act(() => chip.click());
		await settle(2);
		expect(localStorage.getItem("wlp.workspace.filters")).toBeNull();
		expect(host.querySelectorAll('.feed-row[data-kind="agent"]').length).toBeGreaterThan(0);
		expect(rail().querySelector(".ws-filter-button")?.getAttribute("aria-label")).toBe("Filter");
	});

	it("start with none where the browser keeps nothing", async () => {
		const original = Storage.prototype.getItem;
		const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
			if (key.startsWith("wlp.workspace")) throw new Error("SecurityError");
			return original.call(this, key);
		});
		try {
			await show("/");
		} finally {
			get.mockRestore();
		}
		expect(host.querySelectorAll(".ws-chip")).toHaveLength(0);
	});
});
