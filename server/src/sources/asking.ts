/**
 * A question or a plan as a place outside Windlass shows it to the item's person: Linear, Jira and Slack. The item page's
 * own texts are written for that page (they point at a review "below", speak of turns and gates), so a place outside
 * says what is needed in its own plain words, lists the choices the person picks from in Windlass, and links there once.
 *
 * These are words and data, not markup: every renderer makes outside text safe for its place itself. Only places that
 * are not public read them; a code host's issue keeps its one-line notice.
 */

import type { HostCaps } from "../codehost/capabilities.js";
import type { ChoiceId, FeaturePlan, ItemQuestion } from "../contract.js";
import { CHOICES, REVIEW_ASKS } from "../factory/answered.js";
import { spellUsd } from "../factory/budget.js";
import { openPlanQuestions } from "../factory/feature-plan.js";
import { COVERS } from "../factory/untrusted.js";
import { sourceCaps } from "./registry.js";
import type { Resolution } from "./updates.js";
import { stopWords } from "./wording.js";

/** A question as the item holds it; `cause` where the item keeps why the work stopped. */
export type Asked = ItemQuestion & { cause?: string | null };

/** What a place outside Windlass says of a question. */
export interface AskWords {
	/**
	 * What is needed, in plain sentences of Windlass's own, ready for the place: what it names from outside (who pushed,
	 * a check's name, a host's reason) went through the place's `safe`, and the pull request is named as the place names it.
	 */
	lead: string;
	/** A secret's name, said by name only (never a value), in the characters a name has. The place shows it as code. */
	secret: string | null;
	/** Someone else's words quoted under the lead, as written: the agent's own question. */
	quote: { label: string; text: string } | null;
	/** The choices the person picks from in Windlass, the recommended one marked. */
	choices: string[];
}

/** The plain words for choices whose Windlass labels are the page's own terms. A question's own label is kept. */
const PLAIN_CHOICES: Partial<Record<ChoiceId, string>> = {
	run_single: "Build it in one piece",
	orchestrate_anyway: "Split it into subtasks",
	approve: "Approve the plan",
	revise: "Ask for changes to the plan",
	ci_alone: "Rely on CI alone",
	update_feature: "Update the shared branch",
	retry: "Start over, discarding the work so far",
	reply: "Answer the agent",
};

/** A choice as a person outside Windlass reads it. */
export const plainChoice = (choice: { id: ChoiceId; label: string }) =>
	(choice.label === CHOICES[choice.id] && PLAIN_CHOICES[choice.id]) || choice.label;

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Sentences of the page's that mean nothing outside it, taken out of a text that is quoted for its specifics. */
const PAGE_ONLY = [
	/\bThe agent's turn could not start\.\s*/g,
	/\s*This step has used its three automatic provider retries\./g,
	/\s*Give it more to continue\./g,
	/\s*This also increases the feature's budget\./g,
];
const specifics = (text: string) => PAGE_ONLY.reduce((said, words) => said.replace(words, ""), text).trim();

/**
 * What is needed for `question`, said for a place outside Windlass. `host`: the repository's code host, for what it
 * calls CI. `change`: how the place names the item's pull request, when it has one. `safe`: makes outside words safe
 * for the place (escapes them where the place reads marks); null leaves them out (who pushed, a check's name, the page's
 * specifics), for a post that shows no details.
 */
