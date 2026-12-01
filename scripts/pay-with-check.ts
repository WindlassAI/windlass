/** Pay with (server/src/pay-with.ts): its storage in the user's actor and the rule a hosted turn will follow. */
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import type { PayWithChoice } from "../server/src/contract.js";
import {
	PAY_WITH_HARNESSES,
	PAY_WITH_TABLE,
	PayWithProblem,
	payWithFor,
	payWithPatchOf,
	readPayWith,
	savePayWith,
} from "../server/src/pay-with.js";

function account() {
	const sql = new DatabaseSync(":memory:");
	sql.exec(PAY_WITH_TABLE);
	const db = {
		async execute<Row>(query: string, ...args: unknown[]) {
			return sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
		},
	};
	return { sql, db };
}

test("the plan agents come from the harness records", () => {
	assert.deepEqual([...PAY_WITH_HARNESSES], ["windlass", "claude", "codex"]);
});

test("an account that saved nothing has the defaults", async () => {
	const { db } = account();
	assert.deepEqual(await readPayWith(db), [
		{ harness: "windlass", payWith: "plan-then-key", whenLimited: null, keyIfStopped: false, updatedAt: null },
		{ harness: "claude", payWith: "plan-then-key", whenLimited: null, keyIfStopped: false, updatedAt: null },
		{ harness: "codex", payWith: "plan-then-key", whenLimited: null, keyIfStopped: false, updatedAt: null },
	]);
});

test("a saved choice is read back, and saving again replaces it", async () => {
	const { db } = account();
	const saved = await savePayWith(db, { harness: "codex", payWith: "plan", whenLimited: "ask" }, 1000);
	assert.deepEqual(saved[2], {
		harness: "codex",
		payWith: "plan",
		whenLimited: "ask",
		keyIfStopped: false,
		updatedAt: 1000,
	});
	assert.equal(saved[1]?.updatedAt, null, "the other agent keeps its defaults");
	await savePayWith(db, { harness: "codex", payWith: "key", whenLimited: null }, 2000);
	assert.deepEqual((await readPayWith(db))[2], {
		harness: "codex",
		payWith: "key",
		whenLimited: null,
		keyIfStopped: false,
		updatedAt: 2000,
	});
	// "If the plan stops, let my key pay": kept under "Plan first, then key" only, off by default.
	await savePayWith(db, { harness: "codex", payWith: "plan-then-key", whenLimited: null, keyIfStopped: true }, 3000);
	assert.equal((await readPayWith(db))[2]?.keyIfStopped, true);
	await savePayWith(db, { harness: "codex", payWith: "plan", whenLimited: null, keyIfStopped: true }, 4000);
	assert.equal((await readPayWith(db))[2]?.keyIfStopped, false, "the box is not kept under Plan only");
	await savePayWith(db, { harness: "codex", payWith: "plan-then-key", whenLimited: null }, 5000);
	assert.equal((await readPayWith(db))[2]?.keyIfStopped, false, "absent is off");
});

test("a table made before the box reads every row as unticked once its column is added", async () => {
	const { PAY_WITH_COLUMNS } = await import("../server/src/pay-with.js");
	const sql = new DatabaseSync(":memory:");
	sql.exec(
		"CREATE TABLE pay_with (harness TEXT PRIMARY KEY, pay_with TEXT NOT NULL, when_limited TEXT, updated_at INTEGER NOT NULL)",
	);
	sql.exec("INSERT INTO pay_with VALUES ('claude', 'plan-then-key', NULL, 5)");
	for (const [table, column, definition] of PAY_WITH_COLUMNS)
		sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
	const db = { execute: async <Row>(query: string) => sql.prepare(query).all() as Row[] };
	const claude = (await readPayWith(db as never))[1];
	assert.deepEqual([claude?.payWith, claude?.keyIfStopped, claude?.updatedAt], ["plan-then-key", false, 5]);
});

test("input that names no plan agent or choice is refused", () => {
	assert.deepEqual(payWithPatchOf({ harness: "claude", payWith: "plan-then-key" }), {
		harness: "claude",
		payWith: "plan-then-key",
		whenLimited: null,
		keyIfStopped: false,
	});
	assert.equal(payWithPatchOf({ harness: "claude", payWith: "plan-then-key", keyIfStopped: true }).keyIfStopped, true);
	assert.equal(payWithPatchOf({ harness: "claude", payWith: "key", keyIfStopped: true }).keyIfStopped, false);
	for (const raw of [
		null,
		{ harness: "opencode", payWith: "key", whenLimited: null },
		{ harness: "claude", payWith: "both", whenLimited: null },
		{ harness: "claude", payWith: "plan", whenLimited: "never" },
		{ harness: "claude", payWith: "plan-then-key", whenLimited: null, keyIfStopped: "yes" },
		{ harness: "claude", payWith: "plan-then-key-stopped", whenLimited: null },
	])
		assert.throws(() => payWithPatchOf(raw), PayWithProblem, JSON.stringify(raw));
	// Windlass runs on the ChatGPT plan, so it has the choice every plan agent has.
	assert.equal(payWithPatchOf({ harness: "windlass", payWith: "key" }).payWith, "key");
});

test("a stored row that is no longer valid reads as the defaults", async () => {
	const { db, sql } = account();
	sql.exec(
		"INSERT INTO pay_with (harness, pay_with, when_limited, updated_at) VALUES ('claude', 'both', NULL, 5), ('codex', 'plan', 'never', 6)",
	);
	for (const choice of await readPayWith(db)) assert.equal(choice.updatedAt, null);
});

