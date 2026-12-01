import type { ActorCron } from "rivetkit";
import type { RawAccess } from "rivetkit/db";
import { config } from "../config.js";
import type { EnvironmentBuild, GithubId, RepositoryCheck, RepositoryStage } from "../contract.js";
import { environmentInputs, readEnvironments, sameInputs } from "../environments.js";
import {
	SETUP_PROGRESS,
	setupReport,
	type CiHistory,
	type Finding,
	type Judgment,
	type RepositoryReadiness,
	type SetupProgress,
} from "../factory/readiness.js";
import type { SetupDiagnosis, SetupPublication } from "../repo-setup/types.js";
import { REVIEW_MS } from "../repo-setup/review.js";
import { PUBLISH_RESERVE_MS } from "../repo-setup/publish.js";
import type { SetupScan } from "../github/setup-checks.js";
import { digest } from "../sandbox/snapshot-key.js";

type Db = Pick<RawAccess, "execute">;
export const READINESS_TICK = "internalReadinessTick";
export const scheduleName = (id: GithubId) => "repo-setup-" + id;
export async function scheduleSetup(cron: Pick<ActorCron, "set" | "delete">, id: GithubId, enabled: boolean) {
	const name = scheduleName(id);
	if (!enabled) return cron.delete(name);
	const minute = Number(BigInt(id) % 10080n);
	await cron.set({
		name,
		expression: `${minute % 60} ${Math.floor(minute / 60) % 24} * * ${Math.floor(minute / 1440)}`,
		action: READINESS_TICK,
		args: [id],
		maxHistory: 0,
	});
}

/**
 * Whether weekly setup runs are on for a repository is the user's setting, kept here; the cron job above is only what
 * fires them. `setup_weekly_read` records that the cron jobs set before this table existed were read into it once.
 */
export const SETUP_WEEKLY_TABLES = [
	"CREATE TABLE IF NOT EXISTS setup_weekly (repository TEXT PRIMARY KEY, since INTEGER NOT NULL)",
	"CREATE TABLE IF NOT EXISTS setup_weekly_read (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL)",
];

/** Turns weekly setup runs on or off: the job first, so a failed write leaves at worst a job that finds them off. */
export async function setWeeklySetup(
	cron: Pick<ActorCron, "set" | "delete">,
	db: Db,
	id: GithubId,
	enabled: boolean,
	now = Date.now(),
) {
	await scheduleSetup(cron, id, enabled);
	if (enabled)
		await db.execute("INSERT OR IGNORE INTO setup_weekly (repository, since) VALUES (?, ?)", String(id), now);
	else await db.execute("DELETE FROM setup_weekly WHERE repository = ?", String(id));
}

/** Until the cron jobs have been read into the table (`readWeeklyCrons`), the job itself answers. */
export async function weeklySetupOn(cron: Pick<ActorCron, "get">, db: Db, id: GithubId) {
	const [row] = await db.execute<{ weekly: number; done: number }>(
		"SELECT EXISTS (SELECT 1 FROM setup_weekly WHERE repository = ?) AS weekly, EXISTS (SELECT 1 FROM setup_weekly_read) AS done",
		String(id),
	);
	if (row?.done) return !!row.weekly;
	return !!(await cron.get(scheduleName(id)));
}

/** One-time, on wake: the repositories whose weekly job was set before the setting was kept in SQLite. */
export async function readWeeklyCrons(cron: Pick<ActorCron, "list">, db: Db, now = Date.now()) {
	if ((await db.execute("SELECT 1 FROM setup_weekly_read")).length) return;
	const prefix = scheduleName("");
	for (const job of await cron.list())
		if (job.name.startsWith(prefix) && job.action === READINESS_TICK)
			await db.execute(
				"INSERT OR IGNORE INTO setup_weekly (repository, since) VALUES (?, ?)",
				job.name.slice(prefix.length),
				now,
			);
	await db.execute("INSERT OR IGNORE INTO setup_weekly_read (id, at) VALUES (1, ?)", now);
}

export const READINESS_TABLE = `CREATE TABLE IF NOT EXISTS readiness (
	project TEXT NOT NULL, session TEXT PRIMARY KEY, at INTEGER NOT NULL, inputs TEXT, judgment TEXT, error TEXT, diagnosis TEXT, phase TEXT)`;
