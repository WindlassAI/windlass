import "./check-secret.js";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { format } from "node:util";

// Read once at import (config.ts): two users may connect plans, everyone else may not.
process.env.WLP_PLAN_USERS = "plan-check-a,plan-check-c";
process.env.WLP_CLIENT_IP_HEADER = "x-check-address";

const { modelKeyCaller, planConnectCaller } = await import("../server/src/actors/internal.js");
const { credentialActions: credentials, CREDENTIAL_TABLES } = await import("../server/src/credentials/index.js");
type ChatgptPlan = import("../server/src/credentials/index.js").ChatgptPlan;
type LinkedLogin = import("../server/src/contract.js").LinkedLogin;
const { connectCodeDigest, connectTransitSubject, newConnectRequest } = await import(
	"../server/src/credentials/connect-code.js"
);
const { connectCodes } = await import("../server/src/actors/connect-codes.js");
const { connectResponse } = await import("../server/src/connect-route.js");
const { config } = await import("../server/src/config.js");
const { openCredentialTransit } = await import("../server/src/credentials/transit.js");
const { validPlanToken, validModelKey, CONNECT_PATHS } = await import("../server/src/contract.js");
const { serverSealer } = await import("../server/src/signin/seal.js");
const { issueServiceToken, issueUserToken } = await import("../server/src/tokens.js");

const hex = () => randomBytes(24).toString("hex");
const planToken = () => "sk-ant-oat01-" + hex();

function account(uid: string) {
	const sql = new DatabaseSync(":memory:");
	for (const table of CREDENTIAL_TABLES) sql.exec(table);
	const db = {
		async execute<Row>(query: string, ...args: unknown[]) {
			return sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
		},
	};
	const context = {
		db,
		key: [uid],
		vars: { tokenGen: 0 },
		conn: { params: { token: issueUserToken({ uid, email: null, demo: false }, 0) } },
	};
	const as = (subject: string) => ({ ...context, conn: { params: { token: issueServiceToken(subject) } } });
	return { sql, context, relay: as(modelKeyCaller(uid)), route: as(planConnectCaller(uid)) };
}

/** What the connect route sends the actor for an approved request it took. */
function handover(uid: string, token: string) {
	const digest = connectCodeDigest.ofRequest(newConnectRequest().request)!;
	return { digest, sealed: serverSealer().seal("transit", connectTransitSubject(uid, "anthropic", digest), token) };
}

