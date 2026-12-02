/**
 * The Factory page, the app's home at `/`: the user's own agents and every work item across repositories, grouped
 * by what their person must do, with the start composer at the top. Filing from it stays on the page; the new item
 * comes into its group through the live list.
 *
 * The groups: "Needs you" (an item that asks something, the longest waiting first), "Ready for you"
 * (handed over: its verdict, CI, the second review's word, its pull request), "In progress" (working,
 * queued, or waiting for something that ends by itself, with the server's sentence), "Drafts", and the
 * ended ones (done, failed, cancelled), folded. Two chips filter it by repository and by how an item
 * was filed; both are kept in the address (`?repository=`, `?from=`), so a link can open it filtered.
 *
 * The ended ones can be many, and only grow: the live feed carries only the newest of them, and counts
 * the rest (`ItemFeed`). Unfolded, they come from the server a page at a time, newest filed first
 * (`listItems` with a page, server/src/item-pages.ts), with "Show more" for the next, each row with the
 * day it was filed. The live feed keeps the rows it carries current, and adds one that ends while the
 * page is open.
 *
 * Where the deployment runs no second review (`PlatformInfo.items.reviewer`), one line under the
 * heading says so and no row says a word of it.
 */
import type { GithubId, ItemState, ItemSummary, RepoAddress, SessionSummary } from "@contract";
import { repoAddress } from "../../../server/src/codehost/ref";
import { githubId } from "../../../server/src/github/ids.js";
import { bySource, filterWord } from "../../../server/src/sources/registry.js";
import { Children, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useAgentRows } from "../components/Agents";
import { FOLD_WORDS, FoldToggle } from "../components/Fold";
import { AccountLine } from "../components/AccountLine";
import { AgentCard, EndedAgent, RecentAgents, SetupCard, SetupRow } from "../components/FactoryCards";
import { ApiIcon, CheckIcon, ChevronIcon, FileIcon, Mark, RepoIcon, SlidersIcon, WarnIcon } from "../components/Icons";
import { ItemRow } from "../components/ItemRow";
import { OnboardingGate } from "../components/Onboarding";
import { HostedNotice } from "../components/Plan";
import { ProviderIcon } from "../components/ProviderIcon";
import { RailFrame, RepoRail, useRailFold, useSearchKey, type RailChoice } from "../components/Rail";
import { RailFoot, useHostedUsage } from "../components/RailFoot";
import { RepoOnboardingCard } from "../components/RepoOnboardingCard";
import { RepositoryHead } from "../components/RepositoryHead";
import { RepositorySetupChecks } from "../components/RepositorySetupChecks";
import { hostOfAddress, RepoTile } from "../components/RepoTile";
import { StartComposer } from "../components/StartComposer";
import {
	LoadError,
	Menu,
	PHONE_QUERY,
	Pill,
	Segmented,
	SkeletonRows,
	useMediaQuery,
	type MenuSpec,
} from "../components/ui";
import { agentCount, agentLanes, needsYou, type AgentFilters } from "../lib/agent-lanes";
import { BOARD_QUERY } from "../lib/board";
import { plural } from "../lib/format";
import { asking, IN_PROGRESS, questionLine, railCounts } from "../lib/items";
import { onboardingStage, setupsAt, trustBlocker, trustLevel } from "../lib/repo-onboarding";
import { feedCounts, foldGroup, GROUP_SHOWN, NO_REPOSITORY, ownAgents, workingCounts } from "../lib/repositories";
import {
	ITEM_SOURCES,
	linkProps,
	navigate,
	useHash,
	useHistoryState,
	type ItemSource,
	type Route,
} from "../lib/router";
import { loadStartKind, railOf, saveStartKind, type Rail, type RailRepository } from "../lib/workspace";
import { useApp } from "../state/app";
import { useFactoryLimits, useNow, type SessionsState } from "../state/hooks";
import type { ItemsState } from "../state/items";
import { useMachines } from "../state/machines";
import type { RepositoryStages } from "../state/repo-stages";
import { useRepository, useSavedRepositories } from "../state/repository";
import { FactoryBoard } from "./FactoryBoard";
import { EndedFoot, endedWords, useEndedPages } from "./Items";

/** How an item was filed, in the filter's words. */
export const SOURCE_WORD: Record<ItemSource, string> = { web: "web", api: "API", ...bySource(filterWord) };

/** A source's glyph in the "Filed from" menu: its mark, the Windlass mark for the web, braces for the API. */
function SourceGlyph({ source }: { source: ItemSource }) {
	if (source === "web") return <Mark size={14} />;
	if (source === "api") return <ApiIcon size={14} />;
	return <ProviderIcon id={source} size={13} />;
}

