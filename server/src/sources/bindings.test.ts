/** Run from server with npx tsx --test src/sources/bindings.test.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitlabBinding, IssueBinding, JiraBinding, LinearBinding, SlackBinding } from "../factory/intake.js";
import { thirdParty } from "../factory/untrusted.js";
import { submissionOf } from "../submissions.js";
import {
	askedBy,
	bindingTo,
	bindingsOf,
	filingNote,
	issueBindingOf,
	originOf,
	scheduleOf,
	submissionIdentity,
	untrustedOf,
	type StoredBindings,
} from "./bindings.js";
import { ownFiling } from "./registry.js";
import type { SourceBinding } from "./types.js";

// One `meta` per stored shape, as items keep them today.
const github: IssueBinding = {
	modeReason: "quick",
	triggerLabel: "windlass",
	reactionTarget: "issue:12",
	origin: {
		issue: { number: 12, url: "https://github.com/o/r/issues/12", author: "mallory", trusted: false },
		sender: "ada",
	},
	installationId: 77,
	issueId: "I_kw12",
	senderId: 501,
	generation: 2,
	triggeredAt: 1_700_000_000_000,
	contentDigest: "sha256:abc",
};
/** An older GitHub item: no mode reason, label or reaction, string ids, written by its sender. */
const githubOld: IssueBinding = {
	origin: { issue: { number: 3, url: "https://github.com/o/r/issues/3", author: "ada", trusted: true }, sender: "ada" },
	installationId: "78",
	issueId: "I_kw3",
	senderId: "502",
	generation: 1,
	triggeredAt: 1_600_000_000_000,
	contentDigest: "sha256:def",
};
const linear: LinearBinding = {
	origin: {
		linear: {
			id: "lin-issue-1",
			identifier: "ENG-12",
			url: "https://linear.app/a/issue/ENG-12",
			author: "Mallory Smith",
			trusted: false,
		},
		sender: "Ada Lovelace",
	},
	workspaceId: "ws-1",
	teamId: "team-1",
	generation: 1,
	via: "label",
	triggeredAt: 1_700_000_000_001,
	senderId: "lin-user-2",
	modeReason: null,
};
const jira: JiraBinding = {
	origin: {
		jira: {
			id: "10001",
			identifier: "PROJ-7",
			url: "https://site.atlassian.net/browse/PROJ-7",
			author: "Ada",
			trusted: false,
		},
		sender: "Ada",
	},
	siteId: "cloud-1",
	projectId: "10000",
	generation: 3,
	via: "assignment",
	triggeredAt: 1_700_000_000_002,
	senderId: "acct-1",
	modeReason: "bug",
};
const slack: SlackBinding = {
	teamId: "T1",
	channelId: "C1",
	threadTs: "1712345.000100",
	generation: "gen-4",
	trusted: true,
};
const gitlab: GitlabBinding = {
	project: {
		provider: "gitlab",
		id: "9",
		owner: "g",
		name: "p",
		branch: "main",
		private: true,
		url: "https://gitlab.example/g/p",
	} as GitlabBinding["project"],
	iid: "5",
	url: "https://gitlab.example/g/p/-/issues/5",
	author: "mallory",
	sender: "ada",
	via: "label",
	triggeredAt: 1_700_000_000_003,
	senderId: "77",
	generation: 1,
	trusted: false,
};

/** What `summaryOf` sent before the bindings: the first legacy field with an origin. */
const legacyOrigin = (meta: StoredBindings) => meta.github?.origin ?? meta.linear?.origin ?? meta.jira?.origin ?? null;

