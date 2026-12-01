/**
 * Each source's rendering of the item-update stream (updates.ts) as the item's effects: the rows the item's outbox
 * performs, with the same kinds, keys and row ids each source has always had.
 */

import type { FactoryItem } from "../factory/types.js";
import { resolvedText, type SlackEffect } from "../slack/thread.js";
import { bindingsOf, type StoredBindings } from "./bindings.js";
import type { BindingOf, SourceId } from "./types.js";
import type { EndNote, NoticeKind } from "./issue.js";
import type { LinearChange } from "./linear.js";
import type { ItemUpdate } from "./updates.js";
import { endedUnchanged } from "./wording.js";

export type LinearEffect = { kind: "linear_write" } & LinearChange;
/**
 * A Jira issue (jira.ts): the one status comment edited in place on every update (its row replaced), a notice when
 * someone must act (once per occurrence, as on a code-host issue), and a forward status move when the work starts and
 * when it is merged (once each).
 */
export type JiraEffect = { kind: "jira_comment" } & (
	| { write: "status"; key: "status"; revision: number; note?: EndNote }
	| { write: "notice"; key: string; notice: NoticeKind; question?: string; note?: EndNote }
	| { write: "move"; key: "move:started" | "move:done"; to: "started" | "done" }
);
/**
 * A code-host issue (issue.ts): the 👀 on the trigger, the one status comment edited in place, a notice when someone
 * must act (once per occurrence: the question, or the revision that handed over or failed), and registering an issue
 * again when its failed item runs again. `note`: what the update that ended or reopened the item said.
 */
export type IssueEffect =
	| { kind: "feedback_ack"; key: string }
	| { kind: "issue_comment"; key: "link"; revision: number; note?: EndNote }
	| { kind: "issue_notice"; key: string; notice: NoticeKind; question?: string; note?: EndNote }
	/**
	 * Closes the issue as completed when its item ended done with no pull request, as its person accepted (`no_change_claim`):
	 * a merged pull request closes it on its own, and Linear and Jira move to their done states either way.
	 */
	| { kind: "issue_close"; key: "close" }
	| { kind: "register_issue"; key: string };
export type SourceEffect = LinearEffect | JiraEffect | SlackEffect | IssueEffect;

/** What every renderer reads besides the updates: the item after them and its page. */
interface Rendering {
	updates: readonly ItemUpdate[];
	next: FactoryItem;
	url: string;
}

/**
 * Whether the plan or question at `index` replaces one that closed with no one's answer earlier in the same updates (the
 * plan critic giving way to the owner's review, say). Its person was told already, so the new one only moves the status.
 */
const replacesUnanswered = (updates: readonly ItemUpdate[], index: number) =>
	updates.slice(0, index).some(update => update.kind === "question_resolved" && update.how === "closed");

/**
 * Whether the question resolved at `index` closed with no one's answer and a plan or question replaces it later in the
 * same updates (`replacesUnanswered`): its notice stays as it is, still true, since something waits for the person.
 */
const replacedUnanswered = (updates: readonly ItemUpdate[], index: number) => {
	const update = updates[index];
	return (
		update?.kind === "question_resolved" &&
		update.how === "closed" &&
		updates.slice(index + 1).some(later => later.kind === "plan" || later.kind === "question")
	);
};

/**
 * Upserts the status comment on every update, since each moves the status line, and posts a notice when the plan or a
 * question waits for the item's person, when it is ready for review, and when it failed. `reactionTarget`: the trigger
 * to put 👀 on (a host whose intake reacts itself has none); `registers`: the issue is registered again with the
 * repository's directory when its failed item runs again (an App's webhook is routed by it).
 */