test("plan tokens, user codes and request secrets have their own shapes", () => {
	assert.ok(validPlanToken("anthropic", planToken()));
	assert.ok(!validPlanToken("anthropic", "sk-ant-api03-" + hex()));
	assert.ok(!validModelKey("anthropic", planToken()), "a setup token is never saved as an API key");
	const { userCode, request } = newConnectRequest();
	assert.match(userCode, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
	assert.equal(connectCodeDigest.ofUserCode("KQ2M-8XF4"), connectCodeDigest.ofUserCode(" kq2m 8xf4 "));
	for (const bad of ["KQ2M-8XF", "KQ2M-8XFU", "", 7, null]) assert.equal(connectCodeDigest.ofUserCode(bad), null);
	assert.ok(connectCodeDigest.ofRequest(request));
	assert.notEqual(connectCodeDigest.ofRequest(request), connectCodeDigest.ofUserCode(userCode));
	for (const bad of [userCode, request.slice(1), "", null]) assert.equal(connectCodeDigest.ofRequest(bad), null);
	assert.throws(() => connectCodeDigest.parse("x".repeat(64)));
});

test("a connected Claude plan is checked, sealed and opened only for the relay", async t => {
	const tokens = { good: planToken(), refused: planToken() };
	const seen: string[] = [];
	let refuseAll = false;
	const server = createServer((req, res) => {
		assert.equal(req.method, "GET");
		// The check lists the plan's models, so a plan connected and never run has a list to pick from.
		assert.equal(req.url, "/v1/models?limit=32");
		assert.equal(req.headers["anthropic-beta"], "oauth-2025-04-20");
		assert.equal(req.headers["anthropic-version"], "2023-06-01");
		const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
		seen.push(token);
		if (token !== tokens.good || refuseAll) return void res.writeHead(401).end(JSON.stringify({ error: token }));
		const ids = ["claude-x", "claude-sonnet-5-5", "claude-opus-5-5", "claude-sonnet-4-5"];
		res.end(JSON.stringify({ data: ids.map(id => ({ type: "model", id, echo: token })) }));
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	process.env.WLP_ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const a = account("plan-check-a"),
		off = account("plan-check-off");
	t.after(() => {
		a.sql.close();
		off.sql.close();
	});
	const clean = (value: unknown) =>
		assert.ok(!Object.values(tokens).some(tok => format("%o", value).includes(tok)), "token in answer or storage");

	// Only the connect route's caller may hand a token over, and only sealed for this user and code.
	const good = handover("plan-check-a", tokens.good);
	await assert.rejects(credentials.internalConnectPlan(a.context, "anthropic", good.digest, good.sealed), /internal/);
	await assert.rejects(credentials.internalConnectPlan(a.relay, "anthropic", good.digest, good.sealed), /internal/);
	const other = handover("plan-check-b", tokens.good);
	await assert.rejects(credentials.internalConnectPlan(a.route, "anthropic", other.digest, other.sealed));

	const refused = handover("plan-check-a", tokens.refused);
	await assert.rejects(credentials.internalConnectPlan(a.route, "anthropic", refused.digest, refused.sealed), err => {
		clean(err);
		return (err as { code?: string }).code === "plan_refused";
	});
	assert.deepEqual((await credentials.modelPlans(a.context)).plans, []);

	const plan = await credentials.internalConnectPlan(a.route, "anthropic", good.digest, good.sealed);
	assert.deepEqual(
		{ account: plan.account, ok: plan.ok, models: plan.models },
		// As Claude Code names them: its family names, never a full id it doesn't list.
		{ account: null, ok: true, models: ["sonnet", "opus"] },
	);
	clean(plan);
	clean(a.sql.prepare("SELECT * FROM model_plan").all());
	assert.deepEqual(await credentials.modelPlans(a.context), { allowed: true, plans: [plan] });

	// The relay pins the generation without the token, then opens the token per request.
	const ref = { provider: "anthropic" as const, plan: true as const };
	await assert.rejects(credentials.internalCredentialGeneration(a.context, ref), /internal/);
	const generation = await credentials.internalCredentialGeneration(a.relay, ref);
	assert.ok(generation);
	assert.equal(await credentials.internalCredentialGeneration(a.relay, { provider: "anthropic" }), null, "no API key");
	const nonce = hex();
	const sealed = (await credentials.internalCredential(a.relay, ref, nonce))!;
	clean(sealed);
	assert.deepEqual(openCredentialTransit("plan-check-a", ref, nonce, sealed), { secret: tokens.good, generation });
	assert.throws(
		() => openCredentialTransit("plan-check-a", { provider: "anthropic" }, nonce, sealed),
		"a key's subject",
	);
	assert.throws(() => openCredentialTransit("plan-check-a", ref, hex(), sealed), "another request");
	assert.equal(
		await credentials.internalCredential(a.relay, { provider: "openai", plan: true }, nonce),
		null,
		"no ChatGPT plan without the user's sign-in holder",
	);

	// Connecting again replaces the generation, so every lease of the old one ends.
	const again = handover("plan-check-a", tokens.good);
	await credentials.internalConnectPlan(a.route, "anthropic", again.digest, again.sealed);
	assert.notEqual(await credentials.internalCredentialGeneration(a.relay, ref), generation);
	// A recheck Anthropic refuses stops the plan; one it accepts later asks with the same token and makes it usable again.
	refuseAll = true;
	assert.equal((await credentials.recheckModelPlan(a.context, "anthropic"))?.ok, false);
	assert.equal(await credentials.internalCredentialGeneration(a.relay, ref), null, "a refused plan is not used");
	refuseAll = false;
	assert.equal((await credentials.recheckModelPlan(a.context, "anthropic"))?.ok, true);
	assert.ok(await credentials.internalCredentialGeneration(a.relay, ref), "accepted again, it is used again");
	await credentials.removeModelPlan(a.context, "anthropic");
	assert.equal(await credentials.internalCredential(a.relay, ref, nonce), null);

	// Off for an account (WLP_PLAN_USERS): no approving, no connect, and a saved plan is never used.
	assert.equal((await credentials.modelPlans(off.context)).allowed, false);
	await assert.rejects(
		credentials.approvePlanConnect({ ...off.context, client: () => assert.fail() } as never, "KQ2M-8XF4", "anthropic"),
		/not available/,
	);
	const blocked = handover("plan-check-off", tokens.good);
	await assert.rejects(
		credentials.internalConnectPlan(off.route, "anthropic", blocked.digest, blocked.sealed),
		/not available/,
	);
	off.sql
		.prepare(
			"INSERT INTO model_plan (provider, sealed, generation, account, added_at, checked_at, check_ok) VALUES ('anthropic', ?, 'g', 'x', 0, 0, 1)",
		)
		.run(serverSealer().seal("model-plan", JSON.stringify(["plan-check-off", "anthropic"]), tokens.good));
	assert.equal(await credentials.internalCredentialGeneration(off.relay, ref), null);
	assert.equal(await credentials.internalCredential(off.relay, ref, nonce), null);
	assert.equal(seen.filter(tok => tok === tokens.good).length, 4, "one check per connect or recheck, none per use");
});

test("hosted pickers take a plan first, then a key, and a plan only for its own agent", async () => {
	const { hostedPayer, hostedCatalog, hostedAgentProblem } = await import("../server/src/sandbox/harnesses.js");
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-haiku-5-5"] };
	const plan = { provider: "anthropic" as const, plan: true as const, checkedAt: 2 };
	const openaiKey = { provider: "openai" as const, checkedAt: 1, models: ["gpt-5.5", "text-embedding-3-large"] };
	const chatgpt = { provider: "openai" as const, plan: true as const, checkedAt: 2, models: ["gpt-5.5-codex"] };
	assert.deepEqual(hostedPayer("claude", "opus", [key, plan]), { provider: "anthropic", plan: true });
	assert.deepEqual(hostedPayer("claude", "opus", [plan]), { provider: "anthropic", plan: true });
	assert.deepEqual(hostedPayer("claude", "haiku", [key]), { provider: "anthropic" });
	assert.equal(hostedPayer("claude", "opus", []), null);
	// A Claude plan never pays for another agent, even one that runs on Anthropic keys.
	assert.equal(hostedPayer("opencode", "anthropic/claude-haiku-5-5", [plan]), null);
	assert.deepEqual(hostedPayer("opencode", "anthropic/claude-haiku-5-5", [key, plan]), { provider: "anthropic" });
	assert.equal(hostedPayer("codex", "default", [plan]), null, "a Claude plan never pays for Codex");
	assert.deepEqual(hostedPayer("codex", "gpt-5.5", [openaiKey, chatgpt]), { provider: "openai", plan: true });
	assert.deepEqual(hostedPayer("codex", "gpt-5.5", [openaiKey]), { provider: "openai" });
	assert.equal(hostedPayer("claude", "default", [chatgpt]), null, "a ChatGPT plan never pays for Claude Code");
	assert.equal(hostedPayer("opencode", "openai/gpt-5.5", [chatgpt]), null);
	// Until its agent reported models, a plan offers only the agent's default; then what was reported.
	assert.deepEqual(
		hostedCatalog("claude", [plan])?.models.map(m => m.id),
		["default"],
	);
	assert.deepEqual(
		hostedCatalog("claude", [{ ...plan, models: ["opus", "sonnet"] }])?.models.map(m => m.id),
		["default", "opus", "sonnet"],
	);
	assert.deepEqual(
		hostedCatalog("codex", [chatgpt])?.models.map(m => m.id),
		["default", "gpt-5.5-codex"],
	);
	assert.equal(hostedCatalog("opencode", [plan]), undefined);
	assert.equal(hostedCatalog("claude", [chatgpt]), undefined);
	// Windlass runs on the ChatGPT plan its own way: the plan adds nothing to its Settings-key models.
	assert.equal(hostedCatalog("windlass", [chatgpt]), undefined);
	assert.equal(hostedAgentProblem("claude", [plan], true, true), null);
	assert.equal(hostedAgentProblem("codex", [chatgpt], true, true), null);
	assert.match(hostedAgentProblem("opencode", [plan], true, true) ?? "", /key on Connections/);
});

test("without a ChatGPT plan Windlass offers the keys' models alone and starts on one of them", async () => {
	const { windlassModels } = await import("../server/src/sandbox/harnesses.js");
	const { standInModels } = await import("../server/src/account-models.js");
	const anthropic = {
		provider: "anthropic" as const,
		checkedAt: 1,
		models: ["claude-haiku-5-5", "claude-sonnet-4-5", "claude-sonnet-5-5", "claude-opus-5-5"],
	};
	const openai = { provider: "openai" as const, checkedAt: 1, models: ["gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol"] };
	const google = {
		provider: "google" as const,
		checkedAt: 1,
		models: ["gemini-3-flash", "gemini-3-pro", "imagen-4"],
		windlassModels: ["gemini-3-flash", "gemini-3-pro"],
	};
	const openrouter = { provider: "openrouter" as const, checkedAt: 1, models: ["a/b", "c/d"], windlassModels: ["c/d"] };
	// Without a ChatGPT plan, Windlass offers the keys' models alone and starts on one of them.
	const none = standInModels("signed-out");
	const only = (keys: Parameters<typeof windlassModels>[1]) => windlassModels(none, keys);
	assert.equal(only([anthropic]).defaultModel, "anthropic/claude-sonnet-5-5");
	assert.ok(only([anthropic]).models.every(m => m.id.startsWith("anthropic/")));
	assert.equal(only([openai]).defaultModel, "openai/gpt-6.1-sol");
	assert.equal(only([google]).defaultModel, "google/gemini-3-pro");
	assert.equal(only([openrouter]).defaultModel, "openrouter/c/d");
	assert.equal(only([google, anthropic]).defaultModel, "google/gemini-3-pro");
	// Today's families: OpenAI's Sol before Astra, the newest of each; Gemini 4's by name, before an older Pro.
	const openaiNow = {
		...openai,
		models: ["gpt-6-luna", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra"],
	};
	assert.equal(only([openaiNow]).defaultModel, "openai/gpt-6.2-sol");
	assert.equal(only([{ ...openai, models: ["gpt-6-luna", "gpt-6.2-astra"] }]).defaultModel, "openai/gpt-6.2-astra");
	const gemini4 = ["gemini-3.1-pro", "gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-argon"];
	assert.equal(only([{ ...google, models: gemini4, windlassModels: gemini4 }]).defaultModel, "google/gemini-4-argon");
	const fable = { ...anthropic, models: ["claude-haiku-5-5", "claude-fable-5-2"] };
	assert.equal(only([fable]).defaultModel, "anthropic/claude-fable-5-2");
	// With the plan, or with no key, the list is as before.
	assert.deepEqual(only([]), none);
	const account = { ...none, source: "account" as const };
	assert.equal(windlassModels(account, [anthropic]).defaultModel, none.defaultModel);
	assert.equal(windlassModels(account, [anthropic]).models.length, none.models.length + anthropic.models.length);
});

test("with one connection, repository setup runs on the agent it pays for, where that agent can run", async () => {
	const { decideRun, isRefused } = await import("../server/src/factory/decide-run.js");
	const { runAccountOf } = await import("../server/src/factory/placement.js");
	const { placeListOf } = await import("../server/src/factory/agent-models.js");
	const { availability, credentialsOf } = await import("../server/src/sandbox/availability.js");
	const { hostedCredentialsOf } = await import("../server/src/paying.js");
	const { windlassModels } = await import("../server/src/sandbox/harnesses.js");
	const { standInModels } = await import("../server/src/account-models.js");
	const { profileFor } = await import("../server/src/sandbox/profiles.js");
	const profile = { ...profileFor("e2b"), platformKeys: true as const };
	type Key = import("../server/src/contract.js").ModelProviderStatus;
	type Plan = import("../server/src/contract.js").ModelPlanStatus;
	const keyOf = (provider: Key["provider"], models: string[]): Key => ({
		provider,
		last4: "",
		addedAt: 0,
		checkedAt: 1,
		ok: true,
		models,
		windlassModels: models,
	});
	const planOf = (provider: Plan["provider"]): Plan => ({
		provider,
		account: null,
		addedAt: 0,
		checkedAt: 1,
		ok: true,
		health: "ok",
		limitedUntil: null,
		resetKnown: false,
		windows: [],
		healthAt: null,
	});
	const setup = (keys: Key[], plans: Plan[]) => {
		const paying = { keys, plans, plansAllowed: true, payWith: [], machinesOffered: false, hostedProfile: profile };
		const signedIn = plans.some(p => p.provider === "openai");
		const list = windlassModels({ ...standInModels("signed-out"), source: signedIn ? "account" : "signed-out" }, keys);
		const run = decideRun(runAccountOf({ windlass: placeListOf(list), paying }), {}, "setup");
		if (isRefused(run)) return { agent: run.agent, runs: false };
		const hosted = hostedCredentialsOf(keys, plans, true);
		const place = { kind: "hosted" as const, profile };
		const { agent } = run;
		return { agent, runs: availability({ agent, role: "setup", place, credentials: credentialsOf(hosted) }).ok };
	};
	// Windlass wherever it can be paid for.
	assert.deepEqual(setup([], [planOf("openai")]), { agent: "windlass", runs: true });
	// A key pays for Windlass with a model it lists for it (`windlassKeyModels`).
	assert.deepEqual(setup([keyOf("openai", ["gpt-5.5"])], []), { agent: "windlass", runs: true });
	// A Claude plan alone: Claude Code.
	assert.deepEqual(setup([], [planOf("anthropic")]), { agent: "claude", runs: true });
});

/**
 * The connect routes and the connect-codes actor with an in-memory stand-in for the actor client: users'
 * actors (credentials) and the requests table, each reached with the params the caller passes.
 */
function connectWorld() {
	const sql = new DatabaseSync(":memory:");
	const db = {
		async execute<Row>(query: string, ...args: unknown[]) {
			return sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
		},
	};
	// The migration runs in a transaction; one at a time here, so a plain pass-through is enough.
	const migrating = { ...db, transaction: <T>(run: (tx: typeof db) => Promise<T>) => run(db) };
	const users = new Map<string, ReturnType<typeof account>>();
	const userOf = (uid: string) => {
		if (!users.has(uid)) users.set(uid, account(uid));
		return users.get(uid)!;
	};
	/** The user actor passes its ChatGPT sign-in holder to `internalConnectPlan` (actors/user.ts); a case may give one. */
	const holders = new Map<string, ChatgptPlan>();
	const bind = <T extends object>(actions: T, context: object, chatgpt?: ChatgptPlan) =>
		new Proxy(
			{},
			{
				get:
					(_, name) =>
					(...args: unknown[]) =>
						(actions as Record<string | symbol, (...a: unknown[]) => unknown>)[name]!(
							context,
							...args,
							...(name === "internalConnectPlan" && chatgpt ? [chatgpt] : []),
						),
			},
		);
	const codes = connectCodes.config.actions!;
	/** The names an account signs in with (the identity directory's `internalLinked`): its uid at GitHub unless a case says. */
	const logins = new Map<string, LinkedLogin[]>();
	const client = {
		connectCodes: {
			getOrCreate: (key: string[], { params }: { params: unknown }) => bind(codes, { db, key, conn: { params } }),
		},
		accountIdentities: {
			getOrCreate: () => ({
				internalLinked: async (uid: string) =>
					logins.get(uid) ?? [{ provider: "github", display: uid, name: null, avatar: null }],
			}),
		},
		user: {
			get: ([uid]: string[], { params }: { params: unknown }) =>
				bind(credentials, { ...userOf(uid).context, client: () => client, conn: { params } }, holders.get(uid)),
		},
	};
	const engine = () => client as never;
	let address = 0;
	return {
		sql,
		holders,
		logins,
		db: (uid: string) => userOf(uid).context.db,
		ready: async () => {
			if (!("db" in connectCodes.config)) throw new Error("Missing connect-codes database");
			await connectCodes.config.db.onMigrate(migrating as never);
		},
		/** A user's own call to the web actions; `email` signs them in with a token that carries one. */
		as: (uid: string, email: string | null = null) =>
			({
				...userOf(uid).context,
				conn: { params: { token: issueUserToken({ uid, email, demo: false }, 0) } },
				client: () => client,
			}) as never,
		plans: (uid: string) => credentials.modelPlans(userOf(uid).context),
		/** A fresh client address per scenario, so the per-address budget is only met where a case means it. */
		address: () => `198.51.100.${++address}`,
		async post(path: string, body: unknown, from = "203.0.113.9") {
			const request = new Request(`http://platform.test${path}`, {
				method: "POST",
				headers: { "content-type": "application/json", "x-check-address": from },
				body: JSON.stringify(body),
			});
			const response = await connectResponse(request, engine);
			return { status: response.status, body: (await response.json()) as Record<string, unknown> };
		},
		close() {
			sql.close();
			for (const user of users.values()) user.sql.close();
		},
	};
}

test("a terminal connects a plan only after its user approves the code, once", async t => {
	const good = planToken(),
		refused = planToken(),
		unchecked = planToken();
	const server = createServer((req, res) => {
		const token = req.headers.authorization?.replace(/^Bearer /, "") ?? "";
		if (token === unchecked) return void res.writeHead(500).end("{}");
		if (token !== good) return void res.writeHead(401).end("{}");
		res.end(JSON.stringify({ data: [] }));
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	t.after(() => server.close());
	process.env.WLP_ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const world = connectWorld();
	t.after(() => world.close());
	await world.ready();
	const { start, poll, connect } = CONNECT_PATHS;
	const open = async (from = world.address()) => {
		const started = await world.post(start, { provider: "anthropic" }, from);
		assert.equal(started.status, 201);
		return started.body as { userCode: string; request: string; approveUrl: string; interval: number };
	};
	const state = async (request: string) => (await world.post(poll, { request })).body.state;
	const approve = (uid: string, code: string) => credentials.approvePlanConnect(world.as(uid), code, "anthropic");
	const code = (err: unknown) => (err as { code?: string }).code;

	// start answers the code to show, the page to approve it on and the terminal's secret; nothing is signed in.
	assert.equal((await world.post(start, { provider: "gemini" })).status, 400);
	const first = await open();
	assert.equal(first.approveUrl, `${config.origins[0]}/connect?code=${first.userCode}&plan=anthropic`);
	assert.equal(first.interval, 2_000);
	assert.equal(await state(first.request), "pending");
	assert.equal((await world.post(poll, { request: "nope" })).status, 400);
	assert.equal(await state(newConnectRequest().request), "expired", "an unknown request reads as expired");

	// Nothing connects while the request waits for approval, and the wait goes on.
	assert.equal((await world.post(connect, { request: first.request, token: good })).status, 404);
	assert.equal(await state(first.request), "pending");

	// The page: a malformed or wrong code is refused; a user without plans cannot approve.
	await assert.rejects(approve("plan-check-a", "not a code"), err => code(err) === "bad_input");
	await assert.rejects(approve("plan-check-a", "AAAA-AAAA"), err => code(err) === "connect_code_not_found");
	await assert.rejects(approve("plan-check-b", first.userCode), err => code(err) === "plans_off");
	assert.deepEqual((await world.post(poll, { request: first.request })).body, { state: "pending" });
	await approve("plan-check-a", first.userCode.toLowerCase().replace("-", " "));
	// The terminal hears who approved, as the platform knows them: here the name the account signs in with.
	assert.deepEqual((await world.post(poll, { request: first.request })).body, {
		state: "approved",
		approvedBy: "plan-check-a on GitHub",
	});
	// Decided once: neither the same user again nor another user can take it over.
	await assert.rejects(approve("plan-check-c", first.userCode), err => code(err) === "connect_code_not_found");
	await assert.rejects(approve("plan-check-a", first.userCode), err => code(err) === "connect_code_not_found");

	// A typo is refused before the request is taken; the real token connects the approving user's plan, once.
	const typo = await world.post(connect, { request: first.request, token: "sk-ant-oat01-short" });
	assert.deepEqual([typo.status, typo.body.code], [400, "bad_plan_token"]);
	assert.equal(await state(first.request), "approved");
	const done = await world.post(connect, { request: first.request, token: good });
	assert.deepEqual(done, { status: 200, body: { account: null } });
	assert.equal((await world.plans("plan-check-a")).plans[0]?.account, null);
	assert.deepEqual((await world.plans("plan-check-c")).plans, []);
	const again = await world.post(connect, { request: first.request, token: good });
	assert.deepEqual([again.status, again.body.code], [404, "connect_code_not_found"]);
	assert.equal(await state(first.request), "expired");
	assert.ok(!format("%o", world.sql.prepare("SELECT * FROM requests").all()).includes(good));

	// Denied: the terminal hears so and can never connect with it.
	const denied = await open();
	await credentials.denyPlanConnect(world.as("plan-check-a"), denied.userCode);
	assert.deepEqual((await world.post(poll, { request: denied.request })).body, { state: "denied" });
	assert.equal((await world.post(connect, { request: denied.request, token: good })).status, 404);

	// Refused by Anthropic: the request is spent, and the terminal starts again.
	const spent = await open();
	await approve("plan-check-a", spent.userCode);
	const no = await world.post(connect, { request: spent.request, token: refused });
	assert.deepEqual([no.status, no.body.code], [400, "plan_refused"]);
	assert.equal(await state(spent.request), "expired");

	// Anthropic could not be reached to check it: the request is kept, and the terminal may hand a token over again.
	const retried = await open();
	await approve("plan-check-a", retried.userCode);
	const unavailable = await world.post(connect, { request: retried.request, token: unchecked });
	assert.deepEqual([unavailable.status, unavailable.body.code], [503, "plan_check_unavailable"]);
	assert.deepEqual((await world.post(poll, { request: retried.request })).body, {
		state: "approved",
		approvedBy: "plan-check-a on GitHub",
	});
	assert.equal((await world.post(connect, { request: retried.request, token: good })).status, 200);
	assert.equal(await state(retried.request), "expired");

	// The approver is the email in the user's signed token where it carries one; else every name the account signs in
	// with. An account with neither approves nothing: the terminal would have nobody to name.
	const named = await open();
	await credentials.approvePlanConnect(world.as("plan-check-a", "ada@example.com"), named.userCode, "anthropic");
	assert.equal((await world.post(poll, { request: named.request })).body.approvedBy, "ada@example.com");
	const linked = await open();
	world.logins.set("plan-check-a", [
		{ provider: "github", display: "ada", name: "Ada", avatar: null },
		{ provider: "google", display: "ada@example.com", name: null, avatar: null },
		{ provider: "google", display: null, name: "Ada", avatar: null },
	]);
	await approve("plan-check-a", linked.userCode);
	assert.equal(
		(await world.post(poll, { request: linked.request })).body.approvedBy,
		"ada on GitHub, ada@example.com on Google",
	);
	const unnamed = await open();
	world.logins.set("plan-check-a", []);
	await assert.rejects(approve("plan-check-a", unnamed.userCode), err => code(err) === "approver_unnamed");
	assert.equal(await state(unnamed.request), "pending");
	world.logins.delete("plan-check-a");

	// A deployed actor's table, made before requests named their approver, gains the column on wake.
	const deployed = connectWorld();
	t.after(() => deployed.close());
	deployed.sql.exec(
		`CREATE TABLE requests (request TEXT PRIMARY KEY, user_code TEXT NOT NULL UNIQUE, provider TEXT NOT NULL,
			state TEXT NOT NULL DEFAULT 'pending', uid TEXT, expires INTEGER NOT NULL)`,
	);
	await deployed.ready();
	await deployed.ready();
	const kept = (await deployed.post(start, { provider: "anthropic" })).body as { userCode: string; request: string };
	await credentials.approvePlanConnect(deployed.as("plan-check-a"), kept.userCode, "anthropic");
	assert.equal((await deployed.post(poll, { request: kept.request })).body.approvedBy, "plan-check-a on GitHub");

	// Out of time: neither approved nor connected.
	const late = await open();
	world.sql.prepare("UPDATE requests SET expires = 1").run();
	assert.equal(await state(late.request), "expired");
	await assert.rejects(approve("plan-check-a", late.userCode), err => code(err) === "connect_code_not_found");

	// A user who keeps getting codes wrong is stopped, even with a right one afterwards.
	const guessed = await open();
	// One miss above (taking over a decided code), nine here: ten a TTL.
	for (let i = 0; i < 9; i++) await assert.rejects(approve("plan-check-c", "ZZZZ-ZZZZ"));
	await assert.rejects(approve("plan-check-c", guessed.userCode), err => code(err) === "rate_limited");
	assert.equal(await state(guessed.request), "pending");
	await approve("plan-check-a", guessed.userCode);

	// One address gets WLP_CONNECT_PER_MINUTE starts and handovers a minute; polls have their own budget.
	const busy = world.address();
	for (let i = 0; i < config.httpLimits.connect; i++) await open(busy);
	const limited = await world.post(start, { provider: "anthropic" }, busy);
	assert.equal(limited.status, 429);
	assert.equal((await world.post(poll, { request: guessed.request }, busy)).status, 200);
});

test("connect requests nobody approved last minutes, and at the bound make room for new ones", async t => {
	const { CONNECT_PENDING_TTL_MS, CONNECT_REQUEST_TTL_MS, LIVE_REQUESTS } = await import(
		"../server/src/actors/connect-codes.js"
	);
	const world = connectWorld();
	t.after(() => world.close());
	await world.ready();
	const { start, poll } = CONNECT_PATHS;
	const open = () => world.post(start, { provider: "anthropic" }, world.address());
	const state = async (request: string) => (await world.post(poll, { request })).body.state;

	// Waiting for approval, a request lasts minutes; approved, it has the longer window for the sign-in.
	const before = Date.now();
	const first = (await open()).body as { userCode: string; request: string; expiresAt: number };
	assert.ok(Math.abs(first.expiresAt - (before + CONNECT_PENDING_TTL_MS)) < 5_000);
	await credentials.approvePlanConnect(world.as("plan-check-a"), first.userCode, "anthropic");
	const [approved] = world.sql.prepare("SELECT expires FROM requests").all() as { expires: number }[];
	assert.ok(Math.abs(approved!.expires - (Date.now() + CONNECT_REQUEST_TTL_MS)) < 5_000);

	// The table full of requests nobody approved: a new one pushes out the oldest of them, never an approved one.
	const fill = world.sql.prepare(
		"INSERT INTO requests (request, user_code, provider, state, expires) VALUES (?, ?, ?, ?, ?)",
	);
	const soon = Date.now() + 60_000;
	for (let i = 1; i < LIVE_REQUESTS; i++)
		fill.run(`r${i}`, `c${i}`, "anthropic", i === 1 ? "denied" : "pending", soon + i);
	const count = () => (world.sql.prepare("SELECT count(*) AS n FROM requests").get() as { n: number }).n;
	assert.equal(count(), LIVE_REQUESTS);
	const next = await open();
	assert.equal(next.status, 201);
	assert.equal(count(), LIVE_REQUESTS);
	assert.equal(world.sql.prepare("SELECT 1 FROM requests WHERE request = 'r1'").get(), undefined, "the oldest went");
	assert.equal(await state(first.request), "approved");
	assert.equal((await open()).status, 201);
	assert.equal(world.sql.prepare("SELECT 1 FROM requests WHERE request = 'r2'").get(), undefined);

	// Only when every open request is approved is a new one refused.
	world.sql.prepare("UPDATE requests SET state = 'approved', uid = 'plan-check-a'").run();
	const full = await open();
	assert.deepEqual([full.status, full.body.code], [429, "too_many_connects"]);
});

test("a terminal connects the ChatGPT plan with the sign-in Windlass saved on its computer, for any signed-in user", async t => {
	const { SignInHolder } = await import("../server/src/signin/holder.js");
	const { checkChatgptPlan } = await import("../server/src/actors/user/signin.js");
	const { loadChatgptSignIn, writeChatgptSignIn } = await import("../server/src/credentials/plans.js");
	const catalog = createServer((req, res) => {
		if (req.headers.authorization !== "Bearer chatgpt-access-for-catalog") return void res.writeHead(401).end("{}");
		res.end(JSON.stringify({ models: [{ slug: "gpt-5.5-codex", visibility: "list" }] }));
	});
	await new Promise<void>(resolve => catalog.listen(0, "127.0.0.1", resolve));
	t.after(() => catalog.close());
	process.env.WLP_OPENAI_BASE_URL = `http://127.0.0.1:${(catalog.address() as AddressInfo).port}`;
	const world = connectWorld();
	t.after(() => world.close());
	await world.ready();
	// Each user's actor holds a real holder over its own `model_plan` row, and runs the same check after adopting.
	const holderOf = (uid: string) => {
		const db = world.db(uid);
		const holder = new SignInHolder({
			uid,
			sealer: serverSealer(),
			store: { load: () => loadChatgptSignIn(db), save: row => writeChatgptSignIn(db, row) },
			commands: {
				token: async (material: unknown) => ({
					ok: true,
					material,
					token: { accessToken: "chatgpt-access-for-catalog", expiresAt: Date.now() + 3_600_000 },
					shorter: false,
				}),
			} as never,
			log: () => {},
		});
		const ctx = { vars: { signIn: Promise.resolve(holder) }, db, key: [uid], keepAwake: <T>(p: Promise<T>) => p };
		const plan: ChatgptPlan = {
			token: async () => null,
			adopt: async material => {
				await holder.adoptMaterial(material);
				await checkChatgptPlan(ctx as never);
			},
			check: async () => {},
			forget: () => holder.logout(),
		};
		world.holders.set(uid, plan);
		return holder;
	};
	const { start, poll, connect } = CONNECT_PATHS;
	const code = (err: unknown) => (err as { code?: string }).code;
	const open = async () => {
		const started = await world.post(start, { provider: "openai" }, world.address());
		assert.equal(started.status, 201);
		return started.body as { userCode: string; request: string; approveUrl: string };
	};
	const state = async (request: string) => (await world.post(poll, { request })).body.state;
	const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } })).toString(
		"base64url",
	);
	const refresh = "chatgpt-refresh-" + hex();
	const signIn = (email: string) => ({
		files: {
			"auth.json": JSON.stringify({
				account: { sub: `sub-${email}`, email },
				accessToken: "chatgpt-access-" + hex(),
				refreshToken: refresh,
				expiresAt: Date.now() + 3_600_000,
				idToken: `h.${claims}.sig`,
			}),
			"host-id": "host-" + hex(),
		},
	});

	// plan-check-b is not in WLP_PLAN_USERS: the ChatGPT sign-in is still theirs to connect, for Windlass.
	const holderB = holderOf("plan-check-b");
	holderOf("plan-check-c");
	const first = await open();
	assert.equal(first.approveUrl, `${config.origins[0]}/connect?code=${first.userCode}&plan=openai`);
	// A page that names another plan approves nothing.
	await assert.rejects(
		credentials.approvePlanConnect(world.as("plan-check-a"), first.userCode, "anthropic"),
		err => code(err) === "connect_code_not_found",
	);
	assert.equal(await state(first.request), "pending");
	await credentials.approvePlanConnect(world.as("plan-check-b"), first.userCode, "openai");
	assert.equal(await state(first.request), "approved");

	// Not a finished sign-in, an unknown file, too large, or a Claude token: refused before the request is taken.
	const good = signIn("b@example.com");
	for (const bad of [
		{ signIn: { files: { "auth.json": "{}" } } },
		{ signIn: { files: { "host-id": "h" } } },
		{ signIn: { files: { ...good.files, "auth-pending.json": "{}" } } },
		{ signIn: { files: { ...good.files, "host-id": "x".repeat(64 * 1024 + 1) } } },
		{ signIn: "auth.json" },
	]) {
		const refused = await world.post(connect, { request: first.request, ...bad });
		assert.deepEqual([refused.status, refused.body.code], [400, "bad_sign_in"], JSON.stringify(bad).slice(0, 80));
	}
	const huge = await world.post(connect, {
		request: first.request,
		signIn: { files: { "auth.json": "x".repeat(300 * 1024) } },
	});
	assert.equal(huge.status, 413);
	assert.equal(await state(first.request), "approved");

	// The sign-in connects the approving user's ChatGPT plan through their holder, once: a new generation, its label read.
	const done = await world.post(connect, { request: first.request, ...{ signIn: good } });
	assert.deepEqual(done, { status: 200, body: { account: "b@example.com · Plus" } });
	const [plan] = (await world.plans("plan-check-b")).plans;
	assert.deepEqual([plan?.provider, plan?.account, plan?.models], ["openai", "b@example.com · Plus", undefined]);
	const stored = await loadChatgptSignIn(world.db("plan-check-b"));
	assert.ok(stored?.sealed && stored.generation, "stored by the holder under a generation");
	assert.ok(
		!stored.sealed.includes(refresh) &&
			!format("%o", world.sql.prepare("SELECT * FROM requests").all()).includes(refresh),
	);
	assert.equal((await holderB.status())?.email, "b@example.com");
	assert.deepEqual((await world.plans("plan-check-c")).plans, [], "only the approving user gets it");
	const again = await world.post(connect, { request: first.request, signIn: good });
	assert.deepEqual([again.status, again.body.code], [404, "connect_code_not_found"]);

	// Connecting again replaces it with a new generation; a plan user's catalog is read with its access token.
	holderOf("plan-check-a");
	const second = await open();
	await credentials.approvePlanConnect(world.as("plan-check-a"), second.userCode, "openai");
	assert.equal((await world.post(connect, { request: second.request, signIn: signIn("a@example.com") })).status, 200);
	const planA = (await world.plans("plan-check-a")).plans.find(p => p.provider === "openai");
	assert.deepEqual([planA?.account, planA?.models], ["a@example.com · Plus", ["gpt-5.5-codex"]]);

	// A Claude token for a ChatGPT request is refused before the request is taken: the sign-in can still follow.
	const third = await open();
	await credentials.approvePlanConnect(world.as("plan-check-a"), third.userCode, "openai");
	const crossed = await world.post(connect, { request: third.request, token: planToken() });
	assert.deepEqual([crossed.status, crossed.body.code], [400, "bad_plan_token"]);
	assert.equal(await state(third.request), "approved");
	assert.equal((await world.post(connect, { request: third.request, signIn: signIn("a@example.com") })).status, 200);

	// In transit the sign-in is sealed to its user and request: another user's actor cannot open it.
	const digest = connectCodeDigest.ofRequest(newConnectRequest().request)!;
	const sealed = serverSealer().seal(
		"transit",
		connectTransitSubject("plan-check-b", "openai", digest),
		JSON.stringify(good),
	);
	assert.ok(!sealed.includes(refresh));
	const c = account("plan-check-c");
	t.after(() => c.sql.close());
	await assert.rejects(
		credentials.internalConnectPlan(c.route, "openai", digest, sealed, world.holders.get("plan-check-c")),
	);
	assert.deepEqual(await loadChatgptSignIn(c.context.db), null);
});

test("a ChatGPT plan is the sign-in: generation kept across refreshes, the current access token per request, behind WLP_PLAN_USERS", async t => {
	const { writeChatgptSignIn, loadChatgptSignIn, saveChatgptCheck } = await import(
		"../server/src/credentials/plans.js"
	);
	const a = account("plan-check-a"),
		off = account("plan-check-off");
	t.after(() => {
		a.sql.close();
		off.sql.close();
	});
	await writeChatgptSignIn(a.context.db, { sealed: "sealed-1", generation: "g1", shortNoted: false });
	const [first] = (await credentials.modelPlans(a.context)).plans;
	assert.deepEqual(
		{ provider: first?.provider, ok: first?.ok, account: first?.account },
		{
			provider: "openai",
			ok: true,
			account: null,
		},
	);
	await saveChatgptCheck(a.context.db, "g1", { account: "a@b.com · Plus", models: ["gpt-5.5-codex"] });
	// A refresh writes a new sealed sign-in at the same generation: what was learned stays.
	await writeChatgptSignIn(a.context.db, { sealed: "sealed-2", generation: "g1", shortNoted: true });
	const ref = { provider: "openai" as const, plan: true as const };
	assert.equal(await credentials.internalCredentialGeneration(a.relay, ref), "g1");
	const [refreshed] = (await credentials.modelPlans(a.context)).plans;
	assert.deepEqual(
		{ account: refreshed?.account, models: refreshed?.models },
		{
			account: "a@b.com · Plus",
			models: ["gpt-5.5-codex"],
		},
	);
	assert.deepEqual(await loadChatgptSignIn(a.context.db), { sealed: "sealed-2", generation: "g1", shortNoted: true });

	// The relay's request gets the holder's current access token, sealed for it, with its expiry.
	let access = "chatgpt-access-one-" + hex();
	const expiresAt = Date.now() + 40 * 60_000;
	const holder = {
		token: async () => ({ secret: access, generation: "g1", expiresAt }),
		adopt: async () => {},
		check: async () => {},
		forget: async () => {},
	};
	const nonce = hex();
	const sealed = (await credentials.internalCredential(a.relay, ref, nonce, holder))!;
	assert.ok(!sealed.includes(access));
	assert.deepEqual(openCredentialTransit("plan-check-a", ref, nonce, sealed), {
		secret: access,
		generation: "g1",
		expiresAt,
	});
	access = "chatgpt-access-two-" + hex();
	const next = hex();
	const again = (await credentials.internalCredential(a.relay, ref, next, holder))!;
	assert.equal(openCredentialTransit("plan-check-a", ref, next, again).secret, access, "the refreshed token next");

	// Another connection is another generation: the old one's learned facts go.
	await writeChatgptSignIn(a.context.db, { sealed: "sealed-3", generation: "g2", shortNoted: false });
	const [reconnected] = (await credentials.modelPlans(a.context)).plans;
	assert.deepEqual(
		{ account: reconnected?.account, models: reconnected?.models },
		{ account: null, models: undefined },
	);
	assert.equal(await credentials.internalCredentialGeneration(a.relay, ref), "g2");
	// Removing it is forgetting the sign-in; no sign-in is no plan.
	let forgot = 0;
	await credentials.removeModelPlan(a.context, "openai", { ...holder, forget: async () => void forgot++ });
	assert.equal(forgot, 1);
	await writeChatgptSignIn(a.context.db, { sealed: null, generation: "g3", shortNoted: false });
	assert.deepEqual((await credentials.modelPlans(a.context)).plans, []);

	// Off for an account: Windlass keeps its sign-in, but no turn pays with it as a plan.
	await writeChatgptSignIn(off.context.db, { sealed: "sealed-off", generation: "g1", shortNoted: false });
	assert.equal(await credentials.internalCredentialGeneration(off.relay, ref), null);
	assert.equal(await credentials.internalCredential(off.relay, ref, hex(), holder), null);
	// On the user's own machine the ChatGPT plan still pays: its requests leave from there (`planAllowed`).
	assert.equal(await credentials.internalCredentialGeneration(off.relay, ref, true), "g1");
	const onMachine = (await credentials.internalCredential(off.relay, ref, hex(), holder, true))!;
	assert.ok(onMachine && !onMachine.includes(access));
	// A Claude plan does not: the kill switch holds it on machines too (the machine's own Claude login is the fallback).
	assert.equal(
		await credentials.internalCredentialGeneration(off.relay, { provider: "anthropic", plan: true }, true),
		null,
	);
	assert.deepEqual(await loadChatgptSignIn(off.context.db), {
		sealed: "sealed-off",
		generation: "g1",
		shortNoted: false,
	});
});

test("Windlass's turn pays as Pay with decides, hosted behind WLP_PLAN_USERS and on a machine; a run decided for the key takes its key", async t => {
	const { turnCredential } = await import("../server/src/actors/agent-session.js");
	const { writeChatgptSignIn } = await import("../server/src/credentials/plans.js");
	const { readPaying } = await import("../server/src/credentials/index.js");
	const { windlassCredentials, windlassRefusal } = await import("../server/src/sandbox/availability.js");
	const { providerOf } = await import("../server/src/sandbox/harnesses.js");
	const { PAY_WITH_TABLE, savePayWith } = await import("../server/src/pay-with.js");
	const { PAY_ONCE_TABLE, turnPayer } = await import("../server/src/actors/user-payer.js");
	const a = account("plan-check-a"),
		off = account("plan-check-off");
	// A deployment with machines: a refusal offers one where the plan pays only there.
	const machines = config.machines;
	(config as { machines: unknown }).machines = {};
	t.after(() => {
		(config as { machines: unknown }).machines = machines;
		a.sql.close();
		off.sql.close();
	});
	for (const { sql } of [a, off]) {
		sql.exec(PAY_WITH_TABLE);
		sql.exec(PAY_ONCE_TABLE);
		sql
			.prepare(
				`INSERT INTO model_provider(provider, sealed, generation, last4, added_at, checked_at, check_ok, models)
				VALUES ('openai', 'x', 'key-g', 'abcd', 1, 1, 1, '["gpt-5.5"]')`,
			)
			.run();
	}
	const asked: unknown[] = [];
	type Extra = { place?: { kind: string; machineId?: string }; origin?: { kind: string }; [key: string]: unknown };
	/** The session's resolver over this account's real credential actions and turn payer, as the user actor serves them. */
	const resolver = (who: ReturnType<typeof account>, uid: string) => {
		return (model: string, extra: Extra = {}, pinned?: object, keyOnce?: boolean) => {
			const place = extra.place ?? { kind: "hosted" };
			const session = {
				id: "s1",
				harness: "windlass",
				model,
				place,
				status: "idle",
				...(extra.payer !== undefined && { payer: extra.payer }),
				...(extra.origin?.kind === "item" && { item: { id: "i1" } }),
			};
			const c = {
				key: [uid],
				db: who.context.db,
				vars: { sessions: new Map([["s1", session]]), items: { items: new Map([["i1", { origin: null }]]) } },
			};
			const actor = {
				internalCredentialGeneration: (ref: unknown, onMachine?: boolean) =>
					credentials.internalCredentialGeneration(who.relay, ref, onMachine),
				internalTurnPayer: async (input: {
					sessionId: string;
					model: string;
					keyOnce?: boolean;
					machine?: boolean;
				}) => {
					asked.push(input);
					return turnPayer(c as never, input.sessionId, input.model, input.keyOnce === true, input.machine === true);
				},
			};
			const ctx = { client: () => ({ user: { get: () => actor } }), vars: {} };
			return turnCredential(
				ctx as never,
				{ place: { kind: "hosted" }, uid, sessionId: "s1", harness: "windlass", ...extra } as never,
				undefined,
				model,
				undefined,
				pinned as never,
				keyOnce,
				// A key's reference comes straight from its row: compared as a plain object.
			).then(paid => ({ ...paid, ...(paid.key && { key: { ...paid.key } }) }));
		};
	};
	const refused = (sentence: string) => (error: Error & { code?: string }) => {
		assert.equal(error.message, sentence);
		assert.equal(error.code, "harness_signed_out");
		return true;
	};
	const turn = resolver(a, "plan-check-a");
	const byKey = { model: "openai/gpt-5.5", key: { provider: "openai", generation: "key-g" } };
	// No plan connected and no choice saved: a plan model is refused in the launch check's sentence, and the key is
	// not charged by itself (pay-with.ts `keyStandsIn`); "use my key" doesn't either: no plan is at its limit.
	const noPlan = refused(
		"Nothing connected can pay for gpt-5.5 with Windlass. Connect your ChatGPT plan on Connections, or choose a model of one of your keys.",
	);
	await assert.rejects(turn("gpt-5.5"), noPlan, "no plan connected");
	await assert.rejects(turn("gpt-5.5", {}, undefined, true), noPlan, "no plan connected, the key chosen");
	await assert.rejects(
		resolver(off, "plan-check-off")("gpt-5.5", {}, undefined, true),
		refused(
			"Nothing connected can pay for gpt-5.5 with Windlass. Choose a model of one of your keys, or connect your ChatGPT plan and run Windlass on your own machine.",
		),
		"plans off",
	);
	await writeChatgptSignIn(a.context.db, { sealed: "sealed-1", generation: "g1", shortNoted: false });
	const plan = { provider: "openai", plan: true, generation: "g1" };
	assert.deepEqual(await turn("gpt-5.5"), { model: "gpt-5.5", key: plan });
	assert.deepEqual(await turn("gpt-6"), { model: "gpt-6", key: plan });
	// A run decided for the key (its payer) is the key's though the plan is connected; the spelling alone says nothing.
	const keyRun = { payer: "key openai" };
	assert.deepEqual(await turn("openai/gpt-5.5", keyRun), byKey);
	// The ChatGPT plan limited: Pay with's "When limited" holds. A person is asked; "use my key" runs this turn on the
	// OpenAI key's version of the model; an item waits for the reset.
	const until = Date.now() + 3600_000;
	a.sql
		.prepare("UPDATE model_plan SET health = ? WHERE provider = 'openai'")
		.run(JSON.stringify({ health: "limited", limitedUntil: until, resetKnown: true }));
	await assert.rejects(turn("gpt-5.5"), (error: Error & { code?: string }) => error.code === "plan_ask");
	assert.deepEqual(await turn("gpt-5.5", {}, undefined, true), byKey);
	assert.deepEqual(asked.at(-1), { sessionId: "s1", model: "gpt-5.5", keyOnce: true });
	const { PlanWaitError } = await import("../server/src/actors/agent-session/common.js");
	await assert.rejects(
		turn("gpt-5.5", { origin: { kind: "item" } }),
		(error: Error) => error instanceof PlanWaitError && error.retryAt === until && error.plan === "openai",
	);
	// The saved choice decides: "Key only" pays with the key though the plan could, "Plan only" never with the key.
	await savePayWith(a.context.db, { harness: "windlass", payWith: "key", whenLimited: null });
	assert.deepEqual(await turn("gpt-5.5"), byKey);
	await savePayWith(a.context.db, { harness: "windlass", payWith: "plan", whenLimited: null });
	await assert.rejects(turn("gpt-5.5"), (error: Error & { code?: string }) => error.code === "plan_limited");
	await savePayWith(a.context.db, { harness: "windlass", payWith: "plan-then-key", whenLimited: null });
	a.sql.exec("UPDATE model_plan SET health = NULL");
	// A turn paused before this pinned nothing: it pins the plan when it resumes.
	assert.deepEqual(await turn("gpt-5.5", {}, { model: "gpt-5.5" }), { model: "gpt-5.5", key: plan });
	assert.deepEqual(await turn("gpt-5.5", {}, { model: "gpt-5.5", key: plan }), { model: "gpt-5.5", key: plan });
	// A demo calls no model and an environment build runs no agent. On a machine Pay with decides as hosted: the plan
	// pays, with no login of its own on the machine (the plan relay there is handed the token).
	assert.deepEqual(await turn("gpt-5.5", { demo: true }), { model: "gpt-5.5" });
	assert.deepEqual(await turn("gpt-5.5", { environmentBuild: true }), { model: "gpt-5.5" });
	const desk = { place: { kind: "machine", machineId: "desk" } };
	assert.deepEqual(await turn("gpt-5.5", desk), { model: "gpt-5.5", key: plan });
	assert.deepEqual(asked.at(-1), { sessionId: "s1", model: "gpt-5.5", keyOnce: undefined, machine: true });
	await savePayWith(a.context.db, { harness: "windlass", payWith: "key", whenLimited: null });
	assert.deepEqual(await turn("gpt-5.5", desk), byKey);
	await savePayWith(a.context.db, { harness: "windlass", payWith: "plan-then-key", whenLimited: null });
	// A plan that stopped working pays for nothing, on a machine as on Hosted. With no choice saved the turn is
	// refused with the reconnect sentence, and so with "Plan first, then key" saved alone (SPEC decision A: the key pays
	// for a stopped plan only when "If the plan stops, let my key pay" is ticked); with the box ticked, the key pays.
	a.sql.prepare("UPDATE model_plan SET health = ?").run(JSON.stringify({ health: "invalid" }));
	a.sql.exec("DELETE FROM pay_with");
	const stopped = refused(
		"Your ChatGPT plan stopped working: the provider refused it twice in a row. Reconnect it on Connections, or choose a model of one of your keys.",
	);
	await assert.rejects(turn("gpt-5.5", desk), stopped);
	await assert.rejects(turn("gpt-5.5"), stopped);
	await savePayWith(a.context.db, { harness: "windlass", payWith: "plan-then-key", whenLimited: null });
	await assert.rejects(turn("gpt-5.5"), stopped);
	await savePayWith(a.context.db, {
		harness: "windlass",
		payWith: "plan-then-key",
		whenLimited: null,
		keyIfStopped: true,
	});
	assert.deepEqual(await turn("gpt-5.5", desk), byKey);
	assert.deepEqual(await turn("gpt-5.5"), byKey);
	a.sql.exec("DELETE FROM pay_with");
	a.sql.exec("UPDATE model_plan SET health = NULL");
	await writeChatgptSignIn(a.context.db, { sealed: "sealed-2", generation: "g2", shortNoted: false });
	await assert.rejects(
		turn("gpt-5.5", {}, { model: "gpt-5.5", key: plan }),
		/The plan for this turn changed or was removed/,
	);

	// Off for an account that never connected the plan: it hears what pays for the model, as at launch, not that a plan is
	// off, and is not offered a plan it may not use here.
	const offTurn = resolver(off, "plan-check-off");
	await assert.rejects(
		offTurn("gpt-5.5"),
		refused(
			"Nothing connected can pay for gpt-5.5 with Windlass. Choose a model of one of your keys, or connect your ChatGPT plan and run Windlass on your own machine.",
		),
	);
	// Off for an account: its sign-in is still there, but no hosted Windlass turn pays with it; its key still does.
	await writeChatgptSignIn(off.context.db, { sealed: "sealed-off", generation: "g1", shortNoted: false });
	// It hears what the launch check says to the same account: the plan is off here, and its key's models would do.
	const planOff = refused(
		"Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or choose a model of one of your keys.",
	);
	await assert.rejects(offTurn("gpt-5.5"), planOff);
	await assert.rejects(offTurn("gpt-5.5", {}, { model: "gpt-5.5" }), planOff);
	// The turn's sentence is the launch check's, from the same rows.
	await assert.rejects(
		offTurn("gpt-5.5"),
		refused(
			windlassRefusal(windlassCredentials(await readPaying(off.context.db, "plan-check-off"), false, true), "gpt-5.5")!,
		),
	);
	// Launched on Hosted with no model named, it runs its key's model: there the sign-in counts as signed out, so the
	// account's default is the key's (`modelsOf` with the place), and what launch judges, for the key, is what runs.
	const { modelsOf } = await import("../server/src/actors/user/signin.js");
	off.sql
		.prepare("UPDATE model_provider SET checked_at = 2, models = ?, windlass_models = ? WHERE provider = 'openai'")
		.run(JSON.stringify(["gpt-5.5"]), JSON.stringify(["gpt-5.5"]));
	const onHosted = await modelsOf({ ...off.context, key: ["plan-check-off"] } as never, false, { onMachine: false });
	assert.equal(providerOf(onHosted.defaultModel), "openai", onHosted.defaultModel);
	assert.equal(
		windlassRefusal(
			windlassCredentials(await readPaying(off.context.db, "plan-check-off"), false, true, "key"),
			onHosted.defaultModel,
		),
		null,
	);
	assert.deepEqual(await offTurn("openai/gpt-5.5", keyRun), byKey);
	// A machine pays with the ChatGPT plan whatever WLP_PLAN_USERS says: it pays from there.
	const offPlan = { provider: "openai", plan: true, generation: "g1" };
	assert.deepEqual(await offTurn("gpt-5.5", desk), { model: "gpt-5.5", key: offPlan });
	assert.deepEqual(await offTurn("gpt-5.5", desk, { model: "gpt-5.5", key: offPlan }), {
		model: "gpt-5.5",
		key: offPlan,
	});
	assert.deepEqual(await offTurn("openai/gpt-5.5", { ...desk, ...keyRun }), byKey);
});

test("launch and the turn read one predicate for the ChatGPT plan: connected and its last check passed", async t => {
	const { writeChatgptSignIn, planGeneration, usablePlan } = await import("../server/src/credentials/plans.js");
	const { chatgptSignIn } = await import("../server/src/credentials/index.js");
	const a = account("plan-check-a");
	t.after(() => a.sql.close());
	const launch = async () => (await chatgptSignIn(a.context.db, "plan-check-a")).connected;
	const turn = async () => (await planGeneration(a.context.db, "plan-check-a", "openai")) !== null;
	// Nothing connected: neither pays.
	assert.deepEqual([await launch(), await turn()], [false, false]);
	// Just connected, before any later check: written usable, so both pay at once.
	await writeChatgptSignIn(a.context.db, { sealed: "sealed-a", generation: "g1", shortNoted: false });
	assert.deepEqual([await launch(), await turn()], [true, true]);
	assert.ok(await usablePlan(a.context.db, "plan-check-a", "openai"));
	// A plan whose check did not pass pays for neither.
	a.sql.exec("UPDATE model_plan SET check_ok = 0 WHERE provider = 'openai'");
	assert.deepEqual([await launch(), await turn()], [false, false]);
});

test("the ChatGPT sign-in's old table is copied into the plan once, keeping its generation", async t => {
	const { moveSignInToPlan, loadChatgptSignIn } = await import("../server/src/credentials/plans.js");
	const a = account("plan-check-a");
	t.after(() => a.sql.close());
	a.sql.exec(`CREATE TABLE signin (id INTEGER PRIMARY KEY CHECK (id = 1), sealed TEXT, generation INTEGER NOT NULL,
		short_noted INTEGER NOT NULL, updated_at INTEGER NOT NULL); INSERT INTO signin VALUES (1, 'wlps1.legacy', 4, 1, 5)`);
	await moveSignInToPlan(a.context.db);
	assert.deepEqual(await loadChatgptSignIn(a.context.db), {
		sealed: "wlps1.legacy",
		generation: "4",
		shortNoted: true,
	});
	const [plan] = (await credentials.modelPlans(a.context)).plans;
	assert.deepEqual(
		{ provider: plan?.provider, ok: plan?.ok, addedAt: plan?.addedAt },
		{ provider: "openai", ok: true, addedAt: 5 },
	);
	assert.equal(a.sql.prepare("SELECT name FROM sqlite_master WHERE name = 'signin'").all().length, 0);
	await moveSignInToPlan(a.context.db);
	assert.equal((await credentials.modelPlans(a.context)).plans.length, 1, "a second start finds nothing to copy");
	// A signed-out row is not a plan.
	const b = account("plan-check-c");
	t.after(() => b.sql.close());
	b.sql.exec(`CREATE TABLE signin (id INTEGER PRIMARY KEY, sealed TEXT, generation INTEGER NOT NULL,
		short_noted INTEGER NOT NULL, updated_at INTEGER NOT NULL); INSERT INTO signin VALUES (1, NULL, 2, 0, 5)`);
	await moveSignInToPlan(b.context.db);
	assert.deepEqual((await credentials.modelPlans(b.context)).plans, []);
});

test("a plan's models: ChatGPT's listed catalog, a Claude plan's from its agent at the current generation", async t => {
	const { chatgptCatalogModels, recordAgentModels, writeChatgptSignIn } = await import(
		"../server/src/credentials/plans.js"
	);
	const token = "chatgpt-access-" + "Zx9Qw".repeat(8);
	assert.deepEqual(
		chatgptCatalogModels(
			{
				models: [
					{ slug: "gpt-5.5-codex", visibility: "list", display_name: "GPT-5.5 Codex" },
					{ slug: "gpt-5.5-internal", visibility: "hide" },
					{ slug: "bad slug", visibility: "list" },
					{ slug: "x-Zx9Qw-y", visibility: "list" },
					{ slug: 7, visibility: "list" },
					{ slug: "gpt-5.5-mini", visibility: "list" },
				],
			},
			token,
		),
		["gpt-5.5-codex", "gpt-5.5-mini"],
	);
	assert.deepEqual(chatgptCatalogModels({ data: [{ id: "gpt-5.5" }] }, token), []);
	assert.equal(
		chatgptCatalogModels(
			{ models: Array.from({ length: 50 }, (_, i) => ({ slug: `m-${i}`, visibility: "list" })) },
			token,
		).length,
		32,
	);

	const a = account("plan-check-a");
	t.after(() => a.sql.close());
	a.sql
		.prepare(
			"INSERT INTO model_plan (provider, sealed, generation, account, added_at, checked_at, check_ok) VALUES ('anthropic', 's', 'g1', 'x', 0, 0, 1)",
		)
		.run();
	assert.equal(
		await recordAgentModels(a.context.db, "anthropic", "g0", ["opus"]),
		false,
		"a turn of an older connection",
	);
	assert.equal(await recordAgentModels(a.context.db, "anthropic", "g1", ["default", "opus", "sonnet", "no way"]), true);
	const claude = (await credentials.modelPlans(a.context)).plans.find(p => p.provider === "anthropic");
	assert.deepEqual(claude?.models, ["opus", "sonnet"]);
	await writeChatgptSignIn(a.context.db, { sealed: "s", generation: "g1", shortNoted: false });
	assert.equal(
		await recordAgentModels(a.context.db, "openai", "g1", ["gpt-x"]),
		false,
		"ChatGPT's come from its catalog",
	);
	// Only a turn's own plan reaches the actor's action, and only as the relay's caller.
	await assert.rejects(
		credentials.internalPlanModels(a.context, { provider: "anthropic", plan: true, generation: "g1" }, ["x"]),
		/internal/,
	);
	assert.equal(
		await credentials.internalPlanModels(a.relay, { provider: "anthropic", generation: "g1" }, ["x"]),
		false,
	);
});

test("plan names come from the account, and an unknown one is shown as it came", async () => {
	const { chatgptPlanLabel, accountLabel } = await import("../server/src/credentials/plan-labels.js");
	assert.equal(chatgptPlanLabel("plus"), "Plus");
	assert.equal(chatgptPlanLabel("pro"), "Pro");
	assert.equal(chatgptPlanLabel("go"), "Go");
	assert.equal(chatgptPlanLabel("team"), "Business");
	assert.equal(chatgptPlanLabel("edu_plus"), "Edu");
	assert.equal(chatgptPlanLabel("enterprise_cbp_usage_based"), "Enterprise");
	assert.equal(chatgptPlanLabel("unknown"), null);
	assert.equal(chatgptPlanLabel("super_duper"), "Super Duper");
	assert.equal(accountLabel("a@b.com", "Plus"), "a@b.com · Plus");
	assert.equal(accountLabel(null, null), null);

	const { accountOf } = await import("../server/src/signin/material.js");
	const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_plan_type: "plus" } })).toString(
		"base64url",
	);
	const auth = (idToken: unknown) => ({
		files: { "auth.json": JSON.stringify({ account: { sub: "s", email: "a@b.com" }, expiresAt: 1, idToken }) },
	});
	assert.equal(accountOf(auth(`h.${claims}.sig`))?.planType, "plus");
	assert.equal(accountOf(auth("not-a-jwt"))?.planType, null);
	assert.equal(accountOf(auth(undefined))?.sub, "s");
});

