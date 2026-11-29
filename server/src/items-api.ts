/**
 * The items API as functions: what a holder of an API token (api-tokens.ts) may do with work items.
 * api-routes.ts serves these over HTTP; anything else on this server that takes the same token (an
 * MCP server, another integration) calls them directly, with no HTTP in between.
 *
 *   create   files an item (`items:create`)
 *   list     the user's items, a page at a time, or what changed since a mark (`items:read`)
 *   item     one item's page (`items:read`)
 *   act      one of the item page's actions (`items:act`), or its Merge (`items:merge`)
 *   attachment  a short-lived link to a screenshot (`items:read`)
 *
 * The token names its user, whose `user` actor decides everything: whether the token is good, what
 * it is charged, and the item, by the code path the web's own actions take. A refusal is thrown as
 * an `ApiProblem`, worded for a developer: the web's wording is kept where it says the same.
 */

import { createClient } from "rivetkit/client";
import { isActorGone } from "./actors/internal.js";
import { tokenOwner } from "./api-tokens.js";
import { describeError } from "./auth.js";
import { ownEngineEndpoint } from "./config.js";
import { type ApiItemList, type ItemSummary, type ItemView, MAX_IDEMPOTENCY_KEY_CHARS } from "./contract.js";
import type { Registry } from "./registry.js";
import { issueServiceToken } from "./tokens.js";
import { isRecord } from "./util.js";

/** A refusal: the HTTP status it answers with, the stable `code`, and a message fit to show. */
export class ApiProblem extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		/** `field`: the input at fault. `retryAfter`: seconds until trying again can work. */
		readonly more: { field?: string; retryAfter?: number } = {},
	) {
		super(message);
		this.name = "ApiProblem";
	}
}

export interface ItemsApi {
	/** `item` is `CreateItemInput` without its key. The same key again answers with the item it made. */
	create(item: unknown, idempotencyKey?: string | null): Promise<ItemSummary>;
	/** `query`: `repository`, `state`, `since`, `limit` and `cursor`, each as text or as its own type. */
	list(query?: unknown): Promise<ApiItemList>;
	item(id: string): Promise<ItemView>;
	/** `action` is `{ action: "<name>", …its fields }` (api-input.ts). The same key again does not act again. */
	act(id: string, action: unknown, idempotencyKey?: string | null): Promise<ItemSummary>;
	/** Where the screenshot can be read for the next minute. */
	attachment(id: string, attachment: string): Promise<string>;
}

const STATUS: Record<string, number> = {
	invalid_token: 401,
	missing_scope: 403,
	web_only: 403,
	item_not_found: 404,
	idempotency_key_reused: 409,
	item_conflict: 409,
	gitlab_merge_refused: 409,
	github_not_connected: 409,
	token_rate_limited: 429,
	// The code host did not answer: the same request can work in a moment.
	github_unreachable: 503,
	github_failed: 503,
};
/** Seconds to wait where the refusal itself names none. */
const RETRY_AFTER: Record<string, number> = { github_unreachable: 30, github_failed: 30 };
/** Where the API says a refusal its own way, whatever the web is told. */
const WORDS: Record<string, string> = {
	bad_idempotency_key: `The idempotency key must be text of 1 to ${MAX_IDEMPOTENCY_KEY_CHARS} characters. Leave it out to send without one.`,
};

/** What a failed call comes to. `call` is named in the log only: nothing of the token or the input is. */
function problemOf(error: unknown, call: string): ApiProblem {
	if (error instanceof ApiProblem) return error;
	// A token that names a user with no actor is a token that is not valid: the same answer as any other, and nothing logged.
	if (isActorGone(error)) return new ApiProblem(401, "invalid_token", "That API token is not valid.");
	const { group, code, message, metadata } = isRecord(error) ? error : ({} as Record<string, unknown>);
	// A UserError of the user's actor says what is wrong in its words; an error of the engine's own (group "actor") does not.
	if (typeof code === "string" && code !== "internal_error" && typeof message === "string" && group !== "actor") {
		const meta = isRecord(metadata) ? metadata : {};
		const retryAfter = typeof meta.retryAfter === "number" ? meta.retryAfter : RETRY_AFTER[code];
		return new ApiProblem(
			STATUS[code] ?? 400,
			code,
			WORDS[code] ?? (typeof meta.api === "string" ? meta.api : message),
			{
				...(typeof meta.field === "string" && { field: meta.field }),
				...(retryAfter !== undefined && { retryAfter }),
			},
		);
	}
	// The user's actor was never reached, or failed. An attachment's failure can carry its link, so it is not written out.
	console.error(
		`[wlp] api.failed call=${call}: ${call === "attachment" ? "attachment request failed" : describeError(error)}`,
	);
	return new ApiProblem(500, "internal_error", "The request could not be handled. Try again.");
}

/**
 * The API for the holder of `token`. Throws `ApiProblem` at once for anything not shaped as a token;
 * every call throws `ApiProblem` and nothing else.
 */
export function itemsApi(token: string): ItemsApi {
	const owner = tokenOwner(token);
	if (!owner) throw new ApiProblem(401, "invalid_token", "Send an API token: Authorization: Bearer wlp_…");
	async function call<T>(name: string, run: (user: ReturnType<typeof userOf>) => Promise<T>): Promise<T> {
		try {
			return await run(userOf(owner!.uid));
		} catch (error) {
			throw problemOf(error, name);
		}
	}
	return {
		create: (item, idempotencyKey) =>
			call("create", user =>
				user.internalApiCreateItem({
					token,
					item: (isRecord(item) ? { ...item, idempotencyKey: idempotencyKey ?? undefined } : item) as never,
				}),
			),
		list: query => call("list", user => user.internalApiItems({ token, query })),
		item: id => call("item", user => user.internalApiItem({ token, id })),
		act: (id, action, idempotencyKey) =>
			call("act", user =>
				user.internalApiAct({ token, id, body: action, idempotencyKey: idempotencyKey ?? undefined }),
			),
		attachment: (id, attachment) =>
			call("attachment", user => user.internalApiItemAttachment({ token, id, attachment })),
	};
}

// The user actor takes these calls with the "api" service token alone, and the caller's token beside them.
function userOf(uid: string) {
	const client = createClient<Registry>({ endpoint: ownEngineEndpoint() });
	return client.user.get([uid], { params: { token: issueServiceToken("api") } });
}
