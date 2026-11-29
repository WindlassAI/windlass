/**
 * The platform's HTTP API for scripts, authorised by a user's API token (api-tokens.ts) and nothing
 * else. Each route is one call of items-api.ts, which holds what the API does; this file is the HTTP
 * around it: paths, bodies, the per-address budgets and the answers.
 *
 *   POST /api/items                 files a work item: the body is `CreateItemInput` as JSON, without
 *                                   `idempotencyKey`. Answers 201 with the `ItemSummary`. `items:create`.
 *   GET /api/items                  the user's items, newest filed first: `{ items, next, changed }`.
 *                                   Query: `repository`, `state`, `since`, `limit`, `cursor`. `items:read`.
 *   GET /api/items/<id>             the item's page, `ItemView`. `items:read`.
 *   POST /api/items/<id>/actions    does what the item's page offers: the body is `{ "action": … }`
 *                                   with the action's fields. Answers 200 with the `ItemSummary` after
 *                                   it. `items:act`, or `items:merge` for "merge".
 *   GET /api/items/<id>/attachments/<aid>   redirects to a screenshot for a minute. `items:read`.
 *
 * On both POST routes the `Idempotency-Key` header is the request's key: the same request sent again
 * is not done again, and the same key with another body is refused (409, `idempotency_key_reused`).
 * Errors answer `{ code, message }`, with `field` where one input is at fault and `Retry-After` where
 * waiting helps.
 */

import { bearerOf } from "./api-tokens.js";
import { describeError } from "./auth.js";
import { config } from "./config.js";
import { AddressBudget, clientAddress, rateLimited } from "./http-limits.js";
import { ApiProblem, itemsApi } from "./items-api.js";

const requests = new AddressBudget(config.httpLimits.apiAddress);
const failures = new AddressBudget(config.httpLimits.apiFailures);
const ITEMS_PATH = "/api/items";
/** The largest body taken: an item's text and criteria at their limits, with room. */
const MAX_BODY_BYTES = 128 * 1024;
const ROUTES =
	"Use GET or POST /api/items, GET /api/items/<id>, POST /api/items/<id>/actions, or GET /api/items/<id>/attachments/<aid>.";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
	Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

const wait = (seconds: number) => `Wait ${seconds} ${seconds === 1 ? "second" : "seconds"} and try again.`;

function problem({ status, code, message, more }: ApiProblem): Response {
	return json(
		status,
		{ code, message, ...(more.field && { field: more.field }) },
		more.retryAfter === undefined ? {} : { "retry-after": String(more.retryAfter) },
	);
}

async function readJson(request: Request): Promise<unknown> {
	const text = await request.text().catch(() => null);
	if (text === null) throw new ApiProblem(400, "bad_input", "The body could not be read.");
	if (Buffer.byteLength(text) > MAX_BODY_BYTES)
		throw new ApiProblem(413, "body_too_large", `The body is larger than ${MAX_BODY_BYTES} bytes.`);
	try {
		return JSON.parse(text);
	} catch {
		throw new ApiProblem(400, "bad_input", "The body is not JSON.");
	}
}

/**
 * Runs a request that carries an API token within the per-address budgets, which every route that
 * takes such a token shares (/api here, /mcp in mcp-route.ts): asking on one route leaves no more to
 * ask or to guess on the other. `run` says whether the token turned out not to be valid.
 */
export async function withinApiBudgets(
	request: Request,
	run: () => Promise<{ response: Response; invalid: boolean }>,
): Promise<Response> {
	const address = clientAddress(request);
	const admission = requests.take(address);
	if (admission) return rateLimited(admission, `Too many requests from your network. ${wait(admission)}`);
	// Reserve before looking up a user. Concurrent slow misses must fit in the same budget.
	const lookup = await failures.lookup(address);
	if (typeof lookup === "number")
		return rateLimited(lookup, `Too many invalid API tokens from your network. ${wait(lookup)}`);
	let invalid = false;
	try {
		const answer = await run();
		invalid = answer.invalid;
		// Without an address, charge only a known refusal, after checking the credential.
		const retry = invalid && address === null ? failures.refusal(address) : 0;
		return retry ? rateLimited(retry, `Too many invalid API tokens. ${wait(retry)}`) : answer.response;
	} finally {
		lookup(invalid);
	}
}

/** The answer to a request under /api/, or null for any other path. */
export async function apiRoute(request: Request): Promise<Response | null> {
	const url = new URL(request.url);
	const { pathname } = url;
	const one = /^\/api\/items\/([A-Za-z0-9_]{1,64})$/.exec(pathname);
	const actions = /^\/api\/items\/([A-Za-z0-9_]{1,64})\/actions$/.exec(pathname);
	const attachment = /^\/api\/items\/([A-Za-z0-9_]{1,64})\/attachments\/(a_[a-f0-9]{16})$/.exec(pathname);
	// Without work items on this deployment (WLP_ITEMS) these are unknown routes too, decided before any token is read.
	if (!config.items || (pathname !== ITEMS_PATH && !one && !actions && !attachment))
		return pathname.startsWith("/api/") ? json(404, { code: "not_found", message: "There is no such route." }) : null;
	const answer = async (): Promise<Response> => {
		const api = itemsApi(bearerOf(request) ?? "");
		const key = request.headers.get("idempotency-key");
		const { method } = request;
		if (pathname === ITEMS_PATH && method === "POST") return json(201, await api.create(await readJson(request), key));
		if (pathname === ITEMS_PATH && method === "GET")
			return json(200, await api.list(Object.fromEntries(url.searchParams)));
		if (actions && method === "POST") return json(200, await api.act(actions[1]!, await readJson(request), key));
		if (attachment && method === "GET") {
			const location = await api.attachment(attachment[1]!, attachment[2]!);
			return new Response(null, {
				status: 302,
				headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" },
			});
		}
		if (one && method === "GET") return json(200, await api.item(one[1]!));
		return json(
			405,
			{ code: "method_not_allowed", message: ROUTES },
			{ allow: pathname === ITEMS_PATH ? "GET, POST" : actions ? "POST" : "GET" },
		);
	};
	return withinApiBudgets(request, async () => {
		try {
			return { response: await answer(), invalid: false };
		} catch (error) {
			// items-api.ts throws nothing else and has logged what it could not explain: anything else is a fault of this file.
			if (!(error instanceof ApiProblem)) console.error(`[wlp] api.failed path=${pathname}: ${describeError(error)}`);
			const refusal =
				error instanceof ApiProblem
					? error
					: new ApiProblem(500, "internal_error", "The request could not be handled. Try again.");
			return { response: problem(refusal), invalid: refusal.code === "invalid_token" };
		}
	});
}
