import { randomBytes, timingSafeEqual } from "node:crypto";
import { actor, UserError } from "rivetkit";
import { db } from "rivetkit/db";
import { internalConnection, requireServiceFor, serviceParams } from "../auth.js";
import { config, signedRunnerEndpoint } from "../config.js";
import { keyedDigest } from "../signatures.js";
import { machineKeyParts, type MachineClaim } from "../contract.js";
import { machineKeyFingerprint, PAIRING_TTL_MS, type PairStatus } from "../runner/control.js";
import { grantIsValid, isActorGone } from "./internal.js";

export const pairingGone = () =>
	new UserError("That code was not found. Check the code on the machine or start pairing again.", {
		code: "pairing_not_found",
	});

// The listener supplies ordinary request headers, with no authenticated client address. Limit
// retries of the same canonical public key and partition the deployment budget independently of IP.
// A runner cannot choose its bucket; a full bucket leaves all the other buckets available.
const STARTS_PER_KEY = 3;
const BUCKETS = 64;
const STARTS_PER_BUCKET = 16;

// Only starts and code lookups share this actor. Polls go directly to the random pairing id.
// The index doubles as the sliding-window budget, including starts whose caller disconnected.
export const pairingDirectory = actor({
	db: db({
		onMigrate: async db => {
			await db.execute(
				"CREATE TABLE IF NOT EXISTS starts (code TEXT PRIMARY KEY, pairing TEXT NOT NULL, key_tag TEXT NOT NULL, bucket INTEGER NOT NULL, expires INTEGER NOT NULL)",
			);
		},
	}),
	onCreate: c => {
		if (c.key.length !== 1 || c.key[0] !== "starts") c.destroy();
	},
	onBeforeConnect: internalConnection,
	actions: {
		internalStart: async (c, code: string, pairing: string, publicKey: string): Promise<number | null> => {
			requireServiceFor(c, "call");
			const now = Date.now();
			const expires = now + PAIRING_TTL_MS;
			const tag = keyedDigest("pairing-budget", publicKey);
			const bucket = tag[0]! % BUCKETS;
			await c.db.execute("DELETE FROM starts WHERE expires <= ?", now);
			const rows = await c.db.execute(
				`INSERT INTO starts SELECT ?, ?, ?, ?, ?
				WHERE (SELECT count(*) FROM starts WHERE key_tag = ?) < ? AND (SELECT count(*) FROM starts WHERE bucket = ?) < ?
				RETURNING expires`,
				code,
				pairing,
				tag.toString("hex"),
				bucket,
				expires,
				tag.toString("hex"),
				STARTS_PER_KEY,
				bucket,
				STARTS_PER_BUCKET,
			);
			return rows.length ? expires : null;
		},
		internalLookup: async (c, code: string): Promise<string | null> => {
			requireServiceFor(c, "call");
			const [row] = await c.db.execute<{ pairing: string }>(
				"SELECT pairing FROM starts WHERE code = ? AND expires > ?",
				code,
				Date.now(),
			);
			return row?.pairing ?? null;
		},
	},
});

/** How many wrong ends of the machine key a pairing takes; the last one ends it. */
const KEY_TRIES = 5;

/** The two halves of the pairing key's fingerprint: the page shows the first, the person types the second. */
const keyParts = (publicKey: string) => machineKeyParts(machineKeyFingerprint(publicKey) ?? "");

/** Whether `typed` is the key's second half as the machine's terminal shows it; case, spaces and dashes do not matter. */
function keyEndTyped(publicKey: string, typed: unknown): boolean {
	const { end } = keyParts(publicKey);
	if (!end || typeof typed !== "string" || typed.length > 32) return false;
	const given = Buffer.from(typed.toUpperCase().replace(/[\s-]/g, ""));
	return given.length === end.length && timingSafeEqual(given, Buffer.from(end));
}

/** What the machine said of itself when it asked to be paired. */
export type PairingDetails = Omit<MachineClaim, "keyStart">;
interface PairInput {
	grant: string;
	details: PairingDetails;
	publicKey: string;
	pollHash: string;
	expires: number;
}
export interface ClaimedMachine {
	details: PairingDetails;
	machineId: string;
	publicKey: string;
	expires: number;
}

