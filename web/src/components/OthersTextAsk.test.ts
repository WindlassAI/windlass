// @vitest-environment jsdom
/**
 * A person's own session asks before it runs text from someone else: the card shows the platform's question with
 * "Run it anyway" and "Leave it", the session's store keeps the question open until its answer's line, and the mock
 * answers as the server does.
 */
import type { OthersTextChoice, SessionSnapshot, TimelineItem } from "@contract";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMockClient } from "../api/mock";
import { othersTextAfter } from "../state/sessionStore";
import { OthersTextAsk } from "./OthersTextAsk";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const question = {
	id: "2:9",
	sources: ["GitHub feedback from @lin-ops"],
	text: "This turn carries text from someone else (GitHub feedback from @lin-ops). If you run it, Windlass acts on that text with its commands and with your MCP servers. Run it anyway, or leave it. Your choice covers the rest of this session: later text from someone else in it runs without asking again.",
};

describe("the card", () => {
	let host: HTMLElement;
	let root: Root;
	beforeEach(() => {
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
	});
	afterEach(() => {
		act(() => root.unmount());
		host.remove();
	});
	const button = (text: string) => [...host.querySelectorAll("button")].find(one => one.textContent === text)!;

	it("shows the question in plain words and sends the choice", async () => {
		const onChoose = vi.fn(async (_: OthersTextChoice) => undefined);
		act(() => root.render(createElement(OthersTextAsk, { question, onChoose })));
		expect(host.textContent).toContain("text from someone else (GitHub feedback from @lin-ops)");
		expect(host.textContent).toContain("covers the rest of this session");
		expect(host.textContent).not.toMatch(/untrusted|taint|outside text/i);
		await act(async () => button("Run it anyway").click());
		await act(async () => button("Leave it").click());
		expect(onChoose.mock.calls.map(call => call[0])).toEqual(["run_anyway", "leave"]);
	});

	it("shows a refusal's message and sends nothing while offline", async () => {
		const onChoose = vi.fn(async () => {
			throw new Error("That question is no longer open.");
		});
		act(() => root.render(createElement(OthersTextAsk, { question, onChoose })));
		await act(async () => button("Leave it").click());
		expect(host.querySelector("[role=alert]")?.textContent).toBe("That question is no longer open.");
		act(() => root.render(createElement(OthersTextAsk, { question, onChoose, offline: true })));
		expect(button("Run it anyway").disabled).toBe(true);
	});
});

describe("the session's open question", () => {
	const line = (more: object): TimelineItem =>
		({ seq: 9, at: 1, turn: 2, kind: "platform", level: "warn", text: question.text, ...more }) as TimelineItem;
	it("opens with its line, stays through the person's own turns, and closes with the answer's line", () => {
		const open = othersTextAfter(null, line({ othersText: question }));
		expect(open).toEqual(question);
		const own = { seq: 10, at: 2, turn: 3, kind: "user", text: "Do this first.", model: "m", effort: null };
		expect(othersTextAfter(open, own as TimelineItem)).toBe(open);
		expect(othersTextAfter(open, line({ othersText: { ...question, answer: "run_anyway" } }))).toBeNull();
		expect(othersTextAfter(open, line({ othersText: { ...question, answer: "leave" } }))).toBeNull();
	});
});

describe("the mock, as the server", () => {
	afterEach(() => vi.useRealTimers());
	it("serves the open question, refuses an answer to another, and records the choice once", async () => {
		vi.useFakeTimers();
		const client = createMockClient({ origin: "http://localhost:5173" });
		const after = async <T>(ms: number, promise: Promise<T>) => {
			await vi.advanceTimersByTimeAsync(ms);
			return promise;
		};
		try {
			const auth = await after(1000, client.login.demo());
			const sessions = await after(500, client.user(auth).listSessions());
			const asking = sessions.find(session => session.title === "Rename the berth labels")!;
			const api = client.session(auth, asking.id);
			const snapshots: SessionSnapshot[] = [];
			const items: TimelineItem[] = [];
			const close = api.open({
				onSnapshot: (snapshot: SessionSnapshot) => snapshots.push(snapshot),
				onItem: (item: TimelineItem) => items.push(item),
				onDelta: () => undefined,
				onSummary: () => undefined,
				onQuestion: () => undefined,
				onConnection: () => undefined,
				onError: () => undefined,
			} as never);
			await vi.advanceTimersByTimeAsync(500);
			const open = snapshots.at(-1)!.othersText!;
			expect(open.sources).toEqual(["GitHub feedback from @lin-ops"]);
			expect(open.text).toMatch(/Run it anyway, or leave it\. Your choice covers the rest of this session/);
			// The expectation is attached before the mock's latency passes, so the refusal is never unhandled.
			const refusedOf = async (answer: Promise<void>) => {
				const refused = expect(answer).rejects.toMatchObject({ reason: "no_question" });
				await vi.advanceTimersByTimeAsync(500);
				await refused;
			};
			await refusedOf(api.answerOthersText({ id: "0:0", choice: "run_anyway" }));
			await after(500, api.answerOthersText({ id: open.id, choice: "run_anyway" }));
			const answer = items.find(item => item.kind === "platform" && item.othersText?.answer === "run_anyway");
			expect(answer && "text" in answer && answer.text).toMatch(
				/^You chose to run text from someone else \(GitHub feedback from @lin-ops\) with Windlass/,
			);
			await refusedOf(api.answerOthersText({ id: open.id, choice: "leave" }));
			close();
		} finally {
			client.dispose();
		}
	});
});
