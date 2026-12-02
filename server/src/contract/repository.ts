/** A repository's setup, checks, environments, network, verification, secrets and page. */

import type { EgressMode, HarnessId } from "../contract.js";
import type { GithubId } from "./github.js";
import type { HostedSize } from "./hosted-sizes.js";

/** Only the owner can set setup. It runs after clone and before the first turn as the sandbox user, outside Windlass command isolation. */
export interface RepositorySetup {
	/** The command as it is saved; "" when none is. */
	command: string;
	/** When it was last saved, ms since the epoch; null when none is saved. */
	updatedAt: number | null;
	/** How long a run may take before the platform stops it. */
	timeoutMs: number;
}

/** Windlass runs these owner-defined checks before accepting a turn. */
export interface RepositoryCheck {
	/** Letters, digits, "_", "." and "-", starting with a letter or digit; no two of a list alike. */
	name: string;
	/** Run with `bash -c` in the repository's directory. */
	command: string;
	/** How long it may run, 1 to MAX_CHECK_TIMEOUT_SECONDS; absent: Windlass's own default (120). */
	timeoutSeconds?: number;
	/** Glob patterns of changed files that make it run; absent: any change does. */
	when?: string[];
	/** Include passing output in the PR too (Windlass outputTail “always”). */
	showOutput?: boolean;
}

/** `repositoryChecks`, and what saving answers with. */
export interface RepositoryChecks {
	/** In the order they run. */
	checks: RepositoryCheck[];
	/** When the list was last saved, ms since the epoch; null when none is saved. */
	updatedAt: number | null;
}

// A repository's prepared environments (environments.ts)

/** Where an environment is kept: "hosted", or the id of one of the user's machines. */
export type EnvironmentPlace = string;
export type EnvironmentState = "building" | "retrying" | "interrupted" | "ready" | "failed" | "stale";
/** What started a build. "first_use": a session started cold where the repository has none. */
export type EnvironmentTrigger = "schedule" | "push" | "rebuild" | "change" | "first_use" | "image";
/** Why the sandbox could not run a check (factory/check-environment.ts); "code": it ran and failed on the base's code. */
export type EnvironmentFailureKind = "package_manager" | "network" | "not_found" | "code" | "setup" | "clone" | "save";

/** One saved check as a build ran it. */
export interface EnvironmentCheckResult {
	name: string;
	status: CheckStatus;
	exitCode: number | null;
	durationMs: number;
	/** The check-environment.ts kind of a failure the sandbox caused; null for a pass or a failure of the code. */
	environment: "package_manager" | "network" | "not_found" | null;
}

/** One build of an environment, as the record keeps it. */
export interface EnvironmentBuild {
	trigger: EnvironmentTrigger;
	/** Automatic retries started for this trigger. */
	retries?: number;
	/** This attempt ended before the place could report its result. */
	interrupted?: true;
	startedAt: number;
	/** When setup and the checks finished; null while it runs. For the ready part, when it was validated. */
	finishedAt: number | null;
	/** The base commit setup ran at; "" until the clone. */
	commit: string;
	/** Whether the build used the screenshots image. */
	screenshots?: true;
	/** The agent whose image it was built on: only that agent's sessions start from it. */
	agent: HarnessId;
	/** The image the sandbox was made from, as the place says it; "" where it does not (an older runner). */
	image: string;
	/** Digests of the setup command and of the checks as they were when the build started. */
	setupHash: string;
	checksHash: string;
	profile: string;
	/** Hosted, where the deployment offers sizes: the size it was built in. Its image starts only sandboxes of this size. */
	hostedSize?: HostedSize;
	checks: EnvironmentCheckResult[];
	/** Why it did not pass; null when it did or while it runs. */
	failure: { kind: EnvironmentFailureKind; check: string | null; line: string; excerpt: string } | null;
	/** A prepared image was saved. A passing setup under the minimum time keeps none: sessions then start cold, quickly. */
	snapshot: boolean;
	/** Base-code failures are reported but do not block environment promotion. */
	codeFailures?: string[];
}

