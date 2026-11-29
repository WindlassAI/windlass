/**
 * The Linear issue an item was filed from, rendered as what is written there: the one status comment edited in place, a
 * notice when someone must act (with the plan or the question in words of its own, asking.ts: a Linear workspace is the
 * team's own, not public), how it was answered added under that notice, and the pull request's card. The words are
 * wording.ts's and asking.ts's; linear/app.ts writes them.
 */

import { hostCaps } from "../codehost/capabilities.js";
import type { SessionRepository } from "../contract/github.js";
import type { FactoryItem } from "../factory/types.js";
import { stableId, type LinearWrite, type StatusWrite } from "../linear/app.js";
import type { EndNote, NoticeKind } from "./issue.js";
import { sourceCaps } from "./registry.js";
import type { BindingOf } from "./types.js";
import type { Resolution } from "./updates.js";
import {
	answeredWords,
	askWords,
	type AskWords,
	pickedLabel,
	planHeadings,
	planWords,
	statusKeptWords,
} from "./asking.js";
import {
	cardLine,
	heading,
	modeLine,
	notices,
	requestName,
	statusLine,
	statusOf,
	type Asker,
	type Place,
	type StatusNote,
} from "./wording.js";

type LinearBinding = BindingOf<"linear">;

/**
 * What an item writes on its Linear issue, before it is worded: the status comment, a notice (once per occurrence: the
 * question, or the revision that handed over or failed), the edit of an answered question's notice, the pull request's
 * card, and the status moves (never backwards). `note`: what the update that ended or reopened the item said.
 */
export type LinearChange =
	| { key: "status"; revision: number; note?: EndNote }
	| { key: "notice"; id: string; notice: NoticeKind; question?: string; note?: EndNote }
	| { key: "answered"; question: string; how: Resolution }
	| { key: "card"; revision: number }
	| { key: StatusWrite };