test("payWithFor: what pays, and what a limited plan does", () => {
	const choice = (
		harness: "windlass" | "claude" | "codex",
		payWith: PayWithChoice["payWith"],
		whenLimited: PayWithChoice["whenLimited"],
		keyIfStopped = false,
	) => ({
		harness,
		payWith,
		whenLimited,
		keyIfStopped,
		updatedAt: 1,
	});
	const cases: Array<
		[string, PayWithChoice[], Parameters<typeof payWithFor>[1], "item" | "interactive", boolean, object]
	> = [
		// With no choice saved, a key pays only at the plan's limit, for every agent (decided by the owner, 2026-12-01).
		[
			"defaults: an item waits",
			[],
			"claude",
			"item",
			true,
			{ payWith: "plan-then-key", whenLimited: "wait", keyAtLimitOnly: true },
		],
		[
			"defaults: a session asks",
			[],
			"claude",
			"interactive",
			true,
			{ payWith: "plan-then-key", whenLimited: "ask", keyAtLimitOnly: true },
		],
		["no key: always waits", [], "codex", "interactive", false, { payWith: "plan-then-key", whenLimited: "wait" }],
		[
			"a chosen rule beats the defaults; the default saved still keeps the key to the limit",
			[choice("claude", "plan-then-key", "key")],
			"claude",
			"item",
			true,
			{ payWith: "plan-then-key", whenLimited: "key", keyAtLimitOnly: true },
		],
		[
			'plan first with "If the plan stops, let my key pay" ticked: the key stands in, and the rule at the limit holds',
			[choice("claude", "plan-then-key", "key", true)],
			"claude",
			"item",
			true,
			{ payWith: "plan-then-key", whenLimited: "key" },
		],
		[
			"no key beats a chosen rule",
			[choice("claude", "plan-then-key", "key")],
			"claude",
			"item",
			false,
			{ payWith: "plan-then-key", whenLimited: "wait" },
		],
		[
			"plan only never switches",
			[choice("codex", "plan", "ask")],
			"codex",
			"interactive",
			true,
			{ payWith: "plan", whenLimited: "wait" },
		],
		[
			"key only",
			[choice("codex", "key", "ask")],
			"codex",
			"interactive",
			true,
			{ payWith: "key", whenLimited: "wait" },
		],
		[
			"another agent's choice is not this one's",
			[choice("codex", "key", null)],
			"claude",
			"item",
			true,
			{ payWith: "plan-then-key", whenLimited: "wait", keyAtLimitOnly: true },
		],
		["an agent no plan pays for", [], "opencode", "interactive", true, { payWith: "key", whenLimited: "wait" }],
		// Windlass follows the same rule as every plan agent: the defaults with no choice saved, its own choice once
		// saved. With none saved, its key pays only at the plan's limit, not where the plan cannot pay (`keyStandsIn`).
		[
			"Windlass, defaults: an item waits",
			[],
			"windlass",
			"item",
			true,
			{ payWith: "plan-then-key", whenLimited: "wait", keyAtLimitOnly: true },
		],
		[
			"Windlass, plan first then key saved by the person: the same as nothing saved",
			[choice("windlass", "plan-then-key", null)],
			"windlass",
			"item",
			true,
			{ payWith: "plan-then-key", whenLimited: "wait", keyAtLimitOnly: true },
		],
		[
			"Windlass, plan first with the box ticked: the key stands in",
			[choice("windlass", "plan-then-key", null, true)],
			"windlass",
			"item",
			true,
			{ payWith: "plan-then-key", whenLimited: "wait" },
		],
		[
			"Windlass, defaults: a session asks",
			[],
			"windlass",
			"interactive",
			true,
			{ payWith: "plan-then-key", whenLimited: "ask", keyAtLimitOnly: true },
		],
		[
			"Windlass without a key that offers the model: always waits",
			[],
			"windlass",
			"interactive",
			false,
			{ payWith: "plan-then-key", whenLimited: "wait" },
		],
		[
			"Windlass, key only",
			[choice("windlass", "key", null)],
			"windlass",
			"item",
			true,
			{ payWith: "key", whenLimited: "wait" },
		],
		[
			"Windlass, plan only",
			[choice("windlass", "plan", "key")],
			"windlass",
			"interactive",
			true,
			{ payWith: "plan", whenLimited: "wait" },
		],
		[
			"Windlass follows no other agent's choice",
			[choice("codex", "key", "key")],
			"windlass",
			"item",
			true,
			{ payWith: "plan-then-key", whenLimited: "wait", keyAtLimitOnly: true },
		],
	];
	for (const [name, choices, harness, origin, hasKey, expected] of cases)
		assert.deepEqual(payWithFor(choices, harness, origin, hasKey), expected, name);
});

// Pay with applied at a turn's start (`decidePayer`), and the user actor's side of it (actors/user-payer.ts).
const { decidePayer } = await import("../server/src/pay-with.js");
type PayerInput = import("../server/src/pay-with.js").PayerInput;

const AT = Date.UTC(2026, 10, 27, 13);
const planNow = (health: "ok" | "limited" | "invalid", running = 0) => ({
	provider: "anthropic" as const,
	health,
	limitedUntil: health === "limited" ? AT + 3600_000 : null,
	resetKnown: true,
	running,
});
const input = (patch: Partial<PayerInput>): PayerInput => ({
	rule: { payWith: "plan-then-key", whenLimited: "wait" },
	origin: "item",
	plan: planNow("ok"),
	hasKey: true,
	cap: 3,
	keyMessage: "Connect your Claude plan or add an Anthropic key on Connections to run Claude Code here.",
	at: AT,
	...patch,
});
const kind = (decision: ReturnType<typeof decidePayer>) =>
	"pay" in decision ? decision.pay : Object.keys(decision)[0];

test("only the real Claude Code takes a Claude plan; Windlass and Codex take the ChatGPT plan", async () => {
	const { planProviders } = await import("../server/src/sandbox/harnesses.js");
	const { HARNESS_IDS } = await import("../server/src/contract.js");
	assert.deepEqual(
		HARNESS_IDS.filter(id => planProviders(id).includes("anthropic")),
		["claude"],
		"no SDK harness or Windlass ever runs on a Claude plan token",
	);
	assert.deepEqual(
		[...PAY_WITH_HARNESSES].map(id => planProviders(id)),
		[["openai"], ["anthropic"], ["openai"]],
	);
});

test("Pay with applied: each rule against a usable or limited plan, for an item and a session, with and without a key", () => {
	type Case = [
		PayWithChoice["payWith"],
		"wait" | "key" | "ask",
		"ok" | "limited",
		"item" | "interactive",
		boolean,
		string,
	];
	const cases: Case[] = [
		// plan first, then the key
		["plan-then-key", "wait", "ok", "item", true, "plan"],
		["plan-then-key", "wait", "ok", "interactive", false, "plan"],
		["plan-then-key", "wait", "limited", "item", true, "wait"],
		["plan-then-key", "key", "limited", "item", true, "key"],
		["plan-then-key", "key", "limited", "interactive", true, "key"],
		["plan-then-key", "ask", "limited", "interactive", true, "ask"],
		["plan-then-key", "ask", "limited", "item", true, "wait"],
		["plan-then-key", "wait", "limited", "interactive", true, "wait"],
		// plan only: never the key
		["plan", "wait", "ok", "item", true, "plan"],
		["plan", "wait", "limited", "item", true, "wait"],
		["plan", "wait", "limited", "interactive", true, "wait"],
		// key only: never the plan
		["key", "wait", "ok", "item", true, "key"],
		["key", "wait", "limited", "interactive", true, "key"],
		["key", "wait", "ok", "item", false, "refuse"],
	];
	for (const [payWith, whenLimited, health, origin, hasKey, expected] of cases) {
		// As payWithFor gives it: without a key, or but the plan, a limited plan only waits.
		const rule = { payWith, whenLimited: payWith !== "plan-then-key" || !hasKey ? ("wait" as const) : whenLimited };
		const decision = decidePayer(input({ rule, origin, hasKey, plan: planNow(health) }));
		assert.equal(kind(decision), expected, `${payWith}/${whenLimited} ${health} ${origin} key=${hasKey}`);
	}
	// No key saved: always wait, whatever the origin.
	const noKey = decidePayer(input({ origin: "interactive", hasKey: false, plan: planNow("limited") }));
	assert.equal(kind(noKey), "wait");
	const wait = decidePayer(input({ plan: planNow("limited") }));
	assert.ok("wait" in wait);
	assert.equal(wait.wait.sentence, "Your Claude plan is limited until 14:00 UTC. This item starts by itself then.");
	assert.deepEqual([wait.wait.retryAt, wait.wait.limited, wait.wait.keyNow], [AT + 3600_000, true, true]);
	const ask = decidePayer(
		input({ origin: "interactive", rule: { payWith: "plan-then-key", whenLimited: "ask" }, plan: planNow("limited") }),
	);
	assert.ok("ask" in ask && /Wait, or use your key for this turn\?$/.test(ask.ask.sentence));
	// The person chose the key for this turn.
	assert.equal(kind(decidePayer(input({ plan: planNow("limited"), keyOnce: true }))), "key");
	assert.equal(kind(decidePayer(input({ plan: planNow("limited"), keyOnce: true, hasKey: false }))), "wait");
	assert.equal(kind(decidePayer(input({ plan: planNow("ok", 3), keyOnce: true }))), "key");
	// Only at the plan's limit, and never under "Plan only": a plan that can pay, a stopped one, or "Plan only" refuses.
	const planOnly = { payWith: "plan", whenLimited: "wait" } as const;
	const canPay = decidePayer(input({ origin: "interactive", keyOnce: true }));
	assert.ok(
		"refuse" in canPay && /^Your Claude plan can pay for this turn, so your key isn't used\./.test(canPay.refuse),
	);
	const atLimitOnly = { payWith: "plan-then-key", whenLimited: "wait", keyAtLimitOnly: true } as const;
	assert.equal(kind(decidePayer(input({ rule: atLimitOnly, plan: planNow("invalid"), keyOnce: true }))), "refuse");
	for (const plan of [planNow("ok"), planNow("limited"), planNow("ok", 3)]) {
		const held = decidePayer(input({ rule: planOnly, plan, keyOnce: true }));
		assert.ok("refuse" in held && /“Plan only”/.test(held.refuse), plan.health);
	}
	// A plan's run held to its plan under "Key only" is not "Plan only": at the limit, the key pays this once.
	assert.equal(
		kind(decidePayer(input({ rule: planOnly, chosen: "key", plan: planNow("limited"), keyOnce: true }))),
		"key",
	);
	// An item's key chosen while it waited: its turn runs on the plan once the plan can pay again.
	assert.equal(kind(decidePayer(input({ keyQueued: true }))), "plan");
	assert.equal(kind(decidePayer(input({ plan: planNow("limited"), keyQueued: true }))), "key");
	assert.equal(kind(decidePayer(input({ rule: planOnly, plan: planNow("limited"), keyQueued: true }))), "refuse");
});