test("each stored shape reads as one origin binding", () => {
	const expected: Record<string, SourceBinding> = {
		github: {
			ref: {
				source: "github",
				tenant: "77",
				scope: null,
				id: "I_kw12",
				display: "#12",
				url: "https://github.com/o/r/issues/12",
			},
			role: "origin",
			generation: 2,
			mappingGeneration: null,
			origin: { author: "mallory", sender: "ada", trusted: false },
			trigger: { via: "label", at: 1_700_000_000_000, senderId: "501" },
			modeReason: "quick",
			extra: {
				installationId: 77,
				senderId: 501,
				number: 12,
				contentDigest: "sha256:abc",
				triggerLabel: "windlass",
				reactionTarget: "issue:12",
			},
		},
		linear: {
			ref: {
				source: "linear",
				tenant: "ws-1",
				scope: "team-1",
				id: "lin-issue-1",
				display: "ENG-12",
				url: "https://linear.app/a/issue/ENG-12",
			},
			role: "origin",
			generation: 1,
			mappingGeneration: null,
			origin: { author: "Mallory Smith", sender: "Ada Lovelace", trusted: false },
			trigger: { via: "label", at: 1_700_000_000_001, senderId: "lin-user-2" },
			modeReason: null,
		},
		jira: {
			ref: {
				source: "jira",
				tenant: "cloud-1",
				scope: "10000",
				id: "10001",
				display: "PROJ-7",
				url: "https://site.atlassian.net/browse/PROJ-7",
			},
			role: "origin",
			generation: 3,
			mappingGeneration: null,
			origin: { author: "Ada", sender: "Ada", trusted: false },
			trigger: { via: "assignment", at: 1_700_000_000_002, senderId: "acct-1" },
			modeReason: "bug",
		},
		slack: {
			ref: { source: "slack", tenant: "T1", scope: "C1", id: "1712345.000100", display: "", url: null },
			role: "origin",
			generation: "message",
			mappingGeneration: "gen-4",
			origin: { author: "", sender: "", trusted: true },
			trigger: null,
		},
		gitlab: {
			ref: {
				source: "gitlab",
				tenant: "9",
				scope: null,
				id: "5",
				display: "#5",
				url: "https://gitlab.example/g/p/-/issues/5",
			},
			role: "origin",
			generation: 1,
			mappingGeneration: null,
			origin: { author: "mallory", sender: "ada", trusted: false },
			trigger: { via: "label", at: 1_700_000_000_003, senderId: "77" },
			extra: { projectId: "9", via: "label" },
		},
	};
	assert.deepEqual(bindingsOf({ github }), [expected.github]);
	assert.deepEqual(bindingsOf({ linear }), [expected.linear]);
	assert.deepEqual(bindingsOf({ jira }), [expected.jira]);
	assert.deepEqual(bindingsOf({ slack }), [expected.slack]);
	assert.deepEqual(bindingsOf({ gitlab }), [expected.gitlab]);
	assert.deepEqual(bindingsOf({}), []);
	assert.deepEqual(bindingsOf({ bindings: [expected.jira], github }), [expected.jira]);
	assert.deepEqual(bindingsOf({ slack: { ...slack, threadTs: null } })[0]?.ref.id, "");
});

test("ItemSummary.origin is unchanged for every shape", () => {
	for (const meta of [{ github }, { github: githubOld }, { linear }, { jira }, { slack }, {}] as StoredBindings[])
		assert.deepEqual(originOf(meta), legacyOrigin(meta));
});

test("a GitHub binding reads back as the issue binding it came from", () => {
	assert.deepEqual(issueBindingOf(bindingTo({ github }, "github")!), github);
	assert.deepEqual(issueBindingOf(bindingTo({ github: githubOld }, "github")!), githubOld);
});

test("the first log line is the same", () => {
	const note = (meta: StoredBindings) => filingNote(bindingsOf(meta)[0]!);
	assert.equal(note({ github }), "Filed from GitHub issue #12, written by @mallory. Filed by @ada.");
	assert.equal(note({ github: githubOld }), "Filed from GitHub issue #3, written and filed by @ada.");
	assert.equal(note({ linear }), "Filed from Linear issue ENG-12, written by Mallory Smith. Filed by Ada Lovelace.");
	assert.equal(note({ jira }), "Filed from Jira issue PROJ-7, written and filed by Ada.");
	assert.equal(note({ slack }), "Filed from Slack.");
});

