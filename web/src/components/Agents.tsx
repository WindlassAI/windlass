/**
 * The user's agents as rows, with rename and delete: among the work items in the Factory's lanes (`useAgentRows`,
 * each row tagged "Agent"), or as a list of their own, folded so that the page stays readable (`AgentList`). What a
 * fold hides is said in numbers, and an agent that is at work or waits on its user is never among it.
 */
import { MAX_TITLE_CHARS, type PullRequestInfo, type SessionSummary, type TurnOutcome } from "@contract";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { acpHarnessName, sessionModelWords } from "../lib/acp";
import { absoluteTime, clockDuration, plural, relativeTime } from "../lib/format";
import { foldGroup } from "../lib/repositories";
import { linkProps } from "../lib/router";
import { useApp, useAuth } from "../state/app";
import { useNow } from "../state/hooks";
import { Dialog } from "./Dialog";
import { FOLD_WORDS, FoldToggle } from "./Fold";
import { MergedIcon, PencilIcon, PullRequestIcon, RingIcon, TrashIcon, WarnIcon } from "./Icons";
import { OUTCOME_TONE, OUTCOME_WORD, OutcomeGlyph, STATUS_WORD, StatusGlyph } from "./Status";
import { AgentGlyph } from "./ui/Pill";

function repoName(url: string): string {
	return url.replace(/^https:\/\//, "").replace(/\.git$/, "");
}

/**
 * `grouped`: the row stands under its repository's name, so it says the branch and not the repository again.
 * `tagged`: it stands among work items, so it says it is an agent, and on which repository.
 */
function AgentRow({
	session,
	now,
	grouped,
	tagged = false,
	onDelete,
}: {
	session: SessionSummary;
	now: number;
	grouped: boolean;
	tagged?: boolean;
	onDelete(session: SessionSummary): void;
}) {
	const actions = useAgentActions(session, onDelete);

	const active = session.status !== "idle";
	const waiting = session.status === "waiting";
	const working = active && !waiting;
	const pull = session.pullRequest ?? null;
	// Finished with: its pull request was merged or closed. The row steps back a shade.
	const settled = !active && (pull?.state === "merged" || pull?.state === "closed");
	return (
		<li
			className={`agent-row agent-row-session${working ? " agent-row-active" : ""}${settled ? " agent-row-settled" : ""}`}
			data-status={session.status}
		>
			<span className="agent-glyph">
				<RowGlyph session={session} />
			</span>
			<div className="agent-main">
				{actions.form ?? (
					<a className="agent-title" {...linkProps({ name: "session", id: session.id })}>
						{session.title}
						{waiting ? <span className="visually-hidden"> (waiting for your answer)</span> : null}
					</a>
				)}
				<p className="agent-meta">
					{tagged ? <AgentTag /> : null}
					<span className="agent-harness">
						<AgentGlyph harness={session.harness ?? "windlass"} size={11} inline />
						{acpHarnessName(session) ?? "Windlass"}
						<span className="agent-model"> · {sessionModelWords(session)}</span>
					</span>
					<span>{session.place.kind === "machine" ? "your machine" : "hosted"}</span>
					{tagged && session.repository ? (
						<span className="agent-repo">
							{session.repository.owner}/{session.repository.name}
						</span>
					) : grouped && session.repository ? (
						<span className="agent-repo">{session.repository.branch}</span>
					) : session.repoUrl ? (
						<span className="agent-repo">{repoName(session.repoUrl)}</span>
					) : null}
					<span>{session.turns === 0 ? "no turns" : plural(session.turns, "turn")}</span>
				</p>
			</div>
			<div className="agent-state">
				{waiting ? (
					<span className="agent-chip agent-chip-needs">needs you</span>
				) : active ? (
					<span className={`agent-chip agent-chip-live agent-chip-${session.status}`}>
						{STATUS_WORD[session.status]}
					</span>
				) : null}
				{pull ? <PullChip pull={pull} /> : null}
				{session.continuedFrom ? (
					<span className="agent-chip agent-chip-quiet" title={`Continued from ${session.continuedFrom.title}`}>
						continued
						<span className="visually-hidden"> from {session.continuedFrom.title}</span>
					</span>
				) : null}
				{/* A turn that ended well says so with its glyph; any other ending says it in words. */}
				{active || session.lastOutcome === "succeeded" ? null : <OutcomeChip outcome={session.lastOutcome} />}
				{session.sandbox === "running" && !active ? (
					<span className="agent-chip agent-chip-sandbox" title="Its sandbox is running">
						<span className="agent-chip-dot" aria-hidden="true" />
						sandbox
						<span className="visually-hidden"> running</span>
					</span>
				) : null}
			</div>
			<RowTime session={session} now={now} working={working} />
			{actions.buttons}
			{/* The line paying out under an agent at work: it runs while the drum turns. */}
			{working ? <span className="agent-line" aria-hidden="true" /> : null}
		</li>
	);
}

/**
 * Renaming an agent in place and deleting it, wherever it is shown (a row, a board card, an ended line): `form`
 * stands where its title was while it is renamed, `buttons` are the two actions. `onDelete` asks first.
 */
export function useAgentActions(
	session: SessionSummary,
	onDelete: (session: SessionSummary) => void,
): { form: ReactNode | null; buttons: ReactNode } {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [renaming, setRenaming] = useState(false);
	const [title, setTitle] = useState(session.title);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const input = useRef<HTMLInputElement>(null);
	const renameButton = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		if (renaming) input.current?.select();
	}, [renaming]);

	const closeRename = () => {
		setRenaming(false);
		setError(null);
		requestAnimationFrame(() => renameButton.current?.focus());
	};

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (!title.trim() || title === session.title) return closeRename();
		setSaving(true);
		try {
			await client.user(auth).renameSession(session.id, title);
			closeRename();
		} catch (failure) {
			setError(explain(failure));
		} finally {
			setSaving(false);
		}
	};

	const form = renaming ? (
		<form className="agent-rename" onSubmit={save}>
			<label className="visually-hidden" htmlFor={`rename-${session.id}`}>
				New title for {session.title}
			</label>
			<input
				ref={input}
				id={`rename-${session.id}`}
				className="input input-md"
				value={title}
				maxLength={MAX_TITLE_CHARS}
				onChange={event => setTitle(event.target.value)}
				onKeyDown={event => {
					if (event.key === "Escape") {
						event.preventDefault();
						setTitle(session.title);
						closeRename();
					}
				}}
				disabled={saving}
			/>
			<button type="submit" className="button button-primary button-small" disabled={saving || title.trim() === ""}>
				{saving ? "Saving…" : "Save"}
			</button>
			<button
				type="button"
				className="button button-quiet button-small"
				onClick={() => {
					setTitle(session.title);
					closeRename();
				}}
				disabled={saving}
			>
				Cancel
			</button>
			{error ? (
				<p className="field-note tone-bad" role="alert">
					{error}
				</p>
			) : null}
		</form>
	) : null;

	const buttons = (
		<span className="agent-actions">
			<button
				ref={renameButton}
				type="button"
				className="icon-button"
				aria-label={`Rename ${session.title}`}
				title="Rename"
				onClick={() => {
					setTitle(session.title);
					setRenaming(true);
				}}
			>
				<PencilIcon />
			</button>
			<button
				type="button"
				className="icon-button icon-button-danger"
				aria-label={`Delete ${session.title}`}
				title="Delete"
				onClick={() => onDelete(session)}
			>
				<TrashIcon />
			</button>
		</span>
	);
	return { form, buttons };
}

