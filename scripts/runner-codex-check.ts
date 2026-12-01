import assert from "node:assert/strict";
import test from "node:test";
import { parseRunnerFrame } from "../server/src/runner/control.js";
import { CODEX_MODE } from "../server/src/contract/profiles.js";
import { initialSessionModes } from "../server/src/sandbox/profiles.js";
Object.assign(globalThis, { SANDBOX_IMAGE: "fixture", SHOTS_IMAGE_PIN: "", HARNESS_IMAGES: { codex: "fixture" } });
test("Codex catalogs have independent model and byte limits on both frame shapes", () => {
	const options = {
		models: [{ id: "fixture", name: "Example", efforts: ["low"] }],
		defaultModel: "fixture",
		modes: [CODEX_MODE],
		checkedAt: 1,
	};
	const entry = {
		id: "codex",
		adapter: "codex-acp 2.9.0",
		image: "fixture",
		signIn: "none",
		modes: ["agent-full-access"],
	};
	const report = {
		kind: "report",
		docker: { ok: true },
		commandSandbox: { ok: true },
		freeDiskBytes: 1,
		sandboxes: [],
	};
	for (const frame of [
		(opts: unknown) => ({ ...report, harnesses: [{ ...entry, options: opts }] }),
		(opts: unknown) => ({ kind: "catalog", id: "codex", options: opts }),
	]) {
		assert.ok(parseRunnerFrame(JSON.stringify(frame(options))));
		for (const [n, size] of [
			[40, 8],
			[32, 512],
		] as const) {
			const models = Array.from({ length: n }, (_, i) => ({
				id: i ? String(i) : "fixture",
				name: "a".repeat(size),
				efforts: ["low"],
			}));
			assert.equal(parseRunnerFrame(JSON.stringify(frame({ ...options, models }))), null);
		}
	}
});
test("Codex reports its own sign-in only for a login kept on the machine; else a plan or a Settings key pays", async () => {
	const { Executor } = await import("../runner/src/docker-executor.js");
	const { compactReport } = await import("../server/src/runner/catalog.js");
	const runner = new Executor(
		{ uid: "u_fixture", machineId: "m_0000000000000001" },
		{},
		false,
		false,
		{ mode: "open", allow: [] },
		false,
		true,
	);
	const internals = runner as unknown as { dockerHealth: { ok: boolean }; codexLogin?: object };
	internals.dockerHealth = { ok: true };
	const reported = () => {
		const frame = parseRunnerFrame(JSON.stringify(compactReport(runner.report())));
		assert.ok(frame && frame.kind === "report");
		return frame.harnesses?.find(h => h.id === "codex");
	};
	assert.equal(reported()?.signIn, "none");
	assert.equal(reported()?.loginGeneration, undefined);
	internals.codexLogin = { provider: "chatgpt", generation: "a".repeat(32) };
	assert.equal(reported()?.signIn, "token");
	assert.equal(reported()?.loginGeneration, "a".repeat(32));
	const { MACHINE_HARNESSES } = await import("../runner/src/machine-harnesses.js");
	// ChatGPT's device sign-in runs in the owner's terminal.
	await assert.rejects(
		MACHINE_HARNESSES.codex.changeLogin(runner, true, new AbortController().signal),
		/Use an interactive terminal for device sign-in/,
	);
	// A Settings key goes to the key relay's port; the machine login's relay has the relay's own.
	assert.deepEqual(MACHINE_HARNESSES.codex.keyEnv({ openai: "wlp-model.x" }), {
		WLP_CODEX_BASE_URL: "http://127.0.0.1:17894/codex/v1",
		WLP_SESSION_BEARER: "wlp-model.x",
	});
});

/**
 * The real ACP client against a scripted Codex agent. The session/new reply is the recorded codex-acp 2.9.0
 * handshake; the permission requests are the shapes codex-acp 2.9.0 sends for `exec_command` with
 * `sandbox_permissions: "require_escalated"` and for `apply_patch` outside the writable roots.
 */
