/**
 * The recurrence of a schedule: five cron fields (minute, hour, day of month, month, day of week) read as wall-clock
 * times in an IANA time zone.
 *
 * A field takes `*`, a number, a range (`1-5`), a list (`1,15`) and a step after a slash (`8-18/2`; `5/15` is from 5
 * on; a step after `*` counts from the field's first value). Months and days of the week also take their English
 * names (`jan`, `mon`); 0 and 7 are both Sunday. When both day fields are restricted a day matching either runs, as
 * cron has always had it.
 *
 * Pure and browser-safe: `Intl` supplies the time zones.
 */

/** A recurrence a person wrote that cannot be read; its message says what to change. */
export class CronProblem extends Error {}

export interface Cron {
	minutes: number[];
	hours: number[];
	days: Set<number>;
	months: Set<number>;
	weekdays: Set<number>;
	/** Whether a day field began with `*`: then a day must match both fields, otherwise either. */
	anyDay: boolean;
	anyWeekday: boolean;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const EXAMPLE = "such as 0 9 * * 1 for every Monday at 09:00";

interface Field {
	what: string;
	min: number;
	max: number;
	/** Names for its values, the first being `min`. */
	names?: readonly string[];
}

const FIELDS: Field[] = [
	{ what: "minute", min: 0, max: 59 },
	{ what: "hour", min: 0, max: 23 },
	{ what: "day of the month", min: 1, max: 31 },
	{ what: "month", min: 1, max: 12, names: MONTHS },
	{ what: "day of the week", min: 0, max: 7, names: WEEKDAYS },
];

function values(text: string, field: Field): number[] {
	const { what, min, max, names } = field;
	const bad = () =>
		new CronProblem(
			`The ${what} “${text}” cannot be read. Use ${min} to ${max}${names ? ` or a name like ${names[1]}` : ""}, with * for every one.`,
		);
	const value = (word: string | undefined) => {
		if (word === undefined) throw bad();
		const named = names?.indexOf(word.toLowerCase()) ?? -1;
		if (named >= 0) return named + min;
		if (!/^\d{1,2}$/.test(word)) throw bad();
		const number = Number(word);
		if (number < min || number > max) throw bad();
		return number;
	};
	const found = new Set<number>();
	for (const part of text.split(",")) {
		const [range, stepText, more] = part.split("/");
		if (more !== undefined || (stepText !== undefined && !/^\d{1,2}$/.test(stepText))) throw bad();
		const step = stepText === undefined ? 1 : Number(stepText);
		if (step < 1) throw bad();
		let from = min,
			to = max;
		if (range !== "*") {
			const [first, last, extra] = range!.split("-");
			if (extra !== undefined) throw bad();
			from = value(first);
			// "5/15" is every 15th from 5 on; "5" alone is 5.
			to = last !== undefined ? value(last) : stepText === undefined ? from : max;
			if (from > to) throw bad();
		}
		for (let v = from; v <= to; v += step) found.add(v);
	}
	return [...found].sort((a, b) => a - b);
}

export function parseCron(text: unknown): Cron {
	const fields = typeof text === "string" ? text.trim().split(/\s+/) : [];
	if (fields.length !== 5 || fields[0] === "")
		throw new CronProblem(
			`Give the time as five fields: minute, hour, day of the month, month and day of the week, ${EXAMPLE}.`,
		);
	const [minutes, hours, days, months, weekdays] = fields.map((field, index) => values(field, FIELDS[index]!));
	return {
		minutes: minutes!,
		hours: hours!,
		days: new Set(days),
		months: new Set(months),
		weekdays: new Set(weekdays!.map(day => day % 7)),
		anyDay: fields[2]!.startsWith("*"),
		anyWeekday: fields[4]!.startsWith("*"),
	};
}

/** Whether it runs at most once an hour: it names one minute. Two minutes of the same hour are always closer. */
export const atMostHourly = (cron: Cron) => cron.minutes.length === 1;

const MINUTE = 60_000,
	HOUR = 60 * MINUTE,
	DAY = 24 * HOUR;
/** How far ahead a next time is looked for: past the eight years between two 29ths of February around 2100. */
const SEARCH_DAYS = 366 * 8 + 2;

const formats = new Map<string, Intl.DateTimeFormat>();

function zoneFormat(timeZone: string): Intl.DateTimeFormat {
	let format = formats.get(timeZone);
	if (!format) {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		formats.set(timeZone, format);
	}
	return format;
}

export function isTimeZone(timeZone: unknown): timeZone is string {
	if (typeof timeZone !== "string" || timeZone === "" || timeZone.length > 64) return false;
	try {
		zoneFormat(timeZone);
		return true;
	} catch {
		return false;
	}
}

/** What the clock in `timeZone` reads at `at`, as the UTC time that reads the same. */
function wallClock(at: number, timeZone: string): number {
	const read: Record<string, number> = {};
	for (const { type, value } of zoneFormat(timeZone).formatToParts(at)) read[type] = Number(value);
	return Date.UTC(read.year!, read.month! - 1, read.day, read.hour, read.minute, read.second);
}

const offsetAt = (at: number, timeZone: string) => wallClock(at, timeZone) - Math.floor(at / 1000) * 1000;

/**
 * When the clock in `timeZone` reads `wall` (a UTC time that reads the same). Where the clocks go back and read it
 * twice, the first time. Where they go forward and never read it, as much later as they jumped: 02:30 runs at 03:30.
 */
function instantOf(wall: number, timeZone: string): number {
	// A day either side is past any change of the clocks that could bear on this time.
	const before = offsetAt(wall - DAY, timeZone),
		after = offsetAt(wall + DAY, timeZone);
	if (before === after) return wall - before;
	const read = [before, after].map(offset => wall - offset).filter(at => wallClock(at, timeZone) === wall);
	return read.length ? Math.min(...read) : wall - Math.min(before, after);
}

function runsOn(cron: Cron, day: Date): boolean {
	if (!cron.months.has(day.getUTCMonth() + 1)) return false;
	const date = cron.days.has(day.getUTCDate()),
		weekday = cron.weekdays.has(day.getUTCDay());
	return cron.anyDay || cron.anyWeekday ? date && weekday : date || weekday;
}

/** The first time after `after` the recurrence comes due in `timeZone`; null when it never does (the 31st of February). */
export function nextRun(cron: Cron, timeZone: string, after: number): number | null {
	// The days of the zone's calendar, each as its midnight in UTC, from the day `after` falls on.
	let day = Math.floor(wallClock(after, timeZone) / DAY) * DAY;
	for (let searched = 0; searched < SEARCH_DAYS; searched++, day += DAY) {
		if (!runsOn(cron, new Date(day))) continue;
		// Every time of the day, not the first past `after`: where the clocks go forward a later time can come first.
		let first: number | null = null;
		for (const hour of cron.hours)
			for (const minute of cron.minutes) {
				const at = instantOf(day + hour * HOUR + minute * MINUTE, timeZone);
				if (at > after && (first === null || at < first)) first = at;
			}
		if (first !== null) return first;
	}
	return null;
}
