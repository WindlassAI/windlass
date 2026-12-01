/// <reference lib="es2023.array" />
// Real session recorder, sleep/stop hooks and SQLite, with a clock and a stalled turn.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { applyDelta, emptyView, fromSnapshot } from "../web/src/lib/timeline.js";
import type { AcpUpdate } from "../server/src/contract.js";

process.env.WLP_SECRET = randomBytes(32).toString("hex");
process.env.WLP_DEMO = "1";
process.env.WLP_SANDBOX = "fake";
const { agentSession } = await import("../server/src/actors/agent-session.js");
const { timelineFixture: fixture } = await import("../fixtures/acp-agent/timeline.js");
const next = () => new Promise<void>(r => setImmediate(r));

const textOf = (update: AcpUpdate) => update.sessionUpdate === "agent_message_chunk" && update.content?.text;

for (const action of ["sleep", "stop"] as const)
	test(action + " saves an unfinished ACP message even if the harness never acknowledges cancel", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const f = fixture();
		try {
			const words = ["one", " two", " three"];
			for (const word of words) f.chunk(word);
			assert.deepEqual(
				f.deltas.map(d => "acp" in d && textOf(d.acp)),
				words,
			);
			const stopped =
				action === "sleep"
					? agentSession.config.onSleep!(f.c as never)
					: agentSession.config.actions!.stop(f.c as never);
			await next();
			t.mock.timers.tick(10_000);
			await stopped;
			const stored = f.stored();
			assert.equal(stored.length, 1, "one durable row for the open message");
			const item = stored[0]!;
			assert.ok(item.kind === "acp" && textOf(item.update) === words.join(""));
			const live = f.deltas.reduce(applyDelta, emptyView());
			const reload = fromSnapshot({ timeline: stored, pending: [], windlassSessionId: null });
			const messages = (view: typeof live) =>
				view.turns.flatMap(turn => turn.blocks.flatMap(b => (b.kind === "text" ? [[b.messageId, b.text]] : [])));
			assert.deepEqual(messages(reload), messages(live));
			assert.equal(f.items.length, 0, "storage checkpoint emitted an extra live item");
			if (action === "stop") {
				f.chunk(" four");
				f.recorder.flush();
				f.failInsert();
				const snap = await agentSession.config.actions!.snapshot(f.c as never);
				assert.deepEqual(
					snap.timeline,
					f.items,
					"snapshot must prefer the completed message in memory after a failed write",
				);
				t.mock.timers.tick(401);
				await f.vars.serial;
				assert.equal(f.stored().length, 1);
				const final = f.stored()[0]!;
				assert.ok(
					final.kind === "acp" && final.messageKey === item.messageKey && textOf(final.update) === "one two three four",
				);
			}
		} finally {
			f.sql.close();
		}
	});

test("a one-second burst broadcasts immediately and uses at most three SQLite inserts", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const f = fixture();
	try {
		for (let i = 0; i < 20; i++) {
			f.recorder.update({ sessionUpdate: "tool_call_update", toolCallId: "tool", status: "in_progress" });
			assert.equal(f.items.length, i + 1);
			t.mock.timers.tick(50);
			await f.vars.serial;
		}
		t.mock.timers.tick(400);
		await f.vars.serial;
		assert.equal(f.stored().length, 20);
		assert.ok(f.writes() <= 3, `burst used ${f.writes()} SQLite inserts`);
	} finally {
		f.sql.close();
	}
});

