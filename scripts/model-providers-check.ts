import "./check-secret.js";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import { format } from "node:util";
import {
	accountFor,
	limitedAccounts,
	PROVIDER_TABLE,
	providerAccounts,
	recordProviderUsage,
} from "../server/src/actors/provider-accounts.js";
import { recordTurnTokens, TOKEN_USAGE_TABLE, tokensOn } from "../server/src/usage.js";
import {
	agentModelId,
	agentModelIds,
	availableCatalog,
	canonicalModelId,
	hostedCatalog,
	listedHarness,
	machineHarnesses,
	planProviders,
	runnableModelId,
	selectedKey,
	windlassModels,
	WINDLASS_MODEL_SPELLING,
	withSettingsKeys,
	type HostedCredential,
} from "../server/src/sandbox/harnesses.js";
import { modelKeyCaller } from "../server/src/actors/internal.js";
import {
	MODEL_PROVIDERS,
	validModelKey,
	type HarnessId,
	type MachineSummary,
	type ModelProvider,
} from "../server/src/contract.js";
import { modelProviderActions as actions } from "../server/src/credentials/keys.js";
import { CREDENTIAL_TABLES, credentialActions as credentials } from "../server/src/credentials/index.js";
import { openCredentialTransit } from "../server/src/credentials/transit.js";
import type { DefaultsDb } from "../server/src/repository-defaults.js";
import { createSealer, serverSealer } from "../server/src/signin/seal.js";
import { issueServiceToken, issueUserToken } from "../server/src/tokens.js";

const hex = () => randomBytes(32).toString("hex");
const makeKeys = () => ({
	openai: "sk-proj-" + hex(),
	anthropic: "sk-ant-api03-" + hex(),
	google: "AIza" + hex().slice(0, 35),
	openrouter: "sk-or-v1-" + hex(),
});

function account(uid: string) {
	const sql = new DatabaseSync(":memory:");
	for (const table of CREDENTIAL_TABLES) sql.exec(table);
	const db: DefaultsDb = {
		async execute<Row>(query: string, ...args: unknown[]) {
			return sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
		},
	};
	const profile = { uid, email: null, demo: false };
	const context = { db, key: [uid], vars: { tokenGen: 0 }, conn: { params: { token: issueUserToken(profile, 0) } } };
	return {
		sql,
		context,
		internal: { ...context, conn: { params: { token: issueServiceToken(modelKeyCaller(uid)) } } },
	};
}

