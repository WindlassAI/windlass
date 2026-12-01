// The relay of Codex's ChatGPT login kept on a machine (sandbox/relay/codex.cjs). Run with:
//   node --test scripts/codex-relay-check.mjs
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import test from "node:test";
import { codexLogin, DOMAIN } from "../sandbox/relay/codex.cjs";
// A placeholder minted for the Claude relay must not open the Codex relay.
const CLAUDE_RELAY_DOMAIN = "windlass-claude-relay-v2";

const machine = "m_" + "c".repeat(16);
const nonce = "a".repeat(32);
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const placeholder = (n, key = privateKey, domain = DOMAIN) =>
	n + "." + sign(null, Buffer.from(domain + "\n" + machine + "\n" + n), key).toString("base64url");

function relay(record, options = {}) {
	return codexLogin({ publicKey, machine, generation: "one" }, { load: async () => ({ ...record.value }), ...options });
}

test("only the session's own signed placeholder is taken", async () => {
	const provider = relay({ value: {} });
	assert.equal(await provider.authorize(placeholder(nonce), nonce), true);
	assert.equal(await provider.authorize(placeholder(nonce), "b".repeat(32)), false);
	assert.equal(await provider.authorize(placeholder("b".repeat(32)), nonce), false);
	assert.equal(await provider.authorize(placeholder(nonce, privateKey, CLAUDE_RELAY_DOMAIN), nonce), false);
	assert.equal(await provider.authorize(placeholder(nonce, generateKeyPairSync("ed25519").privateKey), nonce), false);
	assert.equal(await provider.authorize(undefined, nonce), false);
});

test("Codex's requests go on as a ChatGPT plan's, with the login's token; others are not taken", async () => {
	const record = {
		value: { generation: "one", access: "machine-access", refresh: "machine-refresh", expires: Date.now() + 3600_000 },
	};
	const provider = relay(record);
	assert.equal(provider.methodFor("/v1/responses"), "POST");
	assert.equal(provider.methodFor("/v1/models?client_version=0.171.0"), "GET");
	assert.equal(provider.methodFor("/v1/chat/completions"), undefined);
	const incoming = {
		authorization: "Bearer " + placeholder(nonce),
		"content-type": "application/json",
		originator: "x",
	};
	const target = await provider.target("/v1/responses", incoming, nonce);
	assert.equal(target.hostname, "api.openai.com");
	assert.equal(target.path, "/v1/responses");
	assert.equal(target.headers.authorization, "Bearer machine-access");
	assert.equal(target.headers.originator, undefined);
	const bytes = Buffer.from("x machine-access machine-refresh y");
	assert.equal(
		await text(Readable.from([bytes]).pipe(provider.responseFilter("text/event-stream"))),
		"x [redacted] [redacted] y",
	);
	record.value.generation = "two";
	assert.equal(await provider.target("/v1/responses", incoming, nonce), undefined, "a login of another generation");
});

test("an expiring login is refreshed once and saved, and a stopping relay starts no refresh", async () => {
	const record = { value: { generation: "one", access: "old-access", refresh: "old-refresh", expires: 0 } };
	let calls = 0;
	const provider = relay(record, {
		persist: async next => {
			record.value = next;
		},
		exchange: async (url, opts) => {
			assert.equal(url, "https://auth.openai.com/oauth/token");
			assert.equal(opts.body.get("refresh_token"), "old-refresh");
			calls++;
			return Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 });
		},
	});
	const incoming = { authorization: "Bearer " + placeholder(nonce) };
	const targets = await Promise.all(Array.from({ length: 4 }, () => provider.target("/v1/responses", incoming, nonce)));
	assert.equal(calls, 1);
	assert.deepEqual([record.value.refresh, record.value.generation], ["new-refresh", "one"]);
	for (const target of targets) assert.equal(target.headers.authorization, "Bearer new-access");
	record.value.expires = 0;
	await provider.drain();
	await assert.rejects(provider.target("/v1/responses", incoming, nonce));
	assert.equal(calls, 1);
});
