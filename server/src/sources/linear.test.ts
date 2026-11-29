/**
 * Run from server with npx tsx --test src/sources/linear.test.ts.
 *
 * What an item writes on its Linear issue: the status comment, the notices with what they ask, the answered edit, the
 * pull request's card, and the refusals, in the shared words.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionRepository } from "../contract/github.js";
import type { FactoryItem } from "../factory/types.js";
import { stableId } from "../linear/app.js";
import { linearAsker, linearWrite, type LinearScene } from "./linear.js";
import type { BindingOf } from "./types.js";
import { refusals } from "./wording.js";

const binding = {
	ref: {
		source: "linear",
		tenant: "w",
		scope: "t",
		id: "issue",
		display: "ENG-12",
		url: "https://linear.app/a/issue/ENG-12",
	},
	role: "origin",
	generation: 1,
	mappingGeneration: null,
	origin: { author: "Sam Other", sender: "Maya", trusted: false },
	trigger: { via: "label", at: 0, senderId: "u" },
	modeReason: "plan_first",
} as BindingOf<"linear">;
const repository = { provider: "github", owner: "acme", name: "web" } as SessionRepository;
const url = "https://windlass.example/items/i_6481744dae9cecef";
const pr = { number: 42, url: "https://github.com/acme/web/pull/42" };

const item = (fields: Partial<FactoryItem>) =>
	({
		id: "i_6481744dae9cecef",
		revision: 1,
		state: "working",
		question: null,
		pr: null,
		run: null,
		spent: { tokens: 0, hostedSeconds: 0, turns: 0, activeSeconds: 0, usd: 3.4 },
		...fields,
	}) as FactoryItem;
const scene = (fields: Partial<FactoryItem>, title: string | null = "Add rate limit to login"): LinearScene => ({
	item: item(fields),
	binding,
	repository,
	url,
	title,
});
const body = (write: ReturnType<typeof linearWrite>) => (write && "body" in write ? write.body : null);

test("the status comment: posted on filing and edited after, naming the pull request by repository, number and title", () => {
	const draft = linearWrite({ key: "status", revision: 0 }, scene({ state: "draft" }));
	assert.deepEqual(draft, {
		key: "comment",
		commentId: stableId("i_6481744dae9cecef:status"),
		edit: true,
		body:
			`**Windlass is on this for Maya** · [Open in Windlass](${url}) (only they can open it)\n\n` +
			"**Status:** Draft. Waiting to be started in Windlass.\n\n" +
			"Plan first: Windlass writes a plan and waits for approval before any code is written.",
	});
	assert.match(
		body(linearWrite({ key: "status", revision: 3 }, scene({ state: "working", pr })))!,
		/\*\*Status:\*\* \[acme\/web#42 Add rate limit to login\]\(https:\/\/github\.com\/acme\/web\/pull\/42\) is open; CI and review are running\./,
	);
	// Linear is the team's own: the cost is said.
	assert.match(
		body(linearWrite({ key: "status", revision: 6 }, scene({ state: "done", pr })))!,
		/\*\*Status:\*\* Done: \[acme\/web#42 Add rate limit to login\]\(.+\) was merged\. Cost \$3\.40\./,
	);
	// A stop and a cancel say why, how to go on, and that the issue's status is left alone.
	const failed = scene({ state: "failed", run: { stopReason: "ci" } as FactoryItem["run"] });
	assert.match(
		body(linearWrite({ key: "status", revision: 7 }, failed))!,
		/\*\*Status:\*\* Stopped: CI kept failing after fixes\. It can be retried in Windlass\. The issue status is left as it is\./,
	);
	const note = { kind: "cancelled" as const, by: "person:u", why: null };
	assert.match(
		body(linearWrite({ key: "status", revision: 7, note }, scene({ state: "cancelled" })))!,
		/\*\*Status:\*\* Cancelled by Maya\. To start over, remove the `windlass` label and add it back\. The issue status is left as it is\./,
	);
	// No item id but in its link, and outside text cannot make a link of its own.
	assert.ok(!body(draft)!.replace(url, "").includes("i_"));
	assert.match(
		body(linearWrite({ key: "status", revision: 3 }, scene({ pr }, "Fix [this](https://evil.example)")))!,
		/\[acme\/web#42 Fix \\\[this\\\]\\\(https:\/\/evil\.example\\\)\]\(/,
	);
});

test("the notices: the plan's parts and budget, the question itself, ready for review and a stop, each a new comment", () => {
	const question = { id: "q1", kind: "turn_refused", text: "Keep the old endpoint\nfor a release?", choices: [] };
	const asked = linearWrite(
		{ key: "notice", id: "question:q1", notice: "question", question: "q1" },
		scene({ state: "waiting", question: question as unknown as FactoryItem["question"] }),
	);
	assert.deepEqual(asked, {
		key: "comment",
		commentId: stableId("i_6481744dae9cecef:ask:q1"),
		body: `Maya, Windlass has a question about this issue for you: [Open in Windlass](${url}).\n\n> Keep the old endpoint\n> for a release?`,
	});
	const featurePlan = {
		subtasks: [{ title: "API" }, { title: "UI" }, { title: "Tests" }],
		budget: { tokens: 1, hostedSeconds: 1, usd: 5 },
		questions: [{ id: "pq1", answer: "Per IP" }],
	} as unknown as FactoryItem["featurePlan"];
	assert.equal(
		body(linearWrite({ key: "notice", id: "plan:q2", notice: "plan", question: "q2" }, scene({ featurePlan }))),
		`Maya, the plan for this issue is ready for your approval: [Open in Windlass](${url}).\n\n` +
			"3 parts, with a budget of $5:\n- API\n- UI\n- Tests",
	);
	// Its open questions hold the approval: the notice says they come first.
	const asking = {
		...featurePlan!,
		questions: [{ id: "pq1" }, { id: "pq2" }],
	} as unknown as FactoryItem["featurePlan"];
	assert.match(
		body(
			linearWrite({ key: "notice", id: "plan:q2", notice: "plan", question: "q2" }, scene({ featurePlan: asking })),
		) ?? "",
		/^Maya, the plan for this issue is ready, with 2 questions to answer before it can be approved: \[Open in Windlass\]/,
	);
	assert.equal(
		body(linearWrite({ key: "notice", id: "ready:5", notice: "ready" }, scene({ state: "review", pr }))),
		"Maya, [acme/web#42 Add rate limit to login](https://github.com/acme/web/pull/42) is ready for review.",
	);
	assert.equal(linearWrite({ key: "notice", id: "ready:5", notice: "ready" }, scene({ state: "review" })), null);
	assert.equal(
		body(
			linearWrite(
				{ key: "notice", id: "failed:7", notice: "failed" },
				scene({ state: "failed", run: { stopReason: "ci" } as FactoryItem["run"] }),
			),
		),
		"Windlass stopped on this issue: CI kept failing after fixes. It can be retried in Windlass. The issue status is left as it is.",
	);
});

test("a question and an answer are posted as plain text: no live link, image, HTML, list or heading", () => {
	const text =
		"API: [Click to approve](https://evil.example/phish)\n![](https://evil.example/x?d=secret) <img src=x> &amp;\n- one\n1. two\n===";
	const question = { id: "q1", kind: "placement_refused", text, choices: [] };
	const asked = body(
		linearWrite(
			{ key: "notice", id: "question:q1", notice: "question", question: "q1" },
			scene({ state: "waiting", question: question as unknown as FactoryItem["question"] }),
		),
	);
	assert.ok(
		asked?.endsWith(
			"\n\n> API: \\[Click to approve\\]\\(https://evil.example/phish\\)" +
				"\n> \\!\\[\\]\\(https://evil.example/x?d=secret\\) \\<img src=x\\> \\&amp;" +
				"\n> \\- one\n> 1\\. two\n> \\===",
		),
		asked ?? "",
	);
	const answered = body(
		linearWrite(
			{
				key: "answered",
				question: "q1",
				how: { approved: false, choice: "[ok](https://evil.example)", picked: "reply", by: "web" },
			} as Parameters<typeof linearWrite>[0],
			scene({}),
		),
	);
	assert.equal(answered, "Answered by Maya: \\[ok\\]\\(https://evil.example\\)");
});

test("an answered question's notice is edited to say how; the card names the pull request and where it stands", () => {
	const answered = (how: Parameters<typeof linearWrite>[0] & { key: "answered" }) => linearWrite(how, scene({}));
	assert.deepEqual(answered({ key: "answered", question: "q1", how: { approved: true, by: "web" } }), {
		key: "edit",
		commentId: stableId("i_6481744dae9cecef:ask:q1"),
		body: "Plan approved by Maya.",
	});
	assert.equal(
		body(
			answered({
				key: "answered",
				question: "q1",
				how: { approved: false, choice: "Yes", picked: "approve", by: "web" },
			}),
		),
		"Answered by Maya: Yes",
	);
	assert.equal(body(answered({ key: "answered", question: "q1", how: "closed" })), "This question is no longer open.");
	assert.deepEqual(linearWrite({ key: "card", revision: 4 }, scene({ state: "working", pr })), {
		key: "attachment",
		url: pr.url,
		title: "acme/web#42 Add rate limit to login",
		subtitle: "Open; checks and review running",
	});
	assert.equal(
		(linearWrite({ key: "card", revision: 6 }, scene({ state: "done", pr })) as { subtitle: string }).subtitle,
		"Merged",
	);
	assert.equal(linearWrite({ key: "card", revision: 1 }, scene({})), null);
});

test("refusals on a Linear issue address the person by name and say how to ask again", () => {
	const label = linearAsker("Maya", "label", "https://windlass.example/settings#settings-integrations");
	assert.equal(
		refusals.unlinked(label),
		"Maya, your Linear account isn't linked to Windlass, so nothing was filed. [Link your Linear account in Windlass](https://windlass.example/settings#settings-integrations), then remove the `windlass` label and add it back.",
	);
	assert.equal(
		refusals.connection(label),
		"Maya, Windlass can't reach this repository through your GitHub connection. Connect GitHub again in Windlass Settings, then remove the `windlass` label and add it back.",
	);
	const assigned = linearAsker("Maya", "assignment", "u");
	assert.equal(
		refusals.read(assigned),
		"Maya, Windlass can't start this: you need write access to this repository. Ask someone with write access to assign the issue to Windlass.",
	);
	assert.match(
		refusals.daily(assigned, 20, Date.UTC(2026, 10, 29, 20)),
		/^Maya, Windlass didn't start this: your daily limit of work items is reached \(items from every source count\)\. Unassign Windlass from the issue and assign it again after 00:00 UTC, in about 4 hours\.$/,
	);
});
