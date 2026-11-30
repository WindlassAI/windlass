/**
 * Removed machines do not outlive their keep window, and the orphan cleanup (server/src/machines/orphans.ts) touches
 * only machine actors no index row names: the machine actor's actions over an in-memory database, the sweep over
 * stand-in seams.
 *
 *   cd server && npx tsx --test ../scripts/machine-orphans-check.ts
 */
import "./check-secret.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { serviceParams } from "../server/src/auth.js";
import { machine, machineTables, type MachineUpdate } from "../server/src/actors/machine.js";
import { machineActions, machineTables as indexTables } from "../server/src/actors/user-machines.js";
import { MACHINE_EXPIRY_MS, REMOVED_MACHINE_KEEP_MS } from "../server/src/contract.js";
import { sweepMachines, type OrphanSeams } from "../server/src/machines/orphans.js";
import { machineActor } from "../server/src/sandbox/runner-layer.js";

function memory(t: TestContext) {
	const sql = new DatabaseSync(":memory:");
	t.after(() => sql.close());
	const execute = async <Row>(query: string, ...args: unknown[]) =>
		sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
	return {
		sql,
		db: { execute, transaction: async <T>(fn: (tx: { execute: typeof execute }) => Promise<T>) => fn({ execute }) },
	};
}

/** A machine actor's context: its database, alarms, the user index it publishes to and whether it destroyed itself. */
async function machineFixture(t: TestContext, indexed = false) {
	const { sql, db } = memory(t);
	await machineTables(db as never);
	sql
		.prepare(
			"INSERT INTO machine (id, name, version, public_key, created, seen) VALUES (1, 'Mac', '0.9.0', 'key', ?, ?)",
		)
		.run(Date.now(), Date.now());
	const published: [string, MachineUpdate | null][] = [];
	const alarms: { action: string; runAt: number }[] = [];
	const closed: number[] = [];
	const c = {
		db,
		key: ["u_owner", "m_0123456789abcdef"],
		conn: { params: serviceParams() },
		scheduledFire: undefined as { id: string } | undefined,
		destroyed: false,
		destroy() {
			c.destroyed = true;
		},
		schedule: {
			at: async (runAt: number, action: string) => {
				alarms.push({ action, runAt });
				return action;
			},
			list: async () => alarms,
		},
		vars: {
			live: null as null | { ws: { send(): boolean; close(code: number): void } },
			work: Promise.resolve(),
			greeting: null,
			loginRemovals: new Set(),
			retryOnFrame: false,
			nextSlotCheck: 0,
		},
		client: () => ({
			user: {
				get: () => ({
					internalMachineChanged: async (id: string, facts: MachineUpdate | null) => {
						published.push([id, facts]);
					},
					internalMachineIndexed: async () => indexed,
				}),
			},
		}),
	};
	const actions = machine.config.actions! as unknown as Record<
		string,
		(c: unknown, ...args: unknown[]) => Promise<unknown>
	>;
	const row = () => sql.prepare("SELECT removed_at, created FROM machine").get() as { removed_at: number | null };
	const fire = (action: string) => {
		c.scheduledFire = { id: action };
		return actions[action]!(c).finally(() => {
			c.scheduledFire = undefined;
		});
	};
	return { c, sql, actions, published, alarms, closed, row, fire };
}

test("removing a machine schedules its actor's destruction, and the alarm destroys it", async t => {
	const f = await machineFixture(t);
	await f.actions.internalRevoke(f.c, true);
	const removedAt = f.row().removed_at!;
	assert.ok(removedAt > 0, "the machine is a tombstone");
	assert.deepEqual(f.published, [["m_0123456789abcdef", null]], "the user's index forgets it");
	assert.deepEqual(
		f.alarms.filter(a => a.action === "forget"),
		[{ action: "forget", runAt: removedAt + REMOVED_MACHINE_KEEP_MS }],
	);
	assert.equal(f.c.destroyed, false, "kept so that an offline runner still hears it was removed");
	await assert.rejects(f.actions.forget(f.c), (e: { code?: string }) => e.code === "forbidden");
	await f.fire("forget");
	assert.equal(f.c.destroyed, true);
});

test("the 90-day expiry takes the same path", async t => {
	const f = await machineFixture(t);
	f.sql.prepare("UPDATE machine SET created = ?, seen = NULL").run(Date.now() - MACHINE_EXPIRY_MS - 1000);
	await f.fire("expire");
	assert.ok(f.row().removed_at);
	assert.ok(f.alarms.some(a => a.action === "forget"));
});

test("the forget alarm leaves a machine that is not removed", async t => {
	const f = await machineFixture(t);
	await f.fire("forget");
	assert.equal(f.c.destroyed, false);
	assert.equal(f.row().removed_at, null);
});

test("the orphan cleanup refuses a machine its owner's index names, offline or not", async t => {
	const f = await machineFixture(t, true);
	assert.equal(await f.actions.internalForgetOrphan(f.c), "listed");
	assert.equal(f.c.destroyed, false);
	assert.equal(f.row().removed_at, null);
	assert.deepEqual(f.published, []);
});

test("the orphan cleanup removes and destroys an unindexed machine, telling a connected runner", async t => {
	const f = await machineFixture(t, false);
	const sent: unknown[] = [];
	f.c.vars.live = {
		ws: {
			send: (frame?: unknown) => (sent.push(frame), true),
			close: code => void f.closed.push(code),
		},
	};
	assert.equal(await f.actions.internalForgetOrphan(f.c), "forgotten");
	assert.equal(f.c.destroyed, true);
	assert.ok(f.row().removed_at);
	assert.deepEqual(f.closed, [1008]);
	assert.ok(sent.some(frame => (frame as { reason?: string }).reason === "removed"));
});

