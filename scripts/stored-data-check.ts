import "./check-secret.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { agentSession } from "../server/src/actors/agent-session.js";
import { user } from "../server/src/actors/user.js";
import { effectSession, workItem } from "../server/src/actors/work-item.js";
import { advance, createItem } from "../server/src/factory/blueprint.js";
import { itemRun, keptWindlassLists } from "../server/src/factory/placement.js";
import { providerStatuses } from "../server/src/credentials/keys.js";
import { cleanDefaults, readAccountDefaults, readDefaults, saveDefaults } from "../server/src/repository-defaults.js";
import { issueServiceToken } from "../server/src/tokens.js";
import { readNetwork, saveSetting } from "../server/src/repository-network.js";

assert.ok("db" in user.config);
assert.ok("db" in workItem.config && "createVars" in workItem.config);
assert.ok("createVars" in agentSession.config);
const userSchema = user.config.db;
const { db: itemSchema, createVars: wakeItem } = workItem.config;
const wakeSession = agentSession.config.createVars;

function database(t: TestContext) {
	const sql = new DatabaseSync(":memory:");
	t.after(() => sql.close());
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
	};
	return { sql, db };
}

const machine = { kind: "machine", machineId: "mac" } as const;
// Saved while a machine's profile was a choice: what the tables below hold, and what it reads back as now.
const start = { ...machine, profile: "docker-windlass-sandbox" };
const startNow = { ...machine, profile: "docker-hardened" };
const accountSchema =
	"CREATE TABLE account_defaults(id INTEGER PRIMARY KEY CHECK(id=1), profile TEXT, model TEXT, updated_at INTEGER NOT NULL)";
const repoSchema =
	"CREATE TABLE repository_defaults(project TEXT PRIMARY KEY, label TEXT NOT NULL, screenshots INTEGER NOT NULL DEFAULT 0, profile TEXT, model TEXT, updated_at INTEGER NOT NULL)";

test("C1 upgrades defaults across skipped releases, preserving rows and filling missing autonomy fields", async t => {
	const { sql, db } = database(t);
	sql.exec(accountSchema);
	sql.exec(repoSchema);
	sql.exec("ALTER TABLE repository_defaults ADD COLUMN hosted_size TEXT");
	sql.exec("ALTER TABLE repository_defaults ADD COLUMN autoApprovePlans INTEGER NOT NULL DEFAULT 0");
	sql.exec("ALTER TABLE repository_defaults ADD COLUMN autoMergeSingles INTEGER NOT NULL DEFAULT 0");
	sql.exec("INSERT INTO account_defaults VALUES(1,'docker-hardened','filed-model',19)");
	sql.exec("INSERT INTO repository_defaults VALUES('github:1','repo',1,NULL,'repo-model',20,'small',0,1)");
	for (let pass = 0; pass < 2; pass++) {
		await userSchema.onMigrate(db as never);
		const account = await readAccountDefaults(db),
			repo = await readDefaults(db, "github:1");
		// The profile a row was saved with is read and left out: a place has one.
		assert.deepEqual([account.model, "profile" in account, account.updatedAt], ["filed-model", false, 19]);
		assert.deepEqual(
			// `autoMergeSingles`, set in the old row, is not read: reviews do not merge by themselves.
			[
				repo.model,
				repo.updatedAt,
				repo.hostedSize,
				"autoMergeSingles" in repo,
				repo.screenshots,
				repo.waitForCiOnEachPart,
			],
			["repo-model", 20, "small", false, true, undefined],
		);
	}
});

test("C1 rolls the upgrade back if a write fails and succeeds on retry", async t => {
	const { sql, db } = database(t);
	sql.exec(accountSchema);
	sql.exec(repoSchema);
	sql.exec("INSERT INTO account_defaults VALUES(1,NULL,'saved',3)");
	sql.exec(
		"CREATE TRIGGER fail_import BEFORE INSERT ON repository_defaults WHEN NEW.project='account' BEGIN SELECT RAISE(ABORT, 'interrupted'); END",
	);
	await assert.rejects(async () => userSchema.onMigrate(db as never), /interrupted/);
	assert.ok(
		sql
			.prepare("PRAGMA table_info(repository_defaults)")
			.all()
			.some(c => c.name === "model"),
	);
	assert.equal(sql.prepare("SELECT model FROM account_defaults").get()?.model, "saved");
	sql.exec("DROP TRIGGER fail_import");
	await userSchema.onMigrate(db as never);
	assert.equal((await readAccountDefaults(db)).model, "saved");
});

