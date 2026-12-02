/**
 * The repository as the place a user's agents are gathered under: how the list of agents is grouped,
 * how much of a long group is shown, and which pull requests a repository's page lists.
 *
 * Everything here is worked out from what the web app already holds: the summaries of the user's
 * sessions, as their actor broadcasts them, and the deployment's own information.
 * Nothing is asked of GitHub or of a sandbox to draw a list.
 */
import {
	MAX_TITLE_CHARS,
	type GithubId,
	type ItemFeed,
	type ItemSummary,
	type PullRequestInfo,
	type RepoAddress,
	type SessionRepository,
	type SessionSummary,
} from "@contract";
import { keyOf } from "../../../server/src/codehost/ref.js";

// ---- the user's own agents, and the sessions of their work items -------------------------------------

/**
 * The user's own agents: their sessions that are not a work item's. Each work item has a session of
 * its own among the user's sessions (`SessionSummary.item`); it is part of its item, and is reached
 * from the item's row and page, so no list of agents shows it a second time.
 */
export const ownAgents = (sessions: readonly SessionSummary[]): SessionSummary[] =>
	sessions.filter(session => session.item === undefined);

/**
 * What is at work, in the parts the Factory's header names. `ceilinged` is what the server counts against
 * the ceiling on running turns (`FactoryLimits.runningTurns`, server/src/actors/user.ts,
 * `internalAcquireRun`): the user's own agents at work on this platform's sandboxes, and every work
 * item's turn wherever it runs. `items` is how many of those are work items'. `onMachines`: the user's
 * own agents at work on their machines, which are not counted against it.
 */
export function workingCounts(sessions: readonly SessionSummary[]): {
	ceilinged: number;
	items: number;
	onMachines: number;
} {
	let ceilinged = 0;
	let items = 0;
	let onMachines = 0;
	for (const session of sessions) {
		if (session.status === "idle" && (!session.item?.reviewer || session.item.reviewer.status === "idle")) continue;
		// The ceiling is on hosted sandboxes only: whatever runs on the user's machines, item or not, is theirs to bound.
		if (typeof session.place === "object") onMachines += 1;
		else {
			ceilinged += 1;
			if (session.item !== undefined) items += 1;
		}
	}
	return { ceilinged, items, onMachines };
}

/** "3 of 6 working, 2 of them work items": what `workingCounts` counts against the ceiling, said of the whole when it is known. */
export function workingWords(
	{ ceilinged, items }: { ceilinged: number; items: number },
	ceiling: number | null,
): string {
	const head = `${ceiling === null ? ceilinged : `${ceilinged} of ${ceiling}`} working`;
	if (items === 0) return head;
	if (items === ceilinged) return `${head}, ${items === 1 ? "a work item" : "all work items"}`;
	return `${head}, ${items} of them ${items === 1 ? "a work item" : "work items"}`;
}

// ---- the list of agents, grouped -------------------------------------------------------------------

/** The agents on one repository of the user's GitHub connection, or those on none. */
export interface SessionGroup {
	/** The repository's key (`keyOf`): "github:<id>", "gitlab:<id>", or "none" for the agents that are not on a repository of the connection. */
	key: string;
	/** The repository as the group's newest session has it: a rename shows once one is launched after it. Null for the group "none". */
	repository: SessionRepository | null;
	/** The user's own agents on it (`ownAgents`), the most recently used first: by the last prompt or turn end. */
	sessions: SessionSummary[];
	/** How many work items' sessions are on it. They are not in `sessions`; a repository that has only them still has its group, which leads to its page. */
	items: number;
	/** When the group was last used: its first agent's time, or its newest work item session's where it has no agent. */
	usedAt: number;
	/** How many of its agents are at work, and how many of those wait on their user. */
	working: number;
	waiting: number;
}

export const NO_REPOSITORY = "none";

const byUse = (a: SessionSummary, b: SessionSummary) =>
	b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1);

