import type { RawAccess } from "rivetkit/db";
import { config } from "../config.js";
import type { ChoiceId, ItemQuestion, ItemView } from "../contract.js";
import type { SlackBinding } from "../factory/intake.js";
import { APPROVALS, openPlanQuestions } from "../factory/feature-plan.js";
import type { FactoryItem } from "../factory/types.js";
import type { EndNote } from "../sources/issue.js";
import { sourceCaps } from "../sources/registry.js";
import { type ModeReason, SOURCE_IDS, type SourceId } from "../sources/types.js";
import { resolution, type Resolution } from "../sources/updates.js";
import {
	costOf,
	modeLine,
	notices,
	type Place,
	requestName,
	type Status,
	type StatusNote,
	statusLine,
	statusOf,
} from "../sources/wording.js";
import {
	cut,
	escapeText,
	link,
	openButton,
	planPost,
	progressPost,
	questionPost,
	retryButton,
	slackChoices,
	type Block,
	type PostWords,
	type SlackMessage,
	type SlackPost,
	statusPost,
} from "./blocks.js";

type Event =
	| "started"
	| "plan"
	| "question"
	| "resolved"
	| "pr"
	| "ready"
	| "done"
	| "failed"
	| "cancelled"
	| "reopened"
	| "status";
/**
 * One write to the item's thread. `line`: how a question closed (our mrkdwn); `asked`: the change its person asked for
 * (their own words, shown only where details are); `note`: who and why for an ending or running again; `replaces`: the
 * plan question whose card a plan edited by its person is shown in, in place.
 */
export type SlackEffect = {
	kind: "slack_write";
	key: string;
	event: Event;
	question?: string;
	line?: string;
	asked?: string;
	note?: EndNote;
	replaces?: string;
};

// Answers said as what was done, like an approval.
const DONE: Partial<Record<ChoiceId, string>> = {
	run_single: "✓ Approved for one agent",
	orchestrate_anyway: "Asked for a plan in parts",
};

/** How a question closed, as mrkdwn. A Slack member is mentioned; Slack needs no "in Slack". */
export function resolvedText(how: Resolution): string {
	if (how === "closed") return "This question is no longer open.";
	const by =
		how.by === "web"
			? null
			: how.by.source === "slack"
				? `<@${how.by.person}>`
				: `${escapeText(how.by.person)} in ${sourceCaps(how.by.source).displayName}`;
	if (how.approved) return by ? `✓ Approved by ${by}` : "✓ Approved in Windlass";
	if (how.picked === "revise") return by ? `${by} asked for changes` : "Changes were asked for in Windlass";
	const done = how.picked && DONE[how.picked];
	if (done) return by ? `${done} by ${by}` : `${done} in Windlass`;
	const label = escapeText(how.choice ?? "");
	return by ? `Answered by ${by}: ${label}` : `Answered in Windlass: ${label}`;
}

/** How `question` closed by `fact`, as mrkdwn. A Slack press passes the presser's Slack user id, which the signature covers. */
export const resolvedLine = (question: ItemQuestion, fact: { kind: string }, slackUser?: string): string =>
	resolvedText(resolution(question, fact, slackUser ? { source: "slack", person: slackUser } : undefined));

// Separate from the versioned item snapshot: a concurrent blueprint commit cannot overwrite the root.
export const SLACK_RECEIPTS =
	"CREATE TABLE IF NOT EXISTS slack_receipts (key TEXT PRIMARY KEY, event TEXT NOT NULL, thread_ts TEXT)";
/** The messages edited later, as posted: each question's (its buttons replaced once it closes) and the status message ("status"). */
export const SLACK_MESSAGES =
	"CREATE TABLE IF NOT EXISTS slack_messages (name TEXT PRIMARY KEY, ts TEXT NOT NULL, post TEXT NOT NULL)";

