/**
 * Routing by URL with the History API: sign-in, the Factory at `/` with its filters, a repository's open pull
 * requests and saved settings, the usage page, the account's settings and machines, a session by its ID, a work item
 * by its ID, and the public docs. A reload stays on the same screen; `?mock=1` is carried from one address to the next.
 */
import { readRepoAddress } from "../../../server/src/codehost/ref.js";
import { githubId } from "../../../server/src/github/ids.js";
import { SOURCE_IDS } from "../../../server/src/sources/types.js";
import { type GithubId, type ItemSummary, isPlanProvider, type PlanProvider, type RepoAddress } from "@contract";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { routeLabel } from "./nav";

export type Route =
	/**
	 * One repository of the user's GitHub connection: its open pull requests, or what is kept for it ("settings").
	 * `section` opens the settings at one of theirs, as the address's fragment. The repository's work is the Factory's.
	 */
	| { name: "repository"; id: GithubId; view: RepositoryPaneView; section?: RepositorySection }
	/** The user's sandbox time and kept sandboxes. */
	| { name: "usage" }
	/** What the user keeps for their account, whatever the repository: defaults, their own MCP servers, and those servers' secrets. */
	| { name: "settings"; section?: "settings-models" | "settings-github" | "settings-integrations" }
	/** Free and Pro side by side, with the way to upgrade: where the deployment has billing (`PlatformInfo.billing`). */
	| { name: "plans" }
	/**
	 * Each agent and every place it can run, and what pays for it: plans, keys and machines' own sign-ins. `section`
	 * names one agent's cell or card as the fragment (`connectionCell`), which the page scrolls to and marks.
	 */
	| { name: "connections"; section?: string }
	/** The user's own machines. With `add`, the dialog that pairs one is open: the address a runner prints with its code. */
	| { name: "machines"; add?: boolean }
	| { name: "signin" }
	| { name: "session"; id: string }
	/** A work item: where it is, what it waits for, what it asks, its verdicts and its cost. */
	| { name: "item"; id: string }
	/**
	 * The Factory, at `/`: the user's agents and work items across repositories, by what their person must do.
	 * `repository` and `from` filter it (`?repository=`, `?from=`); `none`, the agents on no repository (`?repository=none`).
	 * `section: "repo-setup"` opens the filtered repository's setup card, as the fragment.
	 */
	| { name: "factory"; repository?: RepoAddress; none?: true; from?: ItemSource; section?: "repo-setup" }
	/**
	 * Approves the connect command's request in a terminal: `code` is the one the terminal shows (`?code=`), `plan`
	 * the plan it connects (`?plan=`), or `kind: "machine"` a machine it pairs (`?kind=machine`).
	 */
	| { name: "connect"; code?: string; plan?: PlanProvider; kind?: "machine" }
	/** The public docs: `slug` names the page ("" for the overview), `section` one of its headings, as the fragment. */
	| { name: "docs"; slug: string; section?: string }
	| { name: "notfound" };

/** How a work item was filed, as the Factory page filters by it. */
export type ItemSource = ItemSummary["source"];
export const ITEM_SOURCES: readonly ItemSource[] = ["web", "api", ...SOURCE_IDS];

/** A repository's own pages, each at its own address. */
export const REPOSITORY_VIEWS = ["pulls", "settings"] as const;
export type RepositoryPaneView = (typeof REPOSITORY_VIEWS)[number];

/** The sections of a repository's settings a link can open at, in the order the page has them. */
export const REPOSITORY_SECTIONS = [
	"defaults",
	"screenshots",
	"autonomy",
	"setup",
	"checks",
	"network",
	"secrets",
	"servers",
	"forget",
] as const;
export type RepositorySection = (typeof REPOSITORY_SECTIONS)[number];

/** The section the address's fragment names, on a repository's settings; null when it names none. */
export function sectionOf(hash: string): RepositorySection | null {
	return REPOSITORY_SECTIONS.find(section => `#${section}` === hash) ?? null;
}

