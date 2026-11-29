/**
 * Where another system posts to file a work item (contract/hooks.ts):
 *
 *   POST /hooks/<uid>.<secret>   any JSON up to MAX_HOOK_BODY_BYTES. Answers 202 as soon as the delivery is
 *                                decided and saved: `{ status, message }`, where `status` is "accepted" (an item
 *                                is being filed), "repeat" (its alert's item is still open) or "ignored" (nothing
 *                                to file). The item is made afterwards.
 *
 * The address names its user, whose `user` actor decides everything (actors/user-hooks.ts): whether the address is
 * good, the signature (by the webhook's signer: Windlass, Sentry or PagerDuty) and whether the same delivery was
 * taken before, and what the payload files. Refusals answer
 * `{ code, message }`; neither an answer nor a log line carries the address or a secret.
 */

import { createClient } from "rivetkit/client";
import { isActorGone } from "../actors/internal.js";
import type { HookDelivery } from "../actors/user-hooks.js";
import { describeError } from "../auth.js";
import { config, ownEngineEndpoint } from "../config.js";
import { HOOK_DEDUPE_HEADER, HOOKS_PATH, MAX_HOOK_BODY_BYTES } from "../contract.js";
import { AddressBudget, clientAddress, rateLimited } from "../http-limits.js";
import type { Registry } from "../registry.js";
import { issueServiceToken } from "../tokens.js";
import { SIGNATURE_HEADERS } from "./signature.js";
import { hookOwner } from "./store.js";

const requests = new AddressBudget(config.httpLimits.hookAddress);
const failures = new AddressBudget(config.httpLimits.webhookRefusals);

/** The headers a preset reads to tell its sender, the dedupe header and each signer's: nothing else leaves the route. */
const FORWARDED = [
	...new Set([...SIGNATURE_HEADERS, HOOK_DEDUPE_HEADER, "sentry-hook-resource", "x-pagerduty-signature"]),
];

const json = (status: number, body: unknown) =>
	Response.json(body, { status, headers: { "cache-control": "no-store" } });

const STATUS: Record<string, number> = { invalid_hook: 401, bad_signature: 401, bad_input: 400 };

/** The raw body, or the answer that refuses it for its size. */
async function readBody(request: Request): Promise<Buffer | Response> {
	const tooLarge = () =>
		json(413, { code: "body_too_large", message: `The body is larger than ${MAX_HOOK_BODY_BYTES} bytes.` });
	if (Number(request.headers.get("content-length")) > MAX_HOOK_BODY_BYTES) return tooLarge();
	const chunks: Uint8Array[] = [];
	let length = 0;
	const reader = request.body?.getReader();
	try {
		while (reader) {
			const { value, done } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > MAX_HOOK_BODY_BYTES) {
				void reader.cancel().catch(() => {});
				return tooLarge();
			}
			chunks.push(value);
		}
	} catch {
		return json(400, { code: "bad_input", message: "The body could not be read." });
	} finally {
		reader?.releaseLock();
	}
	return Buffer.concat(chunks, length);
}

let client: ReturnType<typeof createClient<Registry>> | undefined;

/** The answer to a request under /hooks/, or null for any other path. */
export async function hookRoute(request: Request): Promise<Response | null> {
	const { pathname } = new URL(request.url);
	if (!pathname.startsWith(HOOKS_PATH)) return null;
	// Without webhooks on this deployment these are unknown routes, decided before any address is read.
	if (!config.items || !config.inboundHooks)
		return json(404, { code: "not_found", message: "There is no such route." });
	if (request.method !== "POST")
		return json(405, { code: "method_not_allowed", message: "Send a POST with a JSON body." });
	const address = clientAddress(request);
	const admission = requests.take(address);
	if (admission) return rateLimited(admission, "This address has reached its webhook request limit.");
	// Reserve before looking up a user. Concurrent slow misses must fit in the same budget.
	const lookup = await failures.lookup(address);
	if (typeof lookup === "number")
		return rateLimited(lookup, "This address has sent too many refused webhook requests. Try again later.");
	// Without an address, charge only a known refusal, after checking the address.
	function refusedAs(status: number, code: string, message: string) {
		const retry = address === null ? failures.refusal(address) : 0;
		return retry
			? rateLimited(retry, "Too many refused webhook requests. Try again later.")
			: json(status, { code, message });
	}
	let refused = false;
	try {
		const part = pathname.slice(HOOKS_PATH.length);
		const owner = hookOwner(part);
		if (!owner) {
			refused = true;
			return refusedAs(401, "invalid_hook", "That webhook address is not valid.");
		}
		const body = await readBody(request);
		if (body instanceof Response) return body;
		const headers: HookDelivery["headers"] = {};
		for (const name of FORWARDED) {
			const value = request.headers.get(name);
			if (value !== null) headers[name] = value.slice(0, 400);
		}
		client ??= createClient<Registry>({ endpoint: ownEngineEndpoint() });
		// The user actor takes this call from this route alone, with the address beside it.
		const user = client.user.get([owner.uid], { params: { token: issueServiceToken("hook") } });
		const receipt = await user.internalHookDeliver({ address: part, body: body.toString("base64"), headers });
		return json(202, receipt);
	} catch (error) {
		// An address that names a user with no actor is an address that is not valid: the same answer as any other, and nothing logged.
		if (isActorGone(error)) {
			refused = true;
			return refusedAs(401, "invalid_hook", "That webhook address is not valid.");
		}
		const { code, message, metadata } = (typeof error === "object" && error !== null ? error : {}) as {
			code?: unknown;
			message?: unknown;
			metadata?: { retryAfter?: number };
		};
		if (typeof code === "string" && typeof message === "string" && (error as { group?: unknown }).group !== "actor") {
			if (code === "hook_rate_limited" || code === "daily_cap")
				return rateLimited(metadata?.retryAfter ?? 60, message, code);
			if (STATUS[code]) {
				refused = code !== "bad_input";
				return refused ? refusedAs(STATUS[code], code, message) : json(STATUS[code], { code, message });
			}
		}
		// The user's actor was never reached, or failed: nothing of the address or the body is said.
		console.error(`[wlp] hook.failed: ${describeError(error)}`);
		return json(500, { code: "internal_error", message: "The delivery could not be taken. Send it again." });
	} finally {
		lookup(refused);
	}
}
