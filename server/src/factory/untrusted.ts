/**
 * Text the platform hands an item's agent without vouching for it, and what a turn does with it.
 *
 * Someone else's issue (GitHub, GitLab, Linear or Jira), CI logs, GitHub feedback from people other than the item's person, a second
 * reviewer's findings, the builder's report the reviewer reads, and the reports of other subtasks are
 * all written by someone (or something) other than the item's person. The platform labels them in the
 * prompt for the model ("quoted data", "untrusted text"), and also names where they came from on the
 * turn: each `TurnPlan` and `deliver` effect carries `untrusted`, the sources in the person's words.
 *
 * Every agent runs its commands directly in the sandbox, so none can contain a command the text talks it
 * into. One rule holds for all of them (`untrustedTurn`), by the text a turn STARTS with: text someone else
 * wrote stops a builder's turn until the person chooses to run it anyway, and the run's own text goes to the
 * agent labelled. A reviewer's turn is never stopped: it runs with all of it labelled (see `UntrustedTurn.reviewer`).
 *
 * The stop is the one gate for someone else's text. Once the person chose to run it, the turn has everything a
 * building turn has, the person's own MCP servers as they set them and `request_secret` included: nothing else is
 * held back for a turn's text, and the stop's question says what running it means (`stopReason`).
 *
 * One choice covers the item (`FactoryItem.unsandboxed`): later text from someone else on it, a new commenter's
 * feedback or a teammate's push, runs labelled without asking again, and a feature's choice covers its parts. The
 * person makes the choice by answering "Run it anyway", by continuing from someone else's push, or by asking for
 * someone else's issue themselves (their own label, assignment or comment: sources/bindings.ts `askedBy`). A
 * person's own session asks the same question before it runs such text, and its choice covers that session.
 *
 * Text an agent reads itself partway through a turn (a web page, a file, a tool's result) changes nothing here
 * or in the agent: the platform does not see it, and Windlass's own taint rule is off (windlass-config.ts).
 *
 * Trusted: the platform's own sentences, the item's body when it is the person's own (written on the page or
 * through the API, or a filing its source shows is theirs: sources/registry.ts `ownFiling`), the person's notes and
 * answers (an `ask_person` answer among them), and the person's own feedback on GitHub. The repository's files are
 * the workspace.
 *
 * A cross-repo feature's other repository (factory/cross-repo.ts) is the same: its tree, which the
 * planner reads at `.windlass-inputs/<alias>`, is a repository the person bound at filing with write
 * access, the bar the primary meets, so it is trusted as the primary's files are, whoever owns it. No
 * issue or third party chose it. The combined run's result is the run's own text, like CI logs, and is
 * labelled as such (`untrustedWords.integration`).
 */

import type { HarnessId } from "../contract.js";
import { harnessName, userServersWithheld } from "../sandbox/harnesses.js";
import { sourceCaps } from "../sources/registry.js";
import { SOURCE_IDS, type SourceId } from "../sources/types.js";

/** The longest one source is kept at, on a delivery or a stored row (session-inbox.ts `untrustedOf`). */
export const UNTRUSTED_SOURCE_MAX = 200;

/** A commit as the person reads it; a head that is no commit id (a branch git named instead) as it is. */
const short = (head: string) => (/^[0-9a-f]{40}$/.test(head) ? head.slice(0, 7) : head.slice(0, 60));

/** Each source as the person reads it on the timeline and in Windlass's approval wording. */
export const untrustedWords = {
	/**
	 * Someone else's filing in a work source, by its record: `display` is the filing as the source shows it ("#12",
	 * "ENG-12"), `author` as the source names them. A matching sender name does not make the text trusted.
	 */
	source: (id: SourceId, display = "", author = "") => sourceCaps(id).untrusted?.words(display, author) ?? "",
	ci: (head: string) => `CI logs of ${short(head)}`,
	push: (head: string, pusher: string) => `commit ${short(head)} pushed by @${pusher}`,
	feedback: (writers: string) => `GitHub feedback from ${writers}`,
	review: (head: string) => `the second reviewer's findings on ${short(head)}`,
	builder: (pr: number | null) =>
		pr === null
			? "the builder's report and its reason that no change is needed"
			: `the builder's report on pull request #${pr}`,
	reports: "reports of the feature's subtasks",
	earlier: "reports of earlier subtasks",
	conversation: "earlier agent messages from the session timeline",
	/** A cross-repo feature's combined run on GitHub Actions: what it said, as GitHub reported it. */
	integration: "the combined run's result",
};

/**
 * The sources written by someone other than the item's person: an issue of someone else's, and GitHub
 * feedback with any other writer, also as a subtask or a feature inherited them (the same words). The
 * rest (CI logs, the second reviewer's findings, the builder's report, subtask reports) is text the
 * platform's own run made: no person outside put it there, though what it quotes is not vouched for.
 */
export function thirdParty(list: readonly string[] | undefined | null): string[] {
	return sources(list).filter(source => THIRD_PARTY.some(form => form.test(source)));
}

/** Source prefixes produced by `untrustedWords` for third-party text: each work source's filings, then the rest. */
const THIRD_PARTY = [
	...SOURCE_IDS.flatMap(id => sourceCaps(id).untrusted?.pattern ?? []),
	/^GitHub feedback from /,
	/^commit [a-f0-9]+ pushed by @/,
];

/** The sources of several pieces of text, each once, in order. */
export function sources(...lists: Array<readonly string[] | undefined | null>): string[] {
	return [
		...new Set(
			lists
				.flatMap(list => list ?? [])
				.map(source => source.trim())
				.filter(Boolean),
		),
	];
}

