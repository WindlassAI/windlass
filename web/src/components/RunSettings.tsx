/**
 * Where work runs and which agent does it: the account's defaults (Settings → Runs), a repository's overrides with
 * the same fields, and the line that says what an item will run with. Every value shown is decideRun's answer
 * (`runOptions` and its selectors); a save patches only what changed.
 */
import type { AccountDefaultsPatch, MachineSummary, RepositoryDefaults } from "@contract";
import { useId, useState, type ReactNode } from "react";
import { canonicalModelId, capabilitiesOf } from "../../../server/src/sandbox/harnesses.js";
import {
	agentChoices,
	chosenRun,
	offeredAt,
	runEfforts,
	runOptions,
	type ResolvedRun,
	type RunAccount,
	type RunContext,
	type RunSettings,
} from "../../../server/src/factory/decide-run";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "../lib/acp";
import { limitRows } from "../lib/connection-limits";
import { pageInputsOf } from "../lib/connections-page";
import { machineLabel } from "../lib/machines";
import { modelWords } from "../lib/models";
import {
	SOURCE_WORDS,
	payerWords,
	placeName,
	runContext,
	runModelName,
	runWords,
	shownRun,
	sourceOf,
	otherAgentPlanApproval,
} from "../lib/run";
import { sizeLabel } from "../lib/sizes";
import { linkProps } from "../lib/router";
import { useMachines } from "../state/machines";
import { useConnectionInputs, usePayWith } from "../state/connections";
import { useRunAccount } from "../state/run";
import { useApp, useAuth } from "../state/app";
import type { AccountState } from "../state/hooks";
import { agentModelMenu, type AgentChoice } from "./AgentModelMenu";
import { LimitCards } from "./ConnectionLimits";
import { CloudIcon, MachineIcon } from "./Icons";
import { EffortSelect, OfferedModelSelect, offeredGroups } from "./ModelPicker";
import { RefusalNote } from "./RefusalNote";
import { Menu } from "./ui/Menu";
import { AgentGlyph } from "./ui/Pill";
import { Segmented } from "./ui/Segmented";
import { Select } from "./ui/Select";
import { Loading, SkeletonField } from "./ui/Skeleton";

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

// ---- fields ---------------------------------------------------------------------------------------

type Layer = "account" | "repository";

/** What every group of fields gets: the layer it saves to, and the context it is read in. */
interface LayerProps {
	account: RunAccount;
	context: RunContext;
	layer: Layer;
	disabled: boolean;
	/** Saves each patch in turn, as one save. */
	onChange(...patches: AccountDefaultsPatch[]): void;
}

/** The layer with some of its settings changed: each selector reads its own (`runOptions` per changed layer). */
function withLayer(context: RunContext, layer: Layer, change: RunSettings): RunContext {
	return { ...context, [layer]: { ...context[layer], ...change } };
}

/** The context with no agent saved on any layer: what every model runs on where picking it may set the agent. */
function agentless(context: RunContext): RunContext {
	const clear = (settings?: RunSettings) => settings && { ...settings, harness: null };
	return {
		...context,
		deployment: clear(context.deployment),
		account: clear(context.account),
		repository: clear(context.repository),
	};
}

/**
 * A field and its label. On a repository's page, an inherited value says it comes from your default, and one set here
 * offers the way back to it.
 */
function Field({
	label,
	htmlFor,
	labelId,
	layer,
	inherited,
	disabled,
	onReset,
	className,
	children,
}: {
	label: string;
	htmlFor?: string;
	/** For a control that a `<label>` cannot name (a radio group): the label's own id. */
	labelId?: string;
	layer: Layer;
	inherited: boolean;
	disabled: boolean;
	onReset(): void;
	className?: string;
	children: ReactNode;
}) {
	return (
		<div className={`field${className ? ` ${className}` : ""}`}>
			<div className="run-label">
				{labelId ? (
					<span className="label" id={labelId}>
						{label}
					</span>
				) : (
					<label className="label" htmlFor={htmlFor}>
						{label}
					</label>
				)}
				{layer !== "repository" ? null : inherited ? (
					<span className="run-from">from your default</span>
				) : (
					<button type="button" className="link run-reset" disabled={disabled} onClick={onReset}>
						Use your default
					</button>
				)}
			</div>
			{children}
		</div>
	);
}