/** What sets one of the user's own agents apart among work items: they are filed, it is talked with turn by turn. */
export function AgentTag() {
	return (
		<span className="agent-tag" title="Your own agent, not a work item">
			Agent
		</span>
	);
}

/** The row's glyph: the drum turning while it works, the amber ask while it waits, how its last turn ended otherwise. */
function RowGlyph({ session }: { session: SessionSummary }) {
	if (session.status !== "idle") return <StatusGlyph status={session.status} size={16} />;
	const outcome = session.lastOutcome;
	if (outcome === null) return <RingIcon size={16} className="status-glyph status-idle" />;
	if (outcome === "succeeded")
		return <DoneGlyph open={session.pullRequest?.state === "open" || session.pullRequest?.state === "draft"} />;
	return <OutcomeGlyph outcome={outcome} size={15} />;
}

/** A turn that ended well: a check in a ring, in the good hue while its pull request is open, quiet once that is settled. */
function DoneGlyph({ open }: { open: boolean }) {
	return (
		<svg
			width={17}
			height={17}
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.5}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
			className={open ? "agent-done agent-done-open" : "agent-done"}
		>
			<circle cx="8" cy="8" r="6.2" />
			<path d="M5.4 8.2l1.8 1.8 3.4-3.6" />
		</svg>
	);
}

const PULL_WORD: Record<PullRequestInfo["state"], string> = {
	open: "open",
	draft: "draft",
	merged: "merged",
	closed: "closed",
};

function PullChip({ pull }: { pull: PullRequestInfo }) {
	return (
		<span className={`agent-chip agent-chip-pull agent-chip-pull-${pull.state}`} title={pull.title}>
			{pull.state === "merged" ? <MergedIcon size={12} /> : <PullRequestIcon size={12} />}#{pull.number}{" "}
			{PULL_WORD[pull.state]}
		</span>
	);
}