for (const previouslyMigrated of [false, true])
	test(`H9 preserves personal destinations and conflicting choices (settings column ${previouslyMigrated})`, async t => {
		const { sql, db } = database(t);
		for (const [schema, table] of [
			[accountSchema, "account_defaults"],
			[repoSchema, "repository_defaults"],
		]) {
			sql.exec(schema);
			sql.exec(`ALTER TABLE ${table} ADD COLUMN start_place TEXT`);
			sql.exec(`ALTER TABLE ${table} ADD COLUMN item_place TEXT`);
		}
		sql.prepare("INSERT INTO account_defaults(id,updated_at,start_place) VALUES(1,12,?)").run(JSON.stringify(start));
		sql
			.prepare(
				"INSERT INTO repository_defaults(project,label,updated_at,start_place,item_place) VALUES(?, '', 9, ?, ?)",
			)
			.run("github:1", JSON.stringify(start), '{"place":"hosted"}');
		if (previouslyMigrated) {
			sql.exec("ALTER TABLE repository_defaults ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'");
			sql.exec("INSERT INTO repository_defaults(project,label,updated_at) VALUES('account','',12)");
			sql.exec("UPDATE repository_defaults SET settings=item_place WHERE project='github:1'");
		}
		for (let pass = 0; pass < 2; pass++) {
			await userSchema.onMigrate(db as never);
			const account = await readAccountDefaults(db),
				repo = await readDefaults(db, "github:1");
			assert.deepEqual(
				[account.place, account.startPlace, "machineProfile" in account],
				[{ machine: "mac" }, { kind: "machine", machineId: "mac" }, false],
			);
			assert.deepEqual([repo.place, repo.previousStartPlace], ["hosted", startNow]);
		}
		await saveDefaults(db, "github:1", "", { model: "changed" }, 40);
		assert.deepEqual((await readDefaults(db, "github:1")).previousStartPlace, startNow);
		const keep = cleanDefaults({ startPlace: { kind: "hosted" } }, { models: () => [], efforts: () => [] });
		await saveDefaults(db, "github:1", "", keep, 41);
		await userSchema.onMigrate(db as never);
		assert.equal((await readDefaults(db, "github:1")).previousStartPlace, undefined);
	});

test("M10 identifies pre-capability checked keys while keeping their existing model catalogs", async t => {
	const { sql, db } = database(t);
	sql.exec(
		"CREATE TABLE model_provider(provider TEXT PRIMARY KEY,sealed TEXT NOT NULL,generation TEXT NOT NULL,last4 TEXT NOT NULL,added_at INTEGER NOT NULL,checked_at INTEGER,check_ok INTEGER NOT NULL DEFAULT 0,models TEXT)",
	);
	for (const provider of ["openai", "anthropic", "google", "openrouter"])
		sql.prepare("INSERT INTO model_provider VALUES(?, 'fixture', 'g', 'test', 1, 2, 1, ?)").run(provider, '["listed"]');
	await userSchema.onMigrate(db as never);
	const statuses = await providerStatuses(db);
	assert.deepEqual(
		statuses.filter(s => s.needsWindlassCheck).map(s => s.provider),
		["google", "openrouter"],
	);
	assert.ok(statuses.every(s => s.ok && s.models?.[0] === "listed"));
	sql.exec("UPDATE model_provider SET windlass_models='[]' WHERE provider='google'");
	assert.equal((await providerStatuses(db)).find(s => s.provider === "google")?.needsWindlassCheck, undefined);
});

test("M14 reads a repository's network row from before settings as unset, and keeps a setting saved after", async t => {
	const { sql, db } = database(t);
	sql.exec(
		"CREATE TABLE repository_network(project TEXT PRIMARY KEY,label TEXT NOT NULL,entries TEXT NOT NULL,updated_at INTEGER NOT NULL)",
	);
	sql.exec(`INSERT INTO repository_network VALUES('github:1','acme/harbor','["@prisma","registry.example.com"]',20)`);
	for (let pass = 0; pass < 2; pass++) await userSchema.onMigrate(db as never);
	const old = await readNetwork(db, "github:1");
	assert.equal(old.setting, null);
	assert.deepEqual(old.entries, ["@prisma", "registry.example.com"]);
	assert.equal(old.updatedAt, 20);
	await saveSetting(db, "github:1", "", "listed", 30);
	await userSchema.onMigrate(db as never);
	const kept = await readNetwork(db, "github:1");
	assert.equal(kept.setting, "listed");
	assert.deepEqual(kept.entries, old.entries);
});

