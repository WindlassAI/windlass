/**
 * Run from server with npx tsx --test src/sources/jira.test.ts.
 *
 * What a Jira issue is told: the status comment, the notices, refusals and links, signed "Windlass:" because a person's
 * account posts them, and rendered as Atlassian Document Format.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryItem } from "../factory/types.js";
import { adf } from "../jira/adf.js";
import { isTriggerLabel } from "../jira/webhook.js";
import { jiraAsker, jiraLinks, jiraNotice, jiraRefusal, jiraStatus, type JiraIssueBinding } from "./jira.js";
import { refusals } from "./wording.js";

const binding = (via: "label" | "assignment" = "label") =>
	({
		ref: { source: "jira", tenant: "acme", scope: "10", id: "101", display: "ENG-101", url: null },
		role: "origin",
		generation: 1,
		mappingGeneration: null,
		origin: { author: "Ada", sender: "Maya [x](https://evil.example)", trusted: false },
		trigger: { via, at: 1, senderId: "acct:maya" },
		modeReason: "plan_first",
	}) as JiraIssueBinding;
const repo = { host: "github" as const, fullName: "acme/web" };
const url = "https://windlass.example/items/i_j";
const item = (fields: Partial<FactoryItem>) =>
	({
		id: "i_j",
		revision: 1,
		state: "working",
		question: null,
		pr: null,
		run: null,
		mode: "single",
		task: { title: "Add rate limit to `login`", body: "", acceptance: [], base: "main" },
		spent: { tokens: 0, hostedSeconds: 0, turns: 0, activeSeconds: 0, usd: 3.4 },
		...fields,
	}) as FactoryItem;
const pr = { number: 42, url: "https://github.com/acme/web/pull/42" };

test("the status comment is signed, names the change in full with its cost, and never shows an internal id", () => {
	const draft = jiraStatus(item({ state: "draft" }), binding(), repo, url);
	assert.deepEqual(draft.lines, [
		`**Windlass:** working on this for Maya x(https://evil.example) · [Open in Windlass](${url}) (only they can open it)`,
		"**Status:** Draft. Waiting to be started in Windlass.",
		"Plan first: Windlass writes a plan and waits for approval before any code is written.",
	]);
	const done = jiraStatus(item({ state: "done", pr }), binding(), repo, url);
	assert.equal(
		done.lines[1],
		'**Status:** Done: pull request acme/web#42 "Add rate limit to login" was merged. Cost $3.40.',
	);
	const failed = jiraStatus(
		item({ state: "failed", run: { stopReason: "ci" } as FactoryItem["run"] }),
		binding(),
		repo,
		url,
	);
	assert.equal(
		failed.lines[1],
		"**Status:** Stopped: CI kept failing after fixes. To try again, remove the `windlass` label and add it back.",
	);
	const again = jiraStatus(item({ state: "queued" }), binding(), repo, url, {
		kind: "reopened",
		by: "person:u",
		why: null,
	});
	assert.equal(again.lines[1], "**Status:** Running again (retried by Maya x(https://evil.example)).");
	for (const message of [draft, done, failed, again]) assert.ok(!message.lines.join("\n").includes("i_j]"));
	// An assigned issue says why it was filed.
	assert.match(
		jiraStatus(item({}), binding("assignment"), repo, url).lines.at(-1)!,
		/^Filed because the issue was assigned/,
	);
	// The pull request by its own title, once it was read from the code host.
	assert.equal(
		jiraStatus(item({ state: "done", pr }), binding(), repo, url, null, "Add a [rate] limit (5/min)").lines[1],
		'**Status:** Done: pull request acme/web#42 "Add a rate limit (5/min)" was merged. Cost $3.40.',
	);
});

test("notices mention the item's person; a question says what is needed in plain words and lists the choices", () => {
	const asked = item({
		state: "waiting",
		question: {
			id: "q1",
			kind: "turn_refused",
			text: "The agent's turn could not start. Keep the **old** endpoint? This step has used its three automatic provider retries.",
			choices: [
				{ id: "again", label: "Try again" },
				{ id: "give_up", label: "Give up" },
			],
			recommended: "again",
		} as never,
	});
	const question = jiraNotice("question", asked, binding(), repo, url)!;
	assert.match(
		question.lines[0]!,
		/^\*\*Windlass:\*\* Maya x\(https:\/\/evil\.example\), there is a question about this issue for you: \[Open in Windlass\]/,
	);
	assert.deepEqual(question.blocks, [
		{ kind: "paragraph", text: "The agent could not run. Keep the **old** endpoint?" },
		{ kind: "list", label: "In Windlass you can:", items: ["Try again (recommended)", "Give up"] },
	]);
	const doc = adf(question);
	const [first, lead, label, list] = doc.content!;
	assert.deepEqual(first!.content![0], { type: "text", text: "Windlass:", marks: [{ type: "strong" }] });
	assert.deepEqual(first!.content![2], {
		type: "mention",
		attrs: { id: "acct:maya", text: "@Maya x(https://evil.example)" },
	});
	assert.equal(first!.content!.filter(n => n.type === "mention").length, 1, "mentioned once");
	assert.ok(first!.content!.some(n => n.marks?.[0]?.type === "link" && n.marks[0].attrs?.href === url));
	assert.equal(first!.content!.filter(n => n.marks?.[0]?.type === "link").length, 1, "a name makes no link");
	// Outside text is plain text: never read for marks.
	assert.deepEqual(lead, {
		type: "paragraph",
		content: [{ type: "text", text: "The agent could not run. Keep the **old** endpoint?" }],
	});
	assert.deepEqual(label, {
		type: "paragraph",
		content: [{ type: "text", text: "In Windlass you can:", marks: [{ type: "strong" }] }],
	});
	assert.deepEqual(list, {
		type: "bulletList",
		content: ["Try again (recommended)", "Give up"].map(text => ({
			type: "listItem",
			content: [{ type: "paragraph", content: [{ type: "text", text }] }],
		})),
	});
	// The pull request is named as the ready notice names it: its repository, number and title from the code host.
	const reviewed = item({
		state: "waiting",
		pr: { number: 42, url: "https://github.com/acme/web/pull/42" },
		question: { id: "q2", kind: "review_question", text: "", choices: [] } as never,
	});
	assert.deepEqual(jiraNotice("question", reviewed, binding(), repo, url, null, "Add rate limit to login")!.blocks, [
		{
			kind: "paragraph",
			text: 'The code review has questions only you can answer. Read them in the review on pull request acme/web#42 "Add rate limit to login", then decide in Windlass.',
		},
	]);
	// An agent's question is quoted in its own words; a secret request names the secret and never asks for it here.
	const agent = jiraNotice(
		"question",
		item({
			state: "waiting",
			question: {
				id: "q2",
				kind: "agent_ask",
				text: "The agent stopped to ask you a question before it goes on.",
				asked: { text: "Which **Redis**?", options: [] },
				choices: [{ id: "reply", label: "Answer the agent" }],
			} as never,
		}),
		binding(),
		repo,
		url,
	)!;
	assert.deepEqual(agent.blocks![1], {
		kind: "quote",
		label: "The agent asks (its own words):",
		text: "Which **Redis**?",
	});
	assert.ok(!JSON.stringify(agent).includes("stopped to ask you a question"));
	const secret = jiraNotice(
		"question",
		item({
			state: "waiting",
			question: {
				id: "q3",
				kind: "secret_needed",
				text: "A secret was requested for STRIPE_KEY.\nIf supplied, this will be saved for this repository: its agents will have it.",
				secret: { name: "STRIPE_KEY", why: "tests" },
				choices: [{ id: "add_secret", label: "Add it and continue" }],
			} as never,
		}),
		binding(),
		repo,
		url,
	)!;
	assert.match((secret.blocks![0] as { text: string }).text, /needs a secret value.*entered in Windlass only/);
	assert.deepEqual(secret.blocks![1], { kind: "paragraph", label: "Secret:", text: "STRIPE_KEY", code: true });
	assert.ok(!JSON.stringify(secret).includes("its agents will have it"));
	const ready = jiraNotice("ready", item({ state: "review", pr }), binding(), repo, url)!;
	assert.match(ready.lines[0]!, /pull request acme\/web#42 "Add rate limit to login" is ready for review\.$/);
	assert.equal(jiraNotice("ready", item({ state: "review" }), binding(), repo, url), null);
	const stopped = jiraNotice(
		"failed",
		item({ state: "failed", run: { stopReason: "review" } as FactoryItem["run"] }),
		binding(),
		repo,
		url,
	)!;
	assert.equal(
		stopped.lines[0],
		"**Windlass:** Stopped on this issue: the code review kept asking for changes. To try again, remove the `windlass` label and add it back.",
	);
	const plan = jiraNotice("plan", item({ state: "waiting" }), binding(), repo, url)!;
	assert.match(plan.lines[0]!, /^\*\*Windlass:\*\* Maya .*, the plan for this issue is ready for your approval/);
});

test("a plan notice shows the goal, the parts, a few checks, the budget and the open questions as lists", () => {
	const featurePlan = {
		version: 1,
		budget: { usd: 6, tokens: 1 },
		spec: { goal: "Rate-limit\nlogin", acceptance: ["- one", "two", "three", "four", "five", "six"] },
		subtasks: ["API", "UI"].map(title => ({ key: title, title })),
		questions: [
			{ id: "a", text: "Per IP?", options: ["IP", "account"], recommended: "IP" },
			{ id: "b", text: "Done?", answer: "yes" },
		],
	};
	const question = { id: "q", kind: "plan_approval", text: "", choices: [] };
	const plan = jiraNotice("plan", item({ state: "waiting", featurePlan, question } as never), binding(), repo, url)!;
	// Its open question holds the approval: the notice says so, and the list says where it is answered.
	assert.match(plan.lines[0]!, /, the plan for this issue is ready; 1 question to answer before it can be approved: /);
	assert.deepEqual(plan.blocks, [
		{ kind: "paragraph", label: "Goal:", text: "Rate-limit login" },
		{ kind: "list", label: "2 subtasks:", items: ["API", "UI"] },
		{ kind: "list", label: "Checks:", items: ["one", "two", "three", "four", "and 2 more"] },
		{ kind: "paragraph", label: "Budget:", text: "up to about $6 on API keys. Work your plan pays for doesn't count." },
		{
			kind: "list",
			label: "Question to answer in Windlass:",
			items: ["Per IP? Options: IP (recommended); account"],
		},
	]);
	assert.equal(adf(plan).content!.filter(node => node.type === "bulletList").length, 3);
	// Suggested as one piece: the planner's reason, not the parts it suggests not to use.
	const single = jiraNotice(
		"plan",
		item({
			state: "waiting",
			featurePlan,
			question: { ...question, kind: "single_suggested", text: "Both parts touch one file." },
		} as never),
		binding(),
		repo,
		url,
	)!;
	assert.deepEqual(single.blocks![1], {
		kind: "quote",
		label: "The planner suggests building this in one piece instead of 2 subtasks. Its reason:",
		text: "Both parts touch one file.",
	});
	assert.ok(!single.blocks!.some(block => block.label === "2 subtasks:"));
});

test("refusals are the shared sentences, signed, with the way to ask again on Jira", () => {
	const asker = jiraAsker("Sam", "label");
	const message = jiraRefusal(refusals.unlinked(asker), asker, "acct:sam", "https://windlass.example/settings");
	assert.deepEqual(message.lines, [
		"**Windlass:** Sam, your Jira account isn't linked to Windlass, so nothing was filed. Link your Jira account in Windlass Settings, then remove the `windlass` label and add it back.",
		"[Link your Jira account](https://windlass.example/settings)",
	]);
	const doc = adf(message);
	assert.equal(doc.content![0]!.content![2]!.type, "mention");
	assert.deepEqual(
		doc.content![0]!.content!.find(n => n.text === "windlass"),
		{
			type: "text",
			text: "windlass",
			marks: [{ type: "code" }],
		},
	);
	assert.match(
		refusals.daily(jiraAsker("Sam", "assignment"), 20, 0),
		/Assign the issue to that account again after 00:00 UTC/,
	);
	assert.throws(() => adf({ lines: ["[x](javascript:alert(1))"] }));
});

test("the issue links its work item and pull request, struck through once the work ends", () => {
	const links = jiraLinks(item({ state: "done", pr }), binding(), repo, url);
	assert.deepEqual(
		links.map(l => [l.globalId, l.url, l.title, l.resolved]),
		[
			["windlass:item:i_j", url, 'Windlass: "Add rate limit to login"', true],
			["windlass:change:i_j", pr.url, 'acme/web#42 "Add rate limit to login"', true],
		],
	);
	assert.equal(links[0]!.summary, 'Done: pull request acme/web#42 "Add rate limit to login" was merged. Cost $3.40.');
	assert.equal(jiraLinks(item({}), binding(), repo, url).length, 1);
	assert.equal(jiraLinks(item({ pr }), binding(), repo, url, "Rate limit")[1]!.title, 'acme/web#42 "Rate limit"');
});

test("Jira takes both Quick labels, as Linear does", () => {
	for (const label of ["windlass", "windlass-quick", "Windlass:Quick"]) assert.ok(isTriggerLabel(label), label);
	assert.ok(!isTriggerLabel("windlass:orchestrate"));
});