test("Pay with: a broken or missing plan falls back to the key only where the rule allows", () => {
	assert.equal(kind(decidePayer(input({ plan: planNow("invalid") }))), "key");
	const reconnect = decidePayer(input({ plan: planNow("invalid"), hasKey: false }));
	assert.ok("refuse" in reconnect && /Reconnect it on the Connections page/.test(reconnect.refuse));
	assert.equal(
		kind(decidePayer(input({ plan: planNow("invalid"), rule: { payWith: "plan", whenLimited: "wait" } }))),
		"refuse",
	);
	assert.equal(kind(decidePayer(input({ plan: null }))), "key");
	assert.equal(kind(decidePayer(input({ plan: null, hasKey: false }))), "refuse");
	assert.equal(kind(decidePayer(input({ plan: null, rule: { payWith: "plan", whenLimited: "wait" } }))), "refuse");
	// A limit whose time has passed is tried again.
	assert.equal(kind(decidePayer(input({ plan: planNow("limited"), at: AT + 3600_000 }))), "plan");
});

test("Pay with: past the plan's parallel-turn cap a turn waits like at a limit, with its reason", () => {
	assert.equal(kind(decidePayer(input({ plan: planNow("ok", 2) }))), "plan");
	const busy = decidePayer(input({ plan: planNow("ok", 3), rule: { payWith: "plan", whenLimited: "wait" } }));
	assert.ok("wait" in busy);
	assert.equal(busy.wait.retryAt, null, "tried again soon, not at a reset");
	assert.equal(busy.wait.limited, false);
	assert.match(busy.wait.sentence, /already paying for 3 turns at once/);
	assert.equal(
		kind(decidePayer(input({ plan: planNow("ok", 3), rule: { payWith: "plan-then-key", whenLimited: "key" } }))),
		"key",
	);
	assert.equal(
		kind(
			decidePayer(
				input({
					plan: planNow("ok", 5),
					origin: "interactive",
					rule: { payWith: "plan-then-key", whenLimited: "ask" },
				}),
			),
		),
		"ask",
	);
});

test("the user actor counts a plan's turns by session for its cap, and a key chosen once pays the item's next turn", async () => {
	process.env.WLP_PLAN_USERS = "*";
	process.env.WLP_PLAN_PARALLEL_TURNS = "2";
	const { CREDENTIAL_TABLES } = await import("../server/src/credentials/index.js");
	const payer = await import("../server/src/actors/user-payer.js");
	const { sql, db } = account();
	for (const table of [...CREDENTIAL_TABLES, payer.PAY_ONCE_TABLE]) sql.exec(table);
	sql.exec(
		"INSERT INTO model_plan (provider, sealed, generation, account, added_at, checked_at, check_ok) VALUES ('anthropic', 'x', 'p1', NULL, 1, 1, 1)",
	);
	sql.exec(
		"INSERT INTO model_provider (provider, sealed, generation, last4, added_at, checked_at, check_ok) VALUES ('anthropic', 'x', 'k1', 'abcd', 1, 1, 1)",
	);
	const session = (id: string, item?: string) => ({
		id,
		harness: "claude" as const,
		model: "sonnet",
		place: { kind: "hosted" as const },
		status: "idle",
		...(item && { item: { id: item } }),
	});
	const sessions = new Map(["s1", "s2", "s3", "s4"].map(id => [id, session(id, id === "s4" ? "i4" : undefined)]));
	const c = {
		key: ["u_payer"],
		db,
		vars: {
			sessions,
			items: { items: new Map([["i4", { origin: null, sessionId: "s4" }]]) },
		},
	} as unknown as Parameters<typeof payer.payerOf>[0];
	const now = Date.now();
	payer.holdPlanTurn(c, "anthropic", "s1", now);
	payer.holdPlanTurn(c, "anthropic", "s2", now);
	assert.equal(payer.planRunning(c, "anthropic", "s3", now), 2);
	const context = await payer.payerContext(c);
	const third = payer.payerOf(c, context, sessions.get("s3") as never, "sonnet");
	assert.equal(kind(third.decision), "ask", "a person's third turn on the plan is asked about (the key may pay)");
	assert.equal(kind(payer.payerOf(c, context, sessions.get("s4") as never, "sonnet").decision), "wait");
	assert.deepEqual(payer.payerOf(c, context, sessions.get("s1") as never, "sonnet").ref, {
		provider: "anthropic",
		generation: "p1",
		plan: true,
	});
	// An idle session past the grace gives its place back.
	assert.equal(payer.planRunning(c, "anthropic", "s3", now + 3 * 60_000), 0);
	// "Use my key now" for the item while the plan is busy: its next turn pays with the key, once. Not while it is free.
	assert.equal(await payer.useKeyOnce(c, "s4"), false);
	payer.holdPlanTurn(c, "anthropic", "s1");
	payer.holdPlanTurn(c, "anthropic", "s2");
	assert.ok(await payer.useKeyOnce(c, "s4"));
	const once = await payer.turnPayer(c, "s4", "sonnet", false);
	assert.deepEqual({ ...once?.ref }, { provider: "anthropic", generation: "k1" });
	assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM pay_once").get()?.n, 0, "used up");
	assert.equal(kind((await payer.turnPayer(c, "s4", "sonnet", false))!.decision), "wait");
	// Chosen while busy, then the plan frees: that turn runs on the plan and uses the choice up; a later busy turn waits.
	payer.holdPlanTurn(c, "anthropic", "s1");
	payer.holdPlanTurn(c, "anthropic", "s2");
	assert.ok(await payer.useKeyOnce(c, "s4"));
	assert.equal(payer.planRunning(c, "anthropic", "s4", Date.now() + 3 * 60_000), 0);
	const freed = await payer.turnPayer(c, "s4", "sonnet", false);
	assert.equal({ ...freed?.ref }.plan, true, "the plan pays once it can");
	assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM pay_once").get()?.n, 0, "used up by the plan's turn");
	payer.holdPlanTurn(c, "anthropic", "s1");
	payer.holdPlanTurn(c, "anthropic", "s2");
	assert.equal(kind((await payer.turnPayer(c, "s4", "sonnet", false))!.decision), "wait", "no choice left");
	// Hosted OpenCode, which no plan pays for: its provider's key pays, and without one the turn is refused.
	sessions.set("s5", { ...session("s5"), harness: "opencode" } as never);
	const keyed = await payer.turnPayer(c, "s5", "anthropic/claude-haiku-5-5", false);
	assert.deepEqual({ ...keyed?.ref }, { provider: "anthropic", generation: "k1" });
	const unpaid = (await payer.turnPayer(c, "s5", "google/gemini", false))!.decision;
	assert.ok("refuse" in unpaid && /Add a Google key/.test(unpaid.refuse));
});