type Page = Pick<ItemView, "title" | "question" | "plan" | "canRetry">;
export interface SlackIo {
	post(message: SlackPost, thread: string | null): Promise<string>;
	update(ts: string, message: SlackPost): Promise<void>;
	/** The item's page: its title, and its question with the choices the web offers now. */
	read(): Promise<Page>;
}

/** The item as its Slack posts word it. */
export interface SlackItem {
	item: FactoryItem;
	/** The Slack member linked to the item's person, who asked for it; null where the filing kept none. */
	owner: string | null;
	/** Its repository's code host. */
	host: Place["host"];
	modeReason: ModeReason | null;
}

const ownerOf = (s: SlackItem) => (s.owner ? `<@${s.owner}>` : "the person who asked");

/** A Slack thread as a place: not public (cost shown), retried with its Retry button, answered here where Slack may. */
const placeOf = (s: SlackItem, page: Page, answers = "in this thread"): Place => ({
	host: s.host,
	public: false,
	subject: "this request",
	retry: page.canRetry ? "press Retry" : null,
	restart: null,
	answers,
});

/**
 * Who a fact names (updates.ts `EndCause.by`), as Slack writes them: the item's person is mentioned where an edit names
 * them (`mention`), and not named in a new post, which would notify them of what they just did themselves.
 */
function personIn(s: SlackItem, by: string | null, mention = true): string | null {
	if (!by) return null;
	if (by.startsWith("person:")) return mention ? ownerOf(s) : null;
	const at = by.indexOf(":");
	const source = by.slice(0, at) as SourceId;
	if (!SOURCE_IDS.includes(source)) return null;
	const caps = sourceCaps(source);
	return `${escapeText(caps.handle + by.slice(at + 1))} on ${caps.displayName}`;
}
const noteIn = (s: SlackItem, note: EndNote | null | undefined, mention = true): StatusNote | null =>
	note ? { ...note, by: personIn(s, note.by, mention) } : null;

/** `line` with the item's pull request named in it linked to the pull request. */
function linked(s: SlackItem, line: string): string {
	const pr = s.item.pr;
	if (!pr) return line;
	const name = requestName(s.host, pr.number).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return line.replace(new RegExp(name, "i"), said => link(pr.url, said));
}

const uncapital = (line: string) => line.charAt(0).toLowerCase() + line.slice(1);

const EMOJI: Record<Status["kind"], string> = {
	draft: "⚪",
	working: "🔵",
	plan_waiting: "🟡",
	question_waiting: "🟡",
	pull_request: "🔵",
	ready: "🟡",
	merging: "🔵",
	done: "🟢",
	failed: "🔴",
	cancelled: "⚪",
	running_again: "🔵",
};

/** Whether the owner can answer `question` with Slack's buttons. */
const answersHere = (question: ItemQuestion, page: Page) =>
	!question.secret && question.kind !== "secret_needed" && slackChoices(question, page.plan).length > 0;

/**
 * Whether the plan `question` is approved with a button here: not while the plan's open questions hold its approval
 * (the status line says so, wording.ts `questionsFirst`), nor where its parts are confirmed in Windlass.
 */
function approvesHere(question: ItemQuestion, page: Page): boolean {
	if (!page.plan) return answersHere(question, page);
	return slackChoices(question, page.plan).some(choice => APPROVALS.has(choice.id));
}

/** The status message: where the item stands now, its mode, and its page. */
export function statusMessage(s: SlackItem, page: Page, url: string, note?: EndNote | null): SlackPost {
	const status = statusOf(s.item, noteIn(s, note));
	const question = page.question;
	const here =
		question && (status.kind === "plan_waiting" ? approvesHere(question, page) : answersHere(question, page));
	const place = placeOf(s, page, question && !here ? "in Windlass" : undefined);
	const lead = linked(s, statusLine(status, place, ownerOf(s)));
	const footer = [s.modeReason && modeLine(s.modeReason, ownerOf(s)), link(url, "Open in Windlass")].filter(Boolean);
	return statusPost(EMOJI[status.kind], { title: page.title, lead }, footer.join(" · "));
}

