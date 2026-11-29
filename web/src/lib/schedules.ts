/**
 * Schedules in words: a recurrence's five cron fields read back as a sentence ("Every Monday at 09:00"), the next
 * time it runs in its own time zone, and what its latest run came to. The recurrence is read by the server's own
 * parser (server/src/schedules/cron.ts), so the preview refuses what the server refuses, in the same words.
 */
import type { ScheduleRun } from "@contract";
import {
	atMostHourly,
	type Cron,
	CronProblem,
	isTimeZone,
	nextRun,
	parseCron,
} from "../../../server/src/schedules/cron.js";

/** Ready-made recurrences for the form: each fills the cron field. */
export const CRON_PRESETS: ReadonlyArray<{ label: string; cron: string }> = [
	{ label: "Hourly", cron: "0 * * * *" },
	{ label: "Daily", cron: "0 9 * * *" },
	{ label: "Weekdays", cron: "0 9 * * 1-5" },
	{ label: "Weekly", cron: "0 9 * * 1" },
	{ label: "Monthly", cron: "0 9 1 * *" },
];

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

const pad = (n: number) => String(n).padStart(2, "0");

/** "a", "a and b", "a, b and c". */
function listed(words: string[]): string {
	if (words.length < 2) return words.join("");
	return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function ordinalDay(n: number): string {
	const tens = n % 100;
	const suffix = tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
	return `${n}${suffix}`;
}

const sorted = (values: Iterable<number>) => [...values].sort((a, b) => a - b);

/** Whether `values` is every whole number from `from` to `to`. */
const isRun = (values: number[], from: number, to: number) =>
	values.length === to - from + 1 && values.every((value, index) => value === from + index);

function whichDays(cron: Cron): string {
	const weekdays = sorted(cron.weekdays);
	const days = sorted(cron.days);
	const weekdayWords = () => {
		if (isRun(weekdays, 1, 5)) return "every weekday";
		if (weekdays.length === 2 && weekdays[0] === 0 && weekdays[1] === 6) return "every Saturday and Sunday";
		return `every ${listed(weekdays.map(day => DAY_NAMES[day]!))}`;
	};
	const dayWords = () => `on the ${listed(days.map(ordinalDay))}`;
	// A field written from `*` (`*/2` too) narrows the other: a day must match both. Otherwise either runs.
	if (!cron.anyDay && !cron.anyWeekday) return `${dayWords()}, and ${weekdayWords()}`;
	const parts = [...(days.length < 31 ? [dayWords()] : []), ...(weekdays.length < 7 ? [weekdayWords()] : [])];
	return parts.length ? parts.join(" that is also ") : "every day";
}

function whichMonths(cron: Cron): string {
	if (cron.months.size === 12) return "";
	return ` in ${listed(sorted(cron.months).map(month => MONTH_NAMES[month - 1]!))}`;
}

function whichTimes(cron: Cron): string {
	const minute = cron.minutes[0] ?? 0;
	const hours = cron.hours;
	if (hours.length === 24) return minute === 0 ? "every hour, on the hour" : `every hour at :${pad(minute)}`;
	if (hours.length <= 4) return `at ${listed(hours.map(hour => `${pad(hour)}:${pad(minute)}`))}`;
	const first = hours[0]!,
		last = hours[hours.length - 1]!;
	if (isRun(hours, first, last)) return `every hour at :${pad(minute)} from ${pad(first)}:00 to ${pad(last)}:59`;
	return `at :${pad(minute)} past ${hours.length} hours (${hours.map(pad).join(", ")})`;
}

/** The recurrence as a sentence, such as "Every Monday at 09:00" or "Every day, every hour at :15". */
export function describeCron(cron: Cron): string {
	const days = whichDays(cron) + whichMonths(cron);
	const times = whichTimes(cron);
	const sentence = times.startsWith("every hour") ? `${days}, ${times}` : `${days} ${times}`;
	return sentence[0]!.toUpperCase() + sentence.slice(1);
}

/** A time as a schedule shows it, in the schedule's time zone: "Mon 1 Dec 09:00". */
export function zonedTime(at: number, timeZone: string): string {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-GB", {
			timeZone,
			weekday: "short",
			day: "numeric",
			month: "short",
			hour: "2-digit",
			minute: "2-digit",
			hourCycle: "h23",
		})
			.formatToParts(at)
			.map(part => [part.type, part.value]),
	);
	return `${parts.weekday} ${parts.day} ${parts.month} ${parts.hour}:${parts.minute}`;
}

export type CronPreview =
	| { ok: true; words: string; next: number | null; sentence: string }
	| { ok: false; problem: string };

/**
 * What the form says under the recurrence: "Every Monday at 09:00 Europe/London; next run Mon 1 Dec 09:00", or why
 * the server would refuse it, in its words.
 */
export function cronPreview(text: string, timeZone: string, now: number): CronPreview {
	if (!isTimeZone(timeZone)) return { ok: false, problem: "Choose a time zone by its name, such as Europe/Berlin." };
	let cron: Cron;
	try {
		cron = parseCron(text);
	} catch (error) {
		if (error instanceof CronProblem) return { ok: false, problem: error.message };
		throw error;
	}
	if (!atMostHourly(cron))
		return {
			ok: false,
			problem: "A schedule runs at most once an hour. Name one minute, such as 0 9 * * 1 for every Monday at 09:00.",
		};
	const next = nextRun(cron, timeZone, now);
	if (next === null)
		return { ok: false, problem: "That day never comes. Choose a day of the month that the month has." };
	const words = describeCron(cron);
	return { ok: true, words, next, sentence: `${words} ${timeZone}; next run ${zonedTime(next, timeZone)}` };
}

/** The recurrence of a saved schedule in words, or its five fields where they cannot be read. */
export function scheduleWords(cron: string): string {
	try {
		return describeCron(parseCron(cron));
	} catch {
		return cron;
	}
}

/** The IANA time zones this browser knows, for the form's choice; the given one first where it is missing. */
export function timeZones(keep: string): string[] {
	const known: string[] =
		typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["UTC", "Europe/London"];
	const all = known.includes("UTC") ? known : ["UTC", ...known];
	return all.includes(keep) ? all : [keep, ...all];
}

/** This browser's time zone, the form's starting choice; UTC where it cannot tell. */
export function browserTimeZone(): string {
	try {
		const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		return zone && isTimeZone(zone) ? zone : "UTC";
	} catch {
		return "UTC";
	}
}

/** What a schedule's latest run came to, in words, and the tone it is shown in. */
export function runWords(run: ScheduleRun): { words: string; tone: "good" | "warn" | "bad"; itemId: string | null } {
	switch (run.kind) {
		case "filed":
			return { words: "Filed a work item", tone: "good", itemId: run.itemId };
		case "skipped":
			return run.why === "previous_open"
				? { words: "Skipped: the item it filed before is still open", tone: "warn", itemId: run.itemId }
				: { words: "Skipped: today's limit on filed items was reached", tone: "warn", itemId: null };
		case "failed":
			return { words: `Failed: ${run.reason}`, tone: "bad", itemId: null };
	}
}
