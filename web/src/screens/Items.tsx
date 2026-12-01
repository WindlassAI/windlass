/**
 * The Factory's ended work items beyond the live feed (screens/Factory.tsx, its list and its board). The feed
 * (`itemFeed`) carries every open item and the newest filed ended ones, with counts beside them; the rest come
 * from the server a page at a time (`listItems` with a page, `useEndedPages`), newest filed first, once the
 * ended ones are unfolded.
 */
import { ITEM_PAGE_DEFAULT, type ItemCursor, type ItemState, type ItemSummary } from "@contract";
import { byFiling, nextCursor } from "../../../server/src/item-pages";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronIcon } from "../components/Icons";
import type { FeedFilters } from "../lib/repositories";
import { useApp, useAuth } from "../state/app";

// ---- the ended items, a page at a time ----------------------------------------------------------

const ENDED_STATES: ReadonlySet<ItemState> = new Set(["done", "failed", "cancelled"]);
/** Whether an item stands on or before the cursor in the list's order (filed no earlier than the cursor's item). */
const onOrBefore = (item: ItemSummary, cursor: ItemCursor) => byFiling(item, cursor) <= 0;

export interface EndedPages {
	/** The ended items shown, newest filed first: the pages read, as the live feed has them now. */
	items: ItemSummary[];
	/** Whether the server has more after them. */
	more: boolean;
	loading: boolean;
	error: string | null;
	/** Reads the next page; the first again, when it could not be read. */
	loadMore(): void;
}

/**
 * The ended rows: the pages read, held against the live feed (`live`, under the same filters). A row
 * the feed has shows the item as the feed has it now, and leaves once it is no longer ended; one the
 * feed does not carry (it carries only the newest ended ones) shows as it was read. One that ended
 * since and is filed among those shown joins them (anywhere, once `cursor` is null: the last page is in).
 */
export function mergeEnded(
	read: readonly ItemSummary[],
	live: readonly ItemSummary[] | null,
	cursor: ItemCursor | null,
): ItemSummary[] {
	const current = new Map((live ?? []).map(item => [item.id, item]));
	const rows = new Map<string, ItemSummary>();
	for (const item of read) {
		const now = current.get(item.id) ?? item;
		if (ENDED_STATES.has(now.state)) rows.set(item.id, now);
	}
	// Ended since, and filed among the rows shown (or anywhere, once the last page is read).
	for (const item of live ?? [])
		if (ENDED_STATES.has(item.state) && !rows.has(item.id) && (cursor === null || onOrBefore(item, cursor)))
			rows.set(item.id, item);
	return [...rows.values()].sort(byFiling);
}

/** The ended items, read from the server a page at a time once `open`, under the filters; other filters start again from the first page. */
export function useEndedPages(open: boolean, filters: FeedFilters, live: readonly ItemSummary[] | null): EndedPages {
	const { client, explain } = useApp();
	const auth = useAuth();
	const key = `${filters.repository ?? ""}|${filters.from ?? ""}`;
	const [state, setState] = useState<{
		key: string;
		read: ItemSummary[];
		cursor: ItemCursor | null;
		started: boolean;
		loading: boolean;
		error: string | null;
	}>({ key, read: [], cursor: null, started: false, loading: false, error: null });
	const asked = useRef(0);
	const mine = state.key === key ? state : { key, read: [], cursor: null, started: false, loading: false, error: null };

	const read = useCallback(
		(from: ItemCursor | null, before: ItemSummary[]) => {
			const ask = ++asked.current;
			setState({ key, read: before, cursor: from, started: true, loading: true, error: null });
			client
				.user(auth)
				.listItems({
					ended: true,
					before: from,
					limit: ITEM_PAGE_DEFAULT,
					repository: filters.repository ?? null,
					source: filters.from ?? null,
				})
				.then(
					page =>
						ask === asked.current &&
						setState({
							key,
							read: [...before, ...page],
							cursor: nextCursor(page, ITEM_PAGE_DEFAULT),
							started: true,
							loading: false,
							error: null,
						}),
					(failure: unknown) =>
						ask === asked.current &&
						setState({ key, read: before, cursor: from, started: true, loading: false, error: explain(failure) }),
				);
		},
		[client, auth, explain, key, filters.repository, filters.from],
	);

	// The first page, when the ended ones are unfolded, and again under other filters.
	useEffect(() => {
		if (open && !mine.started) read(null, []);
	}, [open, mine.started, read]);
	useEffect(
		() => () => {
			asked.current += 1;
		},
		[],
	);

	// Nothing is shown before the first page is in: the feed alone would draw only the newest ended items.
	const loaded = mine.started && !(mine.read.length === 0 && (mine.loading || mine.error !== null));
	return {
		items: loaded ? mergeEnded(mine.read, live, mine.cursor) : [],
		more: loaded && mine.cursor !== null,
		loading: mine.loading,
		error: mine.error,
		loadMore: () => {
			if (mine.loading) return;
			if (mine.error !== null && mine.read.length === 0) read(null, []);
			else if (mine.cursor !== null) read(mine.cursor, mine.read);
		},
	};
}

/** Under the ended rows: the way to the next page, or what is in the way of it. */
export function EndedFoot({ pages }: { pages: EndedPages }) {
	if (pages.loading) {
		return (
			<p className="agents-fold items-fold factory-more" aria-busy="true" role="status">
				{pages.items.length === 0 ? "Reading the ended items…" : "Reading more…"}
			</p>
		);
	}
	if (pages.error !== null) {
		return (
			<p className="agents-fold items-fold factory-more tone-bad" role="alert">
				{pages.error}{" "}
				<button type="button" className="link" onClick={pages.loadMore}>
					Try again
				</button>
			</p>
		);
	}
	if (!pages.more) return null;
	return (
		<p className="agents-fold items-fold factory-more">
			<button type="button" className="link machine-toggle" onClick={pages.loadMore}>
				<ChevronIcon size={11} className="machine-chevron" />
				Show {ITEM_PAGE_DEFAULT} more
			</button>
		</p>
	);
}

/** "25 done, 2 failed, 3 cancelled": what a fold of ended items holds, from the feed's counts. */
export function endedWords(counts: { done: number; failed: number; cancelled: number }): string {
	return (["done", "failed", "cancelled"] as const)
		.filter(state => counts[state] > 0)
		.map(state => `${counts[state]} ${state}`)
		.join(", ");
}