/** The address's query (`location.search`) is read for the Factory page's filters only. */
export function parseRoute(pathname: string, search = ""): Route {
	const path = pathname.replace(/\/+$/, "") || "/";
	if (path === "/") {
		const query = new URLSearchParams(search);
		const none = query.get("repository") === "none";
		const repository = none ? null : readRepoAddress(query.get("repository") ?? "");
		const from = ITEM_SOURCES.find(source => source === query.get("from"));
		return {
			name: "factory",
			...(repository !== null ? { repository } : {}),
			...(none ? { none: true as const } : {}),
			...(from ? { from } : {}),
		};
	}
	if (path === "/usage") return { name: "usage" };
	if (path === "/settings") return { name: "settings" };
	if (path === "/plans") return { name: "plans" };
	if (path === "/connections") return { name: "connections" };
	if (path === "/machines") return { name: "machines" };
	if (path === "/machines/add") return { name: "machines", add: true };
	if (path === "/signin") return { name: "signin" };
	if (path === "/connect") {
		const query = new URLSearchParams(search);
		const code = query.get("code");
		const plan = query.get("plan");
		return {
			name: "connect",
			...(code ? { code } : {}),
			...(isPlanProvider(plan) ? { plan } : {}),
			...(query.get("kind") === "machine" ? { kind: "machine" as const } : {}),
		};
	}
	if (path === "/docs") return { name: "docs", slug: "" };
	const docs = /^\/docs\/([^/]+)$/.exec(path);
	if (docs?.[1]) return { name: "docs", slug: docs[1] };
	const repository = /^\/repositories\/([1-9][0-9]{0,18})\/(pulls|settings)$/.exec(path);
	if (repository?.[1]) {
		const id = githubId(repository[1]);
		const view = REPOSITORY_VIEWS.find(one => one === repository[2]);
		return id === null || !view ? { name: "notfound" } : { name: "repository", id, view };
	}
	const session = /^\/agents\/([^/]+)$/.exec(path);
	if (session?.[1]) return { name: "session", id: decodeURIComponent(session[1]) };
	const item = /^\/items\/([^/]+)$/.exec(path);
	if (item?.[1]) return { name: "item", id: decodeURIComponent(item[1]) };
	return { name: "notfound" };
}

function pathOf(route: Route): string {
	switch (route.name) {
		case "repository":
			return `/repositories/${route.id}/${route.section ? "settings" : route.view}`;
		case "usage":
			return "/usage";
		case "settings":
			return "/settings";
		case "plans":
			return "/plans";
		case "connections":
			return "/connections";
		case "machines":
			return route.add ? "/machines/add" : "/machines";
		case "signin":
			return "/signin";
		case "session":
			return `/agents/${encodeURIComponent(route.id)}`;
		case "item":
			return `/items/${encodeURIComponent(route.id)}`;
		case "factory":
			return "/";
		case "connect":
			return "/connect";
		case "docs":
			return route.slug === "" ? "/docs" : `/docs/${route.slug}`;
		case "notfound":
			return "/404";
	}
}

export function href(route: Route): string {
	const mock = new URLSearchParams(location.search).get("mock");
	const query = new URLSearchParams();
	if (route.name === "factory" && (route.repository !== undefined || route.none))
		query.set("repository", route.none ? "none" : String(route.repository));
	if (route.name === "factory" && route.from) query.set("from", route.from);
	if (route.name === "connect" && route.code) query.set("code", route.code);
	if (route.name === "connect" && route.plan) query.set("plan", route.plan);
	if (route.name === "connect" && route.kind) query.set("kind", route.kind);
	if (mock !== null) query.set("mock", mock);
	const fragment =
		(route.name === "repository" ||
			route.name === "factory" ||
			route.name === "docs" ||
			route.name === "settings" ||
			route.name === "connections") &&
		route.section
			? `#${route.section}`
			: "";
	const search = query.toString();
	return pathOf(route) + (search ? `?${search}` : "") + fragment;
}

const LAST_APP_PAGE = "wlp.lastAppPage";

