import type { ChoiceId, FeaturePlan, ItemQuestion } from "../contract.js";
import { CHOICES, shortLabel } from "../factory/answered.js";
import { spellUsd } from "../factory/budget.js";
import { APPROVALS, approvalHeld, openPlanQuestions, unattendedKeys } from "../factory/feature-plan.js";
import { hostCaps, type HostCaps } from "../codehost/capabilities.js";
import { askWords, planHeadings } from "../sources/asking.js";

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
/**
 * Presses that answer the plan's own questions, saved as the item page saves them: `plan_answer` (one of a question's
 * options, or a typed answer from the modal), `plan_write` (opens that modal) and `plan_recommended` (every open
 * question that has a recommended answer).
 */
export type PlanPress = "plan_answer" | "plan_write" | "plan_recommended";
export const PLAN_PRESSES: ReadonlySet<string> = new Set<PlanPress>(["plan_answer", "plan_write", "plan_recommended"]);
export const isPlanPress = (c: string): c is PlanPress => PLAN_PRESSES.has(c);
/**
 * What a button carries: item, question, plan version and choice. Retry answers no question: `q` is empty. A plan
 * press also names the plan's question (`p`) and the option pressed (`o`, its index).
 */
export interface ButtonValue {
	i: string;
	q: string;
	v?: number;
	c: ChoiceId | PlanPress;
	p?: string;
	o?: number;
}

// Slack's documented limits for these fields.
export const LIMITS = { section: 3000, header: 150, button: 75, actions: 25 };
const PARTS = 10,
	CHECKS = 6,
	QUESTIONS = 8,
	// A question with more options than this offers them in a menu, not as buttons.
	OPTION_BUTTONS = 5;
// Choices that need more than a press: the agent's answer, or a secret value. A raise is pressed as the web's button is,
// for one more start's worth; another amount stays on the web.
const NEEDS_INPUT = new Set<ChoiceId>(["reply", "add_secret"]);

export function cut(text: string, most: number): string {
	if (text.length <= most) return text;
	let kept = text.slice(0, most - 1);
	if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1);
	return kept.trimEnd() + "…";
}
/** Escape our own mrkdwn. Untrusted text only goes into plain_text fields. */
export const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const plain = (text: string, most = LIMITS.section) => ({ type: "plain_text", text: cut(text, most), emoji: false });
const mrkdwn = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text } });
export const link = (url: string, label: string) => `<${url}|${escapeText(label)}>`;

/*
 * Rich text. Untrusted text goes in only as `text` elements, which Slack shows as written: it reads no mrkdwn, links or
 * mentions in them (those are elements of their own), so the plain_text guarantee holds. Labels and lists are ours.
 */
type Inline = Record<string, unknown>;
const said = (text: string, most = 300, style?: { bold?: boolean; italic?: boolean }): Inline => ({
	type: "text",
	text: cut(text, most),
	...(style && { style }),
});
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const bold = (text: string): Inline => said(text, 150, { bold: true });
const paragraph = (...elements: Inline[]): Block => ({ type: "rich_text_section", elements });
const rich = (...elements: Block[]): Block => ({ type: "rich_text", elements });
/** One item per line, at most `most`, then how many more. */
function bullets(lines: string[], most: number): Block[] {
	const list: Block = {
		type: "rich_text_list",
		style: "bullet",
		elements: lines.slice(0, most).map(line => paragraph(said(oneLine(line)))),
	};
	return lines.length > most ? [list, paragraph(said(`and ${lines.length - most} more`))] : [list];
}
/** A bold label over its text. */
const labelled = (label: string, text: string, most = 1500): Block =>
	rich(paragraph(bold(label), said("\n" + text.trim(), most)));
const listed = (label: string, lines: string[], most: number): Block =>
	rich(paragraph(bold(label)), ...bullets(lines, most));

