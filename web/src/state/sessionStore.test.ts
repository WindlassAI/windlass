import type { LiveDelta, SessionSnapshot, TimelineItem } from "@contract";
import { describe, expect, it } from "vitest";
import { pageOf } from "../../../server/src/actors/agent-session/pages";
import type { SessionApi, SessionFeed } from "../api/client";
import { runToFeed, splitRuns, withSummary, type FeedEntry } from "../api/feed";
import { fixture } from "../api/fixtures";
import {
	callCount,
	fromLoaded,
	fromSnapshot,
	sessionUsage,
	turnCalls,
	withOlder,
	type Loaded,
	type SessionView,
} from "../lib/timeline";
import { createSessionStore } from "./sessionStore";

/** Recorded runs played one after another as the turns of one session. */
function sessionFeed(names: string[]): FeedEntry[] {
	const feed: FeedEntry[] = [];
	let seq = 0;
	let turn = 0;
	for (const name of names)
		for (const events of splitRuns(withSummary(fixture(name)))) {
			turn += 1;
			const entries = runToFeed(events, { turn, afterSeq: seq, at: 1_000_000 + turn * 60_000 });
			for (const entry of entries) if ("item" in entry) seq = entry.item.seq;
			feed.push(...entries);
		}
	return feed;
}

const FEED = sessionFeed([
	"demo-find-and-fix-a-failing-test",
	"demo-two-parallel-tool-calls",
	"demo-the-checks-fail-the-model-fixes-the-code-and-they-pass",
	"demo-two-turns-in-one-session",
	"demo-several-steps-in-one-turn",
]);
const ITEMS: TimelineItem[] = FEED.flatMap(entry => ("item" in entry ? [entry.item] : []));
const WHOLE = fromSnapshot({ timeline: ITEMS, pending: [], windlassSessionId: null });

/** The view without what streaming output numbers (the ids of the blocks it started). */
const shape = (view: SessionView) => ({
	...view,
	nextId: 0,
	turns: view.turns.map(turn => ({
		...turn,
		blocks: turn.blocks.map(block => ({ ...block, id: block.id.startsWith("s") ? block.id : "" })),
	})),
});
const blockIds = (view: SessionView) => view.turns.flatMap(turn => turn.blocks.map(block => block.id));

const snapshotOf = (items: TimelineItem[], pending: LiveDelta[] = [], limit = 40): SessionSnapshot => {
	const page = pageOf(items, Number.POSITIVE_INFINITY, limit);
	return {
		summary: {} as SessionSnapshot["summary"],
		profile: {} as SessionSnapshot["profile"],
		windlassSessionId: null,
		timeline: page.items,
		olderBefore: page.olderBefore,
		...(page.earlier && { earlier: page.earlier }),
		pending,
		question: null,
	};
};

describe("a view of the newest part of a timeline", () => {
	it("counts the session's tokens and model calls as the whole timeline does, wherever the part starts", () => {
		expect(callCount(WHOLE)).toBeGreaterThan(8);
		for (let limit = 1; limit < ITEMS.length; limit += 3) {
			const part = fromSnapshot(snapshotOf(ITEMS, [], limit));
			expect(sessionUsage(part), `the newest ${limit}`).toEqual(sessionUsage(WHOLE));
			expect(callCount(part), `the newest ${limit}`).toBe(callCount(WHOLE));
			const last = WHOLE.turns.at(-1)!.turn;
			expect(turnCalls(part, last), `the newest ${limit}`).toBe(turnCalls(WHOLE, last));
			expect(part.calls.slice(-5)).toEqual(WHOLE.calls.slice(-5));
		}
	});

	it("counts a turn still running at its start from the calls before it", () => {
		// Up to the middle of the last turn, which has no ending yet.
		const lastTurn = ITEMS.at(-1)!.turn;
		const running = ITEMS.filter(item => !(item.turn === lastTurn && item.kind === "turn.ended"));
		const whole = fromSnapshot({ timeline: running, pending: [], windlassSessionId: null });
		expect(whole.turns.at(-1)!.end).toBeNull();
		const part = fromSnapshot(snapshotOf(running, [], 6));
		expect(part.turns).toHaveLength(1);
		expect(sessionUsage(part)).toEqual(sessionUsage(whole));
		expect(turnCalls(part, lastTurn)).toBe(turnCalls(whole, lastTurn));
	});

	it("is the whole timeline's view once the earlier pages are in front, page by page", () => {
		for (const limit of [7, 25, 60]) {
			const snapshot = snapshotOf(ITEMS, [], limit);
			let loaded: Loaded = { entries: [...snapshot.timeline], earlier: snapshot.earlier, windlassSessionId: null };
			let older = snapshot.olderBefore;
			let view = fromLoaded(loaded);
			while (older !== null) {
				const before = blockIds(view);
				const page = pageOf(ITEMS, older, limit);
				loaded = withOlder(loaded, page);
				older = page.olderBefore;
				const boundary = new Set(view.turns[0]!.blocks.map(block => block.id));
				view = fromLoaded(loaded);
				// A block made by a stored item keeps its id, so what was drawn stays as it is. Only one whose first
				// item lies in the earlier page is named after that item now: at most a few, in the turn the page ends in.
				const ids = new Set(blockIds(view));
				const renamed = before.filter(id => !ids.has(id));
				expect(renamed.length).toBeLessThanOrEqual(2);
				expect(renamed.filter(id => !boundary.has(id))).toEqual([]);
			}
			expect(view).toEqual(WHOLE);
		}
	});
});

