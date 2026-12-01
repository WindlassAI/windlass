/**
 * Schedules: a user's work items filed on a timer (contract/schedules.ts), kept in the user actor.
 *
 * The rows are the truth and the timer only the alarm clock. One RivetKit schedule stands at the earliest next run
 * of all the user's schedules. A RivetKit schedule fires at most once, so when it fires each due schedule first gets
 * its next time and the timer is set again, and only then is anything filed: a filing that fails or is cut off never
 * stops the runs after it. A run is a row from the moment it begins until its result is recorded, and a wake finishes
 * the rows a stopped server left, under the same key, so the same item is not filed twice.
 */

import { randomBytes } from "node:crypto";
import { UserError } from "rivetkit";
import type { RawAccess } from "rivetkit/db";
import { mayUse } from "../access.js";
import { clientError, requireUser } from "../auth.js";
import { config } from "../config.js";
import {
	type CreateItemInput,
	type ItemMode,
	MAX_NOTE_CHARS,
	MAX_SCHEDULE_NAME_CHARS,
	MAX_SCHEDULES,
	type Schedule,
	type ScheduleInput,
	type ScheduleRun,
	readStored,
} from "../contract.js";
import { githubApp } from "../github/app.js";
import { isBranchName } from "../github/git.js";
import { GithubProblem, resolveRepository } from "../github/repos.js";
import { atMostHourly, type Cron, CronProblem, isTimeZone, nextRun, parseCron } from "../schedules/cron.js";
import { existingItem, inIntakeQueue, intakeScope, isEnded, quotaRefusal } from "./issue-intake.js";
import { cleanItemInput, fileItem, type ItemsCtx, type MakeSession } from "./user-items.js";

/** The action the timer fires. A stored timer names it, so it keeps this name. */
export const SCHEDULE_ACTION = "internalScheduleTick";

export const SCHEDULE_TABLES = [
	// `spec` is what its owner wrote; `next_at` is null while paused; `runs` counts the runs begun, each one's number.
	"CREATE TABLE IF NOT EXISTS item_schedule (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, spec TEXT NOT NULL, enabled INTEGER NOT NULL, next_at INTEGER, runs INTEGER NOT NULL, last_item TEXT, last_run TEXT)",
	// A run begun and not yet recorded. One left by a stopped server is finished on wake.
	"CREATE TABLE IF NOT EXISTS item_schedule_run (schedule TEXT NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, manual INTEGER NOT NULL, PRIMARY KEY (schedule, n))",
	// The one timer: the RivetKit schedule at the earliest `next_at`.
	"CREATE TABLE IF NOT EXISTS item_schedule_timer (id INTEGER PRIMARY KEY CHECK (id = 1), schedule TEXT NOT NULL, at INTEGER NOT NULL)",
];

/** How long after a firing that failed the timer stands again. */
const RETRY_MS = 60_000;

/** When a recurrence comes due next. The check shortens it (scripts/schedule-check.ts). */
export const SCHEDULE_CLOCK = {
	next: (cron: string, timeZone: string, after: number): number | null => nextRun(parseCron(cron), timeZone, after),
};

type Spec = Pick<Schedule, "name" | "repository" | "mode" | "title" | "body" | "cron" | "timeZone">;

type Row = {
	id: string;
	created_at: number;
	spec: string;
	enabled: number;
	next_at: number | null;
	runs: number;
	last_item: string | null;
	last_run: string | null;
};

/** A run begun: the schedule's `n`th. */
type Run = { schedule: string; n: number };

const COLUMNS = "id, created_at, spec, enabled, next_at, runs, last_item, last_run";
const bad = (message: string) => new UserError(message, { code: "bad_input" });

function view(row: Row): Schedule {
	return {
		id: row.id,
		...readStored<Spec>(row.spec),
		enabled: row.enabled === 1,
		createdAt: row.created_at,
		nextRunAt: row.next_at,
		lastRun: row.last_run ? (JSON.parse(row.last_run) as ScheduleRun) : null,
	};
}