function issueEffects(
	{ updates, next }: Rendering,
	{ reactionTarget, registers }: { reactionTarget?: string; registers: boolean },
	issueGone: boolean,
) {
	const effects: IssueEffect[] = [];
	const filed = updates.some(update => update.kind === "filed");
	if (filed && reactionTarget) effects.push({ kind: "feedback_ack", key: reactionTarget });
	const note = endNote(updates);
	if (filed || (updates.length && !issueGone))
		effects.push({ kind: "issue_comment", key: "link", revision: next.revision, ...note });
	if (!issueGone)
		for (const [index, update] of updates.entries()) {
			if ((update.kind === "plan" || update.kind === "question") && !replacesUnanswered(updates, index))
				effects.push({
					kind: "issue_notice",
					key: `${update.kind}:${update.question}`,
					notice: update.kind,
					question: update.question,
				});
			else if (update.kind === "handed_over")
				effects.push({ kind: "issue_notice", key: `ready:${next.revision}`, notice: "ready" });
			else if (update.kind === "failed")
				effects.push({ kind: "issue_notice", key: `failed:${next.revision}`, notice: "failed", ...note });
			else if (update.kind === "done" && endedUnchanged(next)) effects.push({ kind: "issue_close", key: "close" });
		}
	if (registers && updates.some(update => update.kind === "reopened" && update.from === "failed"))
		effects.push({ kind: "register_issue", key: String(next.revision) });
	return effects;
}

/** What the update that ended or reopened the item said, as an effect keeps it. */
function endNote(updates: readonly ItemUpdate[]): { note?: EndNote } {
	const ending = updates.find(
		update => update.kind === "failed" || update.kind === "cancelled" || update.kind === "reopened",
	);
	return ending && "by" in ending ? { note: { kind: ending.kind, by: ending.by, why: ending.why } } : {};
}

/**
 * The status comment on every update, a notice when the plan or a question waits, when the item is ready for review and
 * when it failed, that question's notice edited once it is answered (not when another replaces it unanswered), the pull
 * request's card whenever it or where the item stands changes, and status moves (performed in linear/app.ts, never
 * backwards).
 */
function linearEffects({ updates, next }: Rendering): LinearEffect[] {
	const writes: LinearChange[] = [];
	const note = endNote(updates);
	if (updates.length) writes.push({ key: "status", revision: next.revision, ...note });
	let card = false;
	for (const [index, update] of updates.entries()) {
		if (update.kind === "started") writes.push({ key: "start" });
		else if (update.kind === "question_resolved") {
			if (!replacedUnanswered(updates, index))
				writes.push({ key: "answered", question: update.question, how: update.how });
		} else if ((update.kind === "question" || update.kind === "plan") && !replacesUnanswered(updates, index))
			writes.push({
				key: "notice",
				id: `${update.kind}:${update.question}`,
				notice: update.kind,
				question: update.question,
			});
		else if (update.kind === "pr") {
			card = true;
			if (update.first && update.pr) writes.push({ key: "review_opened" });
		} else if (update.kind === "handed_over") {
			card = true;
			writes.push({ key: "notice", id: `ready:${next.revision}`, notice: "ready" }, { key: "review_handover" });
		} else if (update.kind === "done") {
			card = true;
			writes.push({ key: "complete" });
		} else if (update.kind === "failed") {
			card = true;
			writes.push({ key: "notice", id: `failed:${next.revision}`, notice: "failed", ...note });
		} else if (update.kind === "cancelled" || update.kind === "reworking") card = true;
	}
	if (card && next.pr) writes.push({ key: "card", revision: next.revision });
	return writes.map(write => ({ kind: "linear_write", ...write }));
}

