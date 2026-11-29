/**
 * What a work source tells a person about a work item, in one set of sentences every renderer reads: the status line
 * for each state, the notices that ask someone to act, the mode line, and the refusals. A renderer picks the sentence
 * and passes its `Place`: what its code host calls a pull request, whether anyone can read it, and how a person runs the
 * item again there. People are passed as the source writes them ("@parth" on a code host, "Maya" on Linear).
 *
 * Outside text (a pull request's title, a plan's parts, a question) enters only where a private place passes it, already
 * made safe for that place by its renderer; the sentences themselves need no escaping.
 */

import type { HostCaps } from "../codehost/capabilities.js";
import { spellUsd } from "../factory/budget.js";
import { openPlanQuestions } from "../factory/feature-plan.js";
import type { FactoryItem } from "../factory/types.js";
import type { ModeReason } from "./types.js";
import { asksPlan, type Resolution } from "./updates.js";

export type { ModeReason };

/** Where a sentence is written. */
export interface Place {
	/** Its repository's code host: what it calls the change it reviews, and what runs its CI. */
	host: Pick<HostCaps, "request" | "ci">;
	/** Anyone may read it (a code host's issue): no question text and no cost. */
	public: boolean;
	/** What the item was filed from, as "on this …" names it: "this issue". */
	subject: string;
	/** How a person there runs a failed item again, as an instruction ("remove the `windlass` label and add it back"); null: only in Windlass. */
	retry: string | null;
	/** How a person there starts a cancelled item over ("add the `windlass` label again"); null: only in Windlass. */
	restart: string | null;
	/**
	 * A person's account writes it for Windlass (Jira): every message starts with "**Windlass:**", so nobody reads it as
	 * that person's own words.
	 */
	relayed?: boolean;
	/**
	 * The place is outside the code host (a tracker): a change is named in full, with its repository ("owner/name") and
	 * title, since a bare number means nothing there.
	 */
	change?: { repo: string; title: string };
	/** How it names the item's pull request itself, where it writes links (Linear: "[acme/web#42 Title](…)"). */
	pr?: (n: number) => string;
	/** Where the item's person approves a plan or answers a question: "in Windlass" (the default), "here" (Slack's buttons). */
	answers?: string;
}

/** "pull request #42", "merge request !42". */
export const requestName = (host: Place["host"], n: number) => `${host.request.noun} ${host.request.mark}${n}`;

/**
 * The change as the place names it: "pull request #42", or outside the code host in the place's own way (`Place.pr`)
 * or as `pull request acme/web#42 "Title"` (`Place.change`).
 */
const changeName = (place: Place, n: number) =>
	place.pr?.(n) ??
	(place.change
		? `${place.host.request.noun} ${place.change.repo}${place.host.request.mark}${n} "${place.change.title}"`
		: requestName(place.host, n));

/** Marks a message as Windlass's where a person's account posts it (`Place.relayed`). */
export const signed = (place: Pick<Place, "relayed">, text: string) => (place.relayed ? `**Windlass:** ${text}` : text);

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Where an item stands, as a person reads it. `by`: the person as the place writes them. */
export type Status =
	| { kind: "draft" }
	| { kind: "working"; planning: boolean }
	/** `questions`: the plan's questions still to answer, which hold its approval (`openPlanQuestions`). */
	| { kind: "plan_waiting"; questions?: number }
	| { kind: "question_waiting" }
	| { kind: "pull_request"; pr: number }
	| { kind: "ready"; pr: number; cost: number | null }
	/** Handed over to merge itself (auto-merge): nobody needs to review it. */
	| { kind: "merging"; pr: number }
	| { kind: "done"; pr: number | null; cost: number | null }
	| { kind: "failed"; stop: string | null; by: string | null }
	| { kind: "cancelled"; by: string | null; why: string | null }
	| { kind: "running_again"; by: string | null };

/** What the update that ended or reopened the item said of who and why (updates.ts `EndCause`), with the person as the place writes them. */
export type StatusNote = { kind: "failed" | "cancelled" | "reopened"; by: string | null; why: string | null };

/** The item's dollars so far, when every part of it could be priced. */
export const costOf = (item: FactoryItem) =>
	item.spent.usdUnknown || item.spent.usd === undefined ? null : item.spent.usd;

/** How many of the item's plan questions are still to answer: none can approve the plan until they are. */
export const planQuestionsOpen = (item: FactoryItem) =>
	item.featurePlan ? openPlanQuestions(item.featurePlan).length : 0;

/**
 * What holds a plan's approval, in the one clause every place says it in (status line, notices, Slack): "2 questions to
 * answer before it can be approved".
 */
