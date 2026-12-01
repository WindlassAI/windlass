/**
 * Where work runs and which agent does it: the account's defaults (Machines: the place; Settings →
 * Models: the agent), a repository's overrides, and the line that says what an item will run with.
 * Every value shown comes from the server's resolver (lib/run.ts); a save patches only what changed.
 */
import type { AccountDefaultsPatch, HarnessId, MachineSummary, RepositoryDefaults } from "@contract";
import { useId, useState, type ReactNode } from "react";
import { canonicalModelId, capabilitiesOf } from "../../../server/src/sandbox/harnesses.js";
import type { ResolvedRun, RunAccount, RunContext, RunSettings } from "../../../server/src/factory/decide-run";
import { HARNESS_NAMES } from "../lib/acp";
import { machineLabel } from "../lib/machines";
import {
	SOURCE_WORDS,
	agentOptions,
	agentsFor,
	modelKey,
	offeredModels,
	payerWords,
	placeName,
	runContext,
	runEfforts,
	runModelName,
	runWords,
	shownRun,
	sourceOf,
	OTHER_AGENT_PLAN_APPROVAL,
	type RunSource,
} from "../lib/run";
import { sizeLabel, sizeName } from "../lib/sizes";
import { linkProps } from "../lib/router";
import { useMachines } from "../state/machines";
import { useConnectionInputs } from "../state/connections";
import { useRunAccount } from "../state/run";
import { useApp, useAuth } from "../state/app";
import type { AccountState } from "../state/hooks";
import { CloudIcon, MachineIcon } from "./Icons";
import { EffortSelect, OfferedModelSelect } from "./ModelPicker";
import { GaveWayLine } from "./GaveWayLine";
import { AgentGlyph } from "./ui/Pill";
import { Segmented } from "./ui/Segmented";
import { Select } from "./ui/Select";
import { Loading, SkeletonField, SkeletonLines } from "./ui/Skeleton";

type Said = { tone: "good" | "bad"; text: string } | null;

function useSave() {
	const { explain } = useApp();
	const [saving, setSaving] = useState(false);
	const [said, setSaid] = useState<Said>(null);
	const save = async (run: () => Promise<void>) => {
		if (saving) return;
		setSaving(true);
		setSaid(null);
		try {
			await run();
			setSaid({ tone: "good", text: "Saved." });
		} catch (failure) {
			setSaid({ tone: "bad", text: explain(failure) });
		} finally {
			setSaving(false);
		}
	};
	const status = (
		<p
			className={`run-said${said?.tone === "bad" ? " tone-bad" : ""}`}
			role={said?.tone === "bad" ? "alert" : "status"}
		>
			{saving ? "Saving…" : (said?.text ?? "")}
		</p>
	);
	return { saving, save, status };
}

/** The machines, the sizes and the account as decideRun reads it (null while read). */
function useRunInputs() {
	const { platform } = useApp();
	const info = platform.info;
	const machines = useMachines(!!info?.machines);
	const list = machines.list ?? (info?.machines ? null : []);
	const account = useRunAccount(list ?? (machines.error === null ? null : []), useConnectionInputs());
	return { info, list, sizes: info?.hostedSizes ?? [], account };
}
type RunInputs = ReturnType<typeof useRunInputs>;

/** Why the run cannot be made (decideRun's refusal), or which saved model gave way. */
export function RunNotes({ run }: { run: ResolvedRun }) {
	return run.refused ? <p className="field-note tone-warn">{run.refused}</p> : <GaveWayLine run={run} />;
}

// ---- fields ---------------------------------------------------------------------------------------

