/** Run from server with npx tsx --test src/api-input.test.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiInputProblem, cursorText, readAction, readListQuery } from "./api-input.js";

const field = (read: () => unknown) => {
	try {
		read();
	} catch (error) {
		assert.ok(error instanceof ApiInputProblem, String(error));
		assert.ok(error.message.includes(`"${error.field}"`), `the message does not name ${error.field}: ${error.message}`);
		return error.field;
	}
	return null;
};

test("a list's query reads a URL's text and the values themselves alike", () => {
	assert.deepEqual(readListQuery(undefined), { before: null, limit: 25, states: null, repository: null, since: null });
	const cursor = cursorText({ createdAt: 1764400000000, id: "i_0123456789abcdef" });
	assert.deepEqual(
		readListQuery({ limit: "2", cursor, state: "review, waiting", repository: "42", since: "1764400000001" }),
		{
			before: { createdAt: 1764400000000, id: "i_0123456789abcdef" },
			limit: 2,
			states: ["review", "waiting"],
			repository: 42,
			since: 1764400000001,
		},
	);
	assert.equal(readListQuery({ limit: 100, since: 7 }).limit, 100);
	assert.equal(readListQuery({ repository: "gitlab:9" }).repository, "gitlab:9");
	assert.equal(readListQuery({ since: "2026-11-29T00:00:00Z" }).since, Date.UTC(2026, 10, 29));
});

test("a list's query that cannot be read names its field", () => {
	for (const [name, value] of [
		["limit", "0"],
		["limit", "101"],
		["limit", "ten"],
		["cursor", "next"],
		["state", "open"],
		["state", "review,"],
		["repository", "acme/lamp"],
		["since", "yesterday"],
		["since", -1],
	] as const)
		assert.equal(
			field(() => readListQuery({ [name]: value })),
			name,
			`${name}=${value}`,
		);
});

test("an action's body becomes the web's item action, or the page's Merge", () => {
	assert.deepEqual(readAction({ action: "start" }), { kind: "act", action: { kind: "start" } });
	assert.deepEqual(readAction({ action: "note", note: "Keep it short." }), {
		kind: "act",
		action: { kind: "note", note: "Keep it short." },
	});
	assert.deepEqual(readAction({ action: "answer", question: "q1", choice: "revise", note: "Split it." }), {
		kind: "act",
		action: { kind: "answer", question: "q1", choice: "revise", note: "Split it." },
	});
	assert.deepEqual(readAction({ action: "approve_plan", version: 2, agents: ["api"] }), {
		kind: "act",
		action: { kind: "approve_plan", version: 2, agents: ["api"] },
	});
	assert.deepEqual(readAction({ action: "set_subtask_agent", key: "api", agent: null }), {
		kind: "act",
		action: { kind: "set_subtask_agent", key: "api", agent: null },
	});
	assert.deepEqual(readAction({ action: "merge", head: "abc123" }), { kind: "merge", head: "abc123" });
});

test("an action's body that cannot be read names its field", () => {
	for (const [name, body] of [
		["action", null],
		["action", {}],
		["action", { action: "explode" }],
		["note", { action: "note" }],
		["note", { action: "send_back", note: " " }],
		["note", { action: "note", note: "x".repeat(2001) }],
		["question", { action: "answer", choice: "approve" }],
		["choice", { action: "answer", question: "q1" }],
		["note", { action: "answer", question: "q1", choice: "reply", note: 3 }],
		["version", { action: "approve_plan" }],
		["version", { action: "approve_plan", version: "2" }],
		["agents", { action: "approve_plan", version: 2, agents: "api" }],
		["plan", { action: "edit_plan", version: 2 }],
		["key", { action: "cancel_subtask" }],
		["agent", { action: "set_subtask_agent", key: "api" }],
		["head", { action: "merge" }],
	] as const)
		assert.equal(
			field(() => readAction(body)),
			name,
			JSON.stringify(body),
		);
});
