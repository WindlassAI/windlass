import type { ChoiceId, FeaturePlan, ItemQuestion } from "../contract.js";
import { shortLabel } from "../factory/answered.js";
import { spellUsd } from "../factory/budget.js";
import { APPROVALS, approvalHeld, openPlanQuestions, unattendedKeys } from "../factory/feature-plan.js";

export type Block = Record<string, unknown>;
export interface SlackMessage {
	text: string;
	blocks?: Block[];
}
/** `brief` is the link-only form. A mapping that allows details posts `full` instead. */
export interface SlackPost {
	brief: SlackMessage;
	full?: SlackMessage;
}
/** What a button carries: item, question, plan version and choice. Retry answers no question: `q` is empty. */
export interface ButtonValue {
	i: string;
	q: string;
	v?: number;
	c: ChoiceId;
}

// Slack's documented limits for these fields.
export const LIMITS = { section: 3000, header: 150, button: 75, actions: 25 };
const PARTS = 10,
	CHECKS = 6,
	QUESTIONS = 5;
// Choices that need more than a press: a note, a budget or a secret value.
const NEEDS_INPUT = new Set<ChoiceId>(["reply", "raise", "add_secret"]);

export function cut(text: string, most: number): string {
	if (text.length <= most) return text;
	let kept = text.slice(0, most - 1);
	if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1);
	return kept.trimEnd() + "…";
}
/** Escape our own mrkdwn. Untrusted text only goes into plain_text fields. */
export const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plain = (text: string, most = LIMITS.section) => ({ type: "plain_text", text: cut(text, most), emoji: false });
const section = (text: string): Block => ({ type: "section", text: plain(text) });
const mrkdwn = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text } });
export const link = (url: string, label: string) => `<${url}|${escapeText(label)}>`;
function list(lines: string[], most: number) {
	const shown = lines.slice(0, most).map(line => "• " + cut(line.replace(/\s+/g, " ").trim(), 300));
	if (lines.length > most) shown.push(`and ${lines.length - most} more`);
	return shown.join("\n");
}

/** Never offered in Slack: secret requests, questions whose meaning depends on builder text, and choices needing input. */
export function slackMayAnswer(question: ItemQuestion, choice: ChoiceId): boolean {
	return !question.secret && question.kind !== "secret_needed" && !question.asked && !NEEDS_INPUT.has(choice);
}
/**
 * What Slack offers of the choices the web shows. Unattended parts are confirmed on the web, and an approval the
 * web holds back (open plan questions, an approval block) is not offered at all.
 */
export function slackChoices(question: ItemQuestion, plan?: FeaturePlan | null): ItemQuestion["choices"] {
	const confirmUnattended = !!plan && unattendedKeys(plan).length > 0;
	return question.choices.filter(
		choice =>
			slackMayAnswer(question, choice.id) &&
			!(choice.id === "approve" && confirmUnattended) &&
			!(plan && approvalHeld(plan, question, choice.id)),
	);
}

// Choices that stop or throw away work: never highlighted, and confirmed in a dialog first.
const CONFIRM: Partial<Record<ChoiceId, { title: string; text: string; yes: string }>> = {
	give_up: { title: "Give up?", text: "This stops the work and keeps nothing.", yes: "Give up" },
	retry: { title: "Start over?", text: "This throws away the work done so far and starts again.", yes: "Start over" },
};
// Slack's words for the plan choices: plain words for one agent and for parts.
const SLACK_LABELS: Partial<Record<ChoiceId, string>> = {
	run_single: "Approve: one agent",
	orchestrate_anyway: "Plan it in parts",
};

function button(label: string, value: ButtonValue, primary: boolean, id = "choice:" + value.c): Block {
	const confirm = CONFIRM[value.c];
	return {
		type: "button",
		action_id: id,
		text: plain(label, LIMITS.button),
		value: JSON.stringify(value),
		...(primary && !confirm && { style: "primary" }),
		...(confirm && {
			confirm: {
				title: plain(confirm.title, 100),
				text: plain(confirm.text, 300),
				confirm: plain(confirm.yes, 30),
				deny: plain("Cancel", 30),
				style: "danger",
			},
		}),
	};
}
export const openButton = (url: string, label = "Open in Windlass", primary = false): Block => ({
	type: "button",
	action_id: "open",
	text: plain(label, LIMITS.button),
	url,
	...(primary && { style: "primary" }),
});
/** Runs a failed item again, as the web's Retry does. It answers no question. */
export const retryButton = (itemId: string): Block => ({
	type: "button",
	action_id: "retry",
	text: plain("Retry", LIMITS.button),
	value: JSON.stringify({ i: itemId, q: "", c: "retry" } satisfies ButtonValue),
});
export const actions = (elements: Block[]): Block => ({ type: "actions", elements: elements.slice(0, LIMITS.actions) });
const label = (choice: ItemQuestion["choices"][number]) => SLACK_LABELS[choice.id] ?? shortLabel(choice);

// A plan's buttons, in the item page's order: its approval first. Giving up stays on the web.
const PLAN_CHOICES: readonly ChoiceId[] = ["approve", "run_single", "orchestrate_anyway", "revise"];
const PLAN_ACTION_IDS: Partial<Record<ChoiceId, string>> = { approve: "approve", revise: "revise" };