// Plan health (credentials/plan-health.ts): what the relays see of a plan's answers, kept on its row.
const health = await import("../server/src/credentials/plan-health.js");
const plans = await import("../server/src/credentials/plans.js");
const accounts = await import("../server/src/actors/provider-accounts.js");

function connectedPlan(sql: DatabaseSync, provider: "anthropic" | "openai", generation: string) {
	sql
		.prepare(
			"INSERT OR REPLACE INTO model_plan (provider, sealed, generation, account, added_at, checked_at, check_ok) VALUES (?, 'x', ?, NULL, 1, 1, 1)",
		)
		.run(provider, generation);
}

test("plan health: Anthropic's unified limit headers give the windows, a rejection with its reset, a 200 lifts it", () => {
	const at = Date.UTC(2026, 10, 27, 12);
	const reset5h = Math.floor(at / 1000) + 2 * 3600;
	const reset7d = Math.floor(at / 1000) + 3 * 86400;
	const headers = {
		"anthropic-ratelimit-unified-status": "allowed_warning",
		"anthropic-ratelimit-unified-5h-utilization": "0.42",
		"anthropic-ratelimit-unified-5h-reset": String(reset5h),
		"anthropic-ratelimit-unified-5h-status": "allowed",
		"anthropic-ratelimit-unified-7d-utilization": "0.9",
		"anthropic-ratelimit-unified-7d-reset": String(reset7d),
		"anthropic-ratelimit-unified-7d-status": "allowed_warning",
	};
	const ok = health.planReading("anthropic", { status: 200, headers }, at);
	assert.equal(ok.status, "ok");
	assert.deepEqual(
		ok.windows.map(w => [w.kind, Math.round(w.usedPct!), w.resetsAt]),
		[
			["5h", 42, reset5h * 1000],
			["7d", 90, reset7d * 1000],
		],
	);
	const limited = health.planReading(
		"anthropic",
		{
			status: 429,
			headers: {
				...headers,
				"anthropic-ratelimit-unified-status": "rejected",
				"anthropic-ratelimit-unified-5h-status": "rejected",
				"anthropic-ratelimit-unified-5h-utilization": "1",
			},
		},
		at,
	);
	assert.deepEqual([limited.status, limited.resetsAt], ["limited", reset5h * 1000]);
	const state = health.nextHealth(health.HEALTHY, limited);
	assert.deepEqual([state.health, state.limitedUntil, state.resetKnown], ["limited", reset5h * 1000, true]);
	assert.equal(health.healthAt(state, at + 60_000), "limited");
	assert.equal(health.healthAt(state, reset5h * 1000), "ok", "past its reset it is tried again");
	assert.equal(health.nextHealth(state, { ...ok, at: at + 1000 }).health, "ok", "the provider took a request");
	// A burst the agent retries itself is not the plan's limit.
	const burst = health.planReading("anthropic", { status: 429, headers: { "retry-after": "5" } }, at);
	assert.equal(burst.status, "other");
	assert.equal(health.nextHealth(health.HEALTHY, burst).health, "ok");
});

