/**
 * Webhooks: an address another system (Sentry, PagerDuty, Grafana, a script) posts JSON to, which files a work
 * item on one repository of the account. Browser-safe.
 */

import type { GithubId, HostId } from "./github.js";
import type { ItemMode } from "./items.js";

/** The most webhooks one account keeps. */
export const MAX_HOOKS = 20;
export const MAX_HOOK_NAME_CHARS = 60;
/** Where a webhook's address begins on the platform's public URL; `<uid>.<secret>` follows. */
export const HOOKS_PATH = "/hooks/";
/** The largest body a webhook takes. */
export const MAX_HOOK_BODY_BYTES = 64 * 1024;
/**
 * Windlass's own signature: `sha256=<hex HMAC-SHA256>` of the timestamp header's value, a dot and the raw body, under
 * the webhook's signing secret. The timestamp is in Unix seconds and must be within HOOK_SIGNATURE_WINDOW_MS of now.
 */
export const HOOK_SIGNATURE_HEADER = "x-windlass-signature";
export const HOOK_TIMESTAMP_HEADER = "x-windlass-timestamp";
/** How far a signed delivery's timestamp may be from now, either way. */
export const HOOK_SIGNATURE_WINDOW_MS = 5 * 60_000;
/** The header a sender names the alert in, so repeats of it are one item (the payload's own id where a preset knows it). */
export const HOOK_DEDUPE_HEADER = "x-windlass-dedupe";

/** The payloads a webhook recognizes, by their headers and shape; anything else is `generic`. */
export const HOOK_PRESETS = ["sentry", "pagerduty", "alertmanager", "generic"] as const;
export type HookPreset = (typeof HOOK_PRESETS)[number];

/**
 * Who signs a webhook's deliveries, and so how they are checked: `windlass` with HOOK_SIGNATURE_HEADER and a secret the
 * platform makes; `sentry` with Sentry-Hook-Signature and the client secret of the owner's Sentry integration;
 * `pagerduty` with X-PagerDuty-Signature and the secret of the owner's PagerDuty webhook subscription.
 */
export const HOOK_SIGNERS = ["windlass", "sentry", "pagerduty"] as const;
export type HookSigner = (typeof HOOK_SIGNERS)[number];

/** One webhook. Its address and signing secret are shown once, when it is made; the address is kept as a digest only. */
export interface Hook {
	id: string;
	name: string;
	/** The repository its items are filed on. */
	repository: { provider: HostId; id: GithubId; owner: string; name: string };
	/** The base branch; empty: the repository's default branch when an item is filed. */
	branch: string;
	/** Quick (`single`) or Plan first (`orchestrate`). */
	mode: ItemMode;
	/** Who signs its deliveries; null: unsigned, so each delivery files a draft that waits for its owner to start it. */
	signing: HookSigner | null;
	createdAt: number;
	/** When it last took a delivery, to the minute; null before. */
	usedAt: number | null;
	/** Why its latest accepted delivery filed nothing, in a sentence; null when it filed, or before any. */
	problem: string | null;
}

export interface CreateHookInput {
	name: string;
	/** A repository the account can file on; `provider` defaults to GitHub. */
	repository: { provider?: HostId; id: GithubId };
	/** Left out or empty: the repository's default branch. */
	branch?: string;
	/** Left out: Quick. */
	mode?: ItemMode;
	/**
	 * Left out or `windlass`: a signing secret is made and shown once, and a delivery without a good signature is
	 * refused. `sentry` or `pagerduty`: the sender's own secret, given in `secret` (or later with `setHookSigning`).
	 * `none`: deliveries are not signed, so anyone who learns the address can file; each one files a draft.
	 */
	signing?: HookSigner | "none";
	/** The sender's secret, for `signing: "sentry"` or `"pagerduty"`. */
	secret?: string;
}

/** A new way of signing for a webhook: a new Windlass secret, or the sender's own secret in `secret`. */
export interface HookSigningInput {
	signing: HookSigner;
	secret?: string;
}

/** A webhook just made: `url` and `signingSecret` (for `windlass` signing) are shown this once. */
export interface CreatedHook {
	hook: Hook;
	url: string;
	signingSecret: string | null;
	/** What its owner must know about it, for an unsigned webhook; null otherwise. */
	warning: string | null;
}

/** The webhook an item was filed from, as lists and the item page name it. */
export interface ItemHook {
	name: string;
}