/**
 * The agents under their repositories: the repository that was used last comes first, and the agents
 * that are on no repository of the GitHub connection (none at all, or a pasted address) come last, as
 * a group of their own. Within a group the agent that was used last comes first. The sessions of work
 * items are not among a group's agents, and are only counted (`SessionGroup.items`).
 */
export function groupSessions(sessions: readonly SessionSummary[]): SessionGroup[] {
	const groups = new Map<string, SessionGroup>();
	/** When the session a group's repository is named after was launched. */
	const namedAt = new Map<string, number>();
	for (const session of [...sessions].sort(byUse)) {
		const repository = session.repository ?? null;
		const key = repository ? keyOf(repository) : NO_REPOSITORY;
		const ofItem = session.item !== undefined;
		let group = groups.get(key);
		if (!group) {
			group = { key, repository, sessions: [], items: 0, usedAt: session.updatedAt, working: 0, waiting: 0 };
			groups.set(key, group);
			namedAt.set(key, session.createdAt);
		} else if (repository && session.createdAt > (namedAt.get(key) ?? 0)) {
			// The name a repository goes by is the one its newest session was launched under.
			group.repository = repository;
			namedAt.set(key, session.createdAt);
		}
		if (ofItem) {
			group.items += 1;
			continue;
		}
		// The sessions come most recently used first: the first agent is when the group was used.
		if (group.sessions.length === 0) group.usedAt = session.updatedAt;
		group.sessions.push(session);
		if (session.status !== "idle") group.working += 1;
		if (session.status === "waiting") group.waiting += 1;
	}
	return [...groups.values()].sort(
		(a, b) =>
			Number(a.key === NO_REPOSITORY) - Number(b.key === NO_REPOSITORY) ||
			b.usedAt - a.usedAt ||
			(a.key < b.key ? -1 : 1),
	);
}

/** How many agents of a group are shown before the rest is folded away, where there are several groups, and where there is one. */
export const GROUP_SHOWN = 6;
export const LONE_GROUP_SHOWN = 20;
/** A fold that would hide this few is not worth its line. */
const FOLD_AT_LEAST = 3;

/**
 * What of a group is shown while it is folded: its first `limit` agents, and beyond them every agent
 * that is at work or waits on its user, which is never hidden. `hidden` is how many are left out, and
 * is 0 when the group is short enough to be shown whole.
 */
export function foldGroup(
	sessions: readonly SessionSummary[],
	limit: number,
): { shown: SessionSummary[]; hidden: number } {
	const shown = sessions.filter((session, index) => index < limit || session.status !== "idle");
	const hidden = sessions.length - shown.length;
	return hidden < FOLD_AT_LEAST ? { shown: [...sessions], hidden: 0 } : { shown, hidden };
}

/** How many agents a folded group shows, given how many groups the list has. */
export const shownLimit = (groups: number) => (groups <= 1 ? LONE_GROUP_SHOWN : GROUP_SHOWN);

// ---- a repository's page ---------------------------------------------------------------------------

/** "owner/name". */
export const repositoryName = (repository: Pick<SessionRepository, "owner" | "name">) =>
	`${repository.owner}/${repository.name}`;

// ---- the work items' counts -------------------------------------------------------------------------

/** What a list of work items is kept to: one repository, one way of filing (the Factory's filters). */
export interface FeedFilters {
	repository?: RepoAddress;
	from?: ItemSummary["source"];
}

/**
 * How many work items the user has under the filters, by where they stand, from the live feed's counts
 * (`ItemFeed.counts`): the feed carries only the newest ended items, so the ended ones are never
 * counted by its rows. Zero everywhere until the feed is read.
 */