function PlaceFields({
	run,
	inputs,
	disabled,
	inherited = false,
	onChange,
}: {
	run: ResolvedRun;
	inputs: RunInputs;
	disabled: boolean;
	/** The place shown comes from another layer (your default, on a repository's page). */
	inherited?: boolean;
	onChange(patch: AccountDefaultsPatch): void;
}) {
	const id = useId();
	const machines = inputs.list ?? [];
	const machine =
		typeof run.place === "object"
			? (machines.find(m => m.machineId === (run.place as { machine: string }).machine) ?? null)
			: null;
	const shown = run.place === "hosted" ? "hosted" : typeof run.place === "object" ? run.place.machine : "any-machine";
	// A place that comes from another layer is not this one's choice yet: the control shows it dimmed with nothing
	// chosen, so that choosing that same place saves it here (a control ignores its current value chosen again).
	const value = inherited ? "" : shown;
	const choose = (next: string) =>
		onChange(next === "hosted" ? { place: "hosted", placeFallback: null } : { place: { machine: next } });
	return (
		<div className="run-fields">
			<div className="field">
				<label className="label" htmlFor={id}>
					Runs on
				</label>
				<Select
					id={id}
					menuLabel="Runs on"
					value={value}
					inherited={inherited}
					placeholder={placeName(run.place, inputs.list)}
					disabled={disabled || inputs.list === null}
					onChange={choose}
					options={[
						{ value: "hosted", label: "Hosted" },
						...machines.map(m => ({ value: m.machineId, label: machineLabel(m) })),
						...(value === "any-machine" ? [{ value, label: "Any of your machines", disabled: true }] : []),
						...(!inherited && typeof run.place === "object" && !machine
							? [{ value, label: placeName(run.place, inputs.list), disabled: true }]
							: []),
					]}
				/>
			</div>
			{machine ? (
				<>
					<div className="field">
						<span className="label" id={id + "-offline"}>
							When it's offline
						</span>
						<Segmented
							fill
							aria-labelledby={id + "-offline"}
							value={run.fallback}
							disabled={disabled}
							onChange={choice => onChange({ placeFallback: choice })}
							options={[
								{ value: "wait" as const, label: "Wait for it" },
								{ value: "hosted" as const, label: "Offer Hosted" },
							]}
						/>
					</div>
				</>
			) : null}
		</div>
	);
}

function HostedFields({
	hosted,
	inputs,
	disabled,
	onChange,
}: {
	hosted: ResolvedRun;
	inputs: RunInputs;
	disabled: boolean;
	onChange(patch: AccountDefaultsPatch): void;
}) {
	const id = useId();
	return (
		<div className="run-fields">
			<div className="field">
				<label className="label" htmlFor={id}>
					Hosted size
				</label>
				<Select<string>
					id={id}
					menuLabel="Hosted size"
					value={hosted.size}
					disabled={disabled}
					onChange={next => onChange({ hostedSize: next as ResolvedRun["size"] })}
					options={inputs.sizes.map(size => ({ value: size.id, label: sizeLabel(size) }))}
				/>
			</div>
		</div>
	);
}

/**
 * One layer's model, effort and agent, model first: the models decideRun accepts here (`offeredModels`), each with
 * the agent and what pays; then the agent, an optional override, among those decideRun runs the model on.
 */
function AgentFields({
	run,
	account,
	context,
	layer,
	disabled,
	onChange,
	review = false,
}: {
	run: ResolvedRun;
	account: RunAccount;
	context: RunContext;
	/** The layer these fields save to. */
	layer: "account" | "repository";
	disabled: boolean;
	onChange(patch: AccountDefaultsPatch): void;
	/** The planning model (planner, reviewer, critic) in place of the builder's. */
	review?: boolean;
}) {
	const id = useId();
	const role = review ? "critic" : "builder";
	const key = modelKey(role);
	const saved = context[layer] ?? {};
	const without = (change: object): RunContext => ({ ...context, [layer]: { ...saved, ...change } });
	// What runs with nothing saved on this layer: its inherited model and agent.
	const below = shownRun(account, without({ [key]: null }), role);
	const automatic = shownRun(account, without({ harness: null }), role);
	const efforts = runEfforts(account, run);
	const own = review ? saved.reviewModel : saved.model;
	return (
		<>
			<div className="run-fields">
				<div className="field">
					<label className="label" htmlFor={id + "-model"}>
						{review ? "Planning model" : "Model"}
					</label>
					<OfferedModelSelect
						id={id + "-model"}
						label={review ? "Planning model" : "Model"}
						offered={offeredModels(account, without({ [key]: null }), role)}
						value={canonicalModelId(own) ?? ""}
						disabled={disabled}
						inherit={{
							label: review
								? "Same as building"
								: below.model
									? `${runModelName(below)} (${layer === "account" ? "default" : "your default"})`
									: `${HARNESS_NAMES[below.agent]}'s default`,
						}}
						onChange={next =>
							onChange(
								review ? { reviewModel: next || null, reviewEffort: null } : { model: next || null, effort: null },
							)
						}
					/>
				</div>
				{review || efforts.length > 0 || run.effort ? (
					<div className="field field-effort">
						<label className="label" htmlFor={id + "-effort"}>
							Effort
						</label>
						<EffortSelect
							id={id + "-effort"}
							efforts={efforts}
							value={run.effort ?? ""}
							model={runModelName(run)}
							disabled={disabled || (!efforts.length && !run.effort)}
							onChange={level => {
								const effort = level && level !== "default" ? level : null;
								onChange(review ? { reviewEffort: effort } : { effort });
							}}
						/>
					</div>
				) : null}
				{!review ? (
					<div className="field">
						<label className="label" htmlFor={id}>
							Agent<span className="label-optional">optional</span>
						</label>
						<Select<HarnessId | "">
							id={id}
							menuLabel="Agent"
							value={saved.harness ?? ""}
							disabled={disabled}
							onChange={harness => onChange({ harness: harness || null })}
							options={[
								...agentOptions(
									automatic.refused ? null : automatic.agent,
									agentsFor(account, without({ harness: null }), role),
								),
								// A saved agent decideRun does not run here: shown, so the refusal below reads against it.
								...(saved.harness && !agentsFor(account, without({ harness: null }), role).includes(saved.harness)
									? [{ value: saved.harness, label: HARNESS_NAMES[saved.harness], disabled: true }]
									: []),
							]}
						/>
					</div>
				) : null}
			</div>
			<RunNotes run={run} />
		</>
	);
}

