// Codex's relays on a machine: its key relay (server.cjs `WLP_HARNESS_KEYS=codex`), and the relay of a ChatGPT
// login kept on the machine (`windlass-runner login codex`). Only this process reads that login, and it alone
// refreshes it. A session sends the signed placeholder of its forwarder's nonce; the request goes on as a ChatGPT
// plan's does (wires.cjs "chatgpt-plan"), with the login's access token.
const { createPublicKey, verify, randomUUID } = require("node:crypto");
const { readFile, rename, unlink, writeFile } = require("node:fs/promises");
const { rmSync } = require("node:fs");
const { createRelay, scrubStream, stopOnSignal, SIGNED_OUT, NOTES_FILE } = require("./server.cjs");
const { chatgptRefresher } = require("./chatgpt-login.cjs");
const { harnessMethod } = require("./wires.cjs");
const { wireTarget, errorBody, placeholderOf } = require("./windlass.cjs");

const FILENAME = "/run/wlp-harness/codex/login.json";
/** What the runner signs with the pairing's key for a session (runner/src/claude-relay.ts `codexCredentials`). */
const DOMAIN = "windlass-codex-relay-v1";

async function saveFile(record) {
	const temp = FILENAME + "." + randomUUID();
	try {
		await writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
		await rename(temp, FILENAME);
	} finally {
		await unlink(temp).catch(() => {});
	}
}

/** The relay's provider (server.cjs `createRelay`) for the login of `generation`. */
function codexLogin(
	{ publicKey, machine, generation },
	{ load = async () => JSON.parse(await readFile(FILENAME, "utf8")), persist = saveFile, exchange = fetch } = {},
) {
	const secrets = new Set();
	const login = chatgptRefresher({
		async load() {
			const record = await load();
			if (record?.generation === generation && record.access && record.refresh) return record;
		},
		save: persist,
		exchange,
		remember: record => {
			for (const value of [record.access, record.refresh]) secrets.add(value);
		},
	});
	const signed = (bearer, nonce) => {
		const match = /^([a-f0-9]{32})\.([A-Za-z0-9_-]{86})$/.exec(bearer ?? "");
		return (
			!!match &&
			match[1] === nonce &&
			verify(null, Buffer.from(DOMAIN + "\n" + machine + "\n" + nonce), publicKey, Buffer.from(match[2], "base64url"))
		);
	};
	return {
		methodFor: url => harnessMethod("codex", "chatgpt-plan", url) || undefined,
		bearer: placeholderOf,
		authorize: async (bearer, nonce) => signed(bearer, nonce),
		async target(url, headers) {
			const record = await login.credential();
			if (!record) return;
			const target = wireTarget("chatgpt-plan", url, headers, record.access);
			return target ?? { refused: true };
		},
		secrets: () => [...secrets],
		responseFilter: type => scrubStream([...secrets], type, true),
		// As for a ChatGPT plan's (plan.cjs): its stream may come as a 200 with no content type.
		untyped: (method, url) => (method === "POST" && url.split("?")[0] === "/v1/responses" ? "text/event-stream" : null),
		errorBody,
		drain: login.drain,
	};
}

module.exports = { codexLogin, DOMAIN };

if (process.env.WLP_CODEX_RELAY_PUBLIC_KEY) {
	const publicKey = createPublicKey({
		key: Buffer.from(process.env.WLP_CODEX_RELAY_PUBLIC_KEY, "base64"),
		format: "der",
		type: "spki",
	});
	const socket = "/workspace/relay.sock";
	rmSync(socket, { force: true });
	rmSync(SIGNED_OUT, { force: true });
	const provider = codexLogin({
		publicKey,
		machine: process.env.WLP_CODEX_RELAY_MACHINE,
		generation: process.env.WLP_CODEX_GENERATION,
	});
	stopOnSignal(
		createRelay({ machine: process.env.WLP_CODEX_RELAY_MACHINE, provider, notesFile: NOTES_FILE }).listen(socket),
		provider,
	);
}
