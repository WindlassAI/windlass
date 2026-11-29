/** Schedules: a work item filed on a timer, such as "every Monday 09:00, update dependencies in acme/web". */

import type { GithubId } from "./github.js";
import type { ItemMode } from "./items.js";

/** How many schedules an account keeps. */
export const MAX_SCHEDULES = 20;
export const MAX_SCHEDULE_NAME_CHARS = 80;

/** What a schedule's latest run came to, and when it ran. */
export type ScheduleRun =
	| { kind: "filed"; at: number; itemId: string }
	/** Nothing was filed: the item of an earlier run (`itemId`) is still open. */
	| { kind: "skipped"; at: number; why: "previous_open"; itemId: string }
	/** Nothing was filed: the account reached its daily limit on filed items, which schedules share with every work source. */
	| { kind: "skipped"; at: number; why: "daily_limit" }
	/** Nothing was filed, and `reason` says why in words for its owner. */
	| { kind: "failed"; at: number; reason: string };

export interface ScheduleInput {
	/** At most MAX_SCHEDULE_NAME_CHARS. */
	name: string;
	/** As `CreateItemInput.repository`. Without a branch, each run takes the repository's default branch. */
	repository: { id: GithubId; branch?: string };
	/** "single" is Quick, "orchestrate" Plan first. */
	mode: ItemMode;
	/** The item's title and what is to be done: the owner's own text, as on an item filed on the web. */
	title: string;
	body: string;
	/** Five cron fields (schedules/cron.ts), naming one minute: a schedule runs at most once an hour. */
	cron: string;
	/** The IANA time zone the fields are read in. Left out: UTC. */
	timeZone?: string;
	/** Left out: true. */
	enabled?: boolean;
}

export interface Schedule {
	id: string;
	name: string;
	/** `branch` null: the repository's default branch at each run. */
	repository: { id: GithubId; owner: string; name: string; branch: string | null };
	mode: ItemMode;
	title: string;
	body: string;
	cron: string;
	timeZone: string;
	/** False while paused. */
	enabled: boolean;
	createdAt: number;
	/** When it runs next; null while paused. */
	nextRunAt: number | null;
	lastRun: ScheduleRun | null;
}

/** The user actor's schedule actions. Each refuses with `schedules_off` where the deployment has none (WLP_SCHEDULES). */
export interface ScheduleActions {
	/** Oldest first. */
	schedules(): Promise<Schedule[]>;
	/** Refused with `schedule_limit` at MAX_SCHEDULES. */
	createSchedule(input: ScheduleInput): Promise<Schedule>;
	/** Fields left out stay as they are. A changed recurrence or time zone sets the next run anew. */
	updateSchedule(id: string, change: Partial<ScheduleInput>): Promise<Schedule>;
	pauseSchedule(id: string): Promise<Schedule>;
	/** The next run is the first one due from now: runs missed while paused are not made up. */
	resumeSchedule(id: string): Promise<Schedule>;
	/** Files now what the next run would, by the same rules, and leaves the next run where it is. */
	runScheduleNow(id: string): Promise<Schedule>;
	deleteSchedule(id: string): Promise<Schedule[]>;
}