export const SETUP_TURN_MS = Math.min(config.turnTimeoutMs, 20 * 60_000);
/**
 * How long a started setup holds its repository: a draft run's whole limit (agent-session/turn.ts: the draft, its
 * review and its publication, which ends within its own limit), and 2 minutes more for the turn to start and to end.
 */
export const SETUP_LEASE_MS = SETUP_TURN_MS + REVIEW_MS + PUBLISH_RESERVE_MS + 2 * 60_000;

type ReadinessScan = SetupScan & { ci: CiHistory | null; ciReadFailed: boolean };

export async function cachedScan(db: Db, project: string) {
	const [row] = await db.execute<{ at: number; scan: string }>(
		"SELECT at, scan FROM setup_scan WHERE project=?",
		project,
	);
	return row && { at: row.at, ...(JSON.parse(row.scan) as ReadinessScan) };
}

export async function saveSetupScan(db: Db, project: string, at: number, files: SetupScan, ci: CiHistory | null) {
	const previous = await cachedScan(db, project);
	if (previous && previous.at > at) return previous;
	if (ci && previous?.ci?.revertedPulls)
		ci = { ...ci, revertedPulls: { ...previous.ci.revertedPulls, ...ci.revertedPulls } };
	const scan = { ...files, ci: ci ?? previous?.ci ?? null, ciReadFailed: ci === null };
	await db.execute(
		"INSERT OR REPLACE INTO setup_scan (project,at,scan) VALUES (?,?,?)",
		project,
		at,
		JSON.stringify(scan),
	);
	return { ...scan, at };
}

export function buildProof(build: EnvironmentBuild | undefined, checks: RepositoryCheck[]) {
	const results = build?.checks ?? [];
	const durationMs = results.reduce((total, check) => total + check.durationMs, 0);
	return {
		setupPassed:
			!!build &&
			!build.interrupted &&
			build.failure?.kind !== "setup" &&
			build.failure?.kind !== "clone" &&
			!!build.commit,
		checksPassed:
			!!build?.commit &&
			!build.interrupted &&
			checks.length > 0 &&
			results.length === checks.length &&
			checks.every(c => results.some(r => r.name === c.name && r.status === "passed")) &&
			durationMs <= 300_000,
		durationMs,
		measured: results.map(({ name, status, durationMs }) => ({ name, status, durationMs })),
	};
}

export async function setupInputs(
	db: Db,
	project: string,
	scan: ReadinessScan & { at: number },
	setup: string,
	checks: RepositoryCheck[],
) {
	const hashes = environmentInputs(setup, checks);
	const retained = (await readEnvironments(db, project)).flatMap(row =>
		row.attempt?.startedAt === row.ready?.startedAt ? [row.ready] : [row.attempt, row.ready],
	);
	const builds = retained.filter(
		(b): b is EnvironmentBuild =>
			!!b?.finishedAt && !b.interrupted && (!b.failure || ["setup", "code"].includes(b.failure.kind)),
	);
	const measured = retained
		.filter((b): b is EnvironmentBuild => !!b?.finishedAt && sameInputs(b, hashes))
		.sort((a, b) => b.finishedAt! - a.finishedAt!)
		.at(0);
	const evidence = {
		hasSavedSetup: !!setup,
		savedChecks: checks.map(c => c.name),
		buildCommit: measured?.commit ?? null,
		...buildProof(measured, checks),
	};
	const findings: Finding[] = [
		{
			id: "setup",
			pass: setup ? null : false,
			reason: setup ? "Setup command saved. Finish setup to check that it works." : "No setup command is saved.",
		},
		{
			id: "checks",
			pass: checks.length ? null : false,
			reason: checks.length ? "Checks saved. Finish setup to check their results and time." : "No checks are saved.",
		},
		...scan.findings,
	];
	return {
		builds: {
			setupPassed: builds.filter(b => b.failure?.kind !== "setup").length,
			passed: builds.filter(b => !b.failure && !b.codeFailures?.length).length,
			total: builds.length,
		},
		key: digest([scan.commit, hashes, evidence]),
		findings,
		evidence,
		at: scan.at,
		ci: scan.ci,
		ciReadFailed: scan.ciReadFailed,
	};
}