const ENDED: ItemState[] = ["done", "failed", "cancelled"];

/** The page's groups of what is shown, each newest first but "Needs you", which is the longest waiting first. */
export function factoryGroups(list: readonly ItemSummary[]): {
	needs: ItemSummary[];
	ready: ItemSummary[];
	progress: ItemSummary[];
	drafts: ItemSummary[];
	ended: ItemSummary[];
} {
	const newest = (items: ItemSummary[]) => items.sort((a, b) => b.updatedAt - a.updatedAt);
	const rest = list.filter(item => item.question === null);
	return {
		needs: asking(list),
		ready: newest(rest.filter(item => item.state === "review")),
		progress: newest(rest.filter(item => IN_PROGRESS.includes(item.state))),
		drafts: newest(rest.filter(item => item.state === "draft")),
		ended: newest(rest.filter(item => ENDED.includes(item.state))),
	};
}

/** The "In progress" lane's count: its items, and the subtasks of its features that run ("2 work items · 3 subtasks running"). */
export function progressCount(progress: readonly ItemSummary[], children: readonly ItemSummary[] | undefined): string {
	const features = new Set(progress.map(item => item.id));
	const running = (children ?? []).filter(
		child => child.parent && features.has(child.parent.itemId) && child.question === null,
	).length;
	return running > 0
		? `${plural(progress.length, "work item")} · ${plural(running, "subtask")} running`
		: plural(progress.length, "work item");
}

/** The items the filters leave: on one repository, filed one way. None is on no repository. */
export function filterItems(list: readonly ItemSummary[], filters: FactoryFilters): ItemSummary[] {
	if (filters.none) return [];
	return list.filter(
		item =>
			(filters.repository === undefined || String(repoAddress(item.repository)) === String(filters.repository)) &&
			(filters.from === undefined || item.source === filters.from),
	);
}

function Group({
	id,
	name,
	items,
	now,
	reviewer,
	tone,
	count,
	filed = false,
	subtasks,
	children,
	foot,
	listId,
}: {
	id: string;
	name: string;
	items: ItemSummary[];
	now: number;
	reviewer: boolean;
	tone?: "needs";
	count?: string;
	filed?: boolean;
	subtasks?: readonly ItemSummary[];
	/** Rows that are not work items, first in the lane: the user's agents and their repositories' setups. */
	children?: ReactNode;
	/** Under the lane: the way to more of it. */
	foot?: ReactNode;
	/** The lane's list, for a fold under it that controls it. */
	listId?: string;
}) {
	if (items.length === 0 && Children.toArray(children).length === 0) return null;
	return (
		<section
			className={`agent-group factory-group${tone === "needs" ? " needs-you factory-lane-needs" : ""}`}
			aria-labelledby={id}
		>
			<h2 className="agent-group-head factory-lane-head" id={id}>
				<span className="agent-group-name">{name}</span>
				<span className="agent-group-count">{count ?? plural(items.length, "work item")}</span>
			</h2>
			<ul className="agents factory-lane" id={listId}>
				{children}
				{items.map(item => (
					<ItemRow
						key={item.id}
						item={item}
						now={now}
						repository
						ci
						reviewer={reviewer}
						filed={filed}
						why={tone === "needs" ? questionLine(item) : undefined}
						subtasks={subtasks}
					/>
				))}
			</ul>
			{foot}
		</section>
	);
}

/**
 * A filter: a pill that says what it keeps, and its choices in a menu anchored to it ("all" first), a
 * sheet on a phone. A long list gets a filter field, its placeholder naming what it lists. Choosing one changes
 * the address.
 */
