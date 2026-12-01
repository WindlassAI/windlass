/**
 * Where a repository stands in onboarding, from its page's view: one word the setup card, the Home card
 * and the repository rows switch on, so they never disagree.
 *
 * - "new": nothing has run yet.
 * - "running": setup is running now.
 * - "review": the guide pull request is open and waits for the user.
 * - "failed": the latest run ended with an error (refused, interrupted, a push that may not have completed) and no
 *   guide pull request is open.
 * - "closed": the last guide pull request was closed without merging, so no guide reached the default branch.
 * - "ready": the latest run finished without an error, and its guide pull request was merged or none was needed
 *   (the guides on the default branch were already up to date).
 */
import type { GithubId, RepositoryView } from "@contract";
import { SETUP_PROGRESS, type SetupProgress } from "../../../server/src/factory/readiness";

export type OnboardingStage = "new" | "running" | "review" | "failed" | "closed" | "ready";

export function onboardingStage(view: Pick<RepositoryView, "readiness" | "knowledge">): OnboardingStage {
	const { run, runError } = view.readiness;
	if (run === "running") return "running";
	const pull = view.knowledge.publication?.pull;
	if (pull?.state === "open" || pull?.state === "draft") return "review";
	if (run === "new") return "new";
	// A finished run that has an error left no guide (a guide pull request still open is "review" above).
	if (runError) return "failed";
	if (pull?.state === "closed") return "closed";
	return "ready";
}

/** Stages Home offers to set up: nothing has run, or setup ran and left no guide on the default branch. */
export const NEEDS_SETUP: readonly OnboardingStage[] = ["new", "failed", "closed"];

/** The chip a repository's head and rows show for each stage. */
export const STAGE_CHIP: Record<OnboardingStage, { label: string; tone: "warn" | "accent" | "ok" }> = {
	new: { label: "Needs onboarding", tone: "warn" },
	running: { label: "Setting up", tone: "accent" },
	review: { label: "Guide to review", tone: "accent" },
	failed: { label: "Setup failed", tone: "warn" },
	closed: { label: "Guide not merged", tone: "warn" },
	ready: { label: "Ready", tone: "ok" },
};

const STEP_TITLES: Record<SetupProgress, string> = {
	install: "Install on a fresh checkout",
	checks: "Run the checks",
	learn: "Learn how the code fits together",
	guide: "Write the guide and open a pull request",
};

/** The steps the card lists: the ones a running setup reports (`SETUP_PROGRESS`), in its order, each with its title. */
export const ONBOARDING_STEPS = SETUP_PROGRESS.map(id => ({ id, title: STEP_TITLES[id] }));

const DISMISSED = "wlp.onboarding.dismissed";

/** Repositories whose Home card the user put off, kept in this browser only. */
export function dismissedRepositories(): string[] {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED) ?? "[]");
		return Array.isArray(parsed) ? parsed.map(String) : [];
	} catch {
		return [];
	}
}

export function dismissRepository(id: GithubId): void {
	try {
		localStorage.setItem(DISMISSED, JSON.stringify([...new Set([...dismissedRepositories(), String(id)])]));
	} catch {
		// Private windows may refuse storage: the card then comes back next visit.
	}
}
