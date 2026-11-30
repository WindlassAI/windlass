/**
 * A repository's onboarding, at the top of its overview: one card that says where the repository stands and
 * what to do next (lib/repo-onboarding.ts names the stage).
 *
 * - new: the steps setup takes, what it found saved, and "Start setup". Team notes are optional, folded.
 * - running: the same steps, with setup running; the page asks again every few seconds.
 * - review: the guide pull request to review, the files in it, the skills kept and left out with the reason,
 *   and any question a note raised.
 * - failed: the latest run ended with an error and no guide pull request is open: the server's error and
 *   "Run setup again".
 * - closed: the last guide pull request was closed without merging: "Run setup again".
 * - ready: "Agents can work here", the trust level, four health tiles and what is worth fixing, each with
 *   one action.
 *
 * The numbers the old section led with (track record, CI history), the weekly and guide check switches and the
 * notes sit in the fold under the card.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { offered } from "../../../server/src/factory/readiness-track";
import { readinessCriteria, readinessItem, type CriterionId } from "../../../server/src/factory/readiness";
import { absoluteTime, percent, plural } from "../lib/format";
import { ONBOARDING_STEPS, onboardingStage } from "../lib/repo-onboarding";
import { linkProps } from "../lib/router";
import type { RepositoryPage } from "../screens/Repository";
import { useApp, useAuth } from "../state/app";
import { CheckIcon, CrossIcon, ExternalIcon, RingIcon } from "./Icons";
import { Select } from "./ui";

/** The trust levels a repository climbs once setup passes, lowest first. */
const LEVELS = ["Ask first", "Small plans", "Full plans", "Earned merge"] as const;