// ---- the line that says what runs -----------------------------------------------------------------

/** "Runs on mac · Codex · Astra · high — your default · Change". */
export function RunLine({
	run,
	machines,
	lead = "Runs on",
	why,
	onChange,
	changeLabel = "Change",
	children,
}: {
	run: ResolvedRun;
	machines: readonly MachineSummary[] | null;
	lead?: string;
	why?: string;
	onChange?: () => void;
	changeLabel?: string;
	children?: ReactNode;
}) {
	const source = sourceOf(run, ["place", "agent", "model", "effort"]);
	const payer = payerWords(run.payer);
	return (
		<p className="run-line" data-source={source}>
			<span className="run-line-icon" aria-hidden="true">
				{run.place === "hosted" ? <CloudIcon size={13} /> : <MachineIcon size={13} />}
			</span>
			<span className="run-line-lead">{lead}</span>
			<AgentGlyph harness={run.agent} size={11} inline />
			<strong className="run-line-value">
				{runWords(run, machines)}
				{payer && ` · ${payer}`}
			</strong>
			<span className="run-line-why">— {why ?? SOURCE_WORDS[source]}</span>
			{children}
			{onChange ? (
				<button type="button" className="link run-line-change" onClick={onChange}>
					{changeLabel}
				</button>
			) : null}
		</p>
	);
}

function PreviousStartPlace({
	defaults,
	inputs,
	disabled,
	onChange,
}: {
	defaults: Pick<RepositoryDefaults, "previousStartPlace" | "place">;
	inputs: RunInputs;
	disabled: boolean;
	onChange(patch: AccountDefaultsPatch): void;
}) {
	const start = defaults.previousStartPlace;
	if (!start) return null;
	const place = start.kind === "hosted" ? "hosted" : { machine: start.machineId };
	const label = start.kind === "machine" ? placeName(place, inputs.list) : "Hosted";
	return (
		<p className="field-note">
			Your previous default for new agents was {label}.{" "}
			<button type="button" className="link" disabled={disabled} onClick={() => onChange({ place })}>
				Use it for all runs
			</button>
			{" · "}
			<button
				type="button"
				className="link"
				disabled={disabled}
				onClick={() => onChange({ place: defaults.place ?? null })}
			>
				Keep the current place
			</button>
		</p>
	);
}

// ---- Machines: the default place ------------------------------------------------------------------

/** The default place while the account and the deployment are read: its field and its note, as shapes. */
export function DefaultPlaceSkeleton() {
	return (
		<Loading label="Loading your defaults" className="run-default">
			<div className="run-fields">
				<SkeletonField />
			</div>
			<SkeletonLines title={false} lines={[72]} />
		</Loading>
	);
}

export function DefaultPlace({ account }: { account: AccountState }) {
	const { client } = useApp();
	const auth = useAuth();
	const inputs = useRunInputs();
	const { saving, save, status } = useSave();
	const defaults = account.settings?.defaults ?? null;
	if (!defaults || !inputs.info || !inputs.account) return <DefaultPlaceSkeleton />;
	const context = runContext({ account: defaults, sizes: inputs.sizes });
	const run = shownRun(inputs.account, context);
	const hosted = shownRun(inputs.account, context, "builder", { place: "hosted" });
	const change = (patch: AccountDefaultsPatch) =>
		save(async () => {
			const next = await client.user(auth).saveAccountDefaults(patch);
			account.replace({ ...account.settings!, defaults: next });
		});
	const usesHosted = run.place === "hosted" || run.fallback === "hosted";
	return (
		<div className="run-default">
			<PreviousStartPlace defaults={defaults} inputs={inputs} disabled={saving} onChange={change} />
			<PlaceFields run={run} inputs={inputs} disabled={saving} onChange={change} />
			{usesHosted && inputs.sizes.length > 1 ? (
				<HostedFields hosted={hosted} inputs={inputs} disabled={saving} onChange={change} />
			) : null}
			<p className="field-note run-note">
				{run.place === "hosted"
					? "Work items and new agents run on Hosted unless a repository or the item says otherwise."
					: run.fallback === "wait"
						? "When the machine is offline, items wait for it."
						: "When the machine is offline, the item asks whether to wait or run on Hosted."}{" "}
				The model and agent are in{" "}
				<a className="link" {...linkProps({ name: "settings", section: "settings-models" })}>
					Settings → Models
				</a>
				.
			</p>
			{status}
		</div>
	);
}

