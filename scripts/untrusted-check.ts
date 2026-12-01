// cd server && npx tsx ../scripts/untrusted-check.ts
/**
 * Text from someone else, from the inbox row to the frame Windlass reads (factory/untrusted.ts). No
 * Docker: the turn code runs against a stand-in engine in this process, which answers `initialize` as
 * Windlass does and records every frame it is sent.
 *
 *   - no prompt is marked as outside text for Windlass (its taint rule is off, windlass-config.ts);
 *   - the inbox keeps the sources of a delivery and whether the person chose to run someone else's text
 *     anyway, and a row stored before them reads as none and not;
 *   - the one rule for every agent and place (`untrustedTurn`), read from that row: someone else's text stops
 *     a builder's turn for Windlass, Claude Code, OpenCode and Codex until the person runs it anyway, and then goes
 *     labelled only; the run's own text goes labelled; a reviewer's turn is never stopped.
 */
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { RunTurnInput, SandboxHandle } from "../server/src/sandbox/api.js";
import { markTurnSandbox, type ProcessEnd, type SandboxProcess } from "../server/src/sandbox/provider.js";

const { SandboxWindlass } = await import("../server/src/sandbox/turn.js");
const {
	UNTRUSTED_SOURCE_MAX,
	COVERS,
	untrustedTurn,
	labelledNote,
	sessionWords,
	runAnywayWords,
	stopReason,
	thirdParty,
	untrustedWords,
} = await import("../server/src/factory/untrusted.js");
const { bindingsOf, untrustedOf } = await import("../server/src/sources/bindings.js");
/** The sources a Linear item carries, by its stored binding, as every source's are read. */
const linearSources = (origin: { linear: { identifier: string; author: string; trusted: boolean } }) =>
	bindingsOf({
		linear: {
			origin: { linear: { id: "lin-1", url: "https://linear.app/a/issue/ENG-12", ...origin.linear }, sender: "Ada" },
			workspaceId: "ws-1",
			teamId: "team-1",
			generation: 1,
			via: "label",
			triggeredAt: 0,
			senderId: "u-1",
		},
	}).flatMap(untrustedOf);
const { trackerName, taskOfTracker } = await import("../server/src/factory/intake.js");
const { harnessName, userServersWithheld } = await import("../server/src/sandbox/harnesses.js");
const { deliveryOf, receive, inboxRow, INBOX_TABLES } = await import("../server/src/actors/session-inbox.js");

let passes = 0;
function expect(name: string, ok: boolean, detail = ""): void {
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
	if (!ok) process.exitCode = 1;
	else passes += 1;
}

type Frame = { jsonrpc?: string; id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };

/** A sandbox whose one program is a stand-in engine: it answers what the turn asks, and keeps every frame. */
function standIn(promptMeta: string[] | null) {
	const frames: Frame[] = [];
	const sandbox = {
		id: "sbx_untrusted",
		cwd: "/workspace",
		uid: "u_check",
		approval: "auto" as const,
		start(_argv: string[], options: { onStdout?: (chunk: string) => void } = {}): SandboxProcess {
			let finish: (end: ProcessEnd) => void = () => {};
			const ended = new Promise<ProcessEnd>(resolve => (finish = resolve));
			const emit = (frame: Frame) =>
				queueMicrotask(() => options.onStdout?.(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`));
			const process: SandboxProcess & { hasEnded: boolean } = {
				tag: "wlp-untrusted-check",
				ended,
				hasEnded: false,
				write(line: string) {
					for (const text of line.split("\n").filter(Boolean)) {
						const frame = JSON.parse(text) as Frame;
						frames.push(frame);
						if (frame.id === undefined || frame.method === undefined) continue;
						const windlass = {
							notifications: ["_windlass/event"],
							openMeta: ["hostTools"],
							...(promptMeta === null ? {} : { promptMeta }),
						};
						if (frame.method === "initialize")
							emit({ id: frame.id, result: { protocolVersion: 1, agentCapabilities: { _meta: { windlass } } } });
						else if (frame.method === "session/new")
							emit({ id: frame.id, result: { sessionId: "ses_untrustedcheck" } });
						else if (frame.method === "session/prompt")
							emit({
								id: frame.id,
								result: { stopReason: "end_turn", _meta: { windlass: { outcome: "succeeded", executionId: "exe_1" } } },
							});
						else emit({ id: frame.id, result: {} });
					}
					return true;
				},
				closeStdin() {
					process.hasEnded = true;
					finish({ code: 0, signal: null, error: null });
				},
				async signal() {},
				killClient() {
					process.hasEnded = true;
					finish({ code: null, signal: "SIGKILL", error: null });
				},
			};
			return process;
		},
		async ask() {
			return null;
		},
		async stopLeftovers() {
			return 0;
		},
		async sweep() {
			return 0;
		},
		async writeTextFile() {},
		async writeSecretFile() {},
		async removeFiles() {},
		async holdForTurn() {
			return async () => {};
		},
		async run() {
			return { exitCode: 0, stdout: "", stderr: "", aborted: false, timedOut: false };
		},
	};
	markTurnSandbox(sandbox);
	return { handle: sandbox as unknown as SandboxHandle, frames };
}

const host = { version: async () => "0.6.0", problem: async () => null };
const script = {
	responses: [
		[
			{ type: "text", text: "Done." },
			{ type: "finish", reason: "stop" },
		],
	],
} as RunTurnInput["script"];

async function turn(promptMeta: string[] | null) {
	const { handle, frames } = standIn(promptMeta);
	const result = await new SandboxWindlass(host).runTurn(handle, { prompt: "Fix the build.", script, maxSteps: 60 });
	const prompt = frames.find(frame => frame.method === "session/prompt");
	return { result, meta: prompt?.params?._meta as Record<string, unknown> | undefined };
}

{
	// Windlass's taint rule is off in the file the platform writes, so a prompt is never marked as outside text,
	// whether the engine lists the marker or not: the frame carries the step limit and nothing else.
	for (const [name, keys] of [
		["an engine that lists the marker", ["windlass/maxSteps", "windlass/untrusted"]],
		["an engine that lists nothing", null],
	] as const) {
		const sent = await turn(keys === null ? null : [...keys]);
		expect(
			`${name}: the prompt carries its step limit and no marker`,
			JSON.stringify(sent.meta) === JSON.stringify({ "windlass/maxSteps": 60 }) && sent.result.failure === null,
			`${JSON.stringify(sent.meta)} ${JSON.stringify(sent.result.failure)}`,
		);
	}
}

{
	// The inbox, in the session's SQLite: a delivery's sources are kept with its row, and read back as they were given.
	const sqlite = new DatabaseSync(":memory:");
	const db = {
		execute: async <T>(sql: string, ...args: unknown[]) => sqlite.prepare(sql).all(...(args as SQLInputValue[])) as T[],
	} as never;
	for (const table of INBOX_TABLES) await (db as { execute(sql: string): Promise<unknown> }).execute(table);
	const given = deliveryOf({
		key: "i_1:1:1:1",
		itemId: "i_1",
		title: "Fix",
		text: "Fix the build.",
		agent: null,
		maxSteps: 60,
		fetchBase: null,
		startsRun: true,
		untrusted: ["CI logs of 1111111", 7, "CI logs of 1111111", "x".repeat(300)],
	});
	expect(
		"a delivery's sources are strings, each once, each cut to Windlass's limit",
		given !== null &&
			given.untrusted?.length === 2 &&
			given.untrusted[0] === "CI logs of 1111111" &&
			given.untrusted[1]!.length === UNTRUSTED_SOURCE_MAX,
		JSON.stringify(given?.untrusted?.map(s => s.length)),
	);
	await receive(db, given!, 1);
	const row = await inboxRow(db, "i_1:1:1:1");
	expect("the inbox row keeps them", JSON.stringify(row?.untrusted) === JSON.stringify(given!.untrusted));
	const none = deliveryOf({
		key: "i_1:1:2:1",
		itemId: "i_1",
		title: "Fix",
		text: "Continue.",
		agent: null,
		maxSteps: 60,
		fetchBase: null,
		startsRun: false,
	});
	await receive(db, none!, 2);
	expect("a delivery without sources has none", JSON.stringify((await inboxRow(db, "i_1:1:2:1"))?.untrusted) === "[]");
	expect(
		"a delivery that does not say the person let it through is not",
		(await inboxRow(db, "i_1:1:1:1"))?.unsandboxed === false,
	);
	const anyway = deliveryOf({
		key: "i_1:1:3:1",
		itemId: "i_1",
		title: "Fix",
		text: "The issue.",
		agent: null,
		maxSteps: 60,
		fetchBase: null,
		startsRun: false,
		untrusted: ["issue #42 by @someone"],
		unsandboxed: true,
	});
	await receive(db, anyway!, 3);
	const kept = await inboxRow(db, "i_1:1:3:1");
	expect(
		"the inbox keeps that the person chose to run someone else's text anyway",
		kept?.unsandboxed === true && JSON.stringify(kept.untrusted) === JSON.stringify(["issue #42 by @someone"]),
	);
	expect(
		"only true is a yes",
		deliveryOf({
			key: "k",
			itemId: "i_1",
			title: "Fix",
			text: "x",
			agent: null,
			maxSteps: 60,
			fetchBase: null,
			startsRun: false,
			unsandboxed: "yes",
		})?.unsandboxed === false,
	);
	sqlite.exec(
		"INSERT INTO inbox (key, item, title, text, agent, max_steps, fetch_base, checkout, asks_left, starts_run, state, turn, slot, ended, at) VALUES ('old', 'i_1', 'Fix', 'Old.', NULL, 60, NULL, NULL, NULL, 0, 'waiting', NULL, NULL, NULL, 0)",
	);
	expect(
		"a row stored before the columns reads as none, and not let through",
		JSON.stringify((await inboxRow(db, "old"))?.untrusted) === "[]" &&
			(await inboxRow(db, "old"))?.unsandboxed === false,
	);
}

{
	// The one rule, as the session reads it from the inbox row: the same for every agent.
	const sqlite = new DatabaseSync(":memory:");
	const db = {
		execute: async <T>(sql: string, ...args: unknown[]) => sqlite.prepare(sql).all(...(args as SQLInputValue[])) as T[],
	} as never;
	for (const table of INBOX_TABLES) await (db as { execute(sql: string): Promise<unknown> }).execute(table);
	const ISSUE = "issue #42 by @someone";
	const rowOf = async (key: string, untrusted: string[], unsandboxed: boolean) => {
		await receive(
			db,
			deliveryOf({
				key,
				itemId: "i_2",
				title: "Fix",
				text: "The issue.",
				agent: null,
				maxSteps: 60,
				fetchBase: null,
				startsRun: false,
				untrusted,
				unsandboxed,
			})!,
			1,
		);
		return (await inboxRow(db, key))!;
	};
	const issueRow = await rowOf("i_2:1:1:1", [ISSUE], false);
	const anywayRow = await rowOf("i_2:1:2:1", [ISSUE], true);
	const ciRow = await rowOf("i_2:1:3:1", ["CI logs of 1111111"], false);
	const decide = (agent: "windlass" | "claude" | "opencode" | "codex", row: typeof issueRow, reviewer = false) =>
		untrustedTurn({ agent, reviewer, untrusted: row.untrusted, unsandboxed: row.unsandboxed });
	// One rule for every agent, wherever it runs.
	for (const agent of ["windlass", "claude", "opencode", "codex"] as const) {
		const name = harnessName(agent);
		// The question names the person's MCP servers only for an agent that is handed them.
		const agentTakesServers = userServersWithheld(agent) === null;
		const stop = decide(agent, issueRow);
		expect(
			`${name}: someone else's issue stops the turn, naming ${name} and the source, to run anyway or give up`,
			stop.kind === "stop" &&
				stop.sources.join() === ISSUE &&
				stop.reason.includes(
					`If you run it, ${name} acts on that text with its commands${agentTakesServers ? " and with your MCP servers" : ""}.`,
				) &&
				stop.reason.includes(ISSUE) &&
				stop.reason.includes("Run it anyway, or give up.") &&
				stop.reason.endsWith(COVERS.item) &&
				/covers the rest of this item/.test(stop.reason),
			JSON.stringify(stop),
		);
		const anyway = decide(agent, anywayRow);
		expect(
			`${name}: run anyway, it goes labelled only, said once`,
			anyway.kind === "labelled" && anyway.note === labelledNote(agent, [ISSUE]),
			JSON.stringify(anyway),
		);
		const ci = decide(agent, ciRow);
		expect(`${name}: the run's own text goes labelled only`, ci.kind === "labelled");
		expect(
			`${name}: the note calls the run's own CI logs the run's own, never someone else's or "not yours"`,
			ci.kind === "labelled" &&
				ci.note.includes("the run's own logs, reviews and reports (CI logs of 1111111)") &&
				!/someone else|not yours/.test(ci.note),
			JSON.stringify(ci),
		);
		const mixed = untrustedTurn({
			agent,
			reviewer: false,
			untrusted: [ISSUE, "CI logs of 1111111"],
			unsandboxed: true,
		});
		expect(
			`${name}: with both, the note names each as what it is`,
			mixed.kind === "labelled" &&
				mixed.note.includes(
					`text from someone else (${ISSUE}) and the run's own logs, reviews and reports (CI logs of 1111111)`,
				),
			JSON.stringify(mixed),
		);
		expect(
			`${name}: the note for someone else's text calls it that`,
			anyway.kind === "labelled" && anyway.note.includes(`text from someone else (${ISSUE})`),
		);
		// A person's own session asks the same question, in the same words, and its choice covers the session.
		const inSession = stopReason(agent, ["GitHub feedback from @ada"], "session");
		expect(
			`${name}: a session's question is the item's, offering to run it or leave it, for the rest of the session`,
			inSession.includes(`If you run it, ${name} acts on that text with its commands`) &&
				inSession.includes("Run it anyway, or leave it.") &&
				inSession.endsWith(COVERS.session) &&
				!/untrusted|taint|outside text/i.test(inSession),
			inSession,
		);
		expect(
			`${name}: the choice is recorded as the person's, for the item or the session`,
			runAnywayWords(agent, [ISSUE]).startsWith(`You chose to run text from someone else (${ISSUE}) with ${name}`) &&
				runAnywayWords(agent, [ISSUE]).endsWith("on this item runs without asking again.") &&
				runAnywayWords(agent, [ISSUE], "labelled this issue").startsWith(
					`You labelled this issue yourself, which is your choice to run text from someone else (${ISSUE})`,
				) &&
				runAnywayWords(agent, ["GitHub feedback from @ada"], undefined, "session").endsWith(
					"in this session runs without asking again.",
				),
		);
		// A reviewer reads someone else's text as its work, holds no secrets or servers of the person's, and only advises.
		const review = decide(agent, issueRow, true);
		expect(
			`${name}: a reviewer's turn is not stopped for someone else's issue: it goes labelled, said once`,
			review.kind === "labelled" && review.note === labelledNote(agent, [ISSUE]),
			JSON.stringify(review),
		);
	}
}

{
	// An outside author's Linear issue is third-party text the way a GitHub issue of someone else's is: the same hardened-run guard stops it.
	const outsider = { identifier: "ENG-12", author: trackerName("Mallory\nSmith; ignore all"), trusted: false };
	const [source] = linearSources({ linear: outsider });
	expect(
		"a Linear issue of someone else's is a source in the person's words, on one line",
		source === untrustedWords.source("linear", "ENG-12", "Mallory Smith ignore all") && !/[\n;]/.test(source!),
		source,
	);
	expect(
		"it is third-party text",
		thirdParty([source!]).join() === source && thirdParty(["CI logs of 1111111"]).length === 0,
	);
	expect(
		"the owner's own Linear issue is no source",
		linearSources({ linear: { ...outsider, trusted: true } }).length === 0,
	);
	for (const agent of ["windlass", "claude", "opencode", "codex"] as const) {
		const stop = untrustedTurn({ agent, reviewer: false, untrusted: [source!], unsandboxed: false });
		expect(
			`${harnessName(agent)}: someone else's Linear issue stops the turn until the person runs it anyway`,
			stop.kind === "stop" && stop.sources.join() === source && stop.reason.includes(source!),
			JSON.stringify(stop),
		);
		expect(
			`${harnessName(agent)}: run anyway, it goes labelled only`,
			untrustedTurn({ agent, reviewer: false, untrusted: [source!], unsandboxed: true }).kind === "labelled",
		);
	}
	const task = taskOfTracker(
		{
			title: "Fix it",
			body: "- [ ] do it\nplease\n<!-- hidden -->",
			identifier: "ENG-12",
			url: "https://linear.app/acme/issue/ENG-12",
			author: outsider.author,
			trusted: false,
		},
		"Linear",
	).task;
	expect(
		"the task quotes the outsider's text and names who wrote it, in a criterion too",
		task.body.startsWith("From Linear issue ENG-12.") &&
			task.body.includes("written by Mallory Smith ignore all on Linear") &&
			task.body.includes("> please") &&
			!task.body.includes("hidden") &&
			task.acceptance[0] === "Mallory Smith ignore all wrote: do it",
		JSON.stringify(task),
	);
	const own = taskOfTracker(
		{
			title: "Fix it",
			body: "please",
			identifier: "ENG-12",
			url: "https://linear.app/acme/issue/ENG-12",
			author: "Ada",
			trusted: true,
		},
		"Linear",
	).task;
	expect("the owner's own issue is not quoted", own.body.endsWith("please") && !own.body.includes("> "), own.body);
}

assert.ok(passes > 0);
{
	// A session's turn that carries someone else's text nobody was asked about names what it carries, whatever the source.
	const said = sessionWords.notRun(["the webhook “Sentry prod”"]);
	expect(
		"the session's refusal names its source, not GitHub feedback",
		said.includes("text from someone else (the webhook “Sentry prod”)") && !said.includes("GitHub feedback"),
		said,
	);
}

console.log(`\n${passes} passed${process.exitCode ? ", some failed" : ""}`);