export function RepositorySetupChecks({ page, offersItems }: { page: RepositoryPage; offersItems: boolean }) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [busy, setBusy] = useState<"offer" | "run" | "notes" | "weekly" | "guides" | CriterionId | number | null>(null);
	const [error, setError] = useState("");
	const [filed, setFiled] = useState<Record<string, string>>({});
	const data = page.view?.readiness;
	const [paste, setPaste] = useState("");
	const [excluded, setExcluded] = useState<string[]>([]);
	const [answers, setAnswers] = useState<Record<string, "" | "keep" | "drop">>({});
	const upload = useRef<HTMLInputElement>(null);
	const { notes = [], publication } = page.view?.knowledge ?? {};
	const check = page.view?.guideCheck;
	const questions = notes.filter(n => n.decision?.question);
	const selected = notes.filter(n => !excluded.includes(n.id)).map(n => n.id);
	const selectedAnswers: Record<string, "keep" | "drop"> = {};
	for (const { id } of questions) {
		const answer = answers[id];
		if (answer && selected.includes(id)) selectedAnswers[id] = answer;
	}
	const report = data?.latest;
	const running = data?.run === "running";
	const reload = page.reload;
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	useEffect(() => {
		if (!running) return;
		const timer = window.setInterval(reload, 5000);
		return () => window.clearInterval(timer);
	}, [running, reload]);
	async function submit(action: NonNullable<typeof busy>, work: () => Promise<void>) {
		setBusy(action);
		setError("");
		try {
			await work();
		} catch (err) {
			setError(explain(err));
		} finally {
			setBusy(null);
		}
	}
	if (!data || !page.view) return null;
	const view = page.view;
	const stage = onboardingStage(view);
	const disabled = busy !== null || page.access.state !== "usable";
	const ci = report?.ci;
	const start = () =>
		submit("run", async () => {
			const next = await client.user(auth).runReadiness(page.id, selected);
			if (mounted.current) page.replace(next);
		});
	function fileButton(criterion: CriterionId | number, label: string) {
		if (!report || !offersItems) return null;
		const task = readinessItem(page.id, report, criterion);
		const key = task.idempotencyKey!;
		return filed[key] ? (
			<a className="button button-outline button-small" {...linkProps({ name: "item", id: filed[key]! })}>
				Open work item
			</a>
		) : (
			<button
				className="button button-outline button-small"
				type="button"
				disabled={disabled}
				onClick={() =>
					submit(criterion, async () => {
						const made = await client.user(auth).createItem(task);
						setFiled(old => ({ ...old, [key]: made.id }));
					})
				}
			>
				{busy === criterion ? "Filing…" : label}
			</button>
		);
	}

	const settings = { name: "repository", id: page.id, view: "settings" } as const;
	const stepNote: Record<(typeof ONBOARDING_STEPS)[number]["id"], ReactNode> = {
		install: view.saved.setup
			? "Your saved setup command runs on a fresh checkout."
			: "No setup command is saved. Agents then start from a bare checkout and install things themselves.",
		checks: view.saved.checks
			? `Your ${plural(view.saved.checks, "saved check")} must pass in five minutes or less.`
			: "No checks are saved. Without one, agents can't show their changes work and the repository stays at Not ready.",
		learn:
			"Reads the code and its recent history: which files change together, where new pieces are registered, what breaks without a test failing.",
		guide:
			"A short guide for agents with the commands to run, change recipes and traps. A second reviewer checks every line first.",
	};
	// The wiring pass's read-only kind (`diagnosis.wiring.readOnly`): by the agent's tools, or by instruction only.
	const wiring = data.diagnosis?.wiring;
	const readOnlyLine = wiring?.readOnly ? (
		<p className="usage-note rob-readonly">
			{wiring.readOnly === "tools"
				? "Code reading was read-only by its tools: the agent could only list and read files."
				: "Code reading was read-only by instruction only: the agent could run commands."}
			{wiring.outcome !== "ran" && wiring.reason ? ` It did not finish: ${wiring.reason}` : null}
		</p>
	) : wiring && wiring.outcome !== "ran" && wiring.reason ? (
		<p className="usage-note rob-readonly">Code reading did not run: {wiring.reason}</p>
	) : null;
	// What the server said went wrong: the latest run's own error (the failed card shows it itself), and a failed
	// read of the default branch for this page.
	const runProblem = stage === "failed" || stage === "running" ? null : data.runError;
	const pageProblem = data.error && data.error !== data.runError ? data.error : null;
	const runAgain = (
		<button
			className={`button ${stage === "failed" || stage === "closed" ? "button-primary" : "button-outline"}`}
			type="button"
			disabled={disabled}
			onClick={start}
		>
			{busy === "run" ? "Starting…" : "Run setup again"}
		</button>
	);
	const weeklySwitch = (
		<label className="check setup-weekly">
			<input
				role="switch"
				type="checkbox"
				checked={data.weekly}
				disabled={busy !== null || (!data.weekly && page.access.state !== "usable")}
				onChange={event =>
					submit("weekly", async () => {
						await client.user(auth).setSetupWeekly(page.id, event.target.checked);
						if (mounted.current) reload();
					})
				}
			/>{" "}
			Run setup weekly
		</label>
	);
	// Why agents still ask first once the guide is in: what is missing or not passing, one case each.
	const trustBlocker = !view.saved.setup
		? !view.saved.checks
			? "Save a setup command and a check, then run setup again so agents can earn more trust here."
			: "Save a setup command, then run setup again so agents can earn more trust here."
		: !view.saved.checks
			? "Save a check, such as the test command your CI runs, then run setup again so agents can earn more trust here."
			: "Your saved setup command and checks have not both passed yet. Fix what fails, then run setup again so agents can earn more trust here.";

	// While running, the steps before the reported one are done and the reported one spins; without a report, all wait.
	const current = running && data.phase ? ONBOARDING_STEPS.findIndex(step => step.id === data.phase) : -1;
	const steps = (state: "todo" | "running") => (
		<ol className="rob-steps">
			{ONBOARDING_STEPS.map((step, i) => {
				const done = state === "running" && current > i;
				const now = state === "running" && current === i;
				return (
					<li key={step.id} className={`rob-step${done ? " rob-step-done" : now ? " rob-step-now" : ""}`}>
						<span className={`rob-num${now ? " rob-num-running" : done ? " rob-num-done" : ""}`} aria-hidden="true">
							{now ? <RingIcon size={12} /> : done ? <CheckIcon size={12} /> : i + 1}
						</span>
						<div className="rob-step-text">
							<strong>
								{step.title}
								{now ? (
									<span className="visually-hidden"> (running now)</span>
								) : done ? (
									<span className="visually-hidden"> (done)</span>
								) : null}
							</strong>
							<span>{stepNote[step.id]}</span>
						</div>
						{state === "todo" && (step.id === "install" || step.id === "checks") ? (
							<a className="link rob-step-link" {...linkProps(settings)}>
								{(step.id === "install" ? view.saved.setup : view.saved.checks) ? "Change" : "Add"}
							</a>
						) : null}
					</li>
				);
			})}
		</ol>
	);

	const notesFold = (
		<details className="setup-notes rob-notes">
			<summary>
				{notes.length ? `Notes for agents (${notes.length})` : "Have notes for agents already? Add them (optional)"}
			</summary>
			<div className="setup-note-fields">
				<p className="usage-note">
					Paste or upload Markdown, like old agent rules or a wiki page. Setup keeps only lines it can confirm in the
					code and asks you about the rest. Only you can see saved notes; they are deleted after 30 days or when their
					pull request closes.
				</p>
				<textarea
					className="input textarea"
					aria-label="Add a note"
					id="setup-note"
					rows={3}
					value={paste}
					placeholder="Paste repository notes…"
					onChange={e => setPaste(e.target.value)}
				/>
				<div className="setup-actions">
					<button
						className="button button-outline button-small"
						disabled={disabled || !paste.trim()}
						onClick={() =>
							submit("notes", async () => {
								if (new Blob([paste]).size > 262144) throw Error("Use up to 256 KB of notes.");
								page.replace(
									await client.user(auth).addSetupNotes(page.id, [{ label: "Pasted note.md", text: paste }]),
								);
								setPaste("");
							})
						}
					>
						Add note
					</button>
					<button className="link" disabled={disabled} onClick={() => upload.current?.click()}>
						Upload files
					</button>
					<input
						hidden
						type="file"
						multiple
						accept=".md,.mdc"
						aria-label="Upload Markdown notes"
						ref={upload}
						onChange={e => {
							const files = Array.from(e.target.files ?? []);
							e.target.value = "";
							if (files.length)
								void submit("notes", async () => {
									if (files.length > 20 || files.reduce((n, f) => n + f.size, 0) > 262144)
										throw Error("Choose up to 20 Markdown files and 256 KB.");
									page.replace(
										await client
											.user(auth)
											.addSetupNotes(
												page.id,
												await Promise.all(files.map(async f => ({ label: f.name, text: await f.text() }))),
											),
									);
								});
						}}
					/>
				</div>
				{notes.map(n => {
					const decision = n.decision;
					const lines = new Set(decision?.uses.map(u => u.path + ":" + u.line)).size;
					const details = [];
					if (lines) details.push(plural(lines, "line") + " used");
					if (decision?.question) details.push("1 question");
					if (decision && !details.length)
						details.push("Left out: " + (decision.verdict === "question" ? "needs an answer" : decision.verdict));
					return (
						<div className="setup-note-row" key={n.id}>
							<label className="check">
								<input
									type="checkbox"
									checked={!excluded.includes(n.id)}
									onChange={e =>
										setExcluded(e.target.checked ? excluded.filter(id => id !== n.id) : [...excluded, n.id])
									}
								/>
								{n.label}
							</label>
							<button
								className="link"
								disabled={busy !== null}
								onClick={() =>
									submit("notes", async () => page.replace(await client.user(auth).deleteSetupNote(page.id, n.id)))
								}
							>
								Delete
							</button>
							{details.length > 0 && <span className="usage-note">{details.join(" · ")}</span>}
						</div>
					);
				})}
			</div>
		</details>
	);

	// Skills: what the last run kept and what it left out, each with the reason.
	const skillFilings = view.readiness.diagnosis?.skills;
	const skillFiles = (publication?.files ?? []).filter(path => path.includes("/skills/"));
	const guideFiles = (publication?.files ?? []).filter(path => !path.includes("/skills/"));
	const droppedSkills = skillFilings
		? [
				...skillFilings.filings.flatMap(f => [...f.staticallyRejected, ...f.droppedBySmoke]),
				...skillFilings.droppedByReview,
			]
		: [];
	const skillName = (path: string) => path.replace(/^.*skills\/([^/]+)\/SKILL\.md$/, "$1");
	// Guides setup did not write (a requested guide at a symbolic link, such as AGENTS.md -> CLAUDE.md), and what a
	// draft or review filed over MCP means for how far it can be trusted.
	const leftOut = data?.diagnosis?.leftOut ?? [];
	const overMcp =
		data?.diagnosis?.draftOverMcp || data?.diagnosis?.reviewOverMcp ? (
			<div className="rob-mcp" role="note">
				{data.diagnosis.draftOverMcp && (
					<p>
						Draft filed over MCP: any process in the sandbox may have filed these guides, not only the drafting agent.
						Read them as instructions future agents will follow before merging.
					</p>
				)}
				{data.diagnosis.reviewOverMcp && (
					<p>
						Review filed over MCP: any process in the sandbox may have filed it, so it is not an independent check of
						these guides.
					</p>
				)}
			</div>
		) : null;

	const questionsBox = questions.length > 0 && (
		<div className="rob-questions">
			<p className="rob-kicker rob-kicker-warn">{plural(questions.length, "question")} from your notes</p>
			{questions.map(n => {
				const text = n.text.trim().replace(/\s+/g, " ");
				return (
					<div key={n.id} className="setup-question">
						<p>
							“{text.slice(0, 80)}
							{text.length > 80 && "…"}” <span>The agent asks: {n.decision?.question}</span>
						</p>
						<Select<"" | "keep" | "drop">
							className="setup-answer"
							aria-label={`Decision on “${text.slice(0, 60)}”`}
							menuLabel="Decision"
							value={answers[n.id] ?? ""}
							onChange={next => setAnswers({ ...answers, [n.id]: next })}
							options={[
								{ value: "", label: "Leave out for now" },
								{ value: "keep", label: "Keep if verified" },
								{ value: "drop", label: "Drop" },
							]}
						/>
					</div>
				);
			})}
			<button
				className="button button-outline button-small"
				disabled={disabled || running || !Object.keys(selectedAnswers).length}
				onClick={() =>
					submit("run", async () => {
						page.replace(await client.user(auth).runReadiness(page.id, selected, selectedAnswers));
						setAnswers({});
					})
				}
			>
				Apply answers
			</button>
		</div>
	);

	const levelIndex = report ? LEVELS.indexOf(report.level as (typeof LEVELS)[number]) : -1;
	const finding = (id: CriterionId) => report?.findings.find(f => f.id === id);
	const toFix = (report?.findings ?? []).filter(f => f.pass === false && f.id !== "setup" && f.id !== "checks");
	const missing = (report?.findings ?? []).filter(f => f.pass === false && (f.id === "setup" || f.id === "checks"));

	const offers = report
		? offered(report.record, view.defaults).map(offer => (
				<label key={offer} className="check setup-weekly rob-offer">
					<input
						type="checkbox"
						role="switch"
						checked={false}
						disabled={disabled}
						onChange={() =>
							submit("offer", async () => {
								await client.user(auth).saveRepositoryDefaults(page.id, { offer });
								reload();
							})
						}
					/>
					{offer === "Small plans"
						? "This repo earned Small plans — turn on auto-approve for small plans?"
						: `This repo earned merge for ${offer} — turn on auto-merge for ${offer} items?`}
				</label>
			))
		: null;

	return (
		<section id="repo-setup" className={`ws-section rob rob-${stage}`} aria-labelledby="setup-title">
			{stage === "new" ? (
				<div className="rob-card">
					<header className="rob-head">
						<h2 id="setup-title">Onboard this repository</h2>
						<p>
							Four steps, about 10 minutes. Nothing changes in the repository until you merge the pull request at the
							end.
						</p>
					</header>
					{steps("todo")}
					{notesFold}
					{!view.saved.setup || !view.saved.checks ? (
						<p className="rob-missing" role="note">
							{!view.saved.checks
								? "Add a check first, such as the test command your CI runs. Setup still writes the guide without one, but agents can't earn more trust here until a check passes. "
								: "Add a setup command first, such as your install command. Setup still writes the guide without one, but agents can't earn more trust here until it passes. "}
							<a className="link" {...linkProps(settings)}>
								Open saved settings
							</a>
						</p>
					) : null}
					<footer className="rob-foot">
						<button className="button button-primary" type="button" disabled={disabled} onClick={start}>
							{busy === "run" ? "Starting…" : "Start setup"}
						</button>
						<span>You can leave this page while it runs.</span>
					</footer>
				</div>
			) : stage === "running" ? (
				<div className="rob-card">
					<header className="rob-head">
						<h2 id="setup-title">
							{current >= 0
								? `${ONBOARDING_STEPS[current]!.title} · step ${current + 1} of 4`
								: "Setting up this repository"}
						</h2>
						<p>Installing, running the checks, reading the code and drafting the guide. This takes about 10 minutes.</p>
						<div className="rob-progress" role="progressbar" aria-label="Setup is running">
							<span />
						</div>
					</header>
					{steps("running")}
					<footer className="rob-foot">
						<span>You can close this page. The guide waits here for your review when it is ready.</span>
					</footer>
				</div>
			) : stage === "failed" ? (
				<div className="rob-card">
					<header className="rob-head">
						<p className="rob-kicker rob-kicker-warn">Setup failed</p>
						<h2 id="setup-title">Setup did not finish</h2>
						<p>No guide pull request is open for this repository. Fix what the message says, then run setup again.</p>
					</header>
					<p className="rob-missing rob-failure" role="alert">
						{data.runError}
					</p>
					<footer className="rob-foot">
						{runAgain}
						<a className="link" {...linkProps(settings)}>
							Open saved settings
						</a>
					</footer>
				</div>
			) : stage === "closed" ? (
				<div className="rob-card">
					<header className="rob-head">
						<p className="rob-kicker rob-kicker-warn">Guide not merged</p>
						<h2 id="setup-title">The last guide pull request was closed without merging</h2>
						<p>
							No guide reached the default branch, so agents work here without one. Run setup again to draft a new one.
						</p>
					</header>
					<footer className="rob-foot">
						{runAgain}
						{publication ? (
							<a className="link" href={publication.pull.url} target="_blank" rel="noreferrer">
								Closed pull request #{publication.pull.number}
								<ExternalIcon size={12} />
							</a>
						) : null}
					</footer>
				</div>
			) : stage === "review" ? (
				<div className="rob-card">
					<header className="rob-head rob-head-row">
						<div>
							<p className="rob-kicker">Step 4 of 4</p>
							<h2 id="setup-title">Your guide is ready to review</h2>
							<p>Merge the pull request when you are happy with it; agents use the guide right after.</p>
						</div>
						{check?.result ? (
							<a
								className={`chip rob-chip ${check.result.conclusion === "failure" ? "chip-warn" : "rob-chip-ok"}`}
								href={check.result.url}
								target="_blank"
								rel="noreferrer"
							>
								{check.result.conclusion === "failure" ? <CrossIcon size={11} /> : <CheckIcon size={11} />}
								{check.result.conclusion === "failure" ? "Reference check failed" : "References check out"}
							</a>
						) : null}
					</header>
					<div className="rob-columns">
						<div className="rob-files">
							<p className="rob-kicker">Guides</p>
							<ul>
								{guideFiles.map(path => (
									<li key={path}>
										<code>{path}</code>
									</li>
								))}
							</ul>
							{skillFiles.length || droppedSkills.length ? (
								<>
									<p className="rob-kicker">Skills</p>
									<ul>
										{skillFiles.map(path => (
											<li key={path} className="rob-skill-kept">
												<CheckIcon size={11} />
												<code>{skillName(path)}</code>
												<span>Its check ran and passed</span>
											</li>
										))}
										{droppedSkills.map(drop => (
											<li key={drop.path} className="rob-skill-dropped">
												<CrossIcon size={11} />
												<code>{skillName(drop.path)}</code>
												<span>Left out: {drop.reason}</span>
											</li>
										))}
									</ul>
								</>
							) : null}
							{leftOut.length ? (
								<>
									<p className="rob-kicker">Left out</p>
									<ul>
										{leftOut.map(note => (
											<li key={note} className="rob-skill-dropped">
												<CrossIcon size={11} />
												<span>{note}</span>
											</li>
										))}
									</ul>
								</>
							) : null}
							{overMcp}
							{readOnlyLine}
						</div>
						{questionsBox}
					</div>
					{offers}
					<footer className="rob-foot">
						{publication ? (
							<a className="button button-primary" href={publication.pull.url} target="_blank" rel="noreferrer">
								Review pull request #{publication.pull.number}
								<ExternalIcon size={12} />
							</a>
						) : null}
						{runAgain}
						<span>{plural(publication?.files.length ?? 0, "file")} in the pull request.</span>
					</footer>
				</div>
			) : (
				<div className="rob-card">
					<header className="rob-head rob-head-row">
						<div>
							<h2 id="setup-title">
								{levelIndex >= 0
									? "Agents can work here"
									: publication
										? "Guide merged; agents still ask first"
										: "Guides up to date; agents still ask first"}
							</h2>
							<p>{levelIndex >= 0 ? report?.record.progress : trustBlocker}</p>
						</div>
						{levelIndex >= 0 ? (
							<div className="rob-level" aria-label={`Trust level: ${report!.level}`}>
								<p>
									<span>Trust level</span>
									<strong>{report!.level}</strong>
								</p>
								<div className="rob-level-bar" aria-hidden="true">
									{LEVELS.map((level, i) => (
										<span key={level} className={i <= levelIndex ? "on" : ""} />
									))}
								</div>
							</div>
						) : null}
					</header>
					<ul className="rob-tiles" aria-label="Health">
						<li>
							<span>Install</span>
							<strong className={finding("setup")?.pass ? "ok" : "warn"}>
								{finding("setup")?.pass ? "Passes" : "Not proven"}
							</strong>
							<a className="link" {...linkProps(settings)}>
								Setup command
							</a>
						</li>
						<li>
							<span>Checks</span>
							<strong className={finding("checks")?.pass ? "ok" : "warn"}>
								{finding("checks")?.pass ? "Pass" : "Not proven"}
							</strong>
							<span>{plural(view.saved.checks, "check")}</span>
						</li>
						<li>
							<span>Guide</span>
							<strong className={!publication || publication.pull.state === "merged" ? "ok" : "warn"}>
								{publication?.pull.state === "merged" ? "Merged" : publication ? "Not merged" : "Up to date"}
							</strong>
							{publication ? (
								<a className="link" href={publication.pull.url} target="_blank" rel="noreferrer">
									Pull request #{publication.pull.number}
								</a>
							) : null}
						</li>
						<li>
							<span>CI on {ci?.branch ?? "main"}</span>
							<strong className={ci && ci.checked && ci.green / ci.checked >= 0.95 ? "ok" : "warn"}>
								{ci?.checked ? `${percent(ci.green / ci.checked)} green` : ci?.hasCi ? "No runs yet" : "No CI"}
							</strong>
							<span>{ci?.hasCi ? plural(ci.flaky.length, "flaky job") : "Nothing to read"}</span>
						</li>
					</ul>
					{offers}
					{missing.length || toFix.length || ci?.flaky.length ? (
						<div className="rob-fix">
							<h3>
								Worth fixing <span>· agents do better once these are done</span>
							</h3>
							<ul>
								{missing.map(f => (
									<li key={f.id}>
										<div>
											<strong>{f.id === "setup" ? "Save a setup command" : "Save a check"}</strong>
											<span>{f.reason}</span>
										</div>
										<a className="button button-outline button-small" {...linkProps(settings)}>
											Open saved settings
										</a>
									</li>
								))}
								{toFix.map(f => (
									<li key={f.id}>
										<div>
											<strong>{readinessCriteria.find(c => c.id === f.id)?.repair}</strong>
											<span>{f.reason}</span>
										</div>
										{fileButton(f.id, "File as work item")}
									</li>
								))}
								{ci?.flaky.map((job, i) => (
									<li key={job.name}>
										<div>
											<strong>
												<code>{job.name}</code> failed {job.count}× on {ci.branch}
											</strong>
											<span>Agents can't tell a flaky failure from one they caused.</span>
										</div>
										{fileButton(i, "File as work item")}
									</li>
								))}
							</ul>
						</div>
					) : null}
				</div>
			)}

			{error || runProblem || pageProblem ? (
				<div className="callout callout-warn rob-error" role="alert">
					{error ? <p>{error}</p> : null}
					{runProblem ? <p>The last setup run did not finish: {runProblem}</p> : null}
					{pageProblem ? <p>{pageProblem}</p> : null}
				</div>
			) : null}

			{stage === "new" && data.weekly ? weeklySwitch : null}
			{stage !== "new" ? (
				<details className="rob-more">
					<summary>Notes, history and settings</summary>
					<div className="rob-more-body">
						{report ? (
							<div className="setup-summary">
								<p>
									<strong>Track record:</strong> {report.record.verified} verified · {report.record.sentBack} sent back
									· {plural(report.record.reverts, "revert")}
								</p>
								<p className="usage-note">
									{report.record.firstTry} verified first try · {report.record.verified - report.record.firstTry} after
									fixes · {report.record.ciPassed} passed CI · {report.record.flaky} had a check fail on the base branch
									too · {report.record.merged} merged · {report.record.closed} closed without merging
									{data.builds &&
										` · ${data.builds.passed} of ${data.builds.total} recorded builds passed · setup succeeded in ${data.builds.setupPassed}`}
								</p>
								<p>
									<strong>CI history (30 days):</strong>{" "}
									{ci
										? `${ci.checked ? `${percent(ci.green / ci.checked)} green on ${ci.branch}` : ci.hasCi ? `No finished checks on ${ci.branch}` : "No CI to read"} · ${plural(ci.reverts, "revert")}${ci.redMerges > 0 ? ` · ${plural(ci.redMerges, "red commit")} after a merge` : ""}`
										: "Could not read CI history from GitHub"}
								</p>
								{ci && (
									<p className="usage-note">
										{data.ciReadFailed && "Could not refresh CI history from GitHub. "}Last read {absoluteTime(ci.at)}
									</p>
								)}
							</div>
						) : null}
						{weeklySwitch}
						{check && (
							<label className="check setup-weekly">
								<input
									role="switch"
									type="checkbox"
									checked={check.enabled}
									disabled={disabled}
									onChange={e =>
										submit("guides", async () =>
											page.replace(await client.user(auth).setGuideCheck(page.id, e.target.checked)),
										)
									}
								/>{" "}
								Check pull requests for broken guide references
							</label>
						)}
						{stage !== "review" ? readOnlyLine : null}
						{notesFold}
						{stage !== "review" && !!data.diagnosis?.leftOut?.length && (
							<div className="setup-result">
								<strong>Left out of the guide</strong>
								<ul>
									{data.diagnosis.leftOut.map(note => (
										<li key={note}>{note}</li>
									))}
								</ul>
							</div>
						)}
						{stage === "ready" ? (
							<button className="button button-outline button-small" type="button" disabled={disabled} onClick={start}>
								{busy === "run" ? "Starting…" : "Run setup again"}
							</button>
						) : null}
					</div>
				</details>
			) : null}
		</section>
	);
}