test("model provider actions keep keys sealed and check with the provider", async t => {
	let now = Date.now();
	t.mock.method(Date, "now", () => now);
	const keys = makeKeys(),
		bad = makeKeys();
	const secrets = [...Object.values(keys), ...Object.values(bad)];
	function hasSecret(value: unknown) {
		const text = format("%o", value);
		return secrets.some(key => text.includes(key) || text.includes(key.slice(-12)));
	}
	const clean = (value: unknown) => assert.ok(!hasSecret(value), "credential in answer, storage or error");
	let loggedSecret = false;
	for (const method of ["debug", "info", "log", "warn", "error"] as const)
		t.mock.method(console, method, (...args: unknown[]) => {
			loggedSecret ||= hasSecret(args);
		});
	const oldRoot = { id: "old", secret: Buffer.from(hex()) };
	process.env.WLP_SIGNIN_KEYS = `current:${hex()},old:${oldRoot.secret}`;
	const old = createSealer([oldRoot]);
	const a = account("model-check-a"),
		b = account("model-check-b");
	t.after(() => {
		a.sql.close();
		b.sql.close();
	});
	const c = a.context;
	const paths = {
		openai: "/v1/models",
		anthropic: "/v1/models",
		google: "/v1beta/models",
		openrouter: "/api/v1/models",
	};
	let mode: "normal" | "redirect" | "hold" | "timeout" = "normal";
	let requests = 0,
		followed = false;
	const gate = new EventEmitter();
	const server = createServer(async (req, res) => {
		requests++;
		if (req.url === "/redirected") {
			followed = true;
			res.end();
			return;
		}
		const provider = MODEL_PROVIDERS.find(p => req.url?.startsWith("/" + p + "/"));
		assert.ok(provider);
		const path = req.url!.slice(provider.length + 1);
		const metadata = provider === "openrouter" && path === "/api/v1/key";
		assert.ok(req.method === "GET" && (metadata || path === paths[provider]), "wrong method or path");
		const key =
			provider === "google"
				? req.headers["x-goog-api-key"]
				: provider === "anthropic"
					? req.headers["x-api-key"]
					: req.headers.authorization?.replace(/^Bearer /, "");
		if (provider === "openai" || provider === "openrouter") assert.ok(req.headers.authorization?.startsWith("Bearer "));
		if (provider === "openrouter" && !metadata) assert.ok(key === keys.openrouter);
		if (provider === "anthropic") assert.equal(req.headers["anthropic-version"], "2023-06-01");
		if (key !== keys[provider] && (provider !== "openrouter" || metadata)) {
			res.writeHead(401, "Rejected " + key).end(JSON.stringify({ error: key }));
			return;
		}
		if (mode === "redirect") {
			res.writeHead(307, { location: "/redirected" }).end();
			return;
		}
		if (mode === "timeout") return;
		if (mode === "hold") {
			gate.emit("started");
			await once(gate, "release");
		}
		const ids = ["demo-model", String(key), String(key).slice(-12), ...Array.from({ length: 45 }, (_, i) => "m" + i)];
		res.end(
			JSON.stringify(
				metadata
					? { data: { label: key } }
					: provider === "google"
						? {
								models: [
									{ name: "models/gemini-embedding", supportedGenerationMethods: ["embedContent"] },
									{ name: "models/gemini-flash-image", supportedGenerationMethods: ["generateContent"] },
									...ids.map(id => ({ name: "models/" + id, supportedGenerationMethods: ["generateContent"] })),
									{ name: "models/gemini-flash", supportedGenerationMethods: ["generateContent"] },
								],
							}
						: {
								data: ids.map(id => ({
									id,
									description: key,
									supported_parameters: id === "demo-model" ? [] : ["tools"],
								})),
							},
			),
		);
	});
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	for (const provider of MODEL_PROVIDERS)
		process.env[`WLP_${provider.toUpperCase()}_BASE_URL`] =
			`http://127.0.0.1:${(server.address() as AddressInfo).port}/${provider}`;

	const save = (provider: ModelProvider, key: string) => actions.saveModelProvider(c, { provider, key });
	const nonce = hex();
	await assert.rejects(credentials.internalCredentialGeneration(c, { provider: "openai" }), /internal/);
	await assert.rejects(credentials.internalCredential(c, { provider: "openai" }, nonce), /internal/);
	for (const token of [issueServiceToken(), b.internal.conn.params.token]) {
		await assert.rejects(
			credentials.internalCredential({ ...c, conn: { params: { token } } }, { provider: "openai" }, nonce),
			/internal/,
		);
	}
	for (const call of [
		() => actions.modelProviders(a.internal),
		() => actions.checkModelProvider(a.internal, "google"),
		() => actions.removeModelProvider(a.internal, "google"),
		() => actions.saveModelProvider(a.internal, { provider: "google", key: keys.google }),
	])
		await assert.rejects(call, /for users/);
	for (const provider of MODEL_PROVIDERS) {
		const wrong = provider === "openai" ? keys.anthropic : keys.openai;
		await assert.rejects(save(provider, wrong), err => {
			clean(err);
			return err instanceof Error && err.message.includes("format");
		});
		// Anthropic issues more than the apiNN- shape; the check call decides, not the prefix.
		if (provider === "anthropic") assert.ok(validModelKey(provider, "sk-ant-xyz-a-" + "b".repeat(40)));
		// A Claude plan's setup token is not an API key: it is connected as a plan.
		if (provider === "anthropic") assert.ok(!validModelKey(provider, "sk-ant-oat01-" + "b".repeat(40)));
		const saved = await save(provider, keys[provider]);
		clean(saved);
		assert.equal(saved.last4, keys[provider].slice(-4));
		assert.ok(saved.ok && saved.checkedAt! >= saved.addedAt && saved.models?.length === 32);
		assert.equal(saved.models[0], provider === "google" ? "gemini-embedding" : "demo-model");
		if (provider === "google" || provider === "openrouter") {
			const offered = hostedCatalog("windlass", [saved])!.models.map(m => m.id);
			if (provider === "google") assert.deepEqual(offered, ["default", "google/gemini-flash"]);
			else assert.ok(offered.includes("openrouter/m0"));
			assert.ok(!offered.includes(provider + "/demo-model"));
			assert.ok(hostedCatalog("opencode", [saved])!.models.some(m => m.id === provider + "/demo-model"));
		}
		const checked = await actions.checkModelProvider(c, provider);
		clean(checked);
		assert.ok(checked.ok);
		clean(await actions.modelProviders(c));
		clean(await c.db.execute("SELECT * FROM model_provider"));
		const failed = await save(provider, bad[provider]);
		clean(failed);
		assert.ok(!failed.ok && failed.message?.includes("check the key") && !failed.models);
		assert.deepEqual(await actions.modelProviders(c), [checked]);
		await actions.removeModelProvider(c, provider);
		assert.equal(await credentials.internalCredential(a.internal, { provider }, nonce), null);
	}
	assert.deepEqual(await actions.modelProviders(c), []);

	const before = requests;
	for (const call of [() => save("google", keys.google), () => actions.checkModelProvider(c, "openai")]) {
		await assert.rejects(call, err => {
			clean(err);
			return err instanceof Error && err.message.includes("next minute");
		});
	}
	assert.equal(requests, before);
	assert.ok((await actions.saveModelProvider(b.context, { provider: "openai", key: keys.openai })).ok);
	now += 60_000;
	a.internal.conn.params.token = issueServiceToken(modelKeyCaller(c.key[0]));
	await save("openai", keys.openai);

	const owner = JSON.stringify([c.key[0], "openai"]);
	const oldBlob = old.seal("model-key", owner, keys.openai);
	a.sql.prepare("UPDATE model_provider SET sealed = ? WHERE provider = 'openai'").run(oldBlob);
	const sealed = await credentials.internalCredential(a.internal, { provider: "openai" }, nonce);
	assert.ok(sealed);
	clean(sealed);
	now += 59_999;
	const payload = openCredentialTransit(c.key[0], { provider: "openai" }, nonce, sealed);
	const [row] = await c.db.execute<{ sealed: string; generation: string }>(
		"SELECT sealed, generation FROM model_provider WHERE provider = 'openai'",
	);
	assert.equal(await credentials.internalCredentialGeneration(a.internal, { provider: "openai" }), row.generation);
	assert.ok(
		serverSealer().isCurrent(row.sealed) && payload.secret === keys.openai && payload.generation === row.generation,
	);
	assert.ok(serverSealer().open("model-key", owner, row.sealed) === keys.openai);
	for (const subject of [JSON.stringify([b.context.key[0], "openai"]), JSON.stringify([c.key[0], "google"])]) {
		assert.throws(() => serverSealer().open("model-key", subject, row.sealed));
	}
	assert.throws(() => serverSealer().open("secret", owner, row.sealed));
	assert.throws(() => openCredentialTransit(c.key[0], { provider: "openai" }, hex(), sealed));
	assert.throws(() => openCredentialTransit(b.context.key[0], { provider: "openai" }, nonce, sealed));
	assert.throws(() => openCredentialTransit(c.key[0], { provider: "google" }, nonce, sealed));
	now++;
	assert.throws(() => openCredentialTransit(c.key[0], { provider: "openai" }, nonce, sealed), /expired/);

	mode = "hold";
	const started = once(gate, "started");
	const checking = actions.checkModelProvider(c, "openai");
	await started;
	await actions.removeModelProvider(c, "openai");
	mode = "normal";
	await save("openai", keys.openai);
	gate.emit("release");
	await assert.rejects(checking, /changed during the check/);

	mode = "redirect";
	const redirected = await actions.checkModelProvider(c, "openai");
	assert.ok(!redirected.ok && !followed);
	mode = "timeout";
	const timedOut = await actions.checkModelProvider(c, "openai");
	clean(timedOut);
	assert.ok(!timedOut.ok && timedOut.message);
	const fetch = t.mock.method(globalThis, "fetch", () => {
		throw new Error("unexpected provider request");
	});
	for (const url of ["http://example.test", "http://localhost.example.test", "ftp://127.0.0.1"]) {
		process.env.WLP_OPENAI_BASE_URL = url;
		assert.equal((await actions.checkModelProvider(c, "openai")).ok, false);
	}
	assert.equal(fetch.mock.callCount(), 0);
	assert.ok(!loggedSecret, "credential in logs");
});

