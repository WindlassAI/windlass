import type {
	CredentialSource,
	DefaultPlace,
	HarnessId,
	HostedSize,
	ItemPlaceDefaults,
	ModelList,
	PlanSubtask,
	SandboxPlace,
	SandboxProfileId,
} from "../contract.js";
import { DEFAULT_AGENT, usesAccountModels, windlassProvider } from "../sandbox/harnesses.js";
import { type Connections, connectedDefault } from "../sandbox/connected-default.js";
import type { Role } from "../sandbox/availability.js";
import { ITEM_HOSTED_SIZE } from "../contract/hosted-sizes.js";

export type RunRole =
	| "builder"
	| "planner"
	| "part"
	| "repair"
	| "reviewer"
	| "critic"
	| "summary"
	| "setup"
	| "environment";
type Source = "deployment" | "account" | "repository" | "item";
export interface RunSettings extends ItemPlaceDefaults {
	reviewModel?: string | null;
	reviewEffort?: string | null;
	model?: string | null;
	effort?: string | null;
	profile?: SandboxProfileId | null;
	hostedSize?: HostedSize | null;
	/**
	 * Read from older filings and ignored: what pays is Pay with's answer at the turn (pay-with.ts), or a login kept on
	 * the machine, never a choice saved on the item.
	 */
	payer?: CredentialSource | "unconfirmed" | null;
}
export interface RunContext {
	deployment?: RunSettings;
	account?: RunSettings;
	repository?: RunSettings;
	repositories?: Record<string, RunSettings>;
	item?: RunSettings;
}
interface RunValues {
	place: DefaultPlace;
	fallback: "wait" | "hosted";
	agent: HarnessId;
	model: string | null;
	effort: string | null;
	profile: SandboxProfileId | null;
	size: HostedSize;
	/** Where the turn's credential comes from, by the place alone: hosted (Pay with), the machine (Pay with or a login kept there), or Windlass's own. */
	payer: CredentialSource | "windlass" | "unconfirmed";
}
export type ActualRun = Omit<ResolvedRun, "size"> & { size: HostedSize | number | null };

export interface ResolvedRun extends RunValues {
	sources: Record<keyof RunValues, Source>;
}
export function runAgent(run: ResolvedRun) {
	return { harness: run.agent, model: run.model ?? undefined, effort: run.effort ?? undefined };
}

/** A filed isolation belongs to the destination kind the owner chose. Older filings wrote it in both columns. */
export function contextAtPlace(context: RunContext, place: DefaultPlace): RunContext {
	const previous =
		context.item?.place ?? context.repository?.place ?? context.account?.place ?? context.deployment?.place ?? "hosted";
	const item = { ...context.item, place };
	if ((previous === "hosted") !== (place === "hosted")) {
		if (item.machineProfile === item.profile) {
			if (place === "hosted") delete item.profile;
			else delete item.machineProfile;
		}
		delete item.payer;
	}
	return { ...context, item };
}

/**
 * A part's run. A part that names its own agent and no place runs where that agent can (`connectedDefault` with the
 * part's agent fixed), not at the item's default place, which is its own agent's; a place saved or chosen above the
 * default still holds. Without connections (where none were read) it inherits the item's place. With `list`, Windlass's
 * at the part's place, the run is held to it (`shownRun`).
 */
export function partRun(
	context: RunContext,
	task: Pick<PlanSubtask, "agent" | "needs" | "repo" | "place">,
	role: "part" | "repair" = "part",
	machines?: readonly { name: string; machineId: string }[],
	connections?: Connections | null,
	list?: ModelList | null,
): ResolvedRun {
	const repository = task.repo ? (context.repositories?.[task.repo] ?? context.repository) : context.repository;
	const place = task.place?.prefer;
	const layers = { ...context, repository };
	const own = task.agent?.harness;
	if (place)
		return shownRun(
			contextAtPlace(
				layers,
				place === "hosted" ? "hosted" : { machine: machines?.find(m => m.name === place)?.machineId ?? place },
			),
			role,
			list,
			task,
		);
	if (!own || !connections || resolveRun(layers, role).agent === own) return shownRun(layers, role, list, task);
	const { harness: _harness, place: _place, ...rest } = layers.deployment ?? {};
	const found = withConnectedDefault(
		{ ...layers, deployment: rest, item: { ...layers.item, harness: own } },
		connections,
		role,
	);
	return shownRun({ ...found, item: layers.item }, role, list, task);
}

