/** The user decides intake on their own budget. Only lookup keys cross the webhook boundary. */
import { contentDigest, readIssue, subjectRead } from "../github/issues.js";
import { mayUse } from "../access.js";
import { serviceParams } from "../auth.js";
import { config } from "../config.js";
import type { GithubId, ItemSummary, UserProfile } from "../contract.js";
import { hostCaps } from "../codehost/capabilities.js";
import { githubCodeHost } from "../codehost/github.js";
import { marker, postOnce } from "../codehost/issue-notes.js";
import { issueMode, recentSubject, taskOfIssue, type IntakeTrigger, type IssueFiling } from "../factory/intake.js";
import { GithubError, type GithubApp, type Repository } from "../github/app.js";
import { askerOn, type IssueTrigger } from "../sources/issue.js";
import { sourceCaps } from "../sources/registry.js";
import { refusals } from "../sources/wording.js";
import { isAddressed } from "../codehost/address.js";
import type { IssueClaim, IssueDecision } from "./github-repository.js";
import { existingItem, intakeInput, quotaRefusal } from "./issue-intake.js";
import type { ItemsCtx } from "./user-items.js";

async function command(app: GithubApp, token: string, repo: Repository, trigger: IntakeTrigger) {
	if (trigger.via === "label") {
		const event = await app.issueTransition(token, repo, trigger.issue, "labeled", trigger.label);
		return event && { ...event, note: "" };
	}
	const comment = await app.issueCommand(token, repo, trigger.issue, trigger.commentId);
	if (!comment) return null;
	const note = isAddressed(comment.body, app.settings.slug);
	return note === null ? null : { ...comment, note };
}

/** Replies on the issue once under `mark`, as the App's bot. */
export async function replyOnIssue(
	app: GithubApp,
	installationId: GithubId,
	repo: Pick<Repository, "id" | "owner" | "name">,
	issue: number,
	mark: string,
	body: string,
) {
	const bot = app.settings.slug.toLowerCase() + "[bot]";
	await app.withToken(
		installationId,
		{ repositoryId: repo.id, permissions: { metadata: "read", issues: "write" } },
		token =>
			postOnce(
				{ host: githubCodeHost(app), token, repo, issue, isOwn: comment => comment.author.toLowerCase() === bot },
				mark,
				body,
			),
	);
}

/** The issue's trigger, as its replies tell the person how to ask again. */
export const triggerWords = (t: Pick<IntakeTrigger, "via"> & { label?: string }): IssueTrigger => ({
	via: t.via,
	label: t.label ?? "windlass",
});

/**
 * The linked person's GitHub connection does not reach this repository's installation now (or no longer receives its
 * webhooks): the genuine trigger is answered once per issue, and nothing is filed.
 */
async function refuseUnconnected(t: IntakeTrigger) {
	const found = await readIssue(t.installationId, t.repositoryId, t.issue);
	if (!found || found === "gone" || "movedIssueId" in found || found.issue.state !== "open") return;
	const { app, token, repo } = found;
	const subject = await subjectRead(() => command(app, token, repo, t));
	if (!subject || !recentSubject(subject.at) || subject.author.id !== t.senderId) return;
	const asker = askerOn("github", subject.author.login, triggerWords(t));
	await replyOnIssue(
		app,
		t.installationId,
		repo,
		t.issue,
		marker(`issue-unconnected:${t.issue}:${t.senderId}`),
		refusals.connection(asker),
	);
}

