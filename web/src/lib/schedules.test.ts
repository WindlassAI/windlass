import { describe, expect, it } from "vitest";
import { parseCron } from "../../../server/src/schedules/cron.js";
import { cronPreview, describeCron, runWords, scheduleWords, zonedTime } from "./schedules";

/** Thursday 27 November 2025, 12:00 UTC: the Monday after is the 1st of December. */
const NOW = Date.UTC(2025, 10, 27, 12, 0);

describe("a schedule's recurrence in words", () => {
	it.each([
		["0 9 * * 1", "Every Monday at 09:00"],
		["0 9 * * *", "Every day at 09:00"],
		["30 8 * * 1-5", "Every weekday at 08:30"],
		["0 9 * * sat,sun", "Every Saturday and Sunday at 09:00"],
		["0 9 * * 1,3,5", "Every Monday, Wednesday and Friday at 09:00"],
		["0 * * * *", "Every day, every hour, on the hour"],
		["15 * * * 1-5", "Every weekday, every hour at :15"],
		["0 8-18 * * *", "Every day, every hour at :00 from 08:00 to 18:59"],
		["0 9,13,17 * * *", "Every day at 09:00, 13:00 and 17:00"],
		["0 8 1 * *", "On the 1st at 08:00"],
		["0 8 1,15 * *", "On the 1st and 15th at 08:00"],
		["0 6 1 jan,jul *", "On the 1st in January and July at 06:00"],
		["0 9 13 * 5", "On the 13th, and every Friday at 09:00"],
	])("reads %s as “%s”", (cron, words) => {
		expect(describeCron(parseCron(cron))).toBe(words);
	});

	it("keeps the fields where they cannot be read", () => {
		expect(scheduleWords("every monday")).toBe("every monday");
	});
});

describe("the form's preview", () => {
	it("says when it runs and when next, in the schedule's time zone", () => {
		expect(cronPreview("0 9 * * 1", "Europe/London", NOW)).toEqual({
			ok: true,
			words: "Every Monday at 09:00",
			next: Date.UTC(2025, 11, 1, 9, 0),
			sentence: "Every Monday at 09:00 Europe/London; next run Mon 1 Dec 09:00",
		});
		const tokyo = cronPreview("0 9 * * 1", "Asia/Tokyo", NOW);
		expect(tokyo.ok && tokyo.next).toBe(Date.UTC(2025, 11, 1, 0, 0));
		expect(tokyo.ok && tokyo.sentence).toBe("Every Monday at 09:00 Asia/Tokyo; next run Mon 1 Dec 09:00");
	});

	it("refuses what the server refuses, in its words", () => {
		expect(cronPreview("*/5 * * * *", "UTC", NOW)).toEqual({
			ok: false,
			problem: "A schedule runs at most once an hour. Name one minute, such as 0 9 * * 1 for every Monday at 09:00.",
		});
		expect(cronPreview("0 9 * *", "UTC", NOW)).toMatchObject({
			ok: false,
			problem: expect.stringMatching(/five fields/),
		});
		expect(cronPreview("0 25 * * *", "UTC", NOW)).toMatchObject({ ok: false, problem: expect.stringMatching(/hour/) });
		expect(cronPreview("0 9 31 2 *", "UTC", NOW)).toMatchObject({
			ok: false,
			problem: expect.stringMatching(/never comes/),
		});
		expect(cronPreview("0 9 * * 1", "Mars/Olympus", NOW)).toMatchObject({
			ok: false,
			problem: expect.stringMatching(/time zone/),
		});
	});

	it("shows a time in the zone it is read in", () => {
		expect(zonedTime(Date.UTC(2025, 11, 1, 14, 5), "America/New_York")).toBe("Mon 1 Dec 09:05");
	});
});

describe("the latest run in words", () => {
	it("links what it filed, or the item it waits on, and says why it filed nothing", () => {
		expect(runWords({ kind: "filed", at: NOW, itemId: "i_1" })).toEqual({
			words: "Filed a work item",
			tone: "good",
			itemId: "i_1",
		});
		expect(runWords({ kind: "skipped", at: NOW, why: "previous_open", itemId: "i_2" })).toMatchObject({
			tone: "warn",
			itemId: "i_2",
		});
		expect(runWords({ kind: "skipped", at: NOW, why: "daily_limit" })).toMatchObject({ itemId: null });
		expect(runWords({ kind: "failed", at: NOW, reason: "The branch is gone." }).words).toBe(
			"Failed: The branch is gone.",
		);
	});
});
