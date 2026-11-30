/** Run from server with npx tsx --test src/actors/agent-session/generation.test.ts. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import type { Caller } from "../../tokens.js";

process.env.WLP_SECRET ??= randomBytes(32).toString("hex");
process.env.WLP_DEMO = "1";
process.env.WLP_SANDBOX = "fake";
const { GENERATION_TTL_MS, TokenGenerations } = await import("./generation.js");
const { issueServiceToken } = await import("../../tokens.js");
const { agentSession } = await import("../agent-session.js");
const { snapshotFacts } = await import("./runner.js");
const { timelineFixture } = await import("../../../../fixtures/acp-agent/timeline.js");

const user = (generation: number): Caller => ({
	kind: "user",
	generation,
	profile: { uid: "u_1", email: null, demo: true },
	expiresAt: Number.MAX_SAFE_INTEGER,
});

/** A user actor whose generation the test sets, counting the reads. */
function userActor(generation = 0) {
	const actor = {
		generation,
		reads: 0,
		read: async () => {
			actor.reads++;
			return actor.generation;
		},
	};
	return actor;
}

const refused = { code: "invalid_token" };

test("a generation read is trusted for the TTL, then asked again", async () => {
	let now = 1_000;
	const generations = new TokenGenerations(() => now);
	const actor = userActor(0);
	await generations.check(user(0), actor.read);
	await generations.check(user(0), actor.read);
	assert.equal(actor.reads, 1);
	now += GENERATION_TTL_MS - 1;
	await generations.check(user(0), actor.read);
	assert.equal(actor.reads, 1);
	now += 1;
	await generations.check(user(0), actor.read);
	assert.equal(actor.reads, 2);
});

test("without the push, a token from before sign out everywhere works no longer than the TTL", async () => {
	let now = 1_000;
	const generations = new TokenGenerations(() => now);
	const actor = userActor(0);
	await generations.check(user(0), actor.read);
	actor.generation = 1; // signed out everywhere; the push never arrives
	now += GENERATION_TTL_MS;
	await assert.rejects(generations.check(user(0), actor.read), refused);
});

test("the revoke push refuses older tokens at once, without asking the user actor", async () => {
	const now = 1_000;
	const generations = new TokenGenerations(() => now);
	const actor = userActor(0);
	await generations.check(user(0), actor.read);
	actor.generation = 1;
	generations.revoked(1);
	await assert.rejects(generations.check(user(0), actor.read), refused);
	assert.equal(actor.reads, 1);
	// The new sign-in's token is current.
	await generations.check(user(1), actor.read);
});

test("a push during a read is not undone by the read's older answer", async () => {
	const generations = new TokenGenerations(() => 1_000);
	let answer!: (generation: number) => void;
	const read = () => new Promise<number>(resolve => (answer = resolve));
	const first = generations.check(user(0), read);
	generations.revoked(1);
	answer(0);
	await assert.rejects(first, refused);
	await assert.rejects(generations.check(user(0), userActor(1).read), refused);
});

test("a push alone does not make the next token trusted without a read", async () => {
	const generations = new TokenGenerations(() => 1_000);
	const actor = userActor(3);
	generations.revoked(3);
	await generations.check(user(3), actor.read);
	assert.equal(actor.reads, 1);
});

test("a token newer than the known generation asks again", async () => {
	let now = 1_000;
	const generations = new TokenGenerations(() => now);
	const actor = userActor(0);
	await generations.check(user(0), actor.read);
	actor.generation = 1; // signed out everywhere and signed in again; the push has not arrived
	now += 1;
	await generations.check(user(1), actor.read);
	assert.equal(actor.reads, 2);
	await assert.rejects(generations.check(user(2), actor.read), refused);
});

test("concurrent checks share one read", async () => {
	const generations = new TokenGenerations(() => 1_000);
	const actor = userActor(0);
	await Promise.all([1, 2, 3].map(() => generations.check(user(0), actor.read)));
	assert.equal(actor.reads, 1);
});

