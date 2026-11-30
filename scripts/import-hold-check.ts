/**
 * The import hold (server/src/import/hold.ts) without a server: every held actor type creates `import_hold`, a held
 * wake touches nothing but the hold itself, and an empty table leaves the wake to run as it did; the hold, status and
 * release actions on an in-memory database; and the import's service token reaching the import actions and nothing else.
 *
 *   cd server && npx tsx --test ../scripts/import-hold-check.ts
 */
import "./check-secret.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import {
	EXPORT_SUBJECT,
	IMPORT_SUBJECT,
	requireService,
	requireServiceConnection,
	requireServiceFor,
} from "../server/src/auth.js";
import {
	HELD_TYPES,
	holdActor,
	holdStatus,
	type ImportHold,
	readHold,
	refuseWhileHeld,
	releaseActor,
	startsWork,
} from "../server/src/import/hold.js";
import { registry } from "../server/src/registry.js";
import { issueServiceToken } from "../server/src/tokens.js";

function database(t?: TestContext) {
	const sql = new DatabaseSync(":memory:");
	t?.after(() => sql.close());
	const execute = async <Row>(query: string, ...args: unknown[]) =>
		sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
	const db = {
		execute,
		transaction: async <T>(fn: (tx: { execute: typeof execute }) => Promise<T>) => {
			sql.exec("BEGIN");
			try {
				const value = await fn({ execute });
				sql.exec("COMMIT");
				return value;
			} catch (error) {
				sql.exec("ROLLBACK");
				throw error;
			}
		},
		close: async () => {},
	};
	return { sql, db };
}

type Definition = {
	config: {
		db?: { onMigrate(db: unknown): Promise<void> };
		onWake?: (c: unknown) => unknown;
	};
};
const definitions = registry.config.use as unknown as Record<string, Definition>;

