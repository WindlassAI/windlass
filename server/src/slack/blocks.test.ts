/** Run from server with npx tsx --test src/slack/blocks.test.ts. */
import assert from "node:assert/strict";
import { COVERS } from "../factory/untrusted.js";
import { test } from "node:test";
import type { ChoiceId, ClaimCheck, FeaturePlan, ItemQuestion } from "../contract.js";
import { askWords } from "../sources/asking.js";
import { CHOICES, choice } from "../factory/answered.js";
import {
	cut,
	LIMITS,
	planAnswerModal,
	planPost,
	questionPost,
	revisionModal,
	slackChoices,
	withoutButtons,
	type Block,
} from "./blocks.js";
import { parseInteraction } from "./interactions.js";
import { hostCaps } from "../codehost/capabilities.js";
import { postFor, resolvedLine, statusMessage, type SlackEffect, type SlackItem } from "./thread.js";

const url = "https://windlass.test/items/i_1";
const words = { title: "Search work", lead: "<@U1>, plan ready, waiting for approval here." };
const question = (over: Partial<ItemQuestion> = {}): ItemQuestion => ({
	id: "q1",
	kind: "turn_refused",
	text: "The provider refused the turn.",
	askedAt: 1,
	recommended: "again",
	choices: [
		{ id: "again", label: "Try again" },
		{ id: "give_up", label: "Give up" },
		{ id: "reply", label: "Reply" },
	],
	...over,
});
const plan = (over: Partial<FeaturePlan> = {}): FeaturePlan => ({
	version: 2,
	status: "proposed",
	budget: { tokens: 900_000, hostedSeconds: 3600 },
	compare: { singleBudget: { tokens: 400_000, hostedSeconds: 1800 } },
	spec: { goal: "Ship <!channel> search", requirements: [], outOfScope: [], acceptance: ["pnpm test passes"] },
	questions: [
		{ id: "p1", text: "Keep the old index?", recommended: "No" },
		{ id: "p2", text: "Answered", answer: "yes" },
	],
	subtasks: Array.from({ length: 12 }, (_, n) => ({
		key: `s${n}`,
		title: `Part ${n}`,
		brief: "",
		acceptance: [],
		dependsOn: [],
		owns: [],
		budget: { tokens: 1000 },
	})),
	singleSuggested: null,
	...over,
});
const actionBlocks = (blocks: Block[] | undefined) => (blocks ?? []).filter(b => b.type === "actions");
/** The message's own buttons: the row with "Open in Windlass". */
const elements = (blocks: Block[] | undefined) =>
	(actionBlocks(blocks).find(b => (b.elements as Block[]).some(e => e.action_id === "open"))?.elements ??
		[]) as Block[];
const texts = (blocks: Block[] | undefined) => JSON.stringify(blocks ?? []);
type Inline = { type: string; text?: string; user_id?: string; style?: { bold?: boolean; italic?: boolean } };
/** Every rich text element of the message, in order: what Slack shows of each rich text block. */
const inlines = (blocks: Block[] | undefined): Inline[] =>
	(blocks ?? []).filter(b => b.type === "rich_text").flatMap(b => (b.elements as Block[]).flatMap(walk));
const walk = (node: Block): Inline[] =>
	Array.isArray(node.elements) ? (node.elements as Block[]).flatMap(walk) : [node as unknown as Inline];
/** A rich text block as Slack shows it: bold as *x*, italic as _x_, a member as <@U>, lists as • lines. */
function shown(block: Block): string {
	const inline = (e: Inline) =>
		e.type === "user"
			? `<@${e.user_id}>`
			: e.style?.bold
				? `*${e.text}*`
				: e.style?.italic
					? `_${e.text}_`
					: (e.text ?? "");
	return (block.elements as Block[])
		.map(part =>
			part.type === "rich_text_list"
				? (part.elements as Block[]).map(item => "\n• " + walk(item).map(inline).join("")).join("")
				: "\n" + walk(part).map(inline).join(""),
		)
		.join("")
		.trim();
}
const richTexts = (blocks: Block[] | undefined) => (blocks ?? []).filter(b => b.type === "rich_text").map(shown);

test("cut keeps the limit and never splits a surrogate pair", () => {
	assert.equal(cut("short", 10), "short");
	const long = cut("a".repeat(5000), LIMITS.section);
	assert.equal(long.length, LIMITS.section);
	assert.ok(long.endsWith("…"));
	assert.equal(cut("ab😀cd", 4), "ab…");
});