/** One place's environment of a repository. */
export interface RepositoryEnvironment {
	place: EnvironmentPlace;
	/** "Hosted", or the machine's name. */
	placeName: string;
	state: EnvironmentState;
	/** The last build that passed: the one sessions start from while it is current. */
	ready: EnvironmentBuild | null;
	/** The latest build, when it is newer than `ready`. */
	attempt: EnvironmentBuild | null;
	/** Why it is stale, or why a build is waiting ("daily sandbox time is used up"); null otherwise. */
	note: string | null;
	/** When the next build is due, ms since the epoch; null when none is. */
	nextAt: number | null;
}

/** How often a repository's environments are rebuilt on a schedule: 0 is off, 24 nightly. */
export type EnvironmentSchedule = 0 | 6 | 12 | 24;
export const ENVIRONMENT_SCHEDULES: readonly EnvironmentSchedule[] = [24, 12, 6, 0];

export interface RepositoryEnvironments {
	/** Whether the deployment keeps prepared sandboxes at all, and why not when it does not. */
	available: boolean;
	unavailableReason: string | null;
	schedule: EnvironmentSchedule;
	/** Whether `schedule` was chosen, or is the default (nightly with a setup command, off without). */
	scheduleChosen: boolean;
	environments: RepositoryEnvironment[];
	/** Places a Rebuild may name that have no environment yet. */
	places: { place: EnvironmentPlace; placeName: string }[];
}

// A repository's network list

/** Presets contain exact download and redirect hosts. The sandbox hosts file cannot pin wildcards. */
export interface NetworkPreset {
	id: string;
	/** In words, for the repository's settings: "Playwright browsers". */
	name: string;
	/** What it is for, in a few words. */
	about: string;
	hosts: readonly string[];
}

export const NETWORK_PRESETS: readonly NetworkPreset[] = [
	{
		id: "@npm",
		name: "npm registry",
		about: "npm, pnpm, Yarn and Bun packages",
		hosts: ["registry.npmjs.org", "registry.yarnpkg.com"],
	},
	{ id: "@pypi", name: "PyPI", about: "pip, uv and Poetry packages", hosts: ["pypi.org", "files.pythonhosted.org"] },
	{
		id: "@github",
		name: "GitHub downloads",
		about: "Release assets, raw files and archives",
		hosts: [
			"github.com",
			"codeload.github.com",
			"objects.githubusercontent.com",
			"raw.githubusercontent.com",
			"release-assets.githubusercontent.com",
		],
	},
	{
		id: "@crates",
		name: "crates.io",
		about: "Cargo packages",
		hosts: ["crates.io", "index.crates.io", "static.crates.io"],
	},
	{
		id: "@go",
		name: "Go module proxy",
		about: "Go modules and their checksums",
		hosts: ["proxy.golang.org", "sum.golang.org"],
	},
	{
		id: "@node",
		name: "nodejs.org",
		about: "Node.js downloads, and the headers node-gyp builds native addons with",
		hosts: ["nodejs.org"],
	},
	{
		id: "@playwright",
		name: "Playwright browsers",
		about:
			"What playwright install downloads. On x86_64 its Chromium download redirects to Google Cloud Storage, which is not in this preset: add @gcs for it",
		hosts: ["cdn.playwright.dev", "playwright.download.prss.microsoft.com"],
	},
	{
		id: "@gcs",
		name: "Google Cloud Storage",
		about:
			"Reaches every public Google Cloud Storage bucket, anyone's, not only the one a download needs. Playwright's Chromium for x86_64 comes from it",
		hosts: ["storage.googleapis.com"],
	},
	{
		id: "@prisma",
		name: "Prisma engines",
		about: "The engines Prisma downloads when it is installed",
		hosts: ["binaries.prisma.sh"],
	},
	{
		id: "@debian",
		name: "Debian packages",
		about: "Debian's apt sources",
		hosts: ["deb.debian.org", "security.debian.org"],
	},
	{
		id: "@ubuntu",
		name: "Ubuntu packages",
		about: "Ubuntu's apt sources; the sandbox runs Ubuntu",
		hosts: ["archive.ubuntu.com", "security.ubuntu.com", "ports.ubuntu.com"],
	},
];

