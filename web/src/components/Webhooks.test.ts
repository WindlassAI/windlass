// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { createMockClient, type MockOptions } from "../api/mock";
import { saveAuth } from "../lib/authStore";
import { Settings } from "../screens/Settings";
import { AppProvider } from "../state/app";
import { chooseOption } from "../test/select";
import { Webhooks } from "./Webhooks";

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
		`${redirectPrefix}?code=hooks&state=${new URL(url).searchParams.get("state")}`,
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

async function type(input: HTMLInputElement, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

const fieldOf = <T extends HTMLElement>(dialog: HTMLElement, label: string) =>
	[...dialog.querySelectorAll<T>("input:not([type=radio]), button.select")].find(one =>
		(one as unknown as HTMLInputElement).labels?.[0]?.textContent?.startsWith(label),
	)!;

const radio = (dialog: HTMLElement, name: string) =>
	[...dialog.querySelectorAll<HTMLLabelElement>(".automation-signer")]
		.find(one => one.querySelector(".automation-signer-name")?.textContent === name)!
		.querySelector<HTMLInputElement>("input")!;

/** Opens "New webhook…" and fills its name and repository. */
async function newHook(s: Awaited<ReturnType<typeof open>>, name: string) {
	await act(async () => button(s.host, "New webhook…")!.click());
	const dialog = document.querySelector<HTMLElement>("dialog")!;
	await type(fieldOf(dialog, "Name"), name);
	await chooseOption(fieldOf(dialog, "Repository"), "github:7101");
	return dialog;
}

it("lists the webhooks with their repository, signer and latest delivery", async () => {
	const s = await open(() => createElement(Webhooks));
	try {
		const card = s.host.querySelector<HTMLElement>(".webhooks")!;
		expect(card.querySelector(".usage-count")?.textContent).toBe("3 of 20");
		const rows = [...card.querySelectorAll<HTMLElement>(".automation-row")];
		expect(rows.map(row => row.querySelector(".mapping-from-name")?.textContent)).toEqual([
			"Sentry prod",
			"Nightly export script",
			"Grafana alerts",
		]);
		expect(rows[0]!.textContent).toContain("Signed by Sentry");
		expect(rows[0]!.textContent).toContain("Last delivery 9m ago");
		expect(rows[1]!.querySelector(".automation-last.tone-warn")?.textContent).toContain("Filed nothing:");
		expect(rows[2]!.textContent).toContain("Unsigned");
		expect(rows[2]!.textContent).toContain("Not signed: files drafts");
	} finally {
		s.close();
	}
});

it("shows a new webhook's address and secret once, with the signed curl example", async () => {
	const s = await open(() => createElement(Webhooks));
	try {
		const dialog = await newHook(s, "Deploy script");
		expect(radio(dialog, "Windlass signature").checked).toBe(true);
		await act(async () => button(dialog, "Make webhook")!.click());
		await s.settle();
		const made = document.querySelector<HTMLElement>("dialog")!;
		expect(made.textContent).toContain("“Deploy script” is made");
		expect(made.textContent).toContain("It is not shown again");
		const shown = [...made.querySelectorAll("pre")].map(pre => pre.textContent ?? "");
		const address = shown.find(text => text.includes("/hooks/"))!;
		const secret = shown.find(text => text.startsWith("whsec_"))!;
		expect(address).toMatch(/^https?:\/\/[^/]+\/hooks\/u_[^.]+\.[\w-]{20,}$/);
		expect(secret).toMatch(/^whsec_[\w-]{20,}$/);
		expect(shown.some(text => text.includes("X-Windlass-Signature: sha256=$signature"))).toBe(true);
		expect(made.querySelectorAll('button[aria-label^="Copy"]').length).toBeGreaterThanOrEqual(3);
		await act(async () => button(made, "Done")!.click());
		expect(document.querySelector("dialog")).toBeNull();
		// Once: neither the list nor the page has the address or the secret any more.
		expect(s.host.querySelector(".automation-row .mapping-from-name")?.textContent).toBe("Deploy script");
		expect(s.host.textContent).not.toContain(address);
		expect(s.host.textContent).not.toContain(secret);
		expect(JSON.stringify(await s.user.hooks())).not.toMatch(/whsec_|\/hooks\//);
		expect(s.host.querySelector(".usage-count")?.textContent).toBe("4 of 20");
	} finally {
		s.close();
	}
});

it("warns before making an unsigned webhook, and says its deliveries become drafts", async () => {
	const s = await open(() => createElement(Webhooks));
	try {
		const dialog = await newHook(s, "Grafana staging");
		await act(async () => radio(dialog, "No signing").click());
		expect(dialog.querySelector(".callout-warn")?.textContent).toContain("files a draft that waits for you");
		await act(async () => button(dialog, "Make webhook")!.click());
		await s.settle();
		const made = document.querySelector<HTMLElement>("dialog")!;
		expect(made.querySelector(".callout-warn")?.textContent).toContain("This webhook is not signed");
		expect([...made.querySelectorAll("pre")].some(pre => pre.textContent?.startsWith("whsec_"))).toBe(false);
		expect(made.textContent).toContain("webhook_configs");
		expect((await s.user.hooks())[0]).toMatchObject({ name: "Grafana staging", signing: null });
	} finally {
		s.close();
	}
});

it("adds PagerDuty's secret after the address is set up there", async () => {
	const s = await open(() => createElement(Webhooks));
	try {
		const dialog = await newHook(s, "PagerDuty storefront");
		await act(async () => radio(dialog, "PagerDuty").click());
		expect(fieldOf(dialog, "PagerDuty signing secret")).toBeDefined();
		await act(async () => button(dialog, "Make webhook")!.click());
		await s.settle();
		const made = document.querySelector<HTMLElement>("dialog")!;
		expect(made.textContent).toContain("Generic Webhooks (v3)");
		expect(made.textContent).toContain("incident.triggered");
		expect([...made.querySelectorAll("pre")].some(pre => pre.textContent?.startsWith("whsec_"))).toBe(false);
		await type(fieldOf(made, "PagerDuty signing secret"), "short");
		await act(async () => button(made, "Save secret")!.click());
		await s.settle();
		expect(made.querySelector('[role="alert"]')?.textContent).toContain("16 to 256 characters");
		await type(fieldOf(made, "PagerDuty signing secret"), "pd_subscription_secret_1234");
		await act(async () => button(made, "Save secret")!.click());
		await s.settle();
		expect(made.textContent).toContain("Saved.");
		expect((await s.user.hooks())[0]).toMatchObject({ name: "PagerDuty storefront", signing: "pagerduty" });
		expect(s.host.querySelector(".automation-row")?.textContent).toContain("Signed by PagerDuty");
	} finally {
		s.close();
	}
});

it("asks before revoking a webhook", async () => {
	const s = await open(() => createElement(Webhooks));
	try {
		await act(async () => button(s.host, "Revoke Sentry prod…")!.click());
		const dialog = document.querySelector<HTMLElement>("dialog")!;
		expect(dialog.textContent).toContain("Revoke “Sentry prod”?");
		expect(dialog.textContent).toContain("stops working at once");
		await act(async () => button(dialog, "Keep it")!.click());
		expect(document.querySelector("dialog")).toBeNull();
		expect((await s.user.hooks()).map(one => one.name)).toContain("Sentry prod");
		await act(async () => button(s.host, "Revoke Sentry prod…")!.click());
		await act(async () => button(document.querySelector<HTMLElement>("dialog")!, "Revoke webhook")!.click());
		await s.settle();
		expect((await s.user.hooks()).map(one => one.name)).not.toContain("Sentry prod");
		expect(s.host.querySelector(".usage-count")?.textContent).toBe("2 of 20");
	} finally {
		s.close();
	}
});

it.each([true, false])("shows Webhooks in Settings only where the platform has them (on: %s)", async on => {
	const s = await open(() => createElement(Settings), { webhooks: on });
	try {
		expect((await s.client.info()).items?.webhooks).toBe(on ? true : undefined);
		expect(s.host.querySelector(".api-tokens")).not.toBeNull();
		expect(s.host.querySelector(".webhooks") !== null).toBe(on);
		if (!on) await expect(s.user.hooks()).rejects.toMatchObject({ reason: "hooks_off" });
	} finally {
		s.close();
	}
});