/** The code-host issue's status and notices (`issueEffects`) as Jira comments, and the issue's status moves. */
function jiraEffects(rendering: Rendering): JiraEffect[] {
	const effects: JiraEffect[] = issueEffects(rendering, { registers: false }, false).flatMap((effect): JiraEffect[] => {
		const note = (effect.kind === "issue_comment" || effect.kind === "issue_notice") &&
			effect.note && { note: effect.note };
		if (effect.kind === "issue_comment")
			return [{ kind: "jira_comment", write: "status", key: "status", revision: effect.revision, ...note }];
		if (effect.kind === "issue_notice")
			return [
				{
					kind: "jira_comment",
					write: "notice",
					key: `notice:${effect.key}`,
					notice: effect.notice,
					...(effect.question !== undefined && { question: effect.question }),
					...note,
				},
			];
		return [];
	});
	for (const update of rendering.updates)
		if (update.kind === "started" || update.kind === "done") {
			const to = update.kind === "started" ? "started" : "done";
			effects.push({ kind: "jira_comment", write: "move", key: `move:${to}`, to });
		}
	return effects;
}

/**
 * Posts in the item's thread: its status message (edited as the item moves, alone when only the status moved), plans
 * and questions (their buttons replaced once they close), the pull request, the hand-off for review, the end, and
 * running again.
 */
function slackEffects({ updates, next }: Rendering): SlackEffect[] {
	const effects: SlackEffect[] = [];
	const add = (event: SlackEffect["event"], identity = "", extra: Partial<SlackEffect> = {}) =>
		effects.push({ kind: "slack_write", event, key: [next.id, event, identity].join(":"), ...extra });
	// A plan replaced by the person's edit of it is the same plan card, edited in place: no closing line, no new post.
	const edited = new Set(updates.flatMap(update => (update.kind === "plan" && update.edited ? [update.edited] : [])));
	for (const update of updates) {
		if (update.kind === "filed") add("started");
		else if (update.kind === "question_resolved" && edited.has(update.question)) continue;
		else if (update.kind === "question_resolved") {
			const asked = update.how !== "closed" && update.how.note ? { asked: update.how.note.slice(0, 200) } : {};
			add("resolved", update.question, { question: update.question, line: resolvedText(update.how), ...asked });
		} else if (update.kind === "question" || update.kind === "plan")
			add(update.kind, update.question, {
				question: update.question,
				...(update.kind === "plan" && update.edited && { replaces: update.edited }),
			});
		else if (update.kind === "pr" && update.pr) add("pr", String(update.pr.number));
		else if (update.kind === "handed_over") add("ready", String(next.revision));
		else if (update.kind === "reworking") add("status", String(next.revision));
		else if (update.kind === "done") add("done", String(next.revision));
		else if (update.kind === "failed" || update.kind === "cancelled" || update.kind === "reopened")
			add(update.kind, String(next.revision), { note: { kind: update.kind, by: update.by, why: update.why } });
	}
	return effects;
}

/**
 * The effects of `updates` for the sources an item is bound to. `url` is the item's page; `issueGone` that the
 * code-host issue was deleted, so its comment is not upserted again.
 */
export function sourceEffects(
	meta: StoredBindings,
	updates: readonly ItemUpdate[],
	next: FactoryItem,
	{ url, issueGone = false }: { url: string; issueGone?: boolean },
): SourceEffect[] {
	const rendering = { updates, next, url };
	return bindingsOf(meta).flatMap(binding => render(binding.ref.source, rendering, binding, issueGone));
}

const render = <S extends SourceId>(source: S, rendering: Rendering, binding: BindingOf<S>, issueGone: boolean) =>
	RENDERERS[source](rendering, binding, issueGone);

const RENDERERS: {
	[S in SourceId]: (rendering: Rendering, binding: BindingOf<S>, issueGone: boolean) => SourceEffect[];
} = {
	github: (rendering, binding, issueGone) =>
		issueEffects(rendering, { reactionTarget: binding.extra.reactionTarget, registers: true }, issueGone),
	/** GitLab's intake puts its 👀 on the trigger itself; its project hook needs no registration. */
	gitlab: (rendering, _binding, issueGone) => issueEffects(rendering, { registers: false }, issueGone),
	linear: linearEffects,
	jira: jiraEffects,
	slack: slackEffects,
	/** A schedule hears nothing back. */
	schedule: () => [],
	/** A webhook only takes deliveries: nothing is posted back. */
	webhook: () => [],
};