describe("the session store", () => {
	function open() {
		let feed: SessionFeed | null = null;
		const asked: number[] = [];
		const fail = { next: false };
		const api = {
			open(given: SessionFeed) {
				feed = given;
				return () => undefined;
			},
			resync() {},
			async timelineBefore(before: number) {
				asked.push(before);
				if (fail.next) {
					fail.next = false;
					throw new Error("offline");
				}
				return pageOf(ITEMS, before, 30);
			},
		} as unknown as SessionApi;
		const store = createSessionStore(api);
		store.start();
		return { store, feed: feed as unknown as SessionFeed, asked, fail };
	}
	const settled = () => new Promise(resolve => setTimeout(resolve, 0));

	it("merges earlier pages under live output, and ends with the view of the whole timeline", async () => {
		const { store, feed, asked } = open();
		// The snapshot is taken in the middle of the last turn; the rest of it arrives live, deltas included.
		const cut = FEED.findLastIndex(entry => "item" in entry && entry.item.kind === "user") + 12;
		const stored = FEED.slice(0, cut).flatMap(entry => ("item" in entry ? [entry.item] : []));
		feed.onSnapshot(snapshotOf(stored));
		expect(store.getState().older).toBe("more");
		expect(store.getState().view.lastSeq).toBe(stored.at(-1)!.seq);

		const live = FEED.slice(cut);
		const half = Math.floor(live.length / 2);
		const play = (entries: FeedEntry[]) => {
			for (const entry of entries) "item" in entry ? feed.onItem(entry.item) : feed.onDelta(entry.delta);
		};
		play(live.slice(0, half));
		const before = store.getState().view;

		// An earlier page arrives while the turn is streaming: what streamed stays, and so do the blocks' ids.
		store.loadOlder();
		expect(store.getState().older).toBe("loading");
		store.loadOlder();
		await settled();
		expect(asked).toHaveLength(1);
		const merged = store.getState().view;
		expect(merged.turns.at(-1)).toEqual(before.turns.at(-1));
		expect(blockIds(before).filter(id => !blockIds(merged).includes(id))).toEqual([]);
		expect(blockIds(merged).length).toBeGreaterThan(blockIds(before).length);

		play(live.slice(half));
		while (store.getState().older !== "none") {
			store.loadOlder();
			await settled();
		}
		expect(shape(store.getState().view)).toEqual(shape(WHOLE));
		expect(store.getState().turnsEnded).toBe(1);
	});

	it("keeps the earlier pages through a reconnect, and says when a page could not be read", async () => {
		const { store, feed, fail } = open();
		feed.onSnapshot(snapshotOf(ITEMS.slice(0, -10)));
		fail.next = true;
		store.loadOlder();
		await settled();
		expect(store.getState().older).toBe("failed");
		store.loadOlder();
		await settled();
		expect(store.getState().older).toBe("more");
		const first = store.getState().view.turns[0]!;

		// The snapshot after a reconnect holds the newest part only; it joins what is held.
		feed.onSnapshot(snapshotOf(ITEMS));
		const view = store.getState().view;
		expect(view.turns[0]).toEqual(first);
		expect(view.lastSeq).toBe(ITEMS.at(-1)!.seq);
		expect(sessionUsage(view)).toEqual(sessionUsage(WHOLE));
		while (store.getState().older !== "none") {
			store.loadOlder();
			await settled();
		}
		expect(store.getState().view).toEqual(WHOLE);
	});
});