const meta = {
	uid: "owner",
	sessionId: "s_filed",
	createdAt: 1,
	activityAt: 1,
	source: "web",
	repository: { id: 1, name: "repo", owner: "owner", branch: "main" },
	reviewerSessionId: null,
	handoffReview: null,
	verdict: null,
	ledger: { seconds: 0, holds: [] },
};
const task = { title: "Feature", body: "Implement", acceptance: [], base: "main" };
const base = {
	id: "i_filed",
	reviewer: undefined,
	place: machine,
	task,
	budget: { tokens: 10000, hostedSeconds: 600 },
};
const auth = { key: ["owner", "i_filed"], conn: { params: { token: issueServiceToken() } } };

/** An item as stored, woken twice: it loads as stored, the same both times, and waking asks its session nothing. */
async function oldItem(t: TestContext, item: object, metadata: object = meta) {
	const { db, sql } = database(t);
	await itemSchema.onMigrate(db as never);
	sql.prepare("INSERT INTO item(id, revision, data) VALUES(1,0,?)").run(JSON.stringify({ item, meta: metadata }));
	const ctx = {
		...auth,
		db,
		client: () => assert.fail("waking an item read another actor"),
	};
	const wake = () => wakeItem(ctx as never, undefined);
	const first = await wake(),
		second = await wake();
	assert.deepEqual(second.stored, JSON.parse(JSON.stringify(first.stored)));
	return { ...ctx, vars: second };
}

test("C2 keeps the defaults a waiting item started on, from a ready place or a waiting reviewer", async t => {
	const context = { deployment: { hostedSize: "small" }, item: {} };
	const pendingBuilder = { context, role: "builder", repository: { id: 1 }, title: task.title };
	const item = {
		...createItem({ ...base, mode: "single" }),
		state: "waiting",
		awaitingPlace: "Waiting for the Mac.",
		context,
	};
	const c = await oldItem(t, item, { ...meta, pendingBuilder });
	const loaded = c.vars.stored!.item;
	const defaults = { hostedSize: "small" as const, harness: "claude" as const, place: { machine: "mac" } };
	// The builder started and its reviewer waits: the item keeps what the builder started on.
	const waiting = advance(loaded, {
		kind: "default_place_wait",
		at: 2,
		sentence: "Waiting for a reviewer.",
		reviewer: true,
		defaults,
	}).item;
	assert.deepEqual(waiting.context?.deployment, defaults);
	assert.equal(itemRun(undefined, waiting.context!, "builder").agent, "claude");
	const ready = advance(loaded, {
		kind: "default_place_ready",
		at: 3,
		reviewer: { off: "deployment" },
		reviewerSessionId: null,
		place: machine,
		agent: { harness: "claude", model: "opus", tokens: "counted", reportedTokens: 0, cost: null, fiveHour: null },
		defaults,
	}).item;
	assert.deepEqual(ready.context?.deployment, defaults);
	assert.deepEqual([ready.resolved?.agent, ready.resolved?.model], ["claude", "opus"]);
	// With the run its builder was made from, the item shows that run, not one worked out again from its settings.
	const made = { ...itemRun(undefined, { item: { harness: "windlass", place: "hosted" } }, "builder"), effort: null };
	const shown = advance(loaded, {
		kind: "default_place_ready",
		at: 4,
		reviewer: { off: "deployment" },
		reviewerSessionId: null,
		place: { kind: "hosted" },
		agent: {
			harness: "windlass",
			model: "anthropic/claude-sonnet-5",
			tokens: "counted",
			reportedTokens: 0,
			cost: null,
			fiveHour: null,
		},
		defaults: { ...defaults, effort: "high" },
		resolved: made,
	}).item;
	assert.deepEqual([shown.resolved?.agent, shown.resolved?.effort], ["windlass", null]);
});

