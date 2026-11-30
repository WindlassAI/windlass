import { defineSpec } from "../spec.js";

/** `agentSession` [uid, sessionId]: actors/agent-session.ts `onMigrate`, session-inbox.ts and runner/journal.ts. */
export const agentSessionSpec = defineSpec({
	type: "agentSession",
	version: 1,
	tables: {
		meta: {
			class: "keep",
			snapshot: true,
			note: "SessionMeta JSON. The import scrubs it to idle (no run, no sandbox, no idleCheck handle, no runner lease); backup names the bucket copy.",
		},
		timeline: {
			class: "keep",
			appendOnly: "seq",
			note: "Append-only by seq; read up to the seq recorded when the export began.",
		},
		workspace: { class: "keep" },
		inbox: { class: "queue", note: "Deliveries from the item; pending rows would start turns." },
		outbox: { class: "queue" },
		publish_receipt: { class: "keep" },
		base_test: { class: "keep" },
		outbox_schedule: { class: "handle" },
		attachment_filing: { class: "keep" },
		runner_conversation: { class: "live" },
		runner_frames: { class: "live" },
		turn_checkpoint: { class: "live" },
		import_hold: { class: "transient", note: "Set by an import until it is released (import/hold.ts)." },
	},
});
