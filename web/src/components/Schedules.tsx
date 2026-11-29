/**
 * Settings' schedules: work items filed on a timer, such as "every Monday at 09:00, update dependencies in
 * acme/web". The list is the user actor's (`schedules`), read when the card opens and sent again after every change
 * and run (`UserEvents.schedules`). Each row says when it runs next and what its latest run came to, with Run now,
 * Pause or Resume, Edit and Delete. Shown only where the deployment has schedules (`PlatformInfo.items.schedules`).
 */
import {
	type ItemMode,
	MAX_ITEM_BODY_CHARS,
	MAX_SCHEDULE_NAME_CHARS,
	MAX_SCHEDULES,
	MAX_TITLE_CHARS,
	type Schedule,
	type ScheduleInput,
} from "@contract";
import { useId, useMemo, useState, type FormEvent } from "react";
import { relativeTime } from "../lib/format";
import { ITEM_MODE_WORDS } from "../lib/feature";
import { linkProps } from "../lib/router";
import {
	browserTimeZone,
	CRON_PRESETS,
	cronPreview,
	runWords,
	scheduleWords,
	timeZones,
	zonedTime,
} from "../lib/schedules";
import { useApp, useAuth } from "../state/app";
import { useNow } from "../state/hooks";
import { useLiveList } from "../state/liveList";
import { Dialog } from "./Dialog";
import { CardHead } from "./IntegrationCard";
import { ItemModeCost, ItemModePicker } from "./ItemModePicker";
import { ProviderIcon } from "./ProviderIcon";
import { RepositoryChoice, type RepositoryValue } from "./RepositoryChoice";
import { Failure } from "./ui/Failure";
import { LoadError } from "./ui/LoadError";
import { Menu } from "./ui/Menu";
import { Select } from "./ui/Select";
import { Loading, SkeletonLines } from "./ui/Skeleton";
import { StatusTag } from "./ui/StatusTag";

const readSchedules = (api: { schedules(): Promise<Schedule[]> }) => api.schedules();

