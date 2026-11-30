/**
 * Which settings run, and with what (docs/architecture.md, "Models"). In brief:
 * - `shownRun`: the one rule. The layers (deployment, account, repository, item), each saved model read as one id and
 *   given to the run's agent in its spelling, held to the agent's model list at a place; what is shown or hinted;
 * - `resolveRun`: that rule with no list, where each value came from;
 * - `runFor`: that rule plus the brand a session is made from (`PlacedRun`, for the place it was held to);
 * - `partLayers` is what a part resolves over, which `partRun` (as it is), `shownRun` and `partRunFor` (to launch) take;
 * - `storedLayers`: the layers of a part stored without its feature's settings, for the same rule;
 * - `movesToPlan`: the saved Windlass choices Pay with will move from the key to the plan.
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
import {
	DEFAULT_AGENT,
	agentModelIds,
	canonicalModelId,
	type HostedCredential,
	hostedCatalog,
	machineHarnesses,
	planProviders,
	runnableModelId,
	usesAccountModels,
	windlassProvider,
} from "../sandbox/harnesses.js";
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

/**
 * What the rule reads of an agent's model list at a place: each model's id and efforts, the default, and whether it is
 * a stand-in (`standInModels`), which knows nothing of the account and so judges nothing. A `ModelList` is one:
 * Windlass's at the place, with the other agents' beside it where they are known there (`agents`).
 */
export type PlaceList = Pick<ModelList, "defaultModel" | "standIn"> & {
	readonly models: readonly Readonly<Pick<ModelChoice, "id" | "efforts">>[];
	/** Whether the agent's plan pays at the place (`runnableModelId`). Absent: it does, where the list has its models. */
	readonly plan?: boolean;
	/** The other agents' lists at the place, where known (Hosted: `hostedAgentLists`). One not here judges nothing. */
	readonly agents?: Partial<Record<HarnessId, PlaceList>>;
};

/**
 * The other agents' lists on Hosted, from what pays there (`hostedCatalog`), and whether a plan of the agent's is
 * among it: what a run on Hosted is held to beside Windlass's list (`PlaceList.agents`).
 */