export const machinePairing = actor({
	db: db({
		onMigrate: async db => {
			await db.execute(
				"CREATE TABLE IF NOT EXISTS pairing (details TEXT NOT NULL, public_key TEXT NOT NULL, poll_hash TEXT NOT NULL, expires INTEGER NOT NULL, uid TEXT, machine_id TEXT NOT NULL, key_tries INTEGER NOT NULL DEFAULT 0)",
			);
		},
	}),
	onCreate: async (c, input?: PairInput) => {
		if (!input || c.key.length !== 1 || !grantIsValid(input.grant, c.key, "machinePairing")) {
			c.destroy();
			return;
		}
		await c.schedule.at(input.expires, "expire");
		await c.db.execute(
			"INSERT INTO pairing VALUES (?, ?, ?, ?, NULL, ?, 0)",
			JSON.stringify(input.details),
			input.publicKey,
			input.pollHash,
			input.expires,
			"m_" + randomBytes(8).toString("hex"),
		);
	},
	onBeforeConnect: internalConnection,
	actions: {
		internalClaim: async (c, uid: string): Promise<MachineClaim> => {
			requireServiceFor(c, "call");
			const [row] = await c.db.execute<{ details: string; public_key: string }>(
				"UPDATE pairing SET uid = ? WHERE (uid IS NULL OR uid = ?) AND expires > ? RETURNING details, public_key",
				uid,
				uid,
				Date.now(),
			);
			if (!row) throw pairingGone();
			const details: PairingDetails = JSON.parse(row.details);
			// Worked out from the key, never taken from what the machine says of itself. Only the first half leaves.
			return { ...details, keyStart: keyParts(row.public_key).start };
		},
		/**
		 * The claimed machine, for the user who typed the end of its key; otherwise how many tries are left,
		 * none once this one ended the pairing.
		 */
		internalConfirm: async (c, uid: string, keyEnd: unknown): Promise<ClaimedMachine | { triesLeft: number }> => {
			requireServiceFor(c, "call");
			const now = Date.now();
			const [key] = await c.db.execute<{ public_key: string }>(
				"SELECT public_key FROM pairing WHERE uid = ? AND expires > ?",
				uid,
				now,
			);
			if (!key) throw pairingGone();
			const wrong = keyEndTyped(key.public_key, keyEnd) ? 0 : 1;
			// One statement counts the answer and ends the pairing at the last try, so guesses sent together share the tries.
			const [r] = await c.db.execute<{ details: string; machine_id: string; expires: number; key_tries: number }>(
				`UPDATE pairing SET key_tries = key_tries + ?, expires = CASE WHEN key_tries + ? < ? THEN expires ELSE 0 END
				WHERE uid = ? AND expires > ? RETURNING details, machine_id, expires, key_tries`,
				wrong,
				wrong,
				KEY_TRIES,
				uid,
				now,
			);
			if (!r) throw pairingGone();
			if (!wrong)
				return {
					details: JSON.parse(r.details),
					publicKey: key.public_key,
					machineId: r.machine_id,
					expires: r.expires,
				};
			if (r.expires === 0) c.destroy();
			return { triesLeft: KEY_TRIES - r.key_tries };
		},
		internalClaimed: async (c, uid: string): Promise<ClaimedMachine> => {
			requireServiceFor(c, "call");
			const [r] = await c.db.execute<{ details: string; public_key: string; machine_id: string; expires: number }>(
				"SELECT * FROM pairing WHERE uid = ? AND expires > ?",
				uid,
				Date.now(),
			);
			if (!r) throw pairingGone();
			return { details: JSON.parse(r.details), publicKey: r.public_key, machineId: r.machine_id, expires: r.expires };
		},
		/** Ends a pairing this user looked up: its runner's next poll finds it gone. */
		internalDeny: async (c, uid: string): Promise<void> => {
			requireServiceFor(c, "call");
			const ended = await c.db.execute(
				"UPDATE pairing SET expires = 0 WHERE uid = ? AND expires > ? RETURNING 1",
				uid,
				Date.now(),
			);
			if (!ended.length) throw pairingGone();
			c.destroy();
		},
		internalPoll: async (c, pollHash: string): Promise<PairStatus> => {
			requireServiceFor(c, "call");
			const [r] = await c.db.execute<{ uid: string | null; machine_id: string; expires: number; poll_hash: string }>(
				"SELECT uid, machine_id, expires, poll_hash FROM pairing WHERE expires > ?",
				Date.now(),
			);
			if (
				!r ||
				!/^[a-f0-9]{64}$/.test(pollHash) ||
				!timingSafeEqual(Buffer.from(r.poll_hash, "hex"), Buffer.from(pollHash, "hex"))
			)
				return { state: "gone" };
			if (!r.uid) return { state: "waiting" };
			// The user's confirmed row is the approval. A reservation, or a removed machine, cannot issue one.
			const approval: { login: string | null } | null = await c
				.client()
				.user.get([r.uid], { params: serviceParams() })
				.internalMachineApproval(r.machine_id);
			if (r.expires <= Date.now()) return { state: "gone" };
			return approval
				? {
						state: "approved",
						uid: r.uid,
						machineId: r.machine_id,
						githubLogin: approval.login,
						...(config.machines?.identity && {
							platformRoot: config.machines.identity.root,
							endpoint: signedRunnerEndpoint(config.machines.publicUrl),
						}),
					}
				: { state: "waiting" };
		},
		expire: c => {
			if (!c.scheduledFire) throw pairingGone();
			c.destroy();
		},
	},
});

export function asPairingError(error: unknown): never {
	if (isActorGone(error) || (error as { code?: unknown })?.code === "pairing_not_found") throw pairingGone();
	throw error;
}