function OutcomeChip({ outcome }: { outcome: TurnOutcome | null }) {
	if (outcome === null) return <span className="agent-chip agent-chip-quiet">no turns yet</span>;
	const tone = OUTCOME_TONE[outcome];
	return (
		<span className={`agent-chip agent-chip-${tone}`}>
			<OutcomeGlyph outcome={outcome} size={11} />
			{OUTCOME_WORD[outcome]}
		</span>
	);
}

/** When it was last used; for an agent at work, how long its turn has run, ticking. */
function RowTime({ session, now, working }: { session: SessionSummary; now: number; working: boolean }) {
	const tick = useNow(1000, working);
	const iso = new Date(session.updatedAt).toISOString();
	if (working) {
		const start = session.turnStartedAt ?? session.updatedAt;
		const clock = clockDuration(Math.max(1000, tick - start));
		return (
			<time
				className="agent-time agent-time-live"
				dateTime={new Date(start).toISOString()}
				title={`Working since ${absoluteTime(start)}`}
			>
				<span className="visually-hidden">working for </span>
				{clock}
			</time>
		);
	}
	return (
		<time className="agent-time" dateTime={iso} title={absoluteTime(session.updatedAt)}>
			{relativeTime(session.updatedAt, now)}
		</time>
	);
}

function DeleteDialog({ session, onClose }: { session: SessionSummary; onClose(): void }) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const remove = async () => {
		setBusy(true);
		setError(null);
		try {
			await client.user(auth).deleteSession(session.id);
			onClose();
		} catch (failure) {
			setError(explain(failure));
			setBusy(false);
		}
	};

	return (
		<Dialog
			title="Delete this agent?"
			size="small"
			onClose={onClose}
			dismissable={!busy}
			footer={
				<>
					<button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
						Keep it
					</button>
					<button type="button" className="button button-danger" onClick={remove} disabled={busy}>
						{busy ? "Deleting…" : "Delete agent"}
					</button>
				</>
			}
		>
			<p>
				<strong>{session.title}</strong> will be removed with its conversation and its sandbox, including every file in
				the workspace. This cannot be undone.
			</p>
			{session.status !== "idle" ? (
				<p className="tone-warn">It is working right now; deleting it stops the turn.</p>
			) : null}
			{error ? (
				<p className="callout callout-bad" role="alert">
					<WarnIcon />
					<span>{error}</span>
				</p>
			) : null}
		</Dialog>
	);
}

/**
 * Rows of agents to stand among other rows, as the Factory's lanes have them: `row` makes one, tagged "Agent";
 * `dialog` is the question before one is deleted, rendered once beside them. `remove` asks that question for an
 * agent shown some other way (the board's cards, `useAgentActions`).
 */
export function useAgentRows(
	now: number,
	tagged = true,
): { row(session: SessionSummary): ReactNode; dialog: ReactNode; remove(session: SessionSummary): void } {
	const [deleting, setDeleting] = useState<SessionSummary | null>(null);
	return {
		row: session => (
			<AgentRow key={session.id} session={session} now={now} grouped={false} tagged={tagged} onDelete={setDeleting} />
		),
		dialog: deleting ? <DeleteDialog session={deleting} onClose={() => setDeleting(null)} /> : null,
		remove: setDeleting,
	};
}

/** The lists a user unfolded, by `foldKey`: they stay unfolded while the page is open, also across a visit to an agent. */
const unfolded = new Set<string>();

export function AgentList({
	sessions,
	limit,
	foldKey,
	label,
	tagged = false,
	now,
}: {
	/** In the order they are shown. */
	sessions: SessionSummary[];
	/** How many are shown while the list is folded (lib/repositories.ts, `foldGroup`). */
	limit: number;
	foldKey: string;
	label: string;
	tagged?: boolean;
	now: number;
}) {
	const [open, setOpen] = useState(() => unfolded.has(foldKey));
	const rows = useAgentRows(now, tagged);
	const listId = useId();
	const folded = foldGroup(sessions, limit);
	const shown = open ? sessions : folded.shown;
	const toggle = () => {
		if (open) unfolded.delete(foldKey);
		else unfolded.add(foldKey);
		setOpen(!open);
	};

	return (
		<>
			<ul className="agents" aria-label={label} id={listId}>
				{shown.map(rows.row)}
			</ul>
			{folded.hidden > 0 ? (
				<p className="agents-fold">
					<FoldToggle
						open={open}
						controls={listId}
						label={FOLD_WORDS.more(folded.hidden, folded.hidden === 1 ? "more agent" : "more agents")}
						onToggle={toggle}
					/>
					{open ? null : <span>used before the ones above; none of them is working</span>}
				</p>
			) : null}
			{rows.dialog}
		</>
	);
}