test("plan post labels its sections, lists one item per line, cuts long lists and offers Approve, Request changes and Open", () => {
	const ask = question({
		id: "plan-q",
		kind: "plan_approval",
		recommended: "approve",
		choices: [
			{ id: "approve", label: "Approve" },
			{ id: "revise", label: "Revise" },
			{ id: "give_up", label: "Give up" },
		],
	});
	const post = planPost("i_1", ask, plan(), url, words, "U1");
	const full = post.full!.blocks!;
	assert.equal(full[0]!.type, "header");
	assert.match(texts(full), /Plan for Search work/);
	assert.match(texts(full), /<@U1>, plan ready, waiting for approval here/);
	const sections = richTexts(full);
	assert.equal(sections[0], "*Goal*\nShip <!channel> search");
	assert.ok(
		sections.includes(
			"*Subtasks*\n" + [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `• Part ${n}`).join("\n") + "\nand 2 more",
		),
	);
	assert.ok(sections.includes("*Checks*\n• pnpm test passes"));
	assert.ok(sections.includes("*Questions*\nAnswer them here to approve the plan."));
	assert.ok(sections.includes("Keep the old index?\nRecommended: No"));
	assert.ok(sections.includes("Answered\nAnswered by <@U1>: yes"));
	// Money in dollars, never tokens: a plan priced only in tokens shows no budget.
	assert.doesNotMatch(texts(full), /tokens|Budget|version/);
	assert.doesNotMatch(texts(full), /Full plan/, "one way to open the item: its button");
	const priced = planPost("i_1", ask, plan({ budget: { tokens: 900_000, hostedSeconds: 3600, usd: 4.1 } }), url, words);
	assert.ok(
		richTexts(priced.full!.blocks).includes(
			"*Budget*\nUp to about $4.10 on API keys. Work your plan pays for doesn't count.",
		),
	);
	// The short card first: the lead, the goal, the questions and the buttons; the details below.
	const order = full.map(b => (b.type === "rich_text" ? shown(b).split("\n")[0] : b.type));
	const main = full.indexOf(actionBlocks(full).at(-1)!);
	assert.deepEqual(order.slice(0, 3), ["header", "section", "*Goal*"]);
	assert.ok(order.indexOf("*Questions*") < main && main < order.indexOf("*Subtasks*"));
	assert.ok(order.indexOf("*Subtasks*") < order.indexOf("*Checks*"));
	// Approval waits for the open question.
	assert.deepEqual(
		elements(full).map(b => b.action_id),
		["revise", "open"],
	);
	const ready = planPost("i_1", ask, plan({ questions: [{ id: "p2", text: "Answered", answer: "yes" }] }), url, words);
	const buttons = elements(ready.full!.blocks);
	assert.deepEqual(
		buttons.map(b => b.action_id),
		["approve", "revise", "open"],
	);
	assert.equal(buttons[0]!.style, "primary");
	assert.deepEqual(JSON.parse(String(buttons[0]!.value)), { i: "i_1", q: "plan-q", v: 2, c: "approve" });
	assert.ok(!richTexts(ready.full!.blocks).some(text => text.startsWith("*Questions*\nAnswer")));
	assert.doesNotMatch(post.brief.text, /Ship/);
	assert.doesNotMatch(texts(post.brief.blocks), /Ship|Keep the old index/);
	assert.match(texts(post.brief.blocks), /\*Search work\*\\n<@U1>, plan ready, waiting for approval/);
	assert.match(texts(post.brief.blocks), /This plan has open questions\. Answer them in Windlass before approving\./);
	assert.deepEqual(
		elements(ready.brief.blocks).map(b => b.action_id),
		["approve", "revise", "open"],
	);
	assert.doesNotMatch(texts(ready.brief.blocks), /open questions/);
	assert.ok(full.length <= 50);
	for (const block of full) {
		const text = (block.text as { text?: string } | undefined)?.text;
		if (text) assert.ok(text.length <= LIMITS.section);
	}
});

test("what others wrote reaches a plan post only as plain text: no mrkdwn, links or mentions", () => {
	const hostile = "*bold* <https://evil.test|click> <@U666> <!here> :fire:";
	const ask = question({ id: "plan-q", kind: "plan_approval", choices: [choice("approve"), choice("revise")] });
	const post = planPost(
		"i_1",
		ask,
		plan({
			spec: { goal: hostile, requirements: [], outOfScope: [], acceptance: [hostile] },
			subtasks: [0, 1].map(n => ({
				key: `s${n}`,
				title: hostile,
				brief: "",
				acceptance: [],
				dependsOn: [],
				owns: [],
				budget: { tokens: 1 },
			})),
			questions: [
				{ id: "p1", text: hostile, why: hostile, options: [hostile, "b"], recommended: hostile },
				{ id: "p2", text: hostile, answer: hostile },
			],
		}),
		url,
		words,
		"U1",
	);
	for (const message of [post.brief, post.full!]) {
		for (const block of message.blocks!) {
			// Our own mrkdwn (the lead) never carries their words.
			const mrkdwn = JSON.stringify(block).match(/"type":"mrkdwn","text":"[^"]*"/g) ?? [];
			for (const text of mrkdwn) assert.ok(!text.includes("evil.test") && !text.includes("U666"), text);
		}
		// In rich text, their words are text elements; the only member named is the item's person.
		for (const e of inlines(message.blocks)) {
			assert.ok(e.type === "text" || (e.type === "user" && e.user_id === "U1"), JSON.stringify(e));
		}
	}
	assert.ok(inlines(post.full!.blocks).some(e => e.text === hostile));
	// Button labels are plain_text.
	for (const block of actionBlocks(post.full!.blocks))
		for (const e of block.elements as Block[])
			if (e.text) assert.equal((e.text as { type: string }).type, "plain_text");
});

