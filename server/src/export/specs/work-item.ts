import { defineSpec } from "../spec.js";

/** `workItem` [uid, itemId]: actors/work-item.ts `onMigrate` and slack/thread.ts. */
export const workItemSpec = defineSpec({
	type: "workItem",
	version: 1,
	tables: {
		item: { class: "keep", handles: ["due"], snapshot: true, note: "data is {item, meta}." },
		effects: {
			class: "queue",
			snapshot: true,
			note: "The outbox (auto_merge, integrate, deliver, ...), performed on wake.",
		},
		events: { class: "keep", appendOnly: "seq" },
		feature_ci_preview: { class: "derived" },
		checks: { class: "keep" },
		slack_receipts: { class: "keep" },
		slack_messages: { class: "keep" },
		reports: { class: "keep" },
		reviews: { class: "keep" },
		verdicts: { class: "keep" },
		feedback: { class: "queue", note: "Pending feedback becomes turns." },
		feedback_cursor: { class: "keep" },
		github_binding: { class: "keep" },
		issue_actions: { class: "keep" },
		issue_comment: { class: "keep" },
		verdict_comment: { class: "keep" },
		import_hold: { class: "transient", note: "Set by an import until it is released (import/hold.ts)." },
	},
});
