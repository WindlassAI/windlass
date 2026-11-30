import type { GithubId } from "../contract.js";
import { recentSubject, type IssueBinding } from "../factory/intake.js";
import type { GithubUser } from "../github/app.js";
import { contentDigest, readIssue, subjectRead } from "../github/issues.js";

export interface IssueNotice {
	installationId: GithubId;
	repositoryId: GithubId;
	issue: number;
	senderId: GithubId;
	action: string;
}
export interface ObservedIssue {
	subject: string;
	by: string;
	said: string;
	/** What ended the item, as "Cancelled because …" ends, where the observation cancels it. */
	why?: string;
	cancel: "before_review" | null;
}

/** Edits and closes share one issue read. Deliveries can arrive out of order. */
export interface IssueChanges {
	edited?: boolean;
	closedBy?: GithubId[];
	unlabeledBy?: GithubId;
}
export async function observeIssue(
	binding: IssueBinding,
	repositoryId: GithubId,
	changes: IssueChanges,
	permission: (by: GithubUser) => Promise<string>,
): Promise<ObservedIssue[]> {
	const number = binding.origin.issue.number;
	const found = await readIssue(binding.installationId, repositoryId, number);
	if (!found) return [];
	if (found === "gone" || "movedIssueId" in found) {
		if (found !== "gone" && found.movedIssueId !== binding.issueId) return [];
		return [
			{
				subject: "gone",
				by: "platform",
				said: "The issue was deleted (or moved) on GitHub.",
				why: "the issue was deleted or moved",
				cancel: "before_review",
			},
		];
	}
	const { app, token, repo, issue } = found;
	if (issue.id !== binding.issueId) return [];
	const observations: ObservedIssue[] = [];
	if (changes.edited && recentSubject(issue.updated) && contentDigest(issue) !== binding.contentDigest)
		observations.push({
			subject: "edited",
			by: "platform",
			said: "The issue was edited on GitHub after it was filed; the item keeps the text it was filed with.",
			cancel: null,
		});
	const action =
		changes.unlabeledBy && !issue.labels.includes(binding.triggerLabel ?? "windlass")
			? "unlabeled"
			: changes.closedBy && issue.state === "closed"
				? "closed"
				: null;
	if (!action) return observations;
	const transition = await subjectRead(() => app.issueTransition(token, repo, number, action, binding.triggerLabel));
	if (!transition || !recentSubject(transition.at) || transition.at < binding.triggeredAt) return observations;
	const matched =
		action === "closed"
			? changes.closedBy?.includes(transition.author.id)
			: transition.author.id === changes.unlabeledBy;
	if (!matched) return observations;
	const actor = transition.author,
		by = "github:" + actor.login;
	if (action === "unlabeled")
		observations.push({
			subject: transition.id,
			by,
			said: `@${actor.login} removed the windlass label on GitHub.`,
			why: `@${actor.login} removed the \`${binding.triggerLabel ?? "windlass"}\` label`,
			// The label was the filer's own choice to run the issue: taking it off undoes it, as closing the issue does.
			// Anyone else's removal is only said.
			cancel: actor.id === binding.senderId ? "before_review" : null,
		});
	else {
		const writer = actor.id === binding.senderId || (await permission(actor)) === "write";
		observations.push({
			subject: writer ? transition.id : "stranger-close",
			by,
			said: `The issue was closed on GitHub by @${actor.login}.`,
			why: `@${actor.login} closed the issue`,
			cancel: writer ? "before_review" : null,
		});
	}
	return observations;
}