export function askWords(
	question: Asked,
	host: Pick<HostCaps, "request" | "ci">,
	change: string | null,
	safe: ((outside: string) => string) | null = outside => outside,
): AskWords {
	const ci = host.ci.named;
	const request = change ?? `the ${host.request.noun}`;
	const choices = question.choices.map(
		choice => plainChoice(choice) + (choice.id === question.recommended ? " (recommended)" : ""),
	);
	const words = (lead: string, quote: AskWords["quote"] = null): AskWords => ({ lead, secret: null, quote, choices });
	// The page's text follows where it holds the specifics (amounts, a host's reason), without the page's own terms.
	const detail = (lead: string) => {
		const text = safe ? specifics(question.text) : "";
		return words(text && safe ? `${lead} ${safe(text)}` : lead);
	};
	switch (question.kind) {
		case "agent_ask": {
			const asked = question.asked;
			const text = asked
				? [asked.text.trim(), ...asked.options.map(option => `• ${option.replace(/\s+/g, " ").trim()}`)].join("\n")
				: "";
			return words(
				"The agent stopped to ask you something before it goes on.",
				text ? { label: "The agent asks (its own words)", text } : null,
			);
		}
		case "secret_needed":
			return {
				...words("The agent needs a secret value to go on. A secret's value is entered in Windlass only, never here."),
				secret: question.secret?.name.replace(/[^\w.-]/g, "") || null,
			};
		case "review_question":
			return words(
				question.text.includes(REVIEW_ASKS.tried)
					? `The code review ${REVIEW_ASKS.tried}. Read what is left in the review on ${request}, then decide in Windlass.`
					: `The code review ${REVIEW_ASKS.first}. Read them in the review on ${request}, then decide in Windlass.`,
			);
		case "budget":
			return safe && specifics(question.text)
				? detail("The work is paused.")
				: words("The work is paused: it used up its budget.");
		case "rounds": {
			const why = question.cause ? stopWords(question.cause, host) : null;
			return words(why ? `The work is paused: ${why}.` : "The work is paused before it is done.");
		}
		case "branch_push":
			return words(
				`${safe && question.push?.author ? `${safe(question.push.author)} pushed` : "Someone pushed"} to the branch Windlass works on. Decide how the work goes on.${
					// The item's own question says so for someone else's push (blueprint.ts `branchPushed`).
					question.text.endsWith(COVERS.item)
						? ` Continuing runs their commit, text from someone else. ${COVERS.item}`
						: ""
				}`,
			);
		case "push_ci":
			return words(`${capital(ci)} failed after a push to ${request}. Decide whether the agent fixes it.`);
		case "ready_refused":
			return words(`The code host kept refusing to mark ${request} ready for review.`);
		case "feature_update":
			return words("The branch that collects the subtasks' work could not be updated from its base branch.");
		case "integration":
			return detail("The pull requests in the plan's repositories could not be brought together as planned.");
		case "publish_refused":
			return detail("The changes could not be pushed to the repository.");
		case "ci_timeout":
			return words(`${capital(ci)} did not finish with a result that lets Windlass hand the work over.`);
		case "feedback_feature":
		case "feedback_more":
			return words(`Someone else asked for changes on ${request}. Decide whether Windlass works on their feedback.`);
		case "run_place":
			return words("The place this item was set to run on can't take it. Choose where it runs instead.");
		case "placement_refused":
			return words("A subtask of the plan can't run where it was set to run.");
		case "sandboxes":
			return words("The most sandboxes the account may run at once are running, so this work is waiting for one.");
		case "machine_away":
			return words("The machine this item runs on is offline, so the work is paused until it is back.");
		case "machine_removed":
			return words("The machine this item ran on was removed, so the work can't go on there.");
		case "turn_refused":
			return detail("The agent could not run.");
		case "no_change":
			return words("The agent finished without changing anything.");
		case "no_change_claim": {
			const checked = question.claim?.checked;
			const by =
				checked === "agreed"
					? ", and a second agent agreed"
					: checked === "disputed"
						? ", but a second agent did not confirm it"
						: ", and nobody checked it";
			// The builder's reason is its own text: only where the place shows outside words, set apart as the agent's.
			const reason =
				safe && question.claim
					? ` The agent's own words, which Windlass did not check: "${safe(question.claim.reason)}"`
					: "";
			return words(`The agent found the task needed no change${by}. Accept it, or have the agent work on it.${reason}`);
		}
		case "check_environment":
			return words(
				`${safe && question.check ? `The check "${safe(question.check.name)}"` : "A check"} could not run in the agent's sandbox: the sandbox is at fault, not the change.`,
			);
		case "sandbox_failed":
			return words("The agent's sandbox stopped working.");
		case "out_of_memory":
			return words("The agent's sandbox ran out of memory.");
		case "plan_approval":
		case "replan_approval":
		case "single_suggested":
			return words("The planner did not file a plan Windlass can show. Ask for a new plan, or give up.");
	}
}

/** What a place outside Windlass shows of a plan, as data. */
export interface PlanWords {
	goal: string;
	/** The parts' titles, at most a few, and how many more there are. Empty when the planner suggests one piece. */
	parts: { shown: string[]; more: number };
	checks: { shown: string[]; more: number };
	/** "$6", or null for a plan priced in tokens alone. */
	budget: string | null;
	/** The plan's open questions, each with its options, the recommended one marked. */
	questions: string[];
	/** The planner suggests building it in one piece: why, as it wrote it (outside text). */
	single: string | null;
	/** How many parts the plan has. */
	count: number;
}

const PARTS = 10,
	CHECKS = 4,
	QUESTIONS = 8;