/** Warnings shared by every surface that offers to allow a broad host. */
export const WIDE_HOSTS: Readonly<Record<string, string>> = {
	"storage.googleapis.com":
		"storage.googleapis.com serves every public Google Cloud Storage bucket, anyone's: allowed, it lets a command send to or fetch from any of them, not only the one a download needs.",
};

/** A blocked lookup is a request only. Granting access requires repository settings permission. */
export interface NetworkRequest {
	host: string;
	/** When a command last asked for it, ms since the epoch. */
	at: number;
	/** The session whose sandbox it was looked up in; null when that is not known. */
	sessionId: string | null;
}

/** Exact hosts and presets extend restricted E2B egress for this repository. An active session can apply an approval immediately. */
/**
 * How far a repository's owner narrows what its hosted sandboxes reach, below the deployment's mode
 * (WLP_HOSTED_NETWORK). Unset (null) is "as the deployment". A setting only ever narrows: one that would
 * not (`restricted` where the deployment is `restricted` already) is the same as unset, and none applies
 * where the deployment is `none`.
 *
 * - `restricted`: the platform's own hosts, the deployment's list (or, where the deployment is `open`, its
 *   default presets) and the repository's list. Offered only where the deployment is `open`.
 * - `listed`: the platform's own hosts and the repository's list, without the deployment's list or presets.
 * - `none`, shown as "GitHub and the model only": the platform's own hosts only (the model API, the git host
 *   the platform clones and pushes with, the bucket, an agent's plan API): no package registry, no host of the
 *   repository's list, nothing can be allowed. Not a seal: a command can still reach GitHub and the model API
 *   with a credential it is handed (docs/operating.md, "A repository's setting").
 *
 * Per person, like the list: kept in the user's own actor, it applies to the agents they start.
 */
export type RepositoryNetworkSetting = "restricted" | "listed" | "none";

/** Each setting's name, as the settings, the side panel and the timeline say it. */
export const NETWORK_SETTING_NAMES: Record<RepositoryNetworkSetting, string> = {
	restricted: "Restricted",
	listed: "Only this list",
	none: "GitHub and the model only",
};

/** Whether a value is a setting (as read from storage or a call): anything else reads as unset. */
export function isNetworkSetting(value: unknown): value is RepositoryNetworkSetting {
	return value === "restricted" || value === "listed" || value === "none";
}

/** The settings a repository may choose where the deployment's mode is `deployment`, loosest first. */
export function repositoryNetworkChoices(deployment: EgressMode): RepositoryNetworkSetting[] {
	if (deployment === "open") return ["restricted", "listed", "none"];
	if (deployment === "restricted") return ["listed", "none"];
	return [];
}

/** Whether a setting narrows the deployment's mode at all (one that does not is the same as unset). */
export function narrowsNetwork(deployment: EgressMode, setting: RepositoryNetworkSetting | null | undefined): boolean {
	return !!setting && repositoryNetworkChoices(deployment).includes(setting);
}

/** The mode a repository's hosted sandboxes have: the deployment's, narrowed by the setting; never wider. */
export function repositoryEgress(
	deployment: EgressMode,
	setting: RepositoryNetworkSetting | null | undefined,
): EgressMode {
	if (!narrowsNetwork(deployment, setting)) return deployment;
	return setting === "none" ? "none" : "restricted";
}

/** The tightest of several repositories' settings (a cross-repository item's sandbox): null when none is set. */
export function tightestNetwork(
	settings: ReadonlyArray<RepositoryNetworkSetting | null | undefined>,
): RepositoryNetworkSetting | null {
	for (const setting of ["none", "listed", "restricted"] as const) if (settings.includes(setting)) return setting;
	return null;
}

