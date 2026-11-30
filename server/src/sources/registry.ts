/** The capability record of each work source (types.ts). Browser-safe. */

import { SOURCE_IDS, type SourceCaps, type SourceId } from "./types.js";

const SOURCES: Record<SourceId, SourceCaps> = {
	github: {
		displayName: "GitHub",
		link: "sign in to Windlass with GitHub",
		noun: "issue",
		handle: "@",
		quickLabels: ["windlass:quick"],
		untrusted: { words: (display, author) => `issue ${display} by @${author}`, pattern: /^issue #\d+ by @/ },
	},
	gitlab: {
		displayName: "GitLab",
		link: "connect GitLab in Windlass Settings",
		noun: "issue",
		handle: "@",
		quickLabels: [],
		untrusted: { words: display => `GitLab issue ${display}`, pattern: /^GitLab issue #\d+$/ },
	},
	linear: {
		displayName: "Linear",
		link: "link your Linear account in Windlass Settings",
		noun: "issue",
		handle: "",
		quickLabels: ["windlass:quick", "windlass-quick"],
		untrusted: {
			words: (display, author) => `Linear issue ${display} by ${author}`,
			pattern: /^Linear issue [A-Za-z0-9]+-\d+ by /,
		},
	},
	jira: {
		displayName: "Jira",
		link: "link your Jira account in Windlass Settings",
		noun: "issue",
		handle: "",
		quickLabels: ["windlass:quick", "windlass-quick"],
		assignsToPerson: true,
		untrusted: {
			words: (display, author) => `Jira issue ${display} by ${author}`,
			pattern: /^Jira issue [A-Za-z0-9_]+-\d+ by /,
		},
	},
	slack: {
		displayName: "Slack",
		link: "link your Slack account in Windlass Settings",
		noun: "message",
		handle: "",
		quickLabels: [],
		untrusted: { words: () => "a Slack request", pattern: /^a Slack request$/ },
	},
	schedule: { displayName: "Schedules", link: "", noun: "run", handle: "", quickLabels: [], untrusted: null },
	webhook: {
		displayName: "Webhooks",
		link: "",
		noun: "message",
		handle: "",
		quickLabels: [],
		// `display` is the webhook's name as its owner wrote it, in quotation marks (bindings.ts).
		untrusted: { words: display => `the webhook ${display}`, pattern: /^the webhook “/ },
	},
};

export const sourceCaps = (id: SourceId): SourceCaps => SOURCES[id];

/** What a source established about who wrote one filing's text. */
export interface FilingFacts {
	/** An issue: the person who asked for it (labelled, assigned or mentioned it) is the one who opened it. */
	author?: boolean;
	/** An issue: its history, read after its text, shows nobody else changed its title or body. */
	soleAuthor?: boolean;
	/** A message: the source proved the person sent it (their linked account wrote it, or their webhook's secret signed it). */
	verified?: boolean;
}

/**
 * The one decision, for every source, of whether a filing's text is its person's own (`SourceBinding.origin.trusted`).
 * A schedule's always is. An issue is when they opened it and nobody else edited it. A message is when the source
 * proved it came from them. Everything else is text from someone else (factory/untrusted.ts).
 */
export function ownFiling(id: SourceId, facts: FilingFacts): boolean {
	const caps = SOURCES[id];
	if (!caps.untrusted) return true;
	if (caps.noun === "issue") return facts.author === true && facts.soleAuthor === true;
	return facts.verified === true;
}

/** One value per source, from its capabilities: the source word maps the web and the platform show. */
export function bySource<T>(of: (caps: SourceCaps) => T): Record<SourceId, T> {
	return Object.fromEntries(SOURCE_IDS.map(id => [id, of(SOURCES[id])])) as Record<SourceId, T>;
}

/** How the item list's filter names a source: "Linear issue", "Slack". */
export const filterWord = (caps: SourceCaps) =>
	caps.noun === "issue" ? `${caps.displayName} issue` : caps.displayName;

/** Every source by name, as a sentence lists them: "GitHub, GitLab, Linear, Jira, Slack, Schedules and Webhooks". */
export function sourceNames(): string {
	const names = SOURCE_IDS.map(id => SOURCES[id].displayName);
	return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
