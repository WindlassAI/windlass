/** Run from server with npx tsx --test src/schedules/cron.test.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { atMostHourly, CronProblem, isTimeZone, nextRun, parseCron } from "./cron.js";

const at = (iso: string) => Date.parse(iso);
const iso = (time: number | null) => (time === null ? null : new Date(time).toISOString());
/** The next `count` times of `cron` in `zone` after `from`. */
function runs(cron: string, zone: string, from: string, count: number): Array<string | null> {
	const parsed = parseCron(cron);
	const found: Array<string | null> = [];
	let after = at(from);
	for (let i = 0; i < count; i++) {
		const next = nextRun(parsed, zone, after);
		found.push(iso(next));
		if (next === null) break;
		after = next;
	}
	return found;
}

test("a field takes every value, numbers, ranges, lists and steps", () => {
	const cron = parseCron("*/15 8-18/5 1,15 * *");
	assert.deepEqual(cron.minutes, [0, 15, 30, 45]);
	assert.deepEqual(cron.hours, [8, 13, 18]);
	assert.deepEqual([...cron.days], [1, 15]);
	assert.equal(cron.months.size, 12);
	assert.equal(cron.weekdays.size, 7);
	assert.deepEqual(parseCron("5/20 0 * * *").minutes, [5, 25, 45]);
	assert.deepEqual(parseCron("7,3,3,5-6 0 * * *").minutes, [3, 5, 6, 7]);
	assert.deepEqual(parseCron("  0   9  *  *  1 ").hours, [9]);
});

test("months and days of the week take names, and 7 is Sunday", () => {
	assert.deepEqual([...parseCron("0 0 * jan,MAR-may *").months], [1, 3, 4, 5]);
	assert.deepEqual([...parseCron("0 0 * * Mon-Fri").weekdays], [1, 2, 3, 4, 5]);
	assert.deepEqual([...parseCron("0 0 * * 7").weekdays], [0]);
	assert.deepEqual([...parseCron("0 0 * * 5-7").weekdays].sort(), [0, 5, 6]);
	assert.deepEqual([...parseCron("0 0 * * sun,sat").weekdays].sort(), [0, 6]);
});

test("what cannot be read is refused, saying which field", () => {
	const refused = (text: unknown, words: RegExp) =>
		assert.throws(
			() => parseCron(text),
			(error: unknown) => error instanceof CronProblem && words.test(error.message),
			String(text),
		);
	for (const text of ["", "0 9 * *", "0 9 * * 1 2026", "@daily", undefined, 5]) refused(text, /five fields/);
	refused("60 9 * * 1", /minute “60”/);
	refused("0 24 * * 1", /hour “24”/);
	refused("0 9 0 * *", /day of the month “0”/);
	refused("0 9 * 13 *", /month “13”/);
	refused("0 9 * * 8", /day of the week “8”/);
	refused("0 9 * * mon-", /day of the week/);
	refused("0 9 * janu *", /month “janu”/);
	refused("0 9 * * fri-mon", /day of the week “fri-mon”/);
	for (const minute of ["5-1", "1,,2", "*/0", "*/x", "1/2/3", "1-2-3", "-1", "1.5", "0x1", "*5"])
		refused(`${minute} 9 * * 1`, /minute/);
	// Names belong to their own field.
	refused("mon 9 * * 1", /minute “mon”/);
	refused("0 9 * mon *", /month “mon”/);
});

test("a recurrence that names one minute runs at most once an hour", () => {
	for (const cron of ["0 * * * *", "30 9 * * 1", "59 0-23 * * *", "5 */2 1 jan *"])
		assert.ok(atMostHourly(parseCron(cron)));
	for (const cron of ["*/30 * * * *", "0,1 9 * * 1", "* * * * *", "10-11 9 * * *"])
		assert.ok(!atMostHourly(parseCron(cron)), cron);
});

test("the next time is strictly after, in UTC", () => {
	assert.deepEqual(runs("0 9 * * 1", "UTC", "2026-11-29T12:00:00Z", 3), [
		"2026-11-30T09:00:00.000Z",
		"2026-12-07T09:00:00.000Z",
		"2026-12-14T09:00:00.000Z",
	]);
	// At the very minute it is due, the next one is the one after.
	assert.equal(iso(nextRun(parseCron("0 9 * * 1"), "UTC", at("2026-11-30T09:00:00Z"))), "2026-12-07T09:00:00.000Z");
	assert.equal(iso(nextRun(parseCron("0 9 * * 1"), "UTC", at("2026-11-30T08:59:59.999Z"))), "2026-11-30T09:00:00.000Z");
	assert.deepEqual(runs("30 */6 * * *", "UTC", "2026-12-31T13:00:00Z", 3), [
		"2026-12-31T18:30:00.000Z",
		"2027-01-01T00:30:00.000Z",
		"2027-01-01T06:30:00.000Z",
	]);
});

test("days of the month, months and the end of a month", () => {
	assert.deepEqual(runs("0 0 31 * *", "UTC", "2026-01-31T00:00:00Z", 3), [
		"2026-03-31T00:00:00.000Z",
		"2026-05-31T00:00:00.000Z",
		"2026-07-31T00:00:00.000Z",
	]);
	assert.deepEqual(runs("15 6 1 jan,jul *", "UTC", "2026-11-29T00:00:00Z", 2), [
		"2027-01-01T06:15:00.000Z",
		"2027-07-01T06:15:00.000Z",
	]);
	// The 29th of February, across a year that is not a leap year, and across 2100, which is not one either.
	assert.deepEqual(runs("0 12 29 2 *", "UTC", "2026-11-29T00:00:00Z", 2), [
		"2028-02-29T12:00:00.000Z",
		"2032-02-29T12:00:00.000Z",
	]);
	assert.equal(iso(nextRun(parseCron("0 12 29 2 *"), "UTC", at("2096-03-01T00:00:00Z"))), "2104-02-29T12:00:00.000Z");
	assert.equal(nextRun(parseCron("0 0 31 2 *"), "UTC", at("2026-11-29T00:00:00Z")), null);
	assert.equal(nextRun(parseCron("0 0 31 4,6,9,11 *"), "UTC", at("2026-11-29T00:00:00Z")), null);
});