export async function repositoryReadiness(
	db: Db,
	project: string,
	inputs: Awaited<ReturnType<typeof setupInputs>> | null,
	weekly: boolean,
	scanError: string | null = null,
	items: import("../factory/readiness-track.js").ItemRecord[] = [],
): Promise<RepositoryReadiness> {
	const [attempt] = await db.execute<{
		judgment: string | null;
		error: string | null;
		diagnosis: string | null;
		phase: SetupProgress | null;
		at: number;
	}>(
		"SELECT judgment,error,diagnosis,phase,at FROM readiness WHERE project=? ORDER BY at DESC, rowid DESC LIMIT 1",
		project,
	);
	const { running, runError } = runOutcome(attempt, Date.now());
	let latest = null;
	if (inputs) {
		const [last] = await db.execute<{ judgment: string; at: number }>(
			"SELECT judgment,at FROM readiness WHERE project=? AND inputs=? AND judgment IS NOT NULL ORDER BY at DESC, rowid DESC LIMIT 1",
			project,
			inputs.key,
		);
		const result: Judgment | undefined = last && JSON.parse(last.judgment);
		const findings = inputs.findings.map(f => {
			const answer = result?.findings.find(r => r.id === f.id);
			// Setup and checks come from the recorded builds, so a later push to main or a refused guide filing keeps them.
			if (f.pass === null && (f.id === "setup" || f.id === "checks") && (answer || inputs.evidence.buildCommit)) {
				const setup = f.id === "setup";
				const pass = setup ? inputs.evidence.setupPassed : inputs.evidence.checksPassed;
				const subject = setup ? "Setup" : "All saved checks";
				const reason = pass
					? `${subject} passed on ${inputs.evidence.buildCommit!.slice(0, 7)}, setup unchanged since.`
					: setup
						? "No matching build shows that setup completed."
						: "No matching build passed all saved checks within five minutes.";
				return { ...f, pass, reason };
			}
			if (f.pass !== null || !answer) return f;
			return answer;
		});
		latest = setupReport(findings, last?.at ?? inputs.at, inputs.ci, items);
	}
	return {
		latest,
		builds: inputs?.builds,
		weekly,
		ciReadFailed: inputs?.ciReadFailed,
		...(attempt?.diagnosis && { diagnosis: JSON.parse(attempt.diagnosis) as SetupDiagnosis }),
		run: running ? "running" : attempt ? "finished" : "new",
		phase: running ? (attempt?.phase ?? null) : null,
		error: scanError ?? runError,
		runError,
	};
}

/**
 * How a project's latest setup attempt stands: running while it holds the lease, and its error once it ended.
 * An attempt that never wrote a result and lost its lease was interrupted.
 */
export function runOutcome(
	attempt: { judgment: string | null; error: string | null; at: number } | undefined,
	now: number,
) {
	const pending = !!attempt && !attempt.judgment && !attempt.error;
	const running = pending && now - attempt.at < SETUP_LEASE_MS;
	const runError = pending && !running ? "The setup check was interrupted." : (attempt?.error ?? null);
	return { running, runError };
}

/**
 * Every project's onboarding stage from its latest attempt and guide pull request alone, by the same rules and in the
 * same order as `onboardingStage` (web/src/lib/repo-onboarding.ts) reads a repository view; a project at "new" is left out.
 * No end time is stored, so a finished run counts from its start or from the guide pull request's last push.
 */