// ---- Settings → Models: the default agent ---------------------------------------------------------

export function DefaultAgent({ account }: { account: AccountState }) {
	const { client } = useApp();
	const auth = useAuth();
	const inputs = useRunInputs();
	const { saving, save, status } = useSave();
	const defaults = account.settings?.defaults ?? null;
	// One skeleton while the account and the deployment are read, the shape of the fields that replace it.
	if (!defaults || !inputs.info || !inputs.account)
		return (
			<Loading label="Loading your defaults" className="run-default">
				<h3 className="usage-title">Builds with</h3>
				<div className="run-fields">
					<SkeletonField />
					<SkeletonField />
					<SkeletonField />
				</div>
				<h3 className="usage-title">Plans &amp; reviews with</h3>
				<div className="run-fields">
					<SkeletonField />
					<SkeletonField />
				</div>
			</Loading>
		);
	const context = runContext({ account: defaults, sizes: inputs.sizes });
	const run = shownRun(inputs.account, context);
	const planning = shownRun(inputs.account, context, "critic", { agent: run.agent, place: run.place });
	const change = (patch: AccountDefaultsPatch) =>
		save(async () => {
			const next = await client.user(auth).saveAccountDefaults(patch);
			account.replace({ ...account.settings!, defaults: next });
		});
	const fields = { account: inputs.account, context, layer: "account" as const, disabled: saving, onChange: change };
	return (
		<div className="run-default">
			<h3 className="usage-title">Builds with</h3>
			<AgentFields run={run} {...fields} />
			{plansOnModel(inputs.account, context, run, planning) ? (
				<>
					<h3 className="usage-title">Plans &amp; reviews with</h3>
					<AgentFields run={planning} {...fields} review />
				</>
			) : (
				<p className="field-note">{ownWorkLine(run.agent)}</p>
			)}
			{status}
		</div>
	);
}

/**
 * Whether the planning model is used: the plan critic runs on the account's models (Windlass) where something pays
 * for it, or Windlass builds; otherwise the building agent plans, reviews and checks its own work on its own model.
 */
const plansOnModel = (account: RunAccount, context: RunContext, run: ResolvedRun, planning: ResolvedRun) =>
	[planning, ...(planning.refused ? [run] : [])].every(one => capabilitiesOf(one.agent).models === "account") ||
	windlassPlans(account, context, run);

/**
 * Whether Windlass plans here on its own default where no model is saved: something pays for it. The planning model is
 * then a choice even where a saved model Windlass does not run hands planning to the building agent for now.
 */
function windlassPlans(account: RunAccount, context: RunContext, run: ResolvedRun): boolean {
	const bare = (layer?: RunSettings) =>
		layer && { ...layer, model: null, effort: null, reviewModel: null, reviewEffort: null };
	const unsaved = { ...context, account: bare(context.account), repository: bare(context.repository) };
	const free = shownRun(account, unsaved, "critic", { agent: run.agent, place: run.place });
	return !free.refused && capabilitiesOf(free.agent).models === "account";
}

/** What an agent other than Windlass does besides building: Windlass's planning model is not used for its work. */
function ownWorkLine(builder: HarnessId): string {
	return `${HARNESS_NAMES[builder]} plans, reviews and summarizes its own work. ${OTHER_AGENT_PLAN_APPROVAL}`;
}

// ---- a repository's overrides ---------------------------------------------------------------------

interface OverrideRowProps {
	title: string;
	value: string;
	source: RunSource;
	overridden?: boolean;
	open: boolean;
	disabled: boolean;
	onOpen(): void;
	onReset(): void;
	children: ReactNode;
}

