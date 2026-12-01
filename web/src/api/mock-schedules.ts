/**
 * The mock's schedules (`ScheduleActions`, server/src/actors/user-schedules.ts): kept per account in memory, refused
 * in the server's words, each change sent to the account's open feeds as `onSchedules`. "Run now" files a real mock
 * item through the items mock, and skips while the item it filed before is still open, as the server does. Nothing
 * runs on a timer here: the next run is only shown.
 */
import {
	type AuthResult,
	type CreateItemInput,
	type GithubId,
	type ItemState,
	type ItemSummary,
	MAX_SCHEDULE_NAME_CHARS,
	MAX_SCHEDULES,
	type Schedule,
	type ScheduleActions,
	type ScheduleInput,
	type ScheduleRun,
} from "@contract";
import { atMostHourly, isTimeZone, nextRun, parseCron, CronProblem } from "../../../server/src/schedules/cron.js";
import { PlatformError, type UserFeed } from "./client";
import type { MockItemsState } from "./mock-items";

const HOUR = 3_600_000;
const ENDED: readonly ItemState[] = ["done", "failed", "cancelled"];

export interface MockSchedulesDeps {
	/** False plays a deployment without WLP_SCHEDULES: every action refuses with `schedules_off`. */
	enabled: boolean;
	state: MockItemsState;
	now(): number;
	latency(ms: number): Promise<void>;
	feeds(auth: AuthResult): Set<UserFeed>;
	/** A GitHub repository of the account's connection, by id; null when there is no connection or no such one. */
	repository(auth: AuthResult, id: GithubId): { owner: string; name: string; canPush: boolean } | null;
	/** The id of a seeded item, by its number in the items mock's seeds. */
	seededItem(n: number): string;
	/** Files and starts an item, as `createItem` does. */
	fileItem(auth: AuthResult, input: CreateItemInput): Promise<ItemSummary>;
	/** Where an item is; null when it is not the account's. */
	itemState(auth: AuthResult, id: string): Promise<ItemState | null>;
}

const refuse = (message: string, reason = "bad_input") => new PlatformError("user", message, { reason });

function seed(deps: MockSchedulesDeps, at: number): Schedule[] {
	if (!["all", "few", "features", "full", "many"].includes(deps.state)) return [];
	const next = (cron: string, zone: string) => nextRun(parseCron(cron), zone, at);
	const seeded: Schedule[] = [
		{
			id: "sch_weekly_deps",
			name: "Weekly dependency update",
			repository: { id: 7101, owner: "acme", name: "harbor", branch: null },
			mode: "single",
			title: "Update the release script's dependencies",
			body: "Update the release script's dependencies to their latest compatible versions and note any that cannot move.",
			cron: "0 9 * * 1",
			timeZone: "Europe/London",
			enabled: true,
			createdAt: at - 40 * 24 * HOUR,
			nextRunAt: next("0 9 * * 1", "Europe/London"),
			lastRun: { kind: "filed", at: at - 6 * 60_000, itemId: deps.seededItem(206) },
		},
		{
			id: "sch_nightly_shards",
			name: "Nightly flaky-test sweep",
			repository: { id: 7102, owner: "ada", name: "tide-tables", branch: null },
			mode: "orchestrate",
			title: "Find and fix this week's flaky tests",
			body: "Read the last night's CI runs, find the tests that failed and then passed on retry, and fix the cause of each.",
			cron: "30 2 * * *",
			timeZone: "UTC",
			enabled: true,
			createdAt: at - 12 * 24 * HOUR,
			nextRunAt: next("30 2 * * *", "UTC"),
			lastRun: { kind: "skipped", at: at - 7 * HOUR, why: "previous_open", itemId: deps.seededItem(20) },
		},
		{
			id: "sch_docs_links",
			name: "Monthly docs link check",
			repository: { id: 7103, owner: "acme", name: "lighthouse-docs", branch: "next" },
			mode: "single",
			title: "Fix the docs' broken links",
			body: "Check every link in the docs, fix the ones that moved, and remove the ones that are gone.",
			cron: "0 8 1 * *",
			timeZone: "America/New_York",
			enabled: false,
			createdAt: at - 70 * 24 * HOUR,
			nextRunAt: null,
			lastRun: {
				kind: "failed",
				at: at - 28 * 24 * HOUR,
				reason: "The branch next is not in acme/lighthouse-docs any more. Choose another base branch.",
			},
		},
	];
	if (deps.state !== "full") return seeded;
	const more = Array.from(
		{ length: MAX_SCHEDULES - seeded.length },
		(_, index): Schedule => ({
			...seeded[0]!,
			id: `sch_more_${index}`,
			name: `Weekly chore ${index + 1}`,
			cron: `${index} 10 * * 2`,
			nextRunAt: next(`${index} 10 * * 2`, "Europe/London"),
			lastRun: null,
		}),
	);
	return [...seeded, ...more];
}