/**
 * What a turn does with its outside text: the one rule for every agent (`untrustedTurn`).
 *
 *   "none"      no outside text.
 *   "labelled"  the text goes in the labelled prompt, and the timeline says so once (`note`).
 *   "stop"      the turn does not start: the item asks, with `reason`, and the person may run it anyway
 *               (`FactoryItem.unsandboxed`), after which the same turn goes "labelled".
 */
export type UntrustedHandling =
	| { kind: "none" }
	| { kind: "labelled"; sources: string[]; note: string }
	| { kind: "stop"; sources: string[]; reason: string };

/** What `untrustedTurn` decides by. */
export interface UntrustedTurn {
	/** The agent (`HarnessId`): its name goes in the refusal and the notes (`harnessName`). */
	agent: HarnessId;
	/**
	 * The turn is a reviewer's (the second review, a requested review, the plan critic): never stopped. A reviewer
	 * is handed no secrets and none of the person's MCP servers, and its verdict only advises the person, who
	 * merges: nothing merges by itself. So text from someone else, which a review exists to read (the pull
	 * request, its comments, another writer's commits), goes labelled, and the timeline says so once.
	 */
	reviewer: boolean;
	/** The turn's sources (`TurnPlan.untrusted`), the run's own and someone else's. */
	untrusted: readonly string[] | undefined;
	/** A reconstructed session prompt also quotes earlier turns. Only this turn's own sources can stop it. */
	currentSources?: readonly string[];
	/** The person chose to run this turn's text from someone else anyway (`FactoryItem.unsandboxed`). */
	unsandboxed: boolean | undefined;
}

/**
 * The one decision, for every agent and place, of how a turn takes its outside text. The run's own text
 * (CI logs, findings, reports) goes labelled; someone else's (`thirdParty`) stops a builder's turn until the
 * person chooses to run it anyway, then goes labelled too; a reviewer's turn takes both labelled.
 */
export function untrustedTurn(turn: UntrustedTurn): UntrustedHandling {
	const list = sources(turn.untrusted);
	if (!list.length) return { kind: "none" };
	const outside = turn.unsandboxed || turn.reviewer ? [] : thirdParty(turn.currentSources ?? list);
	if (outside.length) return { kind: "stop", sources: outside, reason: stopReason(turn.agent, outside) };
	return { kind: "labelled", sources: list, note: labelledNote(turn.agent, list) };
}

const RUN_OR_GIVE_UP = "Run it anyway, or give up.";

/** What one choice to run text from someone else covers: the item it was made on, or the person's own session. */
export const COVERS = {
	item: "Your choice covers the rest of this item: later text from someone else on it runs without asking again.",
	session: "Your choice covers the rest of this session: later text from someone else in it runs without asking again.",
};

/** Someone else's text as every sentence here names it, with where it came from. */
const theirs = (list: readonly string[]) => `text from someone else (${sources(list).join("; ")})`;

/** What running text from someone else means, as the question that offers it says. */
const acts = (agent: HarnessId) =>
	`${harnessName(agent)} acts on that text with its commands${userServersWithheld(agent) === null ? " and with your MCP servers" : ""}`;

/** Why a turn with someone else's text does not start (`untrustedTurn`). */
export const stopReason = (agent: HarnessId, list: readonly string[], scope: keyof typeof COVERS = "item") =>
	`This turn carries ${theirs(list)}. If you run it, ${acts(agent)}. ${scope === "item" ? RUN_OR_GIVE_UP : "Run it anyway, or leave it."} ${COVERS[scope]}`;

/**
 * A planner's stop where the repository approves small plans automatically: running it can start work without
 * another question, so the stop says so. No other stop says it.
 */
export const plannerStopReason = (reason: string) =>
	reason.replace(
		RUN_OR_GIVE_UP,
		`The plan it files may then be approved and its subtasks started without asking you again. ${RUN_OR_GIVE_UP}`,
	);

/**
 * What the item or session says once the person chose to run someone else's text. `how`: they chose by asking for
 * someone else's issue themselves (sources/bindings.ts `askedBy`), not by answering the question.
 */
export const runAnywayWords = (
	agent: HarnessId,
	list: readonly string[],
	how?: string,
	scope: keyof typeof COVERS = "item",
) =>
	`You ${how ? `${how} yourself, which is your choice` : "chose"} to run ${theirs(list)} with ${harnessName(agent)}, which runs its commands without asking. Later text from someone else ${scope === "item" ? "on this item" : "in this session"} runs without asking again.`;

/** What a person's own session says around its question about someone else's text; the question itself is `stopReason`. */
export const sessionWords = {
	/** The timeline's line for the question. */
	asked: (list: readonly string[]) => `Asked you before running ${theirs(list)}.`,
	/** The person chose to leave it unrun. */
	left: (list: readonly string[]) => `You left ${theirs(list)} unrun. ${READ_IT}`,
	/** A turn that carries it and was never asked about: not run. */
	notRun: (list: readonly string[]) => `This prompt was not run because it carries ${theirs(list)}. ${READ_IT}`,
};
const READ_IT = "You can read it and send your own instructions.";

/**
 * Once per session: what the turn carried went to the agent labelled. Text from someone else is named as that; CI
 * logs, review findings and reports are the run's own, never called someone else's.
 */
export function labelledNote(agent: HarnessId, list: readonly string[]): string {
	const all = sources(list),
		outside = thirdParty(all),
		own = all.filter(source => !outside.includes(source));
	const carried = [
		...(outside.length ? [theirs(outside)] : []),
		...(own.length ? [`the run's own logs, reviews and reports (${own.join("; ")})`] : []),
	].join(" and ");
	return `This turn carries ${carried}. It went to ${harnessName(agent)} labelled, and the agent runs its commands without asking.`;
}