/** What a command with the microVM's network reaches under a repository's setting, in the words of the profiles' facts. Null when it does not narrow. */
export function repositoryReach(
	deployment: EgressMode,
	setting: RepositoryNetworkSetting | null | undefined,
): string | null {
	if (!narrowsNetwork(deployment, setting)) return null;
	if (setting === "none")
		return "commands can reach only GitHub and the model API (the platform's clone and push need GitHub; it is not closed to a token a command brings)";
	if (setting === "listed") return "commands can reach only the model API, GitHub and the hosts this repository allows";
	return "commands can reach only the model API, GitHub, the default package registries and the hosts this repository allows";
}

export interface RepositoryNetwork {
	/** How far the owner narrowed the deployment's network for this repository; null: as the deployment. A saved setting the deployment makes moot is still given. */
	setting: RepositoryNetworkSetting | null;
	/** The settings that can be chosen on this deployment, loosest first; empty where nothing narrows it (deployment `none`, no hosted network, or a git host that cannot be named). */
	choices: RepositoryNetworkSetting[];
	/** With no choices on a hosted network: why, fit to show. */
	choicesNote?: string;
	/** What this repository's hosted sandboxes reach with the setting and the list: `base` without the list, `hosts` with it. Null where hosted sandboxes have no list of hosts. */
	reach: { mode: EgressMode; base: string[]; hosts: string[] } | null;
	/**
	 * After a save: what happened to your hosted agents' sandboxes on it. `now`: running sandboxes given it at
	 * once; `later`: kept (paused) ones that get it when they start again; `next`: running ones that could not be
	 * changed now and get it at their next connect; `failed`: running ones whose change failed (tried again in
	 * the background, and given it at their next connect at the latest); `pending`: ones that had not answered
	 * when the save returned (they go on in the background).
	 */
	pushed?: { now: number; later: number; next: number; failed: number; pending: number };
	/** What is saved: preset ids ("@playwright") and exact host names, in the order they were added. */
	entries: string[];
	/** The hosts they come to, sorted, each once. */
	hosts: string[];
	/** When the list was last saved, ms since the epoch; null when none is saved. */
	updatedAt: number | null;
	/** Hosts its sessions' commands asked for and could not reach, the newest first. */
	requests: NetworkRequest[];
	/** The presets that can be chosen. */
	presets: NetworkPreset[];
	/** Deployment-wide egress before repository additions. In restricted mode hosts include the model API, Git host, bucket and operator allowlist. */
	hosted: { mode: EgressMode; hosts: string[] } | null;
	/** How many hosts the list may come to here (MAX_REPOSITORY_HOSTS, less where the deployment's own list leaves less room). */
	limit: number;
}

/** A host or a preset found in a repository's files (`scanRepositoryNetwork`): a proposal, never applied by itself. */
export interface NetworkProposal {
	/** A preset id or an exact host name: what allowing it saves. */
	entry: string;
	/** For a preset, its hosts; for a host, that host. */
	hosts: string[];
	/** Where it was found, in words, at most five: "package.json scripts.postinstall", ".github/workflows/ci.yml line 31". */
	sources: string[];
}

/** What a scan of a repository's files found. */
export interface NetworkScan {
	/** Not yet reachable from its sandboxes: presets first, then hosts by name. */
	proposals: NetworkProposal[];
	/** The commit that was read, and the branch it is the head of. */
	commit: string | null;
	branch: string | null;
	/** How many files were read. */
	files: number;
	/** True when GitHub's list of files was cut short, or more files matched than are read: something may be missing. */
	incomplete: boolean;
}

/** What `allowHost` did. */
export interface HostAllowed {
	network: RepositoryNetwork;
	/** True when the session's sandbox was changed at once, which happens only while a turn holds it; false when it applies from the next turn. */
	applied: boolean;
}

/** How one check ended, in Windlass's words (`CheckEvidence.status`). */
export type CheckStatus = "passed" | "failed" | "timed_out" | "could_not_start" | "interrupted";

