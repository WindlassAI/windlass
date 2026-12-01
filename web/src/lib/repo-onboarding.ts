/**
 * Where a repository stands in onboarding, from its page's view: one word the setup card, the repository head
 * and the onboarding card switch on, so they never disagree. The server answers the same for every repository at
 * once (`repositoryStages`), for the Factory's rows.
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
import type { GithubId, OnboardingStage, RepositoryStage, RepositoryView } from "@contract";
import { SETUP_PROGRESS, type SetupProgress } from "../../../server/src/factory/readiness";

export type { OnboardingStage };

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

/** Stages the onboarding card offers to set up: nothing has run, or setup ran and left no guide on the default branch. */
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

/** The trust levels a repository climbs once setup passes, lowest first. */
export const TRUST_LEVELS = ["Ask first", "Small plans", "Full plans", "Proven"] as const;

/** The level a repository's agents have earned, in the setup card's words; null below the first ("Not ready"). */
export function trustLevel(view: Pick<RepositoryView, "readiness">): (typeof TRUST_LEVELS)[number] | null {
	const level = view.readiness.latest?.level;
	return TRUST_LEVELS.find(one => one === level) ?? null;
}

/** Why agents still ask first once the guide is in: what is missing or not passing, one case each. */
export function trustBlocker(view: Pick<RepositoryView, "saved">): string {
	if (!view.saved.setup)
		return view.saved.checks
			? "Save a setup command, then run setup again so agents can earn more trust here."
			: "Save a setup command and a check, then run setup again so agents can earn more trust here.";
	if (!view.saved.checks)
		return "Save a check, such as the test command your CI runs, then run setup again so agents can earn more trust here.";
	return "Your saved setup command and checks have not both passed yet. Fix what fails, then run setup again so agents can earn more trust here.";
}

/** A setup the Factory shows as a row: one that runs, or one whose guide waits for review. */
export type ShownSetup = RepositoryStage & { stage: "running" | "review" };

/** The setups `stage` puts among the Factory's rows: in progress while running, under Needs you in review. */
export function setupsAt(stages: readonly RepositoryStage[], stage: ShownSetup["stage"]): ShownSetup[] {
	return stages.filter((setup): setup is ShownSetup => setup.stage === stage);
}

/** A setup's title, its one line, and while it runs the step it is on (0-based; -1 before the session says). */
export function setupWords(setup: Pick<ShownSetup, "id" | "name" | "stage" | "step" | "pull">): {
	title: string;
	line: string;
	step: number;
} {
	const name = setup.name ?? `Repository ${setup.id}`;
	if (setup.stage === "running") {
		const step = ONBOARDING_STEPS.findIndex(one => one.id === setup.step);
		return {
			title: `Setting up ${name}`,
			line:
				step < 0
					? "Starting on a fresh checkout"
					: `Step ${step + 1} of ${ONBOARDING_STEPS.length} · ${ONBOARDING_STEPS[step]!.title}`,
			step,
		};
	}
	return {
		title: `Guide to review · ${name}`,
		line: setup.pull
			? `Its guide pull request #${setup.pull.number} waits for you: agents use the guide once it is merged.`
			: "Its guide waits for your review.",
		step: -1,
	};
}

const DISMISSED = "wlp.onboarding.dismissed";

/** Repositories whose onboarding card the user put off, kept in this browser only. */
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