const list = async (db: RawAccess) =>
	(await db.execute<Row>(`SELECT ${COLUMNS} FROM item_schedule ORDER BY created_at, id`)).map(view);

/** Tells the user's open pages the schedules as they are now (`UserEvents.schedules`), and answers with them. */
async function told(c: ItemsCtx): Promise<Schedule[]> {
	const schedules = await list(c.db);
	c.broadcast("schedules", schedules);
	return schedules;
}

async function rowOf(db: RawAccess, id: unknown): Promise<Row> {
	const [row] =
		typeof id === "string" ? await db.execute<Row>(`SELECT ${COLUMNS} FROM item_schedule WHERE id = ?`, id) : [];
	if (!row) throw new UserError("That schedule does not exist.", { code: "schedule_not_found" });
	return row;
}

/** Whether schedules run here: work items and schedules are both on. */
const running = () => config.items && config.schedules;

function available(): void {
	if (!config.items) throw new UserError("Work items are not available on this platform.", { code: "items_off" });
	if (!config.schedules)
		throw new UserError("Schedules are not available on this platform.", { code: "schedules_off" });
}

// Actions interleave at every await: one schedule change, and one setting of the timer, at a time.
const changes = new WeakMap<object, Promise<unknown>>();
function inOrder<T>(c: ItemsCtx, work: () => Promise<T>): Promise<T> {
	const next = (changes.get(c.vars.items) ?? Promise.resolve()).then(work);
	changes.set(
		c.vars.items,
		next.catch(() => {}),
	);
	return next;
}

// ---------------------------------------------------------------------------------------------
// What a person writes
// ---------------------------------------------------------------------------------------------

function cleanTiming(cron: unknown, timeZone: unknown): Pick<Spec, "cron" | "timeZone"> {
	if (timeZone !== undefined && timeZone !== null && !isTimeZone(timeZone))
		throw bad("Choose a time zone by its name, such as Europe/Berlin.");
	const zone = timeZone ?? "UTC";
	let parsed: Cron;
	try {
		parsed = parseCron(cron);
	} catch (error) {
		if (error instanceof CronProblem) throw bad(error.message);
		throw error;
	}
	if (!atMostHourly(parsed))
		throw bad("A schedule runs at most once an hour. Name one minute, such as 0 9 * * 1 for every Monday at 09:00.");
	if (nextRun(parsed, zone, Date.now()) === null)
		throw bad("That day never comes. Choose a day of the month that the month has.");
	return { cron: (cron as string).trim().split(/\s+/).join(" "), timeZone: zone };
}

/**
 * The repository as the schedule shows it, read from GitHub as a filing on the web reads it. Every run pushes to it,
 * so the account needs write access now: a schedule without it would fail on every run.
 */
async function cleanRepository(c: ItemsCtx, repository: CreateItemInput["repository"]): Promise<Spec["repository"]> {
	const { id, branch } = repository;
	if (branch !== undefined && !isBranchName(branch)) throw bad("Choose a valid base branch.");
	const app = githubApp(),
		connection = c.vars.github;
	if (!app || !connection)
		throw new UserError("Connect GitHub to schedule work on a repository.", { code: "github_not_connected" });
	try {
		const { repository: found, described } = await resolveRepository(app, connection, id, "read");
		const { owner, name } = found;
		if (!described.canPush)
			throw new UserError(
				`A schedule's work is pushed to ${owner}/${name}, and your GitHub account cannot write to it${found.archived ? " while it is archived" : ""}. Choose a repository you can push to, or ask an owner of ${owner} for write access.`,
				{ code: "github_denied" },
			);
		return { id, owner, name, branch: branch ?? null };
	} catch (error) {
		if (error instanceof GithubProblem) throw new UserError(error.message, { code: error.code });
		throw clientError(c.log, error, "The repository could not be checked at GitHub. Try again.");
	}
}

