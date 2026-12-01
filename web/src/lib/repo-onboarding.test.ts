import type { RepositoryView } from "@contract";
import { describe, expect, it } from "vitest";
import { SETUP_PROGRESS } from "../../../server/src/factory/readiness";
import { NEEDS_SETUP, ONBOARDING_STEPS, onboardingStage, STAGE_CHIP, type OnboardingStage } from "./repo-onboarding";

type Run = RepositoryView["readiness"]["run"];
type PullState = NonNullable<RepositoryView["knowledge"]["publication"]>["pull"]["state"];

function view(run: Run, runError: string | null, pull: PullState | null, phase: string | null = null) {
	return {
		readiness: { run, runError, phase },
		knowledge: { notes: [], publication: pull ? { pull: { state: pull }, files: ["AGENTS.md"] } : null },
	} as unknown as Pick<RepositoryView, "readiness" | "knowledge">;
}

const REFUSED = "Nothing on this account pays for Claude Code on Hosted.";

const CASES: [name: string, input: ReturnType<typeof view>, stage: OnboardingStage][] = [
	["nothing has run", view("new", null, null), "new"],
	["running with no step reported", view("running", null, null), "running"],
	["running on a step", view("running", null, null, "learn"), "running"],
	["running again over an open pull request", view("running", null, "open"), "running"],
	["running again after a failed run", view("running", null, "closed"), "running"],
	["an error and no pull request", view("finished", REFUSED, null), "failed"],
	["an interrupted run and no pull request", view("finished", "The setup check was interrupted.", null), "failed"],
	["an error after a merged pull request", view("finished", REFUSED, "merged"), "failed"],
	["an error after a closed pull request", view("finished", REFUSED, "closed"), "failed"],
	["an error while a pull request is open", view("finished", "The push may not have completed.", "open"), "review"],
	["an open pull request", view("finished", null, "open"), "review"],
	["a draft pull request", view("finished", null, "draft"), "review"],
	["a pull request opened by hand before any run", view("new", null, "open"), "review"],
	["a closed, unmerged pull request", view("finished", null, "closed"), "closed"],
	["a merged pull request", view("finished", null, "merged"), "ready"],
	["finished with guides already up to date", view("finished", null, null), "ready"],
];

describe("a repository's onboarding stage", () => {
	it.each(CASES)("%s", (_name, input, stage) => {
		expect(onboardingStage(input)).toBe(stage);
	});

	it("is offered on Home only while no guide reached the default branch", () => {
		expect([...NEEDS_SETUP].sort()).toEqual(["closed", "failed", "new"]);
		for (const stage of ["failed", "closed"] as const) expect(STAGE_CHIP[stage].tone).toBe("warn");
		expect(STAGE_CHIP.ready).toEqual({ label: "Ready", tone: "ok" });
	});

	it("lists the steps the server reports, in its order", () => {
		expect(ONBOARDING_STEPS.map(step => step.id)).toEqual([...SETUP_PROGRESS]);
		for (const step of ONBOARDING_STEPS) expect(step.title).toBeTruthy();
	});
});