test("plan health: ChatGPT's sharing limit names no reset, so the plan is probed after a growing backoff", () => {
	const at = Date.UTC(2026, 10, 27, 12);
	const seen = { status: 429, headers: {}, code: "subscription_sharing_usage_limit_exceeded", resetsAt: null };
	const first = health.nextHealth(health.HEALTHY, health.planReading("openai", seen, at));
	assert.deepEqual([first.health, first.resetKnown, first.limitedUntil], ["limited", false, at + 15 * 60_000]);
	// Another refusal while it waits is the same limit; one after the probe time doubles the wait.
	const again = health.nextHealth(first, health.planReading("openai", seen, at + 60_000));
	assert.equal(again.limitedUntil, first.limitedUntil);
	const probed = health.nextHealth(again, health.planReading("openai", seen, at + 16 * 60_000));
	assert.equal(probed.limitedUntil, at + 16 * 60_000 + 30 * 60_000);
	// The usage limit's own reset, and Codex's window headers.
	const reset = at + 3600_000;
	const named = health.planReading(
		"openai",
		{ status: 429, headers: {}, code: "usage_limit_reached", resetsAt: reset },
		at,
	);
	assert.deepEqual([named.status, named.resetsAt], ["limited", reset]);
	const windows = health.planReading(
		"openai",
		{
			status: 200,
			headers: {
				"x-codex-primary-used-percent": "37",
				"x-codex-primary-window-minutes": "300",
				"x-codex-primary-reset-at": String(Math.floor(reset / 1000)),
				"x-codex-secondary-used-percent": "12",
				"x-codex-secondary-window-minutes": "10080",
			},
		},
		at,
	).windows;
	assert.deepEqual(
		windows.map(w => [w.kind, w.usedPct]),
		[
			["5h", 37],
			["7d", 12],
		],
	);
});

