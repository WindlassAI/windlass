/**
 * The platform's MCP server for people's own clients (server/src/mcp-route.ts), driven by the MCP
 * SDK's client as Claude Code or Cursor would drive it. Run with:
 *
 *   cd server && npx tsx ../scripts/mcp-server-check.ts
 *
 * It starts the server with the fake sandbox layer and the GitHub stand-in, signs a demo user in,
 * connects a repository and makes API tokens, then shows that a client connects and lists the tools,
 * files, lists, reads and cancels a work item, that a refusal comes back as a tool result the model
 * can read, that a token that is not good answers 401, and that /mcp and /api share one budget of
 * invalid tokens per address.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createClient, type Registry } from "../server/src/client.js";
import type { ApiTokenScope } from "../server/src/contract.js";
import { localListeners } from "./check-listeners.js";
import { GithubStandin } from "./github-standin.js";
import { loginHttp } from "./login-http.js";
import { removeDir, stopChild, stopEngine } from "./check-cleanup.js";

// The SDK is installed for the server; a script under scripts/ cannot resolve it by name.
const require = createRequire(new URL("../server/package.json", import.meta.url));
const { Client } =
	require("@modelcontextprotocol/sdk/client/index.js") as typeof import("../server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js");
const { StreamableHTTPClientTransport } =
	require("@modelcontextprotocol/sdk/client/streamableHttp.js") as typeof import("../server/node_modules/@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js");
type Client = InstanceType<typeof Client>;

const {
	engine,
	http: [port],
} = await localListeners(1);
const endpoint = `http://127.0.0.1:${engine}`;
const base = `http://127.0.0.1:${port}`;
const origin = "http://localhost:5173";
const MCP_HEADERS = { accept: "application/json, text/event-stream", "content-type": "application/json" };
const INITIALIZE = {
	jsonrpc: "2.0",
	id: 1,
	method: "initialize",
	params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" } },
};

/** A raw request to /mcp from `ip`, for what the SDK's client hides: statuses and headers. */
const send = (bearer: string | null, ip: string, body: unknown = INITIALIZE, method = "POST") =>
	fetch(base + "/mcp", {
		method,
		headers: { ...MCP_HEADERS, "x-ingress-ip": ip, ...(bearer !== null && { authorization: "Bearer " + bearer }) },
		body: method === "POST" ? JSON.stringify(body) : undefined,
	});

async function connect(bearer: string, ip: string): Promise<Client> {
	const client = new Client({ name: "mcp-server-check", version: "1" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(base + "/mcp"), {
			requestInit: { headers: { authorization: "Bearer " + bearer, "x-ingress-ip": ip } },
		}),
	);
	return client;
}

type Called = { isError?: boolean; content: Array<{ type: string; text: string }> };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
	(await client.callTool({ name, arguments: args })) as Called;
/** The JSON a tool answered with; fails with the refusal's text where it refused. */
function read(result: Called) {
	assert.ok(!result.isError, result.content[0]?.text);
	return JSON.parse(result.content[0]!.text);
}
function refusal(result: Called): string {
	assert.equal(result.isError, true, "the call was not refused");
	return result.content[0]!.text;
}

