/**
 * The code-host issue an item was filed from, rendered one way for every host (GitHub and GitLab): the status message
 * edited in place, the notices posted when someone must act, and who asked, for refusals. The words are wording.ts's;
 * what differs by host comes from its capabilities (codehost/capabilities.ts).
 */

import { hostCaps } from "../codehost/capabilities.js";
import { marker } from "../codehost/issue-notes.js";
import { HOST_IDS, type HostId } from "../contract/github.js";
import type { FactoryItem } from "../factory/types.js";
import { bindingsOf, isFrom, type StoredBindings } from "./bindings.js";
import { sourceCaps } from "./registry.js";
import type { BindingOf } from "./types.js";
import {
	heading,
	modeLine,
	notices,
	statusLine,
	statusOf,
	type Asker,
	type Place,
	type StatusNote,
} from "./wording.js";

/** An item's tie to a code-host issue. */
export type IssueBinding = BindingOf<HostId>;

/** The code-host issue an item was filed from, if any. */
export const codeHostIssue = (meta: StoredBindings): IssueBinding | undefined =>
	bindingsOf(meta).find((binding): binding is IssueBinding =>
		(HOST_IDS as readonly string[]).includes(binding.ref.source),
	);

/** The issue's number as the host's API takes it. */
export const issueNumber = (binding: IssueBinding) =>
	isFrom(binding, "github") ? binding.extra.number : Number(binding.ref.id);

/** How the issue asked Windlass: a label, or a comment that addressed it. */
export interface IssueTrigger {
	via: "label" | "mention";
	label: string;
}

export function triggerOf(binding: IssueBinding): IssueTrigger {
	if (isFrom(binding, "github"))
		return {
			via: binding.extra.reactionTarget?.startsWith("issue_comment:") ? "mention" : "label",
			label: binding.extra.triggerLabel ?? "windlass",
		};
	return { via: binding.extra.via === "note" ? "mention" : "label", label: "windlass" };
}

/** "remove the `windlass` label and add it back", "comment `/windlass` again". */
const againWords = (trigger: IssueTrigger) =>
	trigger.via === "mention" ? "comment `/windlass` again" : `remove the \`${trigger.label}\` label and add it back`;

/**
 * On a host where the platform writes as the connected person (GitLab), every note is that person's own: GitLab notifies
 * nobody of their own notes or of a mention of themselves. So notes are signed as Windlass and name that person
 * without a mention; the alert they get is a To-Do instead (codehost/issue-notes.ts `postOnce`).
 */
const writesAsPerson = (host: HostId | undefined) => hostCaps(host).actsAs === "user";

/** A person on the issue's host as a note names them: a mention, or the bare login where the note is their own. */
const named = (source: HostId, login: string, own: boolean) =>
	(own && writesAsPerson(source) ? "" : sourceCaps(source).handle) + login;

/** Whether `login` is the item's person, whose account writes the notes on a host that acts as the person. */
const isSender = (binding: IssueBinding, login: string) => login.toLowerCase() === binding.origin.sender.toLowerCase();

/**
 * Who asked on the issue, for a refusal: the sender as the host writes them, and how they ask again. `own`: the note is
 * written with the sender's own account (GitLab's filer is the connected person).
 */
export function askerOn(source: HostId, login: string, trigger: IssueTrigger, own = false): Asker {
	const caps = sourceCaps(source);
	return {
		who: named(source, login, own),
		source: caps.displayName,
		ask: trigger.via === "mention" ? "comment `/windlass`" : `add the \`${trigger.label}\` label`,
		again: againWords(trigger),
		link: caps.link,
	};
}

/** The issue as a place: public, worded by the repository's host. */
export function issuePlace(binding: IssueBinding, repositoryHost: HostId | undefined): Place {
	const again = againWords(triggerOf(binding));
	return {
		host: hostCaps(repositoryHost),
		public: true,
		subject: "this issue",
		retry: again,
		restart: again,
		relayed: writesAsPerson(binding.ref.source),
	};
}

/** The item's person, who filed it from the issue: "@parth", or "parth" in the notes their own account writes. */
export const ownerOn = (binding: IssueBinding) => named(binding.ref.source, binding.origin.sender, true);

/**
 * Who a fact names (updates.ts `EndCause.by`), as the issue writes them: the item's own person is its owner; someone on
 * a code host is their login there.
 */
export function personOn(binding: IssueBinding, by: string | null): string | null {
	if (!by) return null;
	if (by.startsWith("person:")) return ownerOn(binding);
	const at = by.indexOf(":");
	const host = by.slice(0, at);
	if (!(HOST_IDS as readonly string[]).includes(host)) return null;
	const login = by.slice(at + 1);
	return named(host as HostId, login, host === binding.ref.source && isSender(binding, login));
}

/** What an update that ended or reopened the item said, as effects keep it (`by` as the fact names them). */
export type EndNote = { kind: StatusNote["kind"]; by: string | null; why: string | null };

const noteOn = (binding: IssueBinding, note: EndNote | null | undefined): StatusNote | null =>
	note ? { ...note, by: personOn(binding, note.by) } : null;

/** The status message's marker: one per item. */
export const statusMarker = (itemId: string) => marker(`issue:${itemId}`);

/** The status message: whose item it is, the status line, and the mode line once. */
export function statusText(
	item: FactoryItem,
	binding: IssueBinding,
	repositoryHost: HostId | undefined,
	url: string,
	note?: EndNote | null,
): string {
	const owner = ownerOn(binding),
		place = issuePlace(binding, repositoryHost);
	const status = statusLine(statusOf(item, noteOn(binding, note)), place, owner);
	const lines = [heading(owner, url, place), `**Status:** ${status}`];
	if (binding.modeReason) lines.push(modeLine(binding.modeReason, owner));
	return lines.join("\n\n");
}

export type NoticeKind = "plan" | "question" | "ready" | "failed";

/** A notice's marker: one per item and occurrence. */
export const noticeMarker = (itemId: string, key: string) => marker(`notice:${itemId}:${key}`);

/** The notice that tells someone to act, or null when there is nothing to say (no pull request to review). */
export function noticeText(
	kind: NoticeKind,
	item: FactoryItem,
	binding: IssueBinding,
	repositoryHost: HostId | undefined,
	url: string,
	note?: EndNote | null,
): string | null {
	const place = issuePlace(binding, repositoryHost),
		owner = ownerOn(binding);
	switch (kind) {
		case "plan":
			return notices.plan(owner, url, place, item);
		case "question":
			return notices.question(owner, url, place);
		case "ready":
			return item.pr ? notices.ready(issueAuthor(binding), item.pr.number, place) : null;
		case "failed":
			return notices.failed(item.run?.stopReason ?? null, noteOn(binding, note)?.by ?? null, place);
	}
}

/** Who wrote the issue, as the host writes them: mentioned, unless the notes are written with their own account. */
export const issueAuthor = (binding: IssueBinding) =>
	named(binding.ref.source, binding.origin.author, isSender(binding, binding.origin.author));