test("Settings key usage and refusals follow the provider and key generation across machines", async t => {
	const { sql, context } = account("usage");
	t.after(() => sql.close());
	sql.exec(PROVIDER_TABLE);
	sql.exec(TOKEN_USAGE_TABLE);
	sql.exec(
		"INSERT INTO model_provider(provider,generation,sealed,last4,added_at) VALUES ('openai','first','','1234',1)",
	);
	type Db = Parameters<typeof recordProviderUsage>[0];
	const db = { ...context.db, transaction: async <T>(work: (tx: Db) => Promise<T>) => work(db) } as Db;
	const at = Date.now();
	const key = { provider: "openai" as const, generation: "first" };
	const receipt = { key, seq: 1, tokens: 12, at };
	assert.ok(await recordTurnTokens(db, "session", receipt));
	assert.equal(await recordTurnTokens(db, "session", receipt), false);
	const location = { place: "machine-a", harness: "codex" as const, provider: key.provider };
	const other = { place: "machine-b", harness: "opencode" as const, provider: key.provider };
	const refused = { kind: "refusal" as const, at, resetsAt: at + 60_000 };
	assert.ok(await recordProviderUsage(db, location, "first", refused));
	const accounts = await providerAccounts(db, at);
	assert.equal(accountFor(accounts, other)?.state, "limited");
	assert.equal(accountFor(accounts, { ...other, provider: "anthropic" }), undefined);
	assert.equal(accountFor(accounts, { place: location.place, harness: location.harness }), undefined);
	sql.exec("UPDATE model_provider SET generation='second'");
	assert.equal(await recordProviderUsage(db, location, "first", refused), false);
	assert.equal(accountFor(await providerAccounts(db, at), other), undefined);
	await recordTurnTokens(db, "session", { ...receipt, seq: 2, tokens: 9, key: { ...key, generation: "second" } });
	assert.deepEqual(
		sql
			.prepare("SELECT generation, SUM(tokens) FROM model_key_usage GROUP BY generation")
			.all()
			.map(row => Object.values(row)),
		[
			["first", 12],
			["second", 9],
		],
	);
	assert.equal(await tokensOn(db, at), 0);
});

test("a Settings change retries a waiting subtask even while its former account is limited", async () => {
	const { notifyProviderWaits } = await import("../server/src/actors/user-items.js");
	const { sql, context } = account("owner");
	sql.exec(PROVIDER_TABLE);
	const location = { harness: "opencode" as const, place: "desk", provider: "google" as const };
	sql.exec(
		"INSERT INTO model_provider(provider,sealed,generation,last4,added_at) VALUES ('google','sealed','old','1234',1)",
	);
	const key = "settings/google/old";
	const until = Date.now() + 60_000;
	sql.prepare("INSERT INTO provider_usage VALUES (?,?,?,?)").run(
		"settings",
		"google",
		"old",
		JSON.stringify({
			backoff: 0,
			lastRefusal: Date.now(),
			lastSuccess: -1,
			account: { ...location, key, state: "limited", limitedUntil: until, windows: [] },
		}),
	);
	const retries: number[] = [];
	const item = {
		id: "feature",
		revision: 4,
		step: { kind: "subtasks" },
		wait: { reason: "provider", accountKey: key },
	};
	const ctx = {
		...context,
		vars: { sessions: new Map() },
		client: () => ({
			workItem: { get: () => ({ internalProviderChanged: async (revision: number) => retries.push(revision) }) },
		}),
	};
	await notifyProviderWaits(ctx as never, [item] as never, "settings");
	assert.deepEqual(retries, [4]);
	sql.close();
});

test("machine readiness and the OpenCode model menu use the owner's available providers", async () => {
	const { parseRunnerFrame, reportFor } = await import("../server/src/runner/control.js");
	const h = {
		id: "opencode" as const,
		signIn: "token" as const,
		adapter: "fixture",
		image: "fixture",
		keyRelay: true as const,
		machineProviders: ["free"],
	};
	const report = {
		kind: "report" as const,
		commandSandbox: { ok: true as const },
		docker: { ok: true as const },
		freeDiskBytes: null,
		sandboxes: [],
		harnesses: [h],
	};
	assert.deepEqual(parseRunnerFrame(JSON.stringify(reportFor(report, ["harness-key-relay"]))), report);
	const legacy = reportFor(report, ["model-relay"]);
	assert.ok(!("keyRelay" in legacy.harnesses[0]!) && !("machineProviders" in legacy.harnesses[0]!));
	assert.deepEqual(parseRunnerFrame(JSON.stringify(legacy)), legacy);
	const entry = {
		id: "opencode" as const,
		signIn: "none" as const,
		keyRelay: true as const,
		machineProviders: ["chatgpt"],
	};
	const saved = ["google" as const];
	const effective = withSettingsKeys(entry, saved);
	assert.equal(withSettingsKeys({ ...entry, keyRelay: undefined }, saved).signIn, "none");
	assert.equal(
		withSettingsKeys({ ...entry, keyRelay: undefined, signIn: "token", method: undefined }, saved).method,
		undefined,
	);
	assert.equal(effective.signIn, "token");
	assert.equal(withSettingsKeys(entry, saved, "anthropic/claude").signIn, "none");
	assert.equal(selectedKey("opencode", "google/gemini", saved), "google");
	const models = ["anthropic/claude", "google/gemini", "openai/gpt"].map(id => ({ id, name: id, efforts: [] }));
	const catalog = availableCatalog({ models, defaultModel: models[0]!.id, modes: [], checkedAt: 1 }, effective);
	assert.deepEqual(
		catalog?.models.map(m => m.id),
		["default", "google/gemini", "openai/gpt"],
	);
	const unchecked = listedHarness({ ...entry, signIn: "unknown" }, saved);
	assert.deepEqual(
		availableCatalog({ models, defaultModel: "default", modes: [], checkedAt: 1 }, unchecked)?.models.map(m => m.id),
		["default", "google/gemini"],
	);
	assert.equal(catalog?.defaultModel, "default");
	assert.equal(
		withSettingsKeys({ keyRelay: true, id: "claude", signIn: "token", method: undefined }, []).method,
		"subscription",
	);
	assert.equal(
		withSettingsKeys({ keyRelay: true, id: "claude", signIn: "token", method: undefined }, ["anthropic"]).method,
		"api-key",
	);
	assert.equal(withSettingsKeys({ id: "codex", signIn: "none" }, ["google"]).signIn, "none");
	// The Machines page. Claude Code's own login kept on the machine wins there, over the plan and the key.
	const claude = { keyRelay: true as const, id: "claude" as const, signIn: "token" as const };
	assert.deepEqual(listedHarness(claude, ["anthropic"], ["anthropic"]), {
		...claude,
		method: "subscription",
		machineSignIns: ["anthropic"],
	});
	// With no login of its own, Pay with decides: the plan's method first, the key's otherwise, and nothing to pay for.
	const signedOut = { ...claude, signIn: "none" as const };
	assert.deepEqual(listedHarness(signedOut, ["anthropic"], ["anthropic"]), {
		...signedOut,
		signIn: "token",
		method: "subscription",
		platformKeys: ["anthropic"],
		paysWith: true,
	});
	assert.deepEqual(listedHarness(signedOut, ["anthropic"]), {
		...signedOut,
		signIn: "token",
		method: "api-key",
		platformKeys: ["anthropic"],
		paysWith: true,
	});
	assert.deepEqual(listedHarness(signedOut, [], ["openai"]), { ...signedOut, paysWith: true });
	// Codex keeps no login on a machine: the ChatGPT plan pays for it there, with no login present.
	const codex = { keyRelay: true as const, id: "codex" as const, signIn: "none" as const };
	assert.deepEqual(listedHarness(codex, [], ["openai"]), {
		...codex,
		signIn: "token",
		method: "chatgpt",
		paysWith: true,
	});
	assert.equal(listedHarness({ ...codex, signIn: "unknown" }, ["openai"]).method, "api-key");
	// OpenCode pays with its own logins on the machine, and a key for each provider it has none for.
	const opencode = {
		keyRelay: true as const,
		id: "opencode" as const,
		signIn: "token" as const,
		machineProviders: ["chatgpt", "free"],
	};
	assert.deepEqual(listedHarness(opencode, ["openai"], ["openai"]).platformKeys, undefined);
	assert.deepEqual(listedHarness(opencode, ["openai", "google"]).platformKeys, ["google"]);
	assert.deepEqual(listedHarness(opencode, ["openai", "google"]).machineSignIns, ["openai"]);
	assert.equal(listedHarness(opencode, ["google"], ["openai"]).paysWith, undefined, "no plan pays for OpenCode");
	// A runner without a key relay relays no key.
	assert.equal(listedHarness({ ...signedOut, keyRelay: undefined }, ["anthropic"]).platformKeys, undefined);
});

