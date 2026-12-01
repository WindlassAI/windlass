/**
 * What the Factory shows beside its work items: the user's own agents and their repositories' setups.
 *
 * On the board an agent is a card in its lane (`AgentCard`: under Needs you while it asks, in Building while it
 * works), an ended one a line in Ended (`EndedAgent`), and the idle ones that can be continued are the recent
 * agents' strip between the tray and the pipeline (`RecentAgents`), which opens on the idle ones as rows. Each card
 * and line renames and deletes its agent as a row does (`useAgentActions`). A repository's setup is a card too
 * (`SetupCard`), and a row in the list (`SetupRow`): in progress while it runs, under Needs you while its guide
 * waits for review. Both lead to the Factory filtered to the repository, where its setup card is.
 */
import type { SessionSummary } from "@contract";
import { useCallback, useId, useState } from "react";
import { acpHarnessName, sessionModelWords } from "../lib/acp";
import { absoluteTime, plural, relativeTime } from "../lib/format";
import { ONBOARDING_STEPS, setupWords, type ShownSetup } from "../lib/repo-onboarding";
import { linkProps, type Route } from "../lib/router";
import { AgentList, AgentTag, useAgentActions } from "./Agents";
import { FileIcon, Mark, PullRequestIcon } from "./Icons";
import { AgentGlyph } from "./ui/Pill";

const placeWords = (session: SessionSummary) => (session.place.kind === "machine" ? "your machine" : "hosted");

const repositoryWords = (session: SessionSummary) =>
	session.repository ? `${session.repository.owner}/${session.repository.name}` : "no repository";

function When({ at, now, className }: { at: number; now: number; className: string }) {
	return (
		<time className={className} dateTime={new Date(at).toISOString()} title={absoluteTime(at)}>
			{relativeTime(at, now)}
		</time>
	);
}

/** `onDelete` asks before an agent is deleted (`useAgentRows`' `remove`). */
type AgentProps = { session: SessionSummary; onDelete(session: SessionSummary): void };

/** An agent that asks its user or is at work, as a card on the board. */
export function AgentCard({ session, now, onDelete }: AgentProps & { now: number }) {
	const asks = session.status === "waiting";
	const route: Route = { name: "session", id: session.id };
	const actions = useAgentActions(session, onDelete);
	return (
		<li className="board-card board-card-agent">
			<p className="board-card-kind">
				<AgentTag />
				<AgentGlyph harness={session.harness ?? "windlass"} size={11} inline />
				{asks ? null : <Mark size={13} turning className="status-glyph status-running" />}
				{actions.buttons}
			</p>
			{actions.form ?? (
				<a className="board-card-title" {...linkProps(route)}>
					{session.title}
					{asks ? <span className="visually-hidden"> (waiting for your answer)</span> : null}
				</a>
			)}
			<p className="board-card-why">
				{asks
					? "Asks before it goes on."
					: `${session.status === "starting" ? "Starting" : "Working"} · turn ${Math.max(1, session.turns)} · ${placeWords(session)}`}
			</p>
			<p className="board-card-meta">
				<span>
					{repositoryWords(session)}
					{session.pullRequest ? `#${session.pullRequest.number}` : ""}
				</span>
				<span>{`${acpHarnessName(session) ?? "Windlass"} · ${sessionModelWords(session)}`}</span>
			</p>
			<div className="board-card-foot">
				<span />
				{asks ? (
					<a className="board-card-action" {...linkProps(route)} aria-label={`Answer: ${session.title}`}>
						Answer
					</a>
				) : (
					<When at={session.updatedAt} now={now} className="board-card-time" />
				)}
			</div>
		</li>
	);
}

/** An agent whose last turn failed, could not run or was stopped, as a line in the board's Ended column. */
export function EndedAgent({ session, onDelete }: AgentProps) {
	const failed = session.lastOutcome !== "stopped";
	const actions = useAgentActions(session, onDelete);
	return (
		<li className="board-ended-agent" data-state={failed ? "failed" : "cancelled"}>
			{actions.form ?? (
				<a className="board-ended-title" {...linkProps({ name: "session", id: session.id })}>
					<AgentGlyph harness={session.harness ?? "windlass"} size={10} inline />
					{session.title}
				</a>
			)}
			<span className="board-ended-meta">
				agent · {failed ? "failed" : "stopped"}
				{session.pullRequest ? ` · #${session.pullRequest.number}` : ""}
			</span>
			{actions.buttons}
		</li>
	);
}

/** The four steps of a running setup, the ones done filled and the one it is on lit. */
function SetupSteps({ step }: { step: number }) {
	return (
		<span className="setup-steps" aria-hidden="true">
			{ONBOARDING_STEPS.map((one, index) => (
				<span key={one.id} className={index < step ? "done" : index === step ? "now" : undefined} />
			))}
		</span>
	);
}