/** A schedule as written, checked. `kept` is the schedule being changed: its repository is not read again unless it changes. */
async function cleanSpec(c: ItemsCtx, raw: unknown, kept?: Spec): Promise<Spec> {
	const given = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<Record<keyof ScheduleInput, unknown>>;
	const input = {
		...(kept && {
			...kept,
			repository: { id: kept.repository.id, ...(kept.repository.branch && { branch: kept.repository.branch }) },
		}),
		...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)),
	} as Partial<Record<keyof ScheduleInput, unknown>>;
	const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
	if (name === "" || name.length > MAX_SCHEDULE_NAME_CHARS)
		throw bad(`Give the schedule a name of at most ${MAX_SCHEDULE_NAME_CHARS} characters.`);
	if (input.mode !== "single" && input.mode !== "orchestrate")
		throw bad("Choose Quick or Plan first for the schedule.");
	if (input.enabled !== undefined && typeof input.enabled !== "boolean")
		throw bad("Say yes or no to running the schedule.");
	// The item's own rules for its title, text, mode and repository: a run files exactly this.
	const item = cleanItemInput({ mode: input.mode, repository: input.repository, title: input.title, body: input.body });
	const repository =
		kept && given.repository === undefined ? kept.repository : await cleanRepository(c, item.repository);
	return {
		name,
		repository,
		mode: item.mode,
		title: item.title,
		body: item.body,
		...cleanTiming(input.cron, input.timeZone),
	};
}

// ---------------------------------------------------------------------------------------------
// The timer
// ---------------------------------------------------------------------------------------------

/**
 * Sets the one timer at the earliest next run. A stored timer is kept only while its time is still to come: one whose
 * time has passed has fired, or was lost with a stopped server, and is set again.
 */
async function arm(c: ItemsCtx): Promise<void> {
	const [earliest] = await c.db.execute<{ at: number | null }>(
		"SELECT min(next_at) AS at FROM item_schedule WHERE enabled = 1",
	);
	const [timer] = await c.db.execute<{ schedule: string; at: number }>(
		"SELECT schedule, at FROM item_schedule_timer WHERE id = 1",
	);
	const at = earliest?.at ?? null;
	// The firing that runs this has consumed its own schedule: there is nothing of it to cancel.
	const cancel = async () => {
		if (timer && timer.schedule !== c.scheduledFire?.id) await c.schedule.cancel(timer.schedule).catch(() => false);
	};
	if (at === null) {
		if (timer) await c.db.execute("DELETE FROM item_schedule_timer");
		return cancel();
	}
	if (timer && timer.at === at && at > Date.now() && timer.schedule !== c.scheduledFire?.id) return;
	const id = await c.schedule.at(at, SCHEDULE_ACTION);
	await c.db.execute("INSERT OR REPLACE INTO item_schedule_timer (id, schedule, at) VALUES (1, ?, ?)", id, at);
	await cancel();
}

/**
 * Begins the run of every schedule that is due: each gets its next time, counted from now, so a schedule whose
 * times passed while nothing ran here runs once and not once for each, and then the timer is set again. Where
 * schedules are off the times move on all the same and nothing runs, so turning them on again needs no visit.
 */
async function beginDue(c: ItemsCtx, now: number): Promise<Run[]> {
	const file = running();
	const due = await c.db.execute<Row>(
		`SELECT ${COLUMNS} FROM item_schedule WHERE enabled = 1 AND next_at <= ? ORDER BY next_at, id`,
		now,
	);
	const runs: Run[] = [];
	if (due.length)
		await c.db.transaction(async tx => {
			for (const row of due) {
				const { cron, timeZone } = readStored<Spec>(row.spec);
				const n = row.runs + Number(file);
				await tx.execute(
					"UPDATE item_schedule SET next_at = ?, runs = ? WHERE id = ?",
					SCHEDULE_CLOCK.next(cron, timeZone, now),
					n,
					row.id,
				);
				if (!file) continue;
				await tx.execute("INSERT INTO item_schedule_run (schedule, n, at, manual) VALUES (?, ?, ?, 0)", row.id, n, now);
				runs.push({ schedule: row.id, n });
			}
		});
	await arm(c);
	return runs;
}

