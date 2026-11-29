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
		`**Windlass:** on this for Maya x(https://evil.example) · [Open in Windlass](${url}) (only Maya x(https://evil.example) can open it)`,
		"**Status:** Draft. Waiting for Maya x(https://evil.example) to start it in Windlass.",
		"Plan first: Windlass writes a plan, and Maya x(https://evil.example) approves it before any code is written.",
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
});

test("notices mention the item's person, and a question is quoted as it is", () => {
	const asked = item({
		state: "waiting",
		question: { id: "q1", kind: "turn_refused", text: "Keep the **old** endpoint?", choices: [] } as never,
	});
	const question = jiraNotice("question", asked, binding(), repo, url)!;
	assert.match(
		question.lines[0]!,
		/^\*\*Windlass:\*\* Maya x\(https:\/\/evil\.example\), there is a question about this issue for you: \[Open in Windlass\]/,
	);
	assert.equal(question.quote, "Keep the **old** endpoint?");
	const doc = adf(question);
	const [first, quote] = doc.content!;
	assert.deepEqual(first!.content![0], { type: "text", text: "Windlass:", marks: [{ type: "strong" }] });
	assert.deepEqual(first!.content![2], {
		type: "mention",
		attrs: { id: "acct:maya", text: "@Maya x(https://evil.example)" },
	});
	assert.equal(first!.content!.filter(n => n.type === "mention").length, 1, "mentioned once");
	assert.ok(first!.content!.some(n => n.marks?.[0]?.type === "link" && n.marks[0].attrs?.href === url));
	assert.equal(first!.content!.filter(n => n.marks?.[0]?.type === "link").length, 1, "a name makes no link");
	assert.deepEqual(quote, {
		type: "blockquote",
		content: [{ type: "paragraph", content: [{ type: "text", text: "Keep the **old** endpoint?" }] }],
	});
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
});

test("Jira takes both Quick labels, as Linear does", () => {
	for (const label of ["windlass", "windlass-quick", "Windlass:Quick"]) assert.ok(isTriggerLabel(label), label);
	assert.ok(!isTriggerLabel("windlass:orchestrate"));
});