test("a running turn updates a single durable refusal row and flushes once more on exit", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { observeNetwork } = await import("../server/src/actors/agent-session.js");
	const f = fixture();
	const replacements: import("../server/src/contract.js").NetworkBlockedItem[] = [];
	const c = {
		...f.c,
		db: { ...f.c.db, transaction: (run: (db: typeof f.c.db) => Promise<void>) => run(f.c.db) },
		broadcast(name: string, value: never) {
			if (name === "networkBlocked") replacements.push(value);
			f.c.broadcast(name, value);
		},
	};
	Object.assign(f.vars.meta, { place: { kind: "machine", machineId: "m_test" }, machineName: "Build box" });
	const reasons = ["machine_policy", "private", "provider", "malformed"] as const;
	let reads = 0;
	const read = async () => {
		reads++;
		return {
			broker: reads <= 2 ? "first" : "replacement",
			hosts: reasons.map((reason, i) => ({
				reason,
				host: "test" + i + ".example",
				port: 443,
				firstAt: 12,
				lastAt: 12 + reads,
				count: reads <= 2 ? reads : 1,
			})),
			overflow: reads <= 2 ? reads : 1,
		};
	};
	try {
		const finish = await observeNetwork(
			c as never,
			f.vars.meta as never,
			1,
			{ blockedNetwork: read } as never,
			{} as never,
		);
		assert.ok(finish);
		assert.equal(reads, 1);
		const first = f.items[0];
		assert.ok(first?.kind === "network.blocked");
		assert.deepEqual(
			first.hosts.map(h => [h.reason, h.allow]),
			[
				["machine_policy", "machine"],
				["private", "never"],
				["provider", "never"],
				["malformed", "never"],
			],
		);
		assert.deepEqual(first.hosts[0]?.machineNames, ["Build box"]);
		for (const h of first.hosts)
			await assert.rejects(agentSession.config.actions!.allowHost(c as never, { host: h.host! }), /runner.*egress/);
		t.mock.timers.tick(19_999);
		assert.equal(reads, 1);
		t.mock.timers.tick(1);
		await next();
		assert.equal(replacements.length, 1);
		await finish();
		t.mock.timers.tick(120_000);
		assert.equal(reads, 3);
		assert.equal(f.items.length, 1);
		assert.deepEqual(
			[first, ...replacements].map(i => i.revision),
			[1, 2, 3],
		);
		assert.deepEqual(
			replacements.map(item => [item.seq, item.hosts[0]?.count, item.overflow]),
			[
				[first.seq, 2, 2],
				[first.seq, 3, 3],
			],
		);
		assert.deepEqual(f.stored(), [replacements[1]]);
		const legacy = fromSnapshot({
			timeline: [
				...f.stored(),
				{ seq: first.seq + 1, at: 16, turn: 1, kind: "platform", level: "info", text: "still running" },
			],
			pending: [],
			windlassSessionId: null,
		});
		assert.equal(legacy.gap, false);
		assert.equal(legacy.lastSeq, first.seq + 1);
	} finally {
		f.sql.close();
	}
});

test("a restricted hosted DNS observation can be allowed before its turn ends", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { observeNetwork } = await import("../server/src/actors/agent-session.js");
	const { getLayer } = await import("../server/src/layer.js");
	const layer = await getLayer();
	const f = fixture();
	const applied: string[] = [],
		requested: string[] = [];
	const host = "registry.example";
	const user = {
		internalTokenGeneration: async () => 0,
		internalNetworkRequests: async ({ hosts }: { hosts: string[] }) => {
			requested.push(...hosts);
			return { full: [] };
		},
		internalAllowHost: async () => ({ allowed: true, hosts: [host], setting: null, network: {} }),
	};
	const c = {
		...f.c,
		client: () => ({ user: { get: () => user } }),
		db: { ...f.c.db, transaction: (run: (db: typeof f.c.db) => Promise<void>) => run(f.c.db) },
	};
	Object.assign(f.vars.meta, {
		repo: { id: 1, owner: "acme", name: "repo" },
		sandboxId: "box",
		sessionId: "s_test",
		turns: 1,
	});
	Object.assign(f.vars, { hostsAllowed: new Map() });
	const prior = { egress: layer.sandboxes.egress, setNetwork: layer.sandboxes.setNetwork };
	Object.assign(layer.sandboxes, {
		egress: () => "restricted",
		// The provider reads the session's network when it applies it (agent-session/common.ts `networkReader`).
		setNetwork: async (_id: string, { latest }: { latest: () => { network?: string[] } | null }) => {
			applied.push(...(latest()?.network ?? []));
			return true;
		},
	});
	try {
		let found: string[] = [];
		let reads = 0;
		const finish = await observeNetwork(
			c as never,
			f.vars.meta as never,
			1,
			{
				blockedHosts: async () => {
					reads++;
					return found;
				},
			} as never,
			layer,
		);
		assert.ok(finish);
		t.mock.timers.tick(20_000);
		await next();
		assert.equal(reads, 2);
		found = [host];
		t.mock.timers.tick(39_999);
		assert.equal(reads, 2, "idle DNS sampling backs off");
		t.mock.timers.tick(1);
		await next();
		const row = f.stored().find(item => item.kind === "network.blocked");
		assert.ok(row?.kind === "network.blocked");
		assert.deepEqual(
			row.hosts.map(h => [h.host, h.port, h.count, h.allow]),
			[[host, null, 1, "repository"]],
		);
		t.mock.timers.tick(20_000);
		await next();
		assert.equal(reads, 4, "a new host restores the initial interval");
		const allowed = await agentSession.config.actions!.allowHost(c as never, { host });
		assert.equal(allowed.applied, true);
		assert.deepEqual(applied, [host]);
		await finish();
		assert.deepEqual(requested, [host], "a repeated scan must not file another request");
		assert.equal(f.stored().filter(item => item.kind === "network.blocked").length, 1);
	} finally {
		Object.assign(layer.sandboxes, prior);
		f.sql.close();
	}
});