async function tablesOf(type: string) {
	const { sql, db } = database();
	try {
		await definitions[type]!.config.db!.onMigrate(db);
		return new Set(
			(sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(r => r.name),
		);
	} finally {
		sql.close();
	}
}

test("every held actor type creates import_hold, and the others do not", async () => {
	for (const type of Object.keys(definitions))
		assert.equal(
			(await tablesOf(type)).has("import_hold"),
			(HELD_TYPES as readonly string[]).includes(type),
			`${type}: import_hold`,
		);
});

const HOLD: ImportHold = { exportId: "x_0123456789abcdef", at: 1 };

/**
 * A context that records every member read beyond the ones given. `vars` carries the hold and what the wake checks
 * before it (a session's meta, an item's stored row); nothing else is there to read.
 */
function watched(vars: Record<string, unknown>, given: Record<string, unknown> = {}) {
	const touched: string[] = [];
	const watch = <T extends object>(target: T, prefix: string): T =>
		new Proxy(target, {
			get(object, property) {
				if (typeof property === "symbol" || property === "then") return undefined;
				if (!(property in object)) touched.push(prefix + property);
				return (object as Record<string, unknown>)[property];
			},
		});
	const c = watch({ ...given, key: ["u_hold", "x"], vars: watch({ ...vars }, "vars.") }, "");
	return { c, touched };
}

/** What each type's wake reads before its hold check: nothing it acts on. */
const BEFORE_HOLD: Record<string, Record<string, unknown>> = {
	agentSession: { meta: { sessionId: "x", uid: "u_hold" } },
	workItem: { stored: { meta: {}, item: {} } },
};

test("a held wake reads its hold and returns, for every held type that has a wake", async t => {
	const lines: string[] = [];
	t.mock.method(console, "log", (line: string) => lines.push(line));
	for (const type of HELD_TYPES) {
		const wake = definitions[type]!.config.onWake;
		if (!wake) {
			assert.equal(type, "slackWorkspace", `${type} has no wake`);
			continue;
		}
		const { c, touched } = watched({ ...BEFORE_HOLD[type], importHold: HOLD });
		await wake(c);
		assert.deepEqual(touched, [], `${type}: a held wake touched more than its hold`);
		assert.ok(
			lines.some(line => line.includes(`import.held_wake type=${type} `)),
			`${type}: a held wake says so in the log`,
		);
	}
});

test("with no hold the wake goes on past the check, as it did before", async t => {
	// The context has nothing the wake's work needs, so that work fails, here or in the background: what counts is
	// that it was reached.
	const quiet = () => undefined;
	process.on("unhandledRejection", quiet);
	t.after(() => process.off("unhandledRejection", quiet));
	t.mock.method(console, "warn", quiet);
	const given = {
		keepAwake: (work: Promise<unknown>) => Promise.resolve(work).catch(quiet),
		log: { warn: quiet, error: quiet, info: quiet },
	};
	for (const type of HELD_TYPES) {
		const wake = definitions[type]!.config.onWake;
		if (!wake) continue;
		const { c, touched } = watched({ ...BEFORE_HOLD[type], importHold: null }, given);
		await Promise.resolve()
			.then(() => wake(c))
			.catch(quiet);
		assert.ok(touched.length > 0, `${type}: an un-held wake stopped at the hold check`);
	}
	await new Promise(resolve => setTimeout(resolve, 50));
});

test("refuseWhileHeld and startsWork pass straight through without a hold", async () => {
	const free = { vars: { importHold: null } };
	const held = { vars: { importHold: HOLD } };
	assert.doesNotThrow(() => refuseWhileHeld(free));
	assert.throws(
		() => refuseWhileHeld(held),
		(error: { code?: string }) => error.code === "restoring",
	);
	const calls: unknown[][] = [];
	const action = (c: { vars: { importHold: ImportHold | null } }, a: number, b: string) => {
		calls.push([c, a, b]);
		return `${a}${b}`;
	};
	const guarded = startsWork(action);
	assert.equal(guarded(free, 1, "x"), "1x");
	assert.deepEqual(calls, [[free, 1, "x"]]);
	assert.throws(
		() => guarded(held, 2, "y"),
		(error: { code?: string }) => error.code === "restoring",
	);
	assert.equal(calls.length, 1, "a refused call does not reach the action");
	// An async action's own result comes back as it is.
	const later = startsWork(async (_c: typeof free) => 7);
	assert.equal(await later(free), 7);
});

function caller(t: TestContext, subject: string) {
	const { sql, db } = database(t);
	sql.exec(
		"CREATE TABLE import_hold (id INTEGER PRIMARY KEY CHECK (id = 1), export_id TEXT NOT NULL, at INTEGER NOT NULL)",
	);
	let slept = 0;
	const c = {
		key: ["u_hold"],
		conn: { params: { token: issueServiceToken(subject) } },
		db: db as never,
		vars: { importHold: null as ImportHold | null, importReleased: undefined as boolean | undefined },
		sleep: () => {
			slept++;
		},
	};
	return { c, sql, slept: () => slept };
}

const code = (expected: string) => (error: { code?: string }) => error.code === expected;

test("hold, status and release", async t => {
	const { c, slept } = caller(t, IMPORT_SUBJECT);
	assert.deepEqual(await holdStatus(c), { held: null, awaitingWake: false });
	const hold = await holdActor(c, HOLD.exportId);
	assert.equal(hold.exportId, HOLD.exportId);
	assert.deepEqual(c.vars.importHold, hold);
	assert.deepEqual(await holdActor(c, HOLD.exportId), hold, "holding again for the same export is a no-op");
	await assert.rejects(holdActor(c, "x_ffffffffffffffff"), code("import_conflict"));
	await assert.rejects(holdActor(c, "not-an-export"), code("bad_request"));
	await assert.rejects(releaseActor(c, "user", "x_ffffffffffffffff"), code("import_conflict"));
	assert.ok(await readHold(c.db as never), "a refused release keeps the hold");

	// What release arms runs while the hold is still there, so a failed arm leaves the actor held.
	await assert.rejects(
		releaseActor(c, "user", HOLD.exportId, async () => {
			throw new Error("the schedule is down");
		}),
	);
	assert.ok(await readHold(c.db as never));
	assert.equal(slept(), 0);
	let armedWhileHeld = false;
	assert.deepEqual(
		await releaseActor(c, "user", HOLD.exportId, async () => {
			armedWhileHeld = (await readHold(c.db as never)) !== null;
		}),
		{ released: true },
	);
	assert.ok(armedWhileHeld);
	assert.equal(await readHold(c.db as never), null);
	assert.equal(c.vars.importHold, null);
	assert.equal(slept(), 1, "the release puts the actor to sleep, so its next start runs the whole wake");
	assert.deepEqual(await holdStatus(c), { held: null, awaitingWake: true });
	assert.deepEqual(await releaseActor(c, "user", HOLD.exportId), { released: false }, "a second release is a no-op");
	assert.equal(slept(), 1);
});

test("only the import's token reaches the import actions, and it reaches nothing else", async t => {
	for (const subject of ["call", EXPORT_SUBJECT, "billing"]) {
		const { c } = caller(t, subject);
		await assert.rejects(holdActor(c, HOLD.exportId), code("forbidden"), subject);
		await assert.rejects(holdStatus(c), code("forbidden"), subject);
		await assert.rejects(releaseActor(c, "user", HOLD.exportId), code("forbidden"), subject);
	}
	const importer = caller(t, IMPORT_SUBJECT).c;
	assert.throws(() => requireService(importer), code("forbidden"));
	assert.throws(() => requireServiceFor(importer, "call"), code("forbidden"));
	assert.throws(() => requireServiceFor(importer, EXPORT_SUBJECT), code("forbidden"));
	assert.doesNotThrow(() => requireServiceConnection(importer, "call"));
	assert.doesNotThrow(() => requireService(caller(t, "call").c));
});

test("a database without import_hold (a check's hand-made schema) holds nothing", async t => {
	const sql = new DatabaseSync(":memory:");
	t.after(() => sql.close());
	const execute = async <Row>(query: string, ...args: unknown[]) =>
		sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
	assert.equal(await readHold({ execute } as never), null);
	await assert.rejects(readHold({ execute: async () => Promise.reject(new Error("disk I/O error")) } as never));
});