/** A part's run for its session at `placedFor`, whose Windlass list is `list` (`partRun` held to it, as `runFor`). */
export function partRunFor(
	context: RunContext,
	task: Pick<PlanSubtask, "agent" | "needs" | "repo" | "place">,
	role: "part" | "repair",
	list: ModelList,
	placedFor: PlacedAt,
	machines?: readonly { name: string; machineId: string }[],
	connections?: Connections | null,
): PlacedRun {
	return { ...partRun(context, task, role, machines, connections, list), placedFor } as PlacedRun;
}

export function deploymentSize(offered: readonly HostedSize[], preferred = ITEM_HOSTED_SIZE) {
	return offered.includes(preferred) ? preferred : offered[0];
}

export const runPlace = (place: SandboxPlace): DefaultPlace =>
	place.kind === "machine" ? { machine: place.machineId } : "hosted";

function runLayers(context: RunContext): [Source, RunSettings][] {
	return [
		["deployment", context.deployment ?? {}],
		["account", context.account ?? {}],
		["repository", context.repository ?? {}],
		["item", context.item ?? {}],
	];
}

const agentLayerOf = (layers: [Source, RunSettings][]) =>
	[...layers].reverse().find(([, settings]) => settings.harness != null);

/**
 * The work the agent does at the default place, as `availability` names it: a Quick item's build; a Plan-first item's
 * planning and its parts, which run where it does unless a part names its own agent; a part's or a repair's own.
 */
export const DEFAULT_ROLES: Record<RunRole, readonly Role[]> = {
	builder: ["quick"],
	planner: ["planner", "part"],
	part: ["part"],
	repair: ["part"],
	reviewer: ["quick"],
	critic: ["quick"],
	summary: ["quick"],
	setup: ["setup"],
	environment: ["quick"],
};

/**
 * The settings with their lowest layer's agent and place the default the account's connections give now, under the
 * agent and the place the layers above fix (`connectedDefault`), so the two always make a pair that can do the
 * item's work (`DEFAULT_ROLES`). It is worked out again wherever an item is placed, never stored as a choice, until
 * the item starts on it: then its lowest layer keeps the agent it started with. Null connections (the demo) leave it as is.
 */
export function withConnectedDefault(
	context: RunContext,
	connections: Connections | null,
	role: RunRole = "builder",
): RunContext {
	if (!connections || context.deployment?.harness) return context;
	const above = runLayers(context).filter(([source]) => source !== "deployment");
	const harness = agentLayerOf(above)?.[1].harness;
	const place = [...above].reverse().find(([, settings]) => settings.place != null)?.[1].place;
	const found = connectedDefault(connections, { harness, place }, DEFAULT_ROLES[role]);
	const deployment = { ...context.deployment, harness: found.harness, place: found.place };
	return { ...context, deployment };
}

/**
 * The settings once the item's builder session exists: its agent and place are the item's lowest layer from then on,
 * so a reviewer made later, and the defaults kept, follow the builder, whatever the account connects meanwhile.
 */
export function startedOn(context: RunContext, builder: { place: SandboxPlace; harness?: HarnessId }): RunContext {
	const deployment = {
		...context.deployment,
		harness: builder.harness ?? DEFAULT_AGENT,
		place: runPlace(builder.place),
	};
	return { ...context, deployment };
}

/** A saved layer held to `list`: a model it does not offer is left out, with the effort saved beside it. */
function offeredLayer(settings: RunSettings | undefined, list: ModelList): RunSettings | undefined {
	if (!settings) return settings;
	const offered = (model: string | null | undefined) => !model || list.models.some(candidate => candidate.id === model);
	if (offered(settings.model) && offered(settings.reviewModel)) return settings;
	return {
		...settings,
		...(!offered(settings.model) && { model: null, effort: null }),
		...(!offered(settings.reviewModel) && { reviewModel: null, reviewEffort: null }),
	};
}

/** Where a run is placed: on a machine, where Windlass's list is the account's, or on Hosted (`modelsOf` with it). */
export type PlacedAt = "machine" | "hosted";

declare const PLACED: unique symbol;
/**
 * A run held to the place it launches at (`runFor`, `partRunFor`), and which place that was (`placedFor`). Sessions
 * are made only from one: the item, reviewer, critic, setup and after-planning sessions all take this type, and
 * `makeSession` refuses one placed for another place. It is read-only: a changed run is placed again, not edited.
 */