/** Markdown's marks in outside text, escaped: links, images, HTML, entities, emphasis and code all read as plain text. */
const escapeMarks = (text: string) => text.replace(/([\\[\]()*_`<>#|~!&])/g, "\\$1");

/** Outside text on one line, with Markdown's marks escaped. */
const inline = (text: string) => escapeMarks(text.replace(/\s+/g, " ").trim());

/**
 * Outside text over several lines, as plain text: every mark escaped as `inline` does, and what would make a line a list
 * item or underline the line before it as a heading escaped too, keeping the lines as they were written.
 */
const plainLines = (text: string) =>
	text
		.split(/\r?\n/)
		.map(line =>
			escapeMarks(line.replace(/\s+/g, " ").trim())
				.replace(/^[-+=]/, "\\$&")
				.replace(/^(\d+)([.)])/, "$1\\$2"),
		)
		.join("\n");

/** Outside text quoted: each line its own paragraph of the quote, so no renderer joins them into one. */
const quoted = (text: string) =>
	plainLines(text.trim())
		.split("\n")
		.map(line => `> ${line}`)
		.join("\n>\n");

/**
 * A list of outside lines: each item escaped as `inline` does. asking.ts takes a line's own list mark off, so no item
 * starts with a mark that would need an escape.
 */
const list = (lines: readonly string[], more = 0) =>
	[...lines, ...(more ? [planHeadings.more(more)] : [])].map(line => `- ${inline(line)}`).join("\n");

/** The item's person, who filed it from Linear, by their Linear name. */
const ownerOf = (binding: LinearBinding) => inline(binding.origin.sender);

/** How a person on the issue files it again: the label or the assignment that filed it. */
const againWords = (via: string | null | undefined) =>
	via === "assignment"
		? "unassign Windlass from the issue and assign it again"
		: "remove the `windlass` label and add it back";
const againOf = (binding: LinearBinding) => againWords(binding.trigger?.via);

/** Who asked on a Linear issue, by their Linear name, for a refusal. `linkUrl`: where they link their Linear account. */
export function linearAsker(name: string, via: "label" | "assignment", linkUrl: string): Asker {
	return {
		who: inline(name),
		source: "Linear",
		ask: via === "assignment" ? "assign the issue to Windlass" : "add the `windlass` label",
		again: againWords(via),
		link: `[Link your Linear account in Windlass](${linkUrl})`,
		host: "GitHub",
	};
}

/** "acme/web#42": the pull request by its repository, as a Linear issue (which is in no repository) names it. */
const prName = (repository: SessionRepository, n: number) =>
	`${repository.owner}/${repository.name}${hostCaps(repository.provider).request.mark}${n}`;

/** Where a Linear item's words are written. A failed item is retried in Windlass: filing the issue again starts a new item. */
function placeOf(
	binding: LinearBinding,
	repository: SessionRepository,
	item: FactoryItem,
	title: string | null,
): Place {
	const host = hostCaps(repository.provider),
		pr = item.pr;
	return {
		host,
		public: false,
		subject: "this issue",
		retry: null,
		restart: againOf(binding),
		pr: n =>
			pr && n === pr.number
				? `[${prName(repository, n)}${title ? ` ${inline(title)}` : ""}](${pr.url})`
				: requestName(host, n),
	};
}

/** Who a fact names (updates.ts `EndCause.by`), as the issue writes them: the item's own person by name, a code-host login with its host. */
function personOn(binding: LinearBinding, by: string | null): string | null {
	if (!by) return null;
	if (by.startsWith("person:")) return ownerOf(binding);
	const at = by.indexOf(":");
	const source = by.slice(0, at);
	return source === "github" || source === "gitlab"
		? `${inline(by.slice(at + 1))} on ${sourceCaps(source).displayName}`
		: null;
}

const noteOn = (binding: LinearBinding, note: EndNote | null | undefined): StatusNote | null =>
	note ? { ...note, by: personOn(binding, note.by) } : null;

/** What the item's writes are worded from. `title`: its pull request's title at the code host, if it has one. */
export interface LinearScene {
	item: FactoryItem;
	binding: LinearBinding;
	repository: SessionRepository;
	url: string;
	title: string | null;
}

/** The status comment: whose item it is, the status line, and the mode line once. */
export function statusText({ item, binding, repository, url, title }: LinearScene, note?: EndNote | null): string {
	const owner = ownerOf(binding);
	const status = statusOf(item, noteOn(binding, note));
	const line = statusLine(status, placeOf(binding, repository, item, title), owner);
	const kept = status.kind === "failed" || status.kind === "cancelled" ? ` ${statusKeptWords}` : "";
	const lines = [heading(owner, url), `**Status:** ${line}${kept}`];
	if (binding.modeReason) lines.push(modeLine(binding.modeReason, owner));
	return lines.join("\n\n");
}

/** The plan under its notice: its goal, parts, checks, budget and open questions, or the planner's case for one piece. */
function planDetail(item: FactoryItem): string {
	const plan = item.featurePlan;
	if (!plan) return "";
	const words = planWords(plan, item.question);
	const sections = [`**${planHeadings.goal}** ${inline(words.goal)}`];
	if (words.single !== null) sections.push(`**${planHeadings.single(words.count)}**`, quoted(words.single));
	if (words.parts.shown.length)
		sections.push(`**${planHeadings.parts(words.count)}**`, list(words.parts.shown, words.parts.more));
	if (words.checks.shown.length)
		sections.push(`**${planHeadings.checks}**`, list(words.checks.shown, words.checks.more));
	if (words.budget) sections.push(`**${planHeadings.budget}** ${planHeadings.upTo(words.budget)}`);
	if (words.questions.length)
		sections.push(`**${planHeadings.questions(words.questions.length)}**`, list(words.questions));
	return sections.join("\n\n");
}

/** A question under its notice: what is needed in plain words, the secret by name, the agent's own words, the choices. */
function questionDetail(words: AskWords): string {
	const sections = [words.lead];
	if (words.secret) sections.push(`**Secret:** \`${words.secret}\``);
	// What an agent or someone else wrote: plain text, never a live link or image.
	if (words.quote) sections.push(`**${inline(words.quote.label)}:**`, quoted(words.quote.text));
	if (words.choices.length) sections.push(`**${planHeadings.choices}**`, list(words.choices));
	return sections.join("\n\n");
}

/** A notice that tells someone to act, with what they act on; null when there is nothing to say (no pull request to review). */
export function noticeText(
	kind: NoticeKind,
	{ item, binding, repository, url, title }: LinearScene,
	note?: EndNote | null,
): string | null {
	const owner = ownerOf(binding),
		place = placeOf(binding, repository, item, title);
	const withDetail = (notice: string, detail: string) => (detail ? `${notice}\n\n${detail}` : notice);
	switch (kind) {
		case "plan":
			return withDetail(notices.plan(owner, url, place, item), planDetail(item));
		case "question": {
			const question = item.question;
			const pr = item.pr ? place.pr!(item.pr.number) : null;
			return withDetail(
				notices.question(owner, url, place),
				question ? questionDetail(askWords(question, place.host, pr, inline)) : "",
			);
		}
		case "ready":
			return item.pr ? notices.ready(owner, item.pr.number, place) : null;
		case "failed":
			return notices.failed(item.run?.stopReason ?? null, noteOn(binding, note)?.by ?? null, place);
	}
}

/** How the plan or a question was answered, added under its notice: the person by name, their choice and their note. */
function answeredText(how: Resolution, owner: string): string {
	const choice = how === "closed" ? null : pickedLabel(how);
	const line = `**${answeredWords(how, owner, choice === null ? null : inline(choice))}**`;
	return how !== "closed" && how.note ? `${line}\n\n${quoted(how.note)}` : line;
}

/** The pull request's card: named by its repository, number and title, with where it stands. */
function card({ item, repository, title }: LinearScene): LinearWrite | null {
	if (!item.pr) return null;
	const name = prName(repository, item.pr.number);
	return {
		key: "attachment",
		url: item.pr.url,
		title: (title ? `${name} ${title.replace(/\s+/g, " ").trim()}` : name).slice(0, 250),
		subtitle: cardLine(statusOf(item)),
	};
}

/** A notice's comment: a question's is keyed by the question alone, so that answering it edits that comment. */
const noticeComment = (itemId: string, write: Extract<LinearChange, { key: "notice" | "answered" }>) =>
	stableId(
		`${itemId}:${write.question !== undefined ? `ask:${write.question}` : `notice:${write.key === "notice" ? write.id : ""}`}`,
	);

/** What `write` comes to on the issue now, worded from the item as it is; null when there is nothing to write. */
export function linearWrite(write: LinearChange, scene: LinearScene): LinearWrite | null {
	const { item, binding } = scene;
	switch (write.key) {
		case "status":
			return {
				key: "comment",
				commentId: stableId(`${item.id}:status`),
				body: statusText(scene, write.note),
				edit: true,
			};
		case "notice": {
			const body = noticeText(write.notice, scene, write.note);
			return body ? { key: "comment", commentId: noticeComment(item.id, write), body } : null;
		}
		case "answered":
			// Only the item's own person answers, in Windlass or from a source: they are named, wherever they answered.
			return {
				key: "append",
				commentId: noticeComment(item.id, write),
				text: answeredText(write.how, ownerOf(binding)),
			};
		case "card":
			return card(scene);
		default:
			return { key: write.key };
	}
}

/** Whether a write names the pull request, so its title is read from the code host first. */
export const namesPullRequest = (write: LinearChange) =>
	write.key === "status" ||
	write.key === "card" ||
	(write.key === "notice" && (write.notice === "ready" || write.notice === "question"));