/** What the scripted Codex adds to its `initialize` answer, and the `session/new` params it was sent. */
let codexInit: Record<string, unknown> = {};
let sessionNew: { mcpServers?: unknown[] } | undefined;
async function scriptedCodexTurn(
	during: (emit: (frame: unknown) => void, sessionId: string, promptId: unknown) => void,
	answered: (frame: { id: unknown; result?: unknown }) => boolean,
	/** legacy: modes only in session/new's `modes` (no mode config option), so the client uses session/set_mode. */
	legacy?: { openIn: string; reportSetMode: boolean },
	/** More of the turn's input: a work item's (`unattended`, its mode). */
	more: Record<string, unknown> = {},
) {
	const { readFileSync } = await import("node:fs");
	const { harnessOf } = await import("../server/src/sandbox/harness.js");
	const { markTurnSandbox } = await import("../server/src/sandbox/provider.js");
	const opened = JSON.parse(
		readFileSync(new URL("../fixtures/codex/handshake.jsonl", import.meta.url), "utf8").split("\n")[2],
	).result;
	const signals: string[] = [];
	const methods: string[] = [];
	const notes: string[] = [];
	const permissions: unknown[] = [];
	let finished = false;
	const sandbox = {
		profile: "docker-hardened",
		cwd: "/workspace",
		async stopLeftovers() {
			return 0;
		},
		async sweep() {
			return 0;
		},
		start(_argv: string[], opts: { onStdout?: (chunk: string) => void }) {
			let finish!: (end: { code: number | null; signal: string | null; error: null }) => void;
			const ended = new Promise<{ code: number | null; signal: string | null; error: null }>(resolve => {
				finish = resolve;
			});
			const emit = (frame: unknown) =>
				queueMicrotask(() => opts.onStdout!(JSON.stringify({ jsonrpc: "2.0", ...(frame as object) }) + "\n"));
			let mode = legacy?.openIn ?? "agent-full-access";
			const options = (current: string) =>
				opened.configOptions
					.filter((o: { id: string }) => !legacy || o.id !== "mode")
					.map((o: { id: string }) => (o.id === "mode" ? { ...o, currentValue: current } : o));
			let prompt: unknown;
			const process = {
				tag: "fixture",
				ended,
				hasEnded: false,
				write(line: string) {
					const frame = JSON.parse(line);
					methods.push(frame.method);
					if (frame.method === "initialize")
						emit({ id: frame.id, result: { protocolVersion: 1, agentCapabilities: {}, ...codexInit } });
					else if (frame.method === "providers/set") emit({ id: frame.id, result: {} });
					else if (frame.method === "session/new" && (sessionNew = frame.params))
						emit({
							id: frame.id,
							result: { ...opened, configOptions: options(mode), modes: { ...opened.modes, currentModeId: mode } },
						});
					else if (frame.method === "session/set_config_option") {
						if (frame.params.configId === "mode") mode = frame.params.value;
						emit({ id: frame.id, result: { configOptions: options(mode) } });
					} else if (frame.method === "session/set_mode") {
						if (!legacy || legacy.reportSetMode) {
							mode = frame.params.modeId;
							if (legacy)
								emit({
									method: "session/update",
									params: {
										sessionId: frame.params.sessionId,
										update: { sessionUpdate: "current_mode_update", currentModeId: mode },
									},
								});
						}
						emit({ id: frame.id, result: {} });
					} else if (frame.method === "session/cancel") {
						emit({ id: prompt, result: { stopReason: "cancelled" } });
					} else if (frame.method === "session/prompt") {
						prompt = frame.id;
						during(emit, frame.params.sessionId, frame.id);
					} else if (frame.method === undefined && frame.id !== undefined) {
						permissions.push(frame.result);
						if (answered(frame)) emit({ id: prompt, result: { stopReason: "end_turn" } });
					}
					return true;
				},
				closeStdin() {
					if (finished) return;
					finished = true;
					process.hasEnded = true;
					finish({ code: 0, signal: null, error: null });
				},
				async signal(sig: string) {
					signals.push(sig);
					if (!finished) {
						finished = true;
						process.hasEnded = true;
						finish({ code: null, signal: sig, error: null });
					}
				},
				killClient() {},
			};
			return process;
		},
	};
	markTurnSandbox(sandbox);
	const asked: unknown[] = [];
	const result = await harnessOf({ machine: { name: "Bench" } } as never, "codex").runTurn(sandbox as never, {
		prompt: "go",
		onAcpNote: text => notes.push(text),
		onQuestion: async question => {
			asked.push(question);
			return { choice: question.choices.find(c => c.approve)?.id ?? "" };
		},
		...more,
	});
	return { result, notes, permissions, asked, signals, methods };
}
const escalated = (sessionId: string) => ({
	method: "session/request_permission",
	id: 0,
	params: {
		sessionId,
		toolCall: {
			toolCallId: "exec-1",
			title: "id > /home/agent/escalated; echo wrote",
			rawInput: { command: "id > /home/agent/escalated; echo wrote", cwd: "/workspace" },
			kind: "execute",
			status: "pending",
		},
		options: [
			{ optionId: "allow_once", name: "Yes, proceed", kind: "allow_once" },
			{
				optionId: "accept_execpolicy_amendment",
				name: "Yes, and don't ask again for commands that start with `id`",
				kind: "allow_always",
			},
			{ optionId: "cancel", name: "No, and tell Codex what to do differently", kind: "reject_once" },
		],
	},
});

