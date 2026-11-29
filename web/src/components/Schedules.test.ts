// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { createMockClient, type MockOptions } from "../api/mock";
import { saveAuth } from "../lib/authStore";
import { Settings } from "../screens/Settings";
import { AppProvider } from "../state/app";
import { chooseOption } from "../test/select";
import { Schedules } from "./Schedules";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

HTMLDialogElement.prototype.showModal ??= function () {
	this.open = true;
};
HTMLDialogElement.prototype.close ??= function () {
	this.open = false;
};

afterEach(() => localStorage.clear());

async function open(render: () => ReturnType<typeof createElement>, options: MockOptions = {}) {
	const client = createMockClient({ pace: 0, ...options });
	const { url, redirectPrefix } = await client.login.start();
	const auth = await client.login.finish(
		`${redirectPrefix}?code=schedules&state=${new URL(url).searchParams.get("state")}`,
	);
	saveAuth("mock", auth);
	const host = document.body.appendChild(document.createElement("div"));
	const root = createRoot(host);
	const settle = async () => {
		for (let i = 0; i < 10; i++) await act(async () => void (await new Promise(r => setTimeout(r, 2))));
	};
	await act(async () => root.render(createElement(AppProvider, { client, children: render() })));
	await settle();
	return {
		client,
		user: client.user(auth),
		host,
		settle,
		close: () => {
			act(() => root.unmount());
			host.remove();
			client.dispose();
		},
	};
}

const button = (container: ParentNode, label: string) =>
	[...container.querySelectorAll<HTMLButtonElement>("button")].find(one => one.textContent?.trim() === label);