test("an open plan question offers its options, the recommended one marked, and a menu when there are many", () => {
	const ask = question({ id: "plan-q", kind: "plan_approval", choices: [choice("revise")] });
	const many = Array.from({ length: 7 }, (_, n) => `Option ${n}`);
	const post = planPost(
		"i_1",
		ask,
		plan({
			subtasks: [],
			questions: [
				{ id: "few", text: "Which index?", options: ["Old", "New"], recommended: "New" },
				{ id: "many", text: "Which shard?", options: many, recommended: "Option 3" },
				{ id: "free", text: "What should it be called?", recommended: "search" },
				{ id: "done", text: "Keep logs?", answer: "No", answeredBy: "critic" },
			],
		}),
		url,
		words,
		null,
	);
	const rows = actionBlocks(post.full!.blocks);
	const [few, menu, free, recommended, main] = rows;
	assert.equal(rows.length, 5);
	assert.deepEqual(
		(few!.elements as Block[]).map(b => [b.action_id, (b.text as { text: string }).text, b.style ?? null]),
		[
			["plan_answer:few:0", "Old", null],
			["plan_answer:few:1", "New (recommended)", "primary"],
		],
	);
	assert.deepEqual(JSON.parse(String((few!.elements as Block[])[1]!.value)), {
		i: "i_1",
		q: "plan-q",
		v: 2,
		c: "plan_answer",
		p: "few",
		o: 1,
	});
	const select = (menu!.elements as Block[])[0]!;
	assert.equal(select.type, "static_select");
	assert.deepEqual(JSON.parse(String(menu!.block_id)), { i: "i_1", q: "plan-q", v: 2, c: "plan_answer", p: "many" });
	const options = select.options as { text: { text: string }; value: string }[];
	assert.equal(options.length, 7);
	assert.deepEqual(options[3], {
		text: { type: "plain_text", text: "Option 3 (recommended)", emoji: false },
		value: "3",
	});
	// A question without options is answered in a dialog, as the web's text field.
	assert.deepEqual(
		(free!.elements as Block[]).map(b => [b.action_id, JSON.parse(String(b.value))]),
		[["plan_write:free", { i: "i_1", q: "plan-q", v: 2, c: "plan_write", p: "free" }]],
	);
	assert.deepEqual(
		(recommended!.elements as Block[]).map(b => [
			b.action_id,
			(b.text as { text: string }).text,
			JSON.parse(String(b.value)),
		]),
		[["plan_recommended", "Use the recommended answers", { i: "i_1", q: "plan-q", v: 2, c: "plan_recommended" }]],
	);
	assert.deepEqual(
		(main!.elements as Block[]).map(b => b.action_id),
		["revise", "open"],
	);
	const sections = richTexts(post.full!.blocks);
	assert.ok(sections.includes("What should it be called?\nRecommended: search"));
	assert.ok(sections.includes("Keep logs?\nAnswered by the plan reviewer: No"));
	// The item's person without a Slack member is named in words.
	const unlinked = planPost("i_1", ask, plan({ questions: [{ id: "p", text: "Q?", answer: "A" }] }), url, words);
	assert.ok(richTexts(unlinked.full!.blocks).includes("Q?\nAnswered by the person who asked: A"));
	// One open question whose recommendation is a button needs no second button for it.
	const one = planPost(
		"i_1",
		ask,
		plan({ questions: [{ id: "few", text: "Which?", options: ["A", "B"], recommended: "B" }] }),
		url,
		words,
	);
	assert.ok(!actionBlocks(one.full!.blocks).some(b => (b.elements as Block[])[0]!.action_id === "plan_recommended"));
	// Long labels are cut to Slack's button and option limits, keeping the mark.
	const long = "x".repeat(200);
	const cutPost = planPost(
		"i_1",
		ask,
		plan({ questions: [{ id: "l", text: "Long?", options: [long, "y"], recommended: long }] }),
		url,
		words,
	);
	const label = ((actionBlocks(cutPost.full!.blocks)[0]!.elements as Block[])[0]!.text as { text: string }).text;
	assert.ok(label.length <= LIMITS.button && label.endsWith("… (recommended)"), label);
});