test("a webhook's item names its webhook, and an unsigned delivery is someone else's text", () => {
	const webhook = { hookId: "hook_1", hookName: "Sentry prod", alert: "a1b2", generation: 2, signed: false };
	const [binding] = bindingsOf({ webhook });
	assert.deepEqual(binding?.ref, {
		source: "webhook",
		tenant: "hook_1",
		scope: null,
		id: "a1b2",
		display: "“Sentry prod”",
		url: null,
	});
	assert.equal(filingNote(binding!), "Filed from the webhook “Sentry prod”.");
	assert.deepEqual(untrustedOf(binding!), ["the webhook “Sentry prod”"]);
	assert.deepEqual(thirdParty(untrustedOf(binding!)), ["the webhook “Sentry prod”"]);
	assert.equal(originOf({ webhook }), null);
	// Signed with the owner's secret, it is theirs, like a schedule's run.
	assert.deepEqual(bindingsOf({ webhook: { ...webhook, signed: true } }).flatMap(untrustedOf), []);
});

test("a filing is its person's own by one rule for every source", () => {
	// An issue: they opened it and nobody else edited it, whichever tracker it is in.
	for (const source of ["github", "gitlab", "linear", "jira"] as const) {
		assert.equal(ownFiling(source, { author: true, soleAuthor: true }), true);
		assert.equal(ownFiling(source, { author: true, soleAuthor: false }), false);
		assert.equal(ownFiling(source, { author: false, soleAuthor: true }), false);
		assert.equal(ownFiling(source, { verified: true }), false);
	}
	// A message: the source proved it came from them (their linked Slack account, their webhook's secret).
	for (const source of ["slack", "webhook"] as const) {
		assert.equal(ownFiling(source, { verified: true }), true);
		assert.equal(ownFiling(source, {}), false);
		assert.equal(ownFiling(source, { author: true, soleAuthor: true }), false);
	}
	assert.equal(ownFiling("schedule", {}), true);
	// Each stored binding carries the decision: the same record for every source.
	const own = { ...gitlab, trusted: true };
	assert.deepEqual(bindingsOf({ gitlab: own }).flatMap(untrustedOf), []);
	assert.deepEqual(bindingsOf({ gitlab }).flatMap(untrustedOf), ["GitLab issue #5"]);
	assert.deepEqual(bindingsOf({ slack }).flatMap(untrustedOf), []);
	assert.deepEqual(bindingsOf({ slack: { ...slack, trusted: false } }).flatMap(untrustedOf), ["a Slack request"]);
	const trustedJira = { ...jira, origin: { ...jira.origin, jira: { ...jira.origin.jira, trusted: true } } };
	assert.deepEqual(bindingsOf({ jira: trustedJira }).flatMap(untrustedOf), []);
	assert.deepEqual(originOf({ jira: trustedJira }), trustedJira.origin);
	assert.deepEqual(bindingsOf({ jira }).flatMap(untrustedOf), ["Jira issue PROJ-7 by Ada"]);
});

test("a binding stored before it carried the decision reads as someone else's", () => {
	const { trusted: _slack, ...oldSlack } = slack;
	const { trusted: _gitlab, ...oldGitlab } = gitlab;
	const oldWebhook = { hookId: "hook_1", hookName: "Sentry prod", alert: "a1b2", generation: 2 };
	const outside = (meta: object) => bindingsOf(meta as StoredBindings).flatMap(untrustedOf);
	assert.deepEqual(outside({ slack: oldSlack }), ["a Slack request"]);
	assert.deepEqual(outside({ gitlab: oldGitlab }), ["GitLab issue #5"]);
	assert.deepEqual(outside({ webhook: oldWebhook }), ["the webhook “Sentry prod”"]);
});

test("asking for an issue oneself is named by how it was asked; a message has no such act", () => {
	const asked = (meta: StoredBindings) => askedBy(bindingsOf(meta)[0]!);
	assert.equal(asked({ github }), "labelled this issue");
	assert.equal(
		asked({ github: { ...github, reactionTarget: "issue_comment:9" } }),
		"asked for this issue in a comment",
	);
	assert.equal(asked({ linear }), "labelled this issue");
	// A Jira assignment gives the issue to the person's own account: no choice to run it. Its label is one.
	assert.equal(asked({ jira }), null);
	assert.equal(asked({ jira: { ...jira, via: "label" } }), "labelled this issue");
	assert.equal(asked({ linear: { ...linear, via: "assignment" } }), "assigned this issue to Windlass");
	assert.equal(asked({ gitlab }), "labelled this issue");
	assert.equal(asked({ gitlab: { ...gitlab, via: "note" } }), "asked for this issue in a comment");
	assert.equal(asked({ slack }), null);
});

