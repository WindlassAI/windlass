/**
 * The one way a model is chosen anywhere: the models grouped by who serves them (a ChatGPT plan, a
 * provider's Settings key, a machine's sign-in), each group with its logo and whose credential it
 * uses, the names cleaned of their provider prefix, the list's default tagged (`modelMenu`, a running
 * agent's composer). A new run's pickers list the models decideRun accepts, model first (`offeredGroups`:
 * the launch form and the plan view; `OfferedModelSelect`: settings), and the effort, where a model takes
 * one, is its own small control beside it (`EffortSelect`).
 */
import type { HarnessId, ModelList } from "@contract";
import { useId, type ReactNode } from "react";
import type { ReportedHarness } from "../lib/acp";
import { HARNESS_NAMES } from "../lib/acp";
import { capabilitiesOf, providerOf } from "../../../server/src/sandbox/harnesses.js";
import type { OfferedModel } from "../lib/run";
import { payerWords } from "../lib/run";
import {
	MODEL_SOURCES,
	SOURCE_NAMES,
	cleanModelName,
	credentialWords,
	effortChoices,
	modelsBySource,
	modelsNote,
	modelWords,
	saysDefault,
	sourceOf,
	type ModelSource,
} from "../lib/models";
import { ProviderLogo } from "./AgentLogos";
import { effortGroup, EffortBars } from "./TrayControls";
import { Menu, type MenuGroup, type MenuItem, type MenuSpec } from "./ui/Menu";
import { AgentGlyph } from "./ui/Pill";

/** A model's provider mark in the square an agent's badge has (`AgentGlyph`). */
function ProviderGlyph({ source }: { source: ModelSource }) {
	return (
		<span className="ui-glyph ui-glyph-logo" aria-hidden="true" data-source={source}>
			<ProviderLogo provider={source === "other" ? "opencode" : source} size={12} />
		</span>
	);
}

/** A model's name as every picker shows it: an agent's own name for it where it gave one, its id in words otherwise. */
export function modelDisplay(harness: HarnessId, list: ModelList | null, id: string): string {
	const reported =
		capabilitiesOf(harness).models === "account" ? null : (list?.models.find(model => model.id === id)?.name ?? null);
	return cleanModelName(id, reported);
}

export interface ModelGroupsOptions {
	harness: HarnessId;
	list: ModelList | null;
	/** The row that is checked; "" checks the `inherit` row. */
	chosen: string;
	onChoose(id: string): void;
	/** A first row that leaves the model unset: what it comes to, in a few words. */
	inherit?: { label: string; description?: string };
	/** The machine's report of the agent, and its name: whose sign-in each group uses there. */
	entry?: ReportedHarness | null;
	machine?: string | null;
	/** Only these providers' groups (the composer's provider tabs). */
	only?: (source: ModelSource) => boolean;
	/** Whose credential each group uses; false where that is not known here (a running agent's own list). */
	credentials?: boolean;
	/** On Hosted, what pays for the agent there, in words (`paidByWords`): each group names it. */
	paidBy?: string;
	/** A row's `data-value`; the model's id by default. */
	rowValue?: (id: string) => string;
}

/** The models as menu groups, one per provider, in the order every picker lists them. */
function modelGroups({
	harness,
	list,
	chosen,
	onChoose,
	inherit,
	entry = null,
	machine = null,
	only,
	credentials = true,
	paidBy,
	rowValue,
}: ModelGroupsOptions): MenuGroup[] {
	const bySource = modelsBySource(harness, list);
	const row = (source: ModelSource | null, id: string): MenuItem => {
		const name = modelDisplay(harness, list, id);
		return {
			id: `${harness}:${id}`,
			value: rowValue ? rowValue(id) : id,
			label: name,
			textValue: `${name} ${id}`,
			icon: source ? <ProviderGlyph source={source} /> : <AgentGlyph harness={HARNESS_NAMES[harness]} />,
			trailing: id === list?.defaultModel && !saysDefault(name) ? <span className="ui-tag">default</span> : undefined,
			checked: chosen === id,
			onSelect: () => onChoose(id),
		};
	};
	const groups: MenuGroup[] = [];
	const lead: MenuItem[] = [];
	if (inherit)
		lead.push({
			id: `${harness}:`,
			value: "inherit",
			label: inherit.label,
			description: inherit.description,
			textValue: inherit.label,
			icon: <AgentGlyph harness={HARNESS_NAMES[harness]} accent={harness === "windlass"} />,
			checked: chosen === "",
			onSelect: () => onChoose(""),
		});
	lead.push(...(bySource.get(null) ?? []).map(model => row(null, model.id)));
	// A saved choice the list no longer has: shown checked, so it is plain why nothing else is.
	if (chosen !== "" && list !== null && !list.models.some(model => model.id === chosen))
		lead.push({
			...row(sourceOf(harness, chosen), chosen),
			description: "not offered now",
			tone: "warn",
			onSelect: undefined,
			disabled: true,
		});
	if (lead.length && !only) groups.push({ id: "lead", items: lead });
	for (const source of MODEL_SOURCES) {
		const models = bySource.get(source);
		if (!models || (only && !only(source))) continue;
		groups.push({
			id: `provider:${source}`,
			label: SOURCE_NAMES[source],
			note: (credentials && credentialWords(harness, source, entry, machine, paidBy)) || undefined,
			items: models.map(model => row(source, model.id)),
		});
	}
	return groups;
}