/**
 * The building model and agent in one control (`agentModelMenu`), then the effort. The menu lists the models decideRun
 * runs with the agent as it stands here, and also those another agent runs: picking one of these saves that agent with
 * it, so nothing is refused, and its row says so.
 */
function BuildFields({ run, account, context, layer, disabled, onChange }: LayerProps & { run: ResolvedRun }) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const [focus, setFocus] = useState<number | null>(null);
	const saved = context[layer] ?? {};
	const modelFree = runOptions(account, withLayer(context, layer, { model: null }), "builder");
	const agentFree = runOptions(account, withLayer(context, layer, { harness: null }), "builder");
	const anyAgent = runOptions(account, agentless(withLayer(context, layer, { model: null, harness: null })), "builder");
	const below = chosenRun(modelFree);
	const automatic = chosenRun(agentFree);
	const offered = offeredAt(modelFree);
	const switching = offeredAt(anyAgent).filter(one => !offered.some(here => here.model === one.model));
	const efforts = runEfforts(account, run);
	const repository = layer === "repository";
	const chosen = canonicalModelId(saved.model) ?? "";
	// A model only another agent runs saves that agent first: the server judges a saved model against the agent saved.
	const choose = (model: string) => {
		const other = switching.find(one => one.model === model);
		const pick = { model: model || null, effort: null };
		if (other) onChange({ harness: other.run.agent }, pick);
		else onChange(pick);
	};
	const inheritLabel = below.model
		? `${runModelName(below)} (${repository ? "your default" : "default"})`
		: `${HARNESS_NAMES[below.agent]}'s default`;
	const groups = offeredGroups({
		offered: [...offered, ...switching],
		chosen,
		onChoose: choose,
		inherit: { label: inheritLabel },
	}).map(group => ({
		...group,
		items: group.items.map(item => {
			const other = switching.find(one => one.model === item.id);
			if (!other) return item;
			const payer = payerWords(other.run.payer);
			return {
				...item,
				description: `Sets the agent to ${HARNESS_NAMES[other.run.agent]}${payer ? ` · ${payer}` : ""}`,
			};
		}),
	}));
	const choices = agentChoices(agentFree);
	const agents: AgentChoice[] = HARNESS_DISPLAY_ORDER.flatMap(agent => {
		const refused = choices.find(one => one.agent === agent)?.refused;
		if (refused === undefined) return [];
		const state: AgentChoice["state"] =
			saved.harness === agent
				? "chosen"
				: refused
					? "refused"
					: !saved.harness && !automatic.refused && automatic.agent === agent
						? "auto-pick"
						: "available";
		return [{ id: agent, state, ...(refused && { reason: refused }) }];
	});
	const spec = agentModelMenu({
		label: "Model and agent",
		agents,
		auto: !saved.harness,
		onAgent: harness => onChange({ harness }),
		groups,
		empty: "No model runs here with what you connected.",
		focus,
		onFocus: setFocus,
		rowId: `${id}-agents`,
	});
	return (
		<>
			<div className="run-fields">
				<Field
					label="Model and agent"
					htmlFor={id}
					layer={layer}
					inherited={sourceOf(run, ["agent", "model"]) !== "repository"}
					disabled={disabled}
					onReset={() => onChange({ harness: null, model: null, effort: null })}
					className="run-build"
				>
					<Menu
						spec={spec}
						open={open}
						onOpenChange={next => {
							setOpen(next);
							setFocus(null);
						}}
						trigger={props => (
							<button
								type="button"
								{...props}
								id={id}
								className={`select${repository && sourceOf(run, ["agent", "model"]) !== "repository" ? " is-inherited" : ""}`}
								data-picker="model"
								data-value={chosen}
								data-agent={saved.harness ?? ""}
								disabled={disabled}
							>
								<AgentGlyph harness={run.agent} />
								<span className="select-text">{`${HARNESS_NAMES[run.agent]} · ${runModelName(run)}`}</span>
							</button>
						)}
					/>
				</Field>
				{efforts.length > 0 || run.effort ? (
					<Field
						label="Effort"
						htmlFor={id + "-effort"}
						layer={layer}
						inherited={run.sources.effort !== "repository"}
						disabled={disabled}
						onReset={() => onChange({ effort: null })}
						className="field-effort"
					>
						<EffortSelect
							id={id + "-effort"}
							efforts={efforts}
							value={run.effort ?? ""}
							model={runModelName(run)}
							inherited={repository ? run.sources.effort !== "repository" : !run.effort}
							disabled={disabled || (!efforts.length && !run.effort)}
							onChange={level => onChange({ effort: level && level !== "default" ? level : null })}
						/>
					</Field>
				) : null}
			</div>
			<RefusalNote run={run} onPickModel={() => setOpen(true)} />
		</>
	);
}