test("on a machine Pay with decides a plan agent's turn as hosted; only Claude Code's login kept on the machine wins", async () => {
	const payer = await import("../server/src/actors/user-payer.js");
	const { machinePaysWith } = await import("../server/src/actors/agent-session.js");
	const onMachine = { harness: "claude" as const, place: { kind: "machine" as const, machineId: "desk" } };
	assert.equal(payer.paysWithRule(onMachine, true), true);
	assert.equal(payer.paysWithRule({ ...onMachine, harness: "opencode" }, true), false, "no plan pays for OpenCode");
	assert.equal(payer.paysWithRule({ harness: "claude", place: { kind: "hosted" } }), true);
	// Claude Code's own login kept on the machine (`windlass-runner login claude`) wins there.
	assert.equal(machinePaysWith("claude", { signIn: "token" }), false);
	assert.equal(machinePaysWith("claude", { signIn: "none" }), true);
	assert.equal(machinePaysWith("claude", { signIn: "unknown" }), true);
	// The machine's listing says the same, even with a Claude plan connected and a key saved: no `paysWith` while the
	// login is kept (`connect claude --this-machine`), and Pay with again once it is removed ("Switch back to your plan").
	const { listedHarness } = await import("../server/src/sandbox/harnesses.js");
	const kept = listedHarness({ id: "claude", signIn: "token", keyRelay: true } as const, ["anthropic"], ["anthropic"]);
	assert.equal(kept.paysWith, undefined);
	assert.equal(kept.method, "subscription");
	const removed = listedHarness(
		{ id: "claude", signIn: "none", keyRelay: true } as const,
		["anthropic"],
		["anthropic"],
	);
	assert.equal(removed.paysWith, true);
	// Codex keeps no login on a machine: Pay with always decides.
	assert.equal(machinePaysWith("codex", { signIn: "none" }), true);
	assert.equal(machinePaysWith("codex", undefined), true);
	assert.equal(machinePaysWith("opencode", { signIn: "none" }), false, "OpenCode signs in on the machine");
});

test("on a machine the ChatGPT plan can pay with plans off for the account; a Claude plan cannot", async () => {
	process.env.WLP_PLAN_USERS = "someone-else";
	const { CREDENTIAL_TABLES } = await import("../server/src/credentials/index.js");
	const { usablePlan, planAllowed } = await import("../server/src/credentials/plans.js");
	const { sql, db } = account();
	for (const table of CREDENTIAL_TABLES) sql.exec(table);
	for (const provider of ["anthropic", "openai"])
		sql.exec(
			`INSERT INTO model_plan (provider, sealed, generation, account, added_at, checked_at, check_ok) VALUES ('${provider}', 'x', 'g-${provider}', NULL, 1, 1, 1)`,
		);
	const { config } = await import("../server/src/config.js");
	const before = config.plans;
	(config as { plans: unknown }).plans = new Set(["someone-else"]);
	try {
		assert.equal(planAllowed("u_off", "openai"), false);
		assert.equal(planAllowed("u_off", "openai", true), true);
		assert.equal(planAllowed("u_off", "anthropic", true), false);
		assert.equal(await usablePlan(db, "u_off", "openai"), null);
		assert.equal((await usablePlan(db, "u_off", "openai", true))?.generation, "g-openai");
		assert.equal(await usablePlan(db, "u_off", "anthropic", true), null);
	} finally {
		(config as { plans: unknown }).plans = before;
	}
});

test("Windlass on a limited ChatGPT plan: an item waits (the key offered), a session asks, and without a key both wait", () => {
	const chatgpt = { ...planNow("limited"), provider: "openai" as const };
	type Case = ["item" | "interactive", boolean, "ok" | "limited", string, boolean?];
	const cases: Case[] = [
		["item", true, "ok", "plan"],
		["interactive", true, "ok", "plan"],
		["item", true, "limited", "wait", true],
		["item", false, "limited", "wait", false],
		["interactive", true, "limited", "ask"],
		["interactive", false, "limited", "wait", false],
	];
	for (const [origin, hasKey, health, expected, keyNow] of cases) {
		const rule = payWithFor([], "windlass", origin, hasKey);
		const decision = decidePayer(
			input({ rule, origin, hasKey, plan: health === "ok" ? { ...chatgpt, ...planNow("ok") } : chatgpt }),
		);
		const name = `${origin} key=${hasKey} ${health}`;
		assert.equal(kind(decision), expected, name);
		if (keyNow !== undefined) assert.ok("wait" in decision && decision.wait.keyNow === keyNow, name);
	}
	const ask = decidePayer(
		input({ rule: payWithFor([], "windlass", "interactive", true), origin: "interactive", plan: chatgpt }),
	);
	assert.ok("ask" in ask);
	assert.equal(ask.ask.sentence, "Your ChatGPT plan is limited until 14:00 UTC. Wait, or use your key for this turn?");
	// "Use my key": this turn only; never without a key that offers the model.
	const rule = payWithFor([], "windlass", "interactive", true);
	assert.equal(kind(decidePayer(input({ rule, origin: "interactive", plan: chatgpt, keyOnce: true }))), "key");
	// Under the default, saved or not, the plan alone pays otherwise: a missing or stopped plan never falls back to the
	// key by itself. Once the person ticks "If the plan stops, let my key pay", it does, as for every plan agent.
	assert.equal(kind(decidePayer(input({ rule, plan: { ...chatgpt, health: "invalid" } }))), "refuse");
	assert.equal(kind(decidePayer(input({ rule, plan: null }))), "refuse");
	const saved = [
		{
			harness: "windlass" as const,
			payWith: "plan-then-key" as const,
			whenLimited: null,
			keyIfStopped: false,
			updatedAt: 1,
		},
	];
	const savedDefault = payWithFor(saved, "windlass", "interactive", true);
	assert.equal(kind(decidePayer(input({ rule: savedDefault, plan: { ...chatgpt, health: "invalid" } }))), "refuse");
	assert.equal(kind(decidePayer(input({ rule: savedDefault, plan: null }))), "refuse");
	const standsIn = [{ ...saved[0]!, keyIfStopped: true }];
	const chosen = payWithFor(standsIn, "windlass", "interactive", true);
	assert.equal(kind(decidePayer(input({ rule: chosen, plan: { ...chatgpt, health: "invalid" } }))), "key");
	assert.equal(kind(decidePayer(input({ rule: chosen, plan: null }))), "key");
});

