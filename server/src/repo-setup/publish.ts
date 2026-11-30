import { GithubError, REQUEST_TIMEOUT_MS, type GithubApp } from "../github/app.js";
import { CLEANUP_MS, now, withDeadline } from "../deadline.js";
import { baseContains, refHead } from "../github/feature.js";
import { SETUP_BRANCH } from "../github/ids.js";
import {
	cutShort,
	infoOf,
	NothingChanged,
	OPEN_AGAIN,
	PullProblem,
	PushUnknown,
	publishWork,
	sessionRepository,
	type StoredRepository,
} from "../github/publish.js";
import { GithubProblem } from "../github/problem.js";
import type { StoredConnection } from "../github/repos.js";
import { plainPath, PUSH_TIMEOUT_MS, safePath, type OutgoingListing } from "../github/git.js";
import { freeBranchAt } from "../codehost/branch.js";
import { githubCodeHost } from "../codehost/github.js";
import type { GithubId } from "../contract.js";
import type { SandboxHandle } from "../sandbox/api.js";
import { commitObjectRefusal, parseChanges, replacedLink, setupCommitRefusal } from "./commit-check.js";
import {
	evidencePaths,
	privateLine,
	smokeCommand,
	pruneCitations,
	validateDraft,
	type AcceptedDraft,
} from "./filing.js";
import { isGuide } from "./guide-check.js";
import type { DraftRequest, SetupNote, SetupUnopened, SkillFiling } from "./types.js";

/**
 * What a publication keeps for after its build: the push (git.ts `PUSH_TIMEOUT_MS`) and four GitHub calls' worth of
 * time for the tokens, the branch read and the pull request calls around it, which ordinarily take well under a
 * second each. It is a reserve, not a bound: the publication's deadline (`withDeadline`) holds every call after the
 * build, however many there are, so one stalled call leaves the others less and none runs past `limitMs`.
 */
export const AFTER_BUILD_MS = PUSH_TIMEOUT_MS + 4 * REQUEST_TIMEOUT_MS;

/**
 * The whole of a publication, from its first call to GitHub to its pull request. Given `limitMs`, its build (the calls
 * before it, the shallow fetch and the commit) stops at `limitMs - AFTER_BUILD_MS`, 150 s of `PUBLISH_MS`, and every
 * call and sandbox command ends by `limitMs`, cleanup aside. The setup turn keeps `PUBLISH_RESERVE_MS` of its limit
 * for it (review.ts), and a setup's lease is longer (user-readiness.ts).
 */
export const PUBLISH_MS = 5 * 60_000;

/**
 * What cleanup may add after a publication's deadline, as it is never cut off (deadline.ts `withoutDeadline`): at
 * most two steps of `CLEANUP_MS` follow the push (its transport directory's removal and the write token's revoke; when
 * no write token came, the build's removal alone), 10 s.
 */
const CLEANUP_AFTER_MS = 2 * CLEANUP_MS;

/**
 * What the setup turn keeps of its limit for a publication (review.ts, agent-session/turn.ts): `PUBLISH_MS`, the
 * cleanup after it, and 5 s for the publication's own sentence to come before the turn's.
 */
export const PUBLISH_RESERVE_MS = PUBLISH_MS + CLEANUP_AFTER_MS + 5000;

/** The least time a publication is started with: 30 s for its build, and what comes after it. */
const PUBLISH_FLOOR_MS = AFTER_BUILD_MS + 30_000;

/**
 * The limit of a publication that starts `at`, in a turn that ends at `endsAt`: `PUBLISH_MS`, or what is left of
 * the turn short of the cleanup after it and 5 s, so that running out of time is said as such before the turn is
 * stopped. Throws when that is too little for a build and a push to finish: nothing is started.
 */
export function publishLimit(endsAt: number, at: number): number {
	const limit = Math.min(PUBLISH_MS, endsAt - at - (PUBLISH_RESERVE_MS - PUBLISH_MS));
	if (limit < PUBLISH_FLOOR_MS)
		throw new GithubProblem(
			"github_failed",
			"Nothing was pushed: the run had no time left to publish the guides. Run setup again.",
		);
	return limit;
}

