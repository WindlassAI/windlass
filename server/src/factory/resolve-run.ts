/**
 * Which settings run, and with what (docs/architecture.md, "Models"). In brief:
 * - `resolveRun`: the layers (deployment, account, repository, item) as they are, with where each value came from;
 * - `heldRun` (private): the one rule, the run held to Windlass's model list at a place;
 * - `runFor`: that rule plus the brand a session is made from (`PlacedRun`, for the place it was held to);
 * - `shownRun`: that rule for what is shown or hinted, as resolved where the list is not known;
 * - `partLayers` is what a part resolves over, which `partRun` (as it is), `shownRun` and `partRunFor` (to launch) take;
 * - `runAtPlace`: a second copy of the rule for parts stored without their layers.
 */
import type {
	CredentialSource,
	DefaultPlace,
	HarnessId,
	HostedSize,
	ItemPlaceDefaults,
	ModelChoice,
	ModelList,
	PlanSubtask,
	SandboxPlace,
	SandboxProfileId,
} from "../contract.js";
import { DEFAULT_AGENT, usesAccountModels, windlassProvider } from "../sandbox/harnesses.js";
import { type Connections, connectedDefault } from "../sandbox/connected-default.js";
import type { Role } from "../sandbox/availability.js";
import { ITEM_HOSTED_SIZE } from "../contract/hosted-sizes.js";