// ---------------------------------------------------------------------------------------------
// A run
// ---------------------------------------------------------------------------------------------

/** What a run comes to: filed through the intake every work source shares, or the reason nothing was. */
async function decide(
	c: ItemsCtx,
	row: Row,
	run: { n: number; at: number; manual: number },
	makeSession: MakeSession,
): Promise<ScheduleRun> {
	const at = Date.now();
	const failed = (reason: string): ScheduleRun => ({ kind: "failed", at, reason: reason.slice(0, MAX_NOTE_CHARS) });
	const { profile } = c.vars;
	if (!profile || !mayUse(profile, config.access)) return failed("This account cannot file work items here.");
	const spec = readStored<Spec>(row.spec);
	const key = `schedule:${row.id}:${run.n}`;
	// A run cut off after its item was made is that item.
	const begun = c.vars.items.created.get(intakeScope(key));
	if (begun && c.vars.items.items.has(begun.id)) return { kind: "filed", at, itemId: begun.id };
	const previous = row.last_item === null ? undefined : c.vars.items.items.get(row.last_item);
	if (previous && !isEnded(previous)) return { kind: "skipped", at, why: "previous_open", itemId: previous.id };
	const resumed = begun && (await existingItem(c, profile.uid, begun.id));
	if (!resumed && (await quotaRefusal(c, begun?.id)) !== null) return { kind: "skipped", at, why: "daily_limit" };
	const { id, branch } = spec.repository;
	const input: CreateItemInput = {
		title: spec.title,
		body: spec.body,
		mode: spec.mode as ItemMode,
		repository: { id, ...(branch !== null && { branch }) },
		start: true,
		idempotencyKey: key,
	};
	try {
		const item = await fileItem(c, profile, input, "schedule", makeSession, {
			schedule: {
				scheduleId: row.id,
				name: spec.name,
				generation: run.n,
				at: run.at,
				...(run.manual === 1 && { manual: true as const }),
			},
		});
		return { kind: "filed", at, itemId: item.id };
	} catch (error) {
		if (!(error instanceof UserError)) c.log.warn({ msg: "A schedule could not file its item", error: String(error) });
		return failed(error instanceof UserError ? error.message : "The item could not be filed.");
	}
}

/**
 * Performs a run that was begun and records what it came to, in the queue every filing of this user goes through:
 * the daily limit and "is the earlier item still open" are read one filing at a time.
 */
function perform(c: ItemsCtx, run: Run, makeSession: MakeSession): Promise<void> {
	return inIntakeQueue(c, async () => {
		const [begun] = await c.db.execute<{ n: number; at: number; manual: number }>(
			"SELECT n, at, manual FROM item_schedule_run WHERE schedule = ? AND n = ?",
			run.schedule,
			run.n,
		);
		const [row] = await c.db.execute<Row>(`SELECT ${COLUMNS} FROM item_schedule WHERE id = ?`, run.schedule);
		// Recorded already, or its schedule was deleted meanwhile.
		if (!begun || !row) return;
		const result = await decide(c, row, begun, makeSession);
		await c.db.transaction(async tx => {
			await tx.execute("DELETE FROM item_schedule_run WHERE schedule = ? AND n = ?", run.schedule, run.n);
			await tx.execute(
				"UPDATE item_schedule SET last_run = ?, last_item = coalesce(?, last_item) WHERE id = ?",
				JSON.stringify(result),
				result.kind === "filed" ? result.itemId : null,
				run.schedule,
			);
		});
		await told(c);
		const what = result.kind === "skipped" ? result.why : result.kind;
		console.log(`[wlp] schedule.run uid=${c.key[0]} schedule=${run.schedule} run=${run.n} result=${what}`);
	});
}