test("plan health: Codex's window minutes name the window", () => {
	const at = Date.UTC(2026, 10, 27, 12);
	const read = (headers: Record<string, string>) => health.planReading("openai", { status: 200, headers }, at).windows;
	// A plan with no 5-hour limit reports its weekly window as the primary one; a window of another length is "other".
	const weekly = read({ "x-codex-primary-used-percent": "4", "x-codex-primary-window-minutes": "10080" });
	const other = read({ "x-codex-primary-used-percent": "4", "x-codex-primary-window-minutes": "1440" });
	assert.deepEqual(
		[...weekly, ...other].map(w => w.kind),
		["7d", "other"],
	);
	// Without window minutes, primary is taken as the 5-hour window and secondary as the week.
	assert.deepEqual(
		read({ "x-codex-primary-used-percent": "1", "x-codex-secondary-used-percent": "2" }).map(w => w.kind),
		["5h", "7d"],
	);
});

test("plan health: two provider 401s in a row make a plan invalid; one, then a success, does not", () => {
	const at = 1_000_000;
	const unauthorized = (when: number) => health.planReading("anthropic", { status: 401, headers: {} }, when);
	const once = health.nextHealth(health.HEALTHY, unauthorized(at));
	assert.deepEqual([once.health, once.authFailures], ["ok", 1]);
	const recovered = health.nextHealth(once, health.planReading("anthropic", { status: 200, headers: {} }, at + 1));
	assert.equal(health.nextHealth(recovered, unauthorized(at + 2)).health, "ok");
	assert.equal(health.nextHealth(once, unauthorized(at + 1)).health, "invalid");
	assert.equal(health.relaySeenOf({ status: 401, headers: { "x-a": "b" }, code: "x".repeat(200) })?.code, null);
	assert.equal(health.relaySeenOf({ status: "401", headers: {} }), null);
});