/** A check that ran, as Windlass recorded it (`checks.finished`) and as the platform accounts for it. */
export interface VerifiedCheck {
	name: string;
	command: string;
	/**
	 * "user": one of the checks the session's user saved for the repository, handed to Windlass for
	 * that turn. "repository": from the repository's own `.windlass/config.json`, which Windlass
	 * runs alongside the user's required checks.
	 */
	whose: "user" | "repository";
	/** True when Windlass ran it as a required check: the repository's file could neither replace it nor switch it off. Only a check of the user's is one. */
	required?: boolean;
	status: CheckStatus;
	exitCode: number | null;
	durationMs: number;
	/** How many times in its turn the agent was sent back with this check failing. */
	sentBack: number;
	/** True when Windlass did not run it again in that run: it had passed earlier in the session, and no file it covers changed since. */
	carried?: boolean;
	/** The end of what it printed, at most CHECK_OUTPUT_CHARS: kept for one that did not pass, and for one whose user asked (`RepositoryCheck.showOutput`; of the repository's own, its file's `outputTail`). */
	output?: string;
	/**
	 * Set for a check that was not started (`could_not_start` with no exit code), with the reason why its command could not be
	 * started, in Windlass's words (the evidence's `startError`), "" where it gave none. Such a check
	 * says nothing about the code, and the agent was not sent back for it.
	 */
	startError?: string;
}

/** Verification is derived from Windlass's recorded gate for the turn and its measured file state. */
export type Verified = (
	| {
			state: "not_needed";
			/** A restored state can refer to a prior check run or the state at turn start. */
			unneeded: { reason: "turn_unchanged" | "state_unchanged" | "not_covered"; on: "run" | "start" | null };
	  }
	| {
			state: "passed" | "unresolved" | "none_set" | "off" | "no_sandbox" | "not_in_force" | "stopped" | "failed";
			unneeded?: never;
	  }
) & {
	turn: number;
	/**
	 * For "unresolved": why the turn was let end, and for "acknowledged" what the agent gave as its
	 * reason. "not_started": no check that did not pass was started (`VerifiedCheck.startError`), so
	 * the turn ended at once and the agent was not sent back. "environment": every check that failed did so because the
	 * sandbox could not run it (factory/check-environment.ts), so the agent was not sent back either.
	 */
	unresolved?: {
		reason: "acknowledged" | "max_rounds" | "report_mode" | "not_started" | "environment";
		said: string | null;
	};

	/** Failed checks whose changes were subsequently undone. They are separate from the run that verifies the final state. */
	putBack?: VerifiedCheck[];
	/** Last completed check run supporting this state. seq identifies checks.finished in the Windlass log. */
	run: { turn: number; at: number; seq: number; checks: VerifiedCheck[] } | null;
	/** The user's checks, as saved when `turn` started, that are neither among `run`'s nor among `putBack`. */
	unrun: Array<{ name: string; command: string }>;
	/** True when the user's checks were required ones in `turn` and the repository's file said something about checks or verification: that held for the repository's own checks, and not for the user's. */
	overruled?: boolean;
	/** True when Windlass recorded another state of the workspace after `run` finished than the one the checks ran on. */
	changedAfter: boolean;
};

/** Observations on the changes for a human reviewer. Post-check edits are recorded separately in Verified.changedAfter. */
export interface VerifiedFlag {
	kind:
		| "tests_removed"
		| "tests_skipped"
		| "checks_changed"
		| "exit_ignored"
		| "agent_instructions_changed"
		| "outside_scope";
	/** What it was seen in: paths, at most a few. */
	where: string[];
}

/**
 * Names no secret may have, saved under Secrets or asked for by an agent: a variable of the name would change how
 * the sandbox, an agent or the platform's own commands run. A secret goes into the environment of the setup
 * command, of the agent and of its commands, so these would decide where programs are found and loaded (`PATH`,
 * `LD_*`, `NODE_*`), how a shell starts (`BASH_ENV`, `ENV`), where an agent keeps its settings and
 * whom it signs in to (`CLAUDE_*`, `CODEX_*`, `OPENCODE_*`, `ANTHROPIC_BASE_URL`), how git and TLS connect
 * (`GIT_SSH_COMMAND`, `GIT_CONFIG_*`, `SSL_CERT_FILE`, the proxy variables), or are the platform's own (`WLP_*`).
 * `DOCKER_*` is refused because the local Docker layer hands a value to `docker exec` through the client's own
 * environment. Only what would break the platform or an agent itself is refused, not what a person may want for
 * their own commands: `PYTHONPATH`, `RUBYOPT`, `JAVA_TOOL_OPTIONS` and the like are allowed (no agent is a Python,
 * Ruby, Perl, Java or .NET program, and the platform's Python helpers run isolated, `python3 -I`). Allowed on purpose too: `GH_TOKEN`, `GITHUB_TOKEN` and `NPM_CONFIG_*` (the platform's git and publish
 * never run with a secret), and the model keys an application's tests need (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`,
 * ...), which an agent that would sign in with one is not handed (`HarnessCapabilities.ownSignIn`).
 */
