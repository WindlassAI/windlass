import type { CostRates, ItemSummary } from "@contract";
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { boardCards, boardTracks, columnName, PIPELINE_COLUMNS, type BoardCard, type BoardColumn } from "../lib/board";
import { HARNESS_NAMES } from "../lib/acp";
import { costWords, summaryCost } from "../lib/cost";
import { absoluteTime, plural, relativeTime } from "../lib/format";
import { machineLabel } from "../lib/machines";
import type { FeedFilters } from "../lib/repositories";
import { linkProps, useHistoryState } from "../lib/router";
import { itemDoing, subtaskState } from "../lib/subtasks";
import { EndedFoot, useEndedPages } from "./Items";
import { CostFigure } from "../components/CostFigure";
import { ItemStanding } from "../components/ItemRow";
import { ItemSourceTag } from "../components/ItemSource";
import { requestNumber } from "../lib/host";
import { questionLine } from "../lib/items";
import { useMachines } from "../state/machines";
import { useCostRates } from "../state/hooks";

const COLUMN_LIMIT = 8;

/** The card's one figure: what the item cost so far, its parts' too (lib/cost.ts). Null before anything was used or priced. */
function costSoFar(item: ItemSummary, rates: CostRates | null): string | null {
	return rates ? costWords(summaryCost(item, rates)) : null;
}

function placeOf(item: ItemSummary, machines: Map<string, string>): string | null {
	if (item.state === "draft") return null;
	if (item.placement?.name) return item.placement.name;
	if (item.place.kind === "hosted") return "hosted";
	return machines.get(item.place.machineId) ?? "your machine";
}

function Card({
	card,
	now,
	reviewer,
	machines,
	rates,
}: {
	card: BoardCard;
	now: number;
	reviewer: boolean;
	machines: Map<string, string>;
	rates: CostRates | null;
}) {
	const { item, parts } = card;
	const cost = costSoFar(item, rates);
	if (card.column === "ended") {
		return (
			<li data-state={item.state}>
				<a className="board-ended-title" {...linkProps({ name: "item", id: item.id })}>
					{item.title}
				</a>
				<span className="board-ended-meta">
					{item.state === "done" ? "merged" : item.state}
					{item.pullRequest && ` · #${item.pullRequest.number}`}
					{cost && ` · ${cost}`}
				</span>
			</li>
		);
	}
	const needs = card.column === "needs";
	const asking = item.question ? item : parts.find(part => part.question);
	let line;
	if (asking) line = asking === item ? questionLine(item) : `${asking.title}: ${questionLine(asking)}`;
	else if (item.state === "review") line = <ItemStanding item={item} reviewer={reviewer} />;
	else if (item.state === "draft") line = "Draft, not started.";
	else if (!parts.length && item.state === "waiting" && item.wait) line = item.wait.sentence;
	else if (!parts.length) {
		const { word, fact } = itemDoing(item, now);
		line = fact ? `${word} · ${fact}` : word;
	}
	const place = placeOf(item, machines);
	const agent = HARNESS_NAMES[item.agent?.harness ?? "windlass"];
	const action =
		needs && asking
			? { words: "Answer", id: asking.id }
			: card.column === "ready"
				? { words: "Open", id: item.id }
				: null;
	return (
		<li className="board-card" data-state={item.state}>
			<a className="board-card-title" {...linkProps({ name: "item", id: item.id })}>
				{item.title}
				{needs ? <span className="visually-hidden"> (waiting for your answer)</span> : null}
			</a>
			{line && <p className={item.state === "review" && !asking ? "board-card-standing" : "board-card-why"}>{line}</p>}
			{parts.length > 0 ? (
				<ul className="board-parts" aria-label={`Open subtasks of ${item.title}`}>
					{parts.slice(0, 5).map(part => {
						const state = subtaskState(part);
						return (
							<li key={part.id} className={`board-part board-part-${state}`}>
								<a className="board-part-title" {...linkProps({ name: "item", id: part.id })} title={part.title}>
									{part.title}
								</a>
								<span className="board-part-doing">{itemDoing(part, now).word}</span>
							</li>
						);
					})}
					{parts.length > 5 ? (
						<li className="board-part board-part-more">{plural(parts.length - 5, "more subtask")}</li>
					) : null}
				</ul>
			) : null}
			<p className="board-card-meta">
				<span>
					{item.repository.owner}/{item.repository.name}
					{item.pullRequest ? requestNumber(item.repository.provider, item.pullRequest.number) : ""}
				</span>
				{item.source !== "web" ? (
					<span>
						<ItemSourceTag source={item.source} origin={item.origin} schedule={item.schedule} hook={item.hook} />
					</span>
				) : null}
				<span>{place ? `${agent} · ${place}` : agent}</span>
			</p>
			<div className="board-card-foot">
				<span className="board-card-cost">{cost ? <CostFigure words={cost} /> : null}</span>
				{action ? (
					<a
						className="board-card-action"
						{...linkProps({ name: "item", id: action.id })}
						aria-label={`${action.words}: ${item.title}`}
					>
						{action.words}
					</a>
				) : (
					<time
						className="board-card-time"
						dateTime={new Date(item.updatedAt).toISOString()}
						title={absoluteTime(item.updatedAt)}
					>
						{relativeTime(item.updatedAt, now)}
					</time>
				)}
			</div>
		</li>
	);
}