const navigationHash = () =>
	/^#(?:github|linear|jira|slack|link)(?:-error)?=/.test(location.hash) ? "" : location.hash;

export function rememberAppPage(): void {
	const page = parseRoute(location.pathname).name;
	if (page === "docs" || page === "notfound") return;
	try {
		// Login and integration callbacks can carry one-time credentials.
		const search = page === "signin" ? new URL(href({ name: "signin" }), location.origin).search : location.search;
		sessionStorage.setItem(LAST_APP_PAGE, location.pathname + search + navigationHash());
	} catch {
		// Storage may be disabled.
	}
}

export function lastAppHref(): string {
	try {
		const saved = sessionStorage.getItem(LAST_APP_PAGE);
		if (saved?.startsWith("/") && new URL(saved, location.origin).origin === location.origin) return saved;
	} catch {
		// A fresh tab or unavailable storage falls back to the app's home.
	}
	return href({ name: "factory" });
}

const AFTER_SIGNIN = "wlp.afterSignIn";

/** The connect page sends a signed-out visitor to sign in; this keeps the page (and its code) to come back to. */
export function returnAfterSignIn(): void {
	try {
		sessionStorage.setItem(AFTER_SIGNIN, location.pathname + location.search);
	} catch {
		// Storage may be disabled: the visitor lands on the home page and runs the command again.
	}
}

/** The page kept by `returnAfterSignIn`, once; null when there is none. Only the connect page is taken back to. */
export function takeReturnAfterSignIn(): Route | null {
	try {
		const saved = sessionStorage.getItem(AFTER_SIGNIN);
		sessionStorage.removeItem(AFTER_SIGNIN);
		if (!saved?.startsWith("/")) return null;
		const url = new URL(saved, location.origin);
		const route = parseRoute(url.pathname, url.search);
		return url.origin === location.origin && route.name === "connect" ? route : null;
	} catch {
		return null;
	}
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	window.addEventListener("popstate", listener);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("popstate", listener);
	};
}

/** The page a pushed entry was left from, kept in its history state: the back control's way and words. */
export interface PageFrom {
	href: string;
	label: string;
}

const here = () => location.pathname + location.search + location.hash;

/** What each page called itself, by its address, for the back control of the page opened from it. */
const labels = new Map<string, string>();

/** Names the page you are on for the back control of the next one ("Factory · tide-tables", an item's title). */
export function usePageLabel(label: string | null | undefined): void {
	const route = useRoute();
	const hash = useHash();
	useEffect(() => {
		if (label) labels.set(here(), label);
	}, [label, route, hash]);
}

/** What the entry you are on keeps: where it was opened from, its scroll, and what a page put there (`useHistoryState`). */
function entryState(): Record<string, unknown> {
	const state: unknown = history.state;
	return state !== null && typeof state === "object" ? (state as Record<string, unknown>) : {};
}

/**
 * Pushes a page, or replaces the one you are on (a filter's change, which keeps where it was opened
 * from). A push first writes the scroll into the entry it leaves, and gives the new one `from`: the
 * page left and what it called itself. A new page starts at the top.
 */
export function navigate(route: Route, options: { replace?: boolean } = {}): void {
	const target = href(route);
	const current = location.pathname + location.search + navigationHash();
	if (target === current) return;
	if (route.name === "docs") rememberAppPage();
	if (options.replace) history.replaceState({ from: entryState().from }, "", target);
	else {
		history.replaceState({ ...entryState(), scroll: window.scrollY }, "", current);
		const from: PageFrom = {
			href: current,
			label: labels.get(current) ?? routeLabel(parseRoute(location.pathname, location.search)),
		};
		history.pushState({ from, fromPage: parseRoute(location.pathname).name }, "", target);
		window.scrollTo?.(0, 0);
	}
	for (const listener of listeners) listener();
}

/** A click the app handles: not one that opens a new tab or window. */
const plainClick = (event: React.MouseEvent) =>
	!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** Where the entry you are on was opened from, when an app link opened it. */