test("presses and dialogs that answer a plan question are read back as the item's plan answers", () => {
	const payload = (body: object) =>
		new URLSearchParams({
			payload: JSON.stringify({ team: { id: "T1" }, user: { id: "U1" }, trigger_id: "t", ...body }),
		}).toString();
	const message = { container: { channel_id: "C1", message_ts: "1.2" }, message: { ts: "1.2", text: "", blocks: [] } };
	const value = { i: "i_1", q: "plan-q", v: 2, c: "plan_answer", p: "few", o: 1 };
	const pressed = parseInteraction(
		payload({
			type: "block_actions",
			...message,
			actions: [{ action_id: "plan_answer:few:1", value: JSON.stringify(value) }],
		}),
	);
	assert.deepEqual(pressed?.value, value);
	assert.equal(pressed?.message?.ts, "1.2");
	const base = { i: "i_1", q: "plan-q", v: 2, c: "plan_answer", p: "many" };
	const chosen = parseInteraction(
		payload({
			type: "block_actions",
			...message,
			actions: [
				{
					type: "static_select",
					action_id: "plan_option",
					block_id: JSON.stringify(base),
					selected_option: { value: "6" },
				},
			],
		}),
	);
	assert.deepEqual(chosen?.value, { ...base, o: 6 });
	for (const bad of ["12", "-1", "x"])
		assert.equal(
			parseInteraction(
				payload({
					type: "block_actions",
					...message,
					actions: [{ type: "static_select", block_id: JSON.stringify(base), selected_option: { value: bad } }],
				}),
			),
			null,
		);
	assert.equal(
		parseInteraction(
			payload({ type: "block_actions", ...message, actions: [{ value: JSON.stringify({ ...value, p: "Bad key" }) }] }),
		),
		null,
	);
	// The dialog's text is the answer; its question rides in the dialog's metadata.
	const modal = planAnswerModal({ i: "i_1", q: "plan-q", v: 2, c: "plan_write", p: "free", ch: "C1", th: "1.0" }, 4000);
	assert.equal(modal.callback_id, "windlass_plan_answer");
	assert.match(
		JSON.stringify(modal.blocks),
		/"type":"plain_text_input","action_id":"note","multiline":false,"max_length":4000/,
	);
	const submit = (view: Block, note: string) =>
		parseInteraction(
			payload({ type: "view_submission", view: { ...view, state: { values: { note: { note: { value: note } } } } } }),
		);
	const typed = submit(modal, "  search-v2 ");
	assert.deepEqual(typed?.value, { i: "i_1", q: "plan-q", v: 2, c: "plan_answer", p: "free" });
	assert.equal(typed?.note, "  search-v2 ");
	assert.equal(typed?.channelId, "C1");
	assert.equal(typed?.threadTs, "1.0");
	assert.equal(submit(modal, "   "), null);
	// Each dialog submits only its own choice.
	const revise = revisionModal({ i: "i_1", q: "plan-q", v: 2, c: "revise", ch: "C1" }, 4000);
	assert.equal(submit({ ...revise, private_metadata: modal.private_metadata }, "x"), null);
	assert.equal(submit({ ...modal, callback_id: "__proto__" }, "x"), null);
	assert.equal(submit(revise, "Split it")?.value.c, "revise");
});

test("plan post offers Approve for a plan with a part on another agent, as for any other", () => {
	const ask = question({
		kind: "plan_approval",
		choices: [
			{ id: "approve", label: "Approve" },
			{ id: "revise", label: "Revise" },
		],
	});
	const withClaude = plan({
		questions: [],
		subtasks: [
			{
				key: "s",
				title: "Run",
				brief: "",
				acceptance: [],
				dependsOn: [],
				owns: [],
				budget: { tokens: 1 },
				agent: { harness: "claude" },
			},
		],
	});
	assert.deepEqual(
		slackChoices(ask, withClaude).map(c => c.id),
		["approve", "revise"],
	);
	const post = planPost("i_1", ask, withClaude, url, words);
	assert.deepEqual(
		elements(post.full!.blocks).map(b => b.action_id),
		["approve", "revise", "open"],
	);
	assert.doesNotMatch(texts(post.full!.blocks), /without asking|Confirm/);
});

test("question post offers each pressable choice and marks the recommended one", () => {
	const post = questionPost("i_1", question(), url, words);
	const buttons = elements(post.full!.blocks);
	assert.deepEqual(
		buttons.map(b => b.action_id),
		["choice:again", "choice:give_up", "open"],
	);
	assert.equal(buttons[0]!.style, "primary");
	assert.equal(buttons[1]!.style, undefined);
	assert.match(texts(post.full!.blocks), /The provider refused the turn/);
	assert.doesNotMatch(texts(post.brief.blocks), /refused/);
	assert.deepEqual(
		elements(post.brief.blocks).map(b => b.action_id),
		["choice:again", "choice:give_up", "open"],
	);
});

test("builder text, check output and secret requests never reach a post", () => {
	const asked = question({
		kind: "agent_ask",
		asked: { text: "SECRET-BUILDER-TEXT", options: ["BUILDER-OPTION"] },
		check: { name: "c", command: "make", exitCode: 1, kind: "not_found", line: "CHECK-LINE", excerpt: "CHECK-EXCERPT" },
	});
	const post = questionPost("i_1", asked, url, words);
	for (const message of [post.brief, post.full!]) {
		const raw = JSON.stringify(message);
		for (const hidden of ["SECRET-BUILDER-TEXT", "BUILDER-OPTION", "CHECK-LINE", "CHECK-EXCERPT"])
			assert.ok(!raw.includes(hidden), hidden);
		assert.deepEqual(
			elements(message.blocks).map(b => b.action_id),
			["open"],
		);
	}
	const secret = questionPost(
		"i_1",
		question({ kind: "secret_needed", secret: { name: "TOKEN", why: "SECRET-WHY" }, text: "Needs TOKEN" }),
		url,
		words,
	);
	// The lead says a secret is needed (thread.ts); only the full form names it.
	assert.ok(!JSON.stringify(secret).includes("SECRET-WHY") && !JSON.stringify(secret.brief).includes("TOKEN"));
	assert.deepEqual(richTexts(secret.full!.blocks), ["*Secret: *TOKEN"]);
	for (const message of [secret.brief, secret.full!])
		assert.deepEqual(
			elements(message.blocks).map(b => [b.action_id, (b.text as { text: string }).text]),
			[["open", "Add it in Windlass"]],
		);
});

