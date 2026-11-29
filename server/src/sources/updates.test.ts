/**
 * Run from server with npx tsx --test src/sources/updates.test.ts.
 *
 * updates.golden.json holds transitions recorded from the Linear, Jira, Slack and webhook checks with the effect code
 * before the update stream (the per-source blocks in work-item.ts): the item before and after (only the fields the
 * blocks read), the fact, and the source effects they make. The stream and its renderers must make the same rows.
 * The code-host issue rows were made again when the issue renderer (issue.ts) began to post notices and keep the
 * status line current; the GitLab rows are one of each GitHub transition kind, through the same renderer. The Jira rows
 * were made again when Jira moved to the same status comment and notices (jira.ts), with its status moves. The Slack
 * rows were made again when Slack began to post the hand-off and say who ended an item, with its new resolution words.
 * The Linear rows were made again when Linear moved to the same status comment and notices (linear.ts).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { FactoryItem } from "../factory/types.js";
import { sourceEffects } from "./effects.js";
import { SOURCE_IDS, type SourceBinding } from "./types.js";
import { itemUpdates, resolution } from "./updates.js";

interface Recorded {
	where: "take" | "create";
	/** Which legacy field the item had, and GitHub's reaction target: all the renderers read of the binding. */
	meta: { github?: { reactionTarget?: string }; gitlab?: object; linear?: object; jira?: object; slack?: object };
	before: FactoryItem;
	next: FactoryItem;
	fact?: { kind: string };
	handoff?: boolean;
	slackUser?: string;
	issueGone?: boolean;
	url: string;
	effects: unknown[];
}

const recorded: Recorded[] = JSON.parse(readFileSync(new URL("./updates.golden.json", import.meta.url), "utf8"));

/** As stored: JSON. */
const rows = (effects: unknown[]) => JSON.parse(JSON.stringify(effects)) as unknown[];

/** The recorded binding fields as the bindings the renderers take. */
const bindingsOf = ({ meta }: Recorded) => ({
	bindings: SOURCE_IDS.flatMap(source =>
		meta[source as keyof Recorded["meta"]]
			? [{ ref: { source }, extra: { ...meta.github } } as unknown as SourceBinding]
			: [],
	),
});

function effectsOf(r: Recorded) {
	if (r.where === "create")
		return sourceEffects(bindingsOf(r), [...itemUpdates(null, r.before), ...itemUpdates(r.before, r.next)], r.next, {
			url: r.url,
		});
	const updates = itemUpdates(r.before, r.next, r.fact, {
		handoff: r.handoff,
		...(r.slackUser && { by: { source: "slack", person: r.slackUser } }),
	});
	return sourceEffects(bindingsOf(r), updates, r.next, { url: r.url, issueGone: r.issueGone });
}

test("the golden transitions cover every source that posts back", () => {
	const kinds = new Set(recorded.flatMap(r => r.effects.map(e => (e as { kind: string }).kind)));
	for (const kind of ["issue_comment", "issue_notice", "feedback_ack", "linear_write", "jira_comment", "slack_write"])
		assert.ok(kinds.has(kind), kind);
	for (const source of ["github", "gitlab", "linear", "jira", "slack"] as const)
		assert.ok(recorded.filter(r => r.meta[source] && r.effects.length).length >= 3, source);
});

test("each recorded transition makes the same effect rows as before", () => {
	for (const [i, r] of recorded.entries())
		assert.deepEqual(rows(effectsOf(r)), rows(r.effects), `transition ${i} (${r.where}, ${r.fact?.kind ?? "-"})`);
});

test("a cross-repo feature is handed over when its run reaches merged, without the hand-off flag", () => {
	const pr = { number: 1, url: "https://github.com/o/a/pull/1" };
	const step = (kind: string, n: number) => ({ n: 1, step: { n, attempt: 1, kind }, ci: {} });
	const repos = [{ alias: "a" }, { alias: "b" }];
	const before = { id: "i_x", revision: 4, state: "waiting", question: null, pr, run: step("ci", 4), repos };
	const next = { ...before, revision: 5, state: "review", run: step("merged", 6) };
	const effects = (b: object, n: object) =>
		rows(
			sourceEffects(
				bindingsOf({ meta: { linear: {} } } as Recorded),
				itemUpdates(b as FactoryItem, n as FactoryItem, { kind: "ci_read" }),
				n as FactoryItem,
				{
					url: "https://windlass.example/items/i_x",
				},
			),
		);
	const status = { kind: "linear_write", key: "status", revision: 5 };
	assert.deepEqual(effects(before, next), [
		status,
		{ kind: "linear_write", key: "notice", id: "ready:5", notice: "ready" },
		{ kind: "linear_write", key: "review_handover" },
		{ kind: "linear_write", key: "card", revision: 5 },
	]);
	assert.deepEqual(effects({ ...before, repos: [repos[0]] }, { ...next, repos: [repos[0]] }), [], "one repository");
	assert.deepEqual(effects(next, { ...next, revision: 6 }), [], "already merged");
});