/** Thrown when the setup commit reached its branch and GitHub opened no pull request: what to record for the next run. */
export class SetupUnopenedProblem extends GithubProblem {
	/** What GitHub refused, without what the next run does. */
	readonly refused: string;
	/**
	 * `pull`: the open setup pull request on the branch, if any. `maybe`: the push's answer was lost and GitHub could
	 * not be asked where the branch is, so the commit may not be there (the next run checks before taking it up).
	 */
	constructor(
		problem: GithubProblem,
		readonly unopened: SetupUnopened,
		readonly pull: number | null,
		readonly maybe = false,
	) {
		const refused = problem.message.endsWith(OPEN_AGAIN)
			? problem.message.slice(0, -OPEN_AGAIN.length) + "."
			: problem.message;
		super(
			problem.code,
			`${refused} The guides ${maybe ? "may be" : "are"} on ${unopened.branch}: the next setup run ${pull !== null ? "takes them up" : "opens the pull request for them"}.`,
		);
		this.refused = refused;
	}

	/** What the owner is told when the push could not be recorded: no later run knows of it, so the owner acts. */
	unrecorded(): string {
		const { branch } = this.unopened;
		const where = this.maybe ? `may be on ${branch} at GitHub` : `are on ${branch} at GitHub`;
		const act =
			this.pull !== null
				? `merge or close pull request #${this.pull}`
				: `${this.maybe ? `if ${branch} is there, ` : ""}open a pull request from ${branch}, or delete that branch`;
		return `${this.refused} The guides ${where}, and setup could not record that, so the next run will not take them up: ${act}, then run setup again.`;
	}
}

/** The link a publish with skills adds for Claude Code, and its target. */
const CLAUDE_SKILLS = ".claude/skills";
const SKILLS_LINK = "../.agents/skills";

/** What the pull request says of a draft filed over MCP (`AcceptedDraft.draftOverMcp`). */
export const DRAFT_OVER_MCP =
	"Draft filed over MCP: any process in the sandbox may have filed these guides, not only the drafting agent. Read them as instructions future agents will follow before merging.";

/** What the pull request says of a review filed over MCP (`AcceptedDraft.reviewOverMcp`). */
export const REVIEW_OVER_MCP =
	"Review filed over MCP: any process in the sandbox may have filed it, so it is not an independent check of these guides.";

export interface SetupTurn {
	app: GithubApp;
	repository: StoredRepository;
	connection: StoredConnection;
	sandbox: SandboxHandle;
	savedCommands: string[];
	sessionId: string;
	commit: string;
	request: DraftRequest;
	directory: string;
	notes: SetupNote[];
	redact(text: string): string;
	/** What the turn's filings have read of the repository so far (`scanSetupRepository`). */
	scan?: SetupScan;
	/** The day a new setup branch is named for (YYYYMMDD); today's, in UTC, when absent. */
	day?: string;
	/** Drops the record of a push that is not taken up, as it no longer can be (`SetupUnopened`). */
	forgetUnopened?(unopened: SetupUnopened): Promise<void>;
}

/** The most a setup turn reads of the repository at its pinned commit, over all its filings. */
const SCAN = { files: 160, maxFileBytes: 128 * 1024, maxBytes: 4 * 1024 * 1024 };

/**
 * What a setup turn read of the repository at its pinned commit, kept for the turn's every filing: the tree once,
 * and each file once, whoever files and however often (`SETUP_FILINGS` a phase). A filing names its evidence, so
 * a later one may read files an earlier one did not, up to `SCAN.files` and `SCAN.maxBytes` for the whole turn.
 */
export interface SetupScan {
	/** Every regular file of the tree. */
	paths: string[];
	/** The tree's symbolic links and submodules, by path: what each is, as the owner and the agent are told. */
	links: Map<string, string>;
	/** The files that may be read (no larger than `SCAN.maxFileBytes`), by path: their blob ids. */
	readable: Map<string, string>;
	/** What was read, by path; a file that was tried and could not be read is in `tried` only. */
	read: Map<string, string>;
	tried: Set<string>;
	bytes: number;
}