export type RunRole = "builder" | "planner" | "part" | "repair" | "reviewer" | "critic" | "setup" | "environment";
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
 * The settings a part resolves over. A part that names its own agent and no place runs where that agent can
 * (`connectedDefault` with the part's agent fixed), not at the item's default place, which is its own agent's; a place
 * saved or chosen above the default still holds. Without connections (where none were read) it inherits the item's
 * place. Resolve them with the part's own choices (`partRun`, `shownRun`, `partRunFor`, with the task as `part`).
 */
export function partLayers(
	context: RunContext,
	task: Pick<PlanSubtask, "agent" | "needs" | "repo" | "place">,
	role: "part" | "repair" = "part",
	machines?: readonly { name: string; machineId: string }[],
	connections?: Connections | null,
): RunContext {
	const repository = task.repo ? (context.repositories?.[task.repo] ?? context.repository) : context.repository;
	const place = task.place?.prefer;
	const layers = { ...context, repository };
	const own = task.agent?.harness;
	if (place)
		return contextAtPlace(
			layers,
			place === "hosted" ? "hosted" : { machine: machines?.find(m => m.name === place)?.machineId ?? place },
		);
	if (!own || !connections || resolveRun(layers, role).agent === own) return layers;
	const { harness: _harness, place: _place, ...rest } = layers.deployment ?? {};
	const found = withConnectedDefault(
		{ ...layers, deployment: rest, item: { ...layers.item, harness: own } },
		connections,
		role,
	);
	return { ...found, item: layers.item };
}

/** A part's run as its settings and its own choices give it (`partLayers`), held to no list. */
export function partRun(
	context: RunContext,
	task: Pick<PlanSubtask, "agent" | "needs" | "repo" | "place">,
	role: "part" | "repair" = "part",
	machines?: readonly { name: string; machineId: string }[],
	connections?: Connections | null,
): ResolvedRun {
	return resolveRun(partLayers(context, task, role, machines, connections), role, task);
}

/** A part's run for its session at `placedFor`, whose Windlass list is `list` (`runFor` over `partLayers`). */
export function partRunFor(
	context: RunContext,
	task: Pick<PlanSubtask, "agent" | "needs" | "repo" | "place">,
	role: "part" | "repair",
	list: PlaceList,
	placedFor: PlacedAt,
	machines?: readonly { name: string; machineId: string }[],
	connections?: Connections | null,
): PlacedRun {
	return runFor(partLayers(context, task, role, machines, connections), role, list, placedFor, task);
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
 * Repository setup's settings (and its review's), for `resolveRun` and `runFor` with the setup role: the lowest layer's
 * agent is the one the account's connections pay for at the place the saved settings name, Hosted when they name none
 * (`connectedDefault` for the setup role, with that place fixed). A saved agent never steers it (`resolveRun` takes
 * setup's agent from the lowest layer only), and the default never moves it to a machine: setup runs where the saved
 * settings or Hosted put it, and where nothing pays there the agent is the fallback, which its launch refuses with
 * what to connect. Null connections (the demo) leave Windlass.
 */
export function setupContext(context: RunContext, connections: Connections | null): RunContext {
	const place = resolveRun(context, "setup").place;
	const harness = connections ? connectedDefault(connections, { place }, DEFAULT_ROLES.setup).harness : undefined;
	return { ...context, deployment: { ...context.deployment, harness } };
}

/**
 * Why an answer to a setup question cannot run in the drafter's session, which keeps the agent, isolation and place
 * it was made with: setup now runs another agent, or in another isolation or place. Null when it may.
 */
export function drafterRefusal(
	drafter: { harness?: HarnessId; profile: SandboxProfileId; place: SandboxPlace },
	now: { harness: HarnessId; profile: SandboxProfileId | undefined; place: SandboxPlace },
): string | null {
	const at = (place: SandboxPlace) => (place.kind === "hosted" ? "hosted" : place.machineId);
	if (drafter.harness !== now.harness) return "Setup now runs on another agent. Run setup again.";
	if (drafter.profile !== now.profile || at(drafter.place) !== at(now.place))
		return "Setup now runs in another isolation or place. Run setup again.";
	return null;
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

/**
 * What the rule reads of a Windlass model list at a place: each model's id and efforts, the default, and whether it is
 * a stand-in (`standInModels`), which knows nothing of the account and so judges nothing. A `ModelList` is one.
 */
export type PlaceList = Pick<ModelList, "defaultModel" | "standIn"> & {
	readonly models: readonly Readonly<Pick<ModelChoice, "id" | "efforts">>[];
};

/** A saved layer held to `list`: a model it does not offer is left out, with the effort saved beside it. */
function offeredLayer(settings: RunSettings | undefined, list: PlaceList): RunSettings | undefined {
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

/** A placed run as plain data, as an item records it and a view shows it: without the place it was held for. */
export function plainRun(placed: PlacedRun): ResolvedRun {
	const { placedFor: _placedFor, ...run } = placed;
	return { ...run, sources: { ...run.sources } };
}

/**
 * That a run is launched at the place it was placed for (`makeSession`): a run placed for another place, or with no
 * place to launch at, is a mistake in the caller, not something to launch.
 */
export function checkPlacedFor(run: PlacedRun, place: PlacedAt | undefined): void {
	if (run.placedFor !== place)
		throw new Error(`a run placed for ${run.placedFor} was given for ${place ?? "no place"}`);
}

/** The roles that plan or review: their model is a layer's `reviewModel`, their effort its `reviewEffort`. */
const PLANNING_ROLES: ReadonlySet<RunRole> = new Set(["planner", "reviewer", "critic"]);

/**
 * A saved effort as it is beside the model that runs: dropped where that model does not take it, or where it was saved
 * with another model (`ownModel`: the model saved beside it in its layer, for the same role). One the person set on
 * the item stays, to be judged.
 */
function heldEffort(run: ResolvedRun, list: PlaceList, ownModel?: string | null): ResolvedRun {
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
	list: PlaceList,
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
	const review = PLANNING_ROLES.has(role) && from?.reviewEffort != null;
	return heldEffort(run, list, review ? from?.reviewModel : from?.model);
}

/**
 * The run a session is made with at `placedFor`, whose Windlass list is `list`: the one way to launch settings. A
 * stand-in list judges nothing: saved values go to launch as saved, which holds them to the list it reads.
 */
export function runFor(
	context: RunContext,
	role: RunRole,
	list: PlaceList,
	placedFor: PlacedAt,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): PlacedRun {
	return { ...shownRun(context, role, list, part), placedFor } as PlacedRun;
}

/**
 * A run as it is shown or judged where it runs: held to that place's list (`heldRun`) where the list is known and is
 * not a stand-in, as resolved where it is not (nothing saved is judged then). A session's run comes from `runFor`,
 * which is this with the brand.
 */
export function shownRun(
	context: RunContext,
	role: RunRole,
	list: PlaceList | null | undefined,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	return list && !list.standIn ? heldRun(context, role, list, part) : resolveRun(context, role, part);
}

/**
 * `runFor`'s rule for a part's run stored without its layers: a saved model the list does not offer falls to the
 * place's default, with its saved effort; a saved effort the model that runs does not take goes. With no list, or a
 * stand-in, as stored. It is a second copy of the rule, kept only for rows stored without `item.context`; delete it
 * when those are gone.
 */
export function runAtPlace(run: ResolvedRun, list: PlaceList | null | undefined): ResolvedRun {
	if (!list || list.standIn || !usesAccountModels(run.agent)) return run;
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
	const planning = PLANNING_ROLES.has(role);
	const implementation = role === "builder" || role === "part" || role === "repair";
	// The planner and the reviewer run the item's agent, the one that builds. Setup runs the agent the account's
	// connections pay for (the deployment layer's), never a saved one. The plan's critic is Windlass's. (The final
	// summary is a turn of the item's own session, so it runs the builder's agent and has no run of its own.)
	const agentLayer =
		implementation || role === "reviewer" || role === "planner"
			? agentLayerOf(layers)
			: role === "setup"
				? agentLayerOf(layers.slice(0, 1))
				: undefined;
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