function OverrideRow({
	title,
	value,
	source,
	overridden = source === "repository",
	open,
	disabled,
	onOpen,
	onReset,
	children,
}: OverrideRowProps) {
	const own = source === "repository";
	return (
		<div className={`run-row${open ? " run-row-open" : ""}`}>
			<div className="run-row-head">
				<span className="run-row-title">{title}</span>
				<span className="run-row-value">{value}</span>
				<span className={`run-row-source${own ? " run-row-own" : ""}`}>
					{own ? "set for this repository" : SOURCE_WORDS[source]}
				</span>
				{overridden ? (
					<button type="button" className="link run-row-action" disabled={disabled} onClick={onReset}>
						Use your default
					</button>
				) : open ? null : (
					<button type="button" className="link run-row-action" disabled={disabled} onClick={onOpen}>
						Override for this repository
					</button>
				)}
			</div>
			{open || overridden ? <div className="run-row-body">{children}</div> : null}
		</div>
	);
}

export function RepositoryOverrides({
	account,
	defaults,
	save,
	onSaved,
}: {
	account: AccountState;
	defaults: RepositoryDefaults;
	save(change: AccountDefaultsPatch): Promise<RepositoryDefaults>;
	onSaved(next: RepositoryDefaults): void;
}) {
	const inputs = useRunInputs();
	const { saving, save: persist, status } = useSave();
	const [open, setOpen] = useState<"place" | "agent" | "review" | "hosted" | null>(null);
	if (!account.settings || !inputs.info || !inputs.account)
		return (
			<Loading label="Loading your defaults">
				<SkeletonLines title={false} lines={[100, 100, 100]} />
			</Loading>
		);
	const runAccount = inputs.account;
	const context = runContext({ account: account.settings.defaults, repository: defaults, sizes: inputs.sizes });
	const run = shownRun(runAccount, context);
	const planning = shownRun(runAccount, context, "critic", { agent: run.agent, place: run.place });
	const hosted = shownRun(runAccount, context, "builder", { place: "hosted" });
	const change = (patch: AccountDefaultsPatch) => persist(async () => onSaved(await save(patch)));
	const reset = (patch: AccountDefaultsPatch) => {
		setOpen(null);
		void change(patch);
	};
	const fields = { account: runAccount, context, layer: "repository" as const, disabled: saving, onChange: change };
	const placeValue = [
		placeName(run.place, inputs.list),
		run.place !== "hosted" && (run.fallback === "wait" ? "waits when offline" : "offers Hosted when offline"),
	]
		.filter(Boolean)
		.join(" · ");
	const hostedValue = inputs.sizes.length > 1 ? sizeName(hosted.size) : "";
	const agentValue = (shown: ResolvedRun) =>
		[runWords(shown, inputs.list, { place: false }), payerWords(shown.payer)].filter(Boolean).join(" · ");
	return (
		<div className="run-overrides">
			<PreviousStartPlace defaults={defaults} inputs={inputs} disabled={saving} onChange={change} />
			<OverrideRow
				title="Place"
				value={placeValue}
				source={sourceOf(run, ["place", "fallback"])}
				open={open === "place"}
				disabled={saving}
				onOpen={() => setOpen("place")}
				onReset={() => reset({ place: null, placeFallback: null })}
			>
				<PlaceFields
					run={run}
					inputs={inputs}
					disabled={saving}
					inherited={sourceOf(run, ["place"]) !== "repository"}
					onChange={change}
				/>
			</OverrideRow>
			<OverrideRow
				title="Agent"
				value={agentValue(run)}
				source={sourceOf(run, ["agent", "model", "effort"])}
				open={open === "agent"}
				disabled={saving}
				onOpen={() => setOpen("agent")}
				onReset={() => reset({ harness: null, model: null, effort: null })}
			>
				<AgentFields run={run} {...fields} />
			</OverrideRow>
			{plansOnModel(runAccount, context, run, planning) && (
				<OverrideRow
					title="Plans & reviews"
					value={agentValue(planning)}
					source={sourceOf(planning, ["model", "effort"]) === "repository" ? "repository" : "account"}
					overridden={defaults.reviewModel != null || defaults.reviewEffort != null}
					open={open === "review"}
					disabled={saving}
					onOpen={() => setOpen("review")}
					onReset={() => reset({ reviewModel: null, reviewEffort: null })}
				>
					<AgentFields run={planning} {...fields} review />
				</OverrideRow>
			)}
			{hostedValue ? (
				<OverrideRow
					title="Hosted size"
					value={hostedValue}
					source={sourceOf(hosted, ["size"])}
					open={open === "hosted"}
					disabled={saving}
					onOpen={() => setOpen("hosted")}
					onReset={() => reset({ hostedSize: null })}
				>
					<HostedFields hosted={hosted} inputs={inputs} disabled={saving} onChange={change} />
				</OverrideRow>
			) : null}
			{status}
		</div>
	);
}