test("a question post says what is needed in plain words, not the item page's text, and lists what only Windlass takes", () => {
	const review = questionPost(
		"i_1",
		question({
			kind: "review_question",
			text: "The second agent reviewed abc1234 and has questions only you can answer. Read them in its review below.",
			choices: [choice("fix"), choice("reply")],
			recommended: "fix",
		}),
		url,
		words,
	);
	// The lead says what is needed (thread.ts); the full form adds only what it leaves out.
	assert.deepEqual(richTexts(review.full!.blocks), ["*Also in Windlass:*\n• Answer the agent"]);
	assert.doesNotMatch(texts(review.full!.blocks), /below/);
	// Outside text is plain text in rich text: never mrkdwn.
	assert.ok(inlines(review.full!.blocks).every(e => e.type === "text"));
	const agent = questionPost(
		"i_1",
		question({ kind: "agent_ask", choices: [choice("reply"), choice("give_up")] }),
		url,
		words,
	);
	assert.doesNotMatch(texts(agent.full!.blocks), /stopped to ask/);
	// The specifics the lead leaves out, such as who pushed, follow in the full form as plain text.
	const pushed = questionPost(
		"i_1",
		question({ kind: "branch_push", push: { author: "<!here> Ann" } as never, choices: [choice("give_up")] }),
		url,
		words,
	);
	assert.deepEqual(richTexts(pushed.full!.blocks), [
		"<!here> Ann pushed to the branch Windlass works on. Decide how the work goes on.",
	]);
	assert.ok(!JSON.stringify(pushed.brief).includes("Ann"));
	// Someone else's push: the post says, as the item's page does, what continuing runs and that it covers the item.
	const theirs = questionPost(
		"i_1",
		question({
			kind: "branch_push",
			text: `@ann pushed to the branch. How should the work continue? Continuing runs text from someone else. ${COVERS.item}`,
			push: { author: "Ann" } as never,
			choices: [choice("give_up")],
		}),
		url,
		words,
	);
	assert.deepEqual(richTexts(theirs.full!.blocks), [
		`Ann pushed to the branch Windlass works on. Decide how the work goes on. Continuing runs their commit, text from someone else. ${COVERS.item}`,
	]);
});

test("resolution lines say who answered and where, without buttons", () => {
	const q = question();
	assert.equal(
		resolvedLine(q, { kind: "answer", question: "q1", choice: "give_up", by: "person:u" } as never),
		"Answered in Windlass: Give up",
	);
	assert.equal(
		resolvedLine(q, { kind: "answer", question: "q1", choice: "again", by: "person:u" } as never, "U1"),
		"Answered by <@U1>: Try again",
	);
	assert.equal(
		resolvedLine(q, { kind: "approve_plan", version: 1, by: "person:u" } as never, "U1"),
		"✓ Approved by <@U1>",
	);
	assert.equal(
		resolvedLine(q, { kind: "approve_plan", version: 1, by: "person:u" } as never),
		"✓ Approved in Windlass",
	);
	const revise = question({ choices: [choice("revise")] });
	const asked = { kind: "answer", question: "q1", choice: "revise", note: "Split it", by: "person:u" } as never;
	assert.equal(resolvedLine(revise, asked, "U1"), "<@U1> asked for changes");
	assert.equal(resolvedLine(q, { kind: "cancel", by: "person:u" } as never), "This question is no longer open.");
	assert.equal(resolvedLine(q, { kind: "turn_ended" } as never), "This question is no longer open.");
	const odd = question({ choices: [{ id: "give_up", label: "Stop <now> & drop" }] });
	const line = resolvedLine(odd, { kind: "answer", question: "q1", choice: "give_up", by: "person:u" } as never, "U1");
	assert.equal(line, "Answered by <@U1>: Stop &lt;now&gt; &amp; drop");
	const message = withoutButtons(questionPost("i_1", odd, url, words).full!, line);
	assert.match(JSON.stringify(message.blocks), /<@U1>.*&lt;now&gt;/);
	assert.deepEqual(elements(message.blocks), []);
});