test("hosted Windlass in the user actor: its ChatGPT models follow Pay with, and the key runs the openai/ model for one turn", async () => {
	process.env.WLP_PLAN_USERS = "*";
	const { CREDENTIAL_TABLES } = await import("../server/src/credentials/index.js");
	const payer = await import("../server/src/actors/user-payer.js");
	const { config } = await import("../server/src/config.js");
	const plans = config.plans;
	(config as { plans: unknown }).plans = "all";
	const { sql, db } = account();
	for (const table of [...CREDENTIAL_TABLES, payer.PAY_ONCE_TABLE]) sql.exec(table);
	const until = Date.now() + 3600_000;
	sql
		.prepare(
			"INSERT INTO model_plan (provider, sealed, generation, account, added_at, checked_at, check_ok, health) VALUES ('openai', 'x', 'p1', NULL, 1, 1, 1, ?)",
		)
		.run(
			JSON.stringify({
				health: "limited",
				limitedUntil: until,
				resetKnown: true,
				healthAt: Date.now(),
				backoff: 0,
				authFailures: 0,
				windows: [],
			}),
		);
	const session = (id: string, model: string, item?: string, payer?: "key openai") => ({
		id,
		harness: "windlass" as const,
		model,
		place: { kind: "hosted" as const },
		status: "idle",
		...(item && { item: { id: item } }),
		...(payer && { payer }),
	});
	const sessions = new Map([
		["person", session("person", "gpt-5")],
		["item", session("item", "gpt-5", "i1")],
		// A run decided for the key: its payer says so, not the model's spelling.
		["keyed", session("keyed", "openai/gpt-5", undefined, "key openai")],
	]);
	const c = {
		key: ["u_windlass"],
		db,
		vars: { sessions, items: { items: new Map([["i1", { origin: null, sessionId: "item" }]]) } },
	} as unknown as Parameters<typeof payer.payerOf>[0];
	try {
		assert.equal(payer.paysWithRule(sessions.get("person")!, false, "gpt-5"), true);
		assert.equal(payer.paysWithRule(sessions.get("keyed")!, false, "openai/gpt-5"), false, "only the key runs it");
		assert.equal(
			payer.paysWithRule({ harness: "windlass", place: { kind: "machine", machineId: "desk" } }, true),
			true,
			"Pay with decides for Windlass on a machine too",
		);
		// No OpenAI key: both wait.
		let context = await payer.payerContext(c);
		assert.equal(kind(payer.payerOf(c, context, sessions.get("person") as never, "gpt-5").decision), "wait");
		const waiting = payer.payerOf(c, context, sessions.get("item") as never, "gpt-5");
		assert.ok("wait" in waiting.decision && !waiting.decision.wait.keyNow && waiting.plan === "openai");
		// An OpenAI key that does not offer the model is no key here.
		sql.exec(
			`INSERT INTO model_provider (provider, sealed, generation, last4, added_at, checked_at, check_ok, models) VALUES ('openai', 'x', 'k1', 'abcd', 1, 1, 1, '["gpt-4.1"]')`,
		);
		context = await payer.payerContext(c);
		assert.equal(kind(payer.payerOf(c, context, sessions.get("person") as never, "gpt-5").decision), "wait");
		sql.exec(`UPDATE model_provider SET models = '["gpt-4.1","gpt-5"]'`);
		context = await payer.payerContext(c);
		assert.equal(kind(payer.payerOf(c, context, sessions.get("person") as never, "gpt-5").decision), "ask");
		const item = payer.payerOf(c, context, sessions.get("item") as never, "gpt-5");
		assert.ok("wait" in item.decision && item.decision.wait.keyNow, "the item's banner offers the key");
		// "Use my key" for the person's turn: the key's version of the same model, this turn.
		const once = await payer.turnPayer(c, "person", "gpt-5", true);
		assert.deepEqual({ ...once?.ref }, { provider: "openai", generation: "k1" });
		assert.equal(once?.keyModel, "openai/gpt-5");
		assert.equal(
			kind((await payer.turnPayer(c, "person", "gpt-5", false))!.decision),
			"ask",
			"the next turn asks again",
		);
		// "Use my key now" on the item's banner: its next turn, once.
		assert.ok(await payer.useKeyOnce(c, "item"));
		const itemOnce = await payer.turnPayer(c, "item", "gpt-5", false);
		assert.equal(itemOnce?.keyModel, "openai/gpt-5");
		assert.equal(kind((await payer.turnPayer(c, "item", "gpt-5", false))!.decision), "wait");
		// The plan healthy again: it pays, pinned, with no key model. Windlass's turns never held a place under the
		// plan's parallel-turn cap: Codex's three do not hold it back, and it takes none of theirs.
		sql.exec("UPDATE model_plan SET health = NULL");
		for (const codex of ["x1", "x2", "x3"]) {
			sessions.set(codex, { ...session(codex, "gpt-5"), harness: "codex" as never, status: "working" });
			payer.holdPlanTurn(c, "openai", codex);
		}
		const plan = await payer.turnPayer(c, "person", "gpt-5", false);
		assert.deepEqual({ ...plan?.ref }, { provider: "openai", generation: "p1", plan: true });
		assert.equal(plan?.keyModel, undefined);
		assert.equal(payer.planRunning(c, "openai"), 3, "the Windlass turn took no place");
	} finally {
		(config as { plans: unknown }).plans = plans;
	}
});

// ---- Windlass has the choice every plan agent has: at launch, in its model list and at the turn ------------------

