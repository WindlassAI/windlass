/**
 * The platform's MCP server for people's own clients (Claude Desktop, Claude Code, Cursor): work
 * items as tools (mcp-tools.ts), for the holder of an API token (api-tokens.ts). It is the outward
 * twin of api-routes.ts: the same token, scopes, budgets and refusals, with MCP in place of REST.
 * The MCP server the platform hands its own agents is another thing (platform-tools.ts).
 *
 *   POST /mcp     one JSON-RPC message, or a batch, answered as JSON (Streamable HTTP, no stream)
 *   GET, DELETE   405: there is no stream to open and no session to end
 *
 * The server keeps nothing between requests: each one is read by a new SDK server and transport, so
 * any node answers any request and a client needs no session id.
 *
 * Every request carries `Authorization: Bearer wlp_…`. One that is not shaped as a token is refused
 * before anything is read. Whether a token is good only its user's actor can say, so each POST asks
 * it once: a tool call by making the call, anything else (`initialize`, `tools/list`) by a one-item
 * list, which a token without `items:read` is refused as a known token. A token that is not good
 * answers 401 with `WWW-Authenticate: Bearer`, whatever the message was. Every POST therefore counts
 * against the token's budget, as every /api request does.
 *
 * There is no OAuth sign-in here yet. A client that gets a 401 looks for one under /.well-known/,
 * where the web app would answer with its page; those paths answer 404 so the client reports the
 * token instead of failing to read a page.
 *
 * A browser cannot send the header from another site: the route answers no CORS preflight.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from "@modelcontextprotocol/sdk/types.js";
import { ApiInputProblem } from "./api-input.js";
import { withinApiBudgets } from "./api-routes.js";
import { bearerOf } from "./api-tokens.js";
import { describeError } from "./auth.js";
import { config } from "./config.js";
import { ApiProblem, type ItemsApi, itemsApi } from "./items-api.js";
import { INSTRUCTIONS, MCP_TOOLS, toolArguments } from "./mcp-tools.js";

const MCP_PATH = "/mcp";
const OAUTH_DISCOVERY =
	/^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server|openid-configuration)(\/|$)/;
/** The largest body taken, as /api takes. */
const MAX_BODY_BYTES = 128 * 1024;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
	Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

const problemResponse = ({ status, code, message, more }: ApiProblem) =>
	json(
		status,
		{ code, message },
		{
			...(more.retryAfter !== undefined && { "retry-after": String(more.retryAfter) }),
			...(status === 401 && { "www-authenticate": 'Bearer realm="Windlass"' }),
		},
	);

/** What a refused call tells the model: the API's sentence, and how long to wait where waiting helps. */
function refusalText(problem: ApiProblem): string {
	const { retryAfter } = problem.more;
	// A token at its limit already says when to try again.
	if (retryAfter === undefined || problem.code === "token_rate_limited") return problem.message;
	return `${problem.message} Try again in ${retryAfter} ${retryAfter === 1 ? "second" : "seconds"}.`;
}

/** What one request learned of its token from the calls it made. */
interface Seen {
	/** The user's actor took the token, whatever it then said of the call. */
	good: boolean;
	invalid: ApiProblem | null;
}

function serverFor(api: ItemsApi, seen: Seen): Server {
	const server = new Server(
		{ name: "windlass", title: "Windlass", version: "1.0.0" },
		{ capabilities: { tools: {} }, instructions: INSTRUCTIONS },
	);
	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: MCP_TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
			name,
			title,
			description,
			inputSchema,
			annotations: { title, ...annotations },
		})),
	}));
	server.setRequestHandler(CallToolRequestSchema, async request => {
		const tool = MCP_TOOLS.find(tool => tool.name === request.params.name);
		if (!tool) throw new McpError(ErrorCode.InvalidParams, `There is no tool named ${request.params.name}.`);
		const refused = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
		try {
			const result = await tool.run(
				api,
				toolArguments(request.params.arguments),
				id => `${config.origins[0]}/items/${encodeURIComponent(id)}`,
			);
			seen.good = true;
			return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 1) }] };
		} catch (error) {
			// The arguments could not be read here, before the API was asked.
			if (error instanceof ApiInputProblem) return refused(error.message);
			if (!(error instanceof ApiProblem)) {
				console.error(`[wlp] mcp.failed tool=${tool.name}: ${describeError(error)}`);
				return refused("The request could not be handled. Try again.");
			}
			if (error.code === "invalid_token") seen.invalid = error;
			// A failure before the actor answered says nothing of the token.
			else if (error.status !== 500) seen.good = true;
			return refused(refusalText(error));
		}
	});
	return server;
}

/** Null where the token is good; otherwise why the request is refused. */
async function tokenProblem(api: ItemsApi): Promise<ApiProblem | null> {
	try {
		await api.list({ limit: 1 });
		return null;
	} catch (error) {
		const problem = error as ApiProblem;
		return problem.code === "missing_scope" ? null : problem;
	}
}

async function answer(request: Request): Promise<{ response: Response; invalid: boolean }> {
	const token = bearerOf(request);
	let api: ItemsApi;
	try {
		api = itemsApi(token ?? "");
	} catch (error) {
		return { response: problemResponse(error as ApiProblem), invalid: true };
	}
	if (request.method !== "POST")
		return {
			response: json(
				405,
				{ code: "method_not_allowed", message: "Send MCP messages with POST /mcp. This server opens no stream." },
				{ allow: "POST" },
			),
			invalid: false,
		};
	const seen: Seen = { good: false, invalid: null };
	const server = serverFor(api, seen);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
		maxRequestBodySize: MAX_BODY_BYTES,
	});
	let response: Response;
	try {
		await server.connect(transport);
		response = await transport.handleRequest(request);
	} catch (error) {
		console.error(`[wlp] mcp.failed: ${describeError(error)}`);
		response = json(500, { code: "internal_error", message: "The request could not be handled. Try again." });
	} finally {
		await server.close().catch(() => undefined);
	}
	const refusal = seen.invalid ?? (seen.good ? null : await tokenProblem(api));
	if (refusal) return { response: problemResponse(refusal), invalid: refusal.code === "invalid_token" };
	return { response, invalid: false };
}

/** The answer to a request for the MCP server, or null for any other path. */
export async function mcpRoute(request: Request): Promise<Response | null> {
	const { pathname } = new URL(request.url);
	if (OAUTH_DISCOVERY.test(pathname))
		return json(404, {
			code: "not_found",
			message: "Windlass has no OAuth sign-in for MCP clients. Send an API token: Authorization: Bearer wlp_…",
		});
	if (pathname !== MCP_PATH) return null;
	// Without work items on this deployment (WLP_ITEMS) this is an unknown route, decided before any token is read.
	if (!config.items) return json(404, { code: "not_found", message: "There is no such route." });
	return withinApiBudgets(request, () => answer(request));
}