test("both day fields restricted run on a day matching either; a starred one must match both", () => {
	// The 13th, and every Friday.
	assert.deepEqual(runs("0 0 13 * fri", "UTC", "2026-11-01T00:00:00Z", 4), [
		"2026-11-06T00:00:00.000Z",
		"2026-11-13T00:00:00.000Z",
		"2026-11-20T00:00:00.000Z",
		"2026-11-27T00:00:00.000Z",
	]);
	assert.equal(iso(nextRun(parseCron("0 0 13 * fri"), "UTC", at("2026-12-11T00:00:00Z"))), "2026-12-13T00:00:00.000Z");
	// Every second day of the month that is also a Monday.
	assert.deepEqual(runs("0 0 */2 * mon", "UTC", "2026-11-01T00:00:00Z", 3), [
		"2026-11-09T00:00:00.000Z",
		"2026-11-23T00:00:00.000Z",
		"2026-12-07T00:00:00.000Z",
	]);
});

test("times are the zone's wall clock, across its changes", () => {
	// Monday 09:00 in Berlin: 08:00 UTC in winter, 07:00 UTC in summer.
	assert.deepEqual(runs("0 9 * * 1", "Europe/Berlin", "2026-03-20T00:00:00Z", 3), [
		"2026-03-23T08:00:00.000Z",
		"2026-03-30T07:00:00.000Z",
		"2026-04-06T07:00:00.000Z",
	]);
	assert.deepEqual(runs("0 9 * * 1", "Europe/Berlin", "2026-10-15T00:00:00Z", 2), [
		"2026-10-19T07:00:00.000Z",
		"2026-10-26T08:00:00.000Z",
	]);
	// A zone ahead of UTC by a day's edge, one behind it, and one off the hour.
	assert.equal(
		iso(nextRun(parseCron("30 0 * * *"), "Pacific/Kiritimati", at("2026-11-29T12:00:00Z"))),
		"2026-11-30T10:30:00.000Z",
	);
	assert.equal(
		iso(nextRun(parseCron("0 23 * * *"), "Pacific/Pago_Pago", at("2026-11-29T12:00:00Z"))),
		"2026-11-30T10:00:00.000Z",
	);
	assert.equal(
		iso(nextRun(parseCron("0 9 * * *"), "Asia/Kolkata", at("2026-11-29T12:00:00Z"))),
		"2026-11-30T03:30:00.000Z",
	);
	// The day of the week is the zone's: Monday 00:30 in Auckland is still Sunday in UTC.
	assert.equal(
		iso(nextRun(parseCron("30 0 * * mon"), "Pacific/Auckland", at("2026-11-28T00:00:00Z"))),
		"2026-11-29T11:30:00.000Z",
	);
});

test("a time the clocks skip runs as much later; one they repeat runs once", () => {
	// New York, 8 March 2026: 02:00 becomes 03:00 at 07:00 UTC.
	assert.deepEqual(runs("30 2 * * *", "America/New_York", "2026-03-07T12:00:00Z", 2), [
		"2026-03-08T07:30:00.000Z",
		"2026-03-09T06:30:00.000Z",
	]);
	// Hourly across it: no hour is run twice, none is lost.
	assert.deepEqual(runs("0 * * * *", "America/New_York", "2026-03-08T05:30:00Z", 4), [
		"2026-03-08T06:00:00.000Z",
		"2026-03-08T07:00:00.000Z",
		"2026-03-08T08:00:00.000Z",
		"2026-03-08T09:00:00.000Z",
	]);
	// 03:00 exists and comes before the skipped 02:30 does.
	assert.deepEqual(runs("0,30 2,3 * * *", "America/New_York", "2026-03-08T06:45:00Z", 3), [
		"2026-03-08T07:00:00.000Z",
		"2026-03-08T07:30:00.000Z",
		"2026-03-09T06:00:00.000Z",
	]);
	// New York, 1 November 2026: 02:00 becomes 01:00 at 06:00 UTC, so 01:30 is read twice.
	assert.deepEqual(runs("30 1 * * *", "America/New_York", "2026-10-31T12:00:00Z", 2), [
		"2026-11-01T05:30:00.000Z",
		"2026-11-02T06:30:00.000Z",
	]);
	assert.deepEqual(runs("0 * * * *", "America/New_York", "2026-11-01T04:30:00Z", 3), [
		"2026-11-01T05:00:00.000Z",
		"2026-11-01T07:00:00.000Z",
		"2026-11-01T08:00:00.000Z",
	]);
});

test("a time zone is one Intl knows", () => {
	for (const zone of ["UTC", "Europe/Berlin", "America/Argentina/Buenos_Aires", "Asia/Kolkata"])
		assert.ok(isTimeZone(zone));
	for (const zone of ["", "Mars/Olympus", "Berlin", 5, null, undefined, "x".repeat(65)])
		assert.ok(!isTimeZone(zone), String(zone));
});
