import { defineSpec } from "../spec.js";

/** The code host, tracker and chat integrations. */

export const githubInboxSpec = defineSpec({
	type: "githubInbox",
	version: 1,
	tables: {
		deliveries: { class: "queue" },
		timer: { class: "handle" },
		hook_start: { class: "transient" },
		import_hold: { class: "transient", note: "Set by an import until it is released (import/hold.ts)." },
	},
});

export const githubHooksSpec = defineSpec({
	type: "githubHooks",
	version: 1,
	tables: {
		timer: { class: "handle" },
		sweeps: {
			class: "keep",
			clear: ["started_at", "cursor"],
			note: "last_at lets the restored stack ask GitHub to redeliver what failed meanwhile.",
		},
		installation_links: { class: "keep" },
		installation_state: { class: "keep" },
		pending_redelivery: { class: "transient" },
		redelivery_turn: { class: "transient" },
		redelivered: { class: "transient" },
		import_hold: { class: "transient", note: "Set by an import until it is released (import/hold.ts)." },
	},
});

export const githubAccountSpec = defineSpec({
	type: "githubAccount",
	version: 1,
	tables: { link: { class: "keep" }, connected_users: { class: "keep" } },
});

export const githubRepositorySpec = defineSpec({
	type: "githubRepository",
	version: 1,
	tables: {
		items: { class: "keep" },
		issue_claims: { class: "keep" },
		issue_receipts: { class: "keep" },
		issue_access: { class: "derived" },
		guide_settings: { class: "keep" },
		guide_results: { class: "derived" },
		environment_users: { class: "keep" },
	},
});

export const linearWorkspaceSpec = defineSpec({
	type: "linearWorkspace",
	version: 1,
	tables: { team_owner: { class: "keep" } },
});

export const userGitlabSpec = defineSpec({
	type: "userGitlab",
	version: 1,
	tables: {
		grant_record: { class: "sealed", sealed: ["sealed", "hook_sealed"] },
		revoked_record: { class: "keep" },
		oauth_state: { class: "transient" },
	},
});

export const gitlabInboxSpec = defineSpec({
	type: "gitlabInbox",
	version: 1,
	tables: {
		inbox: { class: "queue" },
		wake: { class: "handle" },
		import_hold: { class: "transient", note: "Set by an import until it is released (import/hold.ts)." },
	},
});

export const jiraSiteSpec = defineSpec({
	type: "jiraSite",
	version: 1,
	tables: {
		project: { class: "keep", note: "registration is the dynamic webhook registration." },
		delivery: { class: "keep" },
		issue_filing: { class: "keep" },
	},
});

export const slackWorkspaceSpec = defineSpec({
	type: "slackWorkspace",
	version: 1,
	tables: {
		install: { class: "sealed", sealed: ["sealed"] },
		mapping: { class: "keep" },
		thread: { class: "keep" },
		inbox: { class: "queue" },
		pressed: { class: "transient" },
		import_hold: { class: "transient", note: "Set by an import until it is released (import/hold.ts)." },
	},
});

export const surfaceAccountsSpec = defineSpec({
	type: "surfaceAccounts",
	version: 1,
	tables: {
		link: { class: "keep" },
		tenant: { class: "keep" },
		proof: { class: "transient" },
		prompted: { class: "keep" },
	},
});