/** The status an event says, as of when it happened. */
function eventStatus(s: SlackItem, effect: SlackEffect): Status | null {
	const pr = s.item.pr?.number ?? null,
		cost = costOf(s.item),
		note = noteIn(s, effect.note, false);
	switch (effect.event) {
		case "pr":
			return pr === null ? null : { kind: "pull_request", pr };
		case "ready":
			return pr === null ? null : { kind: "ready", pr, cost };
		case "done":
			return { kind: "done", pr, cost };
		case "failed":
			return { kind: "failed", stop: s.item.run?.stopReason ?? null, by: note?.by ?? null };
		case "cancelled":
			return { kind: "cancelled", by: note?.by ?? null, why: note?.why ?? null };
		case "reopened":
			return { kind: "running_again", by: note?.by ?? null };
		default:
			return null;
	}
}

/** What to post for an event; null for nothing (a question that closed before its turn in the queue). */
export function postFor(s: SlackItem, page: Page, effect: SlackEffect, url: string): SlackPost | null {
	const words = (lead: string): PostWords => ({ title: page.title, lead });
	const owner = ownerOf(s);
	const open = link(url, "Open in Windlass");
	if (effect.event === "started") return statusMessage(s, page, url);
	if (effect.event === "plan" || effect.event === "question") {
		const question = page.question;
		if (!question || question.id !== effect.question) return null;
		if (effect.event === "plan" && page.plan) {
			// A plan the person edited (answered its questions, say) is shown in its card again: their note changed nothing.
			const changed = page.plan.version > 1 && !effect.replaces ? " Changed after your note." : "";
			// The post that notifies: it names the person once, the status line does not.
			// Its open questions, answered on the card or in Windlass, hold the approval: said as the status line says it.
			const waiting = statusLine(
				{ kind: "plan_waiting", questions: openPlanQuestions(page.plan).length },
				placeOf(s, page, approvesHere(question, page) ? "here" : "in Windlass"),
				owner,
			);
			const lead = `${owner}, ${uncapital(waiting)}${changed}`;
			return planPost(s.item.id, question, page.plan, url, words(lead), s.owner);
		}
		const place = placeOf(s, page, answersHere(question, page) ? "here" : "in Windlass");
		const lead = `${owner}, ${uncapital(statusLine({ kind: "question_waiting" }, place, owner))}`;
		return questionPost(s.item.id, question, url, words(lead), page.plan);
	}
	const status = eventStatus(s, effect);
	if (!status) return null;
	const place = placeOf(s, page);
	const pr = s.item.pr;
	if (status.kind === "ready" && pr) {
		const lead = linked(s, notices.readyForYou(owner, status.pr, status.cost, place));
		const review: Block = { ...openButton(pr.url, "Open pull request", true), action_id: "open_pr" };
		return progressPost(words(lead), [review, openButton(url)]);
	}
	const line = linked(s, statusLine(status, place, owner));
	if (status.kind === "failed")
		return progressPost(words(line), [...(page.canRetry ? [retryButton(s.item.id)] : []), openButton(url)]);
	return progressPost(words(`${line} · ${open}`));
}

/**
 * A closed question's message: its content kept, and what asked the person to act replaced by how it closed. The lead
 * line ("@U1, waiting for …") becomes `line`, said once; the buttons go, and so do the hints under them (answer the
 * plan's questions first, confirm parts in Windlass), which no longer ask anything.
 */
export function resolvedPost(posted: SlackPost, effect: SlackEffect, title: string): SlackPost {
	const line = effect.line ?? "This question is no longer open.";
	const said = effect.asked ? `${line}: “${escapeText(effect.asked)}”` : line;
	return {
		brief: closed(posted.brief, line, title),
		...(posted.full && { full: closed(posted.full, said, title) }),
	};
}

/**
 * `message` closed (`resolvedPost`): its lead says `line`, and nothing in it asks for a press or an answer. `title`: the
 * item's, for the fallback text notifications show; without it the text is kept.
 */
