// The stored timeline in pages: a snapshot carries its newest part, and `timelineBefore` the parts before it.
// Browser-safe: the web's stand-in backend pages a timeline it holds in memory by the same rule (`pageOf`).
import type { RawAccess } from "rivetkit/db";
import {
	EARLIER_CALLS,
	type EarlierCall,
	type EarlierTurn,
	type EarlierUsage,
	type TimelineItem,
	type TimelinePage,
	type TurnUsage,
} from "../../contract.js";
import { isRecord } from "../../util.js";

/** The most items in one page: a long run of small items stops here. */
export const PAGE_ITEMS = 300;
/**
 * The most stored JSON in one page, in bytes: what keeps a page quick to send over a slow connection.
 * One item larger than this is still a page, of that item alone.
 */
export const PAGE_BYTES = 256 * 1024;

type Db = Pick<RawAccess, "execute">;

/** The newest stored items before `before` that fit a page, oldest first. Reads no more rows than one page and the one before it. */
export async function readPage(
	db: Db,
	before: number,
	limit = PAGE_ITEMS,
): Promise<Pick<TimelinePage, "items" | "olderBefore">> {
	// The row past the limit says whether older items exist.
	const rows = await db.execute<{ seq: number; item: string; bytes: number }>(
		"SELECT seq, item, LENGTH(CAST(item AS BLOB)) AS bytes FROM timeline WHERE seq < ? ORDER BY seq DESC LIMIT ?",
		before,
		limit + 1,
	);
	const kept = taken(
		rows.map(row => row.bytes),
		limit,
	);
	const items = rows
		.slice(0, kept)
		.reverse()
		.map(row => JSON.parse(row.item) as TimelineItem);
	const first = items[0];
	return { items, olderBefore: first && kept < rows.length ? first.seq : null };
}

/** How many items one page takes, given the sizes of the newest items, newest first: up to both bounds, and never none of some. */
function taken(sizes: number[], limit: number): number {
	let kept = 0;
	let bytes = 0;
	for (const size of sizes) {
		bytes += size;
		if (kept >= limit || (kept > 0 && bytes > PAGE_BYTES)) break;
		kept += 1;
	}
	return kept;
}

/** The same page of a timeline held in memory, in `seq` order, with what the items before it add up to. */
export function pageOf(timeline: readonly TimelineItem[], before: number, limit = PAGE_ITEMS): TimelinePage {
	// Past the last item before `before` (a loop: the runner's TypeScript library has no `findLastIndex`).
	let end = timeline.length;
	for (let item = timeline[end - 1]; item && item.seq >= before; item = timeline[end - 1]) end -= 1;
	const newest = timeline.slice(Math.max(0, end - limit - 1), end).reverse();
	const encoder = new TextEncoder();
	const kept = taken(
		newest.map(item => encoder.encode(JSON.stringify(item)).length),
		limit,
	);
	const items = newest.slice(0, kept).reverse();
	const first = items[0];
	const olderBefore = first && kept < newest.length ? first.seq : null;
	const facts = timeline.flatMap(item => factOf(item) ?? []);
	const earlier = earlierUsage({ before: Number.POSITIVE_INFINITY, facts }, olderBefore);
	return { items, olderBefore, ...(earlier && { earlier }) };
}

/** What one stored item says of its turn's usage: a model call's tokens, or the turn's ending. */
interface UsageFact {
	seq: number;
	turn: number;
	call?: EarlierCall;
	end?: NonNullable<EarlierTurn["end"]>;
}

/** The usage facts of every stored item before `before`, kept in memory once read. */
export interface EarlierFacts {
	before: number;
	facts: UsageFact[];
}

const ZERO: TurnUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };
/** The events that end a model call, with its tokens. */
const CALL_ENDS = new Set(["step.ended", "step.failed", "step.refused"]);
const TOKEN_FIELDS = ["inputTokens", "cachedInputTokens", "outputTokens", "reasoningTokens"] as const;

// The same reading of an event's `usage` as the web's timeline reducer: a missing count is zero.
function tokens(usage: Record<string, unknown>): TurnUsage {
	const counted = { ...ZERO };
	for (const field of TOKEN_FIELDS) {
		const value = usage[field];
		if (typeof value === "number" && Number.isFinite(value)) counted[field] = value;
	}
	return counted;
}

function factOf(item: TimelineItem): UsageFact | null {
	if (item.kind === "turn.ended")
		return {
			seq: item.seq,
			turn: item.turn,
			end: {
				usage: item.usage,
				...(item.modelKey && { modelKey: item.modelKey }),
				...(item.context !== undefined && { context: item.context }),
			},
		};
	if (item.kind !== "windlass" || !CALL_ENDS.has(item.event.type)) return null;
	const data = isRecord(item.event.data) ? item.event.data : item.event;
	if (!isRecord(data.usage)) return null;
	return {
		seq: item.seq,
		turn: item.turn,
		call: {
			turn: item.turn,
			messageId: typeof data.messageId === "string" ? data.messageId : "",
			...tokens(data.usage),
			failed: item.event.type !== "step.ended",
		},
	};
}

/**
 * The usage facts of the stored items before `before`. Stored items do not change, so `known` (what an
 * earlier read found) is extended by the rows after it instead of being read again.
 */
export async function earlierFacts(db: Db, known: EarlierFacts | null, before: number): Promise<EarlierFacts> {
	const from = known?.before ?? 0;
	if (known && from >= before) return known;
	const rows = await db.execute<{ item: string }>(
		`SELECT item FROM timeline WHERE seq >= ? AND seq < ? AND (kind = 'turn.ended' OR (kind = 'windlass'
			AND json_extract(item, '$.event.type') IN (${[...CALL_ENDS].map(type => `'${type}'`).join(", ")}))) ORDER BY seq`,
		from,
		before,
	);
	const facts = known ? [...known.facts] : [];
	for (const row of rows) {
		const fact = factOf(JSON.parse(row.item) as TimelineItem);
		if (fact) facts.push(fact);
	}
	return { before, facts };
}

/** What the facts before `before` add up to; undefined when no stored item is before it. */
export function earlierUsage(known: EarlierFacts, before: number | null): EarlierUsage | undefined {
	if (before === null) return undefined;
	const turns = new Map<number, EarlierTurn>();
	const calls: EarlierCall[] = [];
	for (const fact of known.facts) {
		if (fact.seq >= before) break;
		let turn = turns.get(fact.turn);
		if (!turn) {
			turn = { turn: fact.turn, calls: 0, usage: ZERO };
			turns.set(fact.turn, turn);
		}
		if (fact.call) {
			calls.push(fact.call);
			turn.calls += 1;
			const sum = { ...turn.usage };
			for (const field of TOKEN_FIELDS) sum[field] += fact.call[field];
			turn.usage = sum;
		}
		if (fact.end) turn.end = fact.end;
	}
	return { turns: [...turns.values()], calls: calls.slice(-EARLIER_CALLS) };
}
