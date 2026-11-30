/**
 * Where a repository stands in onboarding, from its page's view: one word the setup card, the Home card
 * and the repository rows switch on, so they never disagree.
 *
 * - "new": nothing has run yet, or the last run left no guide pull request.
 * - "running": setup is running now.
 * - "review": the guide pull request is open and waits for the user.
 * - "ready": setup finished and the guide pull request was merged or closed, or none was needed.
 */
import type { GithubId, RepositoryView } from "@contract";

export type OnboardingStage = "new" | "running" | "review" | "ready";

export function onboardingStage(view: Pick<RepositoryView, "readiness" | "knowledge">): OnboardingStage {
	const { run } = view.readiness;
	if (run === "running") return "running";
	const pull = view.knowledge.publication?.pull;
	if (pull?.state === "open" || pull?.state === "draft") return "review";
	if (run === "finished") return "ready";
	return "new";
}

/** The chip a repository's head and rows show for each stage. */
export const STAGE_CHIP: Record<OnboardingStage, { label: string; tone: "warn" | "accent" | "ok" }> = {
	new: { label: "Needs onboarding", tone: "warn" },
	running: { label: "Setting up", tone: "accent" },
	review: { label: "Guide to review", tone: "accent" },
	ready: { label: "Ready", tone: "ok" },
};

/** The steps the card lists, in order; `current` is the one a running setup is on (unknown steps show as waiting). */
export const ONBOARDING_STEPS = [
	{ id: "install", title: "Install on a fresh checkout" },
	{ id: "checks", title: "Run the checks" },
	{ id: "learn", title: "Learn how the code fits together" },
	{ id: "guide", title: "Write the guide and open a pull request" },
] as const;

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