test("a closed plan keeps what was approved: only its buttons become a line", () => {
	const ask = question({ kind: "plan_approval", choices: [choice("approve"), choice("revise")] });
	const post = planPost("i_1", ask, plan({ questions: [{ id: "p", text: "Q?", options: ["A", "B"] }] }), url, words);
	const closed = withoutButtons(post.full!, "✓ Approved by <@U1>");
	assert.deepEqual(actionBlocks(closed.blocks), [], "the questions' buttons go too");
	assert.deepEqual(
		closed.blocks!.slice(0, -1),
		post.full!.blocks!.filter(b => b.type !== "actions"),
	);
	assert.deepEqual(closed.blocks!.at(-1), {
		type: "context",
		elements: [{ type: "mrkdwn", text: "✓ Approved by <@U1>" }],
	});
});

test("giving up and starting over ask to confirm and are never the highlighted choice", () => {
	const ask = question({
		recommended: "give_up",
		choices: [choice("give_up"), choice("retry"), choice("again")],
	});
	const [giveUp, retry, again] = elements(questionPost("i_1", ask, url, words).full!.blocks);
	for (const b of [giveUp!, retry!]) {
		assert.equal(b.style, undefined);
		assert.equal((b.confirm as { style: string }).style, "danger");
	}
	assert.match(JSON.stringify(giveUp!.confirm), /Give up\?/);
	assert.match(JSON.stringify(retry!.confirm), /Start over\?/);
	assert.equal(again!.confirm, undefined);
});

test("a claim of no change says whether a second agent agreed, and the full post gives the builder's reason", () => {
	const claim = (checked: ClaimCheck) =>
		question({
			kind: "no_change_claim",
			text: "The page's own text.\nWhy: <!here> already done",
			claim: { reason: "<!here> already done", checked },
			recommended: checked === "agreed" ? "accept_no_change" : "again",
			choices:
				checked === "agreed"
					? [choice("accept_no_change"), choice("again"), choice("give_up")]
					: [choice("again"), choice("accept_no_change"), choice("give_up")],
		});
	const github = hostCaps("github");
	const leads = (["agreed", "disputed", "unchecked"] as const).map(
		checked => askWords(claim(checked), github, null, null).lead,
	);
	assert.deepEqual(leads, [
		"The agent found the task needed no change, and a second agent agreed. Accept it, or have the agent work on it.",
		"The agent found the task needed no change, but a second agent did not confirm it. Accept it, or have the agent work on it.",
		"The agent found the task needed no change, and nobody checked it. Accept it, or have the agent work on it.",
	]);
	const unchecked = questionPost("i_1", claim("unchecked"), url, words);
	// The highlighted button is working on it, not accepting, when nobody checked the claim.
	const buttons = elements(unchecked.full!.blocks);
	assert.deepEqual(
		buttons.map(b => [b.action_id, b.style]),
		[
			["choice:again", "primary"],
			["choice:accept_no_change", undefined],
			["choice:give_up", undefined],
			["open", undefined],
		],
	);
	// The reason is outside text: plain text in the full form, never in the brief one.
	assert.deepEqual(richTexts(unchecked.full!.blocks), [
		`${leads[2]} The agent's own words, which Windlass did not check: "<!here> already done"`,
	]);
	assert.ok(inlines(unchecked.full!.blocks).every(e => e.type === "text"));
	assert.ok(!JSON.stringify(unchecked.brief).includes("already done"));
	assert.equal(elements(questionPost("i_1", claim("agreed"), url, words).full!.blocks)[0]!.style, "primary");
});

const singleAsk = (over: Partial<ItemQuestion> = {}) =>
	question({
		id: "single-q",
		kind: "single_suggested",
		text: "The item has no budget to check the plan against.\nOne small docs edit to CONTRIBUTING.md.",
		criticReason: "The item has no budget to check the plan against.",
		recommended: "run_single",
		choices: [choice("run_single"), choice("orchestrate_anyway")],
		...over,
	});
const singlePlan = (questions: FeaturePlan["questions"]) =>
	plan({ subtasks: [], singleSuggested: "One small docs edit to CONTRIBUTING.md.", questions });
const labelled = (blocks: Block[] | undefined) =>
	elements(blocks).map(b => [b.action_id, (b.text as { text: string }).text, b.style ?? null]);