test("an index row of any kind keeps a machine: listed, offline and a pairing being confirmed", async t => {
	const { db } = memory(t);
	await indexTables(db as never);
	const facts = JSON.stringify({ status: "offline", since: 0, runnerVersion: "0.9.0", warnings: [], report: null });
	for (const [id, expires] of [
		["m_listed", null],
		["m_reserved", Date.now() + 60_000],
	] as const)
		await db.execute(
			"INSERT INTO machines (id, name, os, arch, facts, expires) VALUES (?, 'Mac', 'linux', 'x64', ?, ?)",
			id,
			facts,
			expires,
		);
	const c = { db, key: ["u_owner"], conn: { params: serviceParams() } } as never;
	assert.equal(await machineActions.internalMachineIndexed(c, "m_listed"), true);
	assert.equal(await machineActions.internalMachineIndexed(c, "m_reserved"), true);
	assert.equal(await machineActions.internalMachineIndexed(c, "m_gone"), false);
	await assert.rejects(
		machineActions.internalMachineIndexed({ db, key: ["u_owner"], conn: { params: {} } } as never, "m_listed"),
	);
});

/** Machines of three users: listed online and offline, a reservation, two orphans, a user with no actor, one failure. */
function seams(): OrphanSeams & { forgotten: string[] } {
	const index: Record<string, Record<string, boolean>> = {
		u_a: { m_online: true, m_offline: true, m_reserved: true, m_removed: false, m_raced: false },
		u_b: { m_stray: false },
	};
	const status: Record<string, string> = {
		m_online: "online",
		m_offline: "offline",
		m_reserved: "waiting",
		m_removed: "removed",
		m_raced: "offline",
		m_stray: "offline",
	};
	const forgotten: string[] = [];
	return {
		forgotten,
		async *machines() {
			for (const id of ["m_online", "m_offline", "m_reserved", "m_removed", "m_raced"]) yield ["u_a", id];
			yield ["u_b", "m_stray"];
			yield ["u_nobody", "m_left"];
			yield ["u_c", "m_broken"];
		},
		indexed: async (uid, id) => {
			if (uid === "u_c") throw new Error("the user actor did not answer");
			return index[uid]?.[id] ?? null;
		},
		status: async (_uid, id) => status[id]!,
		forget: async (uid, id) => {
			// Paired again between the report and the removal: the machine actor checks the index itself.
			if (id === "m_raced") return "listed";
			forgotten.push(`${uid}/${id}`);
			return "forgotten";
		},
	};
}

test("the cleanup only reports by default", async () => {
	const s = seams();
	const lines: string[] = [];
	const totals = await sweepMachines(s, { remove: false, print: line => lines.push(line) });
	assert.deepEqual(s.forgotten, []);
	assert.deepEqual(totals, { listed: 3, orphans: 3, destroyed: 0, skipped: 2 });
	assert.deepEqual(lines, [
		"orphan   u_a/m_removed  removed",
		"orphan   u_a/m_raced  offline",
		"orphan   u_b/m_stray  offline",
		"skipped  u_nobody/m_left  the user has no actor",
		"skipped  u_c/m_broken  the user actor did not answer",
		"machine actors: 3 listed, 3 orphans, 2 skipped. Nothing was changed: run again with --remove to destroy the orphans.",
	]);
});

test("--remove destroys only true orphans and skips every listed machine", async () => {
	const s = seams();
	const lines: string[] = [];
	const totals = await sweepMachines(s, { remove: true, print: line => lines.push(line) });
	assert.deepEqual(s.forgotten, ["u_a/m_removed", "u_b/m_stray"]);
	assert.deepEqual(totals, { listed: 4, orphans: 2, destroyed: 2, skipped: 2 });
	assert.ok(lines.includes("kept     u_a/m_raced  the user's index names it now"));
	assert.equal(lines.at(-1), "machine actors: 4 listed, 2 orphans, 2 skipped; 2 destroyed.");
	const one = seams();
	await sweepMachines(one, { remove: true, uid: "u_b", print: () => {} });
	assert.deepEqual(one.forgotten, ["u_b/m_stray"]);
});

test("a session reads a destroyed machine as removed", async () => {
	const gone = () => Promise.reject(Object.assign(new Error("gone"), { group: "actor", code: "not_found" }));
	const client = () => ({
		machine: {
			get: () => ({
				internalFacts: gone,
				internalTurnSlot: gone,
				internalAttach: gone,
				internalPausedSession: gone,
				internalReleaseTurnSlot: gone,
			}),
		},
	});
	const m = machineActor(client, "u_a", "m_removed");
	assert.equal((await m.facts()).status, "removed");
	assert.deepEqual(await m.turnSlot("s_1", 1, 1), { state: "removed" });
	assert.deepEqual(await m.attach("s_1", "ticket"), { ok: false, reason: "removed" });
	assert.equal(await m.pausedSession("s_1", true), true);
	await m.releaseSlot("s_1", 1);
	const failing = () => ({
		machine: { get: () => ({ internalFacts: () => Promise.reject(new Error("timeout")) }) },
	});
	await assert.rejects(machineActor(failing, "u_a", "m_x").facts(), /timeout/);
});