/** Making a schedule, or changing one: what it files, where, and when. */
function ScheduleDialog({
	schedule,
	onClose,
	onSaved,
}: {
	schedule?: Schedule;
	onClose(): void;
	onSaved(schedule: Schedule): void;
}) {
	const { client, explain, platform } = useApp();
	const auth = useAuth();
	const now = useNow(60_000);
	const planFirst = platform.info?.items?.orchestrate !== false;
	const [name, setName] = useState(schedule?.name ?? "");
	const [repository, setRepository] = useState<RepositoryValue | null>(
		schedule ? { provider: "github", id: schedule.repository.id, branch: schedule.repository.branch ?? "" } : null,
	);
	const [mode, setMode] = useState<ItemMode>(schedule?.mode ?? "single");
	const [title, setTitle] = useState(schedule?.title ?? "");
	const [body, setBody] = useState(schedule?.body ?? "");
	const [cron, setCron] = useState(schedule?.cron ?? "0 9 * * 1");
	const [timeZone, setTimeZone] = useState(schedule?.timeZone ?? browserTimeZone());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const ids = {
		form: useId(),
		name: useId(),
		title: useId(),
		body: useId(),
		cron: useId(),
		zone: useId(),
		preview: useId(),
		cost: useId(),
	};
	const preview = cronPreview(cron, timeZone, now);
	const zones = useMemo(() => timeZones(timeZone), [timeZone]);
	const ready =
		name.trim() !== "" && repository !== null && title.trim() !== "" && body.trim() !== "" && preview.ok && !busy;

	const save = async (event: FormEvent) => {
		event.preventDefault();
		if (!ready || !repository) return;
		setBusy(true);
		setError(null);
		const asked: ScheduleInput = {
			name: name.trim(),
			repository: { id: repository.id, ...(repository.branch && { branch: repository.branch }) },
			mode,
			title: title.trim(),
			body: body.trim(),
			cron: cron.trim(),
			timeZone,
		};
		try {
			if (!schedule) onSaved(await client.user(auth).createSchedule(asked));
			else {
				// Only what changed: a repository given again is checked at GitHub again.
				const kept = schedule.repository;
				const change: Partial<ScheduleInput> = {
					...(asked.name !== schedule.name && { name: asked.name }),
					...((repository.id !== kept.id || (repository.branch || null) !== kept.branch) && {
						repository: asked.repository,
					}),
					...(mode !== schedule.mode && { mode }),
					...(asked.title !== schedule.title && { title: asked.title }),
					...(asked.body !== schedule.body && { body: asked.body }),
					...(asked.cron !== schedule.cron && { cron: asked.cron }),
					...(timeZone !== schedule.timeZone && { timeZone }),
				};
				onSaved(Object.keys(change).length ? await client.user(auth).updateSchedule(schedule.id, change) : schedule);
			}
			onClose();
		} catch (failure) {
			setError(explain(failure));
			setBusy(false);
		}
	};

	return (
		<Dialog
			title={schedule ? `Edit “${schedule.name}”` : "New schedule"}
			lede={schedule ? undefined : "Files a work item on a timer and starts it, as if you filed it yourself."}
			onClose={onClose}
			dismissable={!busy}
			footer={
				<>
					<button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
						Cancel
					</button>
					<button type="submit" form={ids.form} className="button button-primary" disabled={!ready}>
						{busy ? "Saving…" : schedule ? "Save changes" : "Make schedule"}
					</button>
				</>
			}
		>
			<form id={ids.form} className="item-form automation-form" onSubmit={save}>
				<div>
					<label className="label" htmlFor={ids.name}>
						Name
					</label>
					<input
						id={ids.name}
						className="input"
						value={name}
						maxLength={MAX_SCHEDULE_NAME_CHARS}
						placeholder="Weekly dependency update"
						onChange={event => setName(event.target.value)}
						readOnly={busy}
						data-autofocus
					/>
				</div>
				<RepositoryChoice
					value={repository}
					onChange={setRepository}
					disabled={busy}
					kept={schedule ? { provider: "github", ...schedule.repository } : undefined}
					emptyNote="A schedule pushes its work, so it needs a GitHub repository you can push to. Connect GitHub above, or ask for write access."
				/>
				<div>
					<label className="label" htmlFor={ids.title}>
						Item title
					</label>
					<input
						id={ids.title}
						className="input"
						value={title}
						maxLength={MAX_TITLE_CHARS}
						placeholder="Update dependencies"
						onChange={event => setTitle(event.target.value)}
						readOnly={busy}
					/>
				</div>
				<div>
					<label className="label" htmlFor={ids.body}>
						What to do
					</label>
					<textarea
						id={ids.body}
						className="input textarea"
						rows={4}
						value={body}
						maxLength={MAX_ITEM_BODY_CHARS}
						placeholder="Update the dependencies to their latest compatible versions, run the tests, and say in the pull request which ones could not move and why."
						onChange={event => setBody(event.target.value)}
						readOnly={busy}
					/>
					<p className="field-note">Each run files this as a new item, in your words, and starts it.</p>
				</div>
				{planFirst ? (
					<div>
						<span className="label">How it runs</span>
						<ItemModePicker value={mode} onChange={setMode} disabled={busy} costId={ids.cost} />
						<ItemModeCost id={ids.cost} mode={mode} />
					</div>
				) : null}
				<fieldset className="automation-when">
					<legend className="label">When</legend>
					<div className="automation-presets" role="group" aria-label="Common times">
						{CRON_PRESETS.map(preset => (
							<button
								key={preset.cron}
								type="button"
								className="automation-preset"
								aria-pressed={cron.trim() === preset.cron}
								onClick={() => setCron(preset.cron)}
								disabled={busy}
							>
								{preset.label}
							</button>
						))}
					</div>
					<div className="automation-when-fields">
						<div>
							<label className="label" htmlFor={ids.cron}>
								Cron (minute hour day month weekday)
							</label>
							<input
								id={ids.cron}
								className={`input input-mono${preview.ok ? "" : " input-invalid"}`}
								value={cron}
								spellCheck={false}
								autoComplete="off"
								aria-invalid={!preview.ok}
								aria-describedby={ids.preview}
								onChange={event => setCron(event.target.value)}
								readOnly={busy}
							/>
						</div>
						<div>
							<label className="label" htmlFor={ids.zone}>
								Time zone
							</label>
							<Select
								id={ids.zone}
								menuLabel="Time zone"
								value={timeZone}
								onChange={setTimeZone}
								disabled={busy}
								filter="Search time zones"
								options={zones.map(zone => ({ value: zone, label: zone.replaceAll("_", " "), textValue: zone }))}
							/>
						</div>
					</div>
					<p id={ids.preview} className={`automation-preview${preview.ok ? "" : " tone-bad"}`} aria-live="polite">
						{preview.ok ? preview.sentence : preview.problem}
					</p>
					<p className="field-note">At most once an hour. Skipped while the item it filed before is still open.</p>
				</fieldset>
				<Failure error={error} />
			</form>
		</Dialog>
	);
}