export const questionsFirst = (n: number) =>
	`${n === 1 ? "1 question" : `${n} questions`} to answer before it can be approved`;

/** Where `item` stands. `note`: what its last ending or reopening said, taken while the item is still in that state. */
export function statusOf(item: FactoryItem, note: StatusNote | null = null): Status {
	const pr = item.pr?.number ?? null;
	switch (item.state) {
		case "draft":
			return { kind: "draft" };
		case "done":
			return { kind: "done", pr, cost: costOf(item) };
		case "failed":
			return { kind: "failed", stop: item.run?.stopReason ?? null, by: note?.kind === "failed" ? note.by : null };
		case "cancelled":
			return note?.kind === "cancelled"
				? { kind: "cancelled", by: note.by, why: note.why }
				: { kind: "cancelled", by: null, why: null };
	}
	if (item.question)
		return asksPlan(item) ? { kind: "plan_waiting", questions: planQuestionsOpen(item) } : { kind: "question_waiting" };
	if (item.state === "review" && pr)
		return item.run?.ci?.autoMergeKey ? { kind: "merging", pr } : { kind: "ready", pr, cost: costOf(item) };
	if (note?.kind === "reopened") return { kind: "running_again", by: note.by };
	if (pr) return { kind: "pull_request", pr };
	return { kind: "working", planning: item.mode === "orchestrate" && !item.approvedPlan };
}

/** Why a run stopped (`Run.stopReason`: a round cap, a budget, or the question given up), as "Stopped: …" ends. */
export function stopWords(stop: string | null, host: Place["host"]): string | null {
	const request = host.request.noun;
	switch (stop) {
		case "repeated":
			return "the same failure came back after a fix";
		case "ci":
			return `${host.ci.named} kept failing after fixes`;
		case "gate":
			return "the repository's own checks kept failing after fixes";
		case "conflict":
		case "feature_update":
			return `the ${request} kept conflicting with its base branch`;
		case "review":
			return "the code review kept asking for changes";
		case "turns":
			return "the agent kept going without finishing";
		case "interruptions":
			return "the agent was cut off too many times";
		case "plan":
		case "plan_approval":
		case "replan_approval":
		case "single_suggested":
			return "the plan was not approved";
		case "tokens":
		case "usd":
		case "budget":
			return "it used up its budget";
		case "hostedSeconds":
			return "it used up its hosted sandbox time";
		case "sandboxes":
		case "sandbox_failed":
			return "its sandbox could not be started";
		case "out_of_memory":
			return "its sandbox ran out of memory";
		case "ci_timeout":
			return `${host.ci.named} did not finish in time`;
		case "publish_refused":
		case "integration":
			return "the changes could not be pushed";
		case "no_change":
			return "the agent made no changes";
		case "turn_refused":
			return "the model provider refused to run the agent";
		case "machine_removed":
		case "machine_away":
			return "the machine it ran on went away";
		case "secret_needed":
			return "it needed a secret that was not given";
		case "check_environment":
			return "the repository's checks could not run in its sandbox";
		case "branch_push":
			return "someone else pushed to its branch";
		default:
			return null;
	}
}

/** The one line that says where the item stands. `owner`: the item's person, who acts on it in Windlass. */
/** " Cost $1.20." where the place may show it. */
const costWords = (usd: number | null, place: Place) =>
	usd !== null && !place.public ? ` Cost ${spellUsd(usd)}.` : "";

export function statusLine(status: Status, place: Place, _owner: string): string {
	const cost = (usd: number | null) => costWords(usd, place);
	switch (status.kind) {
		case "draft":
			return "Draft. Waiting to be started in Windlass.";
		case "working":
			return status.planning ? "Writing a plan." : "Working on it.";
		case "plan_waiting":
			return status.questions
				? `Plan ready; ${questionsFirst(status.questions)}.`
				: `Plan ready, waiting for approval ${place.answers ?? "in Windlass"}.`;
		case "question_waiting":
			return `Waiting for an answer to a question ${place.answers ?? "in Windlass"}.`;
		case "pull_request":
			return `${capital(changeName(place, status.pr))} is open; ${place.host.ci.named} and review are running.`;
		case "ready":
			return `${capital(changeName(place, status.pr))} is ready for review.${cost(status.cost)}`;
		case "merging":
			return `${capital(changeName(place, status.pr))} passed its checks and review, and is being merged.`;
		case "done":
			return (status.pr === null ? "Done." : `Done: ${changeName(place, status.pr)} was merged.`) + cost(status.cost);
		case "failed":
			return stopped(status, place, "Stopped");
		case "cancelled": {
			const said = status.why
				? `Cancelled because ${status.why}.`
				: status.by
					? `Cancelled by ${status.by}.`
					: "Cancelled.";
			return said + (place.restart ? ` To start over, ${place.restart}.` : " It can be started over in Windlass.");
		}
		case "running_again":
			return status.by ? `Running again (retried by ${status.by}).` : "Running again.";
	}
}