function FilterMenu({
	name,
	label,
	icon,
	value,
	placeholder,
	choices,
	chosen,
	onChoose,
}: {
	name: string;
	label: string;
	icon: ReactNode;
	value: string;
	/** The filter field's, as "Filter repositories…". */
	placeholder: string;
	choices: Array<{ key: string; name: string; note?: string; icon?: ReactNode }>;
	chosen: string | null;
	onChoose(key: string | null): void;
}) {
	const spec: MenuSpec = {
		label,
		width: 264,
		hints: false,
		...(choices.length > 7 ? { filter: { placeholder } } : {}),
		groups: [
			{
				id: "all",
				items: [
					{
						id: "all",
						value: "",
						label: "all",
						textValue: "all",
						checked: chosen === null,
						onSelect: () => onChoose(null),
					},
				],
			},
			{
				id: "choices",
				items: choices.map(choice => ({
					id: choice.key,
					value: choice.key,
					label: choice.name,
					description: choice.note,
					icon: choice.icon,
					checked: chosen === choice.key,
					onSelect: () => onChoose(choice.key),
				})),
			},
		],
	};
	return (
		<Menu
			spec={spec}
			trigger={props => (
				<Pill
					{...props}
					icon={icon}
					data-picker={name}
					data-value={chosen ?? ""}
					dot={chosen === null ? null : "changed"}
					dotLabel={chosen === null ? undefined : "Filtered"}
					className="factory-filter"
					aria-label={`${label}: ${value}`}
				>
					<span className="factory-filter-name">{name === "repository" ? "repo" : "from"}</span>
					{value}
				</Pill>
			)}
		/>
	);
}

/**
 * Nothing yet: what the Factory does, under the composer that starts the first. Without work items on the
 * deployment, only that an agent is launched with the field above.
 */
function FactoryEmpty({ github, sources, items }: { github: boolean; sources: boolean; items: boolean }) {
	if (!items)
		return (
			<div className="state state-empty factory-empty">
				<Mark size={56} />
				<h2>No agents yet</h2>
				<p>Say what it should do and press Enter. Where it runs and the repository are under the field.</p>
			</div>
		);
	return (
		<div className="state state-empty factory-empty">
			<Mark size={56} />
			<h2>Nothing here yet</h2>
			<p>
				Choose Agent above to talk with an agent turn by turn. Choose Work item and write what you want done on one of
				your repositories, and an agent works on it by itself in a sandbox, runs your checks and hands it to you as a
				pull request. When it needs a decision from you, it waits here under Needs you, and merging always stays yours.{" "}
				{github ? (
					<>
						You can also file one by labelling a GitHub issue <code>windlass</code>, or from the API with a{" "}
						<a className="link" {...linkProps({ name: "settings" })}>
							token
						</a>
						.
					</>
				) : (
					<>
						You can also file one from the API with a{" "}
						<a className="link" {...linkProps({ name: "settings" })}>
							token
						</a>
						.
					</>
				)}
			</p>
			{sources ? (
				<p>
					Work filed from Slack, Linear, Jira or GitLab runs in the account of whoever asked for it, and only once they
					have linked their account there: link yours on each card under{" "}
					<a className="link" {...linkProps({ name: "settings", section: "settings-integrations" })}>
						Integrations
					</a>
					.
				</p>
			) : null}
		</div>
	);
}

export interface FactoryFilters {
	repository?: RepoAddress;
	/** The agents on no repository: no work item is. */
	none?: true;
	from?: ItemSource;
}

