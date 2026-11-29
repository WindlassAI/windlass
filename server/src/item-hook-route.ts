import { createClient } from "rivetkit/client";
import { isActorGone } from "./actors/internal.js";
import { config, ownEngineEndpoint } from "./config.js";
import { AddressBudget, clientAddress, readBodyBytes } from "./http-limits.js";
import { hookOwner } from "./item-hooks.js";
import type { Registry } from "./registry.js";
import { issueServiceToken } from "./tokens.js";

const requests = new AddressBudget(config.httpLimits.apiAddress);
const failures = new AddressBudget(config.httpLimits.apiFailures);
const reply = (status: number, message: string, retry?: number) =>
	new Response(message, {
		status,
		headers: { "cache-control": "no-store", ...(retry && { "retry-after": String(retry) }) },
	});

export async function itemHookRoute(request: Request, path: string): Promise<Response> {
	if (!config.items || !config.itemHooks) return reply(404, "There is no such route.");
	if (request.method !== "POST") return reply(405, "Send a POST request.");
	const address = clientAddress(request);
	const delay = requests.take(address);
	if (delay) return reply(429, "Too many requests from this address.", delay);
	const lookup = await failures.lookup(address);
	if (typeof lookup === "number") return reply(429, "Too many invalid hooks. Try again later.", lookup);
	let invalid = false;
	const refuse = () => {
		invalid = true;
		const wait = address === null && failures.refusal(address);
		return wait
			? reply(429, "Too many invalid hooks. Try again later.", wait)
			: reply(401, "Invalid hook or signature.");
	};
	try {
		const owner = hookOwner(path);
		if (!owner) return refuse();
		const bytes = await readBodyBytes(request, 64 * 1024);
		if (bytes instanceof Response) return bytes;
		const client = createClient<Registry>({ endpoint: ownEngineEndpoint() });
		const user = client.user.get([owner.uid], { params: { token: issueServiceToken("api") } });
		const result = await user.internalItemHook({
			digest: owner.digest,
			body: bytes.toString("base64"),
			signature: request.headers.get("x-windlass-signature"),
			sentry: request.headers.get("sentry-hook-resource"),
			pagerduty: request.headers.has("x-pagerduty-signature"),
			dedupe: request.headers.get("x-windlass-dedupe"),
		});
		if (result === "invalid") return refuse();
		if (result === "bad_json") return reply(400, "Send a JSON body encoded in UTF-8.");
		if (result === "limited")
			return reply(429, "This hook has reached its request limit.", Math.ceil((60_000 - (Date.now() % 60_000)) / 1000));
		if (typeof result === "object")
			return reply(429, result.daily, Math.ceil((86_400_000 - (Date.now() % 86_400_000)) / 1000));
		return reply(202, "Accepted.");
	} catch (error) {
		if (isActorGone(error)) return refuse();
		return reply(503, "The webhook could not file this item. Try again later.");
	} finally {
		lookup(invalid);
	}
}