/** Reads, at most once each, the files `wanted` names that the turn's scan has not tried yet, within its limits. */
export async function scanSetupRepository(
	turn: Pick<SetupTurn, "app" | "repository" | "commit" | "scan">,
	installation: GithubId,
	wanted: Set<string>,
): Promise<SetupScan> {
	const { app, repository, commit } = turn;
	// The token stays in this process (it reads GitHub's API, never the sandbox), so one is kept for the turn.
	return app.withToken(
		installation,
		{ repositoryId: repository.id, permissions: { metadata: "read", contents: "read" } },
		async token => {
			let scan = turn.scan;
			if (!scan) {
				const fresh: SetupScan = {
					paths: [],
					links: new Map(),
					readable: new Map(),
					read: new Map(),
					tried: new Set(),
					bytes: 0,
				};
				// What validation always needs comes first (existing guides, the targets of links at guide paths,
				// manifests and owners), then the filing's evidence: no filing's citations can crowd them out.
				const always: string[] = [];
				const linkTargets = new Set<string>();
				const first = await app.scanFiles(token, repository.owner, repository.name, commit, (tree, truncated) => {
					if (truncated) throw Error("The repository file list is incomplete.");
					for (const f of tree) {
						if (f.type === "commit") fresh.links.set(f.path, "a submodule");
						else if (f.type === "blob" && f.mode === "120000") {
							fresh.links.set(f.path, "a symbolic link");
							if (isGuide(f.path)) {
								linkTargets.add(f.path);
								always.push(f.path);
							}
						}
						if (f.type !== "blob" || f.mode === "120000") continue;
						fresh.paths.push(f.path);
						if ((f.size ?? 0) > SCAN.maxFileBytes) continue;
						fresh.readable.set(f.path, f.sha);
						if (isGuide(f.path) || /(?:^|\/)(?:package\.json|CODEOWNERS)$/.test(f.path)) always.push(f.path);
					}
					const evidence = [...wanted].filter(path => fresh.readable.has(path) && !always.includes(path));
					const paths = [...always, ...evidence].slice(0, SCAN.files);
					for (const path of paths) fresh.tried.add(path);
					return { paths, maxFileBytes: SCAN.maxFileBytes, maxBytes: SCAN.maxBytes, more: false };
				});
				if (first.commit !== commit) throw Error("The repository changed. Run setup again.");
				for (const f of first.files) {
					if (linkTargets.has(f.path)) {
						// Said back to the agent and the owner, so only a plain relative path is named.
						const target = f.text.trim();
						if (plainPath(target) && target.length <= 100) fresh.links.set(f.path, "a symbolic link to " + target);
						continue;
					}
					fresh.read.set(f.path, f.text);
					fresh.bytes += Buffer.byteLength(f.text);
				}
				turn.scan = scan = fresh;
				return scan;
			}
			const more = [...wanted]
				.filter(path => scan!.readable.has(path) && !scan!.tried.has(path))
				.slice(0, Math.max(0, SCAN.files - scan.tried.size));
			if (!more.length || scan.bytes >= SCAN.maxBytes) return scan;
			for (const path of more) scan.tried.add(path);
			// Blob ids come from the pinned commit's tree: what is read is that commit's, whatever the branch did since.
			const { files } = await app.readBlobs(
				token,
				repository.owner,
				repository.name,
				more.map(path => ({ path, sha: scan!.readable.get(path)! })),
				{ maxFileBytes: SCAN.maxFileBytes, maxBytes: SCAN.maxBytes - scan.bytes },
			);
			for (const f of files) {
				scan.read.set(f.path, f.text);
				scan.bytes += Buffer.byteLength(f.text);
			}
			return scan;
		},
		{ reuse: true },
	);
}