test("the first log line leaves out names the source keeps none of", () => {
	const [binding] = bindingsOf({ gitlab });
	assert.equal(filingNote(binding!), "Filed from GitLab issue #5, written by @mallory. Filed by @ada.");
	assert.equal(
		filingNote({ ...binding!, origin: { ...binding!.origin, author: "" } }),
		"Filed from GitLab issue #5. Filed by @ada.",
	);
	assert.equal(
		filingNote({ ...binding!, origin: { ...binding!.origin, sender: "" } }),
		"Filed from GitLab issue #5, written by @mallory.",
	);
});

test("a GitLab item's origin links its issue, with the GitLab usernames", () => {
	assert.deepEqual(originOf({ gitlab }), {
		gitlab: { iid: "5", url: "https://gitlab.example/g/p/-/issues/5", author: "mallory", trusted: false },
		sender: "ada",
	});
});

test("someone else's filing is the same untrusted source", () => {
	const outside = (meta: StoredBindings) => bindingsOf(meta).flatMap(untrustedOf);
	assert.deepEqual(outside({ github }), ["issue #12 by @mallory"]);
	assert.deepEqual(outside({ github: githubOld }), []);
	assert.deepEqual(outside({ linear }), ["Linear issue ENG-12 by Mallory Smith"]);
	assert.deepEqual(
		outside({
			linear: { ...linear, origin: { ...linear.origin, linear: { ...linear.origin.linear, trusted: true } } },
		}),
		[],
	);
	assert.deepEqual(outside({ jira }), ["Jira issue PROJ-7 by Ada"]);
	// The linked person's own Slack request is theirs; one nobody proved is not.
	assert.deepEqual(outside({ slack }), []);
	assert.deepEqual(outside({ slack: { ...slack, trusted: false } }), ["a Slack request"]);
});

test("a filing's submission identity hashes as before", () => {
	const asked = { title: "Fix it", body: "", acceptance: [] };
	const sent = (identity: unknown) => submissionOf("k", identity)!.sent;
	const identity = (meta: StoredBindings) => submissionIdentity(bindingsOf(meta)[0]!, asked, "slack-key");
	assert.equal(sent(identity({ slack })), sent({ slack: "slack-key" }));
	assert.equal(sent(identity({ gitlab })), sent({ gitlab: gitlab.project.id, iid: "5", generation: 1 }));
	assert.equal(sent(identity({ linear })), sent({ linear: "lin-issue-1", generation: 1 }));
	assert.equal(sent(identity({ jira })), sent({ jira: "10001", siteId: "cloud-1", generation: 3 }));
	assert.equal(sent(identity({ github })), sent({ asked, github }));
	assert.equal(sent(identity({ github: githubOld })), sent({ asked, github: githubOld }));
});

test("a schedule's binding is its owner's own text, with the schedule's name", () => {
	const schedule = {
		scheduleId: "sch_0123456789abcdef",
		name: "Update dependencies",
		generation: 4,
		at: 1_700_000_000_000,
	};
	const [binding] = bindingsOf({ schedule });
	assert.deepEqual(binding, {
		ref: {
			source: "schedule",
			tenant: "",
			scope: null,
			id: "sch_0123456789abcdef",
			display: "Update dependencies",
			url: null,
		},
		role: "origin",
		generation: 4,
		mappingGeneration: null,
		origin: { author: "", sender: "", trusted: true },
		trigger: { via: "timer", at: 1_700_000_000_000, senderId: "" },
	});
	assert.equal(bindingsOf({ schedule: { ...schedule, manual: true } })[0]!.trigger?.via, "manual");
	assert.equal(filingNote(binding!), "Filed by the schedule “Update dependencies”.");
	assert.deepEqual(untrustedOf(binding!), []);
	assert.equal(originOf({ schedule }), null);
	assert.deepEqual(scheduleOf({ schedule }), { id: "sch_0123456789abcdef", name: "Update dependencies" });
	assert.equal(scheduleOf({}), undefined);
	// A run tried again is the same filing whatever its text says by then.
	assert.deepEqual(submissionIdentity(binding!, { title: "changed" }, "schedule:sch_0123456789abcdef:4"), {
		schedule: "sch_0123456789abcdef",
		generation: 4,
	});
});