export type PlacedRun = Readonly<Omit<ResolvedRun, "sources">> & {
	readonly sources: Readonly<ResolvedRun["sources"]>;
	readonly placedFor: PlacedAt;
	readonly [PLACED]: true;
};

/** The model and effort a session is made with, from a run held to its place. */
export const launchSettings = (run: PlacedRun) => ({ model: run.model ?? undefined, effort: run.effort ?? undefined });

/** The roles whose effort is a layer's `reviewEffort`, saved with its `reviewModel` (`resolveRun`). */
const REVIEW_ROLES: readonly RunRole[] = ["planner", "reviewer", "critic", "summary"];

/**
 * A saved effort as it is beside the model that runs: dropped where that model does not take it, or where it was saved
 * with another model (`ownModel`: the model saved beside it in its layer, for the same role). One the person set on
 * the item stays, to be judged.
 */
function heldEffort(run: ResolvedRun, list: ModelList, ownModel?: string | null): ResolvedRun {
	if (!usesAccountModels(run.agent) || !run.effort || run.sources.effort === "item") return run;
	const takes = list.models.find(candidate => candidate.id === (run.model ?? list.defaultModel))?.efforts;
	const withAnother = !!ownModel && ownModel !== run.model;
	if (!withAnother && (!takes || takes.includes(run.effort))) return run;
	return { ...run, effort: null, sources: { ...run.sources, effort: "deployment" } };
}

/**
 * The one rule: the run for `role` with the settings held to `list`, Windlass's at a place. What the person chose for
 * this item or part (`sources` "item") stays, to be judged. What came from a saved default gives way:
 * - a saved model the list does not offer is left out, with the effort saved beside it, so the next saved layer's
 *   model applies, else the place's default;
 * - a saved effort goes where the model that runs does not take it, or is not the one saved beside it for this role
 *   (a review role's effort is saved with the review model).
 */
function heldRun(
	context: RunContext,
	role: RunRole,
	list: ModelList,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	const held: RunContext = {
		...context,
		deployment: offeredLayer(context.deployment, list),
		account: offeredLayer(context.account, list),
		repository: offeredLayer(context.repository, list),
		...(context.repositories && {
			repositories: Object.fromEntries(
				Object.entries(context.repositories).map(([alias, layer]) => [alias, offeredLayer(layer, list)!]),
			),
		}),
	};
	const run = resolveRun(held, role, part);
	const from = runLayers(held).find(([source]) => source === run.sources.effort)?.[1];
	const review = REVIEW_ROLES.includes(role) && from?.reviewEffort != null;
	return heldEffort(run, list, review ? from?.reviewModel : from?.model);
}

/** The run a session is made with at `placedFor`, whose Windlass list is `list`: the one way to launch settings. */
export function runFor(
	context: RunContext,
	role: RunRole,
	list: ModelList,
	placedFor: PlacedAt,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): PlacedRun {
	return { ...heldRun(context, role, list, part), placedFor } as PlacedRun;
}

/**
 * A run as it is shown or judged where it runs: held to that place's list by `runFor`'s rule where the list is known,
 * as resolved where it is not (nothing saved is judged then). Never a session's: those take `runFor`.
 */
export function shownRun(
	context: RunContext,
	role: RunRole,
	list: ModelList | null | undefined,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	return list ? heldRun(context, role, list, part) : resolveRun(context, role, part);
}

/**
 * `runFor`'s rule for a part's run stored without its layers: only rows stored before parts were placed from the
 * feature's settings (`partRun` with a list) have none. A saved model the list does not offer falls to the place's
 * default, with its saved effort; a saved effort the model that runs does not take goes. With no list, as stored.
 */
export function runAtPlace(run: ResolvedRun, list: ModelList | null | undefined): ResolvedRun {
	if (!list || !usesAccountModels(run.agent)) return run;
	const model = run.model;
	if (!model || run.sources.model === "item" || list.models.some(candidate => candidate.id === model))
		return heldEffort(run, list);
	const dropped: ResolvedRun = {
		...run,
		model: null,
		payer: windlassProvider(list.defaultModel) ? "key" : "windlass",
		effort: run.sources.effort === "item" ? run.effort : null,
		sources: {
			...run.sources,
			model: "deployment",
			payer: "deployment",
			...(run.sources.effort !== "item" && { effort: "deployment" as const }),
		},
	};
	return heldEffort(dropped, list);
}

