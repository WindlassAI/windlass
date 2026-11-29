/**
 * The Jira issue an item was filed from, in wording.ts's sentences: the one status comment edited in place, a new
 * comment when someone must act, the issue's links, and refusals. Jira 3LO has no app user, so the project owner's
 * own account posts everything: every message starts with "Windlass:" (`Place.relayed`). Jira projects are private,
 * so the status shows cost and a question notice quotes the question.
 */

import { hostCaps } from "../codehost/capabilities.js";
import { HOST_IDS, type HostId } from "../contract/github.js";
import type { FactoryItem } from "../factory/types.js";
import type { JiraMessage, JiraRemoteLink } from "../jira/adf.js";
import type { EndNote, NoticeKind } from "./issue.js";
import { sourceCaps } from "./registry.js";
import type { BindingOf } from "./types.js";
import {
	assignedLine,
	heading,
	modeLine,
	notices,
	signed,
	statusLine,
	statusOf,
	type Asker,
	type Place,
	type StatusNote,
} from "./wording.js";

export type JiraIssueBinding = BindingOf<"jira">;

/** The repository the item works in, as the issue names it. */
export interface JiraRepo {
	host: HostId;
	/** "owner/name". */
	fullName: string;
}

/** A name or title as plain words: nothing in it can read as one of wording's marks. */
export const plainWords = (text: string, most = 80) => {
	const words = text
		.replace(/[*`[\]]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return words.length <= most ? words : `${words.slice(0, most - 1).trimEnd()}…`;
};

/** How a person asked on the issue, and asks again. */
function triggerWords(via: string | null | undefined) {
	return via === "assignment"
		? {
				ask: "assign the issue to the Jira account that connects Jira to Windlass",
				again: "assign the issue to that account again",
			}
		: { ask: "add the `windlass` label", again: "remove the `windlass` label and add it back" };
}

/** Who asked on the issue, for a refusal: their Jira name, and how they ask again. */
export function jiraAsker(name: string, via: "label" | "assignment"): Asker {
	const { ask, again } = triggerWords(via);
	return { who: plainWords(name), source: sourceCaps("jira").displayName, ask, again, link: sourceCaps("jira").link };
}

/** The issue as a place: private, written through a person's account, naming a change in full. */
export function jiraPlace(binding: JiraIssueBinding, item: FactoryItem, repo: JiraRepo): Place {
	const { again } = triggerWords(binding.trigger?.via);
	return {
		host: hostCaps(repo.host),
		public: false,
		subject: "this issue",
		retry: again,
		restart: again,
		relayed: true,
		change: { repo: repo.fullName, title: plainWords(item.task.title) },
	};
}

/** The item's person, who filed it from the issue: their Jira name. */
const ownerOn = (binding: JiraIssueBinding) => plainWords(binding.origin.sender) || "the person who filed it";

/** Who a fact names (updates.ts `EndCause.by`): the item's own person, or someone on a code host. */
function personOn(binding: JiraIssueBinding, by: string | null): string | null {
	if (!by) return null;
	if (by.startsWith("person:")) return ownerOn(binding);
	const at = by.indexOf(":"),
		host = by.slice(0, at);
	return (HOST_IDS as readonly string[]).includes(host)
		? `${plainWords(by.slice(at + 1))} on ${sourceCaps(host as HostId).displayName}`
		: null;
}

const noteOn = (binding: JiraIssueBinding, note: EndNote | null | undefined): StatusNote | null =>
	note ? { ...note, by: personOn(binding, note.by) } : null;

/** The status comment: whose item it is, the status line, the mode line, and why an assigned issue was filed. */
export function jiraStatus(
	item: FactoryItem,
	binding: JiraIssueBinding,
	repo: JiraRepo,
	url: string,
	note?: EndNote | null,
): JiraMessage {
	const owner = ownerOn(binding),
		place = jiraPlace(binding, item, repo);
	const lines = [
		heading(owner, url, place),
		`**Status:** ${statusLine(statusOf(item, noteOn(binding, note)), place, owner)}`,
	];
	if (binding.modeReason) lines.push(modeLine(binding.modeReason, owner, "the Bug issue type or `bug` label"));
	if (binding.trigger?.via === "assignment") lines.push(assignedLine(sourceCaps("jira").displayName));
	return { lines };
}

/** A notice for someone who must act, mentioning the item's person; null when there is nothing to say. */
export function jiraNotice(
	kind: NoticeKind,
	item: FactoryItem,
	binding: JiraIssueBinding,
	repo: JiraRepo,
	url: string,
	note?: EndNote | null,
): JiraMessage | null {
	const owner = ownerOn(binding),
		place = jiraPlace(binding, item, repo);
	const mention = binding.trigger?.senderId ? { mention: { text: owner, id: binding.trigger.senderId } } : {};
	switch (kind) {
		case "plan":
			return { lines: [notices.plan(owner, url, place, item)], ...mention };
		case "question":
			return {
				lines: [notices.question(owner, url, place)],
				...(item.question && { quote: item.question.text.slice(0, 2000) }),
				...mention,
			};
		case "ready":
			return item.pr ? { lines: [notices.ready(owner, item.pr.number, place)], ...mention } : null;
		case "failed":
			return {
				lines: [notices.failed(item.run?.stopReason ?? null, noteOn(binding, note)?.by ?? null, place)],
				...mention,
			};
	}
}

/** A refusal for the person who asked: one comment, signed, mentioning them when their account is known. */
export function jiraRefusal(text: string, asker: Asker, accountId: string | null, href?: string): JiraMessage {
	return {
		lines: [signed({ relayed: true }, text), ...(href ? [`[Link your Jira account](${href})`] : [])],
		...(accountId && asker.who && { mention: { text: asker.who, id: accountId } }),
	};
}

/** The issue's links: the item's page, and its pull request once it has one. */
export function jiraLinks(item: FactoryItem, binding: JiraIssueBinding, repo: JiraRepo, url: string): JiraRemoteLink[] {
	const ended = item.state === "done" || item.state === "failed" || item.state === "cancelled";
	const place = jiraPlace(binding, item, repo);
	const summary = statusLine(statusOf(item), place, ownerOn(binding)).replace(/`/g, "");
	const links: JiraRemoteLink[] = [
		{
			globalId: `windlass:item:${item.id}`,
			url,
			title: `Windlass: "${plainWords(item.task.title)}"`,
			summary,
			resolved: ended,
		},
	];
	if (item.pr)
		links.push({
			globalId: `windlass:change:${item.id}`,
			url: item.pr.url,
			title: `${repo.fullName}${place.host.request.mark}${item.pr.number} "${plainWords(item.task.title)}"`,
			summary: `${place.host.request.noun[0]!.toUpperCase()}${place.host.request.noun.slice(1)} by Windlass`,
			resolved: ended,
		});
	return links;
}