/** Performs runs one after another without holding up the action that began them, keeping the actor awake meanwhile. */
function performAll(c: ItemsCtx, runs: Run[], makeSession: MakeSession): void {
	if (!runs.length) return;
	const all = async () => {
		for (const run of runs)
			await perform(c, run, makeSession).catch(error =>
				c.log.warn({
					msg: "A schedule's run could not be finished. The next wake tries it again.",
					error: String(error),
				}),
			);
	};
	void c.keepAwake(all());
}

/**
 * On wake: the timer is set again where its time has passed or it is missing, and runs a stopped server left
 * unrecorded are finished.
 */
export async function wakeSchedules(c: ItemsCtx, makeSession: MakeSession): Promise<void> {
	const left = await inOrder(c, async () => {
		await arm(c);
		return running() ? c.db.execute<Run>("SELECT schedule, n FROM item_schedule_run ORDER BY at, n") : [];
	});
	performAll(c, left, makeSession);
}

/**
 * Sign-out everywhere with API tokens revoked: a schedule files its owner's own text and starts it, so whoever had a
 * session could have left one behind. Every schedule is paused (its owner resumes the ones they want) and the runs
 * begun and not yet filed are dropped. `pauseSchedulesIn` is the write, made in the same transaction as the
 * revocation; `pauseAllSchedules` makes it again after any change already under way, and takes the timer down.
 */
export async function pauseSchedulesIn(tx: Pick<RawAccess, "execute">): Promise<void> {
	await tx.execute("UPDATE item_schedule SET enabled = 0, next_at = NULL");
	await tx.execute("DELETE FROM item_schedule_run");
}

export function pauseAllSchedules(c: ItemsCtx): Promise<void> {
	return inOrder(c, async () => {
		await pauseSchedulesIn(c.db);
		await arm(c);
		await told(c);
	});
}

// ---------------------------------------------------------------------------------------------
// The actions
// ---------------------------------------------------------------------------------------------

/** A change to one schedule, then the timer set to match. */
function change(c: ItemsCtx, id: string, write: (row: Row) => Promise<void>): Promise<Schedule> {
	requireUser(c);
	available();
	return inOrder(c, async () => {
		await write(await rowOf(c.db, id));
		await arm(c);
		await told(c);
		return view(await rowOf(c.db, id));
	});
}

const setEnabled = (c: ItemsCtx, id: string, enabled: boolean) =>
	change(c, id, async row => {
		if ((row.enabled === 1) === enabled) return;
		const { cron, timeZone } = readStored<Spec>(row.spec);
		await c.db.execute(
			"UPDATE item_schedule SET enabled = ?, next_at = ? WHERE id = ?",
			Number(enabled),
			enabled ? SCHEDULE_CLOCK.next(cron, timeZone, Date.now()) : null,
			id,
		);
	});

