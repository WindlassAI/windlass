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

export interface SetupDiagnosis {
	skills: { filings: SkillFiling[]; kept: number; droppedByReview: { path: string; reason: string }[] };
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
/** A setup commit that reached its branch when GitHub then opened or updated no pull request: the next run takes it up. */
export interface SetupUnopened {
	branch: string;
	head: string;
	files: string[];
	linkedToClaude?: boolean;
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
	/** A push of an earlier run that opened no pull request (`SetupUnopened`). */
	unopened?: SetupUnopened | null;
	answers?: Record<string, "keep" | "drop">;
}
