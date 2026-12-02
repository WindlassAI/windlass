import type { PullRequestInfo } from "../contract.js";

export interface SkillFiling {
	phase: "draft" | "revision";
	proposed: number;
	proposals: { path: string; description: string; body: string; outcome: "kept" | "dropped"; reason: string }[];
	staticallyRejected: { path: string; reason: string }[];
	smokeTested: number;
	droppedBySmoke: { path: string; reason: string }[];
	kept: number;
	refused?: string;
	refusedLines?: { path: string; line: number; text: string; reason: string }[];
}

/** The read-only wiring pass before the draft: what it found, or why it did not run. */
export interface WiringDiagnosis {
	outcome: "ran" | "skipped" | "failed" | "timed_out";
	reason?: string;
	/**
	 * `tools`: Windlass ran it with only `ls` and `read`. `instruction`: an ACP agent ran it with its own tools, shell
	 * included, and was only told to read (wiring.ts `wiringReadOnly`). Absent when the pass was skipped before a turn.
	 */
	readOnly?: "tools" | "instruction";
	/** Notes the agent returned, kept with resolving evidence, and dropped. */
	notes: { returned: number; kept: number; dropped: number };
	ms: number;
}

export interface SetupDiagnosis {
	skills: { filings: SkillFiling[]; kept: number; droppedByReview: { path: string; reason: string }[] };
	wiring?: WiringDiagnosis;
	leftOut?: string[];
	phase: "draft" | "review" | "revision";
	model: string;
	toolOffered: boolean;
	attempts: number;
	/** Set when a phase reached its call limit (`SETUP_FILINGS`), saying so and who may have made the calls. */
	callLimit?: string;
	/** A draft or revision was filed over MCP, where any process in the sandbox may have filed it, not only the drafting agent. */
	draftOverMcp?: true;
	/** The review was filed over MCP, where any process in the sandbox may have filed it: it is not an independent check. */
	reviewOverMcp?: true;
	rejections: string[];
	lastMessage: string | null;
	outcome: string;
	stopReason: string | null;
	/** The agent's permission requests that were refused without anyone being asked (`RunTurnResult.acp.refused`). */
	refusedAsks?: number;
}
export type Verdict = "team" | "personal" | "private" | "secret" | "stale" | "question" | "duplicate";
export interface NoteUse {
	path: string;
	line: number;
	evidence: string;
}
export interface NoteDecision {
	noteId: string;
	verdict: Verdict;
	reason: string;
	uses: NoteUse[];
	question?: string;
}
export interface SetupNote extends NoteInput {
	id: string;
	decision?: NoteDecision;
}
export interface NoteInput {
	label: string;
	text: string;
}
export interface GuideCheckStatus {
	enabled: boolean;
	result: { conclusion: "failure" | "success"; title: string; url: string } | null;
}
export interface SetupPublication {
	head?: string;
	linkedToClaude?: boolean;
	pull: PullRequestInfo;
	files: string[];
}
export interface SetupKnowledge {
	notes: SetupNote[];
	publication: SetupPublication | null;
}
export interface DraftRequest {
	areas: string[];
	later: number;
	noteIds: string[];
	previous: SetupPublication | null;
	answers?: Record<string, "keep" | "drop">;
	/** False when this server drafts no skills (WLP_REPO_SETUP_SKILLS); absent means skills are drafted. */
	skills?: boolean;
}