test("a planner's case for one implementer is a plan update: the plan post in Slack, a plan notice elsewhere", () => {
	const id = "i_single";
	const run = { n: 1, step: { n: 1, attempt: 1, kind: "refine" }, ci: null };
	const before = {
		id,
		revision: 3,
		state: "working",
		question: null,
		pr: null,
		featurePlan: { status: "proposed" },
		filedTurn: `${id}:1:1:1`,
		run,
	};
	const question = (kind: string) => ({
		id: `${id}:q4`,
		kind,
		choices: [
			{ id: "run_single", label: "Approve the current session as one implementer" },
			{ id: "orchestrate_anyway", label: "Ask for subtasks" },
		],
	});
	const next = { ...before, revision: 4, state: "waiting", question: question("single_suggested") };
	const updates = itemUpdates(before as FactoryItem, next as FactoryItem, { kind: "turn_ended" });
	assert.deepEqual(updates, [{ kind: "plan", question: `${id}:q4` }]);
	const meta = { meta: { linear: {}, jira: {}, slack: {} } } as Recorded;
	assert.deepEqual(rows(sourceEffects(bindingsOf(meta), updates, next as FactoryItem, { url: "u" })), [
		{ kind: "linear_write", key: "status", revision: 4 },
		{ kind: "linear_write", key: "notice", id: `plan:${id}:q4`, notice: "plan", question: `${id}:q4` },
		{ kind: "jira_comment", write: "status", key: "status", revision: 4 },
		{ kind: "jira_comment", write: "notice", key: `notice:plan:${id}:q4`, notice: "plan", question: `${id}:q4` },
		{ kind: "slack_write", event: "plan", key: `${id}:plan:${id}:q4`, question: `${id}:q4` },
	]);
	// Any other question stays a question, and a plan from an earlier turn is not posted as this one.
	const other = { ...next, question: question("turn_refused") };
	assert.equal(itemUpdates(before as FactoryItem, other as FactoryItem)[0]?.kind, "question");
	const stale = { ...next, filedTurn: `${id}:1:0:1` };
	assert.equal(itemUpdates(before as FactoryItem, stale as FactoryItem)[0]?.kind, "question");
});

test("a code-host issue hears every status change, and a notice when someone must act, once per occurrence", () => {
	const github = { meta: { github: { reactionTarget: "issue:7" } } } as Recorded;
	const gitlab = { meta: { gitlab: {} } } as Recorded;
	const base = { id: "i_n", revision: 4, state: "working", question: null, pr: null, run: { n: 1, stopReason: null } };
	const failed = { ...base, revision: 5, state: "failed", run: { n: 1, stopReason: "ci" } };
	const effects = (r: Recorded, before: object, next: object, by = "person:u") =>
		rows(
			sourceEffects(
				bindingsOf(r),
				itemUpdates(before as FactoryItem, next as FactoryItem, { kind: "answer", by } as { kind: string }),
				next as FactoryItem,
				{ url: "u" },
			),
		);
	const note = { kind: "failed", by: "person:u", why: null };
	for (const r of [github, gitlab])
		assert.deepEqual(effects(r, base, failed), [
			{ kind: "issue_comment", key: "link", revision: 5, note },
			{ kind: "issue_notice", key: "failed:5", notice: "failed", note },
		]);
	// Run again by a person on GitHub: the status says so, and only GitHub registers the issue again.
	const retried = { ...base, revision: 6, state: "queued", run: { n: 2, stopReason: null } };
	const reopened = { kind: "reopened", by: "github:ada", why: null };
	assert.deepEqual(effects(github, failed, retried, "github:ada"), [
		{ kind: "issue_comment", key: "link", revision: 6, note: reopened },
		{ kind: "register_issue", key: "6" },
	]);
	assert.deepEqual(effects(gitlab, failed, retried, "github:ada"), [
		{ kind: "issue_comment", key: "link", revision: 6, note: reopened },
	]);
	// A second failure after the retry is a notice of its own.
	const again = { ...retried, revision: 9, state: "failed", run: { n: 2, stopReason: "review" } };
	assert.equal((effects(gitlab, retried, again)[1] as { key?: string })?.key, "failed:9");
	// A deleted issue hears nothing more.
	assert.deepEqual(
		rows(
			sourceEffects(
				bindingsOf(github),
				itemUpdates(base as FactoryItem, failed as FactoryItem),
				failed as FactoryItem,
				{
					url: "u",
					issueGone: true,
				},
			),
		),
		[],
	);
});