function SetupKind() {
	return (
		<span className="agent-tag agent-tag-setup">
			<FileIcon size={10} />
			Repo setup
		</span>
	);
}

/** A repository's setup, as a card on the board. */
export function SetupCard({ setup, now }: { setup: ShownSetup; now: number }) {
	const words = setupWords(setup);
	const route: Route = { name: "factory", repository: setup.id };
	const running = setup.stage === "running";
	return (
		<li className="board-card board-card-setup">
			<p className="board-card-kind">
				<SetupKind />
				{running ? <Mark size={13} turning className="status-glyph status-running" /> : null}
			</p>
			<a className="board-card-title" {...linkProps(route)}>
				{words.title}
			</a>
			<p className="board-card-why">{words.line}</p>
			{running ? <SetupSteps step={words.step} /> : null}
			<div className="board-card-foot">
				<span />
				{running ? (
					<When at={setup.since} now={now} className="board-card-time" />
				) : (
					<a className="board-card-action" {...linkProps(route)} aria-label={`Review: ${words.title}`}>
						Review
					</a>
				)}
			</div>
		</li>
	);
}

/** A repository's setup, as a row among the work items of the list. */
export function SetupRow({ setup, now }: { setup: ShownSetup; now: number }) {
	const words = setupWords(setup);
	const route: Route = { name: "factory", repository: setup.id };
	const running = setup.stage === "running";
	return (
		<li className={`agent-row item-row setup-row${running ? " agent-row-active" : ""}`}>
			<span className="agent-glyph">
				{running ? <Mark size={18} turning className="status-glyph status-running" /> : <PullRequestIcon size={16} />}
			</span>
			<div className="agent-main">
				<a className="agent-title" {...linkProps(route)}>
					{words.title}
				</a>
				<p className="item-row-why">{words.line}</p>
				<p className="agent-meta">
					<SetupKind />
					{running ? <SetupSteps step={words.step} /> : null}
				</p>
			</div>
			<div className="agent-state">
				{running ? null : (
					<a className="button button-small button-outline" {...linkProps(route)}>
						Review
					</a>
				)}
			</div>
			<When at={setup.since} now={now} className="agent-time" />
		</li>
	);
}

/**
 * The idle agents that can be continued, newest first: a strip of small cards, as many as one row holds. Its toggle
 * opens all of them as rows. Ended agents are not here: their own entries under Ended can be renamed or deleted.
 */
export function RecentAgents({ recent, now }: { recent: readonly SessionSummary[]; now: number }) {
	const [open, setOpen] = useState(false);
	const [fits, setFits] = useState(6);
	const id = useId();
	const measure = useCallback((grid: HTMLUListElement | null) => {
		if (!grid) return;
		const count = () => setFits(getComputedStyle(grid).gridTemplateColumns.split(" ").length);
		count();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(count);
		observer.observe(grid);
		return () => observer.disconnect();
	}, []);
	if (recent.length === 0) return null;
	const shown = recent.slice(0, fits);
	return (
		<section className="recent-agents" aria-labelledby={`${id}-heading`}>
			<h2 className="board-heading recent-agents-heading" id={`${id}-heading`}>
				Recent agents <span className="board-column-count">{recent.length}</span>
				<span className="recent-agents-note">idle, ready to continue</span>
			</h2>
			{open ? (
				<div id={`${id}-list`} className="recent-agents-all">
					<AgentList
						sessions={[...recent]}
						limit={recent.length}
						foldKey="factory:idle"
						label="Your idle agents, the most recently used first"
						tagged
						now={now}
					/>
				</div>
			) : (
				<ul className="recent-agents-cards" id={`${id}-list`} ref={measure}>
					{shown.map(session => (
						<li key={session.id} className="recent-agent">
							<a
								className="recent-agent-title"
								{...linkProps({ name: "session", id: session.id })}
								title={session.title}
							>
								<AgentGlyph harness={session.harness ?? "windlass"} size={11} inline />
								<span className="recent-agent-text">{session.title}</span>
							</a>
							<span className="recent-agent-repo">
								{session.repository ? session.repository.name : "no repository"}
							</span>
							<span className="recent-agent-when">idle · {relativeTime(session.updatedAt, now)}</span>
						</li>
					))}
				</ul>
			)}
			{open || recent.length > shown.length ? (
				<button
					type="button"
					className="link board-toggle"
					aria-expanded={open}
					aria-controls={`${id}-list`}
					onClick={() => setOpen(!open)}
				>
					{open ? "Show fewer" : `Show all ${plural(recent.length, "idle agent")}`}
				</button>
			) : null}
		</section>
	);
}