const RESERVED_PREFIXES = [
	"WLP_",
	"WINDLASS_",
	"CLAUDE_",
	"CODEX_",
	"OPENCODE_",
	"LD_",
	"DYLD_",
	"XDG_",
	"BUN_",
	"NODE_",
	"DOCKER_",
	"E2B_",
	"LC_",
	"BASH_",
	"GIT_CONFIG_",
	"GIT_SSL_",
	"OPENSSL_",
];
const RESERVED_NAMES = [
	"PATH",
	"HOME",
	"USER",
	"LOGNAME",
	"SHELL",
	"PWD",
	"OLDPWD",
	"TMPDIR",
	"TMP",
	"TEMP",
	"LANG",
	"LANGUAGE",
	"TZ",
	"TERM",
	"HOSTNAME",
	"IFS",
	"ENV",
	"SHLVL",
	"_",
	"PAGER",
	"GIT_PAGER",
	"GIT_TERMINAL_PROMPT",
	"GIT_SSH",
	"GIT_SSH_COMMAND",
	"GIT_ASKPASS",
	"SSH_ASKPASS",
	"GIT_EXEC_PATH",
	"GIT_PROXY_COMMAND",
	"GIT_CONFIG",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
	"REQUESTS_CA_BUNDLE",
	"CURL_CA_BUNDLE",
	"AWS_CA_BUNDLE",
	"PIP_CERT",
	"SSLKEYLOGFILE",
	"CURL_HOME",
	"GCONV_PATH",
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_BASE_URL",
	"ANTHROPIC_MODEL",
	"ANTHROPIC_CUSTOM_HEADERS",
	"OPENAI_BASE_URL",
	"INITIAL_AGENT_MODE",
	"DISABLE_MCP_CONFIG_FILTERING",
	"MCP_TOOL_TIMEOUT",
];

/** Whether no secret may have this name, in any case of letters: the one rule for Secrets and for an agent's request. */
export function isReservedSecretName(name: string): boolean {
	const upper = name.toUpperCase();
	return (
		RESERVED_NAMES.includes(upper) ||
		upper.endsWith("_PROXY") ||
		RESERVED_PREFIXES.some(prefix => upper.startsWith(prefix))
	);
}

/** Why such a name is refused, in one sentence. */
export const reservedSecretName = (name: string): string =>
	`${name} cannot be a secret's name: a variable of that name changes how the sandbox or the agent runs.`;

/** A secret as it is listed: never with its value, which is not sent to a client once it is saved. */
export interface RepositorySecret {
	/** The environment variable it is handed over as. */
	name: string;
	/** When its value was last changed, ms since the epoch. */
	updatedAt: number;
	/** Saved before its name was reserved (`isReservedSecretName`): it is handed to nothing. */
	reserved?: true;
	/** True when the user's account has a secret of this name too (`AccountSecret`): in this repository's sessions this one is used in its place. */
	account?: boolean;
}

/** The secrets a user saved for one repository of their GitHub connection, by name. */
export interface RepositorySecrets {
	secrets: RepositorySecret[];
}

// A repository's page

/** Saved defaults may outlive a model or sandbox. Ignore unavailable choices at launch. */
export interface RepositoryAutonomy {
	autoApprovePlans?: boolean;
	waitForCiOnEachPart?: boolean;
}

/** Where work runs: Windlass's hosted sandboxes, whichever machine has room, or one machine by its id. */
export type DefaultPlace = "hosted" | "any-machine" | { machine: string };