test("a Linear issue hears every status change, a notice when someone must act, and how its question was answered", () => {
	const linear = { meta: { linear: {} } } as Recorded;
	const question = { id: "i_l:q2", kind: "turn_refused", choices: [{ id: "give_up", label: "Give up" }] };
	const asking = { id: "i_l", revision: 4, state: "waiting", question, pr: null, run: { n: 1, stopReason: null } };
	const failed = { ...asking, revision: 5, state: "failed", question: null };
	const effects = (before: object, next: object, fact: object) =>
		rows(
			sourceEffects(
				bindingsOf(linear),
				itemUpdates(before as FactoryItem, next as FactoryItem, fact as { kind: string }),
				next as FactoryItem,
				{ url: "u" },
			),
		);
	const note = { kind: "failed", by: "person:u", why: null };
	assert.deepEqual(effects(asking, failed, { kind: "answer", by: "person:u", question: "i_l:q2", choice: "give_up" }), [
		{ kind: "linear_write", key: "status", revision: 5, note },
		{
			kind: "linear_write",
			key: "answered",
			question: "i_l:q2",
			how: { approved: false, choice: "Give up", picked: "give_up", by: "web" },
		},
		{ kind: "linear_write", key: "notice", id: "failed:5", notice: "failed", note },
	]);
	// Run again: the status says so; a second failure is a notice of its own.
	const retried = { ...failed, revision: 6, state: "queued", run: { n: 2, stopReason: null } };
	assert.deepEqual(effects(failed, retried, { kind: "retry", by: "person:u" }), [
		{ kind: "linear_write", key: "status", revision: 6, note: { kind: "reopened", by: "person:u", why: null } },
	]);
	const again = { ...retried, revision: 9, state: "failed", run: { n: 2, stopReason: "review" } };
	assert.equal((effects(retried, again, { kind: "give_up" })[1] as { id?: string })?.id, "failed:9");
	// Filed running (the person's own issue): acknowledged, and the issue started, once.
	const draft = { ...retried, revision: 0, state: "draft" };
	const running = { ...retried, revision: 1, state: "working" };
	assert.deepEqual(
		rows(
			sourceEffects(
				bindingsOf(linear),
				[...itemUpdates(null, draft as FactoryItem), ...itemUpdates(draft as FactoryItem, running as FactoryItem)],
				running as FactoryItem,
				{ url: "u" },
			),
		),
		[
			{ kind: "linear_write", key: "status", revision: 1 },
			{ kind: "linear_write", key: "start" },
		],
	);
});

test("a plan question that replaces one closed with no one's answer moves the status but posts no second notice", () => {
	const id = "i_twice";
	const run = { n: 1, step: { n: 1, attempt: 1, kind: "refine" }, ci: null };
	const ask = (n: number, kind: string) => ({
		id: `${id}:q${n}`,
		kind,
		choices: [{ id: "approve", label: "Approve" }],
	});
	const base = { id, state: "waiting", pr: null, featurePlan: { status: "proposed" }, filedTurn: `${id}:1:1:1`, run };
	const before = { ...base, revision: 5, question: ask(5, "plan_approval") };
	const next = { ...base, revision: 6, question: ask(6, "single_suggested") };
	const updates = itemUpdates(before as FactoryItem, next as FactoryItem, { kind: "turn_ended" });
	assert.deepEqual(updates, [
		{ kind: "question_resolved", question: `${id}:q5`, how: "closed" },
		{ kind: "plan", question: `${id}:q6` },
	]);
	const meta = { meta: { linear: {}, jira: {}, slack: {} } } as Recorded;
	const effects = sourceEffects(bindingsOf(meta), updates, next as FactoryItem, { url: "u" });
	assert.equal(
		effects.some(effect => "notice" in effect),
		false,
		"no notice for a plan that replaced an unanswered one",
	);
	// Slack posts the new card: it is where the question is answered.
	assert.ok(effects.some(effect => effect.kind === "slack_write" && effect.event === "plan"));
	// Linear leaves the first notice as it is: a plan still waits, so it is not "no longer open".
	assert.ok(!effects.some(effect => effect.kind === "linear_write" && effect.key === "answered"));
});