export async function onboardingStages(db: Db, now: number) {
	const attempts = await db.execute<{
		project: string;
		at: number;
		phase: SetupProgress | null;
		judgment: string | null;
		error: string | null;
	}>(
		"SELECT project,at,phase,judgment,error FROM (SELECT project,at,phase,judgment,error,row_number() OVER (PARTITION BY project ORDER BY at DESC, rowid DESC) AS n FROM readiness) WHERE n=1",
	);
	const published = await db.execute<{ project: string; result: string }>(
		"SELECT project,result FROM setup_publication",
	);
	const pulls = new Map(published.map(row => [row.project, (JSON.parse(row.result) as SetupPublication).pull]));
	const latest = new Map(attempts.map(attempt => [attempt.project, attempt]));
	const projects = new Set([...latest.keys(), ...pulls.keys()]);
	const stages = [...projects].flatMap((project): (Omit<RepositoryStage, "id" | "name"> & { project: string })[] => {
		const attempt = latest.get(project);
		const { running, runError } = runOutcome(attempt, now);
		if (running && attempt)
			return [{ project, stage: "running", step: attempt.phase, since: attempt.at, pull: null, error: null }];
		const pull = pulls.get(project);
		const link = pull ? { number: pull.number, url: pull.url } : null;
		if (pull?.state === "open" || pull?.state === "draft")
			return [{ project, stage: "review", step: null, since: pull.pushedAt, pull: link, error: null }];
		if (!attempt) return [];
		const since = Math.max(attempt.at, pull?.pushedAt ?? 0);
		if (runError) return [{ project, stage: "failed", step: null, since, pull: null, error: runError }];
		if (pull?.state === "closed") return [{ project, stage: "closed", step: null, since, pull: link, error: null }];
		return [{ project, stage: "ready", step: null, since, pull: null, error: null }];
	});
	// The newest first, so the rows keep their places from one ask to the next.
	return stages.sort((a, b) => b.since - a.since || a.project.localeCompare(b.project, "en", { numeric: true }));
}

export async function claimAssessment(db: Db, project: string, session: string, now: number): Promise<boolean> {
	const rows = await db.execute(
		`INSERT OR IGNORE INTO readiness(project,session,at) SELECT ?,?,?
		WHERE NOT EXISTS (SELECT 1 FROM readiness WHERE project=? AND judgment IS NULL AND error IS NULL AND at>?) RETURNING session`,
		project,
		session,
		now,
		project,
		now - SETUP_LEASE_MS,
	);
	return rows.length > 0;
}

/**
 * Renews a running setup's lease from `now`, when its turn, or a resumed segment of it, starts: the time it waited for
 * a machine's turn slot, or was paused, does not count against it. "ended" when the attempt is finished or cancelled
 * already, "taken" when another setup of the repository holds the lease now (this one's lapsed while it waited).
 */
export async function renewAssessment(
	db: Db,
	project: string,
	session: string,
	now: number,
): Promise<"renewed" | "ended" | "taken"> {
	const rows = await db.execute(
		`UPDATE readiness SET at=? WHERE session=? AND project=? AND judgment IS NULL AND error IS NULL
		AND NOT EXISTS (SELECT 1 FROM readiness WHERE project=? AND session<>? AND judgment IS NULL AND error IS NULL AND at>?)
		RETURNING session`,
		now,
		session,
		project,
		project,
		session,
		now - SETUP_LEASE_MS,
	);
	if (rows.length) return "renewed";
	const [own] = await db.execute(
		"SELECT 1 FROM readiness WHERE session=? AND project=? AND judgment IS NULL AND error IS NULL",
		session,
		project,
	);
	return own ? "taken" : "ended";
}

/** Moves a pending attempt to a later setup step; a late report of an earlier step is ignored. */
export async function recordSetupProgress(db: Db, attempt: string, step: SetupProgress) {
	if (!SETUP_PROGRESS.includes(step)) return;
	const earlier = SETUP_PROGRESS.slice(0, SETUP_PROGRESS.indexOf(step));
	await db.execute(
		`UPDATE readiness SET phase=? WHERE session=? AND judgment IS NULL AND error IS NULL AND (phase IS NULL OR phase IN (${earlier.map(() => "?").join(",") || "NULL"}))`,
		step,
		attempt,
		...earlier,
	);
}

export async function finishAssessment(
	db: Db,
	session: string,
	result: Judgment | string,
	diagnosis?: SetupDiagnosis | null,
) {
	await db.execute(
		"UPDATE readiness SET judgment=?,error=?,diagnosis=? WHERE session=? AND judgment IS NULL AND error IS NULL",
		typeof result === "string" ? null : JSON.stringify(result),
		typeof result === "string" ? result : null,
		diagnosis ? JSON.stringify(diagnosis) : null,
		session,
	);
}