function planButtons(itemId: string, question: ItemQuestion, plan: FeaturePlan, url: string): Block {
	const offered = slackChoices(question, plan);
	const elements = PLAN_CHOICES.flatMap(id => {
		const choice = offered.find(c => c.id === id);
		if (!choice) return [];
		const value = { i: itemId, q: question.id, v: plan.version, c: id };
		return [button(label(choice), value, APPROVALS.has(id), PLAN_ACTION_IDS[id])];
	});
	elements.push(openButton(url));
	return actions(elements);
}
const note = (text: string): Block => ({ type: "context", elements: [plain(text)] });
const context = (text: string): Block => ({ type: "context", elements: [{ type: "mrkdwn", text }] });

/** What a post says besides its content: the item's title (outside text) and its lead line (our mrkdwn, mentions in it). */
export interface PostWords {
	title: string;
	lead: string;
}
const titled = ({ title, lead }: PostWords) => mrkdwn(`*${escapeText(cut(title, 300))}*\n${lead}`);
/** A message's fallback text, which notifications show. */
const fallback = ({ title, lead }: PostWords) => `${escapeText(cut(title, 300))}: ${lead}`;

/**
 * A proposed plan: as parts, or (`single_suggested`) as the planner's case for one agent, as the web shows it. The brief
 * form names the item and offers the buttons; the plan's content is only in the full form.
 */
export function planPost(
	itemId: string,
	question: ItemQuestion,
	plan: FeaturePlan,
	url: string,
	words: PostWords,
): SlackPost {
	const single = question.kind === "single_suggested";
	const buttons = planButtons(itemId, question, plan, url);
	const text = fallback(words);
	const brief = { text, blocks: [titled(words), buttons] };
	const header = single ? `One agent can do this: ${words.title}` : `Plan for ${words.title}`;
	const blocks: Block[] = [{ type: "header", text: plain(header, LIMITS.header) }, mrkdwn(words.lead)];
	blocks.push(section("Goal: " + plan.spec.goal));
	if (single) blocks.push(section(question.text));
	if (plan.subtasks.length)
		blocks.push(
			section(
				"Parts\n" +
					list(
						plan.subtasks.map(s => s.title),
						PARTS,
					),
			),
		);
	if (plan.spec.acceptance.length) blocks.push(section("Checks\n" + list(plan.spec.acceptance, CHECKS)));
	// Dollars only: a plan priced in tokens alone shows no budget.
	if (plan.budget.usd !== undefined) blocks.push(section(`Budget: up to about ${spellUsd(plan.budget.usd)}`));
	const open = openPlanQuestions(plan);
	if (open.length) {
		const lines = open.map(q => q.text + (q.recommended ? ` (recommended: ${q.recommended})` : ""));
		blocks.push(section("Open questions\n" + list(lines, QUESTIONS)));
		blocks.push(note("Answer the open questions in Windlass before approving."));
	} else if (question.approvalBlock) blocks.push(note(question.approvalBlock));
	if (unattendedKeys(plan).length)
		blocks.push(context("Some parts run an agent that works without asking. Confirm and approve them in Windlass."));
	blocks.push(buttons);
	return { brief, full: { text, blocks } };
}

/** `plan`: the item's plan, which holds back approving it from a question that is not posted as a plan. */
export function questionPost(
	itemId: string,
	question: ItemQuestion,
	url: string,
	words: PostWords,
	plan?: FeaturePlan | null,
): SlackPost {
	const text = fallback(words);
	const secret = !!question.secret || question.kind === "secret_needed";
	const choices = secret ? [] : slackChoices(question, plan);
	const buttons = actions([
		...choices.map(choice =>
			button(label(choice), { i: itemId, q: question.id, c: choice.id }, choice.id === question.recommended),
		),
		openButton(url),
	]);
	const brief = { text, blocks: [titled(words), buttons] };
	// A secret request is answered only in Windlass, and says nothing of the secret here.
	if (secret) return { brief };
	return { brief, full: { text, blocks: [titled(words), section(question.text), buttons] } };
}

/** A post for the item's progress: its title, our line, and buttons when there is something to press. */
export function progressPost(words: PostWords, buttons: Block[] = []): SlackPost {
	return { brief: { text: fallback(words), blocks: [titled(words), ...(buttons.length ? [actions(buttons)] : [])] } };
}

/** The item's status message: the emoji and title, the status line, and under it the mode line and the item's link. */
export function statusPost(emoji: string, words: PostWords, footer: string): SlackPost {
	const head = mrkdwn(`${emoji} *${escapeText(cut(words.title, 300))}*\n${words.lead}`);
	return { brief: { text: fallback(words), blocks: [head, context(footer)] } };
}

/** `message` with its buttons replaced by a line (our mrkdwn): how its question closed, or that a press is being taken. */
export function withoutButtons(message: SlackMessage, line: string): SlackMessage {
	const kept = (message.blocks ?? []).filter(b => b.type !== "actions");
	return { text: message.text, blocks: [...kept, context(line)] };
}

/** `ch` and `th`: the channel and thread of the pressed plan, where replies about the note go. */
export function revisionModal(value: ButtonValue & { ch: string; th?: string }, most: number): Block {
	return {
		type: "modal",
		callback_id: "windlass_revise",
		private_metadata: JSON.stringify(value),
		title: plain("Request changes", 24),
		submit: plain("Send", 24),
		close: plain("Cancel", 24),
		blocks: [
			{
				type: "input",
				block_id: "note",
				label: plain("What should change in the plan?"),
				element: { type: "plain_text_input", action_id: "note", multiline: true, max_length: most },
			},
		],
	};
}