test("plan health is kept on the plan's row per generation, and a plan's limit is its own account apart from the key's", async () => {
	const { sql, context } = account("plan-check-a");
	sql.exec(accounts.PROVIDER_TABLE);
	connectedPlan(sql, "anthropic", "g1");
	const at = Date.now();
	const reset = at + 3600_000;
	const rejected = {
		status: 429,
		headers: {
			"anthropic-ratelimit-unified-status": "rejected",
			"anthropic-ratelimit-unified-reset": String(Math.floor(reset / 1000)),
		},
	};
	assert.equal(
		await plans.observePlan(context.db, "anthropic", "g0", health.planReading("anthropic", rejected, at)),
		null,
		"an older connection's answer is not this one's",
	);
	const status = await plans.observePlan(context.db, "anthropic", "g1", health.planReading("anthropic", rejected, at));
	assert.equal(status?.health, "limited");
	assert.equal(status?.limitedUntil, Math.floor(reset / 1000) * 1000);
	const listed = await accounts.providerAccounts(context.db, at);
	const plan = listed.get("plan/anthropic")?.[0];
	assert.equal(plan?.state, "limited");
	// Joined so the secret scan does not read the account key name as a credential.
	assert.equal(plan?.key, ["plan", "anthropic", "g1"].join("/"));
	assert.equal(listed.get("settings/anthropic"), undefined, "the key of the same provider is not limited by it");
	assert.equal(
		accounts.accountFor(listed, { place: "hosted", harness: "claude", provider: "anthropic" }),
		undefined,
		"a key-paid turn does not wait on the plan",
	);
	assert.equal(
		accounts.accountFor(listed, { place: "hosted", harness: "claude", provider: "anthropic", plan: true })?.state,
		"limited",
	);
	// A turn's own refusal of a plan-paid request lands on the plan, not in the keys' usage table.
	await accounts.recordProviderUsage(
		context.db as never,
		{ place: "hosted", harness: "claude", provider: "anthropic", plan: true },
		"g1",
		{ kind: "success", at: at + 1000, startedAt: at + 500 },
	);
	assert.equal((await plans.planStatuses(context.db))[0]?.health, "ok");
	assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM provider_usage").get()?.n, 0);
	// Connecting the plan again starts it healthy.
	await plans.writeChatgptSignIn(context.db, { sealed: "s", generation: "o1", shortNoted: false });
	assert.equal((await plans.planStatuses(context.db)).find(p => p.provider === "openai")?.health, "ok");
});

