import type { AcpUpdate, WindlassEvent } from "../contract.js";
import { redact } from "../github/redact.js";
import type { RunTurnInput, RunTurnResult, TurnPublishRequest } from "../sandbox/api.js";
import { skillPath } from "./guide-check.js";
import { FilingRefusal, privateLine, skillFrontmatter } from "./filing.js";
import type { SetupDiagnosis, SetupNote, SkillFiling, WiringDiagnosis } from "./types.js";

/** A proposed skill's reason until its filing is refused, a check drops it or the review decides. */
export const PENDING_REVIEW = "Setup stopped before this skill was reviewed.";

/**
 * What a setup draft's turn keeps of an ACP agent's update: its usage, by these fields alone, and nothing else. The
 * agent reads the owner's sealed notes, so its messages, thoughts, tool calls, plans and titles may quote them;
 * none is stored, streamed or used for the session's title (Windlass's events are cut the same way).
 */
export function setupAccounting(update: AcpUpdate): AcpUpdate | null {
	if (update.sessionUpdate !== "usage_update") return null;
	const { used, size, cost, rateLimit, fiveHourUsedPct } = update;
	return {
		sessionUpdate: "usage_update",
		used,
		size,
		...(cost !== undefined && { cost }),
		...(rateLimit !== undefined && { rateLimit }),
		...(fiveHourUsedPct !== undefined && { fiveHourUsedPct }),
	};
}

/**
 * How many filings one phase checks. Over MCP any process in the sandbox may call the tool, so this bounds the
 * checks calls can make the platform run, and when it is reached the diagnosis says so, and that the calls may not
 * all be the agent's. What they read at GitHub is bounded by the turn whatever the count (publish.ts, `SetupScan`).
 * The first filing that passes closes the phase.
 */
export const SETUP_FILINGS = 10;

/** What is shown in place of a filed line or skill text while notes are selected for the run (`SetupPhase.filed`). */
export const FILED_TEXT_WITHHELD = "Not shown: notes were selected for this run.";

/** A quote of a note line this long (whitespace and case aside) is taken for one (`SetupPhase.clean`). */
const QUOTE = 20;
const QUOTE_STEP = 8;
const folded = (text: string) => text.toLowerCase().replace(/\s+/g, " ");

export class SetupPhase {
	leftOut: string[] = [];
	wiring: WiringDiagnosis | undefined;
	readonly skills: SetupDiagnosis["skills"] = { filings: [], kept: 0, droppedByReview: [] };
	private phase: SetupDiagnosis["phase"] = "draft";
	private offered = false;
	private readonly calls = new Map<string, string | null>();
	private lastMessage: string | null = null;
	private outcome = "failed";
	private stopReason: string | null = null;
	private unanswered = 0;
	private noteLines: string[] = [];
	/** Pieces of the note lines, `QUOTE` long, at every `QUOTE_STEP`th offset: any shared run of `QUOTE + QUOTE_STEP - 1` holds one. */
	private notePieces = new Set<string>();
	private seq = 0;
	private checked = 0;
	private limited = false;
	private overMcp = false;
	private reviewVia: "mcp" | "host" | null = null;
	private draftOverMcp = false;

	constructor(
		private readonly model: string,
		private readonly redactSaved: (text: string) => string,
	) {}

	setNotes(notes: SetupNote[]) {
		this.noteLines = notes
			.flatMap(note => [note.label, ...note.text.split(/\r?\n/)])
			.map(s => s.trim())
			.filter(Boolean);
		this.notePieces = new Set(
			this.noteLines.flatMap(line => {
				const text = folded(line);
				const pieces: string[] = [];
				for (let at = 0; at + QUOTE <= text.length; at += QUOTE_STEP) pieces.push(text.slice(at, at + QUOTE));
				return pieces;
			}),
		);
	}

	/**
	 * Whether `text` holds a whole note line, or a run of one of `QUOTE + QUOTE_STEP - 1` characters or more. The wiring
	 * pass drops notes that do (review.ts): only the draft may classify the owner's notes.
	 */
	quotesNotes(text: string) {
		if (this.noteLines.some(line => text.includes(line))) return true;
		if (!this.notePieces.size) return false;
		const plain = folded(text);
		for (let at = 0; at + QUOTE <= plain.length; at++)
			if (this.notePieces.has(plain.slice(at, at + QUOTE))) return true;
		return false;
	}

