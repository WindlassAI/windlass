/** Run from server with npx tsx --test src/slack/thread.test.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { hostCaps } from "../codehost/capabilities.js";
import type { FeaturePlan, ItemQuestion } from "../contract.js";
import type { Block } from "./blocks.js";
import { postFor, resolvedPost, statusMessage, type SlackEffect, type SlackItem } from "./thread.js";

const url = "https://windlass.test/items/i_1";
const slackItem = (over: object = {}): SlackItem => ({
	item: {
		id: "i_1",
		state: "working",
		question: null,
		pr: null,
		run: { ci: {} },
		mode: "orchestrate",
		spent: { tokens: 0, hostedSeconds: 0, turns: 1, activeSeconds: 1, usd: 1.2 },
		...over,
	} as never,
	owner: "U1",
	host: hostCaps("github"),
	modeReason: "plan_first",
});
type Page = Parameters<typeof postFor>[1];
const page: Page = { title: "Search work", question: null, plan: null, canRetry: true };
const posted = (s: SlackItem, event: SlackEffect["event"], extra: Partial<SlackEffect> = {}, on: Page = page) =>
	postFor(s, on, { kind: "slack_write", key: "k", event, ...extra }, url);
const texts = (blocks: Block[] | undefined) => JSON.stringify(blocks ?? []);

const ask = (over: Partial<ItemQuestion> = {}): ItemQuestion => ({
	id: "q1",
	kind: "plan_approval",
	text: "Approve the plan?",
	askedAt: 1,
	recommended: "approve",
	choices: [
		{ id: "approve", label: "Approve" },
		{ id: "revise", label: "Request changes" },
	],
	...over,
});
const plan = (questions: FeaturePlan["questions"]): FeaturePlan => ({
	version: 1,
	status: "proposed",
	budget: { tokens: 900_000, hostedSeconds: 3600 },
	compare: { singleBudget: { tokens: 400_000, hostedSeconds: 1800 } },
	spec: { goal: "Ship search", requirements: [], outOfScope: [], acceptance: [] },
	questions,
	subtasks: [
		{ key: "a", title: "Index", brief: "", acceptance: [], dependsOn: [], owns: [], budget: { tokens: 1000 } },
	],
	singleSuggested: null,
});
// Waiting on a proposed plan: the question was filed with no run, as `asksPlan` reads it.
const waiting = {
	state: "waiting",
	run: null,
	filedTurn: null,
	featurePlan: { status: "proposed", questions: [] },
	question: { id: "q1", kind: "plan_approval" },
};

test("a person's own retry or cancel is posted without pinging them; someone else's names them", () => {
	const own = { by: "person:u", why: null };
	const again = texts(posted(slackItem(), "reopened", { note: { kind: "reopened", ...own } })?.brief.blocks);
	assert.match(again, /Running again\. ·/);
	assert.doesNotMatch(again, /<@U1>/);
	const cancelled = texts(
		posted(slackItem({ state: "cancelled" }), "cancelled", { note: { kind: "cancelled", ...own } })?.brief.blocks,
	);
	assert.match(cancelled, /Cancelled\. It can be started over in Windlass\./);
	assert.doesNotMatch(cancelled, /<@U1>/);
	const theirs = posted(slackItem(), "reopened", { note: { kind: "reopened", by: "github:ada", why: null } });
	assert.match(texts(theirs?.brief.blocks), /Running again \(retried by @ada on GitHub\)\./);
	// The status message is edited, which notifies nobody: it still says who.
	const status = statusMessage(slackItem(), page, url, { kind: "reopened", ...own });
	assert.match(texts(status.brief.blocks), /Running again \(retried by <@U1>\)\./);
});

test("a plan held by its open questions says so in the card and the status, as every place says it", () => {
	const asks = [{ id: "p1", text: "Keep the old index?", options: ["Yes", "No"] }];
	const open = { ...page, question: ask(), plan: plan(asks) };
	const s = slackItem({ ...waiting, featurePlan: { status: "proposed", questions: asks } } as never);
	const card = posted(s, "plan", { question: "q1" }, open)!;
	assert.match(texts(card.full!.blocks), /<@U1>, plan ready; 1 question to answer before it can be approved\./);
	const status = texts(statusMessage(s, open, url).brief.blocks);
	assert.match(status, /Plan ready; 1 question to answer before it can be approved\./);
	assert.doesNotMatch(status, /in this thread/);
	// Nothing open: approved here.
	const answered = [{ id: "p1", text: "Keep the old index?", answer: "No" }];
	const ready = { ...open, plan: plan(answered) };
	const done = slackItem({ ...waiting, featurePlan: { status: "proposed", questions: answered } } as never);
	assert.match(
		texts(posted(done, "plan", { question: "q1" }, ready)!.full!.blocks),
		/plan ready, waiting for approval here\./,
	);
	assert.match(texts(statusMessage(done, ready, url).brief.blocks), /waiting for approval in this thread\./);
	// A plan question written by the builder is answered on the web only.
	const asked = { ...ready, question: ask({ asked: true } as never) };
	assert.match(texts(statusMessage(done, asked, url).brief.blocks), /waiting for approval in Windlass\./);
});

test("a closed card says how it closed in place of its call to action, once", () => {
	const open = {
		...page,
		question: ask(),
		plan: plan([{ id: "p1", text: "Keep the old index?", options: ["Yes", "No"] }]),
	};
	const card = posted(slackItem(waiting), "plan", { question: "q1" }, open)!;
	const line = "✓ Approved by <@U1>";
	const closed = resolvedPost(card, { kind: "slack_write", key: "r", event: "resolved", line }, "Search work");
	for (const message of [closed.brief, closed.full!]) {
		const shown = texts(message.blocks);
		assert.doesNotMatch(shown, /answer its open questions|Answer them|"actions"|"context"/, shown);
		assert.equal(shown.split(line).length, 2, `said once: ${shown}`);
		assert.equal(message.text, `Search work: ${line}`);
	}
	assert.match(texts(closed.brief.blocks), /\*Search work\*\\n✓ Approved by <@U1>/);
	// The plan's content stays.
	assert.match(texts(closed.full!.blocks), /Keep the old index\?/);

	const question = ask({ kind: "turn_refused", choices: [{ id: "again", label: "Try again" }] });
	const asked = posted(slackItem(waiting), "question", { question: "q1" }, { ...page, question })!;
	const answered = resolvedPost(
		asked,
		{ kind: "slack_write", key: "r", event: "resolved", line: "Answered by <@U1>: Try again" },
		"Search work",
	);
	assert.match(texts(answered.full!.blocks), /\*Search work\*\\nAnswered by <@U1>: Try again"/);
	assert.doesNotMatch(texts(answered.full!.blocks), /waiting for an answer/);
});

test("a question's lead says what is needed in plain words, in the code host's names, with nothing from outside", () => {
	const gitlab = { ...slackItem(), host: hostCaps("gitlab") };
	const ci = ask({ kind: "push_ci", choices: [{ id: "fix", label: "Fix it" }], recommended: undefined });
	const failed = posted(gitlab, "question", { question: "q1" }, { ...page, question: ci })!;
	assert.match(
		texts(failed.brief.blocks),
		/\*Search work\*\\n<@U1>, the pipeline failed after a push to the merge request\. Decide whether the agent fixes it\."/,
	);
	// Who pushed is outside text: a post without details leaves it out of the lead; the full form shows it, as text.
	const push = ask({
		kind: "branch_push",
		push: { author: "<!channel>" } as never,
		choices: [{ id: "give_up", label: "Give up" }],
		recommended: undefined,
	});
	const pushed = posted(slackItem(), "question", { question: "q1" }, { ...page, question: push })!;
	assert.match(texts(pushed.brief.blocks), /<@U1>, someone pushed to the branch Windlass works on\./);
	assert.doesNotMatch(texts(pushed.brief.blocks), /channel/);
	// Answered only in Windlass: the lead says so. A secret's lead already says where its value goes.
	const agent = ask({
		kind: "agent_ask",
		asked: { text: "Which?", options: [] },
		choices: [{ id: "reply", label: "Reply" }],
	});
	assert.match(
		texts(posted(slackItem(), "question", { question: "q1" }, { ...page, question: agent })!.brief.blocks),
		/<@U1>, the agent stopped to ask you something before it goes on\. Answer it in Windlass\."/,
	);
	const secret = ask({ kind: "secret_needed", secret: { name: "TOKEN", why: "" } as never, choices: [] });
	assert.match(
		texts(posted(slackItem(), "question", { question: "q1" }, { ...page, question: secret })!.brief.blocks),
		/<@U1>, the agent needs a secret value to go on\. A secret's value is entered in Windlass only, never here\."/,
	);
	// Closed, the choices only Windlass takes go with the buttons.
	const review = ask({
		kind: "review_question",
		choices: [
			{ id: "fix", label: "Fix" },
			{ id: "reply", label: "Reply" },
		],
	});
	const card = posted(slackItem(), "question", { question: "q1" }, { ...page, question: review })!;
	assert.match(texts(card.full!.blocks), /Also in Windlass:/);
	const closed = resolvedPost(card, { kind: "slack_write", key: "r", event: "resolved", line: "Done" }, "Search work");
	assert.doesNotMatch(texts(closed.full!.blocks), /Also in Windlass|Answer the agent/);
});
