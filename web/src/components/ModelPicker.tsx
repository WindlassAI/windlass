/**
 * The one way a model is chosen anywhere: the models decideRun accepts, grouped by vendor, each saying the agent and
 * what pays (`offeredGroups`: the launch form, the plan view and a running session's composer, inside the agent
 * logo menu; `OfferedModelSelect`: settings). The effort, where a model takes one, is its own small control beside it
 * (`EffortSelect`).
 */
import { useId } from "react";
import { HARNESS_NAMES } from "../lib/acp";
import { providerOf } from "../../../server/src/sandbox/harnesses.js";
import type { OfferedModel } from "../lib/run";
import { payerWords } from "../lib/run";
import { MODEL_SOURCES, SOURCE_NAMES, effortChoices, modelWords, type ModelSource } from "../lib/models";
import { ProviderLogo } from "./AgentLogos";
import { effortGroup, EffortBars } from "./TrayControls";
import { Menu, type MenuGroup, type MenuItem, type MenuSpec } from "./ui/Menu";

/** A model's provider mark in the square an agent's badge has (`AgentGlyph`). */
function ProviderGlyph({ source }: { source: ModelSource }) {
	return (
		<span className="ui-glyph ui-glyph-logo" aria-hidden="true" data-source={source}>
			<ProviderLogo provider={source === "other" ? "opencode" : source} size={12} />
		</span>
	);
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
