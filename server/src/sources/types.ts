/**
 * Work sources: the places requests come from and progress is posted back to (GitHub and GitLab issues, Linear,
 * Jira, Slack, webhooks), and the account's own schedules, which file on a timer and hear nothing back. Each has one
 * capability record (registry.ts), and shared flows decide by its flags, never by the source's id, so a source added
 * later is one record more (the `sandbox/harnesses.ts` rule).
 *
 * Browser-safe: the web generates its source words from the same records.
 */

import { type GithubId, HOST_IDS } from "../contract/github.js";

/** Every work source, in the order lists and filters show them: the code hosts' issues first. */
export const SOURCE_IDS = [...HOST_IDS, "linear", "jira", "slack", "schedule", "webhook"] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

/** Why an item filed from a source runs as it does: kept on its binding (`modeReason`), worded by wording.ts `modeLine`. */
export type ModeReason = "plan_first" | "bug" | "quick" | "plan_off";

/** What a source can do. A field is only added once something reads it. */
export interface SourceCaps {
	/** The source's name in every UI string, refusal and log line. */
	displayName: string;
	/** What one filing is: an issue, a message (which has no issue to re-read), or a run of a schedule. */
	noun: "issue" | "message" | "run";
	/** How the source writes a person's name before it: "@" for a login (GitHub, GitLab), nothing for a full name. */
	handle: "@" | "";
	/** How a person links their account there to Windlass, as an instruction: "sign in to Windlass with GitHub". Empty for a schedule and a webhook, which have no accounts. */
	link: string;
	/** Labels that ask for Quick mode. */
	quickLabels: readonly string[];
	/**
	 * Set where assigning an issue "to Windlass" is assigning it to the person's own account there (Jira): they may
	 * only be taking the issue as ordinary work, so the assignment is no choice to run someone else's text.
	 */
	assignsToPerson?: true;
	/**
	 * Someone else's filing as the agent's turn names it (`untrustedWords.source`), and the pattern that recognizes it
	 * as third-party text. Null where a filing is always its owner's own text. Whether one filing is its person's own
	 * is `ownFiling` (registry.ts).
	 */
	untrusted: { words(display: string, author: string): string; pattern: RegExp } | null;
}

/** One filing in a source: the same shape for every source. */
export interface SourceRef<S extends SourceId = SourceId> {
	source: S;
	/** The source's account the filing is in: GitHub installation, GitLab project, Linear workspace, Jira site, Slack team, the webhook. Empty for a schedule. */
	tenant: string;
	/** What an owner mapped to the repository: Linear team, Jira project, Slack channel. Null for code-host issues. */
	scope: string | null;
	/** The issue's id; Slack: the thread the request was posted in, empty when it was in none; the schedule's id; a webhook: the alert's key. */
	id: string;
	/** As the source shows it: "#12", "ENG-12"; empty for a Slack message; a schedule's name; a webhook's name in quotation marks. */
	display: string;
	url: string | null;
}

/** Facts only one source has, kept on its bindings as `extra`. Sources not listed have none. */
interface SourceExtra {
	/** The raw ids as stored (numbers or decimal strings), the issue number, content digest, reaction target and trigger label. */
	github: {
		installationId: GithubId;
		senderId: GithubId;
		number: number;
		contentDigest: string;
		triggerLabel?: string;
		reactionTarget?: string;
	};
	/** The project, and whether a label or a `/windlass` note asked. */
	gitlab: { projectId: GithubId; via: "label" | "note" };
}

/** An item's tie to a source: where it was filed from (`origin`), or later also posts to (`follower`). */
export type SourceBinding = {
	[S in SourceId]: {
		ref: SourceRef<S>;
		role: "origin" | "follower";
		/** Which filing of the issue it is; a message is filed once. */
		generation: number | "message";
		/** Only the mapping captured at admission authorizes posting (Slack's rule). */
		mappingGeneration: string | null;
		/** What the page and the first log line show. Empty names where the source keeps none. */
		/** `filer`: the linked person on the surface who filed it (contract `ItemFiler`). */
		origin: { author: string; sender: string; trusted: boolean; filer?: import("../contract.js").ItemFiler };
		trigger: { via: string | null; at: number; senderId: string } | null;
		modeReason?: ModeReason | null;
	} & (S extends keyof SourceExtra ? { extra: SourceExtra[S] } : { extra?: undefined });
}[SourceId];

/** A binding to one source, whose `extra` is that source's. */
export type BindingOf<S extends SourceId> = Extract<SourceBinding, { ref: { source: S } }>;