function DeleteDialog({
	schedule,
	onClose,
	onDeleted,
}: {
	schedule: Schedule;
	onClose(): void;
	onDeleted(list: Schedule[]): void;
}) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const remove = async () => {
		setBusy(true);
		setError(null);
		try {
			onDeleted(await client.user(auth).deleteSchedule(schedule.id));
			onClose();
		} catch (failure) {
			setError(explain(failure));
			setBusy(false);
		}
	};
	return (
		<Dialog
			title={`Delete “${schedule.name}”?`}
			size="small"
			onClose={onClose}
			dismissable={!busy}
			footer={
				<>
					<button type="button" className="button button-quiet" onClick={onClose} disabled={busy}>
						Keep it
					</button>
					<button type="button" className="button button-danger" onClick={remove} disabled={busy}>
						{busy ? "Deleting…" : "Delete schedule"}
					</button>
				</>
			}
		>
			<p>It files nothing more. Work items it filed stay. To stop it for a while instead, pause it.</p>
			<Failure error={error} />
		</Dialog>
	);
}

/** What the latest run came to, with a link to the item it filed or waits on. */
function LastRun({ schedule, now }: { schedule: Schedule; now: number }) {
	const run = schedule.lastRun;
	if (!run) return <span className="automation-last">Has not run yet</span>;
	const { words, tone, itemId } = runWords(run);
	return (
		<span className={`automation-last tone-${tone}`}>
			<span>
				{words} · {relativeTime(run.at, now)}
			</span>
			{itemId ? (
				<a className="link" {...linkProps({ name: "item", id: itemId })}>
					Open the item →
				</a>
			) : null}
		</span>
	);
}

function ScheduleRow({
	schedule,
	now,
	onChanged,
	onEdit,
	onDelete,
}: {
	schedule: Schedule;
	now: number;
	onChanged(schedule: Schedule): void;
	onEdit(): void;
	onDelete(): void;
}) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [busy, setBusy] = useState<"run" | "pause" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const act = async (what: "run" | "pause", call: () => Promise<Schedule>) => {
		setBusy(what);
		setError(null);
		try {
			onChanged(await call());
		} catch (failure) {
			setError(explain(failure));
		} finally {
			setBusy(null);
		}
	};
	const api = client.user(auth);
	const { repository } = schedule;
	return (
		<li className="mapping-row automation-row">
			<div className="mapping-line automation-line">
				<span className="automation-main">
					<span className="automation-title">
						<span className="mapping-from-name">{schedule.name}</span>
						{schedule.enabled ? null : <StatusTag tone="off">Paused</StatusTag>}
					</span>
					<span className="automation-meta">
						<span className="automation-repo">
							<ProviderIcon id="github" size={11} />
							{repository.owner}/{repository.name}
							{repository.branch ? ` · ${repository.branch}` : ""}
						</span>
						<span>{ITEM_MODE_WORDS[schedule.mode].name}</span>
					</span>
					<span className="automation-when-line">
						{scheduleWords(schedule.cron)} <span className="automation-zone">{schedule.timeZone}</span>
						{schedule.nextRunAt !== null ? (
							<span className="automation-next"> · next {zonedTime(schedule.nextRunAt, schedule.timeZone)}</span>
						) : null}
					</span>
					<LastRun schedule={schedule} now={now} />
				</span>
				<span className="mapping-actions automation-actions">
					<button
						type="button"
						className="button button-outline button-small"
						disabled={busy !== null}
						onClick={() => void act("run", () => api.runScheduleNow(schedule.id))}
					>
						{busy === "run" ? "Filing…" : "Run now"}
						<span className="visually-hidden"> {schedule.name}</span>
					</button>
					<Menu
						align="end"
						spec={{
							label: `${schedule.name} actions`,
							hints: false,
							width: 200,
							groups: [
								{
									id: "actions",
									items: [
										schedule.enabled
											? {
													id: "pause",
													label: "Pause",
													disabled: busy !== null,
													onSelect: () => void act("pause", () => api.pauseSchedule(schedule.id)),
												}
											: {
													id: "resume",
													label: "Resume",
													disabled: busy !== null,
													onSelect: () => void act("pause", () => api.resumeSchedule(schedule.id)),
												},
										{ id: "edit", label: "Edit…", disabled: busy !== null, onSelect: onEdit },
										{ id: "delete", label: "Delete…", tone: "warn", disabled: busy !== null, onSelect: onDelete },
									],
								},
							],
						}}
						trigger={props => (
							<button
								type="button"
								className="icon-button"
								aria-label={`More actions for ${schedule.name}`}
								title="More actions"
								{...props}
							>
								<span aria-hidden="true">⋯</span>
							</button>
						)}
					/>
				</span>
			</div>
			{error ? <Failure error={error} /> : null}
		</li>
	);
}