/** Never offered in Slack: secret requests, questions whose meaning depends on builder text, and choices needing input. */
export function slackMayAnswer(question: ItemQuestion, choice: ChoiceId): boolean {
	return !question.secret && question.kind !== "secret_needed" && !question.asked && !NEEDS_INPUT.has(choice);
}
const PLAN_KINDS: ReadonlySet<string> = new Set(["plan_approval", "replan_approval", "single_suggested"]);
/** Whether the plan's own questions may be answered in Slack from `question`: a plan question, with nothing secret or builder-written. */
export const slackMayAnswerPlan = (question: ItemQuestion): boolean =>
	PLAN_KINDS.has(question.kind) && !question.secret && !question.asked;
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
	const confirm = CONFIRM[value.c as ChoiceId];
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
export const actions = (elements: Block[], blockId?: string): Block => ({
	type: "actions",
	...(blockId && { block_id: blockId }),
	elements: elements.slice(0, LIMITS.actions),
});
// A raise that speaks of tokens is said without them: Slack speaks of money in dollars only.
const label = (choice: ItemQuestion["choices"][number]) =>
	SLACK_LABELS[choice.id] ??
	(choice.id === "raise" && /\btokens?\b/i.test(choice.label) ? CHOICES.raise : shortLabel(choice));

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

type PlanAsk = FeaturePlan["questions"][number];

/** The question's own words, without the platform's lines (why it was not approved automatically) that lead them. */
function promptOf(question: ItemQuestion): string {
	let text = question.text;
	for (const line of [question.criticReason, ...(question.criticFindings ?? [])])
		if (line && text.startsWith(line + "\n")) text = text.slice(line.length + 1);
	return text;
}

/** Who answered a plan question: the item's person (`owner`, a Slack member or null), or the plan reviewer. */
function answeredBy(ask: PlanAsk, owner: string | null): Inline[] {
	if (ask.answeredBy === "critic") return [said("\nAnswered by the plan reviewer: ")];
	const who: Inline = owner ? { type: "user", user_id: owner } : said("the person who asked");
	return [said("\nAnswered by "), who, said(": ")];
}

/** A plan question's text, with its background, its recommended answer where no button shows it, or its answer. */
function askBlock(ask: PlanAsk, owner: string | null): Block {
	const lines: Inline[] = [said(ask.text, 600)];
	if (ask.answer) lines.push(...answeredBy(ask, owner), said(ask.answer));
	else {
		if (ask.why) lines.push(said("\n" + ask.why, 400, { italic: true }));
		if (ask.recommended && !ask.options?.length) lines.push(said("\nRecommended: " + ask.recommended));
	}
	return rich(paragraph(...lines));
}

/**
 * How an open plan question is answered here: its options as buttons, or in a menu when there are many, the
 * recommended one marked; a question without options is answered in a dialog, as the web's text field.
 */
function askButtons(base: ButtonValue, ask: PlanAsk): Block {
	const value = { ...base, p: ask.id };
	const options = ask.options ?? [];
	const named = (option: string, most: number) =>
		option === ask.recommended ? cut(option, most - 14) + " (recommended)" : cut(option, most);
	if (!options.length)
		return actions([button("Answer…", { ...value, c: "plan_write" }, false, "plan_write:" + ask.id)]);
	const menuId = JSON.stringify({ ...value, c: "plan_answer" });
	// A menu's choice carries only its index: the rest rides in the block's id, which holds 255 characters.
	if (options.length > OPTION_BUTTONS && menuId.length <= 255)
		return actions(
			[
				{
					type: "static_select",
					action_id: "plan_option",
					placeholder: plain("Choose an answer", 150),
					options: options.map((option, o) => ({ text: plain(named(option, 75), 75), value: String(o) })),
				},
			],
			menuId,
		);
	return actions(
		options.map((option, o) =>
			button(
				named(option, LIMITS.button),
				{ ...value, c: "plan_answer", o },
				option === ask.recommended,
				`plan_answer:${ask.id}:${o}`,
			),
		),
	);
}