test("the container is the boundary: a Codex request reaches the user", async () => {
	const turn = await scriptedCodexTurn(
		(emit, id) => emit(escalated(id)),
		() => true,
	);
	assert.equal(turn.result.failure, null);
	assert.equal(turn.asked.length, 1);
	assert.deepEqual(turn.permissions, [{ outcome: { outcome: "selected", optionId: "allow_once" } }]);
	assert.deepEqual(turn.notes, []);
});
test("a Codex mode other than its one, reported by the agent, ends the turn and stops the agent", {
	timeout: 10_000,
}, async () => {
	for (const update of [
		{ sessionUpdate: "current_mode_update", currentModeId: "workspace-write" },
		{
			sessionUpdate: "config_option_update",
			configOptions: [{ id: "mode", category: "mode", type: "select", currentValue: "agent", options: [] }],
		},
	]) {
		const turn = await scriptedCodexTurn(
			(emit, sessionId) => emit({ method: "session/update", params: { sessionId, update } }),
			() => false,
		);
		assert.equal(turn.result.failure?.reason, "engine");
		assert.match(
			turn.result.failure.message,
			/^Codex switched to the mode “(workspace-write|agent)”, which it does not run in here\. The turn was stopped\.$/,
		);
		assert.deepEqual(turn.signals, ["TERM"], "the agent process was left running");
	}
});
test("on the session/set_mode path Codex's mode counts only once Codex opened in it or reported it", {
	timeout: 10_000,
}, async () => {
	const end = (emit: (frame: unknown) => void, _: string, id: unknown) =>
		emit({ id, result: { stopReason: "end_turn" } });
	const ignored = await scriptedCodexTurn(
		() => {},
		() => false,
		{ openIn: "read-only", reportSetMode: false },
	);
	assert.equal(ignored.result.failure?.message, "Codex did not take the mode it runs in here.");
	assert.ok(ignored.methods.includes("session/set_mode"));
	assert.ok(!ignored.methods.includes("session/prompt"), "a turn was prompted in a mode Codex never reported");
	for (const legacy of [
		{ openIn: "read-only", reportSetMode: true },
		{ openIn: "agent-full-access", reportSetMode: false },
	]) {
		const turn = await scriptedCodexTurn(end, () => false, legacy);
		assert.equal(turn.result.failure, null, JSON.stringify(legacy));
		assert.ok(turn.methods.includes("session/prompt"));
	}
});

test("a work item runs Codex in Container access, which never asks", async () => {
	const { itemModeOf } = await import("../server/src/sandbox/harnesses.js");
	assert.equal(itemModeOf("codex"), "agent-full-access");
	assert.equal(itemModeOf("windlass"), undefined);
	assert.equal(initialSessionModes("codex", true).mode, "agent-full-access");
	const chosen: string[] = [];
	const end = (emit: (frame: unknown) => void, _: string, id: unknown) =>
		emit({ id, result: { stopReason: "end_turn" } });
	const turn = await scriptedCodexTurn(end, () => false, undefined, {
		unattended: true,
		mode: itemModeOf("codex"),
		onAcpModes: (id: string) => {
			chosen.push(id);
		},
	});
	assert.equal(turn.result.failure, null, JSON.stringify(turn.result.failure));
	assert.deepEqual(chosen, [itemModeOf("codex")]);
});

test("in a work item's turn a Codex request is allowed once without asking", async () => {
	const turn = await scriptedCodexTurn(
		(emit, id) => emit(escalated(id)),
		() => true,
		undefined,
		{ unattended: true, mode: "agent-full-access" },
	);
	assert.equal(turn.result.failure, null);
	assert.deepEqual(turn.asked, []);
	assert.deepEqual(turn.permissions, [{ outcome: { outcome: "selected", optionId: "allow_once" } }]);
});
test("a Codex item gets the platform's MCP server only behind the image's bridge; an older image is noted", async () => {
	const end = (emit: (frame: unknown) => void, _: string, id: unknown) =>
		emit({ id, result: { stopReason: "end_turn" } });
	const item = { unattended: true, mode: "workspace-write", onReport: () => "Recorded." };
	try {
		// codex-acp 2.9.0 alone: it takes acp servers, but on a port Codex's requirements.toml does not allow.
		codexInit = { agentCapabilities: { mcpCapabilities: { acp: true, http: true } } };
		const old = await scriptedCodexTurn(end, () => false, undefined, item);
		assert.deepEqual(sessionNew?.mcpServers, []);
		assert.deepEqual(old.notes, [
			"Codex here cannot take the platform's tools, so this turn has no report. A newer harness image on the machine has them.",
		]);
		codexInit = { ...codexInit, _meta: { "windlass-platform/acpMcp": 1 } };
		const bridged = await scriptedCodexTurn(end, () => false, undefined, item);
		assert.deepEqual(sessionNew?.mcpServers, [
			{ type: "acp", name: "windlass_platform", serverId: "windlass-platform" },
		]);
		assert.deepEqual(bridged.notes, []);
	} finally {
		codexInit = {};
	}
});