test("C2 keeps only what placing reads of Windlass's lists, never replacing a known one with one that could not be read", async t => {
	const context = { deployment: { hostedSize: "small" }, item: {} };
	const pendingBuilder = { context, role: "builder", repository: { id: 1 }, title: task.title };
	const item = { ...createItem({ ...base, mode: "single" }), state: "waiting", awaitingPlace: "Waiting.", context };
	// An item stored before the lists were kept loads without them.
	const c = await oldItem(t, item, { ...meta, pendingBuilder });
	const loaded = c.vars.stored!.item;
	assert.equal(loaded.windlassModels, undefined);
	const list = {
		source: "account" as const,
		fetchedAt: 1,
		defaultModel: "k",
		models: [{ id: "k", name: "K", efforts: ["low"] }],
	};
	// What is kept: only what placing reads, and nothing is written when nothing changed.
	const kept = keptWindlassLists(loaded.windlassModels, { windlass: list, windlassHosted: list });
	assert.deepEqual(kept, {
		windlass: { defaultModel: "k", models: [{ id: "k", efforts: ["low"] }] },
		windlassHosted: { defaultModel: "k", models: [{ id: "k", efforts: ["low"] }] },
	});
	assert.equal(keptWindlassLists(kept, { windlass: list, windlassHosted: list }), kept);
	// A read that failed leaves what was known; with nothing known, it is kept as not known.
	assert.equal(keptWindlassLists(kept, { windlass: null, windlassHosted: null }), kept);
	// Nor does a stand-in made up in place of a list that could not be read.
	const standIn = { ...list, standIn: true as const };
	assert.equal(keptWindlassLists(kept, { windlass: standIn, windlassHosted: standIn }), kept);
	assert.deepEqual(keptWindlassLists(undefined, { windlass: list, windlassHosted: null })?.windlassHosted, null);
	// Kept on the item, it survives a load.
	const again = await oldItem(t, { ...item, windlassModels: kept }, { ...meta, pendingBuilder });
	assert.deepEqual(again.vars.stored!.item.windlassModels, kept);
});

test("C2 keeps planning in the item's own session for a Plan-first item filed before planners had one", async t => {
	const filed = createItem({ ...base, mode: "orchestrate" });
	const planning = advance(filed, { kind: "start", by: "owner", at: 2 });
	const delivery = planning.effects.find(e => e.kind === "deliver");
	assert.equal(planning.item.run?.step.kind, "refine");
	assert.equal(delivery?.to, "planner");
	const c = await oldItem(t, planning.item, meta);
	const stored = c.vars.stored!;
	assert.equal(stored.meta.plannerSessionId, undefined);
	// Its planning turn, a withdrawal of it, and the builder after it all go to the item's own session.
	assert.equal(effectSession(stored.meta, delivery!), meta.sessionId);
	assert.equal(effectSession(stored.meta, { kind: "withdraw", key: "k", to: "planner" }), meta.sessionId);
	const view = await workItem.config.actions!.internalView(c as never);
	assert.equal(view.plannerSessionId, undefined);
	assert.equal(view.sessionId, meta.sessionId);
});

test("M13 renders both retired reviewer reasons from stored top-level items", async t => {
	for (const [off, text] of [
		["machine", /hosted sandboxes/],
		["profile", /commands.*network/],
	] as const) {
		const item = { ...createItem({ ...base, mode: "single" }), reviewer: { off } };
		const c = await oldItem(t, item);
		const view = await workItem.config.actions!.internalView(c as never);
		assert.match(view.reviewNone!, text);
	}
});

test("H2 a session wakes with the payer decideRun gave it at launch, and an older one with none: none is made up", async t => {
	const { sql, db } = database(t);
	sql.exec("CREATE TABLE meta(id INTEGER PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE timeline(seq INTEGER)");
	const ctx = { db, client: () => ({ user: { get: () => ({}) } }) };
	async function load(fields: object) {
		const origin = { kind: "item", itemId: "i_filed", role: "builder", ...fields };
		sql
			.prepare("INSERT OR REPLACE INTO meta VALUES(1,?)")
			.run(JSON.stringify({ uid: "owner", place: machine, harness: "claude", origin, ...fields }));
		return (await wakeSession(ctx as never, undefined)).meta!;
	}
	assert.equal((await load({ payer: "key anthropic" })).payer, "key anthropic");
	for (const old of [{ signIn: "subscription" }, { filedWithKey: true, signIn: "api-key" }]) {
		const meta = await load(old);
		assert.deepEqual([meta.payer, meta.origin && "payer" in meta.origin], [undefined, false]);
	}
});