test("Windlass under each Pay with choice, on Hosted and on a machine: the launch, the model list and the turn agree", async () => {
	process.env.WLP_PLAN_USERS = "*";
	const { CREDENTIAL_TABLES, readConnections } = await import("../server/src/credentials/index.js");
	const payer = await import("../server/src/actors/user-payer.js");
	const { windlassCredentials, windlassRefusal } = await import("../server/src/sandbox/availability.js");
	const { modelsOf } = await import("../server/src/actors/user/signin.js");
	const { decideRun, isRefused } = await import("../server/src/factory/decide-run.js");
	const { runAccountOf } = await import("../server/src/factory/placement.js");
	const { placeListOf } = await import("../server/src/factory/agent-models.js");
	const { canonicalModelId } = await import("../server/src/sandbox/harnesses.js");
	const { providerStatuses } = await import("../server/src/credentials/keys.js");
	const { planStatuses, plansAllowed } = await import("../server/src/credentials/plans.js");
	const { viaOf } = await import("../server/src/pay-with.js");
	const { config } = await import("../server/src/config.js");
	const plans = config.plans;
	(config as { plans: unknown }).plans = "all";
	const HOSTED = { id: "e2b-open" as const, available: true, platformKeys: true as const };
	const PLAN_LIST = {
		source: "account" as const,
		models: [{ id: "gpt-5", name: null, efforts: [] }],
		defaultModel: "gpt-5",
		fetchedAt: 1,
	};
	/** An account with a ChatGPT plan and an OpenAI key that offers the plan's model; what it does at a place. */
	async function does(
		choice: (Pick<PayWithChoice, "payWith" | "whenLimited"> & { keyIfStopped?: boolean }) | null,
		health: "ok" | "limited" | "invalid",
		onMachine: boolean,
		origin: "item" | "interactive" = "item",
		/** The model the session runs; absent, the list's default at the place. */
		named?: string,
		uid = "u_windlass",
	) {
		const { sql, db } = account();
		for (const table of [...CREDENTIAL_TABLES, payer.PAY_ONCE_TABLE]) sql.exec(table);
		const seen =
			health === "ok"
				? null
				: { health, limitedUntil: health === "limited" ? Date.now() + 3600_000 : null, resetKnown: true };
		sql
			.prepare(
				`INSERT INTO model_plan (provider, sealed, generation, account, added_at, checked_at, check_ok, models, health) VALUES ('openai', 'x', 'p1', NULL, 1, 1, 1, '["gpt-5"]', ?)`,
			)
			.run(seen ? JSON.stringify(seen) : null);
		sql.exec(
			`INSERT INTO model_provider (provider, sealed, generation, last4, added_at, checked_at, check_ok, models) VALUES ('openai', 'x', 'k1', 'abcd', 1, 1, 1, '["gpt-5"]')`,
		);
		if (choice) await savePayWith(db, { harness: "windlass", ...choice }, 1);
		// The model list at the place, as the launch reads it (`modelsOf`), over a plan's list already kept.
		const list = await modelsOf(
			{ db, key: [uid], vars: { models: { current: async () => PLAN_LIST } } } as never,
			false,
			{ onMachine },
		);
		const connections = await readConnections(db, uid, { machines: [], hosted: HOSTED });
		// The run as decideRun decides it: its payer, not the model's spelling, says what the launch and the turn hold to.
		const paying = {
			keys: await providerStatuses(db),
			plans: await planStatuses(db),
			plansAllowed: plansAllowed(uid),
			payWith: await readPayWith(db),
			machinesOffered: config.machines !== null,
		};
		const runAccount = runAccountOf({ windlass: placeListOf(list), paying });
		const place = onMachine ? { machine: "desk" } : ("hosted" as const);
		const layers = named ? { item: { model: canonicalModelId(named, "windlass") } } : {};
		const role = origin === "item" ? "builder" : "session";
		const decided = decideRun(runAccount, layers, role, { place, agent: "windlass" });
		const run = isRefused(decided) ? null : decided;
		const model = run?.model ?? named ?? list.defaultModel;
		const via = viaOf(run?.payer);
		// As the launch and the turn read it: a machine is offered only where the deployment has them.
		const launch = windlassRefusal(windlassCredentials(connections, onMachine, config.machines !== null, via), model);
		const session = {
			id: "s1",
			harness: "windlass" as const,
			model,
			place: onMachine ? { kind: "machine" as const, machineId: "desk" } : { kind: "hosted" as const },
			status: "idle",
			...(run?.payer && { payer: run.payer }),
			...(origin === "item" && { item: { id: "i1" } }),
		};
		const c = {
			key: [uid],
			db,
			vars: { sessions: new Map([["s1", session]]), items: { items: new Map([["i1", { origin: null }]]) } },
		} as unknown as Parameters<typeof payer.payerOf>[0];
		const answer = await payer.turnPayer(c, "s1", model, false, onMachine);
		assert.ok(answer, "Pay with decides Windlass's turn at every place");
		const turn = answer.ref
			? `${answer.ref.plan ? "plan" : "key"}${answer.keyModel ? ` as ${answer.keyModel}` : ""}`
			: "refuse" in answer.decision
				? answer.decision.refuse
				: kind(answer.decision);
		return {
			list: `${list.source}: ${list.models.map(one => one.id).join(", ")}`,
			model,
			launch: launch === null ? "ok" : launch,
			turn,
		};
	}
	const BOTH = "account: gpt-5, openai/gpt-5";
	const KEYS = "key-only: openai/gpt-5";
	const STOPPED =
		"Your ChatGPT plan stopped working: the provider refused it twice in a row. Reconnect it on the Connections page.";
	const STOPPED_OR_KEY =
		"Your ChatGPT plan stopped working: the provider refused it twice in a row. Reconnect it on Connections, or choose a model of one of your keys.";
	const PLAN_OFF_OR_KEY =
		"Your ChatGPT plan isn't enabled for hosted runs on this account. Choose a model of one of your keys.";
	try {
		for (const onMachine of [false, true]) {
			const where = onMachine ? "machine" : "hosted";
			// No choice saved: the plan first, and the key only while the plan is limited (an item waits, a person is asked).
			assert.deepEqual(
				await does(null, "ok", onMachine),
				{ list: BOTH, model: "gpt-5", launch: "ok", turn: "plan" },
				where,
			);
			assert.equal((await does(null, "limited", onMachine)).turn, "wait", where);
			assert.equal((await does(null, "limited", onMachine, "interactive")).turn, "ask", where);
			// Plan first, then key, switching at the limit: the key's version of the same model.
			const switching = { payWith: "plan-then-key" as const, whenLimited: "key" as const };
			assert.equal((await does(switching, "ok", onMachine)).turn, "plan", where);
			assert.equal((await does(switching, "limited", onMachine)).turn, "key as openai/gpt-5", where);
			// Plan only: the plan's models alone, and the key never pays.
			const planOnly = { payWith: "plan" as const, whenLimited: null };
			assert.deepEqual(
				await does(planOnly, "ok", onMachine),
				{ list: "account: gpt-5", model: "gpt-5", launch: "ok", turn: "plan" },
				where,
			);
			assert.equal((await does(planOnly, "limited", onMachine, "interactive")).turn, "wait", where);
			// Key only: the keys' models alone, and the plan never pays, whatever its health.
			const keyOnly = { payWith: "key" as const, whenLimited: null };
			for (const health of ["ok", "limited", "invalid"] as const)
				assert.deepEqual(
					await does(keyOnly, health, onMachine),
					{ list: KEYS, model: "openai/gpt-5", launch: "ok", turn: "key" },
					`${where} ${health}`,
				);
			// A plan that stopped working pays for nothing at either place. With no choice saved the key does not pay
			// by itself (decided by the owner, A): the launch and the turn refuse, saying why, as under the plan alone.
			assert.deepEqual(
				await does(null, "invalid", onMachine),
				{ list: "plan-stopped: openai/gpt-5", model: "openai/gpt-5", launch: STOPPED_OR_KEY, turn: STOPPED_OR_KEY },
				where,
			);
			const stopped = await does(planOnly, "invalid", onMachine);
			assert.deepEqual([stopped.launch, stopped.turn], [STOPPED, STOPPED], where);
			// Decided by the owner (A, 2026-12-01): with no choice saved, a model on a plan that stopped working is
			// refused, at launch and at the turn in one sentence, and the key is not charged by itself. It pays there
			// once the person ticked "If the plan stops, let my key pay"; the default saved unticked is as nothing saved.
			const unsaved = await does(null, "invalid", onMachine, "item", "gpt-5");
			assert.deepEqual([unsaved.launch, unsaved.turn], [STOPPED_OR_KEY, STOPPED_OR_KEY], where);
			const savedFirst = { payWith: "plan-then-key" as const, whenLimited: null };
			const savedDefault = await does(savedFirst, "invalid", onMachine, "item", "gpt-5");
			assert.deepEqual([savedDefault.launch, savedDefault.turn], [STOPPED_OR_KEY, STOPPED_OR_KEY], where);
			const standsIn = { payWith: "plan-then-key" as const, whenLimited: null, keyIfStopped: true };
			const explicit = await does(standsIn, "invalid", onMachine, "item", "gpt-5");
			// decideRun spells the model for the key that pays it: the turn runs the key's model as decided.
			assert.deepEqual([explicit.model, explicit.launch, explicit.turn], ["openai/gpt-5", "ok", "key"], where);
		}
		// Plans off for the account on Hosted (`WLP_PLAN_USERS`): the same, with that sentence; on a machine the plan pays.
		(config as { plans: unknown }).plans = new Set(["u_other"]);
		const off = await does(null, "ok", false, "item", "gpt-5", "u_off");
		assert.deepEqual([off.launch, off.turn], [PLAN_OFF_OR_KEY, PLAN_OFF_OR_KEY]);
		const offDefault = await does(
			{ payWith: "plan-then-key", whenLimited: null },
			"ok",
			false,
			"item",
			"gpt-5",
			"u_off",
		);
		assert.deepEqual([offDefault.launch, offDefault.turn], [PLAN_OFF_OR_KEY, PLAN_OFF_OR_KEY]);
		const offChosen = await does(
			{ payWith: "plan-then-key", whenLimited: null, keyIfStopped: true },
			"ok",
			false,
			"item",
			"gpt-5",
			"u_off",
		);
		assert.deepEqual([offChosen.model, offChosen.launch, offChosen.turn], ["openai/gpt-5", "ok", "key"]);
		assert.equal((await does(null, "ok", true, "item", "gpt-5", "u_off")).turn, "plan");
	} finally {
		(config as { plans: unknown }).plans = plans;
	}
});