/** `sessions` and `stages` are the app's, read once for the bar's count too (App.tsx). */
export function Factory({
	filters,
	items,
	sessions: sessionsState,
	stages,
}: {
	filters: FactoryFilters;
	items: ItemsState;
	sessions: SessionsState;
	stages: RepositoryStages;
}) {
	const { platform } = useApp();
	const { sessions } = sessionsState;
	const now = useNow(15_000);
	const limits = useFactoryLimits().value;
	const reviewer = platform.info?.items?.reviewer !== false;
	const offersItems = Boolean(platform.info?.items);
	const repoSetup = Boolean(platform.info?.repoSetup);
	// Kept in the history entry: Back from an item opens the ended ones again.
	const [showEnded, setShowEnded] = useHistoryState("ended", false);
	const [showRecent, setShowRecent] = useHistoryState("recent", false);
	const phone = useMediaQuery(PHONE_QUERY);
	const [folded, fold] = useRailFold(phone);
	const search = useRef<HTMLInputElement>(null);
	useSearchKey(search, { phone, folded, fold });
	const saved = useSavedRepositories(sessions);
	const usage = useHostedUsage(sessions);
	const machinesOffered = platform.info?.machines != null;
	const machines = useMachines(machinesOffered);
	const [startKind, setStartKind] = useState(loadStartKind);
	const kind = offersItems ? startKind : "agent";
	// While the first-run setup is on the page, the rail, the header and the composer have nothing to say yet.
	const [firstRun, setFirstRun] = useState(false);
	// A phone has the list; anything wider the board, where there can be work items to fill it.
	const view = useMediaQuery(BOARD_QUERY) && offersItems && !filters.none ? "board" : "list";
	const ended = useId();
	const ids = {
		needs: useId(),
		ready: useId(),
		progress: useId(),
		recent: useId(),
		recentList: useId(),
		drafts: useId(),
		ended: useId(),
	};

	// Without work items on the deployment the list is empty, never loading.
	const list = offersItems ? items.list : [];
	const shown = list === null ? null : filterItems(list, filters);
	const groups = factoryGroups(shown ?? []);
	const lanes = agentLanes(sessions, filters);
	const agents = agentCount(lanes);
	// The list's own pages: the board reads its own, and no work item is on no repository.
	const endedPages = useEndedPages(showEnded && offersItems && !filters.none && view === "list", filters, shown);
	// The feed carries the newest ended items only: how many there are is its counts'.
	const counted = feedCounts(items.feed, filters);
	const endedCount = filters.none || !offersItems ? 0 : counted.ended;
	const shownCount = shown === null ? 0 : shown.length - groups.ended.length + endedCount;
	const unfiltered = filters.repository === undefined && !filters.none && filters.from === undefined;
	const setups = unfiltered ? (stages.list ?? []) : [];
	const setupsRunning = setupsAt(setups, "running");
	const setupsReview = setupsAt(setups, "review");
	const agentRows = useAgentRows(now);
	const filtered = !unfiltered;
	const choose = (next: FactoryFilters) => {
		navigate({ name: "factory", ...next }, { replace: true });
	};
	// Back on everything after a filter: a setup started on one repository's head is in its lane by now.
	const { refresh } = stages;
	const wasFiltered = useRef(filtered);
	useEffect(() => {
		if (unfiltered && wasFiltered.current) refresh();
		wasFiltered.current = filtered;
	}, [unfiltered, filtered, refresh]);
	// A repository of the GitHub connection has a head of its own over the lists, with its setup.
	const github = filters.repository !== undefined ? githubId(filters.repository) : null;

	// What the page holds, as Helm's facts: the count in ink, each group with its dot; "Needs you" last, in its hue.
	type Fact = { n: number; word: string; tone: "work" | "ready" | "draft" | "needs" };
	const progress = groups.progress.length + lanes.running.length + setupsRunning.length;
	const needs = needsYou(shown ?? [], lanes, setups);
	const facts = (
		[
			{ n: progress, word: "in progress", tone: "work" },
			{ n: groups.ready.length, word: "ready for you", tone: "ready" },
			{ n: groups.drafts.length, word: groups.drafts.length === 1 ? "draft" : "drafts", tone: "draft" },
			{ n: needs, word: needs === 1 ? "needs you" : "need you", tone: "needs" },
		] satisfies Fact[]
	).filter(fact => fact.n > 0);
	// The hosted sandboxes at work, items and the person's own agents together, against the one ceiling on them.
	const hosted = workingCounts(sessions ?? []).ceilinged;
	const turnsUsed = limits && sessions !== null ? Math.min(hosted, limits.hostedRunning) : null;
	const rail = factoryRail(
		railOf({ sessions, items: list, feed: items.feed, saved, keep: filters.repository ?? null }),
		filterItems(list ?? [], { from: filters.from }),
		filters.from === undefined ? ownAgents(sessions ?? []) : [],
	);
	// A phone chooses the repository in a menu, from the rail's repositories.
	const repositories = rail.groups.flatMap(group => group.repositories);
	const chosenRepository =
		filters.repository === undefined
			? null
			: (repositories.find(repository => String(repository.id) === String(filters.repository)) ?? null);
	const railBody = (
		<>
			<RepoRail
				rail={rail}
				chosen={
					filters.none
						? { kind: "none" }
						: filters.repository === undefined
							? { kind: "everything" }
							: { kind: "repository", id: filters.repository }
				}
				to={factoryRoute(filters.from)}
				replace
				noRepository={filters.from === undefined}
				actions={repositoryActions}
				runningWord="in progress"
				search={search}
				onFold={() => fold(true)}
			/>
			<RailFoot usage={usage} sessions={sessions} ceiling={limits?.hostedRunning ?? null} />
		</>
	);

	// Nothing yet, anywhere: the first-run setup where it opens, else what the Factory does.
	const empty =
		unfiltered &&
		sessions !== null &&
		sessionsState.connection !== "failed" &&
		agents === 0 &&
		list !== null &&
		list.length === 0;
	const loading = (list === null && !items.error) || (sessions === null && sessionsState.connection !== "failed");

	const boardExtras = {
		needs: [
			...setupsReview.map(setup => <SetupCard key={`setup:${setup.id}`} setup={setup} now={now} />),
			...lanes.needs.map(session => (
				<AgentCard key={session.id} session={session} now={now} onDelete={agentRows.remove} />
			)),
		],
		building: [
			...setupsRunning.map(setup => <SetupCard key={`setup:${setup.id}`} setup={setup} now={now} />),
			...lanes.running.map(session => (
				<AgentCard key={session.id} session={session} now={now} onDelete={agentRows.remove} />
			)),
		],
		ended: lanes.ended.map(session => <EndedAgent key={session.id} session={session} onDelete={agentRows.remove} />),
	};
	// The recent agents in the list, folded as a list of agents is (`foldGroup`).
	const recentFold = foldGroup(lanes.recent, GROUP_SHOWN);
	const mixed = (itemWords: string | null, agentsIn: number, setupsIn: number) =>
		[itemWords, agentsIn > 0 ? plural(agentsIn, "agent") : null, setupsIn > 0 ? plural(setupsIn, "setup") : null]
			.filter(Boolean)
			.join(" · ");

	return (
		<RailFrame
			label="Repositories"
			folded={folded}
			phone={phone}
			onUnfold={() => fold(false)}
			rail={firstRun ? null : railBody}
		>
			<main className={`home factory${view === "board" ? " factory-wide" : ""}`}>
				{firstRun ? null : (
					<>
						<header className="home-head factory-head">
							<div>
								<h1 className="display">Factory</h1>
								<p className="eyebrow factory-facts">
									{shown === null || sessions === null ? (
										"agents and work items"
									) : (
										<>
											<span className="factory-fact">
												<strong>{agents}</strong> {agents === 1 ? "agent" : "agents"}
											</span>
											{offersItems && !filters.none ? (
												<span className="factory-fact">
													<strong>{shownCount}</strong> {shownCount === 1 ? "work item" : "work items"}
												</span>
											) : null}
											{facts.map(fact => (
												<span
													key={fact.tone}
													className={`factory-fact factory-fact-${fact.tone}${fact.tone === "needs" ? " eyebrow-waiting" : ""}`}
												>
													<span className="factory-fact-dot" aria-hidden="true" />
													{fact.n} {fact.word}
												</span>
											))}
										</>
									)}
								</p>
								<AccountLine machines={machinesOffered ? machines : null} />
								{reviewer || !offersItems ? null : (
									<p className="home-account factory-reviewer-off">
										No second review on this deployment: the verdict rests on CI and your checks.
									</p>
								)}
							</div>
							<div className="home-account factory-turns">
								{limits ? (
									<>
										<span className="factory-turns-line">
											{turnsUsed !== null ? (
												<span
													className="factory-meter"
													role="img"
													aria-label={`${turnsUsed} of ${limits.hostedRunning} hosted sandboxes in use`}
												>
													{Array.from({ length: limits.hostedRunning }, (_, index) => (
														<i key={index} className={index < turnsUsed ? "on" : undefined} />
													))}
												</span>
											) : null}
											{sessions === null ? (
												<span>Up to {plural(limits.hostedRunning, "hosted slot", "hosted slots")} at once</span>
											) : (
												<span>
													<span className="factory-turns-n">{hosted}</span> of{" "}
													{plural(limits.hostedRunning, "hosted slot", "hosted slots")} busy
												</span>
											)}
										</span>
										<span className="factory-turns-line">
											Machines unlimited
											<span className="home-account-sep" aria-hidden="true">
												·
											</span>
											<a className="link factory-usage-link" {...linkProps({ name: "usage" })}>
												Usage
											</a>
										</span>
									</>
								) : (
									<a className="link factory-usage-link" {...linkProps({ name: "usage" })}>
										Usage
									</a>
								)}
							</div>
						</header>
						<HostedNotice numbers={usage} pro={platform.info?.billing?.plans.find(plan => plan.id === "pro") ?? null} />

						<section
							className="home-start factory-start"
							aria-label={kind === "item" ? "File a work item" : "Launch an agent"}
						>
							{offersItems ? (
								<Segmented
									size="sm"
									className="factory-start-kind"
									aria-label="What to start"
									value={kind}
									onChange={next => {
										setStartKind(next);
										saveStartKind(next);
									}}
									options={[
										{ value: "agent", label: "Agent", title: "Talk with an agent, turn by turn" },
										{ value: "item", label: "Work item", title: "Hand off work that comes back as a pull request" },
									]}
								/>
							) : null}
							<StartComposer
								key={kind}
								sessions={sessions}
								items={list}
								kind={kind}
								repositoryId={github ?? undefined}
								hostedNotice
								compact
							/>
						</section>

						{github !== null ? (
							<FactoryRepository
								key={String(github)}
								id={github}
								items={items}
								from={filters.from}
								onSetup={stages.refresh}
							/>
						) : null}

						{unfiltered && repoSetup ? (
							<RepoOnboardingCard
								sessions={sessions}
								saved={saved}
								stages={stages.list}
								machines={machines.list ?? []}
							/>
						) : null}

						{sessionsState.connection === "reconnecting" ? (
							<p className="callout callout-warn" role="status">
								<WarnIcon />
								<span>The connection dropped. Reconnecting; the lists may be behind.</span>
							</p>
						) : null}
					</>
				)}

				{sessionsState.connection === "failed" ? (
					<LoadError
						level={2}
						subject="The list of agents"
						error={sessionsState.error?.message ?? "The server could not be reached."}
						reload={() => location.reload()}
					/>
				) : list === null && items.error ? (
					<LoadError level={2} subject="The work items" error={items.error} reload={items.reload} />
				) : loading ? (
					<SkeletonRows variant="agent" label="Loading your agents and work items" rows={3} />
				) : empty ? (
					<OnboardingGate
						sessions={agents}
						items={list?.length ?? 0}
						machines={machines.list ?? []}
						onShowing={setFirstRun}
					>
						<FactoryEmpty github={Boolean(platform.info?.github)} sources={offersItems} items={offersItems} />
					</OnboardingGate>
				) : (
					<>
						{items.error ? (
							<p className="callout callout-warn" role="status">
								<WarnIcon />
								<span>
									{items.error}{" "}
									<button className="link" onClick={items.reload}>
										Try again
									</button>
								</span>
							</p>
						) : null}
						<div className="factory-filters" role="group" aria-label="Filters">
							{/* Wider than a phone, the rail chooses the repository. */}
							{phone ? (
								<FilterMenu
									name="repository"
									label="Repository"
									icon={<RepoIcon size={14} />}
									value={
										filters.none
											? "none"
											: chosenRepository
												? repositoryWords(chosenRepository)
												: filters.repository === undefined
													? "all"
													: "none of yours"
									}
									placeholder="Filter repositories…"
									choices={[
										...repositories.map(repository => ({
											key: String(repository.id),
											name: repositoryWords(repository),
											note: railNote(repository),
											icon: <RepoTile name={repository.name} host={hostOfAddress(repository.id)} />,
										})),
										{ key: NO_REPOSITORY, name: "No repository", note: "agents only" },
									]}
									chosen={
										filters.none ? NO_REPOSITORY : filters.repository === undefined ? null : String(filters.repository)
									}
									onChoose={key =>
										choose(
											key === NO_REPOSITORY
												? { none: true }
												: {
														repository:
															key === null
																? undefined
																: (repositories.find(repository => String(repository.id) === key)?.id ?? undefined),
														from: filters.from,
													},
										)
									}
								/>
							) : null}
							{offersItems && !filters.none ? (
								<FilterMenu
									name="from"
									label="Filed from"
									icon={filters.from ? <SourceGlyph source={filters.from} /> : <FileIcon size={14} />}
									value={filters.from ? SOURCE_WORD[filters.from] : "all"}
									placeholder="Filter sources…"
									choices={ITEM_SOURCES.map(source => ({
										key: source,
										name: SOURCE_WORD[source],
										icon: <SourceGlyph source={source} />,
									}))}
									chosen={filters.from ?? null}
									onChoose={key =>
										choose({ repository: filters.repository, from: ITEM_SOURCES.find(source => source === key) })
									}
								/>
							) : null}
							{filtered ? (
								<button type="button" className="link factory-clear" onClick={() => choose({})}>
									Clear
								</button>
							) : null}
						</div>
						{shown && shown.length === 0 && agents === 0 && filtered ? (
							<p className="usage-empty factory-none">
								{filters.none ? "You have no agent without a repository." : "Nothing here matches."}{" "}
								<button type="button" className="link" onClick={() => choose({})}>
									Show everything
								</button>
							</p>
						) : null}
						{view === "board" && shown ? (
							<FactoryBoard
								key={`${filters.repository ?? ""}/${filters.from ?? ""}`}
								list={shown}
								children={items.feed?.children}
								filters={filters}
								endedCount={endedCount}
								now={now}
								reviewer={reviewer}
								extras={boardExtras}
								between={<RecentAgents recent={lanes.recent} now={now} />}
							/>
						) : (
							<>
								<Group
									id={ids.needs}
									name="Needs you"
									items={groups.needs}
									now={now}
									reviewer={reviewer}
									tone="needs"
									count={mixed(
										groups.needs.length > 0 ? plural(groups.needs.length, "work item") : null,
										lanes.needs.length,
										setupsReview.length,
									)}
								>
									{setupsReview.map(setup => (
										<SetupRow key={`setup:${setup.id}`} setup={setup} now={now} />
									))}
									{lanes.needs.map(agentRows.row)}
								</Group>
								<Group id={ids.ready} name="Ready for you" items={groups.ready} now={now} reviewer={reviewer} />
								<Group
									id={ids.progress}
									name="In progress"
									items={groups.progress}
									now={now}
									reviewer={reviewer}
									subtasks={items.feed?.children}
									count={mixed(
										groups.progress.length > 0 ? progressCount(groups.progress, items.feed?.children) : null,
										lanes.running.length,
										setupsRunning.length,
									)}
								>
									{setupsRunning.map(setup => (
										<SetupRow key={`setup:${setup.id}`} setup={setup} now={now} />
									))}
									{lanes.running.map(agentRows.row)}
								</Group>
								<Group
									id={ids.recent}
									listId={ids.recentList}
									name="Recent agents"
									items={[]}
									now={now}
									reviewer={reviewer}
									count={plural(lanes.recent.length, "agent")}
									foot={
										recentFold.hidden > 0 ? (
											<p className="agents-fold">
												<FoldToggle
													open={showRecent}
													controls={ids.recentList}
													label={FOLD_WORDS.more(
														recentFold.hidden,
														recentFold.hidden === 1 ? "more agent" : "more agents",
													)}
													onToggle={() => setShowRecent(!showRecent)}
												/>
											</p>
										) : null
									}
								>
									{(showRecent ? lanes.recent : recentFold.shown).map(agentRows.row)}
								</Group>
								<Group id={ids.drafts} name="Drafts" items={groups.drafts} now={now} reviewer={reviewer} />
								{endedCount + lanes.ended.length > 0 ? (
									<>
										<p className="agents-fold items-fold factory-fold">
											<button
												type="button"
												className="link machine-toggle"
												aria-expanded={showEnded}
												aria-controls={ended}
												onClick={() => setShowEnded(!showEnded)}
											>
												<ChevronIcon size={11} className="machine-chevron" />
												{showEnded
													? "Hide the ended ones"
													: `Show ${mixed(endedCount > 0 ? plural(endedCount, "ended item") : null, lanes.ended.length, 0)}`}
											</button>
											{showEnded || endedCount === 0 ? null : <span>{endedWords(counted)}</span>}
										</p>
										<div id={ended} hidden={!showEnded}>
											<Group
												id={ids.ended}
												name="Ended"
												items={endedPages.items}
												count={mixed(
													endedCount === 0
														? null
														: endedPages.items.length < endedCount
															? `${endedPages.items.length} of ${plural(endedCount, "work item")}`
															: plural(endedCount, "work item"),
													lanes.ended.length,
													0,
												)}
												now={now}
												reviewer={reviewer}
												filed
												foot={endedCount > 0 ? <EndedFoot pages={endedPages} /> : null}
											>
												{lanes.ended.map(agentRows.row)}
											</Group>
										</div>
									</>
								) : null}
							</>
						)}
						{agentRows.dialog}
					</>
				)}
			</main>
		</RailFrame>
	);
}

