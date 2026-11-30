/**
 * The agent's request to publish, in the mock as agent-session.ts `agentPublish` takes it: put to the
 * person with "Allow once", "Allow for this session" and "Don't allow", unless the session allows it
 * unasked. The server's own behaviour is checked by scripts/e2e.ts.
 */
import type { AuthResult, PendingQuestion, SessionSummary, TimelineItem } from "@contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLISH_FOR_SESSION_MEANS } from "../../../server/src/agent-publish.js";
import type { SessionFeed } from "./client";
import { createMockClient, type MockClient } from "./mock";
import { withChatgpt } from "../test/connected";

const ada: AuthResult = {
	token: "mock:user:u_ada:ada@example.com",
	profile: { uid: "u_ada", email: "ada@example.com", demo: false },
};

let client: MockClient;

beforeEach(() => {
	vi.useFakeTimers();
	client = withChatgpt(createMockClient({ origin: "http://localhost:5173" }));
});

afterEach(() => {
	client.dispose();
	vi.useRealTimers();
});

async function after<T>(ms: number, promise: Promise<T>): Promise<T> {
	await vi.advanceTimersByTimeAsync(ms);
	return promise;
}

/** A session on a repository of ada's connection, with what it is sent recorded. */
async function launch(publishUnasked?: boolean) {
	const summary = await after(
		1000,
		client.user(ada).createSession({ repository: { id: 7101 }, ...(publishUnasked && { publishUnasked }) }),
	);
	const api = client.session(ada, summary.id);
	const seen = {
		items: [] as TimelineItem[],
		questions: [] as Array<PendingQuestion | null>,
		summaries: [] as SessionSummary[],
	};
	const feed: SessionFeed = {
		onSnapshot: () => undefined,
		onItem: item => seen.items.push(item),
		onDelta: () => undefined,
		onSummary: next => seen.summaries.push(next),
		onQuestion: question => seen.questions.push(question),
		onConnection: () => undefined,
	};
	api.open(feed);
	await vi.advanceTimersByTimeAsync(500);
	const lines = (turn: number) =>
		seen.items.flatMap(item => (item.kind === "platform" && item.turn === turn ? [item.text] : []));
	const ended = (turn: number) => seen.items.some(item => item.kind === "turn.ended" && item.turn === turn);
	/** Sends a prompt that publishes; gives the question it waits at, or null once the turn ended unasked. */
	const publish = async (): Promise<{ turn: number; question: PendingQuestion | null }> => {
		const { turn } = await after(400, api.prompt({ text: "Fix it and publish" }));
		for (let waited = 0; waited < 60_000; waited += 100) {
			const question = seen.questions.at(-1);
			if (question?.turn === turn) return { turn, question };
			if (ended(turn)) return { turn, question: null };
			await vi.advanceTimersByTimeAsync(100);
		}
		throw new Error(`turn ${turn} neither asked nor ended`);
	};
	const untilEnded = async (turn: number) => {
		while (!ended(turn)) await vi.advanceTimersByTimeAsync(100);
	};
	return { summary, api, seen, lines, publish, untilEnded };
}

describe("the agent asks to publish", () => {
	it("offers the session, says what that lets a program do, and asks no more in that session once allowed", async () => {
		const session = await launch();
		expect(session.summary.publishUnasked).toBe(false);
		const first = await session.publish();
		expect(first.question?.choices.map(choice => choice.id)).toEqual(["once", "session", "deny"]);
		expect(first.question?.details).toContain(PUBLISH_FOR_SESSION_MEANS);
		expect(first.question?.publish?.title).toBe("Make add() add");
		await after(400, session.api.answer({ questionId: first.question!.id, choice: "session" }));
		await session.untilEnded(first.turn);
		expect(session.seen.summaries.at(-1)?.publishUnasked).toBe(true);
		expect(session.lines(first.turn).some(line => line.includes("you allowed it for the rest of this session"))).toBe(
			true,
		);

		const second = await session.publish();
		expect(second.question).toBeNull();
		expect(
			session
				.lines(second.turn)
				.some(line => line.startsWith("The agent asked to publish, which this session allows without asking.")),
		).toBe(true);
	});

	it("asks again in a new session, and Don't allow publishes nothing", async () => {
		const allowed = await launch();
		const asked = await allowed.publish();
		await after(400, allowed.api.answer({ questionId: asked.question!.id, choice: "session" }));
		await allowed.untilEnded(asked.turn);

		const fresh = await launch();
		const again = await fresh.publish();
		expect(again.question).not.toBeNull();
		await after(400, fresh.api.answer({ questionId: again.question!.id, choice: "deny" }));
		await fresh.untilEnded(again.turn);
		expect(
			fresh.lines(again.turn).some(line => line.startsWith("The agent asked to publish, and you did not allow it.")),
		).toBe(true);
		expect((await after(400, fresh.api.publishState())).pullRequest).toBeNull();
	});

	it("does not ask the first time when the launch switch was on, and the panel turns it off", async () => {
		const session = await launch(true);
		expect(session.summary.publishUnasked).toBe(true);
		const first = await session.publish();
		expect(first.question).toBeNull();
		const off = await after(400, session.api.setPublishUnasked(false));
		expect(off.publishUnasked).toBe(false);
		const second = await session.publish();
		expect(second.question).not.toBeNull();
	});

	it("is allowed by turning the switch on while it is asked", async () => {
		const session = await launch();
		const asked = await session.publish();
		await after(400, session.api.setPublishUnasked(true));
		await session.untilEnded(asked.turn);
		expect(session.seen.questions.at(-1)).toBeNull();
		expect(session.lines(asked.turn).some(line => line.includes("you allowed it for the rest of this session"))).toBe(
			true,
		);
	});
});