/** The planning model (planner, reviewer, critic) and its effort. */
function PlanningFields({ run, account, context, layer, disabled, onChange }: LayerProps & { run: ResolvedRun }) {
	const id = useId();
	const [picking, setPicking] = useState(false);
	const saved = context[layer] ?? {};
	const free = withLayer(context, layer, { reviewModel: null });
	const offered = offeredAt(runOptions(account, free, "critic"));
	const efforts = runEfforts(account, run);
	const repository = layer === "repository";
	const yours = repository ? canonicalModelId(context.account?.reviewModel) : null;
	return (
		<>
			<div className="run-fields">
				<Field
					label="Planning model"
					htmlFor={id + "-model"}
					layer={layer}
					inherited={saved.reviewModel == null}
					disabled={disabled}
					onReset={() => onChange({ reviewModel: null, reviewEffort: null })}
				>
					<OfferedModelSelect
						id={id + "-model"}
						label="Planning model"
						offered={offered}
						value={canonicalModelId(saved.reviewModel) ?? ""}
						disabled={disabled}
						open={picking}
						onOpenChange={setPicking}
						inherit={{ label: yours ? `${modelWords(yours)} (your default)` : "Same as building" }}
						onChange={next => onChange({ reviewModel: next || null, reviewEffort: null })}
					/>
				</Field>
				<Field
					label="Effort"
					htmlFor={id + "-effort"}
					layer={layer}
					inherited={saved.reviewEffort == null}
					disabled={disabled}
					onReset={() => onChange({ reviewEffort: null })}
					className="field-effort"
				>
					<EffortSelect
						id={id + "-effort"}
						efforts={efforts}
						value={run.effort ?? ""}
						model={runModelName(run)}
						inherited={repository ? saved.reviewEffort == null : !run.effort}
						disabled={disabled || (!efforts.length && !run.effort)}
						onChange={level => onChange({ reviewEffort: level && level !== "default" ? level : null })}
					/>
				</Field>
			</div>
			<RefusalNote run={run} onPickModel={() => setPicking(true)} />
		</>
	);
}