/** The whole menu, for a picker that has nothing of its own around the rows. */
export function modelMenu(
	options: ModelGroupsOptions & { label?: string; header?: ReactNode; footer?: ReactNode },
): MenuSpec {
	const { list, harness } = options;
	const standIn =
		capabilitiesOf(harness).models === "account" && list !== null && list.source !== "account" && modelsNote(list) ? (
			<p className="ui-menu-note">{modelsNote(list)}</p>
		) : null;
	return {
		label: options.label ?? "Model",
		width: 320,
		maxHeight: 460,
		filter: (list?.models.length ?? 0) > 7 ? { placeholder: "Filter models…" } : undefined,
		header: options.header,
		groups: modelGroups(options),
		empty: list === null ? "Reading the models…" : "No model matches.",
		footer:
			options.footer || standIn ? (
				<>
					{options.footer}
					{standIn}
				</>
			) : undefined,
		hints: false,
	};
}

/** The effort in a form: a small select-styled button with the effort's bars, opening the composer's effort menu. */
export function EffortSelect({
	id,
	efforts,
	value,
	model,
	onChange,
	disabled = false,
	inherited = value === "",
}: {
	id?: string;
	efforts: readonly string[];
	value: string;
	model: string;
	onChange(level: string): void;
	disabled?: boolean;
	/** The value follows another layer: dimmed. */
	inherited?: boolean;
}) {
	const fallback = useId();
	const spec: MenuSpec = {
		label: "Effort",
		width: 220,
		groups: [effortGroup(efforts, value, model, onChange)],
		hints: false,
	};
	return (
		<Menu
			spec={spec}
			trigger={props => (
				<button
					type="button"
					{...props}
					id={id ?? fallback}
					className={`select picker-effort${inherited ? " is-inherited" : ""}`}
					data-picker="effort"
					data-value={value}
					disabled={disabled}
					aria-label={`Effort: ${value || "default"}`}
				>
					<EffortBars level={Math.max(0, effortChoices(efforts).indexOf(value))} of={efforts.length} />
					<span className="select-text">{value || "default"}</span>
				</button>
			)}
		/>
	);
}

/** A model as decideRun runs it, in a few words: "Claude Code · your Claude plan". */
const offeredWords = ({ run }: OfferedModel): string =>
	[HARNESS_NAMES[run.agent], payerWords(run.payer)].filter(Boolean).join(" · ");

/**
 * The models decideRun accepts as the person's choice (`offeredModels`), grouped by vendor, each saying the agent and
 * what pays: model first, the agent an optional override after it. `chosen` is a canonical id; "" checks `inherit`.
 */