test("one saved id for a model: each agent's spelling to it and back", () => {
	const agents = ["windlass", "claude", "codex", "opencode"] as const;
	// [agent, its own spelling (old rows: Windlass's `model`, the others' `machineModel`), saved id, spelling back]
	const table: [HarnessId | undefined, string | null | undefined, string | null, string | null][] = [
		// Windlass: the ChatGPT plan's ids stay bare, a key's are qualified; a qualified id names no payer, so it comes
		// back as the plan's id first (the key's second, `agentModelIds`).
		["windlass", "gpt-6-sol", "gpt-6-sol", "gpt-6-sol"],
		["windlass", "openai/gpt-6-sol", "openai/gpt-6-sol", "gpt-6-sol"],
		["windlass", "OpenAI/gpt-6-sol", "openai/gpt-6-sol", "gpt-6-sol"],
		["windlass", "anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4-5"],
		["windlass", "google/gemini-3-pro", "google/gemini-3-pro", "google/gemini-3-pro"],
		["windlass", "openrouter/anthropic/claude-x", "openrouter/anthropic/claude-x", "openrouter/anthropic/claude-x"],
		[undefined, "gpt-6-sol", "gpt-6-sol", "gpt-6-sol"],
		[undefined, "openai/gpt-6-sol", "openai/gpt-6-sol", "gpt-6-sol"],
		// Claude Code: families and their variants, full ids as they are.
		["claude", "sonnet", "anthropic/sonnet", "sonnet"],
		["claude", "opus", "anthropic/opus", "opus"],
		["claude", "haiku", "anthropic/haiku", "haiku"],
		["claude", "fable", "anthropic/fable", "fable"],
		["claude", "claude-sonnet-4-5", "anthropic/claude-sonnet-4-5", "claude-sonnet-4-5"],
		["claude", "sonnet[1m]", "anthropic/sonnet[1m]", "sonnet[1m]"],
		["claude", "claude-sonnet-4-5[1m]", "anthropic/claude-sonnet-4-5[1m]", "claude-sonnet-4-5[1m]"],
		["claude", "made-up", "anthropic/made-up", "made-up"],
		// Codex: bare OpenAI ids, a key's or the ChatGPT plan's.
		["codex", "gpt-5.5-codex", "openai/gpt-5.5-codex", "gpt-5.5-codex"],
		["codex", "o4-mini", "openai/o4-mini", "o4-mini"],
		["codex", "OpenAI/o4-mini", "openai/o4-mini", "o4-mini"],
		// OpenCode: qualified ids as they are, Zen's, a machine login's, a machine's own provider and OpenRouter's.
		["opencode", "anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4-5", "anthropic/claude-sonnet-4-5"],
		["opencode", "openai/gpt-5.5", "openai/gpt-5.5", "openai/gpt-5.5"],
		["opencode", "opencode/big-pickle", "opencode/big-pickle", "opencode/big-pickle"],
		["opencode", "github-copilot/gpt-5.5", "github-copilot/gpt-5.5", "github-copilot/gpt-5.5"],
		["opencode", "MyProv/x", "MyProv/x", "MyProv/x"],
		["opencode", "openrouter/a/b", "openrouter/a/b", "openrouter/a/b"],
		// A bare id OpenCode cannot have offered: saved bare it would read as the ChatGPT plan's, so none.
		["opencode", "gpt-4.1-2025-04-14", null, "default"],
		// Every agent's default, however it was stored; what is not an id is read as none, by both.
		...agents.flatMap(agent =>
			["default", "", null, undefined, "/x", "x/", "openai/", "openai//x", "a/b/c/", "openrouter/a//b"].map(
				stored => [agent, stored, null, "default"] as [HarnessId, string | null | undefined, null, string],
			),
		),
	];
	for (const [agent, stored, saved, back] of table) {
		assert.equal(canonicalModelId(agent, stored), saved, `${agent} ${stored} is saved as ${saved}`);
		assert.equal(agentModelId(agent, saved), back, `${agent} runs ${saved} as ${back}`);
	}

	// Across agents: what each agent can name a saved model as, in order; [] where it cannot (its default runs).
	// Never a different model or payer: a bare saved id is the plan's model; `openai/x` names no payer, so Windlass
	// offers its key's id and its plan's; `runnableModelId` picks for the account.
	const sol = ["gpt-6-sol"];
	const openai = (id: string) => [id, `openai/${id}`];
	const full = (id: string) => [`anthropic/${id}`];
	const none = { windlass: ["default"], claude: ["default"], codex: ["default"], opencode: ["default"] };
	const cross: [HarnessId, string, string | null, Record<(typeof agents)[number], string[]>][] = [
		["windlass", "gpt-6-sol", "gpt-6-sol", { windlass: sol, claude: [], codex: sol, opencode: [] }],
		[
			"windlass",
			"openai/gpt-6-sol",
			"openai/gpt-6-sol",
			{ windlass: openai("gpt-6-sol"), claude: [], codex: sol, opencode: ["openai/gpt-6-sol"] },
		],
		[
			"windlass",
			"anthropic/claude-opus-4-7",
			"anthropic/claude-opus-4-7",
			{ windlass: full("claude-opus-4-7"), claude: ["claude-opus-4-7"], codex: [], opencode: full("claude-opus-4-7") },
		],
		[
			"windlass",
			"google/gemini-3-pro",
			"google/gemini-3-pro",
			{ windlass: ["google/gemini-3-pro"], claude: [], codex: [], opencode: ["google/gemini-3-pro"] },
		],
		[
			"windlass",
			"openrouter/vendor/model",
			"openrouter/vendor/model",
			{ windlass: ["openrouter/vendor/model"], claude: [], codex: [], opencode: ["openrouter/vendor/model"] },
		],
		["claude", "sonnet", "anthropic/sonnet", { windlass: [], claude: ["sonnet"], codex: [], opencode: [] }],
		["claude", "opus[1m]", "anthropic/opus[1m]", { windlass: [], claude: ["opus[1m]"], codex: [], opencode: [] }],
		[
			"claude",
			"claude-opus-4-7",
			"anthropic/claude-opus-4-7",
			{ windlass: full("claude-opus-4-7"), claude: ["claude-opus-4-7"], codex: [], opencode: full("claude-opus-4-7") },
		],
		[
			"claude",
			"claude-3-5-haiku-20241022",
			"anthropic/claude-3-5-haiku-20241022",
			{
				windlass: full("claude-3-5-haiku-20241022"),
				claude: ["claude-3-5-haiku-20241022"],
				codex: [],
				opencode: full("claude-3-5-haiku-20241022"),
			},
		],
		[
			"claude",
			"claude-sonnet-4-5[1m]",
			"anthropic/claude-sonnet-4-5[1m]",
			{ windlass: [], claude: ["claude-sonnet-4-5[1m]"], codex: [], opencode: [] },
		],
		[
			"codex",
			"gpt-6-sol",
			"openai/gpt-6-sol",
			{ windlass: openai("gpt-6-sol"), claude: [], codex: sol, opencode: ["openai/gpt-6-sol"] },
		],
		[
			"codex",
			"o4-mini",
			"openai/o4-mini",
			{ windlass: openai("o4-mini"), claude: [], codex: ["o4-mini"], opencode: ["openai/o4-mini"] },
		],
		[
			"opencode",
			"openai/gpt-5.5",
			"openai/gpt-5.5",
			{ windlass: openai("gpt-5.5"), claude: [], codex: ["gpt-5.5"], opencode: ["openai/gpt-5.5"] },
		],
		[
			"opencode",
			"anthropic/claude-sonnet-4-5",
			"anthropic/claude-sonnet-4-5",
			{
				windlass: full("claude-sonnet-4-5"),
				claude: ["claude-sonnet-4-5"],
				codex: [],
				opencode: full("claude-sonnet-4-5"),
			},
		],
		[
			"opencode",
			"opencode/big-pickle",
			"opencode/big-pickle",
			{ windlass: [], claude: [], codex: [], opencode: ["opencode/big-pickle"] },
		],
		[
			"opencode",
			"github-copilot/gpt-5.5",
			"github-copilot/gpt-5.5",
			{ windlass: [], claude: [], codex: [], opencode: ["github-copilot/gpt-5.5"] },
		],
		["opencode", "gpt-4.1-2025-04-14", null, none],
		["opencode", "MyProv/x", "MyProv/x", { windlass: [], claude: [], codex: [], opencode: ["MyProv/x"] }],
		...agents.map(agent => [agent, "default", null, none] as (typeof cross)[number]),
	];
	for (const [from, native, saved, to] of cross) {
		assert.equal(canonicalModelId(from, native), saved, `${from} ${native} is saved as ${saved}`);
		for (const agent of agents) {
			assert.deepEqual(agentModelIds(agent, saved), to[agent], `${from} ${native}: ${agent} names ${saved}`);
			assert.equal(agentModelId(agent, saved), to[agent][0] ?? null);
		}
	}
	// What is not an id: no agent names it.
	for (const agent of [...agents, undefined])
		for (const saved of ["/x", "x/", "openai/", "openai//x", "a/b/c/"])
			assert.deepEqual(agentModelIds(agent, saved), [], `${agent} cannot name ${saved}`);
	// A known provider in any case is that provider; a provider the platform does not know keeps its case.
	assert.deepEqual(agentModelIds("claude", "Anthropic/claude-3-5-haiku-20241022"), ["claude-3-5-haiku-20241022"]);
	assert.deepEqual(agentModelIds("opencode", "myprov/x"), ["myprov/x"]);
	// An agent this build does not know: its id is kept as given, and no saved id is named for it.
	const unknown = "no-such-agent" as HarnessId;
	assert.equal(canonicalModelId(unknown, "x"), "x");
	assert.equal(canonicalModelId(unknown, "OpenAI/x"), "OpenAI/x");
	assert.equal(canonicalModelId(unknown, "default"), null);
	assert.equal(agentModelId(unknown, "openai/x"), null);
	assert.equal(agentModelId(unknown, "x"), null);
	assert.equal(agentModelId(unknown, null), "default");

	// What each agent offers for sample credentials of every kind: Claude Code's key catalog in its order.
	const now = 1;
	const keys: HostedCredential[] = [
		{
			provider: "openai",
			checkedAt: now,
			models: ["gpt-6-sol", "gpt-5.5", "gpt-5.5-2025-01-01", "text-embedding-3-large"],
		},
		{
			provider: "anthropic",
			checkedAt: now,
			models: ["claude-opus-4-1", "claude-sonnet-4-5", "claude-3-5-haiku-20241022"],
		},
		{
			provider: "google",
			checkedAt: now,
			models: ["gemini-3-pro", "gemini-3-flash"],
			windlassModels: ["gemini-3-pro"],
		},
		{
			provider: "openrouter",
			checkedAt: now,
			models: ["anthropic/claude-x", "openai/gpt-5.5"],
			windlassModels: ["anthropic/claude-x"],
		},
	];
	const plans: HostedCredential[] = [
		{ provider: "anthropic", plan: true, checkedAt: now, models: ["opus", "sonnet", "sonnet[1m]", "claude-opus-4-1"] },
		{ provider: "openai", plan: true, checkedAt: now, models: ["gpt-5.5-codex"] },
	];
	const catalog = (agent: HarnessId, credentials: HostedCredential[]) =>
		hostedCatalog(agent, credentials)?.models.map(m => m.id) ?? [];
	assert.deepEqual(catalog("claude", keys), ["default", "sonnet", "opus", "haiku"]);
	assert.deepEqual(catalog("claude", [...keys, ...plans]), [
		"default",
		"sonnet",
		"opus",
		"haiku",
		"sonnet[1m]",
		"claude-opus-4-1",
	]);
	assert.deepEqual(catalog("claude", plans), ["default", "opus", "sonnet", "sonnet[1m]", "claude-opus-4-1"]);

	// Round trip over what each agent offers: Windlass for a plan-only, key-only and plan-and-keys account.
	type Account = Parameters<typeof windlassModels>[0];
	const plan = (): Account => ({
		source: "account",
		defaultModel: "gpt-6-sol",
		models: [{ id: "gpt-6-sol", name: null, efforts: [] }],
		fetchedAt: now,
	});
	const signedOut = (): Account => ({ source: "signed-out", defaultModel: "default", models: [], fetchedAt: null });
	const windlass = (account: Account, credentials: HostedCredential[]) =>
		windlassModels(account, credentials).models.map(m => m.id);
	const offered: [HarnessId, string[]][] = [
		["windlass", windlass(plan(), [])],
		["windlass", windlass(signedOut(), keys)],
		["windlass", windlass(plan(), keys)],
		...(["claude", "codex", "opencode"] as const).flatMap(agent =>
			[keys, plans, [...keys, ...plans]].map(c => [agent, catalog(agent, c)] as [HarnessId, string[]]),
		),
	];
	for (const [agent, ids] of offered) {
		assert.ok(ids.length > 0 || agent === "opencode", `${agent} offers models`);
		for (const id of ids) {
			const saved = canonicalModelId(agent, id);
			assert.ok(agentModelIds(agent, saved).includes(id), `${agent} ${id}`);
			// The one id that does not come back as itself: Windlass's key id of a model its plan lists too, saved as the
			// same payer-neutral `openai/x` as Codex's `x`, runs on the plan.
			const planId = ids.find(other => `openai/${other}` === id);
			const runs = agent === "windlass" && planId ? planId : id;
			assert.equal(runnableModelId(agent, saved, { offered: ids, plan: true }), runs, `${agent} runs ${id}`);
		}
	}
	const both = offered[2]![1];
	assert.ok(
		both.includes("gpt-6-sol") && both.includes("openai/gpt-6-sol") && both.includes("openrouter/anthropic/claude-x"),
	);
	assert.notEqual(canonicalModelId("windlass", "gpt-6-sol"), canonicalModelId("windlass", "openai/gpt-6-sol"));
	// Nothing collapses: a full id a plan reports is run as that id, not as its family.
	assert.equal(agentModelId("claude", canonicalModelId("claude", "claude-opus-4-1")), "claude-opus-4-1");
});