export function FactoryBoard({
	list,
	children,
	filters,
	endedCount,
	now,
	reviewer,
	extras = {},
	between,
}: {
	list: readonly ItemSummary[];
	children?: readonly ItemSummary[];
	filters: FeedFilters;
	endedCount: number;
	now: number;
	reviewer: boolean;
	/** Cards that are not work items, by column, first in theirs: the user's agents and their repositories' setups. */
	extras?: Partial<Record<BoardColumn, ReactNode[]>>;
	/** What stands between the tray and the pipeline: the recent agents. */
	between?: ReactNode;
}) {
	const columns = boardCards(list, children, reviewer);
	const id = useId();
	// Kept in the history entry: Back from an item brings the columns shown in full back.
	const [expanded, setExpanded] = useHistoryState<Partial<Record<BoardColumn, boolean>>>("board", {});
	const [trayLimit, setTrayLimit] = useState(2);
	const measureTray = useCallback((grid: HTMLUListElement | null) => {
		if (!grid) return;
		const measure = () => setTrayLimit(2 * getComputedStyle(grid).gridTemplateColumns.split(" ").length);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(grid);
		return () => observer.disconnect();
	}, []);

	const endedTarget = expanded.ended ? endedCount : Math.min(endedCount, COLUMN_LIMIT);
	const needsPages = endedTarget > columns.ended.length;
	const pages = useEndedPages(needsPages, filters, list);
	useEffect(() => {
		if (needsPages && pages.items.length < endedTarget && pages.more && !pages.loading && !pages.error)
			pages.loadMore();
	}, [needsPages, endedTarget, pages]);
	if (pages.items.length) columns.ended = boardCards(pages.items, undefined, reviewer).ended;

	const onMachine = list.some(item => item.place.kind === "machine" && !item.placement?.name && item.state !== "draft");
	const machineList = useMachines(onMachine).list;
	const machines = new Map(machineList?.map(machine => [machine.machineId, machineLabel(machine)]));
	const rates = useCostRates();

	function columnView(column: BoardColumn) {
		const tray = column === "needs";
		const ended = column === "ended";
		const entries = [
			...(extras[column] ?? []),
			...columns[column].map(card => (
				<Card key={card.item.id} card={card} now={now} reviewer={reviewer} machines={machines} rates={rates} />
			)),
		];
		if (tray && !entries.length) return null;
		const total = (ended ? endedCount : columns[column].length) + (extras[column]?.length ?? 0);
		const limit = tray ? trayLimit : COLUMN_LIMIT;
		const open = !!expanded[column];
		const listId = `${id}-${column}`;
		const Heading = tray ? "h2" : "h3";
		if (!tray && total === 0) {
			// Nothing in it: a slim strip, its name and count standing up.
			return (
				<section
					key={column}
					className={`board-column board-column-${column} board-column-slim`}
					aria-labelledby={`${listId}-heading`}
				>
					<Heading id={`${listId}-heading`} className="board-heading">
						{columnName(column, reviewer)} <span className="board-column-count">0</span>
					</Heading>
				</section>
			);
		}
		return (
			<section
				key={column}
				className={tray ? "board-tray" : `board-column board-column-${column}`}
				aria-labelledby={`${listId}-heading`}
			>
				<Heading id={`${listId}-heading`} className="board-heading">
					{columnName(column, reviewer)} <span className="board-column-count">{total}</span>
				</Heading>
				<ul id={listId} className={ended ? "board-ended" : "board-cards"} ref={tray ? measureTray : undefined}>
					{open ? entries : entries.slice(0, limit)}
				</ul>
				{total > limit && (
					<button
						type="button"
						className="link board-toggle"
						aria-expanded={open}
						aria-controls={listId}
						onClick={() => setExpanded({ ...expanded, [column]: !expanded[column] })}
					>
						{open ? "Show fewer" : tray ? `Show all ${total}` : `Show ${total - limit} more`}
					</button>
				)}
				{ended && needsPages && (pages.loading || pages.error) && <EndedFoot pages={pages} />}
			</section>
		);
	}

	const count = (column: BoardColumn) =>
		(column === "ended" ? endedCount : columns[column].length) + (extras[column]?.length ?? 0);
	// With nothing in any column, the empty columns would only say so five times.
	const empty = PIPELINE_COLUMNS.every(column => count(column) === 0);
	return (
		<div className="factory-board">
			{columnView("needs")}
			{between}
			{empty ? (
				<p className="board-nothing">Nothing in progress.</p>
			) : (
				<div
					className="board-pipeline"
					role="group"
					aria-label="Where each work item and agent is"
					tabIndex={0}
					style={{
						gridTemplateColumns: boardTracks({
							planning: count("planning"),
							building: count("building"),
							ci: count("ci"),
							review: count("review"),
							ready: count("ready"),
							ended: count("ended"),
						}),
					}}
				>
					{PIPELINE_COLUMNS.map(columnView)}
				</div>
			)}
		</div>
	);
}