export function offeredGroups({
	offered,
	chosen,
	onChoose,
	inherit,
	unpaid,
}: {
	offered: readonly OfferedModel[] | null;
	chosen: string;
	onChoose(model: string): void;
	inherit?: { label: string; description?: string };
	/** The models nothing pays for (`unpaidAt`): a saved one is shown checked there, with why, and not again here. */
	unpaid?: readonly { model: string }[];
}): MenuGroup[] {
	const row = (one: OfferedModel): MenuItem => {
		const name = modelWords(one.model);
		return {
			id: one.model,
			value: one.model,
			label: name,
			description: offeredWords(one),
			textValue: `${name} ${one.model} ${HARNESS_NAMES[one.run.agent]}`,
			icon: <ProviderGlyph source={providerOf(one.model) ?? "other"} />,
			checked: chosen === one.model,
			onSelect: () => onChoose(one.model),
		};
	};
	const lead: MenuItem[] = [];
	if (inherit)
		lead.push({
			id: "inherit",
			value: "inherit",
			label: inherit.label,
			description: inherit.description,
			textValue: inherit.label,
			checked: chosen === "",
			onSelect: () => onChoose(""),
		});
	// A saved model decideRun does not run as a choice now: shown checked, so it is plain why nothing else is.
	if (
		chosen !== "" &&
		offered &&
		!offered.some(one => one.model === chosen) &&
		!unpaid?.some(one => one.model === chosen)
	)
		lead.push({
			id: chosen,
			value: chosen,
			label: modelWords(chosen),
			description: "not offered now",
			tone: "warn",
			icon: <ProviderGlyph source={providerOf(chosen) ?? "other"} />,
			checked: true,
			disabled: true,
		});
	const groups: MenuGroup[] = lead.length ? [{ id: "lead", items: lead }] : [];
	const vendors = new Map<ModelSource, OfferedModel[]>();
	for (const one of offered ?? []) {
		const vendor = providerOf(one.model) ?? "other";
		vendors.set(vendor, [...(vendors.get(vendor) ?? []), one]);
	}
	for (const source of MODEL_SOURCES) {
		const models = vendors.get(source);
		if (models) groups.push({ id: `vendor:${source}`, label: SOURCE_NAMES[source], items: models.map(row) });
	}
	return groups;
}

/** The model in a form, model first: a select-styled button opening `offeredGroups`. `value` "" is `inherit`. */
export function OfferedModelSelect({
	id,
	offered,
	value,
	inherit,
	onChange,
	disabled = false,
	label = "Model",
	open,
	onOpenChange,
}: {
	id?: string;
	offered: readonly OfferedModel[] | null;
	value: string;
	inherit: { label: string; description?: string };
	onChange(model: string): void;
	disabled?: boolean;
	label?: string;
	/** Controlled, where the form opens it from elsewhere too ("Pick another model" under a refusal). */
	open?: boolean;
	onOpenChange?(open: boolean): void;
}) {
	const spec: MenuSpec = {
		label,
		width: 340,
		maxHeight: 460,
		filter: (offered?.length ?? 0) > 7 ? { placeholder: "Filter models…" } : undefined,
		groups: offeredGroups({ offered, chosen: value, onChoose: onChange, inherit }),
		empty: offered === null ? "Reading the models…" : "No model runs here with what you connected.",
		hints: false,
	};
	return (
		<Menu
			spec={spec}
			open={open}
			onOpenChange={onOpenChange}
			trigger={props => (
				<button
					type="button"
					{...props}
					id={id}
					className={`select${value === "" ? " is-inherited" : ""}`}
					data-picker="model"
					data-value={value}
					disabled={disabled}
				>
					{value === "" ? (
						<span className="select-text">{inherit.label}</span>
					) : (
						<>
							<ProviderGlyph source={providerOf(value) ?? "other"} />
							<span className="select-text">{modelWords(value)}</span>
						</>
					)}
				</button>
			)}
		/>
	);
}

/**
 * The models an agent lists where the run could go that nothing pays for as the choice stands (`unpaidAt`): shown
 * disabled, each saying why, so none is missing without a word. Null where there are none.
 */
export function unpaidGroup(unpaid: readonly { model: string; refused: string }[], chosen = ""): MenuGroup | null {
	if (!unpaid.length) return null;
	return {
		id: "unpaid",
		label: "Nothing pays for these",
		items: unpaid.map(({ model, refused }) => ({
			id: `unpaid:${model}`,
			value: `unpaid:${model}`,
			label: modelWords(model),
			description: refused,
			wrap: true,
			textValue: `${modelWords(model)} ${model}`,
			icon: <ProviderGlyph source={providerOf(model) ?? "other"} />,
			tone: "warn" as const,
			// Only a saved one is a checked row: the rest are not choices at all.
			...(model === chosen && { checked: true }),
			disabled: true,
		})),
	};
}