export function feedCounts(
	feed: ItemFeed | null,
	filters: FeedFilters = {},
): { open: number; done: number; failed: number; cancelled: number; ended: number; total: number } {
	const sum = { open: 0, done: 0, failed: 0, cancelled: 0, ended: 0, total: 0 };
	for (const row of feed?.counts.byRepository ?? []) {
		if (filters.repository !== undefined && String(row.repository) !== String(filters.repository)) continue;
		if (filters.from !== undefined && row.source !== filters.from) continue;
		sum.open += row.open;
		sum.done += row.done;
		sum.failed += row.failed;
		sum.cancelled += row.cancelled;
	}
	sum.ended = sum.done + sum.failed + sum.cancelled;
	sum.total = sum.open + sum.ended;
	return sum;
}

/** The repositories that have work items, by name, with how many each has: from the feed's counts, so one whose items have all ended long ago is among them. */
export function feedRepositories(feed: ItemFeed | null): Array<{ id: RepoAddress; name: string; items: number }> {
	const found = new Map<string, { id: RepoAddress; name: string; items: number }>();
	for (const row of feed?.counts.byRepository ?? []) {
		const key = String(row.repository);
		const held = found.get(key) ?? { id: row.repository, name: `${row.owner}/${row.name}`, items: 0 };
		held.items += row.open + row.done + row.failed + row.cancelled;
		found.set(key, held);
	}
	return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The user's sessions on one repository, their work items' among them (`ownAgents` leaves those out), the most recently used first. */
export function sessionsOn(sessions: readonly SessionSummary[], repositoryId: GithubId): SessionSummary[] {
	return sessions.filter(session => session.repository?.id === repositoryId).sort(byUse);
}

export interface OpenPull {
	pull: PullRequestInfo;
	/** The agent whose work it is. */
	session: SessionSummary;
}

/**
 * The pull requests the agents on a repository opened that are still open, as each agent's summary
 * last had them, the most recently pushed first. GitHub is not asked: a pull request that was merged
 * or closed at GitHub since is listed until its agent's panel next reads it.
 */
export function openPulls(sessions: readonly SessionSummary[], repositoryId: GithubId): OpenPull[] {
	const open: OpenPull[] = [];
	for (const session of sessions) {
		const pull = session.repository?.id === repositoryId ? (session.pullRequest ?? null) : null;
		if (pull && (pull.state === "open" || pull.state === "draft")) open.push({ pull, session });
	}
	return open.sort((a, b) => b.pull.pushedAt - a.pull.pushedAt || b.pull.number - a.pull.number);
}

/** Keep the repository selected when opening the composer from the agents home. */
export function lastRepository(sessions: readonly SessionSummary[] | null) {
	const newest = ownAgents(sessions ?? []).sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))[0];
	return newest?.repository
		? { kind: "github" as const, repository: newest.repository }
		: newest?.repoUrl
			? { kind: "address" as const, url: newest.repoUrl }
			: null;
}

/**
 * A title from a text: its first line that says something, as it is, cut to MAX_TITLE_CHARS at a word
 * where it is longer. None for an empty text.
 */
export function titleOf(task: string): string | undefined {
	const line = task
		.split("\n")
		.map(part => part.replace(/\s+/g, " ").trim())
		.find(part => part !== "");
	if (line === undefined) return undefined;
	if (line.length <= MAX_TITLE_CHARS) return line;
	const cut = line.slice(0, MAX_TITLE_CHARS - 1);
	const space = cut.lastIndexOf(" ");
	return `${(space > MAX_TITLE_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * A work item from what was written in the start composer: the first line is its title (`titleOf`),
 * and the rest what to do. A first line too long for a title is kept whole in what to do. Null for an
 * empty text.
 */
export function itemOf(text: string): { title: string; body: string } | null {
	const title = titleOf(text);
	if (title === undefined) return null;
	const lines = text.split("\n");
	const first = lines.findIndex(line => line.trim() !== "");
	const rest = lines
		.slice(first + 1)
		.join("\n")
		.trim();
	return { title, body: title.endsWith("…") ? text.trim() : rest };
}