export function closed(message: SlackMessage, line: string, title?: string): SlackMessage {
	const blocks = (message.blocks ?? []).flatMap((block): Block[] => {
		if (block.type === "actions" || block.type === "context") return [];
		const text = block.text as { type?: string; text?: string } | undefined;
		// The lead is our own mrkdwn section: under the title in one ("*Title*\nlead"), or a plan's own line.
		if (block.type === "section" && text?.type === "mrkdwn") {
			const at = text.text?.startsWith("*") ? text.text.indexOf("\n") : -1;
			return [{ ...block, text: { ...text, text: at < 0 ? line : `${text.text!.slice(0, at)}\n${line}` } }];
		}
		return [stillAsks(block)];
	});
	return { text: title === undefined ? message.text : `${escapeText(cut(title, 300))}: ${line}`, blocks };
}

/** A plan card's questions without the line that asks for their answers ("Answer them here to approve the plan."). */
function stillAsks(block: Block): Block {
	if (block.type !== "rich_text") return block;
	const elements = (block.elements as Block[]).map(section => {
		const inline = section.elements as { type?: string; text?: string }[] | undefined;
		if (!inline?.some(element => element.text?.startsWith("\nAnswer them "))) return section;
		return { ...section, elements: inline.filter(element => !element.text?.startsWith("\nAnswer them ")) };
	});
	return { ...block, elements };
}

export async function performSlackWrite(
	db: Pick<RawAccess, "execute">,
	destination: Pick<SlackBinding, "threadTs">,
	s: SlackItem,
	effect: SlackEffect,
	io: SlackIo,
): Promise<void> {
	if ((await db.execute("SELECT 1 FROM slack_receipts WHERE key=?", effect.key)).length) return;
	let threadTs = destination.threadTs;
	if (effect.event !== "started") {
		const [receipt] = await db.execute<{ thread_ts: string | null }>(
			"SELECT thread_ts FROM slack_receipts WHERE event='started'",
		);
		if (!receipt) throw new Error("Slack acknowledgement pending");
		if (!receipt.thread_ts) return; // The original mapping was already unavailable at acknowledgement.
		threadTs = receipt.thread_ts;
	}
	const url = `${config.origins[0]}/items/${s.item.id}`;
	const page = await io.read();
	const kept = (name: string) =>
		db.execute<{ ts: string; post: string }>("SELECT ts, post FROM slack_messages WHERE name=?", name);
	try {
		if (effect.event === "resolved") {
			const [posted] = await kept(effect.question!);
			if (posted) await io.update(posted.ts, resolvedPost(JSON.parse(posted.post), effect, page.title));
		} else {
			const post = postFor(s, page, effect, url);
			const [replaced] = post && effect.replaces ? await kept(effect.replaces) : [];
			if (post && replaced) {
				await io.update(replaced.ts, post);
				await db.execute(
					"INSERT OR IGNORE INTO slack_messages VALUES(?,?,?)",
					effect.question,
					replaced.ts,
					JSON.stringify(post),
				);
			} else if (post) {
				const ts = await io.post(post, threadTs);
				const name = effect.event === "started" ? "status" : effect.question;
				if (name)
					await db.execute("INSERT OR IGNORE INTO slack_messages VALUES(?,?,?)", name, ts, JSON.stringify(post));
				threadTs ??= ts;
			}
		}
	} catch (error) {
		if ((error as { code?: string } | null)?.code !== "slack_unavailable") throw error;
		if (effect.event === "started") threadTs = null;
	}
	await db.execute("INSERT OR IGNORE INTO slack_receipts VALUES(?,?,?)", effect.key, effect.event, threadTs);
	if (effect.event === "started") return;
	// The status message follows the item. Only a convenience: a failed edit is not retried.
	const [status] = await kept("status");
	if (status) await io.update(status.ts, statusMessage(s, page, url, effect.note)).catch(() => {});
}
