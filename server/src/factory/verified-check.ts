import type { CheckConclusion, ItemAgent, ItemSpend, Verdict } from "../contract.js";
import { spellSeconds } from "../usage.js";
import { flagWords } from "../verified.js";
import { harnessName } from "../sandbox/harnesses.js";
import { commentText, reviewWords } from "./review.js";
import type { CheckReview } from "./types.js";
import { ciSentence, NO_CHECKS_RAN, noChecksSet, verdictHeadline } from "./verdict.js";

export const CHECK_DENIED =
	"windlass/verified was not posted: the GitHub App's installation has not accepted Checks: write.";

/**
 * "Needs a look" stays `action_required`, not `neutral`: GitHub counts a neutral check as passing where branch protection
 * requires windlass/verified, and a pass with flags (tests deleted, checks changed) must not merge by itself there.
 *
 * `unfinished`: the run's last second review did not approve, and none was filed for this commit (the next round was refused,
 * filed nothing readable, or the person handed the commit over before it ran). Such a commit is never a success.
 */
export function checkConclusion(v: Verdict, review: CheckReview | null = null, unfinished = false): CheckConclusion {
	if (v.moved) return "action_required";
	if (v.result === "fail" || v.result === "incomplete") return "failure";
	if (v.result !== "pass" || v.flags.length || ["unread", "not_permitted", "timed_out", "not_run"].includes(v.ci.state))
		return "action_required";
	if (!review && unfinished) return "action_required";
	return review && review.recommendation !== "approve" ? "action_required" : "success";
}

/** `merging`: the commit was handed over to merge itself (auto-merge), so nobody is asked to review it. */
export function checkTitle(v: Verdict, review: CheckReview | null = null, unfinished = false, merging = false): string {
	if (v.moved) return "Newer changes were not checked";
	const title = verdictHeadline(v, review?.recommendation, unfinished).replace(/\.$/, "");
	if (title === "Ready for review" && review?.recommendation === "needs_person") return "Code review needs your input";
	if (title === "Ready for review" && merging) return "Passed; merging";
	if (title === "Needs a look") return "Needs a look: see Details";
	return title;
}

export function evidenceLine(itemUrl: string): string {
	return itemUrl.length <= 2000
		? `[View evidence](${itemUrl}) (opens for the item's owner only).`
		: "Evidence: open Details (opens for the item's owner only).";
}

/** The public output accepts only platform observations. Never interpolate a filing, diagnostic or acceptance criterion. No cost: anyone who reads the repository reads it. */
export function checkSummary(
	v: Verdict,
	review: CheckReview | null,
	spent: ItemSpend,
	itemUrl: string,
	agent?: ItemAgent,
	unfinished = false,
	merging = false,
): string {
	const sha = commentText(v.head.slice(0, 7), 7);
	// Name the agent that built the commit ("Built by Claude Code"), not the platform's own name.
	const head = `Built by ${harnessName(agent?.harness ?? "windlass")}. ${checkTitle(v, review, unfinished, merging)}.`;
	// ci.said can include raw API or job output. Render the CI sentence without that diagnostic.
	const ci =
		v.ci.state === "unread" && v.ci.said
			? "GitHub returned only part of the CI listing."
			: ciSentence({ ...v.ci, said: null }, v.host);
	const header = [
		head,
		...(v.moved ? [`What follows is for the agent's commit ${sha}.`] : []),
		commentText(ci, 600),
	].join("\n\n");
	let gate = "Your checks:";
	if (!v.gate.required.length) {
		if (v.gate.state === null) gate = NO_CHECKS_RAN;
		else if (v.gate.state === "none_set") gate = noChecksSet();
		else gate = "None of your checks ran on this commit.";
	}
	// A job reported by more than one check suite (a push and its pull request) is listed once.
	const runs = [...new Map(v.ci.runs.map(r => [`${r.name}\n${r.conclusion}`, r])).values()];
	// The CI jobs, the person's checks and the flags each in their own block: a line right after a list would join its last item.
	function details(width: number) {
		return [
			runs.map(r => `- ${commentText(r.name, width)}: ${commentText(r.conclusion, 40)}`),
			[gate, ...v.gate.required.map(c => `- ${commentText(c.name, width)}: ${commentText(c.status, 40)}`)],
			v.flags.length
				? [
						"To look at:",
						...v.flags.map(f => `- ${flagWords(f.kind)}: ${f.where.map(p => commentText(p, width)).join(", ")}`),
					]
				: [],
		]
			.filter(block => block.length)
			.map(block => block.join("\n"))
			.join("\n\n");
	}
	const n = v.acceptance.length;
	const footer = [
		review
			? `Code review: ${reviewWords(review)}.`
			: unfinished
				? "No code review finished for this commit; the last one did not approve."
				: "No code review was filed for this commit.",
		...(n === 0 ? [] : [`${n} acceptance ${n === 1 ? "criterion is" : "criteria are"} left to you.`]),
		`Agent time: ${spellSeconds(spent.activeSeconds)}.`,
		evidenceLine(itemUrl),
	].join("\n\n");
	// Shorten names and paths before dropping a row. Reserve the headline, totals and evidence link.
	const room = 4000 - header.length - footer.length - 4;
	let rows = details(160);
	if (rows.length > room) rows = details(48);
	if (rows.length > room) rows = rows.slice(0, room - 1) + "…";
	return [header, rows, footer].join("\n\n");
}