export function hostedAgentLists(credentials: readonly HostedCredential[]): NonNullable<PlaceList["agents"]> {
	return Object.fromEntries(
		Object.values(machineHarnesses).flatMap(({ id }) => {
			const catalog = hostedCatalog(id, credentials);
			const plan = credentials.some(c => c.plan && planProviders(id).some(provider => provider === c.provider));
			return catalog ? [[id, { defaultModel: catalog.defaultModel, models: catalog.models, plan }]] : [];
		}),
	);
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
const PLANNING_ROLES: ReadonlySet<RunRole> = new Set(["planner", "reviewer", "critic", "summary"]);

/**
 * The run a session is made with at `placedFor`, whose lists are `list`: the one way to launch settings. A stand-in
 * list judges nothing: saved values go to launch as saved, which holds them to the list it reads.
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
 * The layers a part's stored run stands for, for a row stored without its feature's settings: what was chosen on the
 * item stays the item's, the rest is a saved default, so `shownRun` over them holds it to a place as it does any run.
 */
export function storedLayers(run: ResolvedRun): RunContext {
	const own = (key: "model" | "effort") => (run.sources[key] === "item" ? "item" : "account");
	const fields = usesAccountModels(run.agent)
		? (["model", "effort"] as const)
		: (["machineModel", "machineEffort"] as const);
	const layers: Record<"account" | "item", RunSettings> = {
		account: { harness: run.agent, place: run.place },
		item: {},
	};
	layers[own("model")][fields[0]] = run.model;
	layers[own("effort")][fields[1]] = run.effort;
	return layers;
}

/**
 * Whether an item runs on a machine, as filing reads it: its resolved place, a saved machine included whether or not
 * it can take the item now (it waits there). Windlass's list for the item is the one of this place (`modelsOf`); the
 * New item dialog and the composer read it the same way.
 */
export const runsOnMachine = (run: Pick<ResolvedRun, "place">): boolean => run.place !== "hosted";

/**
 * A model and effort chosen at filing, under the agent the item resolves to (an inherited one included): the model as
 * the one saved id (`canonicalModelId`). Either one pins that agent on the item: a default worked out again later
 * (`withConnectedDefault`) could name another agent, which the choice was not made for.
 */
export function filedChoice(context: RunContext, model: string | null, effort: string | null): RunSettings {
	const agent = agentLayerOf(runLayers(context))?.[1].harness ?? DEFAULT_AGENT;
	const saved = { model: canonicalModelId(agent, model) ?? model, effort };
	return model || effort ? { harness: agent, ...saved } : saved;
}

/** The run as its settings give it, held to no list: a saved model goes as saved. `runFor` and `shownRun` hold it to a place. */
export function resolveRun(
	context: RunContext,
	role: RunRole,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	return shownRun(context, role, null, part);
}

/** A model and the effort saved beside it in one layer, as an old or a new row keeps them. */
interface SavedPair {
	model?: string | null;
	effort?: string | null;
	/** The agent whose spelling the model is in; none for the one saved id, which Windlass's own spelling also reads as. */
	from?: HarnessId;
	/** Saved for the run's agent: it goes as saved where no list is known, and is a choice where the item made it. */
	own: boolean;
}

/**
 * What a layer saves for `agent`, in the order to try. Old rows keep two models: Windlass's in `model`, another
 * agent's in `machineModel`, which belongs to the agent in scope at the layer. Each agent reads its own first, then
 * the other, so one saved model serves whichever agent runs. A filing writes `model` for the agent it pins.
 */
function savedPairs(layer: RunSettings, source: Source, scope: HarnessId, agent: HarnessId): SavedPair[] {
	const same = scope === agent;
	const filed = source === "item";
	const account = usesAccountModels(agent);
	const machine = { model: layer.machineModel, effort: layer.machineEffort, from: scope, own: same };
	const saved = { model: layer.model, effort: layer.effort, own: account ? same || !filed : same && filed };
	return account ? (same ? [saved] : [saved, machine]) : [machine, saved];
}

/**
 * The one rule: the run for `role`, each layer's saved model read as one id (`canonicalModelId`) and given to the
 * run's agent in its spelling at the place (`runnableModelId`, with `given`: the place's lists). What the person chose
 * for this item or part (`sources` "item") stays, to be judged. What came from a saved default gives way:
 * - a saved model the agent cannot run at the place is left out, with the effort saved beside it, so the next saved
 *   layer's model applies, else the agent's default there;
 * - a model saved for another agent runs only where the run's agent's list is known and has it;
 * - a saved effort goes where the model that runs does not take it, or is not the one saved beside it for this role
 *   (a review role's effort is saved with the review model).
 * A model listed as it was saved runs as saved: Windlass's `openai/x`, picked from its key's list, stays on the key
 * though the plan lists `x` (`movesToPlan`), until Windlass's Pay with decides between them.
 *
 * It is the run as shown or judged where it runs; a session's run comes from `runFor`, which is this with the brand.
 * Where the agent's list is not known (none given, or a stand-in), nothing saved is judged.
 */
export function shownRun(
	context: RunContext,
	role: RunRole,
	given: PlaceList | null | undefined,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	const layers = runLayers(context);
	if (part) {
		const { agent, needs } = part;
		const own = usesAccountModels(agent?.harness)
			? (["model", "effort"] as const)
			: (["machineModel", "machineEffort"] as const);
		layers.push([
			"item",
			{
				harness: agent?.harness,
				[own[0]]: agent?.model,
				[own[1]]: agent?.effort,
				hostedSize: needs?.hostedSize,
				profile: needs?.profile,
				machineProfile: needs?.profile,
			},
		]);
	}

	// The final place selects the profile column.
	const priority = [...layers].reverse();
	const placeLayer = priority.find(([, settings]) => settings.place != null);
	const planning = PLANNING_ROLES.has(role);
	const implementation = role === "builder" || role === "part" || role === "repair";
	// The planner and the reviewer run the item's agent, the one that builds. The plan's critic and the summary are Windlass's.
	const agentLayer = implementation || role === "reviewer" || role === "planner" ? agentLayerOf(layers) : undefined;
	const place = placeLayer?.[1].place ?? "hosted";
	const agent = agentLayer?.[1].harness ?? DEFAULT_AGENT;
	const account = usesAccountModels(agent);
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
	// The agent's list at the place; none where it is not known, or is a stand-in.
	const list = (account ? given && !given.standIn && given : given?.agents?.[agent]) || null;
	const effortsOf = (model: string | null) => list?.models.find(m => m.id === (model ?? list.defaultModel))?.efforts;
	/** A pair's model as the agent runs it here; undefined where it saves none, or it gives way. */
	const named = ({ model: raw, from, own }: SavedPair, chosen: boolean): string | undefined => {
		if (raw == null) return undefined;
		const saved = canonicalModelId(from ?? DEFAULT_AGENT, raw);
		if (own && (chosen || !list)) {
			const ids = saved ? agentModelIds(agent, saved) : [];
			return ids.includes(raw) ? raw : (ids[0] ?? raw);
		}
		if (!list) return undefined;
		const offered = list.models.map(m => m.id);
		if (own && offered.includes(raw)) return raw;
		const id = runnableModelId(agent, saved, { offered, plan: list.plan ?? true });
		return id === "default" ? undefined : id;
	};
	let scope: HarnessId = DEFAULT_AGENT;
	let review: [string, Source] | undefined;
	// The model saved beside the effort that runs.
	let beside: string | undefined;
	for (const [source, layer] of layers) {
		scope = layer.harness ?? scope;
		set("fallback", layer.placeFallback, source);
		set("size", layer.hostedSize, source);
		set("profile", place === "hosted" ? layer.profile : layer.machineProfile, source);
		const chosen = source === "item";
		const pairs = savedPairs(layer, source, scope, agent).map(pair => ({ pair, model: named(pair, chosen) }));
		// The planning model is Windlass's own choice; another agent's planner or reviewer runs it where its list has it.
		const planned = { model: layer.reviewModel, effort: layer.reviewEffort, own: account };
		if (planning) pairs.unshift({ pair: planned, model: named(planned, chosen) });
		const build = pairs.find(found => found.pair !== planned && found.model !== undefined);
		set("model", build?.model, source);
		if (pairs[0]?.pair === planned && pairs[0].model !== undefined) review = [pairs[0].model, source];
		for (const found of pairs) {
			const { effort, own } = found.pair;
			const runs = found.pair === planned ? found.model !== undefined : found === build;
			// Saved for this agent, it stays unless its model gave way; saved for another, it goes with its model where that takes it.
			const kept = own
				? found.pair.model == null || found.model !== undefined
				: runs && !!effort && !!effortsOf(found.model!)?.includes(effort);
			if (effort == null || !kept) continue;
			set("effort", effort, source);
			beside = found.model;
			break;
		}
	}
	// A planning model at any layer takes precedence over the build model.
	if (review) set("model", review[0], review[1]);
	if (list && account && values.effort && sources.effort !== "item") {
		const takes = effortsOf(values.model);
		if ((beside && beside !== values.model) || (takes && !takes.includes(values.effort))) {
			values.effort = null;
			sources.effort = "deployment";
		}
	}
	if (agent === "windlass" && windlassProvider(values.model ?? undefined)) set("payer", "key", sources.model);
	return { ...values, sources };
}

/**
 * The saved Windlass models (`model`, `reviewModel` of the saved layers) that run on a key today and that the plan at
 * the place also lists: the choices that move from the key to the plan once Windlass's Pay with decides what pays,
 * plan first. Empty for every account but one with both the plan and the key whose saved model was a key pick.
 */
export function movesToPlan(context: RunContext, list: PlaceList | null | undefined): string[] {
	if (!list || list.standIn) return [];
	const offered = list.models.map(m => m.id);
	const saved = [context.account, context.repository, ...Object.values(context.repositories ?? {})]
		.flatMap(layer => [layer?.model, layer?.reviewModel])
		.filter((id): id is string => !!id && offered.includes(id));
	const onPlan = (id: string) =>
		runnableModelId(DEFAULT_AGENT, canonicalModelId(DEFAULT_AGENT, id), { offered, plan: list.plan ?? true });
	return [...new Set(saved.filter(id => onPlan(id) !== id))];
}