/**
 * Whether an item runs on a machine, as filing reads it: its resolved place, a saved machine included whether or not
 * it can take the item now (it waits there). Windlass's list for the item is the one of this place (`modelsOf`); the
 * New item dialog and the composer read it the same way.
 */
export const runsOnMachine = (run: Pick<ResolvedRun, "place">): boolean => run.place !== "hosted";

/**
 * Store a filed model and effort under the agent they belong to, including an inherited agent. Either one pins that
 * agent on the item: a default worked out again later (`withConnectedDefault`) could name another, which ignores them.
 */
export function filedAgentSettings(context: RunContext, model: string | null, effort: string | null): RunSettings {
	const agent = agentLayerOf(runLayers(context))?.[1].harness ?? "windlass";
	const settings = usesAccountModels(agent) ? { model, effort } : { machineModel: model, machineEffort: effort };
	return model || effort ? { harness: agent, ...settings } : settings;
}

/** Model IDs belong to their agent. A planning model at any layer takes precedence over the resolved Windlass build model. */
export function resolveRun(
	context: RunContext,
	role: RunRole,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	const layers = runLayers(context);
	if (part) {
		const { agent, needs } = part;
		layers.push([
			"item",
			{
				harness: agent?.harness,
				model: agent?.harness && usesAccountModels(agent.harness) ? agent.model : undefined,
				machineModel: agent?.model,
				effort: agent?.effort,
				machineEffort: agent?.effort,
				hostedSize: needs?.hostedSize,
				profile: needs?.profile,
				machineProfile: needs?.profile,
			},
		]);
	}

	// The final place selects the profile column. A machine model belongs to the agent in scope at its layer.
	const priority = [...layers].reverse();
	const placeLayer = priority.find(([, settings]) => settings.place != null);
	const planning = role === "planner" || role === "reviewer" || role === "critic" || role === "summary";
	const implementation = role === "builder" || role === "part" || role === "repair";
	// The planner and the reviewer run the item's agent, the one that builds. The plan's critic and the summary are Windlass's.
	const agentLayer = implementation || role === "reviewer" || role === "planner" ? agentLayerOf(layers) : undefined;
	const place = placeLayer?.[1].place ?? "hosted";
	const agent = agentLayer?.[1].harness ?? "windlass";
	const values: RunValues = {
		place,
		fallback: "wait",
		agent,
		model: null,
		effort: null,
		profile: null,
		size: ITEM_HOSTED_SIZE,
		payer: agent === "windlass" ? "windlass" : place === "hosted" ? "key" : "machine",
	};
	const sources: ResolvedRun["sources"] = {
		place: placeLayer?.[0] ?? "deployment",
		fallback: "deployment",
		agent: agentLayer?.[0] ?? "deployment",
		model: "deployment",
		effort: "deployment",
		profile: "deployment",
		size: "deployment",
		payer: "deployment",
	};
	function set<K extends keyof RunValues>(key: K, value: RunValues[K] | undefined | null, source: Source) {
		if (value == null) return;
		values[key] = value;
		sources[key] = source;
	}
	let layerAgent: HarnessId = "windlass";
	for (const [source, layer] of layers) {
		layerAgent = layer.harness ?? layerAgent;
		set("fallback", layer.placeFallback, source);
		set("size", layer.hostedSize, source);
		set("profile", place === "hosted" ? layer.profile : layer.machineProfile, source);
		if (usesAccountModels(agent)) {
			set("model", layer.model, source);
			set("effort", planning ? (layer.reviewEffort ?? layer.effort) : layer.effort, source);
		} else if (agent === layerAgent) {
			set("model", layer.machineModel, source);
			set("effort", layer.machineEffort, source);
		}
	}
	// The planning model is one of Windlass's: another agent's planner or reviewer keeps the model its builder runs.
	if (planning && usesAccountModels(agent)) {
		const review = priority.find(([, layer]) => layer.reviewModel != null);
		if (review) set("model", review[1].reviewModel, review[0]);
	}
	if (agent === "windlass" && windlassProvider(values.model ?? undefined)) set("payer", "key", sources.model);
	return { ...values, sources };
}