	/**
	 * Text of a filing (a refused line, a skill's description or body) for what is stored and shown outside it: none
	 * while notes are selected for the run, since a line may quote part of one, else `clean`.
	 */
	filed(text: string, limit = 240) {
		return this.noteLines.length ? FILED_TEXT_WITHHELD : this.clean(text, limit);
	}

	clean(text: string, limit = 240) {
		const scrubbed = redact(this.redactSaved(text));
		if (
			privateLine(scrubbed, { owner: "", host: "github.com", read: new Map(), redact: s => s }) ||
			this.quotesNotes(scrubbed)
		)
			return "[redacted]";
		return scrubbed
			.replace(/[\x00-\x1f\x7f]+/g, " ")
			.trim()
			.slice(0, limit);
	}

	begin(phase: SetupDiagnosis["phase"]) {
		this.phase = phase;
		this.calls.clear();
		this.offered = false;
		this.lastMessage = null;
		this.outcome = "failed";
		this.stopReason = null;
		this.unanswered = 0;
		this.checked = 0;
		this.limited = false;
		this.overMcp = false;
	}

	/** What the diagnosis says of a phase that reached `SETUP_FILINGS`. */
	private limitText() {
		return this.overMcp
			? `The call limit of ${SETUP_FILINGS} filings was reached. Any process in the sandbox may have made the calls, not only the agent.`
			: `The agent reached the call limit of ${SETUP_FILINGS} filings.`;
	}