/** Where a session or sandbox actually is. A session keeps its place for its whole life. */
export type ConcretePlace = Exclude<DefaultPlace, "any-machine">;

/** The machine a place names, or null for Hosted and "any machine". */
export function machineOf(place: DefaultPlace): string | null {
	return typeof place === "object" ? place.machine : null;
}

/** Each omitted or null choice inherits from the next settings layer. */
export interface ItemPlaceDefaults {
	place?: DefaultPlace | null;
	placeFallback?: "wait" | "hosted" | null;
	/** The agent, where one is saved or chosen over the one the model and what pays pick (decideRun). */
	agent?: HarnessId | null;
}

export interface RepositoryDefaults extends RepositoryAutonomy, ItemPlaceDefaults {
	/** Allow item agents to file screenshots for this repository. Defaults to false. */
	screenshots: boolean;
	/** The planning model (`provider/model`): planner, reviewer and critic. */
	reviewModel?: string | null;
	reviewEffort?: string | null;
	effort?: string | null;
	/** The model (`provider/model`), for whichever agent runs it; null when none is saved. Nothing here says what pays. */
	model: string | null;
	/** The hosted sandbox size of the repository's agents and work items; null when none is saved (agents small, work items standard). */
	hostedSize?: HostedSize | null;
	/** When either was last saved, ms since the epoch; null when neither is. */
	updatedAt: number | null;
}

/** The user's remembered approval of an MCP server a repository names, as the repository's page lists it. */
export interface RepositoryApproval {
	/** The server's name in the repository's configuration. */
	name: string;
	/** When the user last approved a definition of it, and until when that approval holds, ms since the epoch. */
	approvedAt: number;
	expiresAt: number;
	/** How many definitions of it are approved: more than one when its definition changed and was approved again. Forgetting forgets them all. */
	definitions: number;
}

export interface RepositoryView {
	knowledge: import("../repo-setup/types.js").SetupKnowledge;
	guideCheck: import("../repo-setup/types.js").GuideCheckStatus;
	readiness: import("../factory/readiness.js").RepositoryReadiness;
	/** GitHub's id for the repository. */
	id: GithubId;
	/** Last known owner/name. Query githubRepository for the current name. */
	name: string | null;
	defaults: RepositoryDefaults;
	/** The remembered approvals that have not run out, the newest first. */
	approvals: RepositoryApproval[];
	/** What forgetting an approval does and does not do on this deployment, in a sentence or two. */
	forgetting: string;
	/** What else is saved for it: whether a setup command is, how many secrets, how many checks, and how many entries its network list has. */
	saved: { setup: boolean; secrets: number; checks: number; network: number };
}

/** A repository the user's actor keeps something for: a setup command, a secret, a default or a remembered approval. */
export interface SavedRepository {
	id: GithubId;
	/** As `RepositoryView.name`. */
	name: string | null;
}

/**
 * Where a repository stands in onboarding: one word the setup card, the Factory's rows and the repository head share.
 * `onboardingStage` (web/src/lib/repo-onboarding.ts) reads it from a repository view; `repositoryStages` answers it
 * for every repository at once.
 */
export type OnboardingStage = "new" | "running" | "review" | "failed" | "closed" | "ready";

/** A repository's onboarding stage, for the Factory's rows: one call answers for every repository the user set up. */
export interface RepositoryStage {
	id: GithubId;
	/** As `RepositoryView.name`. */
	name: string | null;
	/** "new" is not listed: a repository with no setup run has no row. */
	stage: Exclude<OnboardingStage, "new">;
	/** While "running": the step the run is on, once the session has said; null otherwise. */
	step: import("../factory/readiness.js").SetupProgress | null;
	/** When the stage began, ms since the epoch: the run's start, the guide pull request's last push, or the later of both. */
	since: number;
	/** The guide pull request while in "review" or "closed"; null otherwise. */
	pull: { number: number; url: string } | null;
	/** Why the latest run failed, while "failed"; null otherwise. As `RepositoryReadiness.runError`. */
	error: string | null;
}