/** The place, what happens when its machine is offline, and the size on Hosted where Hosted is used. */
function PlaceFields({
	run,
	hosted,
	inputs,
	layer,
	disabled,
	onChange,
}: Omit<LayerProps, "account" | "context"> & { run: ResolvedRun; hosted: ResolvedRun; inputs: RunInputs }) {
	const id = useId();
	const machines = inputs.list ?? [];
	const place = run.place;
	const machine = typeof place === "object" ? (machines.find(m => m.machineId === place.machine) ?? null) : null;
	const shown = place === "hosted" ? "hosted" : typeof place === "object" ? place.machine : "any-machine";
	const repository = layer === "repository";
	const inherited = repository && run.sources.place !== "repository";
	// An inherited place is not this layer's choice yet: the control shows it dimmed with nothing chosen, so that
	// choosing that same place saves it here (a control ignores its current value chosen again).
	const value = inherited ? "" : shown;
	const choose = (next: string) =>
		onChange(next === "hosted" ? { place: "hosted", placeFallback: null } : { place: { machine: next } });
	const usesHosted = place === "hosted" || run.fallback === "hosted";
	return (
		<div className="run-fields">
			<Field
				label="Place"
				htmlFor={id}
				layer={layer}
				inherited={inherited}
				disabled={disabled}
				onReset={() => onChange({ place: null, placeFallback: null })}
			>
				<Select
					id={id}
					menuLabel="Runs on"
					value={value}
					inherited={inherited}
					placeholder={placeName(place, inputs.list)}
					disabled={disabled || inputs.list === null}
					onChange={choose}
					options={[
						{ value: "hosted", label: "Hosted" },
						...machines.map(m => ({ value: m.machineId, label: machineLabel(m) })),
						...(value === "any-machine" ? [{ value, label: "Any of your machines", disabled: true }] : []),
						...(!inherited && typeof place === "object" && !machine
							? [{ value, label: placeName(place, inputs.list), disabled: true }]
							: []),
					]}
				/>
			</Field>
			{machine ? (
				<Field
					label="When it's offline"
					labelId={id + "-offline"}
					layer={layer}
					inherited={repository && run.sources.fallback !== "repository"}
					disabled={disabled}
					onReset={() => onChange({ placeFallback: null })}
				>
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
				</Field>
			) : null}
			{usesHosted && inputs.sizes.length > 1 ? (
				<Field
					label="Hosted size"
					htmlFor={id + "-size"}
					layer={layer}
					inherited={repository && hosted.sources.size !== "repository"}
					disabled={disabled}
					onReset={() => onChange({ hostedSize: null })}
				>
					<Select<string>
						id={id + "-size"}
						menuLabel="Hosted size"
						value={hosted.size}
						inherited={repository && hosted.sources.size !== "repository"}
						disabled={disabled}
						onChange={next => onChange({ hostedSize: next as ResolvedRun["size"] })}
						options={inputs.sizes.map(size => ({ value: size.id, label: sizeLabel(size) }))}
					/>
				</Field>
			) : null}
		</div>
	);
}

/** What the place means when the work starts. */
function placeNote(run: ResolvedRun, layer: Layer): string {
	if (run.place === "hosted")
		return layer === "account"
			? "Work items and new agents run on Hosted unless a repository or the item says otherwise."
			: "Work in this repository runs on Hosted unless the item says otherwise.";
	return run.fallback === "wait"
		? "When the machine is offline, items wait for it."
		: "When the machine is offline, the item asks whether to wait or run on Hosted.";
}

/** What pays, in one line: the agent that runs and its payer, and where that is chosen. */
function PayLine({ run, where }: { run: ResolvedRun; where: ReactNode }) {
	const payer = payerWords(run.payer);
	const agent = HARNESS_NAMES[run.agent];
	return (
		<p className="field-note run-pay-line">
			{payer ? `${agent} is paid by ${payer}.` : `Nothing chosen pays for ${agent} yet.`} {where}
		</p>
	);
}

/**
 * Pay with for the agent that runs: Connections' own control (`LimitCards`) where that agent has a plan and a key to
 * choose between; otherwise a line naming what pays, linking to Connections.
 */
function PayWithFields({ run, machines }: { run: ResolvedRun; machines: readonly MachineSummary[] }) {
	const { platform } = useApp();
	const auth = useAuth();
	const read = useConnectionInputs();
	const payWith = usePayWith();
	const inputs = pageInputsOf(read.inputs, {
		demo: auth.profile.demo,
		hostedProfile: platform.info?.profile ?? null,
		payWith: payWith.choices,
	});
	const rows =
		inputs && payWith.choices
			? limitRows(inputs, payWith.choices, { machines, model: run.model }).filter(
					row => row.choosable && row.harness === run.agent,
				)
			: [];
	const connections = (
		<a className="link" {...linkProps({ name: "connections" })}>
			Plans and keys are on Connections →
		</a>
	);
	return (
		<>
			{rows.length ? (
				<div className="conn-pays run-pays">
					<LimitCards
						rows={rows}
						choices={payWith.choices ?? []}
						target={null}
						saving={payWith.saving}
						onSave={patch => void payWith.save(patch)}
					/>
				</div>
			) : null}
			<PayLine run={run} where={connections} />
			{payWith.error ? (
				<p className="field-note tone-bad" role="alert">
					{payWith.error}
				</p>
			) : null}
		</>
	);
}

