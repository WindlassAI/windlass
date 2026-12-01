import type { CheckConclusion } from "../contract.js";

export const VERIFIED_NAME = "windlass/verified";
export type CheckRunUpdate = {
	external_id: string;
	details_url: string;
	started_at: string;
	output: { title: string; summary: string };
} & (
	| { status: "in_progress" }
	// "neutral" is a run that judged nothing; GitHub counts it as passed where the check is required.
	| { status: "completed"; conclusion: CheckConclusion | "neutral"; completed_at: string }
);