export async function githubIntake(
	c: ItemsCtx,
	t: IntakeTrigger,
	itemId: (key: string) => string,
	file: (profile: UserProfile, filing: IssueFiling) => Promise<ItemSummary>,
) {
	const { profile, github } = c.vars;
	const connected = () =>
		c.vars.github?.webhookLinked &&
		c.vars.github.user.id === t.senderId &&
		c.vars.github.installations.some(i => i.id === t.installationId);
	if (!profile || !mayUse(profile, config.access)) return;
	if (!github || !connected()) return refuseUnconnected(t);
	const params = { params: serviceParams() };
	const directory = c.client().githubRepository.getOrCreate([String(t.repositoryId)], params);
	let claim: IssueClaim | null = await directory.internalIssueClaim(t.issue);
	if (claim && claim.installation !== String(t.installationId)) return;
	const access = await directory.internalIssuePermission(t.installationId, github.user);
	// A reader is told they need write access; someone who cannot even read the repository gets no reply.
	if (access !== "write" && access !== "read") return;
	const found = await readIssue(t.installationId, t.repositoryId, t.issue);
	if (!found || found === "gone" || "movedIssueId" in found) return;
	const { app, token, repo, issue } = found;
	if (issue.state !== "open" || (t.via === "label" && !issue.labels.includes(t.label ?? "windlass"))) return;
	const subject = await subjectRead(() => command(app, token, repo, t));
	if (!subject || !recentSubject(subject.at) || subject.author.id !== t.senderId || !connected()) return;
	const asker = askerOn("github", subject.author.login, triggerWords(t));
	let reason = !config.items
		? refusals.off(asker)
		: access === "read"
			? refusals.read(asker)
			: repo.archived
				? refusals.archived(asker)
				: null;
	// A trigger on an issue whose item still runs is answered once, pointing at where the work can be changed.
	let running: ItemSummary | null = null;
	const uid = profile.uid;
	// A newer genuine trigger may arrive while an accepted filing is between actor calls.
	// Complete its snapshot before deciding this trigger, including when the earlier label is gone.
	if (!reason && claim?.pending && claim.uid === uid) {
		const pending: IssueDecision = await directory.internalDecideIssue({
			issue: t.issue,
			installation: t.installationId,
			uid,
			subject: claim.subject,
			previous: claim.generation,
			decision: { kind: "ignore" },
		});
		if (pending.kind !== "file" || pending.filing.binding.issueId !== issue.id) return;
		if (
			!c.vars.items.items.has(claim.itemId) &&
			!(await existingItem(c, uid, claim.itemId)) &&
			(await quotaRefusal(c, claim.itemId))
		)
			return;
		if (!connected()) return;
		await file(profile, pending.filing);
		await directory.internalFinishIssue(t.issue, claim.subject);
		if (claim.subject === subject.id) return;
		claim = { ...claim, pending: 0 };
	}
	const generation = (claim?.generation ?? 0) + 1;
	let decision: IssueDecision = { kind: "ignore" };
	let create = !claim;
	if (!reason && claim?.pending && claim.uid !== uid) reason = refusals.other(asker);
	if (!reason && claim && !claim.pending) {
		const current = await existingItem(c, claim.uid, claim.itemId);
		create = !current || current.state === "done" || current.state === "cancelled";
		if (!create && claim.uid !== uid) reason = refusals.other(asker);
		else if (current?.state === "failed") decision = { kind: "retry", itemId: claim.itemId };
		else if (current && !create) running = current;
	}
	if (!reason && running) {
		const pr = running.pullRequest && { n: running.pullRequest.number, host: hostCaps("github") };
		reason = refusals.running(asker, pr);
	}
	if (!reason && create) {
		// Read after the issue's text, so an edit in between shows. A history that cannot be read leaves it someone else's.
		const authorOnly =
			issue.author.id === subject.author.id &&
			(await app.writtenByAuthor(token, repo, issue).catch(error => {
				console.warn(`github.intake.edits_unread status=${error instanceof GithubError ? error.status : "none"}`);
				return false;
			}));
		const { task, trusted } = taskOfIssue({ ...issue, sender: subject.author, note: subject.note, authorOnly });
		const {
			mode,
			reason: modeReason,
			refused,
		} = issueMode(subject.note, issue.labels, process.env.WLP_FACTORY_ORCHESTRATE !== "0");
		const limit = refused ? null : await quotaRefusal(c);
		reason = refused
			? refusals.planOff(asker, sourceCaps("github").quickLabels[0])
			: limit !== null
				? refusals.daily(asker, limit)
				: null;
		if (!reason) {
			const key = `github:${repo.id}#${issue.number}:${generation}`;
			const binding = {
				modeReason,
				triggerLabel: t.via === "label" ? t.label : undefined,
				installationId: t.installationId,
				generation,
				triggeredAt: subject.at,
				senderId: subject.author.id,
				issueId: issue.id,
				contentDigest: contentDigest(issue),
				reactionTarget: t.via === "mention" ? "issue_comment:" + t.commentId : "issue:" + issue.number,
				origin: {
					issue: { number: issue.number, url: issue.url, author: issue.author.login, trusted },
					sender: subject.author.login,
				},
			};
			decision = {
				kind: "file",
				itemId: itemId(key),
				// Someone else's issue starts too: the person's own label or comment is their choice to run it (user-items.ts).
				filing: { binding, input: intakeInput(task, mode, { id: repo.id, branch: repo.defaultBranch }, true, key) },
			};
		}
	}
	if (reason)
		decision = {
			kind: "refuse",
			reason,
			generation: create ? generation : (claim?.generation ?? 1),
			...(running && { running: true }),
		};
	const result: IssueDecision = await directory.internalDecideIssue({
		issue: t.issue,
		installation: t.installationId,
		uid,
		subject: subject.id,
		previous: claim?.generation ?? 0,
		decision,
	});
	if (!connected()) return;
	if (result.kind === "file") {
		if (access !== "write" || !config.items || repo.archived) return;
		await file(profile, result.filing);
	} else if (result.kind === "retry") {
		if (access !== "write" || !config.items || repo.archived) return;
		await c
			.client()
			.workItem.get([uid, result.itemId], params)
			.internalGithubRetry({ subject: subject.id, installationId: t.installationId, by: subject.author });
	} else if (result.kind === "refuse") {
		const what = result.running ? "running" : "refusal";
		// The 👀 is best effort: the reply below is what answers.
		if (result.running && t.via === "mention")
			await app
				.withToken(
					t.installationId,
					{ repositoryId: repo.id, permissions: { metadata: "read", issues: "write" } },
					write => app.react(write, repo, { kind: "issue_comment", id: t.commentId }, "eyes"),
				)
				.catch(() => undefined);
		await replyOnIssue(
			app,
			t.installationId,
			repo,
			t.issue,
			marker(`issue-${what}:${t.issue}:${result.generation}`),
			result.reason,
		);
	} else return;
	await directory.internalFinishIssue(t.issue, subject.id);
}
