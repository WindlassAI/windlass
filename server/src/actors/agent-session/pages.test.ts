// Run: cd server && npx tsx --test src/actors/agent-session/pages.test.ts
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import type { TimelineItem, TurnUsage } from "../../contract.js";
import { PAGE_BYTES, PAGE_ITEMS, earlierFacts, earlierUsage, readPage } from "./pages.js";

function timeline() {
	const sql = new DatabaseSync(":memory:");
	sql.exec("CREATE TABLE timeline (seq INTEGER PRIMARY KEY, turn, kind, at, item)");
	const insert = sql.prepare("INSERT INTO timeline (seq, turn, kind, at, item) VALUES (?, ?, ?, ?, ?)");
	let seq = 0;
	const queries: string[] = [];
	return {
		queries,
		db: {
			async execute<T>(query: string, ...args: unknown[]) {
				queries.push(query);
				return sql.prepare(query).all(...(args as SQLInputValue[])) as T[];
			},
		},
		add(item: Record<string, unknown> & { turn: number; kind: string }): number {
			seq += 1;
			insert.run(seq, item.turn, item.kind, seq, JSON.stringify({ ...item, seq, at: seq }));
			return seq;
		},
		note: (turn: number, text: string) => ({ turn, kind: "platform", level: "info", text }),
	};
}

const seqs = (items: TimelineItem[]) => items.map(item => item.seq);
const usage = (inputTokens: number, outputTokens: number): TurnUsage => ({
	inputTokens,
	cachedInputTokens: 0,
	outputTokens,
	reasoningTokens: 0,
});
const step = (turn: number, type: string, used: TurnUsage) => ({
	turn,
	kind: "windlass",
	event: { type, data: { messageId: `m${turn}`, usage: used } },
});
const ended = (turn: number, used: TurnUsage | null) => ({
	turn,
	kind: "turn.ended",
	outcome: "completed",
	usage: used,
});

test("an empty timeline is one empty page with nothing before it", async () => {
	const t = timeline();
	assert.deepEqual(await readPage(t.db, 1), { items: [], olderBefore: null });
});

test("a timeline that fits is one whole page", async () => {
	const t = timeline();
	for (let i = 0; i < PAGE_ITEMS; i++) t.add(t.note(1, `line ${i}`));
	const page = await readPage(t.db, PAGE_ITEMS + 1);
	assert.equal(page.items.length, PAGE_ITEMS);
	assert.equal(page.items[0]!.seq, 1);
	assert.equal(page.olderBefore, null);
});

test("a long timeline is paged by count, newest first, each page oldest first", async () => {
	const t = timeline();
	for (let i = 0; i < PAGE_ITEMS + 50; i++) t.add(t.note(1, `line ${i}`));
	const newest = await readPage(t.db, PAGE_ITEMS + 51);
	assert.equal(newest.items.length, PAGE_ITEMS);
	assert.deepEqual([newest.items[0]!.seq, newest.items.at(-1)!.seq], [51, PAGE_ITEMS + 50]);
	assert.equal(newest.olderBefore, 51);
	const older = await readPage(t.db, newest.olderBefore!);
	assert.deepEqual(
		seqs(older.items),
		Array.from({ length: 50 }, (_, i) => i + 1),
	);
	assert.equal(older.olderBefore, null);
	assert.ok(
		t.queries.every(query => query.includes("ORDER BY seq DESC LIMIT")),
		"a page reads only its own rows",
	);
});

test("a page stops at the byte budget, and one item past it is still a page", async () => {
	const t = timeline();
	const big = "x".repeat(100 * 1024);
	for (let i = 0; i < 5; i++) t.add(t.note(1, big));
	const newest = await readPage(t.db, 6);
	assert.deepEqual(seqs(newest.items), [4, 5]);
	assert.equal(newest.olderBefore, 4);
	assert.ok(JSON.stringify(newest.items).length <= PAGE_BYTES + 1024);

	const huge = timeline();
	huge.add(huge.note(1, "small"));
	huge.add(huge.note(1, "y".repeat(PAGE_BYTES * 2)));
	const page = await readPage(huge.db, 3);
	assert.deepEqual(seqs(page.items), [2]);
	assert.equal(page.olderBefore, 2);
	assert.deepEqual(seqs((await readPage(huge.db, 2)).items), [1]);
});

test("a caller's smaller limit is kept, and multi-byte text is counted in bytes", async () => {
	const t = timeline();
	for (let i = 0; i < 10; i++) t.add(t.note(1, `line ${i}`));
	const page = await readPage(t.db, 11, 3);
	assert.deepEqual(seqs(page.items), [8, 9, 10]);
	assert.equal(page.olderBefore, 8);

	const wide = timeline();
	// Three bytes a character: 60,000 characters are 180 kB, so two of them do not fit one page.
	for (let i = 0; i < 2; i++) wide.add(wide.note(1, "€".repeat(60_000)));
	assert.deepEqual(seqs((await readPage(wide.db, 3)).items), [2]);
});

test("what the items before a page add up to", async () => {
	const t = timeline();
	// Turn 1 ended with its own count; turn 2 is still running when the page starts.
	t.add(step(1, "step.ended", usage(100, 10)));
	t.add(step(1, "step.failed", usage(50, 0)));
	t.add({ turn: 1, kind: "windlass", event: { type: "step.started", data: { messageId: "m1" } } });
	t.add(ended(1, usage(170, 12)));
	t.add(step(2, "step.ended", usage(7, 3)));
	const boundary = t.add(t.note(2, "the page starts here"));
	t.add(step(2, "step.ended", usage(1000, 1000)));

	const facts = await earlierFacts(t.db, null, boundary);
	assert.deepEqual(earlierUsage(facts, boundary), {
		turns: [
			{ turn: 1, calls: 2, usage: usage(150, 10), end: { usage: usage(170, 12) } },
			{ turn: 2, calls: 1, usage: usage(7, 3) },
		],
		calls: [
			{ turn: 1, messageId: "m1", ...usage(100, 10), failed: false },
			{ turn: 1, messageId: "m1", ...usage(50, 0), failed: true },
			{ turn: 2, messageId: "m2", ...usage(7, 3), failed: false },
		],
	});
	assert.equal(earlierUsage(facts, null), undefined);

	// A later boundary reads only the rows after the last one; an earlier one reads nothing.
	const reads = t.queries.length;
	const further = await earlierFacts(t.db, facts, boundary + 2);
	assert.equal(t.queries.length, reads + 1);
	assert.equal(earlierUsage(further, boundary + 2)!.turns[1]!.calls, 2);
	assert.equal(await earlierFacts(t.db, further, 3), further);
	assert.equal(t.queries.length, reads + 1);
	assert.deepEqual(
		earlierUsage(further, 3)!.turns.map(turn => [turn.turn, turn.calls, turn.end]),
		[[1, 2, undefined]],
	);
});