/** "Stopped: <why>. To try again, <how>." */
function stopped(status: Extract<Status, { kind: "failed" }>, place: Place, lead: string): string {
	const why = stopWords(status.stop, place.host);
	const said = why ? `${lead}: ${why}.` : status.by ? `${lead} by ${status.by}.` : `${lead}.`;
	return said + (place.retry ? ` To try again, ${place.retry}.` : " It can be retried in Windlass.");
}

/** The status message's heading: whose item it is, and that only they can open its page. */
export const heading = (owner: string, url: string, place?: Place) =>
	place?.relayed
		? `**Windlass:** on this for ${owner} · [Open in Windlass](${url}) (only they can open it)`
		: `**Windlass is on this for ${owner}** · [Open in Windlass](${url}) (only they can open it)`;

/**
 * Why an issue assigned to a person was filed: on a tracker with no app user, assigning the issue to the account that
 * connected it to Windlass files it, so the status says so for everyone who reads it.
 */
export const assignedLine = (source: string) =>
	`Filed because the issue was assigned to the ${source} account that connects ${source} to Windlass.`;

/** The mode line, said once under the status. `bug`: what made it a bug there. */
export function modeLine(reason: ModeReason, _owner: string, bug = "the `bug` label"): string {
	switch (reason) {
		case "plan_first":
			return "Plan first: Windlass writes a plan and waits for approval before any code is written.";
		case "bug":
			return `Quick: ${bug} skips the plan, so work starts right away.`;
		case "quick":
			return "Quick: no plan, work starts right away.";
		case "plan_off":
			return "Quick: Plan first is turned off on this Windlass server, so work starts without a plan.";
	}
}

/** The new messages that notify someone who must act; the status line says the same quietly. */
export const notices = {
	/** The plan for `item`: ready for approval, or first its open questions (`planQuestionsOpen`) to answer. */
	plan: (owner: string, url: string, place: Place, item: FactoryItem) => {
		const questions = planQuestionsOpen(item);
		const ready = questions ? `is ready; ${questionsFirst(questions)}` : "is ready for your approval";
		return signed(place, `${owner}, the plan for ${place.subject} ${ready}: [Open in Windlass](${url}).`);
	},
	/** The question's own text stays in Windlass; a place that is not public quotes it under this line. */
	question: (owner: string, url: string, place: Place) =>
		signed(
			place,
			`${owner}, ${place.relayed ? "there is" : "Windlass has"} a question about ${place.subject}${place.public ? "" : " for you"}: [Open in Windlass](${url}).`,
		),
	ready: (who: string, pr: number, place: Place) =>
		signed(place, `${who}, ${changeName(place, pr)} is ready for review.`),
	/** Told to the item's own person, where the place shows cost. */
	readyForYou: (owner: string, pr: number, cost: number | null, place: Place) =>
		`${owner}, ${requestName(place.host, pr)} is ready for your review.${costWords(cost, place)}`,
	failed: (stop: string | null, by: string | null, place: Place) =>
		signed(
			place,
			stopped(
				{ kind: "failed", stop, by },
				place,
				place.relayed ? `Stopped on ${place.subject}` : `Windlass stopped on ${place.subject}`,
			),
		),
};

/**
 * What a private place adds under a notice (wording.ts `notices`): the plan's parts and its budget, or the question
 * itself. `parts` and `question` are outside text, made safe by the caller.
 */
export const noticeDetail = {
	plan: (parts: readonly string[], usd: number | null) => {
		const count = parts.length === 1 ? "1 part" : `${parts.length} parts`;
		const budget = usd === null ? "" : `, with a budget of ${spellUsd(usd)}`;
		return parts.length ? `${count}${budget}:\n${parts.map(part => `- ${part}`).join("\n")}` : "";
	},
	question: (question: string) => `> ${question.replace(/\n/g, "\n> ")}`,
};

/** What a pull request's card says of where the item stands (Linear's attachment subtitle). */
export function cardLine(status: Status): string {
	switch (status.kind) {
		case "ready":
			return "Ready for review";
		case "merging":
			return "Passed its checks and review; being merged";
		case "done":
			return "Merged";
		case "failed":
			return "Windlass stopped";
		case "cancelled":
			return "Cancelled";
		default:
			return "Open; checks and review running";
	}
}