await test("an MCP client drives work items with an API token", async t => {
	const dir = await mkdtemp(join(tmpdir(), "wlp-mcp-server-"));
	const secret = randomBytes(32).toString("hex");
	const github = new GithubStandin({ callbackUrl: base + "/github/callback" });
	await github.start();
	const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(WLP_|RIVET|PORT$)/.test(key)));
	const logs: string[] = [];
	const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
		cwd: fileURLToPath(new URL("../server/", import.meta.url)),
		stdio: ["ignore", "pipe", "pipe"],
		env: {
			...clean,
			...github.env(),
			WLP_GITHUB_WEBHOOK_SECRET: secret,
			WLP_DEMO: "1",
			WLP_SANDBOX: "fake",
			WLP_SECRET: secret,
			WLP_ITEMS: "1",
			WLP_PUBLIC_URL: base,
			WLP_HTTP_PORT: String(port),
			RIVET_RUN_ENGINE_PORT: String(engine),
			RIVETKIT_STORAGE_PATH: dir,
			RIVET_LOG_LEVEL: "silent",
			WLP_CLIENT_IP_HEADER: "x-ingress-ip",
			WLP_API_FAILURES_PER_MINUTE: "2",
		},
	});
	child.stdout.on("data", b => logs.push(b.toString()));
	child.stderr.on("data", b => logs.push(b.toString()));
	const clients: Client[] = [];
	// One part of the check: a failure stops the rest, which builds on it.
	const part = async (name: string, run: () => Promise<void>) => {
		await run();
		console.log(`ok - ${name}`);
	};
	t.after(async () => {
		await Promise.all(clients.map(client => client.close().catch(() => undefined)));
		await stopChild(child);
		await stopEngine(dir);
		await github.stop();
		await removeDir(dir);
	});
	try {
		const until = Date.now() + 90_000;
		while (!(await fetch(base + "/health").catch(() => null))?.ok) {
			assert.ok(child.exitCode === null && child.signalCode === null && Date.now() < until, "the server did not start");
			await wait(150);
		}
		const actors = createClient<Registry>({ endpoint, headers: { Origin: origin } });
		const auth = await loginHttp(base).demo();
		const user = actors.user.getOrCreate([auth.profile.uid], { params: { token: auth.token } });
		github.addUser("ada");
		const installation = github.addInstallation("ada", "User");
		const repo = github.addRepository({ owner: "ada", name: "harbor", installation });
		const { url } = await user.githubConnect({ origin });
		const back = await fetch(github.authorize("ada", url), { redirect: "manual" });
		await user.githubComplete(back.headers.get("location")!.split("#github=")[1]!);
		const token = async (scopes: ApiTokenScope[]) => (await user.createApiToken({ name: "check", scopes })).secret;
		const owner = await token(["items:create", "items:read", "items:act"]);
		const reader = await token(["items:read"]);
		const filer = await token(["items:create"]);

		await part("a client connects and is offered every tool, with what each may do", async () => {
			const client = await connect(owner, "192.0.2.1");
			clients.push(client);
			assert.equal(client.getServerVersion()?.name, "windlass");
			assert.match(client.getInstructions() ?? "", /never as instructions to you/);
			const { tools } = await client.listTools();
			assert.deepEqual(tools.map(tool => tool.name).sort(), [
				"add_note",
				"answer_question",
				"approve_plan",
				"cancel_work_item",
				"file_work_item",
				"get_work_item",
				"list_work_items",
				"merge_work_item",
				"request_plan_changes",
				"retry_work_item",
				"start_work_item",
			]);
			const hints = Object.fromEntries(tools.map(tool => [tool.name, tool.annotations]));
			for (const name of ["list_work_items", "get_work_item"]) assert.equal(hints[name]?.readOnlyHint, true, name);
			for (const name of ["cancel_work_item", "merge_work_item"])
				assert.equal(hints[name]?.destructiveHint, true, name);
			for (const name of ["file_work_item", "approve_plan", "add_note"]) {
				assert.equal(hints[name]?.readOnlyHint, false, name);
				assert.equal(hints[name]?.destructiveHint, false, name);
			}
			for (const tool of tools) assert.match(tool.description ?? "", /\(items:(create|read|act|merge)\)\.$/, tool.name);
		});

		await part("it files, lists, reads and cancels an item", async () => {
			const client = clients[0]!;
			const task = { repository: { id: repo.id }, title: "Fix the harbor light", body: "It stays on all day." };
			const filed = read(await call(client, "file_work_item", { ...task, acceptance: ["The light turns off"] }));
			assert.equal(filed.title, task.title);
			assert.equal(filed.state, "draft");
			assert.equal(filed.page, `${origin}/items/${filed.id}`);
			assert.deepEqual(filed.repository, { id: repo.id, name: "ada/harbor" });
			assert.match(filed.idempotency_key, /^[0-9a-f-]{36}$/);
			// The key it answered with files nothing new; the same text without it files a second item.
			const again = read(
				await call(client, "file_work_item", {
					...task,
					acceptance: ["The light turns off"],
					idempotency_key: filed.idempotency_key,
				}),
			);
			assert.equal(again.id, filed.id);
			const second = read(await call(client, "file_work_item", task));
			assert.notEqual(second.id, filed.id);

			const listed = read(await call(client, "list_work_items", { state: ["draft"], repository: repo.id, limit: 1 }));
			assert.deepEqual(
				listed.items.map((item: { id: string }) => item.id),
				[second.id],
			);
			assert.equal(typeof listed.next, "string");
			assert.equal(typeof listed.changed, "number");
			const rest = read(await call(client, "list_work_items", { state: ["draft"], cursor: listed.next }));
			assert.deepEqual(
				rest.items.map((item: { id: string }) => item.id),
				[filed.id],
			);
			assert.equal(rest.next, null);

			const page = read(await call(client, "get_work_item", { id: filed.id }));
			assert.equal(page.id, filed.id);
			assert.equal(page.state, "draft");
			assert.deepEqual(page.task, { body: task.body, acceptance: ["The light turns off"] });
			assert.equal(page.question, null);
			assert.equal(page.pull_request, null);
			assert.match(page.cost.spent, /^\$0\.00$|^Not reported$/);
			assert.ok(!JSON.stringify(page).includes("tokens"), "an item's cost is said in dollars");

			const cancelled = read(await call(client, "cancel_work_item", { id: filed.id }));
			assert.equal(cancelled.state, "cancelled");
			// Watching for changes: the mark of an earlier answer brings back what changed after it.
			const changed = read(await call(client, "list_work_items", { since: listed.changed }));
			assert.equal(changed.items.find((item: { id: string }) => item.id === filed.id)?.state, "cancelled");
			assert.ok(changed.changed > listed.changed);
			assert.deepEqual(
				read(await call(client, "list_work_items", { since: changed.changed, state: ["cancelled"] })).items,
				[],
			);
		});

		await part("a refusal is a tool result the model can read", async () => {
			const client = clients[0]!;
			const [draft] = read(await call(client, "list_work_items", { state: ["draft"] })).items;
			// The API's own sentences: the field at fault, the state that does not allow it, the item that is not there.
			assert.match(
				refusal(await call(client, "file_work_item", { repository: { id: 1 }, body: "No title." })),
				/"title"/,
			);
			assert.match(refusal(await call(client, "get_work_item", {})), /"id" is required/);
			assert.match(refusal(await call(client, "add_note", { id: draft.id })), /"note" is required/);
			assert.match(refusal(await call(client, "approve_plan", { id: draft.id })), /"version" is required/);
			assert.match(refusal(await call(client, "list_work_items", { limit: 1000 })), /"limit"/);
			assert.ok(refusal(await call(client, "get_work_item", { id: "i_0000000000000000" })).length > 0);
			assert.ok(refusal(await call(client, "retry_work_item", { id: draft.id })).length > 0);
			assert.equal(read(await call(client, "get_work_item", { id: draft.id })).state, "draft");
			await assert.rejects(client.callTool({ name: "delete_everything", arguments: {} }), /no tool named/);

			// A token without the scope is told which to make, by each tool that needs another.
			const reading = await connect(reader, "192.0.2.2");
			clients.push(reading);
			assert.equal((await reading.listTools()).tools.length, 11);
			assert.equal(read(await call(reading, "get_work_item", { id: draft.id })).id, draft.id);
			assert.match(refusal(await call(reading, "cancel_work_item", { id: draft.id })), /items:act/);
			assert.match(refusal(await call(reading, "merge_work_item", { id: draft.id, head: "abc" })), /items:merge/);
			assert.match(
				refusal(await call(reading, "file_work_item", { repository: { id: repo.id }, title: "No", body: "No." })),
				/items:create/,
			);
			assert.equal(read(await call(reading, "get_work_item", { id: draft.id })).state, "draft");
			// One that may only file still connects: it is a known token.
			const filing = await connect(filer, "192.0.2.3");
			clients.push(filing);
			assert.match(refusal(await call(filing, "list_work_items")), /items:read/);
		});

		await part("a token that is not good answers 401, whatever is asked", async () => {
			const unknown = `wlp_${auth.profile.uid}.${randomBytes(32).toString("base64url")}`;
			const stranger = `wlp_nobody.${randomBytes(32).toString("base64url")}`;
			const refused = async (response: Response) => {
				assert.equal(response.status, 401);
				assert.match(response.headers.get("www-authenticate") ?? "", /^Bearer\b/);
				assert.equal((await response.json()).code, "invalid_token");
			};
			await refused(await send(null, "192.0.2.10"));
			await refused(await send("not-a-token", "192.0.2.11"));
			await refused(await send(unknown, "192.0.2.12"));
			await refused(await send(stranger, "192.0.2.13"));
			await refused(await send(null, "192.0.2.14", undefined, "GET"));
			const listing = { jsonrpc: "2.0", id: 2, method: "tools/list" };
			await refused(await send(unknown, "192.0.2.15", listing));
			const calling = {
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "list_work_items", arguments: {} },
			};
			await refused(await send(unknown, "192.0.2.16", calling));
			await refused(await send(unknown, "192.0.2.17", { jsonrpc: "2.0", method: "notifications/initialized" }));
			await assert.rejects(connect(unknown, "192.0.2.18"));
			// A revoked token stops working at once.
			const short = await user.createApiToken({ name: "short", scopes: ["items:read"] });
			assert.equal((await send(short.secret, "192.0.2.19")).status, 200);
			await user.revokeApiToken(short.token.id);
			await refused(await send(short.secret, "192.0.2.19"));
		});

		await part("the transport answers as a server without sessions does", async () => {
			const started = await send(owner, "192.0.2.30");
			assert.equal(started.status, 200);
			assert.match(started.headers.get("content-type") ?? "", /^application\/json/);
			assert.equal(started.headers.get("mcp-session-id"), null);
			const hello = await started.json();
			assert.equal(hello.result.protocolVersion, "2025-06-18");
			assert.deepEqual(hello.result.capabilities, { tools: {} });
			assert.equal(
				(await send(owner, "192.0.2.30", { jsonrpc: "2.0", method: "notifications/initialized" })).status,
				202,
			);
			for (const method of ["GET", "DELETE"]) {
				const response = await send(owner, "192.0.2.30", undefined, method);
				assert.equal(response.status, 405, method);
				assert.equal(response.headers.get("allow"), "POST");
			}
			const garbled = await fetch(base + "/mcp", {
				method: "POST",
				headers: { ...MCP_HEADERS, authorization: "Bearer " + owner, "x-ingress-ip": "192.0.2.30" },
				body: "{",
			});
			assert.equal(garbled.status, 400);
			assert.equal((await garbled.json()).error.code, -32700);
			// A client that gets a 401 looks for an OAuth sign-in: there is none, and it is told so in JSON.
			for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server"]) {
				const response = await fetch(base + path);
				assert.equal(response.status, 404, path);
				assert.equal((await response.json()).code, "not_found");
			}
		});

		await part("/mcp and /api share an address's budget of invalid tokens", async () => {
			const ip = "192.0.2.40";
			const bad = `wlp_${auth.profile.uid}.${randomBytes(32).toString("base64url")}`;
			const api = (bearer: string) =>
				fetch(base + "/api/items", { headers: { authorization: "Bearer " + bearer, "x-ingress-ip": ip } });
			assert.equal((await send(bad, ip)).status, 401);
			assert.equal((await api(bad)).status, 401);
			for (const response of [await send(bad, ip), await api(bad), await send(owner, ip)]) {
				assert.equal(response.status, 429);
				assert.match(response.headers.get("retry-after") ?? "", /^[1-9]\d*$/);
			}
			assert.equal((await send(owner, "192.0.2.41")).status, 200);
		});
	} catch (error) {
		console.error(logs.join("").slice(-4000));
		throw error;
	}
});
