import type { GithubApp } from "../github/app.js";
import { infoOf, publishWork, sessionRepository, type StoredRepository } from "../github/publish.js";
import type { StoredConnection } from "../github/repos.js";
import type { OutgoingListing } from "../github/git.js";
import type { GithubId } from "../contract.js";
import type { SandboxHandle } from "../sandbox/api.js";
import { commitObjectRefusal, parseChanges, setupCommitRefusal } from "./commit-check.js";
import {
	evidencePaths,
	privateLine,
	safeTarget,
	smokeCommand,
	pruneCitations,
	validateDraft,
	type AcceptedDraft,
} from "./filing.js";
import { isGuide } from "./guide-check.js";
import type { DraftRequest, SetupNote, SkillFiling } from "./types.js";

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
				const fresh: SetupScan = { paths: [], readable: new Map(), read: new Map(), tried: new Set(), bytes: 0 };
				const first = await app.scanFiles(token, repository.owner, repository.name, commit, (tree, truncated) => {
					if (truncated) throw Error("The repository file list is incomplete.");
					const read: string[] = [];
					for (const f of tree) {
						if (f.type !== "blob" || f.mode === "120000") continue;
						fresh.paths.push(f.path);
						if ((f.size ?? 0) > SCAN.maxFileBytes) continue;
						fresh.readable.set(f.path, f.sha);
						if (wanted.has(f.path) || isGuide(f.path) || /(?:^|\/)(?:package\.json|CODEOWNERS)$/.test(f.path))
							read.push(f.path);
					}
					const paths = read.slice(0, SCAN.files);
					for (const path of paths) fresh.tried.add(path);
					return { paths, maxFileBytes: SCAN.maxFileBytes, maxBytes: SCAN.maxBytes, more: false };
				});
				if (first.commit !== commit) throw Error("The repository changed. Run setup again.");
				for (const f of first.files) {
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
	const scan = await scanSetupRepository(turn, installation.id, evidencePaths(args));
	signal.throwIfAborted();
	const draft = validateDraft(
		args,
		{
			...turn,
			revision,
			paths: scan.paths,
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

export async function publishSetup(turn: SetupTurn, draft: AcceptedDraft, signal: AbortSignal) {
	const { app, connection, repository, sandbox, request, sessionId, commit } = turn;
	const resolved = await sessionRepository(app, connection, repository, "write");
	const available = await app.withToken(
		resolved.installation.id,
		{ repositoryId: repository.id, permissions: { metadata: "read", pull_requests: "read" } },
		token => app.openSetupPull(token, repository.owner, repository.name, repository.id, repository.branch),
	);
	const branch = available?.head ?? "windlass/repo-setup-" + new Date().toISOString().slice(0, 10).replaceAll("-", "");
	if (
		branch === repository.branch ||
		branch === resolved.repository.defaultBranch ||
		!/^windlass\/repo-setup-\d{8}$/.test(branch)
	)
		throw Error("The guide branch must be separate from the default branch.");
	if (repository.baseSha !== commit) throw Error("The repository changed during setup. Run it again.");
	for (const path of draft.files.keys()) if (!safeTarget(path)) throw Error("Invalid guide path.");
	// A collection of draft files replaces the previous publication, including files dropped by the reviewer.
	const previous = request.previous;
	const restored: string[] = [];
	if (available && previous?.pull.number === available.number) {
		restored.push(...previous.files.filter(path => !draft.files.has(path)));
		if (previous.linkedToClaude && !draft.skills.size) restored.push(CLAUDE_SKILLS);
		if (
			restored.length &&
			(previous.head !== available.headSha ||
				restored.some(path => !safeTarget(path) || (path !== CLAUDE_SKILLS && !isGuide(path))))
		)
			throw Error("The earlier draft changed. Review the pull request before changing this repository again.");
	}
	// The transport user makes the commit from the accepted bytes, on the parent, with the platform's author and
	// message (github/publish.ts `pushBuilt`): no file, commit or git setting of the sandbox's user takes part. Git's
	// listing of what it made is checked against the draft all the same before anything is pushed (commit-check.ts).
	const parent = available ? available.headSha : commit;
	const links = new Map(draft.skills.size ? [[CLAUDE_SKILLS, SKILLS_LINK]] : []);
	let linked = false;
	const check = (
		listing: OutgoingListing,
		made: { head: string; author: { name: string; email: string }; message: string },
	) => {
		linked = parseChanges(listing.changes)?.get(CLAUDE_SKILLS)?.mode === "120000";
		const refused =
			setupCommitRefusal(listing, { head: made.head, parent, files: draft.files, links, restored }) ??
			commitObjectRefusal(listing.commit, { parent, author: made.author, message: made.message });
		return refused && `${refused} Run setup again.`;
	};
	const { body, privateBody } = setupBodies(draft, turn);
	const pull = available ? infoOf(available, request.previous?.pull.pushedAt ?? Date.now(), "") : null;
	signal.throwIfAborted();
	const result = await publishWork({
		app,
		connection,
		repository,
		sandbox,
		sessionId,
		branch,
		pull,
		pushed: available?.headSha ?? null,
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
	});
	const keptLink = !!(
		draft.skills.size &&
		request.previous?.linkedToClaude &&
		request.previous.pull.number === available?.number
	);
	return {
		pull: result.pull,
		linkedToClaude: keptLink || linked || undefined,
		head: result.head ?? undefined,
		files: [...draft.files.keys()],
	};
}
