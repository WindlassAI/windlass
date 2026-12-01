import { ciState, type CiReading } from "../codehost/ci.js";
import type { BoundHost, GitlabBinding } from "../codehost/item.js";
import type { Pull } from "../codehost/types.js";

/** A bound host that is GitLab's, for the flows only GitLab has yet (its CI snapshot and reviewed merge). */
export type GitlabBound = BoundHost & { gitlab: GitlabBinding };

export function gitlabOf(bound: BoundHost): GitlabBound {
	if (!bound.gitlab) throw new Error("GitLab is unavailable.");
	return bound as GitlabBound;
}

export async function gitlabCi(hub: GitlabBound, head: string, number: number, base: string) {
	const mr = number ? await hub.pull(number) : null;
	const reading = await hub.gitlab.pipeline(head, number || undefined);
	const baseSha = (mr?.base === base && mr.baseSha) || null;
	return {
		reading,
		prHead: mr?.headSha || null,
		mergeable: mr?.mergeable ?? null,
		baseSha,
	};
}

/**
 * Never infer a merge from the webhook. Reads the MR, its target branch, the pipeline at the reviewed head and the
 * notes, outside the item's write queue. The returned step runs inside it: it rechecks only that the MR still has
 * the reviewed head and base, then merges at that head (GitLab refuses a merge whose head has moved since).
 */
export async function prepareGitlabMerge(
	hub: GitlabBound,
	number: number,
	head: string,
	base: string,
	reviewedBase: string | undefined,
	itemId: string,
) {
	const mr = await hub.pull(number);
	const reviewed = (pull: Pull) =>
		!!reviewedBase &&
		pull.state === "open" &&
		pull.headSha === head &&
		pull.base === base &&
		pull.baseSha === reviewedBase;
	if (
		!reviewed(mr) ||
		!mr.mergeable ||
		mr.mergeBaseSha !== reviewedBase ||
		(await hub.gitlab.baseTip(base)) !== reviewedBase
	)
		throw new Error(
			"GitLab can't merge this as reviewed: the branch or its target changed, or it has conflicts. Refresh the item to review the new state.",
		);
	const ci: CiReading = await hub.gitlab.pipeline(head, number);
	if (ci.kind !== "read" || ci.head !== head || ci.truncated || ciState(ci) !== "passed")
		throw new Error("The pipeline no longer passes on the commit you reviewed.");
	const notes = await hub.host.listComments(hub.gitlab.token, hub.owner, hub.name, number, true);
	if (
		notes.some(
			n =>
				!hub.isOwn(n) ||
				!(
					n.body.startsWith(`<!-- windlass-item:${itemId} -->\n`) ||
					n.body.startsWith(`<!-- windlass-review:${itemId}:`)
				),
		)
	)
		throw new Error(
			"Someone commented on the merge request, so Windlass won't merge it by itself. Read the comments, then merge it on GitLab.",
		);
	return async () => {
		if (!reviewed(await hub.pull(number)))
			throw new Error("The merge request changed while Windlass was merging it. Refresh the item and review it again.");
		await hub.host.mergePull(hub.gitlab.token, hub.owner, hub.name, number, head, mr.title);
	};
}