test("going back to work after review, and a hand-off to merge itself, move every status and notify no one", () => {
	const pr = { number: 7, url: "https://github.com/o/a/pull/7" };
	const run = (autoMergeKey?: string) => ({ n: 1, step: { n: 9, attempt: 1, kind: "merged" }, ci: { autoMergeKey } });
	const ready = { id: "i_m", revision: 8, state: "review", question: null, pr, run: run() };
	const meta = { meta: { github: {}, gitlab: {}, linear: {}, jira: {}, slack: {} } } as Recorded;
	const effects = (before: object, next: object, fact: string, handoff = false) =>
		rows(
			sourceEffects(
				bindingsOf(meta),
				itemUpdates(before as FactoryItem, next as FactoryItem, { kind: fact }, { handoff }),
				next as FactoryItem,
				{ url: "u" },
			),
		);
	const statusOnly = (revision: number) => [
		{ kind: "issue_comment", key: "link", revision },
		{ kind: "issue_comment", key: "link", revision },
		{ kind: "linear_write", key: "status", revision },
		{ kind: "linear_write", key: "card", revision },
		{ kind: "jira_comment", write: "status", key: "status", revision },
		{ kind: "slack_write", event: "status", key: `i_m:status:${revision}` },
	];
	// Changes asked for on the pull request: the item works again, so "ready for review" is no longer said.
	const working = {
		...ready,
		revision: 9,
		state: "working",
		run: { ...run(), step: { n: 10, attempt: 1, kind: "turn" } },
	};
	assert.deepEqual(itemUpdates(ready as FactoryItem, working as FactoryItem, { kind: "github_feedback" }), [
		{ kind: "reworking" },
	]);
	assert.deepEqual(effects(ready, working, "github_feedback"), statusOnly(9));
	// Handed over with auto-merge: "being merged", and no "ready for review" notice or post.
	const checking = { ...working, revision: 10, state: "waiting" };
	const merging = { ...ready, revision: 11, run: run("k") };
	assert.deepEqual(
		itemUpdates(checking as FactoryItem, merging as FactoryItem, { kind: "ci_read" }, { handoff: true }),
		[{ kind: "merging" }],
	);
	assert.deepEqual(effects(checking, merging, "ci_read", true), statusOnly(11));
});

test("a plan its person edited (answers saved, say) is shown in its Slack card again, with no closing line", () => {
	const id = "i_edited";
	const run = { n: 1, step: { n: 1, attempt: 1, kind: "refine" }, ci: null };
	const ask = (n: number) => ({
		id: `${id}:q${n}`,
		kind: "plan_approval",
		choices: [{ id: "revise", label: "Revise" }],
	});
	const base = { id, state: "waiting", pr: null, featurePlan: { status: "proposed" }, filedTurn: `${id}:1:1:1`, run };
	const before = { ...base, revision: 5, question: ask(5) };
	const next = { ...base, revision: 6, question: ask(6) };
	const updates = itemUpdates(
		before as FactoryItem,
		next as FactoryItem,
		{ kind: "edit_plan", by: "person:u" } as { kind: string },
	);
	assert.deepEqual(updates, [
		{ kind: "question_resolved", question: `${id}:q5`, how: "closed" },
		{ kind: "plan", question: `${id}:q6`, edited: `${id}:q5` },
	]);
	const meta = { meta: { slack: {} } } as Recorded;
	assert.deepEqual(rows(sourceEffects(bindingsOf(meta), updates, next as FactoryItem, { url: "u" })), [
		{ kind: "slack_write", event: "plan", key: `${id}:plan:${id}:q6`, question: `${id}:q6`, replaces: `${id}:q5` },
	]);
	// Anything else that replaces a plan question posts a new card.
	const replanned = itemUpdates(before as FactoryItem, next as FactoryItem, { kind: "turn_ended" });
	assert.deepEqual(replanned.at(-1), { kind: "plan", question: `${id}:q6` });
});

test("approving one implementer by its own action closes the plan question as the person's choice, not as closed", () => {
	const question = { id: "i_x:q6", choices: [{ id: "orchestrate_anyway", label: "Ask for subtasks" }] };
	assert.deepEqual(resolution(question, { kind: "run_single", by: "person:u_1" } as { kind: string }), {
		approved: false,
		choice: "Approve the current session as one implementer",
		picked: "run_single",
		by: "web",
	});
	assert.equal(resolution(question, { kind: "run_single", by: "platform" } as { kind: string }), "closed");
});
