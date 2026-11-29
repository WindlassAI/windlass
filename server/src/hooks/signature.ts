/**
 * How a webhook delivery's signature is checked, for each signer (contract/hooks.ts HOOK_SIGNERS). Pure.
 *
 *   windlass   X-Windlass-Timestamp: <unix seconds>, X-Windlass-Signature: sha256=<hex HMAC-SHA256 of
 *              "<timestamp>.<raw body>">. The timestamp must be within HOOK_SIGNATURE_WINDOW_MS of now.
 *   sentry     Sentry-Hook-Signature: <hex HMAC-SHA256 of the raw body> under the integration's client secret.
 *              Sentry's timestamp header is not signed, so it proves nothing and is not read.
 *   pagerduty  X-PagerDuty-Signature: v1=<hex HMAC-SHA256 of the raw body>, several comma-separated while a secret
 *              is rotated. The signed body's `event.occurred_at` must be at most PAGERDUTY_AGE_MS old.
 *
 * A good signature also gives `digest`, the HMAC itself, and `keepMs`: how long the caller keeps it to refuse the
 * same delivery sent again. For a timed signature that is as long as it can pass the time check; Sentry's has no
 * time, so it is kept for a day.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { HOOK_SIGNATURE_WINDOW_MS, type HookSigner } from "../contract.js";
import { isRecord } from "../util.js";

/** How old a PagerDuty event may be: its retries stay within this. */
export const PAGERDUTY_AGE_MS = 60 * 60_000;
/** How long a signature without a time is remembered. */
export const UNTIMED_KEEP_MS = 24 * 60 * 60_000;

/** The headers each signer's check reads, by lower-case name: the route forwards these. */
export const SIGNATURE_HEADERS = [
	"x-windlass-signature",
	"x-windlass-timestamp",
	"sentry-hook-signature",
	"x-pagerduty-signature",
] as const;

export type SignatureResult = { ok: true; digest: string; keepMs: number } | { ok: false; message: string };

const HEX = /^[a-f0-9]{64}$/i;

function hmac(secret: string, ...parts: Buffer[]): Buffer {
	const mac = createHmac("sha256", secret);
	for (const part of parts) mac.update(part);
	return mac.digest();
}

/** Whether `given` (hex) is `expected`, in constant time. */
const same = (given: string, expected: Buffer) =>
	HEX.test(given) && timingSafeEqual(Buffer.from(given, "hex"), expected);

const MISMATCH: Record<HookSigner, string> = {
	windlass:
		"The signature does not match. Send X-Windlass-Timestamp: <Unix seconds> and X-Windlass-Signature: sha256=<hex HMAC-SHA256 of the timestamp, a dot and the raw body>, under this webhook's signing secret.",
	sentry:
		"The signature does not match. This webhook checks Sentry-Hook-Signature with the client secret of your Sentry integration. Paste that secret again if it changed.",
	pagerduty:
		"The signature does not match. This webhook checks X-PagerDuty-Signature with the secret of your PagerDuty webhook subscription. Paste that secret again if it changed.",
};

/** Whether `body` is signed by `signer` under `secret`, as the delivery's `header`s say. `now` in ms. */
export function checkSignature(
	signer: HookSigner,
	secret: string,
	body: Buffer,
	header: (name: string) => string | null,
	now: number,
): SignatureResult {
	const refuse = (message = MISMATCH[signer]): SignatureResult => ({ ok: false, message });
	if (signer === "windlass") {
		const stamp = header("x-windlass-timestamp")?.trim() ?? "";
		const given = /^sha256=([a-f0-9]{64})$/i.exec(header("x-windlass-signature")?.trim() ?? "")?.[1];
		if (!/^\d{1,12}$/.test(stamp) || !given) return refuse();
		const expected = hmac(secret, Buffer.from(`${stamp}.`), body);
		if (!same(given, expected)) return refuse();
		// Checked after the signature, so only someone with the secret learns that the time was the trouble.
		if (Math.abs(now - Number(stamp) * 1000) > HOOK_SIGNATURE_WINDOW_MS)
			return refuse(
				"The X-Windlass-Timestamp is more than 5 minutes from now. Sign each delivery when it is sent, with the current time.",
			);
		return { ok: true, digest: expected.toString("hex"), keepMs: 2 * HOOK_SIGNATURE_WINDOW_MS };
	}
	const expected = hmac(secret, body);
	if (signer === "sentry") {
		if (!same(header("sentry-hook-signature")?.trim() ?? "", expected)) return refuse();
		return { ok: true, digest: expected.toString("hex"), keepMs: UNTIMED_KEEP_MS };
	}
	const signatures = (header("x-pagerduty-signature") ?? "")
		.split(",")
		.map(part => /^v1=([a-f0-9]{64})$/i.exec(part.trim())?.[1])
		.filter((value): value is string => !!value);
	// Every one is compared, so the time taken does not say which matched.
	if (!signatures.map(given => same(given, expected)).includes(true)) return refuse();
	const occurred = occurredAt(body);
	if (occurred === null || now - occurred > PAGERDUTY_AGE_MS || occurred - now > HOOK_SIGNATURE_WINDOW_MS)
		return refuse("The PagerDuty event is more than an hour old, or has no time, so it is not taken.");
	return { ok: true, digest: expected.toString("hex"), keepMs: PAGERDUTY_AGE_MS + HOOK_SIGNATURE_WINDOW_MS };
}

/** A PagerDuty v3 event's `event.occurred_at`, in ms; null without one. */
function occurredAt(body: Buffer): number | null {
	try {
		const payload: unknown = JSON.parse(body.toString("utf8"));
		const event = isRecord(payload) ? payload.event : undefined;
		const at = isRecord(event) && typeof event.occurred_at === "string" ? Date.parse(event.occurred_at) : Number.NaN;
		return Number.isFinite(at) ? at : null;
	} catch {
		return null;
	}
}