/**
 * The chosen repository's head, and its setup card until it is ready; once it is, one line that unfolds the card.
 * A link to the card (`#repo-setup`, as "Review earned settings") unfolds it and brings it into view. `onSetup`:
 * a setup was started here.
 */
function FactoryRepository({
	id,
	items,
	from,
	onSetup,
}: {
	id: GithubId;
	items: ItemsState;
	from: ItemSource | undefined;
	onSetup(): void;
}) {
	const { platform } = useApp();
	const page = useRepository(id);
	const [details, setDetails] = useState(false);
	const detailsId = useId();
	const stage = page.view ? onboardingStage(page.view) : null;
	// A repository GitHub does not let the user launch on has nothing to set up: its head says why.
	const repoSetup = Boolean(platform.info?.repoSetup) && page.access.state !== "unusable";
	const offersItems = Boolean(platform.info?.items);
	const linked = useHash() === "#repo-setup";
	const card = repoSetup && stage !== null && (stage !== "ready" || details);
	const readiness = page.view?.readiness;
	// A failed read of the default branch for this page, apart from the latest run's own error: never folded away.
	const pageProblem = readiness?.error && readiness.error !== readiness.runError ? readiness.error : null;
	useEffect(() => {
		if (linked && stage === "ready") setDetails(true);
	}, [linked, stage]);
	// The card comes after the repository's view: the browser's own jump to the fragment found nothing yet.
	useEffect(() => {
		if (linked && card) document.getElementById("repo-setup")?.scrollIntoView?.({ block: "start" });
	}, [linked, card]);
	const checks = <RepositorySetupChecks page={page} offersItems={offersItems} onRun={onSetup} />;
	return (
		<section className="factory-repository" aria-label={page.name ?? `Repository ${id}`}>
			<RepositoryHead page={page} items={items} here="factory" from={from} />
			{page.error ? <LoadError inline error={page.error} reload={page.reload} /> : null}
			{repoSetup && stage !== null && stage !== "ready" ? checks : null}
			{repoSetup && stage === "ready" ? (
				<>
					<p className="factory-ready">
						<CheckIcon size={13} />
						<strong>Ready</strong>
						<span aria-hidden="true">·</span>
						{/* Below the first trust level ("Not ready") the line says what stands in the way, as the card does. */}
						<span>{trustLevel(page.view!) ?? trustBlocker(page.view!)}</span>
						<button
							type="button"
							className="link machine-toggle"
							aria-expanded={details}
							aria-controls={detailsId}
							onClick={() => setDetails(!details)}
						>
							<ChevronIcon size={11} className="machine-chevron" />
							Setup details
						</button>
					</p>
					{pageProblem && !details ? (
						<p className="field-note tone-bad factory-ready-problem" role="status">
							{pageProblem}
						</p>
					) : null}
					<div id={detailsId} hidden={!details}>
						{details ? checks : null}
					</div>
				</>
			) : null}
		</section>
	);
}