export function Schedules() {
	const now = useNow(60_000);
	const { list, error, reload, replace } = useLiveList<Schedule>(readSchedules, "onSchedules");
	const [editing, setEditing] = useState<Schedule | "new" | null>(null);
	const [deleting, setDeleting] = useState<Schedule | null>(null);
	const full = list !== null && list.length >= MAX_SCHEDULES;
	const put = (schedule: Schedule) => {
		const current = list ?? [];
		replace(
			current.some(one => one.id === schedule.id)
				? current.map(one => (one.id === schedule.id ? schedule : one))
				: [...current, schedule],
		);
	};

	return (
		<section className="usage-section integration automations schedules" aria-labelledby="settings-schedules">
			<CardHead
				titleId="settings-schedules"
				mark={<ProviderIcon id="schedule" size={18} />}
				name="Schedules"
				badge={
					list && list.length > 0 ? <span className="usage-count">{`${list.length} of ${MAX_SCHEDULES}`}</span> : null
				}
				what="File a work item on a timer."
				action={
					<button
						type="button"
						className="button button-outline button-small"
						onClick={() => setEditing("new")}
						disabled={list === null || full}
						title={full ? `An account can keep ${MAX_SCHEDULES} schedules: delete one first` : undefined}
					>
						New schedule…
					</button>
				}
			/>
			<div className="integration-body">
				{full ? (
					<p className="usage-note tone-warn">
						An account can keep {MAX_SCHEDULES} schedules: delete one to make another.
					</p>
				) : null}
				{list !== null && error ? <LoadError inline stale error={error} reload={reload} /> : null}
				{list === null ? (
					error ? (
						<LoadError subject="Your schedules" error={error} reload={reload} />
					) : (
						<Loading label="Loading your schedules">
							<SkeletonLines title={false} lines={[58]} />
						</Loading>
					)
				) : list.length === 0 ? (
					<div className="automation-empty">
						<p className="usage-empty">No schedule yet.</p>
						<p className="field-note">
							For work that comes round again: “Every Monday at 09:00, update dependencies in acme/web.” Each run files
							the item you wrote and starts it, at most once an hour.
						</p>
					</div>
				) : (
					<ul className="mapping-list" aria-label="Your schedules">
						{list.map(schedule => (
							<ScheduleRow
								key={schedule.id}
								schedule={schedule}
								now={now}
								onChanged={put}
								onEdit={() => setEditing(schedule)}
								onDelete={() => setDeleting(schedule)}
							/>
						))}
					</ul>
				)}
			</div>
			{editing ? (
				<ScheduleDialog
					schedule={editing === "new" ? undefined : editing}
					onClose={() => setEditing(null)}
					onSaved={put}
				/>
			) : null}
			{deleting ? <DeleteDialog schedule={deleting} onClose={() => setDeleting(null)} onDeleted={replace} /> : null}
		</section>
	);
}