test("what an agent runs for a saved model on a plan-only, key-only and plan-and-key account", () => {
	const now = 1;
	const keys: HostedCredential[] = [
		{ provider: "openai", checkedAt: now, models: ["gpt-6-sol", "o4-mini", "gpt-5.5"] },
		{
			provider: "anthropic",
			checkedAt: now,
			models: ["claude-opus-4-7", "claude-3-5-haiku-20241022", "claude-sonnet-4-5"],
		},
		{ provider: "google", checkedAt: now, models: ["gemini-3-pro"], windlassModels: ["gemini-3-pro"] },
		{ provider: "openrouter", checkedAt: now, models: ["vendor/model"], windlassModels: ["vendor/model"] },
	];
	const plans: HostedCredential[] = [
		{ provider: "openai", plan: true, checkedAt: now, models: ["gpt-6-sol", "o4-mini"] },
		{ provider: "anthropic", plan: true, checkedAt: now, models: ["sonnet", "opus", "opus[1m]"] },
	];
	type Account = Parameters<typeof windlassModels>[0];
	const chatgpt: Account = {
		source: "account",
		defaultModel: "gpt-6-sol",
		models: ["gpt-6-sol", "o4-mini"].map(id => ({ id, name: null, efforts: [] })),
		fetchedAt: now,
	};
	const signedOut: Account = { source: "signed-out", defaultModel: "default", models: [], fetchedAt: null };
	const accounts: [Account, HostedCredential[]][] = [
		[chatgpt, plans],
		[signedOut, keys],
		[chatgpt, [...keys, ...plans]],
	];
	// What each agent's catalog offers on the account, and whether the agent's plan is connected there.
	const on = (agent: HarnessId, [account, credentials]: [Account, HostedCredential[]]) =>
		agent === "windlass"
			? {
					offered: windlassModels(
						account,
						credentials.filter(c => !c.plan),
					).models.map(m => m.id),
					plan: account.source === "account",
				}
			: {
					offered: hostedCatalog(agent, credentials)?.models.map(m => m.id) ?? [],
					plan: credentials.some(c => c.plan && (planProviders(agent) as readonly string[]).includes(c.provider)),
				};
	const agents = ["windlass", "claude", "codex", "opencode"] as const;
	const all = (id: string) => [id, id, id];
	const keyed = (id: string) => ["default", id, id];
	const none = all("default");
	const only = (cells: Partial<Record<(typeof agents)[number], string[]>>) => ({
		windlass: none,
		claude: none,
		codex: none,
		opencode: none,
		...cells,
	});
	// [agent, its spelling, what each agent runs on the plan-only, key-only and plan-and-key account]
	const cross: [HarnessId, string, Record<(typeof agents)[number], string[]>][] = [
		// A plan id runs only with the plan: never on a key, which would pay instead of the plan.
		[
			"windlass",
			"gpt-6-sol",
			only({ windlass: ["gpt-6-sol", "default", "gpt-6-sol"], codex: ["gpt-6-sol", "default", "gpt-6-sol"] }),
		],
		// `openai/x` names no payer: Windlass runs its plan's id (first) where the plan lists it, else its key's.
		[
			"windlass",
			"openai/gpt-6-sol",
			only({
				windlass: ["gpt-6-sol", "openai/gpt-6-sol", "gpt-6-sol"],
				codex: all("gpt-6-sol"),
				opencode: keyed("openai/gpt-6-sol"),
			}),
		],
		[
			"windlass",
			"anthropic/claude-opus-4-7",
			only({
				windlass: keyed("anthropic/claude-opus-4-7"),
				claude: all("opus"),
				opencode: keyed("anthropic/claude-opus-4-7"),
			}),
		],
		[
			"windlass",
			"google/gemini-3-pro",
			only({ windlass: keyed("google/gemini-3-pro"), opencode: keyed("google/gemini-3-pro") }),
		],
		[
			"windlass",
			"openrouter/vendor/model",
			only({ windlass: keyed("openrouter/vendor/model"), opencode: keyed("openrouter/vendor/model") }),
		],
		["claude", "sonnet", only({ claude: all("sonnet") })],
		["claude", "opus[1m]", only({ claude: ["opus[1m]", "default", "opus[1m]"] })],
		// A full id Claude Code's catalog does not list runs as its listed family (its current model), else the default.
		[
			"claude",
			"claude-opus-4-7",
			only({
				windlass: keyed("anthropic/claude-opus-4-7"),
				claude: all("opus"),
				opencode: keyed("anthropic/claude-opus-4-7"),
			}),
		],
		[
			"claude",
			"claude-3-5-haiku-20241022",
			only({
				windlass: keyed("anthropic/claude-3-5-haiku-20241022"),
				claude: keyed("haiku"),
				opencode: keyed("anthropic/claude-3-5-haiku-20241022"),
			}),
		],
		// A variant runs only where its family's variant is listed (here `opus[1m]` alone).
		["claude", "claude-sonnet-4-5[1m]", only({})],
		[
			"codex",
			"gpt-6-sol",
			only({
				windlass: ["gpt-6-sol", "openai/gpt-6-sol", "gpt-6-sol"],
				codex: all("gpt-6-sol"),
				opencode: keyed("openai/gpt-6-sol"),
			}),
		],
		[
			"codex",
			"o4-mini",
			only({
				windlass: ["o4-mini", "openai/o4-mini", "o4-mini"],
				codex: all("o4-mini"),
				opencode: keyed("openai/o4-mini"),
			}),
		],
		[
			"opencode",
			"openai/gpt-5.5",
			only({ windlass: keyed("openai/gpt-5.5"), codex: keyed("gpt-5.5"), opencode: keyed("openai/gpt-5.5") }),
		],
		[
			"opencode",
			"anthropic/claude-sonnet-4-5",
			only({
				windlass: keyed("anthropic/claude-sonnet-4-5"),
				claude: all("sonnet"),
				opencode: keyed("anthropic/claude-sonnet-4-5"),
			}),
		],
		// Not in a hosted catalog: OpenCode runs these from a machine's list (below).
		["opencode", "opencode/big-pickle", only({})],
		["opencode", "github-copilot/gpt-5.5", only({})],
		["opencode", "gpt-4.1-2025-04-14", only({})],
		["opencode", "MyProv/x", only({})],
		...agents.map(agent => [agent, "default", only({})] as (typeof cross)[number]),
	];
	for (const [from, native, runs] of cross) {
		const saved = canonicalModelId(from, native);
		for (const agent of agents)
			assert.deepEqual(
				accounts.map(account => runnableModelId(agent, saved, on(agent, account))),
				runs[agent],
				`${from} ${native}: ${agent} runs`,
			);
		// Only ever an id the catalog lists, and only a family alias stands in for another saved model.
		for (const agent of agents)
			for (const account of accounts) {
				const { offered, plan } = on(agent, account);
				const runs = runnableModelId(agent, saved, { offered, plan });
				assert.ok(runs === "default" || offered.includes(runs), `${from} ${native}: ${agent} runs a listed ${runs}`);
				if (runs !== "default" && !agentModelIds(agent, saved).includes(runs))
					assert.ok(agent === "claude" && ["sonnet", "opus", "haiku"].includes(runs), `${agent} ${runs}`);
			}
	}
	// Where the catalog lists the exact full id (a plan that reports it), that id runs, not its family.
	const exact = { offered: ["default", "opus", "claude-opus-4-7"], plan: true };
	assert.equal(runnableModelId("claude", "anthropic/claude-opus-4-7", exact), "claude-opus-4-7");
	assert.equal(runnableModelId("claude", "anthropic/claude-opus-4-8", exact), "opus");
	assert.equal(
		runnableModelId("claude", "anthropic/claude-sonnet-4-5[1m]", { offered: ["sonnet[1m]"], plan: true }),
		"sonnet[1m]",
	);
	assert.equal(
		runnableModelId("claude", "anthropic/claude-sonnet-4-5[1m]", { offered: ["sonnet"], plan: false }),
		"default",
	);
	assert.equal(runnableModelId("claude", "anthropic/claude-x-1", exact), "default");
	// A machine's own list: OpenCode runs its Zen, login and own providers' ids, bracketed ones included.
	const machine = { offered: ["opencode/big-pickle", "MyProv/x", "MyProv/m[beta]"], plan: false };
	for (const id of machine.offered)
		assert.equal(runnableModelId("opencode", canonicalModelId("opencode", id), machine), id);
	// Nothing saved or nothing an agent can name: its default.
	for (const agent of agents) {
		assert.equal(runnableModelId(agent, null, { offered: ["x"], plan: true }), "default");
		assert.equal(runnableModelId(agent, "/x", { offered: ["/x"], plan: true }), "default");
	}
});

