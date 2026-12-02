// @vitest-environment jsdom
/** The landing's waitlist form: posted to its form service from the page, its state shown by data-state. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { joinWaitlist } from "./waitlist";

function form(): HTMLFormElement {
	const element = document.createElement("form");
	element.action = "https://forms.example/f/abc";
	element.innerHTML = '<input name="email" value="ada@example.com" />';
	return element;
}

function submit(element: HTMLFormElement) {
	return joinWaitlist({ preventDefault: () => {}, currentTarget: element });
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("joinWaitlist", () => {
	it("posts the fields to the form's action and shows that it went through", async () => {
		const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
		vi.stubGlobal("fetch", fetch);
		const element = form();
		await submit(element);
		expect(element.dataset.state).toBe("done");
		const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://forms.example/f/abc");
		expect(init.method).toBe("POST");
		expect((init.body as FormData).get("email")).toBe("ada@example.com");
	});

	it("says so when the service refuses or can't be reached", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response("{}", { status: 422 })),
		);
		const refused = form();
		await submit(refused);
		expect(refused.dataset.state).toBe("failed");

		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new TypeError("offline");
			}),
		);
		const offline = form();
		await submit(offline);
		expect(offline.dataset.state).toBe("failed");
	});

	it("sends once while a post is under way", async () => {
		const fetch = vi.fn(async () => new Response("{}", { status: 200 }));
		vi.stubGlobal("fetch", fetch);
		const element = form();
		element.dataset.state = "sending";
		await submit(element);
		expect(fetch).not.toHaveBeenCalled();
	});
});