for (const flag of ["stopping", "destroying"])
	test(flag + " cancels polling without a final network read", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const { observeNetwork } = await import("../server/src/actors/agent-session.js");
		const f = fixture();
		try {
			let reads = 0;
			const blockedNetwork = async () => {
				reads++;
				return { broker: "first", hosts: [], overflow: 0 };
			};
			const finish = await observeNetwork(
				f.c as never,
				f.vars.meta as never,
				1,
				{ blockedNetwork } as never,
				{} as never,
			);
			assert.ok(finish);
			Object.assign(f.vars, { [flag]: true });
			await finish();
			t.mock.timers.tick(120_000);
			assert.equal(reads, 1);
		} finally {
			f.sql.close();
		}
	});

test("a snapshot carries the newest page, then the items not stored yet, and the earlier pages on request", async t => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { PAGE_ITEMS } = await import("../server/src/actors/agent-session/pages.js");
	const f = fixture();
	const { snapshot, timelineBefore } = agentSession.config.actions!;
	try {
		const empty = await snapshot(f.c as never);
		assert.deepEqual([empty.timeline, empty.olderBefore, empty.earlier], [[], null, undefined]);

		const stored = PAGE_ITEMS + 20;
		const insert = f.sql.prepare("INSERT INTO timeline (seq, turn, kind, at, item) VALUES (?, 1, 'platform', ?, ?)");
		for (let seq = 1; seq <= stored; seq++)
			insert.run(
				seq,
				seq,
				JSON.stringify({ seq, at: seq, turn: 1, kind: "platform", level: "info", text: `line ${seq}` }),
			);
		f.vars.nextSeq = stored + 1;

		// Two items the write queue could not store: the snapshot ends with them, past the page's bounds.
		f.recorder.update({ sessionUpdate: "tool_call_update", toolCallId: "tool", status: "in_progress" });
		f.recorder.update({ sessionUpdate: "tool_call_update", toolCallId: "tool", status: "completed" });
		f.failInsert();
		const snap = await snapshot(f.c as never);
		assert.equal(f.stored().length, stored, "the fixture's write should have failed");
		const seqs = snap.timeline.map(item => item.seq);
		assert.deepEqual(
			seqs,
			Array.from({ length: PAGE_ITEMS + 2 }, (_, i) => 21 + i),
		);
		assert.deepEqual(snap.timeline.slice(-2), f.items);
		assert.equal(snap.olderBefore, 21);
		assert.deepEqual(snap.earlier, { turns: [], calls: [] });

		const older = await timelineBefore(f.c as never, { before: snap.olderBefore! });
		assert.deepEqual(
			older.items.map(item => item.seq),
			Array.from({ length: 20 }, (_, i) => i + 1),
		);
		assert.deepEqual([older.olderBefore, older.earlier], [null, undefined]);
		const few = await timelineBefore(f.c as never, { before: 21, limit: 5 });
		assert.deepEqual([few.items.map(item => item.seq), few.olderBefore], [[16, 17, 18, 19, 20], 16]);
		// A position past what is stored gives no item that is not stored yet.
		const past = await timelineBefore(f.c as never, { before: 1_000_000, limit: 2 });
		assert.deepEqual(
			past.items.map(item => item.seq),
			[stored - 1, stored],
		);
		for (const input of [{ before: 0 }, { before: 1.5 }, { before: 5, limit: 0 }, {}])
			await assert.rejects(timelineBefore(f.c as never, input as never), /position in the timeline/);
	} finally {
		f.sql.close();
	}
});