	startSkillFiling(files: unknown, revision: boolean): SkillFiling {
		const candidates = Array.isArray(files)
			? files.filter(f => f?.kind === "skill" || (typeof f?.path === "string" && skillPath.test(f.path)))
			: [];
		const proposals: SkillFiling["proposals"] = candidates.map(f => {
			const lines: string[] = typeof f.content === "string" ? f.content.split(/\r?\n/) : [];
			const parsed = skillFrontmatter(lines);
			const body = parsed ? lines.slice(parsed.end + 1) : lines;
			const description = parsed?.header?.description;
			return {
				path: typeof f.path === "string" ? f.path : "(invalid skill path)",
				description: this.filed(
					typeof description === "string" ? description : (lines.find(line => /^(?:description:|# )/.test(line)) ?? ""),
				),
				body: this.filed(body.join("\n"), 300),
				outcome: "dropped",
				reason: PENDING_REVIEW,
			};
		});
		const filing: SkillFiling = {
			phase: revision ? "revision" : "draft",
			proposed: proposals.length,
			proposals,
			staticallyRejected: [],
			smokeTested: 0,
			droppedBySmoke: [],
			kept: 0,
		};
		this.skills.filings.push(filing);
		return filing;
	}

	diagnosis(): SetupDiagnosis {
		const cleanDrop = ({ path, reason }: { path: string; reason: string }) => ({
			path: this.clean(path),
			reason: this.clean(reason),
		});
		const skills = {
			kept: this.skills.kept,
			droppedByReview: this.skills.droppedByReview.map(cleanDrop),
			filings: this.skills.filings.map(f => {
				const proposals = f.proposals.map(p => ({ ...p, path: this.clean(p.path), reason: this.clean(p.reason) }));
				return {
					...f,
					proposals,
					staticallyRejected: f.staticallyRejected.map(cleanDrop),
					droppedBySmoke: f.droppedBySmoke.map(cleanDrop),
				};
			}),
		};
		return {
			skills,
			phase: this.phase,
			model: this.clean(this.model),
			...(this.wiring && {
				wiring: { ...this.wiring, ...(this.wiring.reason && { reason: this.clean(this.wiring.reason) }) },
			}),
			toolOffered: this.offered,
			attempts: this.calls.size,
			...(this.limited && { callLimit: this.limitText() }),
			...(this.draftOverMcp && { draftOverMcp: true }),
			...(this.reviewVia === "mcp" && { reviewOverMcp: true }),
			...(this.leftOut.length > 0 && { leftOut: this.leftOut }),
			rejections: [...this.calls.values()].filter((s): s is string => s !== null),
			lastMessage: this.lastMessage,
			outcome: this.outcome,
			stopReason: this.stopReason,
			...(this.unanswered > 0 && { unanswered: this.unanswered }),
		};
	}

	async file<T>(
		input: RunTurnInput,
		run: (input: RunTurnInput) => Promise<RunTurnResult>,
		check: (args: TurnPublishRequest["arguments"], signal: AbortSignal) => T | Promise<T>,
	) {
		const reviewing = this.phase === "review";
		const agent = reviewing ? "The reviewing agent" : "The drafting agent";
		const tool = reviewing ? "file_repo_setup_review" : "file_repo_setup";
		let filing: T | undefined;
		let checking = false;
		let via = "host" as "mcp" | "host";
		const handle = async (call: TurnPublishRequest, withdrawn: AbortSignal) => {
			// An MCP call may come without an id: each is still its own attempt.
			const id = call.callId ? call.messageId + "/" + call.callId : "call-" + ++this.seq;
			this.calls.set(id, null);
			if (call.via === "mcp") this.overMcp = true;
			const signal = AbortSignal.any([input.signal!, withdrawn]);
			const refuse = (reason: string) => {
				this.calls.set(id, reason);
				return reason;
			};
			if (filing !== undefined || signal.aborted) return refuse("This filing is closed.");
			if (checking) return refuse("Another filing is being checked. Call " + tool + " again once it is answered.");
			if (this.checked >= SETUP_FILINGS) {
				this.limited = true;
				return refuse(this.limitText());
			}
			this.checked++;
			checking = true;
			try {
				const checked = await check(call.arguments, signal);
				signal.throwIfAborted();
				filing = checked;
				via = call.via ?? "host";
				return reviewing ? "Review filed. End the turn." : "Guides filed. End the turn.";
			} catch (error) {
				// The agent is told the precise reason; the diagnosis keeps the one without filed text (`FilingRefusal`).
				const reason = this.clean(error instanceof Error ? error.message : "Check the filing format.");
				this.calls.set(id, error instanceof FilingRefusal ? this.clean(error.stored) : reason);
				return "Filing refused. " + reason + " Correct the filing and call " + tool + " again.";
			} finally {
				checking = false;
			}
		};
		const result = await run({
			...input,
			onHostTools: names => {
				this.offered = names.includes(tool);
			},
			// Windlass's events say what the agent wrote and called; another agent's calls are seen by `handle` alone.
			...(input.onEvent && {
				onEvent: (event: WindlassEvent) => {
					const data = event.data;
					if (event.type === "text.ended" && typeof data?.text === "string")
						this.lastMessage = this.clean(data.text, 300);
					if (data && typeof data.callId === "string") {
						const id = data.messageId + "/" + data.callId;
						if (event.type === "tool.called" && data.name === tool && !this.calls.has(id)) this.calls.set(id, null);
						if (event.type === "tool.settled" && data.outcome !== "success" && this.calls.has(id))
							this.calls.set(
								id,
								this.clean(typeof data.output === "string" ? data.output : "Windlass refused the call."),
							);
					}
					input.onEvent?.(event);
				},
			}),
			...(reviewing ? { onSetupReview: handle } : { onSetup: handle }),
		});
		const timeout = result.timedOut || input.signal?.reason?.name === "TimeoutError";
		this.outcome = timeout
			? "timed_out"
			: result.aborted
				? "interrupted"
				: result.failure
					? "failed"
					: String(result.summary?.outcome ?? "ended");
		// Windlass's stop reason is the result's; an ACP agent's is its `session/prompt` answer's.
		this.stopReason = this.clean(result.failure?.reason ?? result.stopReason ?? result.acp?.stopReason ?? "") || null;
		this.unanswered = result.acp?.unanswered ?? 0;
		if (timeout) throw Error(agent + " ran out of time. Run setup again.");
		if (result.aborted) throw Error(agent + " was interrupted. Run setup again.");
		if (result.failure)
			throw Error(
				agent + (this.offered ? " could not finish. " : " could not start. ") + this.clean(result.failure.message),
			);
		if (filing === undefined) {
			if (this.limited) throw Error(this.limitText() + " Run setup again.");
			const refused = this.diagnosis().rejections.at(-1);
			if (refused)
				throw Error((reviewing ? "The review was refused. " : "The proposed guides were refused. ") + refused);
			// A request to run a tool that nobody could answer is most often why the agent stopped: say so.
			const refusedAsks =
				this.unanswered === 0
					? ""
					: this.unanswered === 1
						? " One of its requests to run a tool was refused, as nobody answers them during setup."
						: ` ${this.unanswered} of its requests to run a tool were refused, as nobody answers them during setup.`;
			throw Error(
				agent +
					(reviewing
						? ` ended its turn without calling ${tool}.`
						: ` ended its turn without calling ${tool}, so no guides were proposed.`) +
					refusedAsks +
					" Run setup again.",
			);
		}
		if (reviewing) this.reviewVia = via;
		else if (via === "mcp") this.draftOverMcp = true;
		return { filed: filing, result, via };
	}
}
