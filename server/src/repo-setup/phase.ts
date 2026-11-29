import type { AcpUpdate, WindlassEvent } from "../contract.js";
import { redact } from "../github/redact.js";
import type { RunTurnInput, RunTurnResult, TurnPublishRequest } from "../sandbox/api.js";
import { skillPath } from "./guide-check.js";
import { privateLine, skillFrontmatter } from "./filing.js";
import type { SetupDiagnosis, SetupNote, SkillFiling } from "./types.js";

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
 * How many filings one phase checks. Over MCP any process in the sandbox may call the tool, so this bounds what
 * calls can make the platform do (each check reads the repository at GitHub), and when it is reached the diagnosis
 * says so, and that the calls may not all be the agent's. The first filing that passes closes the phase.
 */
export const SETUP_FILINGS = 10;

export class SetupPhase {
	leftOut: string[] = [];
	readonly skills: SetupDiagnosis["skills"] = { filings: [], kept: 0, droppedByReview: [] };
	private phase: SetupDiagnosis["phase"] = "draft";
	private offered = false;
	private readonly calls = new Map<string, string | null>();
	private lastMessage: string | null = null;
	private outcome = "failed";
	private stopReason: string | null = null;
	private noteLines: string[] = [];
	private seq = 0;
	private checked = 0;
	private limited = false;
	private overMcp = false;
	private reviewVia: "mcp" | "host" | null = null;

	constructor(
		private readonly model: string,
		private readonly redactSaved: (text: string) => string,
	) {}

	setNotes(notes: SetupNote[]) {
		this.noteLines = notes
			.flatMap(note => [note.label, ...note.text.split(/\r?\n/)])
			.map(s => s.trim())
			.filter(Boolean);
	}

	clean(text: string, limit = 240) {
		const scrubbed = redact(this.redactSaved(text));
		if (
			privateLine(scrubbed, { owner: "", host: "github.com", read: new Map(), redact: s => s }) ||
			this.noteLines.some(line => scrubbed.includes(line))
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
				description: this.clean(
					typeof description === "string" ? description : (lines.find(line => /^(?:description:|# )/.test(line)) ?? ""),
				),
				body: this.clean(body.join("\n"), 300),
				outcome: "dropped",
				reason: "The review did not finish.",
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
				const drops = [...f.staticallyRejected, ...f.droppedBySmoke];
				const proposals = f.proposals.map(p => ({
					...p,
					path: this.clean(p.path),
					reason: this.clean(drops.find(d => d.path === p.path)?.reason ?? f.refused ?? p.reason),
				}));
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
			toolOffered: this.offered,
			attempts: this.calls.size,
			...(this.limited && { callLimit: this.limitText() }),
			...(this.reviewVia === "mcp" && { reviewOverMcp: true }),
			...(this.leftOut.length > 0 && { leftOut: this.leftOut }),
			rejections: [...this.calls.values()].filter((s): s is string => s !== null),
			lastMessage: this.lastMessage,
			outcome: this.outcome,
			stopReason: this.stopReason,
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
				const reason = this.clean(error instanceof Error ? error.message : "Check the filing format.");
				this.calls.set(id, reason);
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
		this.stopReason = this.clean(result.failure?.reason ?? result.stopReason ?? "") || null;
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
			throw Error(
				agent +
					(reviewing ? " stopped without filing a review." : " stopped without proposing any guides.") +
					" Run setup again.",
			);
		}
		if (reviewing) this.reviewVia = via;
		return { filed: filing, result, via };
	}
}