/** The fields' shapes while the account and the deployment are read. */
function RunsSkeleton() {
	return (
		<Loading label="Loading your defaults" className="run-default">
			{["Builds with", "Plans & reviews with", "Runs on"].map(title => (
				<section key={title} className="run-section">
					<h3 className="usage-title">{title}</h3>
					<div className="run-fields">
						<SkeletonField />
						<SkeletonField />
					</div>
				</section>
			))}
		</Loading>
	);
}

/** Every run default of one layer: what builds, what plans and reviews, where it runs and what pays. */
function RunForm({
	layer,
	runAccount,
	context,
	inputs,
	disabled,
	onChange,
}: {
	layer: Layer;
	runAccount: RunAccount;
	context: RunContext;
	inputs: RunInputs;
	disabled: boolean;
	onChange(...patches: AccountDefaultsPatch[]): void;
}) {
	const run = shownRun(runAccount, context);
	const planning = shownRun(runAccount, context, "critic", { agent: run.agent, place: run.place });
	const hosted = shownRun(runAccount, context, "builder", { place: "hosted" });
	const fields = { account: runAccount, context, layer, disabled, onChange };
	return (
		<div className="run-default">
			<section className="run-section" aria-label="Builds with">
				<h3 className="usage-title">Builds with</h3>
				<BuildFields run={run} {...fields} />
			</section>
			<section className="run-section" aria-label="Plans & reviews with">
				<h3 className="usage-title">Plans &amp; reviews with</h3>
				{plansOnModel(runAccount, context, run, planning) ? (
					<PlanningFields run={planning} {...fields} />
				) : (
					<p className="field-note">{ownWorkLine(run.agent)}</p>
				)}
			</section>
			<section className="run-section" aria-label="Runs on">
				<h3 className="usage-title">Runs on</h3>
				<PlaceFields run={run} hosted={hosted} inputs={inputs} layer={layer} disabled={disabled} onChange={onChange} />
				<p className="field-note run-note">{placeNote(run, layer)}</p>
			</section>
			<section className="run-section" aria-label="Pay with">
				<h3 className="usage-title">Pay with</h3>
				{layer === "account" ? (
					<PayWithFields run={run} machines={inputs.list ?? []} />
				) : (
					<PayLine
						run={run}
						where={
							<a className="link" {...linkProps({ name: "settings", section: "settings-runs" })}>
								Pay with is in Settings → Runs.
							</a>
						}
					/>
				)}
			</section>
		</div>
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

// ---- Settings → Runs: the account's defaults -----------------------------------------------------

export function DefaultRuns({ account }: { account: AccountState }) {
	const { client } = useApp();
	const auth = useAuth();
	const inputs = useRunInputs();
	const { saving, save, status } = useSave();
	const defaults = account.settings?.defaults ?? null;
	if (!defaults || !inputs.info || !inputs.account) return <RunsSkeleton />;
	const change = (...patches: AccountDefaultsPatch[]) =>
		save(async () => {
			for (const patch of patches) {
				const next = await client.user(auth).saveAccountDefaults(patch);
				account.replace({ ...account.settings!, defaults: next });
			}
		});
	return (
		<>
			<RunForm
				layer="account"
				runAccount={inputs.account}
				context={runContext({ account: defaults, sizes: inputs.sizes })}
				inputs={inputs}
				disabled={saving}
				onChange={change}
			/>
			{status}
		</>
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
function ownWorkLine(builder: ResolvedRun["agent"]): string {
	return `${HARNESS_NAMES[builder]} plans, reviews and summarizes its own work. ${otherAgentPlanApproval(builder)}`;
}

// ---- a repository's overrides ---------------------------------------------------------------------

/** A repository's overrides: the same fields as Settings → Runs, each inherited from your default until set here. */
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
	if (!account.settings || !inputs.info || !inputs.account) return <RunsSkeleton />;
	const context = runContext({ account: account.settings.defaults, repository: defaults, sizes: inputs.sizes });
	return (
		<div className="run-overrides">
			<RunForm
				layer="repository"
				runAccount={inputs.account}
				context={context}
				inputs={inputs}
				disabled={saving}
				onChange={(...patches) =>
					void persist(async () => {
						for (const patch of patches) onSaved(await save(patch));
					})
				}
			/>
			{status}
		</div>
	);
}
