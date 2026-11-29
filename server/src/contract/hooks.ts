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
/** The header a sender signs the raw body in, when the webhook has a signing secret: `sha256=<hex HMAC-SHA256>`. */
export const HOOK_SIGNATURE_HEADER = "x-windlass-signature";
/** The header a sender names the alert in, so repeats of it are one item (the payload's own id where a preset knows it). */
export const HOOK_DEDUPE_HEADER = "x-windlass-dedupe";

/** The payloads a webhook recognizes, by their headers and shape; anything else is `generic`. */
export const HOOK_PRESETS = ["sentry", "pagerduty", "alertmanager", "generic"] as const;
export type HookPreset = (typeof HOOK_PRESETS)[number];

/** One webhook. Its address and signing secret are shown once, when it is made; only digests are kept. */
export interface Hook {
	id: string;
	name: string;
	/** The repository its items are filed on. */
	repository: { provider: HostId; id: GithubId; owner: string; name: string };
	/** The base branch; empty: the repository's default branch when an item is filed. */
	branch: string;
	/** Quick (`single`) or Plan first (`orchestrate`). */
	mode: ItemMode;
	/** Whether deliveries must be signed (`HOOK_SIGNATURE_HEADER`). */
	signed: boolean;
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
	/** True: also make a signing secret, and refuse deliveries without a good signature. */
	signed?: boolean;
}

/** A webhook just made: `url` and `signingSecret` are shown this once. */
export interface CreatedHook {
	hook: Hook;
	url: string;
	signingSecret: string | null;
}

/** The webhook an item was filed from, as lists and the item page name it. */
export interface ItemHook {
	name: string;
}
