/**
 * Run from server with npx tsx --test src/sources/wording.test.ts.
 *
 * The sentences every source tells a person, and the code-host issue's status message and notices built from them.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { hostCaps } from "../codehost/capabilities.js";
import type { FactoryItem } from "../factory/types.js";
import { askerOn, issuePlace, noticeText, personOn, statusText, type IssueBinding } from "./issue.js";
import { slackAsker } from "../slack/words.js";
import { modeLine, notices, refusals, statusLine, statusOf, stopWords, type Place, type Status } from "./wording.js";

const github: Place = { host: hostCaps("github"), public: true, subject: "this issue", retry: "x", restart: "y" };
const gitlab: Place = { ...github, host: hostCaps("gitlab") };

const item = (fields: Partial<FactoryItem>) =>
	({
		id: "i_w",
		revision: 1,
		state: "working",
		question: null,
		pr: null,
		run: null,
		spent: { tokens: 0, hostedSeconds: 0, turns: 0, activeSeconds: 0, usd: 3.4 },
		...fields,
	}) as FactoryItem;

test("each state has one status line, with the host's names for the change and its CI", () => {
	const lines: [Status, string, string][] = [
		[{ kind: "draft" }, "Draft. Waiting to be started in Windlass.", ""],
		[{ kind: "working", planning: true }, "Writing a plan.", ""],
		[{ kind: "working", planning: false }, "Working on it.", ""],
		[{ kind: "plan_waiting" }, "Plan ready, waiting for approval in Windlass.", ""],
		[{ kind: "plan_waiting", questions: 1 }, "Plan ready; 1 question to answer before it can be approved.", ""],
		[{ kind: "plan_waiting", questions: 2 }, "Plan ready; 2 questions to answer before it can be approved.", ""],
		[{ kind: "question_waiting" }, "Waiting for an answer to a question in Windlass.", ""],
		[
			{ kind: "pull_request", pr: 42 },
			"Pull request #42 is open; CI and review are running.",
			"Merge request !42 is open; the pipeline and review are running.",
		],
		[
			{ kind: "ready", pr: 42, cost: 3.1 },
			"Pull request #42 is ready for review.",
			"Merge request !42 is ready for review.",
		],
		[{ kind: "done", pr: 42, cost: 3.4 }, "Done: pull request #42 was merged.", "Done: merge request !42 was merged."],
		[
			{ kind: "failed", stop: "ci", by: "@parth" },
			"Stopped: CI kept failing after fixes. To try again, x.",
			"Stopped: the pipeline kept failing after fixes. To try again, x.",
		],
		[{ kind: "failed", stop: null, by: "@parth" }, "Stopped by @parth. To try again, x.", ""],
		[
			{ kind: "cancelled", by: "@ada", why: "@ada closed the issue" },
			"Cancelled because @ada closed the issue. To start over, y.",
			"",
		],
		[{ kind: "cancelled", by: "@parth", why: null }, "Cancelled by @parth. To start over, y.", ""],
		[{ kind: "running_again", by: "@parth" }, "Running again (retried by @parth).", ""],
		[
			{ kind: "merging", pr: 42 },
			"Pull request #42 passed its checks and review, and is being merged.",
			"Merge request !42 passed its checks and review, and is being merged.",
		],
	];
	for (const [status, onGithub, onGitlab] of lines) {
		assert.equal(statusLine(status, github, "@parth"), onGithub);
		assert.equal(statusLine(status, gitlab, "@parth"), onGitlab || onGithub);
	}
	// Cost only where the place is not public, and never in tokens.
	assert.equal(
		statusLine({ kind: "done", pr: 42, cost: 3.4 }, { ...github, public: false }, "Maya"),
		"Done: pull request #42 was merged. Cost $3.40.",
	);
	assert.equal(
		statusLine({ kind: "failed", stop: null, by: null }, { ...github, retry: null }, "Maya"),
		"Stopped. It can be retried in Windlass.",
	);
});

test("where an item stands, from the item and what its last ending said", () => {
	assert.equal(statusOf(item({ state: "draft" })).kind, "draft");
	assert.deepEqual(statusOf(item({ mode: "orchestrate" })), { kind: "working", planning: true });
	assert.deepEqual(statusOf(item({ mode: "orchestrate", approvedPlan: {} as never })), {
		kind: "working",
		planning: false,
	});
	const pr = { number: 7, url: "u" };
	assert.deepEqual(statusOf(item({ pr })), { kind: "pull_request", pr: 7 });
	assert.deepEqual(statusOf(item({ pr, state: "review" })), { kind: "ready", pr: 7, cost: 3.4 });
	const merging = { ci: { autoMergeKey: "k" } } as unknown as FactoryItem["run"];
	assert.deepEqual(statusOf(item({ pr, state: "review", run: merging })), { kind: "merging", pr: 7 });
	assert.equal(
		statusOf(item({ pr, state: "waiting", question: { id: "q", kind: "rounds" } as never })).kind,
		"question_waiting",
	);
	const reopened = { kind: "reopened" as const, by: "@ada", why: null };
	assert.deepEqual(statusOf(item({}), reopened), { kind: "running_again", by: "@ada" });
	// A note from an earlier state is not read into a later one.
	assert.deepEqual(statusOf(item({ state: "cancelled" }), reopened), { kind: "cancelled", by: null, why: null });
	const run = { stopReason: "review" } as FactoryItem["run"];
	assert.deepEqual(statusOf(item({ state: "failed", run }), { kind: "failed", by: "@ada", why: null }), {
		kind: "failed",
		stop: "review",
		by: "@ada",
	});
	assert.equal(statusOf(item({ state: "done", pr, spent: { usdUnknown: true } as never })).kind, "done");
	assert.deepEqual(statusOf(item({ state: "done", pr, spent: { usd: 2, usdUnknown: true } as never })), {
		kind: "done",
		pr: 7,
		cost: null,
	});
});

test("every stop a run can end on is worded or left to the actor's name", () => {
	for (const stop of ["repeated", "turns", "interruptions", "plan", "gate", "conflict", "review", "sandboxes"])
		assert.ok(stopWords(stop, github.host), stop);
	for (const stop of ["tokens", "usd", "hostedSeconds", "plan_approval", "machine_away", "publish_refused"])
		assert.ok(stopWords(stop, github.host), stop);
	assert.equal(stopWords("conflict", gitlab.host), "the merge request kept conflicting with its base branch");
	assert.equal(stopWords(null, github.host), null);
});

test("refusals say what to do next, in the source's words, and never name the deployment", () => {
	const label = askerOn("github", "ada", { via: "label", label: "windlass" });
	const note = askerOn("gitlab", "ana", { via: "mention", label: "windlass" });
	const at = Date.UTC(2026, 10, 29, 18, 0);
	assert.equal(
		refusals.daily(label, 20, at),
		"@ada, Windlass didn't start this: your daily limit of work items is reached (items from every source count). Remove the `windlass` label and add it back after 00:00 UTC, in about 6 hours.",
	);
	assert.equal(
		refusals.unlinked(label),
		"@ada, your GitHub account isn't linked to Windlass, so nothing was filed. Sign in to Windlass with GitHub, then remove the `windlass` label and add it back.",
	);
	assert.equal(
		refusals.unlinked(note),
		"@ana, your GitLab account isn't linked to Windlass, so nothing was filed. Connect GitLab in Windlass Settings, then comment `/windlass` again.",
	);
	// GitLab's filer reads a refusal written with their own account: named, not mentioned.
	assert.match(refusals.off(askerOn("gitlab", "ana", { via: "label", label: "windlass" }, true)), /^ana, /);
	assert.match(refusals.off(askerOn("github", "ada", { via: "label", label: "windlass" }, true)), /^@ada, /);
	assert.equal(
		refusals.read(label),
		"@ada, Windlass can't start this: you need write access to this repository. Ask someone with write access to add the `windlass` label.",
	);
	assert.equal(
		refusals.running(note, { n: 3, host: hostCaps("gitlab") }),
		"@ana, Windlass is already working on this issue. To change the work, comment on merge request !3.",
	);
	const all = [
		refusals.off(label),
		refusals.connection(label),
		refusals.archived(label),
		refusals.other(label),
		refusals.planOff(label, "windlass:quick"),
		refusals.feature(note),
		refusals.running(label, null),
	];
	for (const sentence of all) {
		assert.doesNotMatch(sentence, /deployment|installation|orchestrat|implementer/i, sentence);
		assert.match(sentence, /^@(ada|ana), /);
	}
});

test("the mode line is said in plain words, naming who approves the plan", () => {
	assert.equal(
		modeLine("plan_first", "@parth"),
		"Plan first: Windlass writes a plan and waits for approval before any code is written.",
	);
	for (const reason of ["bug", "quick", "plan_off"] as const) assert.match(modeLine(reason, "@parth"), /^Quick: /);
});

const binding = (source: "github" | "gitlab", extra: object, modeReason?: string) =>
	({
		ref: { source, tenant: "1", scope: null, id: "42", display: "#42", url: null },
		role: "origin",
		generation: 1,
		mappingGeneration: null,
		origin: { author: "ana", sender: "parth", trusted: false },
		trigger: null,
		modeReason,
		extra: { number: 42, ...extra },
	}) as unknown as IssueBinding;

test("the issue's status message: whose item, the status line, the mode line once", () => {
	const filed = binding("github", { reactionTarget: "issue:42" }, "plan_first");
	assert.equal(
		statusText(item({ mode: "orchestrate" }), filed, "github", "https://w/items/i_w"),
		[
			"**Windlass is on this for @parth** · [Open in Windlass](https://w/items/i_w) (only they can open it)",
			"**Status:** Writing a plan.",
			"Plan first: Windlass writes a plan and waits for approval before any code is written.",
		].join("\n\n"),
	);
	const mentioned = binding("gitlab", { via: "note" });
	const failed = item({ state: "failed", run: { stopReason: null } as never });
	assert.equal(
		statusText(failed, mentioned, "gitlab", "u", { kind: "failed", by: "person:x", why: null }).split("\n\n")[1],
		"**Status:** Stopped by parth. To try again, comment `/windlass` again.",
	);
	assert.equal(issuePlace(filed, "github").retry, "remove the `windlass` label and add it back");
	assert.equal(
		issuePlace(binding("github", { triggerLabel: "windlass:quick" }), "github").restart,
		"remove the `windlass:quick` label and add it back",
	);
	// The item's person is its owner; a code-host account is named by its login; the platform by no one.
	assert.equal(personOn(filed, "person:abc"), "@parth");
	assert.equal(personOn(filed, "github:ada"), "@ada");
	assert.equal(personOn(filed, "platform"), null);
	assert.equal(personOn(filed, null), null);
});

test("the notices: the item's person for a plan or question, the issue's author for a review, no question text", () => {
	const filed = binding("gitlab", { via: "label" });
	// GitLab notes are written with the item's person's own account: signed as Windlass, naming them without a mention.
	const plan = noticeText("plan", item({}), filed, "gitlab", "u");
	assert.equal(plan, "**Windlass:** parth, the plan for this issue is ready for your approval: [Open in Windlass](u).");
	assert.equal(
		noticeText("plan", item({}), binding("github", {}), "github", "u"),
		"@parth, the plan for this issue is ready for your approval: [Open in Windlass](u).",
	);
	assert.match(
		statusText(item({}), filed, "gitlab", "u"),
		/^\*\*Windlass:\*\* working on this for parth · \[Open in Windlass\]\(u\) \(only they can open it\)/,
	);
	assert.equal(personOn(filed, "gitlab:Parth"), "Parth");
	assert.equal(personOn(filed, "gitlab:ana"), "@ana");
	// Open plan questions hold the approval, so the notice does not ask for it yet.
	const asking = item({ featurePlan: { questions: [{ id: "a" }, { id: "b", answer: "x" }] } as never });
	assert.equal(
		noticeText("plan", asking, filed, "gitlab", "u"),
		"**Windlass:** parth, the plan for this issue is ready; 1 question to answer before it can be approved: [Open in Windlass](u).",
	);
	const asked = item({ question: { id: "q", kind: "agent_ask", text: "Secret?" } as never });
	assert.doesNotMatch(noticeText("question", asked, filed, "gitlab", "u")!, /Secret/);
	assert.equal(
		noticeText("ready", item({ pr: { number: 9, url: "u" } }), filed, "gitlab", "u"),
		"**Windlass:** @ana, merge request !9 is ready for review.",
	);
	const ownIssue = { ...filed, origin: { ...filed.origin, author: "parth" } } as IssueBinding;
	assert.equal(
		noticeText("ready", item({ pr: { number: 9, url: "u" } }), ownIssue, "gitlab", "u"),
		"**Windlass:** parth, merge request !9 is ready for review.",
	);
	assert.equal(noticeText("ready", item({}), filed, "gitlab", "u"), null);
	assert.equal(
		noticeText("failed", item({ state: "failed", run: { stopReason: "ci" } as never }), filed, "gitlab", "u"),
		"**Windlass:** Stopped on this issue: the pipeline kept failing after fixes. To try again, remove the `windlass` label and add it back.",
	);
});

test("Slack's refusals name the repository, link Settings and give the reset in the reader's own time", () => {
	const asker = slackAsker("U1", { owner: "acme", name: "web" });
	const settings = /<http[^|>]+\/settings\|Windlass Settings>/;
	assert.match(refusals.codeHost(asker, "GitHub"), settings);
	assert.equal(
		refusals.read(asker),
		"<@U1>, Windlass can't start this: you need write access to acme/web on GitHub. Ask someone with write access to file it.",
	);
	const now = Date.UTC(2026, 10, 29, 18);
	const at = Date.UTC(2026, 10, 30) / 1000;
	assert.match(
		refusals.daily(asker, 20, now),
		new RegExp(`Send it again after <!date\\^${at}\\^\\{time\\} \\{date_short_pretty\\}\\|00:00 UTC>\\.$`),
	);
	const linking = refusals.unlinked(slackAsker("U1", undefined, "https://w.test/settings#link=x"));
	assert.equal(
		linking,
		"<@U1>, your Slack account isn't linked to Windlass, so nothing was filed. Open <https://w.test/settings#link=x|this link> to link it, then send it again.",
	);
	for (const said of [refusals.off(asker), refusals.access(asker), refusals.read(asker), linking])
		assert.doesNotMatch(said, /issue|deployment|mapped|UTC\./);
	// A code host's issue keeps its words.
	const issue = askerOn("github", "parth", { via: "label", label: "windlass" });
	assert.match(refusals.read(issue), /write access to this repository\./);
	assert.match(refusals.daily(issue, 20, now), /after 00:00 UTC, in about 6 hours\.$/);
	// A public issue does not say how many items the person filed, or what their limit is.
	assert.doesNotMatch(refusals.daily(issue, 20, now), /20/);
});

test("a place whose person answers there says so, and the owner's review notice says the cost", () => {
	const slack: Place = { ...github, public: false, answers: "here" };
	assert.equal(statusLine({ kind: "plan_waiting" }, slack, "<@U1>"), "Plan ready, waiting for approval here.");
	assert.match(statusLine({ kind: "plan_waiting" }, github, "@x"), /approval in Windlass\.$/);
	assert.equal(
		notices.readyForYou("<@U1>", 42, 1.2, slack),
		"<@U1>, pull request #42 is ready for your review. Cost $1.20.",
	);
	assert.equal(notices.readyForYou("@x", 42, 1.2, github), "@x, pull request #42 is ready for your review.");
});