/** A repository row's action on hover in the rail: its saved settings, for one of the GitHub connection. */
const repositoryActions = (repository: RailRepository, name: string) => {
	const id = githubId(repository.id);
	return id === null ? null : (
		<a
			className="ws-rail-action"
			{...linkProps({ name: "repository", id, view: "settings" })}
			aria-label={`Saved settings of ${name}`}
			title="Saved settings"
		>
			<SlidersIcon size={13} />
		</a>
	);
};

/** A rail repository as the phone's menu names it: "owner/name". */
const repositoryWords = (repository: RailRepository) =>
	repository.owner ? `${repository.owner}/${repository.name}` : repository.name;

/** Under its name in the phone's menu: what on it needs you and what is in progress, as the rail's row counts them. */
function railNote(repository: RailRepository): string | undefined {
	const words = [
		repository.needs > 0 ? `${repository.needs} ${repository.needs === 1 ? "needs" : "need"} you` : null,
		repository.running > 0 ? `${repository.running} in progress` : null,
	].filter(Boolean);
	return words.length > 0 ? words.join(" · ") : undefined;
}

/**
 * The Factory's rail: the repositories in their order, each counting its work items under the "from" filter and
 * the user's own agents on it: in progress on the ring, what needs you in amber. One with nothing here stays in
 * its place, quiet; choosing it opens the composer on it. "No repository" counts the agents on none.
 */