async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
	await act(async () => {
		Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

const fieldOf = <T extends HTMLElement>(dialog: HTMLElement, label: string) =>
	[...dialog.querySelectorAll<T>("input, textarea, button.select")].find(one =>
		(one as unknown as HTMLInputElement).labels?.[0]?.textContent?.startsWith(label),
	)!;

it("lists the schedules with when each runs next and what its latest run came to", async () => {
	const s = await open(() => createElement(Schedules));
	try {
		const card = s.host.querySelector<HTMLElement>(".schedules")!;
		expect(card.querySelector(".usage-count")?.textContent).toBe("3 of 20");
		const rows = [...card.querySelectorAll<HTMLElement>(".automation-row")];
		expect(rows.map(row => row.querySelector(".mapping-from-name")?.textContent)).toEqual([
			"Weekly dependency update",
			"Nightly flaky-test sweep",
			"Monthly docs link check",
		]);
		expect(rows[0]!.textContent).toContain("Every Monday at 09:00");
		expect(rows[0]!.textContent).toContain("Europe/London");
		expect(rows[0]!.textContent).toMatch(/next Mon \d+ \w{3} 09:00/);
		expect(rows[0]!.querySelector<HTMLAnchorElement>(".automation-last a")?.getAttribute("href")).toMatch(
			/^\/items\/i_/,
		);
		expect(rows[1]!.querySelector(".automation-last")?.textContent).toContain("still open");
		expect(rows[2]!.textContent).toContain("Paused");
		expect(rows[2]!.querySelector(".automation-last.tone-bad")?.textContent).toContain("Failed: The branch next");
	} finally {
		s.close();
	}
});

it("previews the recurrence in words as it is typed, with presets, and makes the schedule", async () => {
	const s = await open(() => createElement(Schedules));
	try {
		await act(async () => button(s.host, "New schedule…")!.click());
		const dialog = document.querySelector<HTMLElement>("dialog")!;
		const preview = () => dialog.querySelector(".automation-preview")!;
		const cron = fieldOf<HTMLInputElement>(dialog, "Cron");
		const zone = fieldOf<HTMLButtonElement>(dialog, "Time zone");
		await chooseOption(zone, "Europe/London");
		expect(preview().textContent).toMatch(/^Every Monday at 09:00 Europe\/London; next run Mon \d+ \w{3} 09:00$/);
		await act(async () => button(dialog, "Weekdays")!.click());
		expect(cron.value).toBe("0 9 * * 1-5");
		expect(button(dialog, "Weekdays")!.getAttribute("aria-pressed")).toBe("true");
		expect(preview().textContent).toMatch(/^Every weekday at 09:00 Europe\/London; next run/);
		await type(cron, "*/10 * * * *");
		expect(preview().classList).toContain("tone-bad");
		expect(preview().textContent).toContain("at most once an hour");
		expect(cron.getAttribute("aria-invalid")).toBe("true");
		const make = button(dialog, "Make schedule")!;
		await type(fieldOf(dialog, "Name"), "Nightly tidy");
		await chooseOption(fieldOf(dialog, "Repository"), "github:7101");
		await type(fieldOf(dialog, "Item title"), "Tidy the imports");
		await type(fieldOf(dialog, "What to do"), "Sort and prune the imports in src/.");
		expect(make.disabled).toBe(true);
		await type(cron, "15 2 * * *");
		expect(preview().textContent).toMatch(/^Every day at 02:15 Europe\/London/);
		expect(make.disabled).toBe(false);
		await act(async () => make.click());
		await s.settle();
		expect(document.querySelector("dialog")).toBeNull();
		const made = (await s.user.schedules()).at(-1)!;
		expect(made).toMatchObject({
			name: "Nightly tidy",
			repository: { owner: "acme", name: "harbor", branch: null },
			cron: "15 2 * * *",
			timeZone: "Europe/London",
			enabled: true,
		});
		expect(s.host.querySelector(".usage-count")?.textContent).toBe("4 of 20");
	} finally {
		s.close();
	}
});

it("shows the server's refusal in the dialog", async () => {
	const s = await open(() => createElement(Schedules));
	try {
		await act(async () => button(s.host, "New schedule…")!.click());
		const dialog = document.querySelector<HTMLElement>("dialog")!;
		await type(fieldOf(dialog, "Name"), "Quay chores");
		// The mock lists only repositories the account can push to; a stale choice is refused by the server.
		await chooseOption(fieldOf(dialog, "Repository"), "github:7101");
		await type(fieldOf(dialog, "Item title"), "x".repeat(10));
		await type(fieldOf(dialog, "What to do"), "Do it.");
		s.user.createSchedule = async () => {
			throw Object.assign(new Error("An account keeps at most 20 schedules. Delete one to add another."), {
				code: "user",
			});
		};
		s.client.user = () => s.user;
		await act(async () => button(dialog, "Make schedule")!.click());
		await s.settle();
		expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("at most 20 schedules");
		expect(document.querySelector("dialog")).not.toBeNull();
	} finally {
		s.close();
	}
});

it("runs a schedule now, pauses and resumes it, and asks before deleting", async () => {
	const s = await open(() => createElement(Schedules));
	try {
		const row = () => s.host.querySelector<HTMLElement>(".automation-row")!;
		// Its earlier item is still open: the run is skipped and says so, with the item.
		await act(async () => button(row(), "Run now Weekly dependency update")!.click());
		await s.settle();
		expect(row().querySelector(".automation-last")?.textContent).toContain("still open");
		const menu = async (label: string) => {
			await act(async () => row().querySelector<HTMLButtonElement>('button[aria-label^="More actions"]')!.click());
			const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
				one => one.textContent?.trim() === label,
			)!;
			await act(async () => item.click());
			await s.settle();
		};
		await menu("Pause");
		expect(row().textContent).toContain("Paused");
		expect((await s.user.schedules())[0]).toMatchObject({ enabled: false, nextRunAt: null });
		await menu("Resume");
		expect(row().textContent).not.toContain("Paused");
		await menu("Delete…");
		const dialog = document.querySelector<HTMLElement>("dialog")!;
		expect(dialog.textContent).toContain("Delete “Weekly dependency update”?");
		await act(async () => button(dialog, "Keep it")!.click());
		expect(await s.user.schedules()).toHaveLength(3);
		await menu("Delete…");
		await act(async () => button(document.querySelector<HTMLElement>("dialog")!, "Delete schedule")!.click());
		await s.settle();
		expect((await s.user.schedules()).map(one => one.name)).not.toContain("Weekly dependency update");
		expect(s.host.querySelector(".usage-count")?.textContent).toBe("2 of 20");
	} finally {
		s.close();
	}
});

it.each([
	[true, true],
	[false, false],
])("shows Schedules in Settings only where the platform has them (on: %s)", async (on, shown) => {
	const s = await open(() => createElement(Settings), { schedules: on });
	try {
		expect((await s.client.info()).items?.schedules).toBe(on ? true : undefined);
		expect(s.host.querySelector(".api-tokens")).not.toBeNull();
		expect(s.host.querySelector(".schedules") !== null).toBe(shown);
		if (!on) await expect(s.user.schedules()).rejects.toMatchObject({ reason: "schedules_off" });
	} finally {
		s.close();
	}
});