test("an account with a plan, a key and a saved `openai/` model has no saved choice: the run's payer decides, never the spelling", async () => {
	const { CREDENTIAL_TABLES } = await import("../server/src/credentials/index.js");
	const payer = await import("../server/src/actors/user-payer.js");
	const { decideRun, isRefused } = await import("../server/src/factory/decide-run.js");
	const { runAccountOf } = await import("../server/src/factory/placement.js");
	const { providerStatuses } = await import("../server/src/credentials/keys.js");
	const { planStatuses } = await import("../server/src/credentials/plans.js");
	const { config } = await import("../server/src/config.js");
	const plans = config.plans;
	(config as { plans: unknown }).plans = "all";
	const { sql, db } = account();
	for (const table of [...CREDENTIAL_TABLES, payer.PAY_ONCE_TABLE]) sql.exec(table);
	sql.exec(
		`INSERT INTO model_plan (provider, sealed, generation, added_at, checked_at, check_ok, models) VALUES ('openai', 'x', 'p1', 1, 1, 1, '["gpt-5"]')`,
	);
	sql.exec(
		`INSERT INTO model_plan (provider, sealed, generation, added_at, checked_at, check_ok) VALUES ('anthropic', 'x', 'p2', 1, 1, 1)`,
	);
	for (const provider of ["openai", "anthropic"])
		sql
			.prepare(
				`INSERT INTO model_provider (provider, sealed, generation, last4, added_at, checked_at, check_ok, models) VALUES (?, 'x', 'k1', 'abcd', 1, 1, 1, '["gpt-5","claude-sonnet-5"]')`,
			)
			.run(provider);
	const session = (id: string, harness: string, model: string, runPayer?: string) => ({
		id,
		harness,
		model,
		place: { kind: "hosted" as const },
		status: "idle",
		...(runPayer && { payer: runPayer }),
	});
	const sessions = new Map([
		["keyed", session("keyed", "windlass", "openai/gpt-5", "key openai")],
		["planned", session("planned", "windlass", "gpt-5", "plan openai")],
		["unrecorded", session("unrecorded", "windlass", "openai/gpt-5")],
		["codex", session("codex", "codex", "gpt-5")],
		["claude", session("claude", "claude", "sonnet")],
	]);
	const c = { key: ["u_picks"], db, vars: { sessions, items: { items: new Map() } } } as unknown as Parameters<
		typeof payer.payerOf
	>[0];
	try {
		const paid = async (id: string) => {
			const answer = await payer.turnPayer(c, id, sessions.get(id)!.model, false);
			return answer?.ref?.plan ? "plan" : answer?.ref ? "key" : "nothing";
		};
		// The run decided for the key runs on the key, the one decided for the plan on the plan; a spelling with no
		// payer recorded is the plan's, as Pay with orders it; the other agents on their plans.
		assert.deepEqual(
			[await paid("keyed"), await paid("planned"), await paid("unrecorded"), await paid("codex"), await paid("claude")],
			["key", "plan", "plan", "plan", "plan"],
		);
		// A saved `openai/gpt-5` is one canonical model: with no Pay with saved, the plan that offers it pays.
		const paying = {
			keys: await providerStatuses(db),
			plans: await planStatuses(db),
			plansAllowed: true,
			payWith: await readPayWith(db),
			machinesOffered: false,
		};
		const list = { defaultModel: "gpt-5", models: [{ id: "gpt-5", efforts: [] }] };
		const run = decideRun(runAccountOf({ windlass: list, paying }), { account: { model: "openai/gpt-5" } }, "builder", {
			place: "hosted",
		});
		assert.ok(!isRefused(run), JSON.stringify(run));
		assert.deepEqual([run.agent, run.model, run.payer], ["windlass", "gpt-5", "plan openai"]);
		// And nothing was saved for it: every agent reads as the default, and no table records a decision.
		for (const choice of await readPayWith(db))
			assert.deepEqual(choice, {
				harness: choice.harness,
				payWith: "plan-then-key",
				whenLimited: null,
				keyIfStopped: false,
				updatedAt: null,
			});
		assert.deepEqual(sql.prepare("SELECT * FROM pay_with").all(), []);
		const tables = sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
		assert.ok(!tables.some(table => /pick/.test(table.name)), JSON.stringify(tables));
	} finally {
		(config as { plans: unknown }).plans = plans;
	}
});