test("model ids: one provider for bare plan ids, brackets only a family's, loose input", () => {
	// A bare saved id is read as the provider of the `barePlan` records, so they name only one.
	const records = [WINDLASS_MODEL_SPELLING, ...Object.values(machineHarnesses).map(h => h.modelSpelling)];
	assert.equal(new Set(records.filter(s => s.barePlan).map(s => s.bare)).size, 1);
	// A bracketed id of a provider no agent names by families is an ordinary id.
	assert.equal(canonicalModelId("opencode", "MyProv/m[beta]"), "MyProv/m[beta]");
	assert.deepEqual(agentModelIds("opencode", "MyProv/m[beta]"), ["MyProv/m[beta]"]);
	assert.deepEqual(agentModelIds("windlass", "openai/x[beta]"), ["x[beta]", "openai/x[beta]"]);
	assert.deepEqual(agentModelIds("codex", "openai/x[beta]"), ["x[beta]"]);
	assert.deepEqual(agentModelIds("opencode", "anthropic/claude-sonnet-4-5[1m]"), []);
	// Only a family provider's family names are aliases.
	assert.deepEqual(agentModelIds("opencode", "openai/sonnet"), ["openai/sonnet"]);
	assert.deepEqual(agentModelIds("opencode", "anthropic/sonnet"), []);
	// Loose input: trimmed; inner whitespace is not an id; a family alias in any case is saved in lower case.
	assert.equal(canonicalModelId("windlass", " gpt-6-sol\n"), "gpt-6-sol");
	assert.equal(canonicalModelId("claude", " sonnet "), "anthropic/sonnet");
	assert.equal(canonicalModelId("claude", "Sonnet"), "anthropic/sonnet");
	assert.equal(canonicalModelId("claude", "Sonnet[1M]"), "anthropic/sonnet[1m]");
	assert.equal(canonicalModelId("opencode", "Anthropic/Opus"), "anthropic/opus");
	assert.deepEqual(agentModelIds("claude", "anthropic/Sonnet"), ["sonnet"]);
	assert.equal(canonicalModelId("claude", "claude-Opus-4-7"), "anthropic/claude-Opus-4-7");
	assert.equal(canonicalModelId("claude", "a b"), null);
	assert.equal(canonicalModelId("opencode", "openai/gpt 5"), null);
	assert.equal(canonicalModelId("no-such-agent" as HarnessId, " y "), "y");
	assert.equal(agentModelId("codex", " openai/o4-mini "), "o4-mini");
});