/** Said where a status is not moved for an item that stopped or was cancelled: what is left to the people there. */
export const statusKept = "The issue status is left as it is.";

/** How the plan or a question was answered, said in place of its notice once it closed. `who`: the person, as the place writes them. */
export function answeredLine(how: Resolution, who: string): string {
	if (how === "closed") return "This question is no longer open.";
	if (how.approved) return `Plan approved by ${who}.`;
	if (how.picked === "run_single") return `${who} approved building it in one piece.`;
	if (how.picked === "orchestrate_anyway") return `${who} asked to split it into parts.`;
	return `Answered by ${who}: ${how.choice ?? ""}`;
}

/** Who asked, and how they ask again there: what every refusal is worded from. */
export interface Asker {
	/** The person, as the place writes them: "@x". */
	who: string;
	/** The source's name: "GitHub". */
	source: string;
	/** What they did, as an instruction: "add the `windlass` label", "comment `/windlass`". */
	ask: string;
	/** How they do it again: "remove the `windlass` label and add it back", "comment `/windlass` again". */
	again: string;
	/** How they link their account there (sources/registry.ts `link`). */
	link: string;
	/** The repository as the place names it; default "this repository". */
	repo?: string;
	/** Windlass Settings as the place writes it, a link where it can; default "Windlass Settings". */
	settings?: string;
	/** When the daily limit starts again (00:00 UTC, `at`), as the place writes a time; default `utcReset`. */
	resetAt?: (at: number, now: number) => string;
	/** The code host whose connection reaches the repository, when it is not the source itself: "GitHub" for Linear. */
	host?: string;
}

/** The next 00:00 UTC after `now`. */
export const nextUtcMidnight = (now: number) => Math.floor(now / 86_400_000) * 86_400_000 + 86_400_000;

/** "after 00:00 UTC, in about 5 hours". */
function utcReset(at: number, now: number): string {
	const hours = Math.round((at - now) / 3_600_000);
	const until = hours < 1 ? "in less than an hour" : hours === 1 ? "in about an hour" : `in about ${hours} hours`;
	return `after 00:00 UTC, ${until}`;
}

/** Why nothing was filed, and what to do next. */
export const refusals = {
	off: (a: Asker) => `${a.who}, Windlass didn't start this: work items are turned off on this Windlass server.`,
	connection: (a: Asker) =>
		`${a.who}, Windlass can't reach this repository through your ${a.host ?? a.source} connection. Connect ${a.host ?? a.source} again in ${a.settings ?? "Windlass Settings"}, then ${a.again}.`,
	/** The person has no connection to the repository's code host (`host`: "GitHub"). */
	codeHost: (a: Asker, host: string) =>
		`${a.who}, Windlass didn't file this: connect ${host} in ${a.settings ?? "Windlass Settings"}, then ${a.again}.`,
	/** The person's Windlass account may not use work items on this server. */
	access: (a: Asker) => `${a.who}, your Windlass account can't file work items on this Windlass server.`,
	read: (a: Asker) =>
		`${a.who}, Windlass can't start this: you need write access to ${a.repo ?? "this repository"}. Ask someone with write access to ${a.ask}.`,
	archived: (a: Asker) => `${a.who}, Windlass can't work on an archived repository. Unarchive it, then ${a.again}.`,
	/** `_limit` is not said: on a public issue the number would show the account's limit and how much it filed today. */
	daily: (a: Asker, _limit: number, now = Date.now()) =>
		`${a.who}, Windlass didn't start this: your daily limit of work items is reached (items from every source count). ${capital(a.again)} ${(a.resetAt ?? utcReset)(nextUtcMidnight(now), now)}.`,
	other: (a: Asker) =>
		`${a.who}, another person's Windlass work item already covers this issue. A new one can start once that one ends.`,
	planOff: (a: Asker, quickLabel: string) =>
		`${a.who}, Plan first is turned off on this Windlass server. Use the \`${quickLabel}\` label to start without a plan.`,
	unlinked: (a: Asker) =>
		`${a.who}, your ${a.source} account isn't linked to Windlass, so nothing was filed. ${capital(a.link)}, then ${a.again}.`,
	running: (a: Asker, pr: { n: number; host: Place["host"] } | null) =>
		`${a.who}, Windlass is already working on this issue. ` +
		(pr ? `To change the work, comment on ${requestName(pr.host, pr.n)}.` : "It posts here when someone needs to act."),
	feature: (a: Asker) =>
		`${a.who}, Windlass can't plan features from ${a.source} issues yet. Comment \`/windlass\` to file it as one task.`,
};