test("a turn holds to the payer its run was decided with, the session's report keeps it, and a model switch decides again", async () => {
	const { CREDENTIAL_TABLES } = await import("../server/src/credentials/index.js");
	const payer = await import("../server/src/actors/user-payer.js");
	const { summaryOf } = await import("../server/src/actors/agent-session/summary.js");
	const { switchedDecision } = await import("../server/src/actors/user.js");
	const { runAccountOf } = await import("../server/src/factory/placement.js");
	const { providerStatuses } = await import("../server/src/credentials/keys.js");
	const { planStatuses } = await import("../server/src/credentials/plans.js");
	const { unpaidWindlassTurn } = await import("../server/src/sandbox/turn.js");
	const { config } = await import("../server/src/config.js");
	const plans = config.plans;
	(config as { plans: unknown }).plans = "all";
	try {
		// The session's report carries the payer decided at launch, so the user's index keeps it after the first report.
		const reported = summaryOf({
			sessionId: "s1",
			harness: "claude",
			place: { kind: "hosted" },
			model: "sonnet",
			payer: "key anthropic",
			status: "idle",
			turns: 1,
		} as never);
		assert.equal(reported.payer, "key anthropic");
		assert.equal(payer.withPayer({ ...reported, payer: "plan anthropic" }, undefined).payer, "plan anthropic");
		assert.equal(payer.withPayer(reported, null).payer, undefined);

		// A key-only account: Claude Code's run was decided for the Anthropic key. Its second turn still pays with the
		// key, though Pay with now says "Plan only", and though the index lost the payer (the session's record says it).
		const keyOnly = account();
		for (const table of [...CREDENTIAL_TABLES, payer.PAY_ONCE_TABLE]) keyOnly.sql.exec(table);
		keyOnly.sql.exec(
			"INSERT INTO model_provider (provider, sealed, generation, last4, added_at, checked_at, check_ok) VALUES ('anthropic', 'x', 'k1', 'abcd', 1, 1, 1)",
		);
		await savePayWith(keyOnly.db, { harness: "claude", payWith: "plan", whenLimited: null });
		const claude = {
			id: "c1",
			harness: "claude",
			model: "sonnet",
			place: { kind: "hosted" },
			status: "idle",
			turns: 1,
		};
		const keyCtx = {
			key: ["u_keyonly"],
			db: keyOnly.db,
			vars: { sessions: new Map([["c1", claude]]), items: { items: new Map() } },
		} as unknown as Parameters<typeof payer.payerOf>[0];
		const second = await payer.turnPayer(keyCtx, "c1", "sonnet", false, false, "key anthropic");
		assert.deepEqual({ ...second?.ref }, { provider: "anthropic", generation: "k1" });

		// Windlass decided "key anthropic" with a ChatGPT plan linked: it stays on the Anthropic key, whatever Pay with says.
		const linked = account();
		for (const table of [...CREDENTIAL_TABLES, payer.PAY_ONCE_TABLE]) linked.sql.exec(table);
		linked.sql.exec(
			`INSERT INTO model_plan (provider, sealed, generation, added_at, checked_at, check_ok, models) VALUES ('openai', 'x', 'p1', 1, 1, 1, '["gpt-5"]')`,
		);
		for (const provider of ["openai", "anthropic"])
			linked.sql
				.prepare(
					`INSERT INTO model_provider (provider, sealed, generation, last4, added_at, checked_at, check_ok, models) VALUES (?, 'x', 'k1', 'abcd', 1, 1, 1, '["gpt-5","claude-sonnet-5"]')`,
				)
				.run(provider);
		await savePayWith(linked.db, { harness: "windlass", payWith: "plan", whenLimited: null });
		const windlass = {
			id: "w1",
			harness: "windlass",
			model: "anthropic/claude-sonnet-5",
			place: { kind: "hosted" },
			status: "idle",
			turns: 1,
			payer: "key anthropic",
		};
		const sessions = new Map<string, unknown>([["w1", windlass]]);
		const linkedCtx = {
			key: ["u_linked"],
			db: linked.db,
			vars: { sessions, items: { items: new Map() } },
		} as unknown as Parameters<typeof payer.payerOf>[0];
		const keyed = await payer.turnPayer(linkedCtx, "w1", "anthropic/claude-sonnet-5", false);
		assert.deepEqual({ ...keyed?.ref }, { provider: "anthropic", generation: "k1" });
		// A plan's run stays the plan's though Pay with now says "Key only" for it: only where the plan can't pay does the key.
		await savePayWith(linked.db, { harness: "windlass", payWith: "key", whenLimited: null });
		sessions.set("w2", { ...windlass, id: "w2", model: "gpt-5", payer: "plan openai" });
		const planned = await payer.turnPayer(linkedCtx, "w2", "gpt-5", false);
		assert.deepEqual({ ...planned?.ref }, { provider: "openai", generation: "p1", plan: true });
		// The ChatGPT plan pays only for OpenAI models: a plan's run on another vendor's model is refused, never sent on
		// the plan's token; with no payer recorded, the model's own vendor's key pays for it.
		for (const model of ["anthropic/claude-sonnet-5", "openrouter/meta/llama-5"]) {
			sessions.set("w3", { ...windlass, id: "w3", model, payer: "plan openai" });
			const foreign = (await payer.turnPayer(linkedCtx, "w3", model, false))!;
			assert.equal(foreign.ref, null, model);
			assert.ok("refuse" in foreign.decision && /pays only for OpenAI models/.test(foreign.decision.refuse), model);
		}
		const { whatPays } = await import("../server/src/paying.js");
		const linkedPaying = {
			keys: await providerStatuses(linked.db),
			plans: await planStatuses(linked.db),
			plansAllowed: true,
			payWith: await readPayWith(linked.db),
			machinesOffered: false,
		};
		const held = whatPays(linkedPaying, {
			agent: "windlass",
			place: { kind: "hosted" },
			model: "anthropic/claude-sonnet-5",
			via: "plan",
		});
		assert.ok("refused" in held, JSON.stringify(held));
		sessions.set("w4", { ...windlass, id: "w4", payer: undefined });
		const unrecorded = await payer.turnPayer(linkedCtx, "w4", "anthropic/claude-sonnet-5", false);
		assert.deepEqual({ ...unrecorded?.ref }, { provider: "anthropic", generation: "k1" });

		// A model switch decides again, as a launch does: the plan's run switched to an Anthropic model is the key's;
		// one nothing pays for is refused, and says what to change.
		await savePayWith(linked.db, { harness: "windlass", payWith: "plan-then-key", whenLimited: null });
		const paying = {
			keys: await providerStatuses(linked.db),
			plans: await planStatuses(linked.db),
			plansAllowed: true,
			payWith: await readPayWith(linked.db),
			machinesOffered: false,
		};
		const list = {
			defaultModel: "gpt-5",
			models: [
				{ id: "gpt-5", efforts: [] },
				{ id: "openai/gpt-5", efforts: [] },
				{ id: "anthropic/claude-sonnet-5", efforts: [] },
				{ id: "google/gemini-3", efforts: [] },
			],
		};
		const runs = runAccountOf({ windlass: list, paying });
		const hosted = { harness: "windlass" as const, place: { kind: "hosted" as const } };
		assert.equal(switchedDecision(runs, hosted, "gpt-5").payer, "plan openai");
		assert.equal(switchedDecision(runs, hosted, "anthropic/claude-sonnet-5").payer, "key anthropic");
		assert.throws(
			() => switchedDecision(runs, hosted, "google/gemini-3"),
			(error: Error & { code?: string }) => error.code === "harness_signed_out" && /\bAdd\b|change/.test(error.message),
		);

		// The turn itself refuses a key of another vendor than its model's, read from the model's one id.
		const key = (provider: "openai" | "anthropic", plan?: true) => ({
			model: "unused",
			key: { provider, generation: "g", ...(plan && { plan }) },
		});
		assert.equal(unpaidWindlassTurn({ model: "anthropic/claude-sonnet-5", modelKey: key("openai") as never }), true);
		assert.equal(unpaidWindlassTurn({ model: "gpt-5", modelKey: key("anthropic") as never }), true);
		assert.equal(
			unpaidWindlassTurn({ model: "anthropic/claude-sonnet-5", modelKey: key("anthropic") as never }),
			false,
		);
		assert.equal(unpaidWindlassTurn({ model: "gpt-5", modelKey: key("openai", true) as never }), false);
		assert.equal(unpaidWindlassTurn({ model: "openai/gpt-5", modelKey: key("openai") as never }), false);
		assert.equal(unpaidWindlassTurn({ model: "gpt-5" }), true);
		// An id without its provider is still read for its vendor: a Claude model never runs on the ChatGPT plan.
		assert.equal(unpaidWindlassTurn({ model: "claude-sonnet-5-5", modelKey: key("openai", true) as never }), true);
		assert.equal(unpaidWindlassTurn({ model: "claude-sonnet-5-5", modelKey: key("openai") as never }), true);
		assert.equal(unpaidWindlassTurn({ model: "claude-sonnet-5-5", modelKey: key("anthropic") as never }), false);
		assert.equal(unpaidWindlassTurn({ model: "gemini-3-pro", modelKey: key("openai", true) as never }), true);
		// Read closed: OpenAI's only by OpenAI's own names, any case; another vendor's or an unknown one is refused.
		for (const model of ["o3", "o4-mini", "gpt-oss-120b", "codex-mini-latest", "chatgpt-4o-latest", "ft:gpt-5:x"])
			assert.equal(unpaidWindlassTurn({ model, modelKey: key("openai", true) as never }), false, model);
		for (const model of ["Claude-Sonnet-5-5", "GEMINI-3", "grok-4", "llama-4", "deepseek-v4", "qwen3-coder"])
			assert.equal(unpaidWindlassTurn({ model, modelKey: key("openai", true) as never }), true, model);
	} finally {
		(config as { plans: unknown }).plans = plans;
	}
});