export function factoryRail(rail: Rail, items: readonly ItemSummary[], agents: readonly SessionSummary[]): Rail {
	const by = new Map<string, ItemSummary[]>();
	for (const item of items) {
		const key = String(repoAddress(item.repository));
		by.set(key, [...(by.get(key) ?? []), item]);
	}
	const tally = (list: readonly ItemSummary[], filters: AgentFilters) => {
		const counts = railCounts(list);
		const lanes = agentLanes(agents, filters);
		return {
			count: list.length + agentCount(lanes),
			running: counts.progress + lanes.running.length,
			needs: counts.needs + lanes.needs.length,
		};
	};
	return {
		...rail,
		everything: tally(items, {}),
		none: tally([], { none: true }),
		groups: rail.groups.map(group => ({
			...group,
			repositories: group.repositories.map(repository => ({
				...repository,
				...tally(by.get(String(repository.id)) ?? [], { repository: repository.id }),
				saved: false,
			})),
		})),
	};
}

const factoryRoute =
	(from: ItemSource | undefined) =>
	(choice: RailChoice): Route => ({
		name: "factory",
		...(choice.kind === "repository" ? { repository: choice.id } : choice.kind === "none" ? { none: true } : {}),
		...(from && choice.kind !== "none" ? { from } : {}),
	});