test("a one-implementer plan is posted as a plan, listing its open questions and holding back its approval", () => {
	const ask = singleAsk();
	const open = singlePlan([
		{ id: "p1", text: "Keep the old index?", recommended: "No" },
		{ id: "p2", text: "Answered", answer: "yes" },
	]);
	assert.deepEqual(
		slackChoices(ask, open).map(c => c.id),
		["orchestrate_anyway"],
	);
	const post = planPost("i_1", ask, open, url, words, "U1");
	const full = texts(post.full!.blocks);
	assert.match(full, /One agent can do this: Search work/);
	assert.doesNotMatch(full, /version/);
	const sections = richTexts(post.full!.blocks);
	assert.equal(sections[0], "*Goal*\nShip <!channel> search");
	// The planner's case is labelled; why it was not approved automatically is a note of its own.
	assert.ok(sections.includes("*Why one agent*\nOne small docs edit to CONTRIBUTING.md."));
	assert.ok(!sections.some(text => text.includes("Automatic approval")));
	assert.match(
		full,
		/"type":"context","elements":\[\{"type":"plain_text","text":"The item has no budget to check the plan against\./,
	);
	assert.ok(sections.includes("Keep the old index?\nRecommended: No"));
	assert.ok(sections.includes("*Checks*\n• pnpm test passes"));
	assert.doesNotMatch(full, /Subtasks/, "no empty subtasks list");
	assert.doesNotMatch(full, /in Windlass before approving/, "answered here");
	assert.deepEqual(
		actionBlocks(post.full!.blocks).flatMap(b => (b.elements as Block[]).map(e => e.action_id)),
		["plan_write:p1", "plan_recommended", "choice:orchestrate_anyway", "open"],
	);
	for (const message of [post.brief, post.full!])
		assert.deepEqual(labelled(message.blocks), [
			["choice:orchestrate_anyway", "Split it into subtasks", null],
			["open", "Open in Windlass", null],
		]);
	// What the button carries is the web's answer to that question.
	assert.deepEqual(JSON.parse(String(elements(post.full!.blocks)[0]!.value)), {
		i: "i_1",
		q: "single-q",
		v: 2,
		c: "orchestrate_anyway",
	});
	// Posted as a plain question (a plan from an earlier turn), the plan still holds the approval back.
	assert.deepEqual(
		elements(questionPost("i_1", ask, url, words, open).full!.blocks).map(b => b.action_id),
		["choice:orchestrate_anyway", "open"],
	);
});

test("with its questions answered, a one-implementer plan offers both of the web's choices in short words", () => {
	const answered = singlePlan([{ id: "p1", text: "Keep the old index?", answer: "No" }]);
	const post = planPost("i_1", singleAsk(), answered, url, words);
	assert.deepEqual(labelled(post.full!.blocks), [
		["choice:run_single", "Approve: one agent", "primary"],
		["choice:orchestrate_anyway", "Split it into subtasks", null],
		["open", "Open in Windlass", null],
	]);
	assert.doesNotMatch(texts(post.full!.blocks), /Answer the open questions/);
	assert.deepEqual(JSON.parse(String(elements(post.full!.blocks)[0]!.value)).c, "run_single");
	// The web offers no revision here, so neither does Slack.
	assert.ok(!elements(post.full!.blocks).some(b => b.action_id === "revise"));
});

test("every choice Slack can show has a short label that Slack does not cut", () => {
	const ids = Object.keys(CHOICES) as ChoiceId[];
	// One question per choice: a message holds at most 25 buttons.
	const shown = ids.flatMap(id =>
		elements(questionPost("i_1", question({ choices: [choice(id)] }), url, words).full!.blocks).filter(
			b => b.action_id !== "open",
		),
	);
	assert.equal(shown.length, ids.length - 2, "reply and add_secret need input");
	for (const b of shown) {
		const text = (b.text as { text: string }).text;
		assert.ok(text.length <= 30 && text.length <= LIMITS.button && !text.endsWith("…"), text);
	}
	for (const kind of ["plan_approval", "replan_approval", "single_suggested"] as const) {
		const ask = question({ kind, choices: ids.map(choice) });
		for (const b of elements(planPost("i_1", ask, plan({ questions: [] }), url, words).full!.blocks)) {
			const text = (b.text as { text: string }).text;
			assert.ok(text.length <= 30 && !text.endsWith("…"), `${kind}: ${text}`);
		}
	}
});

test("resolution lines say one implementer and a split as what was done", () => {
	const ask = singleAsk();
	const by = (picked: string) => ({ kind: "answer", question: "single-q", choice: picked, by: "person:u" }) as never;
	assert.equal(resolvedLine(ask, by("run_single"), "U1"), "✓ Approved for one agent by <@U1>");
	assert.equal(resolvedLine(ask, by("run_single")), "✓ Approved for one agent in Windlass");
	assert.equal(resolvedLine(ask, by("orchestrate_anyway"), "U1"), "Asked for a plan with subtasks by <@U1>");
	// The plan question that did not list one implementer accepts it as well.
	const planAsk = question({ id: "single-q", kind: "plan_approval", choices: [choice("revise")] });
	assert.equal(resolvedLine(planAsk, by("run_single"), "U1"), "✓ Approved for one agent by <@U1>");
});

const pull = { number: 42, url: "https://github.com/acme/web/pull/42" };
const slackItem = (over: object = {}): SlackItem => ({
	item: {
		id: "i_1",
		state: "review",
		question: null,
		pr: pull,
		run: { ci: {} },
		mode: "single",
		spent: { tokens: 0, hostedSeconds: 0, turns: 1, activeSeconds: 1, usd: 1.2 },
		...over,
	} as never,
	owner: "U1",
	host: hostCaps("github"),
	modeReason: "quick",
});
const page = { title: "Add <dark> mode", question: null, plan: null, canRetry: true };
const posted = (
	s: SlackItem,
	event: SlackEffect["event"],
	extra: Partial<SlackEffect> = {},
	on: Parameters<typeof postFor>[1] = page,
) => postFor(s, on, { kind: "slack_write", key: "k", event, ...extra }, url);
const said = (post: ReturnType<typeof posted>) => texts(post?.brief.blocks);
const prLink = (words: string) => `<${pull.url}|${words}>`;

test("progress posts name the item, link the pull request, and never show a bare item link", () => {
	const opened = said(posted(slackItem({ state: "waiting" }), "pr"));
	assert.match(opened, /\*Add &lt;dark&gt; mode\*/);
	assert.ok(opened.includes(`${prLink("Pull request #42")} is open`), opened);
	assert.ok(opened.includes(`<${url}|Open in Windlass>`));
	const done = said(posted(slackItem({ state: "done" }), "done"));
	assert.ok(done.includes(`Done: ${prLink("pull request #42")} was merged. Cost $1.20.`), done);
	for (const post of [opened, done]) assert.doesNotMatch(post.replaceAll(`<${url}|`, ""), /items\/i_1/);
});

test("the hand-off asks the owner to review, with the pull request first", () => {
	const ready = posted(slackItem(), "ready");
	assert.ok(said(ready).includes(`<@U1>, ${prLink("pull request #42")} is ready for your review. Cost $1.20.`));
	assert.deepEqual(
		elements(ready!.brief.blocks).map(b => [b.action_id, (b.text as { text: string }).text, b.url, b.style ?? null]),
		[
			["open_pr", "Open pull request", pull.url, "primary"],
			["open", "Open in Windlass", url, null],
		],
	);
});

test("a stopped item says why and offers Retry only where the web does", () => {
	const failed = slackItem({ state: "failed", run: { stopReason: "review" } });
	const post = posted(failed, "failed");
	assert.match(said(post), /Stopped: the code review kept asking for changes\. To try again, press Retry\./);
	assert.deepEqual(
		elements(post!.brief.blocks).map(b => [b.action_id, b.value && JSON.parse(String(b.value))]),
		[
			["retry", { i: "i_1", q: "", c: "retry" }],
			["open", undefined],
		],
	);
	const final = posted(failed, "failed", {}, { ...page, canRetry: false });
	assert.deepEqual(
		elements(final!.brief.blocks).map(b => b.action_id),
		["open"],
	);
	assert.doesNotMatch(said(final), /press Retry/);
});

test("cancelled and running again say who, without pinging the person for their own press", () => {
	const by = { by: "github:ada", why: null };
	const cancelled = posted(slackItem({ state: "cancelled" }), "cancelled", { note: { kind: "cancelled", ...by } });
	assert.match(said(cancelled), /Cancelled by @ada on GitHub\./);
	const again = posted(slackItem({ state: "working" }), "reopened", {
		note: { kind: "reopened", by: "person:u", why: null },
	});
	assert.match(said(again), /Running again\. ·/);
});

test("the status message follows the item with one line, its mode and its link", () => {
	const planning = statusMessage(
		{ ...slackItem({ state: "working", pr: null, mode: "orchestrate" }), modeReason: "plan_first" },
		page,
		url,
	);
	const shown = texts(planning.brief.blocks);
	assert.match(shown, /🔵 \*Add &lt;dark&gt; mode\*\\nWriting a plan\./);
	assert.match(shown, /Plan first: Windlass writes a plan and waits for approval/);
	assert.ok(shown.includes(`<${url}|Open in Windlass>`));
	assert.match(texts(statusMessage(slackItem({ state: "done" }), page, url).brief.blocks), /🟢/);
});

test("a plan its person edited is shown in its card again, without saying it changed after a note", () => {
	const ask = question({ id: "q2", kind: "plan_approval", choices: [choice("approve"), choice("revise")] });
	const on = { ...page, question: ask, plan: plan({ questions: [{ id: "p", text: "Q?", answer: "A" }] }) };
	const s = slackItem({ state: "waiting", pr: null, mode: "orchestrate" });
	const edited = posted(s, "plan", { question: "q2", replaces: "q1" }, on);
	assert.doesNotMatch(texts(edited!.full!.blocks), /Changed after your note/);
	assert.ok(richTexts(edited!.full!.blocks).includes("Q?\nAnswered by <@U1>: A"));
	assert.deepEqual(
		elements(edited!.full!.blocks).map(b => b.action_id),
		["approve", "revise", "open"],
	);
	assert.match(texts(posted(s, "plan", { question: "q2" }, on)!.full!.blocks), /Changed after your note/);
});

test("a raise is pressed as on the web, said in dollars or without an amount", () => {
	const ask = (label: string) => question({ kind: "budget", recommended: "raise", choices: [{ id: "raise", label }] });
	const label = (post: ReturnType<typeof questionPost>) =>
		(elements(post.full!.blocks)[0]!.text as { text: string }).text;
	assert.equal(label(questionPost("i_1", ask("Give it $2 more"), url, words)), "Give it $2 more");
	assert.equal(label(questionPost("i_1", ask("Give it 400K more tokens"), url, words)), "Go on");
	assert.deepEqual(JSON.parse(String(elements(questionPost("i_1", ask("Go on"), url, words).full!.blocks)[0]!.value)), {
		i: "i_1",
		q: "q1",
		c: "raise",
	});
});