export function pageFrom(): PageFrom | null {
	const from = entryState().from as PageFrom | undefined;
	return from && typeof from.href === "string" && typeof from.label === "string" ? from : null;
}

/**
 * The header's back control: back to where you came from (the browser's own back, so the history and
 * the scroll stay right), or on a direct visit, a reload in a new tab or a page opened by a filter's
 * change, to `fallback`, the trail's parent. Null where neither is.
 */
export function useBack(
	fallback: { route: Route; label: string } | null,
): { label: string; href: string; onClick(event: React.MouseEvent<HTMLAnchorElement>): void } | null {
	useRoute();
	const from = pageFrom();
	if (from) {
		return {
			label: from.label,
			href: from.href,
			onClick: event => {
				if (!plainClick(event)) return;
				event.preventDefault();
				history.back();
			},
		};
	}
	return fallback ? { label: fallback.label, ...linkProps(fallback.route) } : null;
}

/**
 * A page's state that Back brings back (groups shown in full, a fold opened): kept in the history
 * entry under `key`, read once when the page opens, written on each change.
 */
export function useHistoryState<T>(key: string, initial: T): [T, (next: T) => void] {
	const [value, setValue] = useState<T>(() => (key in entryState() ? (entryState()[key] as T) : initial));
	const set = useCallback(
		(next: T) => {
			setValue(next);
			history.replaceState({ ...entryState(), [key]: next }, "", here());
		},
		[key],
	);
	return [value, set];
}

let restoring = 0;

/** Scrolls to `top` once the page is tall enough for it, trying for a second and a half while its lists arrive. */
function restoreScroll(top: unknown): void {
	const mine = ++restoring;
	const target = typeof top === "number" && top > 0 ? top : 0;
	let frames = 0;
	const step = () => {
		if (mine !== restoring) return;
		const room = document.documentElement.scrollHeight - window.innerHeight;
		if (room >= target - 1 || ++frames > 90) {
			window.scrollTo(0, target);
			return;
		}
		requestAnimationFrame(step);
	};
	step();
}

/**
 * The scroll is the app's to keep: Back and Forward bring back each entry's own, once its lists have
 * rendered, and a reload its last. Called once, at start.
 */
export function keepScroll(): void {
	if ("scrollRestoration" in history) history.scrollRestoration = "manual";
	window.addEventListener("popstate", () => restoreScroll(entryState().scroll));
	window.addEventListener("pagehide", () =>
		history.replaceState({ ...entryState(), scroll: window.scrollY }, "", here()),
	);
	// A user's own scroll stops a restore still waiting for the page to grow.
	window.addEventListener("wheel", () => restoring++, { passive: true });
	window.addEventListener("touchmove", () => restoring++, { passive: true });
	restoreScroll(entryState().scroll);
}

let cachedPath = "";
let cachedRoute: Route = { name: "factory" };

export function useRoute(): Route {
	return useSyncExternalStore(subscribe, () => {
		const path = location.pathname + location.search;
		if (path !== cachedPath) {
			cachedPath = path;
			cachedRoute = parseRoute(location.pathname, location.search);
		}
		return cachedRoute;
	});
}

function subscribeHash(listener: () => void): () => void {
	const unsubscribe = subscribe(listener);
	window.addEventListener("hashchange", listener);
	return () => {
		unsubscribe();
		window.removeEventListener("hashchange", listener);
	};
}

/** The address's fragment ("#checks"), as `navigate`, the back button or an edit of the address changes it. */
export function useHash(): string {
	return useSyncExternalStore(subscribeHash, () => location.hash);
}

/**
 * Props for an anchor that navigates without a page load, and still opens in a new tab on a modified click.
 * `replace`: a link that changes what the page shows (a filter), not the page, replaces the entry you are on.
 */
export function linkProps(
	route: Route,
	options: { replace?: boolean } = {},
): { href: string; onClick: (event: React.MouseEvent<HTMLAnchorElement>) => void } {
	return {
		href: href(route),
		onClick: event => {
			if (!plainClick(event)) return;
			event.preventDefault();
			navigate(route, options);
		},
	};
}