/** The recurrence and time zone, refused as server/src/actors/user-schedules.ts refuses them. */
function cleanTiming(cron: unknown, timeZone: unknown, now: number): { cron: string; timeZone: string } {
	if (timeZone !== undefined && timeZone !== null && !isTimeZone(timeZone))
		throw refuse("Choose a time zone by its name, such as Europe/Berlin.");
	const zone = (timeZone as string | undefined) ?? "UTC";
	let parsed;
	try {
		parsed = parseCron(cron);
	} catch (error) {
		if (error instanceof CronProblem) throw refuse(error.message);
		throw error;
	}
	if (!atMostHourly(parsed))
		throw refuse("A schedule runs at most once an hour. Name one minute, such as 0 9 * * 1 for every Monday at 09:00.");
	if (nextRun(parsed, zone, now) === null)
		throw refuse("That day never comes. Choose a day of the month that the month has.");
	return { cron: (cron as string).trim().split(/\s+/).join(" "), timeZone: zone };
}

export function createMockSchedules(deps: MockSchedulesDeps) {
	const kept = new Map<string, Schedule[]>();
	let made = 0;

	const listOf = (auth: AuthResult): Schedule[] => {
		let found = kept.get(auth.profile.uid);
		if (!found) {
			found = seed(deps, deps.now());
			kept.set(auth.profile.uid, found);
		}
		return found;
	};
	const tell = (auth: AuthResult): Schedule[] => {
		const list = structuredClone(listOf(auth));
		for (const feed of deps.feeds(auth)) feed.onSchedules?.(structuredClone(list));
		return list;
	};
	const ready = async (auth: AuthResult, ms: number) => {
		await deps.latency(ms);
		if (!deps.enabled) throw refuse("Schedules are not available on this platform.", "schedules_off");
		return listOf(auth);
	};
	const find = (list: Schedule[], id: string) => {
		const found = list.find(one => one.id === id);
		if (!found) throw refuse("That schedule does not exist.", "schedule_not_found");
		return found;
	};

	function clean(
		auth: AuthResult,
		given: Partial<ScheduleInput>,
		before?: Schedule,
	): Omit<Schedule, "id" | "createdAt" | "nextRunAt" | "lastRun" | "enabled"> {
		const input = {
			...(before && {
				name: before.name,
				mode: before.mode,
				title: before.title,
				body: before.body,
				cron: before.cron,
				timeZone: before.timeZone,
			}),
			...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)),
		} as Partial<ScheduleInput>;
		const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
		if (name === "" || name.length > MAX_SCHEDULE_NAME_CHARS)
			throw refuse(`Give the schedule a name of at most ${MAX_SCHEDULE_NAME_CHARS} characters.`);
		if (input.mode !== "single" && input.mode !== "orchestrate")
			throw refuse("Choose Quick or Plan first for the schedule.");
		const title = (input.title ?? "").replace(/\s+/g, " ").trim();
		if (title === "") throw refuse("Give the item a title of at most 120 characters.");
		const body = (input.body ?? "").trim();
		if (body === "") throw refuse("Say what the item is to do.");
		let repository = before?.repository;
		if (given.repository !== undefined || !repository) {
			const asked = given.repository;
			const found = asked ? deps.repository(auth, asked.id) : null;
			if (!asked || !found) throw refuse("Choose one of your repositories.");
			if (!found.canPush)
				throw refuse(
					`A schedule's work is pushed to ${found.owner}/${found.name}, and your GitHub account cannot write to it. Choose a repository you can push to, or ask an owner of ${found.owner} for write access.`,
					"github_denied",
				);
			repository = { id: asked.id, owner: found.owner, name: found.name, branch: asked.branch ?? null };
		}
		return { name, repository, mode: input.mode, title, body, ...cleanTiming(input.cron, input.timeZone, deps.now()) };
	}

	/** What a run comes to: the earlier item still open, or a new item filed and started. */
	async function run(auth: AuthResult, schedule: Schedule): Promise<ScheduleRun> {
		const at = deps.now();
		const last = schedule.lastRun;
		const previous = last && "itemId" in last ? last.itemId : null;
		if (previous) {
			const state = await deps.itemState(auth, previous);
			if (state !== null && !ENDED.includes(state))
				return { kind: "skipped", at, why: "previous_open", itemId: previous };
		}
		try {
			const item = await deps.fileItem(auth, {
				title: schedule.title,
				body: schedule.body,
				mode: schedule.mode,
				repository: {
					id: schedule.repository.id,
					...(schedule.repository.branch !== null && { branch: schedule.repository.branch }),
				},
				start: true,
				idempotencyKey: `schedule:${schedule.id}:${++made}`,
			});
			return { kind: "filed", at, itemId: item.id };
		} catch (error) {
			return { kind: "failed", at, reason: error instanceof Error ? error.message : "The item could not be filed." };
		}
	}

	function calls(auth: AuthResult): ScheduleActions {
		return {
			async schedules() {
				await ready(auth, 200);
				return structuredClone(listOf(auth));
			},
			async createSchedule(input) {
				const list = await ready(auth, 360);
				if (list.length >= MAX_SCHEDULES)
					throw refuse(
						`An account keeps at most ${MAX_SCHEDULES} schedules. Delete one to add another.`,
						"schedule_limit",
					);
				const spec = clean(auth, input ?? {});
				const now = deps.now();
				const enabled = input?.enabled !== false;
				const schedule: Schedule = {
					id: `sch_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
					...spec,
					enabled,
					createdAt: now,
					nextRunAt: enabled ? nextRun(parseCron(spec.cron), spec.timeZone, now) : null,
					lastRun: null,
				};
				list.push(schedule);
				tell(auth);
				return structuredClone(schedule);
			},
			async updateSchedule(id, change) {
				const list = await ready(auth, 320);
				const before = find(list, id);
				const spec = clean(auth, change ?? {}, before);
				const retimed = spec.cron !== before.cron || spec.timeZone !== before.timeZone;
				Object.assign(before, spec);
				if (typeof change?.enabled === "boolean") before.enabled = change.enabled;
				if (!before.enabled) before.nextRunAt = null;
				else if (retimed || before.nextRunAt === null)
					before.nextRunAt = nextRun(parseCron(before.cron), before.timeZone, deps.now());
				tell(auth);
				return structuredClone(before);
			},
			async pauseSchedule(id) {
				const schedule = find(await ready(auth, 220), id);
				schedule.enabled = false;
				schedule.nextRunAt = null;
				tell(auth);
				return structuredClone(schedule);
			},
			async resumeSchedule(id) {
				const schedule = find(await ready(auth, 220), id);
				if (!schedule.enabled) {
					schedule.enabled = true;
					schedule.nextRunAt = nextRun(parseCron(schedule.cron), schedule.timeZone, deps.now());
				}
				tell(auth);
				return structuredClone(schedule);
			},
			async runScheduleNow(id) {
				const schedule = find(await ready(auth, 260), id);
				schedule.lastRun = await run(auth, schedule);
				tell(auth);
				return structuredClone(schedule);
			},
			async deleteSchedule(id) {
				const list = await ready(auth, 260);
				find(list, id);
				kept.set(
					auth.profile.uid,
					list.filter(one => one.id !== id),
				);
				return tell(auth);
			},
		};
	}

	return {
		calls,
		/** Sign-out everywhere with API tokens revoked: every schedule is paused. */
		pauseAll(auth: AuthResult) {
			for (const schedule of listOf(auth)) {
				schedule.enabled = false;
				schedule.nextRunAt = null;
			}
			tell(auth);
		},
	};
}
