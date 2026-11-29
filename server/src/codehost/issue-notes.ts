/**
 * What the platform writes on a code-host issue, the same way on every host: one marked comment edited in place (the
 * item's status) and marked comments posted once (notices and refusals). A marker is the comment's first line, an HTML
 * comment that the host does not show; only a comment that is the platform's own (`isOwn`) counts as written.
 */

import type { CodeHost } from "./types.js";

type IssueComments = Pick<
	CodeHost<unknown, unknown, unknown>,
	"listIssueComments" | "createIssueComment" | "updateIssueComment" | "addTodo"
>;

/** One issue, with a token for it and the test for the platform's own comments. */
export interface IssueWriter {
	host: IssueComments;
	token: string;
	repo: { owner: string; name: string };
	issue: number;
	isOwn(comment: { author: string; person: { id: number | string } | null }): boolean;
}

/** `<!-- windlass-<what> -->`: the first line of a marked comment. */
export const marker = (what: string) => `<!-- windlass-${what} -->`;

async function ownMarked(w: IssueWriter, mark: string) {
	const comments = await w.host.listIssueComments(w.token, w.repo.owner, w.repo.name, w.issue, true);
	return comments.find(comment => w.isOwn(comment) && comment.body.startsWith(mark + "\n"));
}

/**
 * Posts `body` under `mark`, unless the platform's comment with that marker is already there. `alert`: the comment asks
 * the person whose account writes it to act; where the host has a to-do list (`addTodo`) the issue goes on it first,
 * once with the comment, since a comment by their own account notifies them of nothing.
 */
export async function postOnce(w: IssueWriter, mark: string, body: string, alert = false): Promise<void> {
	if (await ownMarked(w, mark)) return;
	if (alert) await w.host.addTodo?.(w.token, w.repo.owner, w.repo.name, w.issue);
	await w.host.createIssueComment(w.token, w.repo.owner, w.repo.name, w.issue, `${mark}\n${body}`);
}

/** Writes the one comment under `mark`: edits it (`id` when it is known) or posts it. Returns its id. */
export async function upsertMarked(w: IssueWriter, mark: string, body: string, id?: string): Promise<string> {
	const full = `${mark}\n${body}`;
	if (!id) {
		const own = await ownMarked(w, mark);
		if (own && !own.id) throw new Error("The code host returned no comment id.");
		if (own?.body === full) return own.id!;
		id = own?.id ?? undefined;
	}
	if (id) {
		await w.host.updateIssueComment(w.token, w.repo.owner, w.repo.name, id, full);
		return id;
	}
	const made = await w.host.createIssueComment(w.token, w.repo.owner, w.repo.name, w.issue, full);
	if (!made) throw new Error("The code host returned no comment id.");
	return made;
}
