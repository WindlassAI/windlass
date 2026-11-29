/** Run from server with npx tsx --test src/slack/blocks.test.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChoiceId, FeaturePlan, ItemQuestion } from "../contract.js";
import { CHOICES, choice } from "../factory/answered.js";
import { cut, LIMITS, planPost, questionPost, slackChoices, withoutButtons, type Block } from "./blocks.js";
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
const elements = (blocks: Block[] | undefined) => (blocks?.find(b => b.type === "actions")?.elements ?? []) as Block[];
const texts = (blocks: Block[] | undefined) => JSON.stringify(blocks ?? []);

test("cut keeps the limit and never splits a surrogate pair", () => {
	assert.equal(cut("short", 10), "short");
	const long = cut("a".repeat(5000), LIMITS.section);
	assert.equal(long.length, LIMITS.section);
	assert.ok(long.endsWith("…"));
	assert.equal(cut("ab😀cd", 4), "ab…");
});

test("plan post summarises the plan in plain words, cuts long lists and offers Approve, Request changes and Open", () => {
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
	const post = planPost("i_1", ask, plan(), url, words);
	const full = texts(post.full!.blocks);
	assert.match(full, /Ship <!channel> search/);
	assert.ok(
		post.full!.blocks!.every(
			b =>
				b.type !== "section" ||
				(b.text as { type: string }).type === "plain_text" ||
				!String((b.text as { text: string }).text).includes("<!"),
		),
		"builder text is plain_text only",
	);
	assert.match(full, /Plan for Search work/);
	assert.match(full, /<@U1>, plan ready, waiting for approval here/);
	assert.match(full, /Part 9/);
	assert.doesNotMatch(full, /Part 10/);
	assert.match(full, /and 2 more/);
	assert.match(full, /Keep the old index\? \(recommended: No\)/);
	assert.doesNotMatch(full, /Answered/);
	// Money in dollars, never tokens: a plan priced only in tokens shows no budget.
	assert.doesNotMatch(full, /tokens|Budget|version/);
	assert.doesNotMatch(full, /Full plan/, "one way to open the item: its button");
	const priced = planPost("i_1", ask, plan({ budget: { tokens: 900_000, hostedSeconds: 3600, usd: 4.1 } }), url, words);
	assert.match(texts(priced.full!.blocks), /Budget: up to about \$4\.10/);
	// Approval waits for the open question.
	assert.deepEqual(
		elements(post.full!.blocks).map(b => b.action_id),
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
	assert.doesNotMatch(post.brief.text, /Ship/);
	assert.doesNotMatch(texts(post.brief.blocks), /Ship/);
	assert.match(texts(post.brief.blocks), /\*Search work\*\\n<@U1>, plan ready, waiting for approval/);
	assert.deepEqual(
		elements(ready.brief.blocks).map(b => b.action_id),
		["approve", "revise", "open"],
	);
	assert.ok(post.full!.blocks!.length <= 50);
	for (const block of post.full!.blocks!) {
		const text = (block.text as { text?: string } | undefined)?.text;
		if (text) assert.ok(text.length <= LIMITS.section);
	}
});

test("plan post leaves Approve to Windlass when a part works without asking", () => {
	const ask = question({
		kind: "plan_approval",
		choices: [
			{ id: "approve", label: "Approve" },
			{ id: "revise", label: "Revise" },
		],
	});
	const unattended = plan({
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
		slackChoices(ask, unattended).map(c => c.id),
		["revise"],
	);
	const post = planPost("i_1", ask, unattended, url, words);
	assert.deepEqual(
		elements(post.full!.blocks).map(b => b.action_id),
		["revise", "open"],
	);
	assert.match(texts(post.full!.blocks), /works without asking/);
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
	assert.equal(secret.full, undefined);
	assert.ok(!JSON.stringify(secret).includes("TOKEN") && !JSON.stringify(secret).includes("SECRET-WHY"));
	assert.deepEqual(
		elements(secret.brief.blocks).map(b => b.action_id),
		["open"],
	);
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
	const post = planPost("i_1", ask, plan({ questions: [] }), url, words);
	const closed = withoutButtons(post.full!, "✓ Approved by <@U1>");
	assert.deepEqual(elements(closed.blocks), []);
	assert.deepEqual(closed.blocks!.slice(0, -1), post.full!.blocks!.slice(0, -1));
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

const singleAsk = (over: Partial<ItemQuestion> = {}) =>
	question({
		id: "single-q",
		kind: "single_suggested",
		text: "Automatic approval requires a plan based on trusted inputs.\nOne small docs edit to CONTRIBUTING.md.",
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
	const post = planPost("i_1", ask, open, url, words);
	const full = texts(post.full!.blocks);
	assert.match(full, /One agent can do this: Search work/);
	assert.doesNotMatch(full, /version/);
	assert.match(full, /Goal: Ship <!channel> search/);
	assert.match(full, /One small docs edit to CONTRIBUTING\.md/);
	assert.match(full, /Keep the old index\? \(recommended: No\)/);
	assert.match(full, /Answer the open questions in Windlass before approving\./);
	assert.match(full, /pnpm test passes/);
	assert.doesNotMatch(full, /Parts/, "no empty parts list");
	for (const message of [post.brief, post.full!])
		assert.deepEqual(labelled(message.blocks), [
			["choice:orchestrate_anyway", "Plan it in parts", null],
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
		["choice:orchestrate_anyway", "Plan it in parts", null],
		["open", "Open in Windlass", null],
	]);
	assert.doesNotMatch(texts(post.full!.blocks), /Answer the open questions/);
	assert.deepEqual(JSON.parse(String(elements(post.full!.blocks)[0]!.value)).c, "run_single");
	// The web offers no revision here, so neither does Slack.
	assert.ok(!elements(post.full!.blocks).some(b => b.action_id === "revise"));
});

test("an approval block holds back approving the feature, as on the web, and says why", () => {
	const block = "This repository runs no CI on pushes to feature branches.";
	const ask = question({
		kind: "plan_approval",
		approvalBlock: block,
		choices: [
			{ id: "run_single", label: "Use the current session as one implementer" },
			choice("revise"),
			choice("give_up"),
		],
	});
	const answered = plan({ questions: [] });
	const post = planPost("i_1", ask, answered, url, words);
	// One implementer needs no feature CI: the web offers it in the block's place.
	assert.deepEqual(labelled(post.full!.blocks), [
		["choice:run_single", "Approve: one agent", "primary"],
		["revise", "Request changes", null],
		["open", "Open in Windlass", null],
	]);
	assert.match(texts(post.full!.blocks), /no CI on pushes/);
	const withApprove = { ...ask, choices: [choice("approve"), ...ask.choices] };
	assert.ok(!slackChoices(withApprove, answered).some(c => c.id === "approve"));
	// Where one implementer is what the question approves, the block holds it back too.
	assert.deepEqual(
		slackChoices(singleAsk({ approvalBlock: block }), answered).map(c => c.id),
		["orchestrate_anyway"],
	);
});

test("every choice Slack can show has a short label that Slack does not cut", () => {
	const ids = Object.keys(CHOICES) as ChoiceId[];
	// One question per choice: a message holds at most 25 buttons.
	const shown = ids.flatMap(id =>
		elements(questionPost("i_1", question({ choices: [choice(id)] }), url, words).full!.blocks).filter(
			b => b.action_id !== "open",
		),
	);
	assert.equal(shown.length, ids.length - 3, "reply, raise and add_secret need input");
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
	assert.equal(resolvedLine(ask, by("orchestrate_anyway"), "U1"), "Asked for a plan in parts by <@U1>");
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
const posted = (s: SlackItem, event: SlackEffect["event"], extra: Partial<SlackEffect> = {}, on = page) =>
	postFor(s, on, { kind: "slack_write", key: "k", event, ...extra }, url);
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

test("cancelled and running again say who", () => {
	const by = { by: "person:u", why: null };
	const cancelled = posted(slackItem({ state: "cancelled" }), "cancelled", { note: { kind: "cancelled", ...by } });
	assert.match(said(cancelled), /Cancelled by <@U1>\./);
	const again = posted(slackItem({ state: "working" }), "reopened", { note: { kind: "reopened", ...by } });
	assert.match(said(again), /Running again \(retried by <@U1>\)\./);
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
