// A script yields ACP updates in wire order. Only a delay, permission or steer suspends it.
import { randomUUID } from "node:crypto";

const text = (value) => ({ type: "text", text: value });
const message = (value) => ({ sessionUpdate: "agent_message_chunk", content: text(value) });
const thought = (value) => ({ sessionUpdate: "agent_thought_chunk", content: text(value) });
const output = (value) => [{ type: "content", content: text(value) }];
const call = (kind, title) => ({ toolCallId: randomUUID(), title, kind, status: "pending" });
const progress = (toolCallId, status, content) => ({ sessionUpdate: "tool_call_update", toolCallId, status, content });

const permissionOptions = [
	{ optionId: "allow-once", name: "Yes", kind: "allow_once" },
	{ optionId: "allow-with-updates", name: "Always allow", kind: "allow_always" },
	{ optionId: "reject", name: "No", kind: "reject_once" },
	{ optionId: "reject-always", name: "Always reject", kind: "reject_always" },
];

// Selects returned by session/options and by the fixture session on each model.
export const modelEfforts = {
	default: ["default", "low", "medium", "high", "max"],
	sonnet: ["default", "low"],
	opus: ["default", "low", "medium", "high", "max"],
};

export const scenarios = {
	*plain() {
		for (const part of ["I'll ", "inspect ", "the files."]) yield thought(part);
		yield { sessionUpdate: "session_info_update", title: "Inspect the files" };
		for (const part of ["The ", "files ", "are ", "ready", "."]) yield message(part);
	},
	*tools() {
		const execute = call("execute", "pwd");
		yield { sessionUpdate: "tool_call", ...execute };
		yield progress(execute.toolCallId, "in_progress", output("/workspace"));
		yield progress(execute.toolCallId, "completed");

		const edit = call("edit", "Edit README.md");
		const diff = { type: "diff", path: "/workspace/README.md", oldText: "Draft", newText: "Ready" };
		yield { sessionUpdate: "tool_call", ...edit, content: [diff] };
		yield progress(edit.toolCallId, "failed");
		yield message("The edit failed.");
	},
	*ask() {
		const option = yield { permission: { toolCall: call("execute", "pwd"), options: permissionOptions } };
		if (option.outcome === "cancelled") return "cancelled";
		yield message(`Permission answered: ${option.optionId}.`);
	},
	*askagain() {
		const first = yield { requestId: 123, permission: { toolCall: call("execute", "First question"), options: permissionOptions } };
		if (first.outcome !== "cancelled") return "refusal";
		yield* scenarios.ask();
	},
	*many() {
		for (let i = 0; i < 5100; i++) {
			if (i % 20 === 0) yield { delay: 30 };
			yield i % 3 === 0 ? thought("a") : i % 3 === 1 ? message("b") : progress("call", "in_progress");
		}
	},
	*turnend() {
		yield thought("Waiting for the turn-end race.");
		yield { steer: "promptRequired" };
	},
	*latechange() {
		yield thought("Waiting for a follow-up.");
		yield { steer: true };
		yield { sessionUpdate: "current_mode_update", currentModeId: "acceptEdits" };
	},
	*leaveplan() {
		yield { sessionUpdate: "current_mode_update", currentModeId: "acceptEdits" };
		yield* scenarios.ask();
	},
	*plan() {
		const tasks = ["Read the file", "Make the edit", "Check the result"];
		for (let current = 0; current <= tasks.length; current++) {
			const entries = tasks.map((content, index) => ({
				content, priority: "medium", status: index < current ? "completed" : index === current ? "in_progress" : "pending",
			}));
			yield { sessionUpdate: "plan", entries };
		}
	},
	// A work item's turn: an edit and a test command, each asked about, then the turn's tokens in the prompt answer.
	*itemwork() {
		const edit = yield { permission: { toolCall: call("edit", "Edit src/index.ts"), options: permissionOptions } };
		const test = yield { permission: { toolCall: call("execute", "npm test"), options: permissionOptions } };
		yield message(`Answered: ${edit.optionId ?? edit.outcome}, ${test.optionId ?? test.outcome}.`);
		return { stopReason: "end_turn", usage: { inputTokens: 1000, outputTokens: 400, thoughtTokens: 100, cachedReadTokens: 30000, cachedWriteTokens: 2000, totalTokens: 33500 } };
	},
	// A command, asked about first unless the session's mode runs commands without asking (OpenCode's `full`), then run.
	*modework(session) {
		const execute = call("execute", "npm test");
		const answer = session?.mode === "full" ? { optionId: "not-asked" } : yield { permission: { toolCall: execute, options: permissionOptions } };
		const ran = answer.optionId === "not-asked" || answer.optionId === "allow-once";
		yield { sessionUpdate: "tool_call", ...execute };
		yield progress(execute.toolCallId, ran ? "completed" : "failed", output(ran ? "tests passed" : "rejected"));
		yield message(`Answered: ${answer.optionId ?? answer.outcome}.`);
	},
	// Five tool calls with a pause after each, so that a stop at the platform's step limit arrives while the turn runs.
	*steps() {
		for (let i = 1; i <= 5; i++) {
			const execute = call("execute", `step ${i}`);
			yield { sessionUpdate: "tool_call", ...execute };
			yield progress(execute.toolCallId, "completed", output(`step ${i} done`));
			yield { delay: 20 };
		}
		yield message("All five steps ran.");
	},
	// A builder's turn with the platform's tools (MCP over ACP): list them, file a report, ask twice, try a tool it was not given, and a wrong server.
	*platformtools() {
		const said = (outcome) => outcome?.result?.content?.[0]?.text ?? JSON.stringify(outcome);
		const listed = yield { mcp: { method: "tools/list" } };
		yield message(`Tools: ${(listed?.result?.tools ?? []).map((tool) => tool.name).join(",") || "none"}.\n`);
		const report = yield { mcp: { method: "tools/call", params: { name: "report", arguments: { title: "Fixture report", description: "Changed the fixture.", concerns: "None." } } } };
		yield message(`Report: ${said(report)}\n`);
		const asked = yield { mcp: { method: "tools/call", params: { name: "ask_person", arguments: { question: "Which store?", options: ["SQLite", "Postgres"] } } } };
		yield message(`Ask: ${said(asked)}\n`);
		const again = yield { mcp: { method: "tools/call", params: { name: "ask_person", arguments: { question: "And the port?" } } } };
		yield message(`Again: ${said(again)}\n`);
		const push = yield { mcp: { method: "tools/call", params: { name: "push", arguments: {} } } };
		yield message(`Push: ${said(push)}\n`);
		const other = yield { mcp: { serverId: "someone-else", method: "tools/list" } };
		yield message(`Other: ${other?.error?.message ?? JSON.stringify(other)}\n`);
		const old = yield { mcp: { version: "2025-06-18", method: "tools/list" } };
		yield message(`Old: ${old?.error?.message ?? JSON.stringify(old)}\n`);
	},
	*platformsecret() {
		yield { mcp: { method: "tools/call", params: { name: "request_secret", arguments: { name: "SERVICE_TOKEN", why: "Run the service test." } } } };
		yield message("Finished requesting the variable.");
	},
	// A person's turn with push, fetch_base and publish over MCP, as a process of the sandbox could make the calls: another
	// branch, a ref, a force and a lease of its own, then more pushes and fetches than a turn may make, then a publish.
	*platformpush() {
		const said = (outcome) => (outcome?.result?.isError ? "error: " : "") + (outcome?.result?.content?.[0]?.text ?? JSON.stringify(outcome));
		const tool = (name, args = {}) => ({ mcp: { method: "tools/call", params: { name, arguments: args } } });
		const listed = yield { mcp: { method: "tools/list" } };
		yield message(`Tools: ${(listed?.result?.tools ?? []).map((t) => t.name).join(",") || "none"}.\n`);
		const pushes = [
			["Plain", {}],
			["Main", { branch: "main" }],
			["Ref", { branch: "refs/heads/main" }],
			["Refspec", { branch: "+HEAD:refs/heads/main" }],
			["Forced", { message: "Rewrite", force: true, lease: "0".repeat(40), ref: "refs/heads/main", remote: "https://example.invalid/x.git" }],
			["Sixth", {}],
		];
		for (const [label, args] of pushes) yield message(`${label}: ${said(yield tool("push", args))}\n`);
		for (let n = 1; n <= 4; n++) yield message(`Fetch ${n}: ${said(yield tool("fetch_base"))}\n`);
		yield message(`Publish: ${said(yield tool("publish", { title: "From the sandbox", description: "x" }))}\n`);
	},
	// One publish over MCP, whose description mentions someone: allowed for the session, nobody is asked and nobody is mentioned.
	*platformpublish() {
		const outcome = yield { mcp: { method: "tools/call", params: { name: "publish", arguments: { title: "From the sandbox", description: "cc @ada" } } } };
		yield message(`Publish: ${outcome?.result?.content?.[0]?.text ?? JSON.stringify(outcome)}\n`);
	},
	*usage() {
		yield { sessionUpdate: "usage_update", used: 41000, size: 200000, cost: { amount: 0.38, currency: "USD" } };
	},
	*claudelimit() {
		const rateLimit = { status: "rejected", rateLimitType: "five_hour", utilization: 1, resetsAt: 1900000000,
			email: "canary@example.invalid", accountId: "canary-account", token: "canary-token" };
		yield { sessionUpdate: "usage_update", used: 50, size: 100, _meta: { "_claude/rateLimit": rateLimit, private: "canary-meta" } };
		return { error: { code: -32603, message: "Limit reached", data: { errorKind: "rate_limit", rateLimit } } };
	},
	*codexlimit() {
		return { error: { code: -32603, message: "Quota exhausted", data: { codexErrorInfo: "usageLimitExceeded", additionalDetails: "canary-account" } } };
	},
	*warning() {
		yield { sessionUpdate: "usage_update", used: 50, size: 100, _meta: { "_claude/rateLimit": { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.93 } } };
		yield { steer: true };
		yield message("Finished after warning.");
	},
	*stream() {
		const updates = [...scenarios.plain(), ...scenarios.tools(), ...scenarios.plan(), ...scenarios.plain()];
		for (const update of updates) {
			yield { delay: 250 };
			yield update;
		}
	},
	*slow() {
		for (const part of ["Starting. ", "Reading. ", "Working. ", "Checking. ", "Finished."]) {
			yield { delay: 300 };
			yield message(part);
		}
	},
	*retitle() {
		yield { sessionUpdate: "session_info_update", title: "Review the changes" };
		const title = yield { steer: true };
		yield { sessionUpdate: "session_info_update", title };
		yield { sessionUpdate: "session_info_update", title: "\n\u0000" };
		yield { sessionUpdate: "session_info_update" };
	},
	*steer() {
		yield thought("Waiting for a follow-up.");
		const followUp = yield { steer: true };
		yield message(followUp);
	},
	*invalidparams() { return { error: { code: -32602, message: "Invalid reasoning effort." } }; },
	*refuse() { return "refusal"; },
	*maxtokens() { return "max_tokens"; },
	*signedout() { return { error: { code: -32000, message: "Authentication required" } }; },
	// A reply in words alone from a provider that reports no usage: a turn that worked, with no tokens and no step.
	*wordsonly() {
		yield message("Here is the answer.");
		return { stopReason: "end_turn", usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } };
	},
	*garbage() {
		yield { line: "stray output from the fixture" };
		yield message("Still connected.");
	},
	*secret(value) {
		const split = value.slice(0, 4) + "\u0000" + value.slice(4);
		yield { sessionUpdate: "session_info_update", title: `  Check\u0000\r\n${value}\u0080 ${split} ${"x".repeat(220)}` };
		yield message(value);
		const execute = call("execute", "Print the test value");
		yield { sessionUpdate: "tool_call", ...execute };
		yield progress(execute.toolCallId, "completed", output(value));
	},
};

export function scriptFor(prompt, table, session) {
	for (const match of prompt.matchAll(/\bsecret:(\S+)|\b([a-z]+)\b/gi)) {
		if (match[1] !== undefined) return table.secret(match[1]);
		const word = match[2].toLowerCase();
		if (word !== "secret" && Object.hasOwn(table, word)) return table[word](session);
	}
	return table.plain();
}