/** The plan's questions: the open ones first, each with its buttons, then those answered and who answered them. */
function askBlocks(itemId: string, question: ItemQuestion, plan: FeaturePlan, owner: string | null): Block[] {
	if (!plan.questions.length) return [];
	const open = openPlanQuestions(plan);
	const here = slackMayAnswerPlan(question);
	const shown = [...open, ...plan.questions.filter(ask => ask.answer)].slice(0, QUESTIONS);
	const base: ButtonValue = { i: itemId, q: question.id, v: plan.version, c: "plan_answer" };
	const head = open.length
		? here
			? "\nAnswer them here to approve the plan."
			: "\nAnswer them in Windlass before approving."
		: "";
	const blocks: Block[] = [rich(paragraph(bold("Questions"), ...(head ? [said(head)] : [])))];
	for (const ask of shown) {
		blocks.push(askBlock(ask, owner));
		if (here && !ask.answer) blocks.push(askButtons(base, ask));
	}
	const hidden = plan.questions.length - shown.length;
	if (hidden) blocks.push(rich(paragraph(said(`and ${hidden} more in Windlass`))));
	const recommended = open.filter(ask => ask.recommended);
	// Worth a button of its own where it answers more than one question, or one whose recommendation no button shows.
	if (here && (recommended.length > 1 || (recommended.length === 1 && !recommended[0]!.options?.length)))
		blocks.push(
			actions([
				button(
					recommended.length > 1 ? "Use the recommended answers" : "Use the recommended answer",
					{ ...base, c: "plan_recommended" },
					false,
					"plan_recommended",
				),
			]),
		);
	return blocks;
}

/**
 * A proposed plan: as parts, or (`single_suggested`) as the planner's case for one agent, as the web shows it. The brief
 * form names the item and offers the buttons; the plan's content is only in the full form: the goal, the plan's
 * questions with their answers, the buttons, then the details. `owner`: the item's person as a Slack member, who
 * answers the plan's questions.
 */
export function planPost(
	itemId: string,
	question: ItemQuestion,
	plan: FeaturePlan,
	url: string,
	words: PostWords,
	owner: string | null = null,
): SlackPost {
	const single = question.kind === "single_suggested";
	const buttons = planButtons(itemId, question, plan, url);
	const text = fallback(words);
	const open = openPlanQuestions(plan);
	const waiting = open.length ? [note("This plan has open questions. Answer them in Windlass before approving.")] : [];
	const brief = { text, blocks: [titled(words), ...waiting, buttons] };
	const header = single ? `One agent can do this: ${words.title}` : `Plan for ${words.title}`;
	const blocks: Block[] = [{ type: "header", text: plain(header, LIMITS.header) }, mrkdwn(words.lead)];
	blocks.push(labelled("Goal", plan.spec.goal));
	blocks.push(...askBlocks(itemId, question, plan, owner));
	blocks.push(buttons);
	if (single) blocks.push(labelled("Why one agent", promptOf(question)));
	if (plan.subtasks.length)
		blocks.push(
			listed(
				"Parts",
				plan.subtasks.map(s => s.title),
				PARTS,
			),
		);
	if (plan.spec.acceptance.length) blocks.push(listed("Checks", plan.spec.acceptance, CHECKS));
	// Dollars only: a plan priced in tokens alone shows no budget.
	if (plan.budget.usd !== undefined) {
		const upTo = planHeadings.upTo(spellUsd(plan.budget.usd));
		blocks.push(labelled("Budget", upTo.charAt(0).toUpperCase() + upTo.slice(1)));
	}
	if (question.criticReason) blocks.push(note(question.criticReason));
	if (!open.length && question.approvalBlock) blocks.push(note(question.approvalBlock));
	if (unattendedKeys(plan).length)
		blocks.push(context("Some parts run an agent that works without asking. Confirm and approve them in Windlass."));
	return { brief, full: { text, blocks } };
}

/** The headings over a question's choices that only Windlass takes: a closed question drops them with the list. */
const ELSEWHERE = { also: "Also in Windlass:", only: planHeadings.choices } as const;

/**
 * A question: the brief form names the item, says in its lead what is needed (with nothing from outside, sources/asking.ts
 * with no `safe`) and offers the buttons; the full form also gives the specifics the lead leaves out, names a secret
 * (never a value) and lists the choices only Windlass takes. Builder text never reaches a post. A secret request is
 * answered in Windlass only. `plan`: the item's plan, which holds back approving it from a question that is not posted
 * as a plan. `host`: the repository's code host, for what it calls CI and a pull request.
 */
