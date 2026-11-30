import { defineSpec } from "../spec.js";

/** The platform-wide singletons and per-attempt actors that hold no user data of their own. */

export const loginSpec = defineSpec({
	type: "login",
	version: 1,
	tables: { attempt: { class: "transient", sealed: ["sealed"] } },
});

export const accountIdentitiesSpec = defineSpec({
	type: "accountIdentities",
	version: 1,
	tables: {
		login_identity: {
			class: "keep",
			note: "Maps a Google or GitHub identity to a uid: without it nobody reaches their account.",
		},
		login_budget: { class: "transient" },
	},
});

export const billingCustomersSpec = defineSpec({
	type: "billingCustomers",
	version: 1,
	tables: { customers: { class: "keep" } },
});

export const machinePairingSpec = defineSpec({
	type: "machinePairing",
	version: 1,
	tables: { pairing: { class: "transient" } },
});

export const pairingDirectorySpec = defineSpec({
	type: "pairingDirectory",
	version: 1,
	tables: { starts: { class: "transient" } },
});

export const connectCodesSpec = defineSpec({
	type: "connectCodes",
	version: 1,
	tables: { requests: { class: "transient" }, misses: { class: "transient" } },
});
