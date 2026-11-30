/**
 * The import hold: a one-row `import_hold` table in every actor type that works on the outside world when it wakes or
 * on its own schedule (user, agentSession, workItem, machine, the GitHub and GitLab inboxes, githubHooks,
 * slackWorkspace). An actor restored from an export is held until an operator releases it, so that rows which came back
 * from yesterday do not merge a pull request, post a comment or start a turn on their own.
 *
 * While the row exists:
 * - `onWake` loads the actor as usual and stops there: no effects, no drains, no webhook sync, no timers armed again;
 * - reads keep working, so the operator and the user can look at what came back;
 * - actions that would start work, and the actor's own timers, are refused with the `restoring` code.
 *
 * The row is only ever written by the import (`internalImportHold`, or a restore create input), so an actor that was
 * never imported has an empty table, `vars.importHold` is null and every guard below passes straight through.
 *
 * `internalImportRelease` arms what no wake arms again (the actor type's `release` hook), deletes the row and puts the
 * actor to sleep: its next start runs `onWake` in full, which is the deferred wake work, done once.
 */
import { UserError } from "rivetkit";
import type { RawAccess } from "rivetkit/db";
import { IMPORT_SUBJECT, requireServiceFor } from "../auth.js";

type Db = Pick<RawAccess, "execute">;

export type ImportHold = { exportId: string; at: number };

export const IMPORT_HOLD_TABLE =
	"CREATE TABLE IF NOT EXISTS import_hold (id INTEGER PRIMARY KEY CHECK (id = 1), export_id TEXT NOT NULL, at INTEGER NOT NULL)";

/** An export's id as src/export.ts makes it. */
export const EXPORT_ID = /^x_[0-9a-f]{16}$/;

/** The actor types that carry `import_hold`, by registry name. */
export const HELD_TYPES = [
	"user",
	"agentSession",
	"workItem",
	"machine",
	"githubInbox",
	"githubHooks",
	"gitlabInbox",
	"slackWorkspace",
] as const;

/**
 * The actor's hold, or null. A database without the table (one a check built by hand; every actor's `onMigrate` creates
 * it) holds nothing: the actor behaves as it did before the hold existed.
 */
export async function readHold(db: Db): Promise<ImportHold | null> {
	const rows = await db
		.execute<{ export_id: string; at: number }>("SELECT export_id, at FROM import_hold WHERE id = 1")
		.catch((error: unknown) => {
			if (/no such table: import_hold/.test(String((error as Error)?.message ?? error))) return [];
			throw error;
		});
	const [row] = rows;
	return row ? { exportId: row.export_id, at: Number(row.at) } : null;
}

/** Writes the hold unless one is there; answers the hold that is. */
export async function writeHold(db: Db, exportId: string, now = Date.now()): Promise<ImportHold> {
	await db.execute("INSERT OR IGNORE INTO import_hold (id, export_id, at) VALUES (1, ?, ?)", exportId, now);
	return (await readHold(db)) ?? { exportId, at: now };
}

export function restoring(): UserError {
	return new UserError("This is being restored from a backup. Try again once the restore is released.", {
		code: "restoring",
	});
}

export type HeldVars = { importHold: ImportHold | null; importReleased?: boolean };

/** At the top of an action that would start work: refused while the actor is held, a no-op otherwise. */
export function refuseWhileHeld(c: { vars: HeldVars }): void {
	if (c.vars.importHold) throw restoring();
}

/** One line per held wake, so an operator can see which actors are waiting for their release. */
export function heldWake(type: string, key: readonly string[], hold: ImportHold): void {
	console.log(`[wlp] import.held_wake type=${type} key=${key.join("/")} export=${hold.exportId}`);
}

type HoldCaller = {
	key: string[];
	conn?: { params: unknown } | null;
	db: RawAccess;
	vars: HeldVars;
	sleep(): void;
};

function checkExportId(exportId: unknown): asserts exportId is string {
	if (typeof exportId !== "string" || !EXPORT_ID.test(exportId))
		throw new UserError("That is not an export id.", { code: "bad_request" });
}

function conflict(hold: ImportHold, exportId: string) {
	return new UserError(`Held for import ${hold.exportId}, not ${exportId}.`, {
		code: "import_conflict",
		metadata: { held: hold.exportId },
	});
}

/** `internalImportHold`: holds the actor for `exportId`. Refused when another import holds it. */
export async function holdActor(c: HoldCaller, exportId: string): Promise<ImportHold> {
	requireServiceFor(c, IMPORT_SUBJECT);
	checkExportId(exportId);
	const hold = await writeHold(c.db, exportId);
	if (hold.exportId !== exportId) throw conflict(hold, exportId);
	c.vars.importHold = hold;
	return hold;
}

export type HoldStatus = { held: ImportHold | null; awaitingWake: boolean };

/** `internalImportStatus`: the hold, and whether this is still the life in which it was released (not woken since). */
export async function holdStatus(c: HoldCaller): Promise<HoldStatus> {
	requireServiceFor(c, IMPORT_SUBJECT);
	return { held: await readHold(c.db), awaitingWake: c.vars.importReleased === true };
}

/**
 * `internalImportRelease`: `arm` sets what no wake sets again (it must be safe to run twice: a release that failed
 * after it is run again), then the hold goes and the actor sleeps, so its next start runs the whole `onWake`.
 */
export async function releaseActor(
	c: HoldCaller,
	type: string,
	exportId: string,
	arm?: () => Promise<void>,
): Promise<{ released: boolean }> {
	requireServiceFor(c, IMPORT_SUBJECT);
	checkExportId(exportId);
	const hold = await readHold(c.db);
	if (!hold) return { released: false };
	if (hold.exportId !== exportId) throw conflict(hold, exportId);
	if (arm) await arm();
	await c.db.execute("DELETE FROM import_hold WHERE id = 1");
	c.vars.importHold = null;
	c.vars.importReleased = true;
	console.log(`[wlp] import.released type=${type} key=${c.key.join("/")} export=${exportId}`);
	c.sleep();
	return { released: true };
}

/** Whether a scheduled action is already set at or after now, so arming on release stays idempotent. */
export async function hasAlarm(
	schedule: { list(): Promise<{ action: string; runAt: number }[]> },
	action: string,
): Promise<boolean> {
	return (await schedule.list()).some(job => job.action === action && job.runAt > Date.now());
}

/**
 * Wraps an action defined elsewhere (`actOnItem: startsWork(itemActions.actOnItem)`) so that it is refused while the
 * actor is held. The action is called unchanged otherwise, with the same arguments.
 */
export function startsWork<F extends (c: never, ...args: never[]) => unknown>(action: F): F {
	const guarded = (c: { vars: HeldVars }, ...args: unknown[]) => {
		refuseWhileHeld(c);
		return (action as unknown as (c: unknown, ...args: unknown[]) => unknown)(c, ...args);
	};
	return guarded as unknown as F;
}