export async function checkSetupFiling(
	turn: SetupTurn,
	args: unknown,
	signal: AbortSignal,
	revision: boolean,
	stats: SkillFiling,
	onRefusedLine: (path: string, line: number, text: string, reason: string) => void,
) {
	const { app, connection, repository } = turn;
	const { installation } = await sessionRepository(app, connection, repository, "read");
	const cited = evidencePaths(args);
	const scan = await scanSetupRepository(turn, installation.id, cited);
	signal.throwIfAborted();
	// A cited file the turn's read budget did not reach (it is readable, and was never tried): the filing cites too many.
	if ([...cited].some(path => scan.readable.has(path) && !scan.tried.has(path)))
		throw Error(
			`The filings cite more repository files than setup reads in one run (${SCAN.files} files, ${SCAN.maxBytes / 1024 / 1024} MiB). Cite fewer files.`,
		);
	const draft = validateDraft(
		args,
		{
			...turn,
			revision,
			paths: scan.paths,
			links: scan.links,
			onRefusedLine,
			read: scan.read,
			owner: repository.owner,
			host: new URL(repository.url).hostname,
		},
		stats,
	);
	for (const path of draft.skills.keys()) {
		const command = smokeCommand(draft.files.get(path)!);
		if (!command) continue;
		stats.smokeTested++;
		const check = await turn.sandbox.run(command, { cwd: turn.directory + "/repo", signal, timeoutMs: 3000 });
		signal.throwIfAborted();
		if (check.exitCode === 0 && !check.timedOut && !check.aborted) draft.skills.set(path, "ran");
		else {
			const reason = check.timedOut
				? "Smoke check timed out."
				: check.aborted
					? "Smoke check was interrupted."
					: `Smoke check exited ${check.exitCode ?? "without a status"}.`;
			stats.droppedBySmoke.push({ path, reason });
			draft.skills.delete(path);
			draft.files.delete(path);
		}
	}
	pruneCitations(draft);
	return draft;
}