test("what pays on a machine: Pay with, unless Claude Code's own login is kept there", async t => {
	const { listMachines, machineTables } = await import("../server/src/actors/user-machines.js");
	const { config } = await import("../server/src/config.js");
	const before = config.machines;
	config.machines = { runnerImage: null, publicUrl: "http://localhost" };
	t.after(() => {
		config.machines = before;
	});
	const { sql, context } = account("owner");
	t.after(() => sql.close());
	// The per-machine "Paid by" choice of before is dropped with its table.
	sql.exec("CREATE TABLE credential_sources (machine TEXT, harness TEXT, source TEXT)");
	await machineTables(context.db as never);
	assert.equal(sql.prepare("SELECT name FROM sqlite_master WHERE name = 'credential_sources'").get(), undefined);
	const machineWith = (claude: "token" | "none") => {
		const report = {
			docker: { ok: true },
			commandSandbox: { ok: true },
			sandboxes: [],
			freeDiskBytes: 8e9,
			harnesses: [{ id: "claude", signIn: claude, keyRelay: true, adapter: "fixture", image: "fixture" }],
		};
		sql.exec("DELETE FROM machines");
		sql
			.prepare("INSERT INTO machines(id,name,os,arch,facts) VALUES ('desk','Desk','linux','x64',?)")
			.run(JSON.stringify({ report, status: "online" }));
	};
	machineWith("none");
	sql.exec(
		"INSERT INTO model_provider(provider,generation,sealed,last4,added_at,check_ok) VALUES ('anthropic','first','fixture','1234',1,1)",
	);
	const until = Date.now() + 60_000;
	const usage = {
		backoff: 0,
		lastRefusal: Date.now(),
		lastSuccess: -1,
		account: {
			key: "settings/anthropic/first",
			harness: "claude",
			provider: "anthropic",
			state: "limited",
			limitedUntil: until,
			windows: [],
		},
	};
	sql.prepare("INSERT INTO provider_usage VALUES ('settings','anthropic','first',?)").run(JSON.stringify(usage));
	const ctx = { ...context, vars: { ...context.vars, sessions: new Map() } };
	const { plannerMachines } = await import("../server/src/machines/details.js");
	const { choosePlacement } = await import("../server/src/factory/placement.js");
	const place = async (machine: MachineSummary) =>
		choosePlacement(
			{
				key: "part",
				title: "Part",
				brief: "",
				acceptance: [],
				dependsOn: [],
				owns: [],
				budget: { tokens: 100 },
				agent: { harness: "claude" },
			},
			{ preferred: { kind: "machine", machineId: machine.machineId }, alternatives: [] },
			{
				machines: plannerMachines([machine]),
				hostedProfiles: [],
				limited: limitedAccounts(await providerAccounts(context.db as never, Date.now())),
			},
		);
	await t.test(
		"with no login of its own, the account's key pays, and its limits hold the machine's agent",
		async () => {
			const [machine] = await listMachines(ctx as never);
			assert.equal(machine.harnesses?.[0]?.paysWith, true);
			assert.equal(machine.harnesses?.[0]?.method, "api-key");
			assert.equal(machine.providerAccounts?.[0]?.provider, "anthropic");
			assert.equal((await place(machine)).accountKey, usage.account.key);
		},
	);
	await t.test(
		"Claude Code's own login kept on the machine wins: no key is used and its limits don't hold it",
		async () => {
			machineWith("token");
			const [machine] = await listMachines(ctx as never);
			assert.equal(machine.harnesses?.[0]?.paysWith, undefined);
			assert.equal(machine.harnesses?.[0]?.method, "subscription");
			assert.equal(machine.harnesses?.[0]?.platformKeys, undefined);
			assert.deepEqual(machine.providerAccounts, []);
			assert.equal((await place(machine)).decision?.name, "Desk");
		},
	);
	await t.test("with nothing to pay, the agent says so instead of asking for a machine login", async () => {
		machineWith("none");
		sql.exec("DELETE FROM model_provider");
		const [machine] = await listMachines(ctx as never);
		assert.equal(machine.harnesses?.[0]?.signIn, "none");
		assert.equal(machine.harnesses?.[0]?.paysWith, true);
		assert.match(
			JSON.stringify(await place(machine)),
			/Nothing connected can pay for Claude Code on “Desk”\. Connect a plan or add a key on Connections\./,
		);
	});
});