export function questionPost(
	itemId: string,
	question: ItemQuestion,
	url: string,
	words: PostWords,
	plan?: FeaturePlan | null,
	host: Pick<HostCaps, "request" | "ci"> = hostCaps("github"),
): SlackPost {
	const text = fallback(words);
	const secret = !!question.secret || question.kind === "secret_needed";
	const choices = secret ? [] : slackChoices(question, plan);
	const buttons = actions([
		...choices.map(choice =>
			button(label(choice), { i: itemId, q: question.id, c: choice.id }, choice.id === question.recommended),
		),
		secret ? openButton(url, "Add it in Windlass", true) : openButton(url),
	]);
	const brief = { text, blocks: [titled(words), buttons] };
	const asked = askWords(question, host, null);
	const lines: Block[] = [];
	// The lead says what is needed; the specifics it leaves out (a host's reason, who pushed) follow here.
	if (asked.lead !== askWords(question, host, null, null).lead) lines.push(paragraph(said(asked.lead, 600)));
	if (asked.secret) lines.push(paragraph(bold("Secret: "), { ...said(asked.secret, 150), style: { code: true } }));
	// The agent's own words stay off Slack (`slackMayAnswer`): the lead says it asked, Windlass shows what.
	// The choices no button here takes, listed: the person picks them in Windlass.
	const elsewhere = question.choices.flatMap((choice, n) =>
		choices.some(offered => offered.id === choice.id) ? [] : [asked.choices[n]!],
	);
	if (elsewhere.length && !secret) {
		lines.push(paragraph(bold(choices.length ? ELSEWHERE.also : ELSEWHERE.only)));
		lines.push(...bullets(elsewhere, LIMITS.actions));
	}
	return { brief, full: { text, blocks: [titled(words), ...(lines.length ? [rich(...lines)] : []), buttons] } };
}

/**
 * A closed question's rich text without what still asks the person to act: the choices only Windlass takes, under
 * their heading (`questionPost`), and the line that asks for a plan's questions' answers (`askBlocks`). Null when
 * nothing is left.
 */
export function noLongerAsking(block: Block): Block | null {
	if (block.type !== "rich_text") return block;
	const headings: string[] = [ELSEWHERE.also, ELSEWHERE.only];
	const kept: Block[] = [];
	let dropping = false;
	for (const element of block.elements as Block[]) {
		const inline = (element.elements as { text?: string }[] | undefined) ?? [];
		if (element.type === "rich_text_section" && inline.length === 1 && headings.includes(inline[0]!.text ?? "")) {
			dropping = true;
			continue;
		}
		// The list under such a heading, and the "and N more" line after it.
		if (dropping && (element.type === "rich_text_list" || /^and \d+ more$/.test(inline[0]?.text ?? ""))) continue;
		dropping = false;
		const asks = (text?: string) => text?.startsWith("\nAnswer them ");
		kept.push(inline.some(e => asks(e.text)) ? { ...element, elements: inline.filter(e => !asks(e.text)) } : element);
	}
	return kept.length ? { ...block, elements: kept } : null;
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

/** A dialog with one text field, `note`, whose submission carries `value` back. */
function noteModal(
	callback: string,
	value: ButtonValue & { ch: string; th?: string },
	words: { title: string; submit: string; label: string },
	most: number,
	multiline: boolean,
): Block {
	return {
		type: "modal",
		callback_id: callback,
		private_metadata: JSON.stringify(value),
		title: plain(words.title, 24),
		submit: plain(words.submit, 24),
		close: plain("Cancel", 24),
		blocks: [
			{
				type: "input",
				block_id: "note",
				label: plain(words.label),
				element: { type: "plain_text_input", action_id: "note", multiline, max_length: most },
			},
		],
	};
}

/** `ch` and `th`: the channel and thread of the pressed plan, where replies about the note go. */
export const revisionModal = (value: ButtonValue & { ch: string; th?: string }, most: number): Block =>
	noteModal(
		"windlass_revise",
		value,
		{ title: "Request changes", submit: "Send", label: "What should change in the plan?" },
		most,
		true,
	);

/** The typed answer to one of the plan's questions, as the item page's text field takes it. */
export const planAnswerModal = (value: ButtonValue & { ch: string; th?: string }, most: number): Block =>
	noteModal(
		"windlass_plan_answer",
		{ ...value, c: "plan_answer" },
		{ title: "Answer the question", submit: "Save", label: "Your answer" },
		most,
		false,
	);