export function setupBodies(
	draft: AcceptedDraft,
	turn: Pick<SetupTurn, "request" | "notes" | "repository" | "redact">,
) {
	const used = draft.decisions.filter(n => n.uses.length);
	const lines = new Set(used.flatMap(d => d.uses.map(u => u.path + ":" + u.line)));
	const counts = new Map<string, number>();
	for (const d of draft.decisions) if (!d.uses.length) counts.set(d.verdict, (counts.get(d.verdict) ?? 0) + 1);
	const count = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");
	const covered = turn.request.areas.filter(area => draft.files.has(area + "/AGENTS.md")).length;
	const later = turn.request.areas.length - covered + turn.request.later;
	const text = [
		"Adds contributor guides for the repository.",
		`${count(covered, "folder")} covered.` + (later ? ` ${later} more can be covered later.` : ""),
		draft.decisions.length
			? `${count(lines.size, "line")} from ${count(used.length, "imported note")}. ${count(draft.decisions.length - used.length, "note")} unused${counts.size ? " (" + [...counts].map(([v, n]) => n + " " + v).join(", ") + ")" : ""}. Details are on the Repo setup page.`
			: "",
	]
		.filter(Boolean)
		.join("\n\n");
	const skillChecks = [...draft.skills].map(([path, status]) => `- \`${path}\` — ${status}`).join("\n");
	const sections = [text];
	if (skillChecks) sections.push("Skill checks\n\n" + skillChecks);
	if (draft.leftOut?.length) sections.push("Left out\n\n" + draft.leftOut.map(note => "- " + note).join("\n"));
	if (draft.draftOverMcp) sections.push(DRAFT_OVER_MCP);
	if (draft.reviewOverMcp) sections.push(REVIEW_OVER_MCP);
	const body = sections.join("\n\n");
	const clean = (s: string) =>
		privateLine(s, {
			...turn,
			host: new URL(turn.repository.url).hostname,
			owner: turn.repository.owner,
			read: new Map(),
		})
			? "Details withheld"
			: s.replace(/[|<>&@\[\]`*_!\\]/g, " ");
	const rows = draft.decisions.flatMap(d => {
		const label = clean(turn.notes.find(n => n.id === d.noteId)!.label);
		return d.uses.length
			? d.uses.map(u => `| ${clean(u.path)}:${u.line} | ${label} | ${clean(u.evidence)} |`)
			: [`| ${d.verdict} | ${label} | ${clean(d.reason)} |`];
	});
	return {
		body,
		privateBody: rows.length
			? body +
				"\n\n| Guide line or decision | Source note | Evidence or reason |\n| --- | --- | --- |\n" +
				rows.join("\n")
			: undefined,
	};
}

/**
 * Publishes `draft` as setup's commit and pull request within `limitMs`: the build stops in time to leave
 * `AFTER_BUILD_MS` for the push and the pull request, and every GitHub call and sandbox command ends by the deadline,
 * cleanup aside (`CLEANUP_AFTER_MS`).
 */
export function publishSetup(turn: SetupTurn, draft: AcceptedDraft, stop: AbortSignal, limitMs: number = PUBLISH_MS) {
	return withDeadline(now() + limitMs, () => publishWithin(turn, draft, stop, limitMs));
}

async function publishWithin(turn: SetupTurn, draft: AcceptedDraft, stop: AbortSignal, limitMs: number) {
	const { app, connection, repository, sandbox, request, sessionId, commit } = turn;
	const signal = AbortSignal.any([stop, AbortSignal.timeout(Math.max(0, limitMs - AFTER_BUILD_MS))]);
	const resolved = await sessionRepository(app, connection, repository, "write");
	// With no setup pull request open, the commit goes on a branch of its own: a branch of an earlier publication that
	// was closed or merged may still be there, and is never pushed over. Only a push of setup's own that opened no
	// pull request (`SetupUnopened`) is taken up again, while its branch still ends at that push, no pull request that
	// ended at that push was closed or merged and the base branch does not hold it already; otherwise it is forgotten.
	const left = request.unopened;
	const { available, unopened, stale } = await app.withToken(
		resolved.installation.id,
		{ repositoryId: repository.id, permissions: { metadata: "read", contents: "read", pull_requests: "read" } },
		async token => {
			const { owner, name } = repository;
			const available = await app.openSetupPull(token, owner, name, repository.id, repository.branch, {
				number: request.previous?.pull.number,
				headSha: left?.head,
			});
			if (available) {
				const ours = left?.branch === available.head && left.head === available.headSha;
				return { available, unopened: ours ? left : null, stale: false };
			}
			const headOf = (branch: string) =>
				refHead(app, token, owner, name, branch).catch((error: unknown) => {
					if (error instanceof GithubError && error.status === 404) return null;
					throw error;
				});
			if (
				left &&
				SETUP_BRANCH.test(left.branch) &&
				(await headOf(left.branch)) === left.head &&
				!(await app.closedPullFrom(token, owner, name, left.branch, left.head)) &&
				!(await baseContains(app, token, owner, name, repository.branch, left.head))
			)
				return { available, unopened: left, stale: false };
			return { available, unopened: null, stale: !!left };
		},
	);
	if (stale && left) await turn.forgetUnopened?.(left);
	const day = turn.day ?? new Date().toISOString().slice(0, 10).replaceAll("-", "");
	const branch =
		available?.head ??
		unopened?.branch ??
		(await freeBranchAt(
			{
				host: githubCodeHost(app),
				owner: repository.owner,
				name: repository.name,
				withToken: (permissions, step) =>
					app.withToken(
						resolved.installation.id,
						{ repositoryId: repository.id, permissions: { metadata: "read", ...permissions } },
						step,
					),
			},
			"repo setup " + day,
		));
	if (branch === repository.branch || branch === resolved.repository.defaultBranch || !SETUP_BRANCH.test(branch))
		throw Error("The guide branch must be separate from the default branch.");
	for (const path of draft.files.keys()) if (!safePath(path)) throw Error("Invalid guide path.");
	// The platform's commit goes only on a setup branch whose head is the platform's own last publication: commits
	// anyone else pushed there would ride along under a pull request that describes only guides.
	const previous = request.previous;
	if (available && !unopened && (previous?.pull.number !== available.number || previous.head !== available.headSha))
		throw Error(
			`The setup branch ${branch} has commits setup did not make. Merge or close its pull request, then run setup again.`,
		);
	// A collection of draft files replaces the previous publication, including files dropped by the reviewer.
	const prior = unopened ?? (available ? previous : null);
	const restored: string[] = [];
	if (prior) {
		restored.push(...prior.files.filter(path => !draft.files.has(path)));
		if (prior.linkedToClaude && !draft.skills.size) restored.push(CLAUDE_SKILLS);
		if (restored.some(path => !safePath(path) || (path !== CLAUDE_SKILLS && !isGuide(path))))
			throw Error("The earlier draft changed. Review the pull request before changing this repository again.");
	}
	// The transport user makes the commit from the accepted bytes, on the parent, with the platform's author and
	// message (github/publish.ts `pushBuilt`): no file, commit or git setting of the sandbox's user takes part. Git's
	// listing of what it made is checked against the draft all the same before anything is pushed (commit-check.ts).
	const pushedBefore = available?.headSha ?? unopened?.head ?? null;
	const parent = pushedBefore ?? commit;
	const links = new Map(draft.skills.size ? [[CLAUDE_SKILLS, SKILLS_LINK]] : []);
	let linked = false;
	const check = (
		listing: OutgoingListing,
		made: { head: string; author: { name: string; email: string }; message: string },
	) => {
		const changes = parseChanges(listing.changes);
		linked = changes?.get(CLAUDE_SKILLS)?.to?.mode === "120000";
		// Filing judged links on the commit setup read; the setup branch may be older and still have a link there.
		const link = pushedBefore && changes && replacedLink(changes, restored);
		if (link)
			return `${link.path} is still a ${link.kind} on the setup branch ${branch}, which setup does not replace, though it is not one in the commit setup read. ${available ? `Merge or close pull request #${available.number}` : `Delete the branch ${branch}`}, then run setup again.`;
		const refused =
			setupCommitRefusal(listing, { head: made.head, parent, files: draft.files, links, restored }, changes) ??
			commitObjectRefusal(listing.commit, { parent, author: made.author, message: made.message });
		return refused && `${refused} Run setup again.`;
	};
	const { body, privateBody } = setupBodies(draft, turn);
	const pull = available ? infoOf(available, request.previous?.pull.pushedAt ?? Date.now(), "") : null;
	if (signal.aborted)
		throw new GithubProblem(
			"github_failed",
			`Nothing was pushed. ${cutShort({ signal, timeLimitMs: limitMs }, "before the commit was made")}`,
		);
	const keptLink = !!(draft.skills.size && prior?.linkedToClaude);
	const result = await publishWork({
		signal,
		timeLimitMs: limitMs,
		app,
		connection,
		repository,
		sandbox,
		sessionId,
		branch,
		pull,
		pushed: pushedBefore,
		retitle: true,
		shownIsEnough: true,
		message: { title: "Add repository guides", commit: "docs: add repository guides", body },
		privateBody,
		evidence: null,
		redact: turn.redact,
		built: {
			parent,
			scanned: commit,
			edits: [
				...restored.map(path => ({ kind: "restore" as const, path })),
				...[...draft.files].map(([path, content]) => ({ kind: "file" as const, path, content })),
				...[...links].map(([path, target]) => ({ kind: "link" as const, path, target, within: ".claude" })),
			],
			check,
		},
	}).catch(error => {
		if (error instanceof NothingChanged) return null;
		// The commit is on the branch, or may be, and no pull request shows it: the next run opens one for it (once it
		// has checked the branch ends there) rather than strand it.
		const head = error instanceof PullProblem || error instanceof PushUnknown ? error.head : null;
		if (head)
			throw new SetupUnopenedProblem(
				error,
				{
					branch,
					head,
					files: [...draft.files.keys()],
					linkedToClaude: keptLink || linked || undefined,
				},
				available?.number ?? null,
				error instanceof PushUnknown,
			);
		throw error;
	});
	// Every accepted file already has its bytes at the commit setup started from: there is nothing to propose.
	if (!result) return null;
	return {
		pull: result.pull,
		linkedToClaude: keptLink || linked || undefined,
		head: result.head ?? undefined,
		files: [...draft.files.keys()],
	};
}