test("a failed read refuses the request and the next one asks again", async () => {
	const generations = new TokenGenerations(() => 1_000);
	await assert.rejects(
		generations.check(user(0), async () => {
			throw new Error("gateway down");
		}),
		/gateway down/,
	);
	const actor = userActor(0);
	await generations.check(user(0), actor.read);
	assert.equal(actor.reads, 1);
});

test("service tokens are not checked against the generation", async () => {
	const generations = new TokenGenerations(() => 1_000);
	generations.revoked(5);
	await generations.check({ kind: "service", subject: "call" }, userActor(0).read);
});

/** The timeline fixture, with its user actor's generation reads counted. */
function session() {
	const f = timelineFixture();
	const counted = { reads: 0 };
	Object.assign(f.c, {
		client: () => ({
			user: {
				get: () => ({
					internalTokenGeneration: async () => {
						counted.reads++;
						return 0;
					},
					internalSessionChanged: async () => {},
				}),
			},
		}),
	});
	return { f, counted };
}

test("a stateless snapshot asks the user actor once, in onBeforeConnect", async () => {
	const { f, counted } = session();
	await agentSession.config.onBeforeConnect!(f.c as never, f.c.conn.params as never);
	await agentSession.config.actions!.snapshot(f.c as never);
	assert.equal(counted.reads, 1);
	// A second request inside the TTL asks nothing.
	await agentSession.config.onBeforeConnect!(f.c as never, f.c.conn.params as never);
	await agentSession.config.actions!.snapshot(f.c as never);
	assert.equal(counted.reads, 1);
});

test("the revoke push makes the session refuse an older token at once", async () => {
	const { f, counted } = session();
	await agentSession.config.actions!.snapshot(f.c as never);
	const push = { ...f.c, conns: new Map(), conn: { params: { token: issueServiceToken("call") } } };
	await agentSession.config.actions!.internalDisconnectRevoked(push as never, 1);
	await assert.rejects(agentSession.config.actions!.snapshot(f.c as never), refused);
	assert.equal(counted.reads, 1);
});

/** A fake runner link: `known` says whether the session has heard its machine; its refresh never ends. */
function runner(known: boolean) {
	const link = {
		known: known ? { name: "box", status: "online", publicKey: "", report: null } : null,
		refreshes: 0,
		release: () => {},
		snapshotFacts() {
			link.refreshes++;
			return new Promise<void>(resolve => (link.release = resolve));
		},
		reach: () => (known ? { state: "answering", since: 0 } : null),
	};
	return link;
}

test("the snapshot does not wait for machine facts it already has", async () => {
	const { f } = session();
	const link = runner(true);
	Object.assign(f.vars, { runner: link });
	const answered = await Promise.race([
		agentSession.config.actions!.snapshot(f.c as never).then(() => true),
		new Promise<false>(resolve => setTimeout(() => resolve(false), 1_000).unref()),
	]);
	assert.equal(answered, true);
	assert.equal(link.refreshes, 1, "the refresh still starts, in the background");
	link.release();
});

test("the first snapshot waits for the machine's facts", async () => {
	const { f } = session();
	const link = runner(false);
	Object.assign(f.vars, { runner: link });
	let answered = false;
	const snapshot = agentSession.config.actions!.snapshot(f.c as never).then(() => (answered = true));
	await new Promise(resolve => setTimeout(resolve, 50));
	assert.equal(answered, false);
	link.release();
	await snapshot;
});

test("a failed background refresh is logged, not thrown", async () => {
	const warnings: unknown[] = [];
	const link = {
		known: { name: "box" },
		reach: () => ({ state: "answering", since: 0 }),
		snapshotFacts: () => Promise.reject(new Error("machine actor down")),
	};
	const c = { vars: { runner: link }, log: { warn: (entry: unknown) => warnings.push(entry) } };
	assert.equal(snapshotFacts(c as never), null);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(warnings.length, 1);
});