export const scheduleActions = {
	/** Reading them also sets a lost timer again: an actor its connections keep awake has no wake to do it. */
	schedules: (c: ItemsCtx): Promise<Schedule[]> => {
		requireUser(c);
		available();
		return inOrder(c, async () => {
			await arm(c);
			return list(c.db);
		});
	},

	createSchedule: (c: ItemsCtx, input: ScheduleInput): Promise<Schedule> => {
		requireUser(c);
		available();
		return inOrder(c, async () => {
			const [{ count }] = await c.db.execute<{ count: number }>("SELECT count(*) AS count FROM item_schedule");
			if (count >= MAX_SCHEDULES)
				throw new UserError(`An account keeps at most ${MAX_SCHEDULES} schedules. Delete one to add another.`, {
					code: "schedule_limit",
				});
			const spec = await cleanSpec(c, input);
			const id = `sch_${randomBytes(8).toString("hex")}`,
				now = Date.now(),
				enabled = input?.enabled !== false;
			await c.db.execute(
				"INSERT INTO item_schedule (id, created_at, spec, enabled, next_at, runs) VALUES (?, ?, ?, ?, ?, 0)",
				id,
				now,
				JSON.stringify(spec),
				Number(enabled),
				enabled ? SCHEDULE_CLOCK.next(spec.cron, spec.timeZone, now) : null,
			);
			await arm(c);
			await told(c);
			return view(await rowOf(c.db, id));
		});
	},

	updateSchedule: async (c: ItemsCtx, id: string, given: Partial<ScheduleInput>): Promise<Schedule> => {
		const changed = await change(c, id, async row => {
			const before = readStored<Spec>(row.spec);
			const spec = await cleanSpec(c, given, before);
			// The same times keep the next run where it is; other times count from now.
			const retimed = spec.cron !== before.cron || spec.timeZone !== before.timeZone;
			await c.db.execute(
				"UPDATE item_schedule SET spec = ?, next_at = ? WHERE id = ?",
				JSON.stringify(spec),
				retimed && row.enabled === 1 ? SCHEDULE_CLOCK.next(spec.cron, spec.timeZone, Date.now()) : row.next_at,
				id,
			);
		});
		return typeof given?.enabled === "boolean" ? setEnabled(c, id, given.enabled) : changed;
	},

	pauseSchedule: (c: ItemsCtx, id: string): Promise<Schedule> => setEnabled(c, id, false),
	resumeSchedule: (c: ItemsCtx, id: string): Promise<Schedule> => setEnabled(c, id, true),

	runScheduleNow: async (c: ItemsCtx, id: string, makeSession: MakeSession): Promise<Schedule> => {
		requireUser(c);
		available();
		const run = await inOrder(c, async () => {
			const row = await rowOf(c.db, id);
			const n = row.runs + 1;
			await c.db.transaction(async tx => {
				await tx.execute("UPDATE item_schedule SET runs = ? WHERE id = ?", n, id);
				await tx.execute(
					"INSERT INTO item_schedule_run (schedule, n, at, manual) VALUES (?, ?, ?, 1)",
					id,
					n,
					Date.now(),
				);
			});
			return { schedule: id, n };
		});
		await perform(c, run, makeSession);
		return view(await rowOf(c.db, id));
	},

	deleteSchedule: (c: ItemsCtx, id: string): Promise<Schedule[]> => {
		requireUser(c);
		available();
		return inOrder(c, async () => {
			await rowOf(c.db, id);
			await c.db.transaction(async tx => {
				await tx.execute("DELETE FROM item_schedule WHERE id = ?", id);
				await tx.execute("DELETE FROM item_schedule_run WHERE schedule = ?", id);
			});
			await arm(c);
			return told(c);
		});
	},

	/**
	 * The timer's firing. Only the stored timer's is taken: one replaced meanwhile leaves the work to its successor.
	 * RivetKit has spent the schedule by the time this runs, so a firing that fails sets a timer for another try.
	 */
	internalScheduleTick: async (c: ItemsCtx, makeSession: MakeSession): Promise<void> => {
		const fire = c.scheduledFire;
		if (!fire) throw new UserError("This action is internal.", { code: "forbidden" });
		let superseded = false;
		const due = await inOrder(c, async () => {
			const [timer] = await c.db.execute<{ schedule: string }>("SELECT schedule FROM item_schedule_timer WHERE id = 1");
			superseded = timer?.schedule !== fire.id;
			if (superseded) return [];
			try {
				return await beginDue(c, Date.now());
			} catch (error) {
				const at = Date.now() + RETRY_MS;
				const id = await c.schedule.at(at, SCHEDULE_ACTION);
				await c.db.execute("INSERT OR REPLACE INTO item_schedule_timer (id, schedule, at) VALUES (1, ?, ?)", id, at);
				throw error;
			}
		});
		console.log(
			`[wlp] schedule.fired action=${SCHEDULE_ACTION} uid=${c.key[0]} due=${due.length} late_ms=${fire.firedAt - fire.scheduledAt}${superseded ? " superseded" : ""}`,
		);
		performAll(c, due, makeSession);
	},
};
