import { defineSpec } from "../spec.js";

/** `machine` [uid, machineId]: `machineTables` of actors/machine.ts. */
export const machineSpec = defineSpec({
	type: "machine",
	version: 1,
	tables: {
		machine: {
			class: "keep",
			clear: ["seen"],
			note: "public_key is the runner's public key; by default the import restores the machine as removed and the user pairs again.",
		},
		catalogs: { class: "derived" },
		connection_budget: { class: "transient" },
		turn_slots: { class: "live" },
		paused_sessions: { class: "live" },
		pending: { class: "queue" },
		pending_backups: { class: "queue" },
		import_hold: { class: "transient", note: "Set by an import until it is released (import/hold.ts)." },
	},
});