/** A plan's line as one plain line, without a list mark of its own: the place lists it. */
const listLine = (text: string) =>
	text
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^(?:[-*+•]|\d+[.)])\s+/, "");

const few = (lines: readonly string[], most: number) => ({
	shown: lines.slice(0, most).map(listLine),
	more: Math.max(0, lines.length - most),
});

/** The plan's question with its options, the recommended one marked. */
function planAsk(ask: FeaturePlan["questions"][number]): string {
	const options = ask.options ?? [];
	const named = options.map(option => (option === ask.recommended ? `${option} (recommended)` : option));
	if (named.length) return `${listLine(ask.text)} Options: ${named.map(listLine).join("; ")}`;
	return ask.recommended ? `${listLine(ask.text)} Recommended: ${listLine(ask.recommended)}` : listLine(ask.text);
}

/** The planner's own words for one piece: the question's text without the platform's lines that lead it. */
function singleCase(question: ItemQuestion): string {
	let text = question.text;
	for (const line of [question.criticReason, ...(question.criticFindings ?? [])])
		if (line && text.startsWith(line + "\n")) text = text.slice(line.length + 1);
	return text.trim();
}

/** `plan` as a place outside Windlass shows it, for `question` (the plan question that waits). */
export function planWords(plan: FeaturePlan, question: ItemQuestion | null): PlanWords {
	const single = question?.kind === "single_suggested";
	const open = openPlanQuestions(plan);
	return {
		goal: plan.spec.goal.replace(/\s+/g, " ").trim(),
		parts: single
			? { shown: [], more: 0 }
			: few(
					plan.subtasks.map(part => part.title),
					PARTS,
				),
		checks: few(plan.spec.acceptance, CHECKS),
		budget: plan.budget.usd === undefined ? null : spellUsd(plan.budget.usd),
		questions: open.slice(0, QUESTIONS).map(planAsk),
		single: single && question ? singleCase(question) : null,
		count: plan.subtasks.length,
	};
}

/** The headings a place puts over a plan's lists. */
export const planHeadings = {
	goal: "Goal:",
	parts: (count: number) => (count === 1 ? "1 subtask:" : `${count} subtasks:`),
	checks: "Checks:",
	budget: "Budget:",
	/** The budget's amount, after its heading: it holds only what API keys pay for. */
	upTo: (usd: string) => `up to about ${usd} on API keys. Work your plan pays for doesn't count.`,
	/** Under the notice that says they hold the approval (wording.ts `questionsFirst`): only where they are answered. */
	questions: (n: number) => (n === 1 ? "Question to answer in Windlass:" : "Questions to answer in Windlass:"),
	single: (count: number) =>
		`The planner suggests building this in one piece instead of ${count === 1 ? "1 subtask" : `${count} subtasks`}. Its reason:`,
	more: (n: number) => `and ${n} more`,
	choices: "In Windlass you can:",
};

/**
 * How the plan or a question was answered, said under its notice once it closed. `who`: the item's person, as the place
 * writes them (only they answer). `choice`: the picked choice's plain label, made safe by the place.
 */
export function answeredWords(how: Resolution, who: string, choice: string | null): string {
	if (how === "closed") return "No longer open.";
	const where = how.by === "web" ? "" : ` in ${sourceCaps(how.by.source).displayName}`;
	if (how.approved) return `Plan approved by ${who}${where}.`;
	if (how.picked === "run_single") return `${who} approved building it in one piece${where}.`;
	if (how.picked === "orchestrate_anyway") return `${who} asked to split it into subtasks${where}.`;
	if (how.picked === "revise") return `${who} asked for changes${where}${how.note ? ":" : "."}`;
	if (how.picked === "reply") return `${who} answered the agent${where || " in Windlass"}.`;
	if (how.picked === "add_secret") return `${who} added the secret in Windlass.`;
	if (!choice) return `Answered by ${who}${where}.`;
	return `Answered by ${who}${where}: ${choice}${/[.!?…]$/.test(choice) ? "" : "."}`;
}

/** The picked choice's plain label (`plainChoice`), from the resolution's label and id. */
export const pickedLabel = (how: Exclude<Resolution, "closed">) =>
	how.choice === undefined ? null : how.picked ? plainChoice({ id: how.picked, label: how.choice }) : how.choice;

/** Said in a Linear status where its status is left as it was for an item that stopped or was cancelled. */
export const statusKeptWords = "Windlass leaves the issue's Linear status as it is.";
