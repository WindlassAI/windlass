import "./check-secret.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { agentSession } from "../server/src/actors/agent-session.js";
import { user } from "../server/src/actors/user.js";
import { effectSession, workItem } from "../server/src/actors/work-item.js";
import { advance, createItem } from "../server/src/factory/blueprint.js";
import { checkRunPlace } from "../server/src/factory/default-place.js";
import { keptWindlassLists } from "../server/src/factory/placement.js";
import {
	type At,
	type PlaceList,
	type RunRole,
	resolveRun,
	runFor,
	savedModelOf,
} from "../server/src/factory/resolve-run.js";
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
		const keep = cleanDefaults({ startPlace: { kind: "hosted" } }, { models: [] } as never);
		await saveDefaults(db, "github:1", "", keep, 41);
		await userSchema.onMigrate(db as never);
		assert.equal((await readDefaults(db, "github:1")).previousStartPlace, undefined);
	});

test("M15 reads every stored shape of a saved model as one model, and writes none of them back", async t => {
	const { sql, db } = database(t);
	// The oldest shape first: the account's model in its own column, folded into settings by the upgrade.
	sql.exec(accountSchema);
	sql.exec(repoSchema);
	sql.exec("INSERT INTO account_defaults VALUES(1,NULL,'openai/gpt-6-sol',3)");
	await userSchema.onMigrate(db as never);
	// Then each shape settings have kept: Windlass's model alone; another agent's beside its agent, with Windlass's
	// left over and a planning model; a provider written in capitals; and an agent with no model.
	const rows: Record<string, object> = {
		"github:1": { model: "gpt-6-luna", effort: "low" },
		"github:2": {
			harness: "codex",
			machineModel: "gpt-5.5",
			machineEffort: "high",
			model: "gpt-6-sol",
			reviewModel: "gpt-6-luna",
		},
		"github:3": { model: "OpenAI/gpt-5.5" },
		"github:4": { harness: "claude" },
	};
	const insert = sql.prepare("INSERT INTO repository_defaults(project,label,updated_at,settings) VALUES(?, '', 7, ?)");
	for (const [project, settings] of Object.entries(rows)) insert.run(project, JSON.stringify(settings));
	const stored = () => sql.prepare("SELECT project, settings FROM repository_defaults ORDER BY project").all();
	const before = JSON.stringify(stored());
	// An account with the ChatGPT plan and an OpenAI key, on Hosted: each agent's list, everything listed paid for.
	const list = (ids: string[]): PlaceList => ({ defaultModel: ids[0]!, models: ids.map(id => ({ id, efforts: [] })) });
	const at: At = {
		lists: {
			windlass: list(["gpt-6-sol", "gpt-6-luna", "openai/gpt-6-sol", "openai/gpt-5.5"]),
			codex: list(["default", "gpt-6-sol", "gpt-5.5"]),
			claude: list(["default", "sonnet"]),
		},
		paidBy: (_agent, model) => (model?.includes("/") ? `key ${model.split("/")[0]}` : "plan openai"),
	};
	for (let pass = 0; pass < 2; pass++) {
		await userSchema.onMigrate(db as never);
		const account = await readAccountDefaults(db);
		const launched = async (project: string | null, role: RunRole) => {
			const repository = project ? await readDefaults(db, project) : undefined;
			const run = runFor({ account, repository }, role, at, "hosted");
			return [run.agent, run.model, run.effort, run.payer];
		};
		// The column: a key's pick, which stays on its key.
		assert.deepEqual(await launched(null, "builder"), ["windlass", "openai/gpt-6-sol", null, "key"]);
		// Windlass's model with its effort, which that model does not take here: the model runs, the effort goes.
		assert.deepEqual(await launched("github:1", "builder"), ["windlass", "gpt-6-luna", null, "windlass"]);
		// Codex's own model builds and plans (it cannot name the planning model), with its own effort, which a list that
		// says nothing of efforts leaves to the launch; Windlass's steps keep Windlass's.
		assert.deepEqual(await launched("github:2", "builder"), ["codex", "gpt-5.5", "high", "key"]);
		assert.deepEqual(await launched("github:2", "planner"), ["codex", "gpt-5.5", "high", "key"]);
		assert.deepEqual(await launched("github:2", "critic"), ["windlass", "gpt-6-luna", null, "windlass"]);
		assert.deepEqual(await launched("github:2", "environment"), ["windlass", "gpt-6-sol", null, "windlass"]);
		// Written `OpenAI/…`, the model finds its key's spelling.
		assert.deepEqual(await launched("github:3", "builder"), ["windlass", "openai/gpt-5.5", null, "key"]);
		// An agent with no model of its own: Claude Code cannot name the account's OpenAI model, and runs its default.
		assert.deepEqual(await launched("github:4", "builder"), ["claude", null, null, "key"]);
		// The models each row saves, as one id each, by the one mapping.
		const repository = await readDefaults(db, "github:2");
		assert.deepEqual(
			savedModelOf(repository, "codex").map(m => [m.id, m.of]),
			[
				["openai/gpt-6-sol", "account"],
				["openai/gpt-5.5", "codex"],
			],
		);
	}
	assert.equal(JSON.stringify(stored()), before, "reading rewrote a stored row");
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
const oldPolicy = {
	place: { machine: "mac" },
	placeFallback: "wait",
	harness: "claude",
};
const auth = { key: ["owner", "i_filed"], conn: { params: { token: issueServiceToken() } } };

async function oldItem(t: TestContext, item: object, metadata: object = meta, session?: object) {
	const { db, sql } = database(t);
	await itemSchema.onMigrate(db as never);
	sql.prepare("INSERT INTO item(id, revision, data) VALUES(1,0,?)").run(JSON.stringify({ item, meta: metadata }));
	let reads = 0;
	const ctx = {
		...auth,
		db,
		client: () => ({
			agentSession: {
				get: () => ({
					internalSummary: async () => {
						reads++;
						assert.ok(session, "a waiting builder has no session");
						return session;
					},
				}),
			},
		}),
	};
	const wake = () => wakeItem(ctx as never, undefined);
	const first = await wake(),
		second = await wake();
	assert.deepEqual(second.stored, JSON.parse(JSON.stringify(first.stored)));
	assert.equal(reads, session ? 1 : 0);
	return { ...ctx, vars: second };
}

test("C2 wakes an old pending builder with its filed policy, and Pay with decides who pays without asking", async t => {
	const pendingBuilder = {
		policy: oldPolicy,
		repository: { id: 1 },
		title: task.title,
		mode: "single",
		model: null,
		effort: null,
		machineModel: "opus",
		machineEffort: "high",
		hostedProfile: "e2b",
		hostedSize: "small",
	};
	const item = { ...createItem({ ...base, mode: "single" }), awaitingPlace: "Waiting for the Mac." };
	const c = await oldItem(t, item, { ...meta, defaultPlace: oldPolicy, pendingBuilder });
	const {
		item: loaded,
		meta: { pendingBuilder: job },
	} = c.vars.stored!;
	assert.deepEqual(job!.context, loaded.context);
	const run = resolveRun(job!.context, job!.role);
	assert.deepEqual(
		[job!.role, run.agent, run.model, run.effort, run.size, run.place],
		["builder", "claude", "opus", "high", "small", oldPolicy.place],
	);
	// An item filed before Pay with is not asked who pays: the turn's start decides (pay-with.ts).
	assert.doesNotMatch(checkRunPlace(run, []).wait ?? "", /payer|sign-in/);
	assert.equal(run.payer, "machine");
	const started = advance(loaded, { kind: "start", by: "owner", at: 2 }).item;
	assert.ok(!started.question?.choices.some(c => /own sign-in/.test(c.label)));
});

test("C2 resumes a pre-resolver Plan-first job on its available machine", async t => {
	const pendingBuilder = {
		policy: oldPolicy,
		repository: { id: 1 },
		title: task.title,
		mode: "orchestrate",
		model: "filed-planner",
		effort: "high",
		hostedProfile: null,
	};
	const item = { ...createItem({ ...base, mode: "orchestrate" }), state: "waiting", awaitingPlace: "Offline" };
	const c = await oldItem(t, item, { ...meta, defaultPlace: oldPolicy, pendingBuilder });
	const {
		item: loaded,
		meta: { pendingBuilder: job },
	} = c.vars.stored!;
	const run = resolveRun(job!.context, job!.role);
	const inventory = [
		{
			machineId: "mac",
			name: "Mac",
			status: "online",
			profile: { id: "docker-hardened", available: true },
			warnings: [],
			sandboxes: [],
		},
	];
	const destination = checkRunPlace(run, inventory as never);
	assert.deepEqual(
		[run.agent, run.model, destination.place, destination.wait],
		["windlass", "filed-planner", machine, undefined],
	);
	const ready = advance(loaded, {
		kind: "default_place_ready",
		at: 3,
		reviewer: { off: "deployment" },
		reviewerSessionId: null,
		place: destination.place,
		agent: { harness: "windlass", model: run.model!, tokens: "counted", reportedTokens: 0, cost: null, fiveHour: null },
	});
	assert.equal(ready.item.awaitingPlace, undefined);
	assert.equal(ready.item.run?.step.kind, "refine");
});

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
	assert.equal(resolveRun(waiting.context!, "builder").agent, "claude");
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
	const made = { ...resolveRun({ item: { harness: "windlass", place: "hosted" } }, "builder"), effort: null };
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

test("C2 recovers the bound planner and the approved route for an already queued part", async t => {
	const part = {
		key: "build",
		title: "Build",
		brief: "Implement",
		acceptance: [],
		dependsOn: [],
		budget: { tokens: 200 },
		place: { prefer: "Old display name", reason: "Approved" },
	};
	const plan = { status: "approved", version: 1, subtasks: [part], questions: [], spec: "Approved" };
	const route = { preferred: { kind: "machine", machineId: "other-id" }, alternatives: [] };
	const item = {
		...createItem({ ...base, mode: "orchestrate", agent: { harness: "windlass", model: "filed", effort: "high" } }),
		featurePlan: plan,
		approvedPlan: plan,
		routes: { build: route },
		state: "waiting",
		run: { n: 1, step: { n: 2, kind: "subtasks", attempt: 1 } },
		jobs: [{ id: "child", state: "draft", task: part, route }],
	};
	const c = await oldItem(
		t,
		item,
		{ ...meta, defaultPlace: oldPolicy },
		// The session as the user actor answers with it: read through `readStored`, so in its place's profile.
		{ place: machine, harness: "windlass", model: "bound-model", profile: "docker-hardened" },
	);
	const stored = c.vars.stored!.item;
	assert.equal(resolveRun(stored.context!, "planner").model, "bound-model");
	const request = await workItem.config.actions!.internalChildRequest(c as never, "child");
	assert.ok(request);
	const resolved = request.job.task.resolved!;
	assert.deepEqual(
		[resolved.place, resolved.agent, resolved.model, resolved.effort],
		[{ machine: "other-id" }, "windlass", "bound-model", "high"],
	);
	assert.deepEqual(stored.approvedPlan!.subtasks[0]!.resolved, resolved);
	assert.deepEqual(stored.featurePlan!.subtasks[0]!.resolved, resolved);
});

test("C2 keeps planning in the item's own session for a Plan-first item filed before planners had one", async t => {
	const filed = createItem({ ...base, mode: "orchestrate" });
	const planning = advance(filed, { kind: "start", by: "owner", at: 2 });
	const delivery = planning.effects.find(e => e.kind === "deliver");
	assert.equal(planning.item.run?.step.kind, "refine");
	assert.equal(delivery?.to, "planner");
	const c = await oldItem(t, planning.item, meta, {
		place: machine,
		harness: "windlass",
		model: "planning-model",
		profile: "docker-hardened",
	});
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

test("H2 loads pre-payer origins with the payer they were filed with", async t => {
	const { sql, db } = database(t);
	sql.exec("CREATE TABLE meta(id INTEGER PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE timeline(seq INTEGER)");
	const ctx = { db, client: () => ({ user: { get: () => ({}) } }) };
	async function load(harness: string, fields: object) {
		const origin = { kind: "item", itemId: "i_filed", role: "builder", ...fields };
		sql
			.prepare("INSERT OR REPLACE INTO meta VALUES(1,?)")
			.run(JSON.stringify({ uid: "owner", place: machine, harness, origin }));
		return (await wakeSession(ctx as never, undefined)).meta!;
	}
	for (const signIn of ["subscription", "chatgpt"])
		assert.equal((await load(signIn === "chatgpt" ? "codex" : "claude", { signIn })).origin?.payer, "machine");
	assert.equal((await load("claude", { filedWithKey: true, signIn: "api-key" })).origin?.payer, "key");
	assert.equal((await load("opencode", {})).origin?.payer, undefined);
	assert.equal((await load("codex", { signIn: "api-key" })).origin?.payer, undefined);
});