test("Windlass's ChatGPT limits land on the ChatGPT plan's account, wherever it runs, and old sign-in rows move there", async () => {
	const { sql, context } = account("plan-check-windlass");
	sql.exec(accounts.PROVIDER_TABLE);
	connectedPlan(sql, "openai", "o1");
	const at = Date.now();
	const reset = at + 2 * 3600_000;
	// A hosted turn's usage-limit refusal of Windlass's ChatGPT model (no key paid): the plan's, not a sign-in's row.
	const hosted = { place: "hosted", harness: "windlass" as const };
	assert.deepEqual(accounts.accountLocation(hosted), { ...hosted, provider: "openai", plan: true });
	assert.equal(accounts.accountKey(hosted, "o1"), "plan/openai/o1", "an item's wait names the plan's account");
	assert.equal(await accounts.loginGeneration(context.db, { place: "desk", harness: "windlass" }), "o1");
	await accounts.recordProviderUsage(context.db as never, hosted, "o1", { kind: "refusal", at, resetsAt: reset });
	assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM provider_usage").get()?.n, 0);
	const status = (await plans.planStatuses(context.db)).find(p => p.provider === "openai");
	assert.deepEqual([status?.health, status?.limitedUntil], ["limited", reset]);
	const listed = await accounts.providerAccounts(context.db, at);
	assert.equal(listed.get("plan/openai")?.[0]?.state, "limited", "the Connections badge reads the plan's account");
	// A machine's Windlass turn on the same ChatGPT sign-in waits on the same account; a key's model does not.
	assert.equal(accounts.accountFor(listed, { place: "desk", harness: "windlass" })?.state, "limited");
	assert.equal(accounts.accountFor(listed, { place: "desk", harness: "windlass", provider: "openai" }), undefined);
	assert.deepEqual(
		accounts.limitedAccounts(listed).map(limit => `${limit.machineId}:${limit.harness}`),
		["plan/openai:codex", "plan/openai:windlass"],
		"placement holds Windlass's parts on every machine, and Codex's",
	);
	const { limitApplies } = await import("../server/src/factory/placement.js");
	assert.ok(limitApplies(accounts.limitedAccounts(listed)[1]!, "desk"));
	assert.equal(accounts.accountsAt(listed, "desk")[0]?.harness, "windlass", "the machine shows it as Windlass's");
	// A success after the reset lifts it.
	await accounts.recordProviderUsage(context.db as never, hosted, "o1", {
		kind: "success",
		at: reset + 1000,
		startedAt: reset + 500,
	});
	assert.equal((await plans.planStatuses(context.db)).find(p => p.provider === "openai")?.health, "ok");

	// Rows the sign-in kept before: a running limit at the plan's generation moves onto the plan, then they go.
	const row = (place: string, generation: string, limitedUntil: number) =>
		sql
			.prepare("INSERT INTO provider_usage VALUES (?, 'windlass', ?, ?)")
			.run(
				place,
				generation,
				JSON.stringify({ account: { key: "*", harness: "windlass", state: "limited", limitedUntil, windows: [] } }),
			);
	const now = reset + 2000;
	row("*", "o1", now + 600_000);
	row("desk", "o1", now + 900_000);
	row("laptop", "o0", now + 5 * 3600_000);
	await accounts.moveWindlassLimits(context.db as never, now);
	assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM provider_usage").get()?.n, 0);
	const moved = (await plans.planStatuses(context.db)).find(p => p.provider === "openai");
	assert.deepEqual(
		[moved?.health, moved?.limitedUntil],
		["limited", now + 900_000],
		"the longest at the plan's generation; an older sign-in's is not this plan's",
	);
	await accounts.moveWindlassLimits(context.db as never, now);
	assert.equal((await plans.planStatuses(context.db)).find(p => p.provider === "openai")?.limitedUntil, now + 900_000);
});
