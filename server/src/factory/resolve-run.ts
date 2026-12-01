/**
 * Which settings run, and with what (docs/architecture.md, "Models"). In brief:
 * - `shownRun`: the one rule. The layers (deployment, account, repository, item), each saved model read as one id
 *   (`savedModelOf`) and given to the run's agent in its own spelling, held to what the agent can run at a place
 *   (`At`: its list there, Pay with's order, what pays); what is shown or hinted;
 * - `resolveRun`: that rule with no place, where each value came from;
 * - `runFor`: that rule plus the brand a session is made from (`PlacedRun`, for the place it was held to);
 * - `partLayers` is what a part resolves over, which `partRun` (as it is), `shownRun` and `partRunFor` (to launch) take;
 * - `storedLayers`: the layers of a part stored without its feature's settings, for the same rule.
 */
import type {
	CredentialSource,
	DefaultPlace,
	HarnessId,
	HostedSize,
	ItemPlaceDefaults,
	MachineSummary,
	PayWithChoice,
	PlanSubtask,
	SandboxPlace,
} from "../contract.js";
import {
	ACCOUNT_AGENTS,
	DEFAULT_AGENT,
	type PayOrder,
	agentModelIds,
	canonicalModelId,
	harnessName,
	modelIdParts,
	rawKeyProvider,
	runnableModelId,
	usesAccountModels,
} from "../sandbox/harnesses.js";
import { type Connections, connectedDefault } from "../sandbox/connected-default.js";
import type { Role } from "../sandbox/availability.js";
import { type PayingAccount, whatPays } from "../paying.js";
import { ITEM_HOSTED_SIZE } from "../contract/hosted-sizes.js";
import type { NoModels, PlaceList } from "./agent-models.js";

export type RunRole = "builder" | "planner" | "part" | "repair" | "reviewer" | "critic" | "setup" | "environment";
type Source = "deployment" | "account" | "repository" | "item";
export interface RunSettings extends ItemPlaceDefaults {
	reviewModel?: string | null;
	reviewEffort?: string | null;
	model?: string | null;
	effort?: string | null;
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
	size: HostedSize;
	/** Where the turn's credential comes from, by the place alone: hosted (Pay with), the machine (Pay with or a login kept there), or Windlass's own. */
	payer: CredentialSource | "windlass" | "unconfirmed";
}
export type ActualRun = Omit<ResolvedRun, "size"> & { size: HostedSize | number | null };

export interface ResolvedRun extends RunValues {
	sources: Record<keyof RunValues, Source>;
	/**
	 * The agent's own saved model that does not run, having given way to the model that does (`gaveWayWords`): the
	 * place's list lacks it or nothing pays for it there, or (`effort`) it does not take the effort the person chose.
	 */
	gaveWay?: { model: string; effort?: string };
}

/** The one line for a saved model that gave way: which, why, and what runs instead. Null where none did. */
export function gaveWayWords(run: Pick<ResolvedRun, "agent" | "model" | "gaveWay">): string | null {
	if (!run.gaveWay) return null;
	const { model, effort } = run.gaveWay;
	const runs = run.model ?? "its default model";
	return effort
		? `${model} does not take the effort you chose (${effort}), so ${harnessName(run.agent)} runs ${runs}.`
		: `${model} can't run on ${harnessName(run.agent)} here, so it runs ${runs}.`;
}
export function runAgent(run: ResolvedRun) {
	return { harness: run.agent, model: run.model ?? undefined, effort: run.effort ?? undefined };
}

/** The context with the item at another place. */
export function contextAtPlace(context: RunContext, place: DefaultPlace): RunContext {
	const previous =
		context.item?.place ?? context.repository?.place ?? context.account?.place ?? context.deployment?.place ?? "hosted";
	const item = { ...context.item, place };
	if ((previous === "hosted") !== (place === "hosted")) delete item.payer;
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
	at: Held,
	placedFor: PlacedAt,
	machines?: readonly { name: string; machineId: string }[],
	connections?: Connections | null,
): PlacedRun {
	return runFor(partLayers(context, task, role, machines, connections), role, at, placedFor, task);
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
 * Why an answer to a setup question cannot run in the drafter's session, which keeps the agent and place
 * it was made with: setup now runs another agent, or at another place. Null when it may.
 */
export function drafterRefusal(
	drafter: { harness?: HarnessId; place: SandboxPlace },
	now: { harness: HarnessId; place: SandboxPlace },
): string | null {
	const at = (place: SandboxPlace) => (place.kind === "hosted" ? "hosted" : place.machineId);
	if (drafter.harness !== now.harness) return "Setup now runs on another agent. Run setup again.";
	if (at(drafter.place) !== at(now.place)) return "Setup now runs at another place. Run setup again.";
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

/** What the rule reads of an agent's model list at a place (`modelsAt`, agent-models.ts). */
export type { PlaceList };

/**
 * What a run is held to at a place: each agent's list there (`modelsAt`; an agent with none is not judged), the
 * account's Pay with choices, which order an agent's spellings of one model, and what pays for an agent on a model
 * there. Without `paidBy` a saved model runs only as it was saved.
 */
export interface At {
	lists: Partial<Record<HarnessId, PlaceList | null>>;
	payWith?: readonly PayWithChoice[];
	/** What pays (`whatPays`): "plan openai", "key anthropic", "machine", "asks anthropic" (the person is asked about that plan); null where nothing does. No model: the agent's default. */
	paidBy?: (agent: HarnessId, model: string | null) => string | null;
}

/** A place's rules, or only the account's own list there (Windlass's): every other agent then goes unjudged. */
export type Held = At | PlaceList | null | undefined;
const atOf = (held: Held): At | null =>
	!held ? null : "lists" in held ? held : { lists: Object.fromEntries(ACCOUNT_AGENTS.map(agent => [agent, held])) };

/**
 * The lists a run is held to, from `modelsAt`'s: an agent with no model to run there (its "none") has no list to hold
 * a saved model to, and the launch says why.
 */
const listsOf = (models: Partial<Record<HarnessId, PlaceList | NoModels | null>>): At["lists"] =>
	Object.fromEntries(Object.entries(models).map(([agent, list]) => [agent, list && "none" in list ? null : list]));

/**
 * A place's rules for an account: its Pay with choices, and what pays as `whatPays` decides it there (paying.ts, the
 * one answer the launch, the turn and the Connections page give). `lists` are `modelsAt`'s for the place; `machine`
 * is the machine as the server lists it, where the place is one.
 */
export function rulesAt(
	account: PayingAccount,
	models: Partial<Record<HarnessId, PlaceList | NoModels | null>>,
	place: DefaultPlace,
	machine?: MachineSummary,
): At {
	const lists = listsOf(models);
	const where = place === "hosted" ? ({ kind: "hosted" } as const) : ({ kind: "machine", machine } as const);
	const paidBy = (agent: HarnessId, model: string | null): string | null => {
		// An agent on the account's models has no default of its own: its list's is asked about.
		const asked = model ?? (usesAccountModels(agent) ? lists[agent]?.defaultModel : undefined);
		const paying = whatPays(account, { agent, place: where, ...(asked && { model: asked }) });
		if ("pays" in paying)
			return paying.pays === "machine" ? "machine" : `${paying.pays.plan ? "plan" : "key"} ${paying.pays.provider}`;
		if ("waits" in paying) return `plan ${paying.plan}`;
		return "asks" in paying ? `asks ${paying.plan ?? ""}`.trim() : null;
	};
	return { lists, payWith: account.payWith, paidBy };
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
 * The run a session is made with at `placedFor`, held to `at`: the one way to launch settings.
 */
export function runFor(
	context: RunContext,
	role: RunRole,
	at: Held,
	placedFor: PlacedAt,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): PlacedRun {
	return { ...shownRun(context, role, at, part), placedFor } as PlacedRun;
}

/**
 * The layers a part's stored run stands for, for a row stored without its feature's settings: what was chosen on the
 * item stays the item's, the rest is a saved default, so `shownRun` over them holds it to a place as it does any run.
 */
export function storedLayers(run: ResolvedRun): RunContext {
	const from = (key: "model" | "effort") => (run.sources[key] === "item" ? "item" : "account");
	const fields = usesAccountModels(run.agent)
		? (["model", "effort"] as const)
		: (["machineModel", "machineEffort"] as const);
	const layers: Record<"account" | "item", RunSettings> = {
		account: { harness: run.agent, place: run.place },
		item: {},
	};
	layers[from("model")][fields[0]] = run.model;
	layers[from("effort")][fields[1]] = run.effort;
	return layers;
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

/** The run as its settings give it, held to no place: a saved model goes as saved. `runFor` and `shownRun` hold it to one. */
export function resolveRun(
	context: RunContext,
	role: RunRole,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	return shownRun(context, role, null, part);
}

/** A model a layer saved, as the one id it names (`canonicalModelId`). */
export interface SavedModel {
	/** As stored: an old row keeps the spelling of the agent it was saved for. */
	raw: string;
	id: string | null;
	/** Whose it was: the account's own agent's (`model`, always, whatever agent the layer names), or the agent's in scope (`machineModel`). */
	of: "account" | HarnessId;
}

/**
 * The one mapping from what is stored to the models a layer saved: every field an old or a new row keeps one in.
 * `scope` is the agent in scope at the layer, whose spelling `machineModel` is in; `model` is never read under it.
 */
export function savedModelOf(layer: RunSettings, scope: HarnessId): SavedModel[] {
	const one = (raw: string | null | undefined, of: SavedModel["of"]) =>
		raw == null ? [] : [{ raw, id: canonicalModelId(raw, of === "account" ? undefined : of), of }];
	return [...one(layer.model, "account"), ...one(layer.machineModel, scope)];
}

/** Whether `model` of `list` takes `effort`, as the launch judges an item's (`checkItemEffort`). */
function takes(list: PlaceList, model: string | null, effort: string, harness: boolean): boolean {
	const id = model ?? list.defaultModel;
	const listed = list.models.find(candidate => candidate.id === id)?.efforts ?? [];
	// A machine agent reports a model's efforts only once it is selected: any it reported for one of its models is taken.
	if (harness && listed.length === 0 && id !== list.defaultModel)
		return list.models.some(m => m.efforts.includes(effort));
	return listed.includes(effort);
}

/**
 * The one rule: the run for `role`, each layer's saved model read as one id (`savedModelOf`) and given to the run's
 * agent in a spelling it can run at the place (`at`). What the person chose for this item or part (`sources` "item")
 * stays, to be judged at launch. What came from a saved default gives way (`gaveWay` says which, and why):
 * - only the model saved for the agent that runs applies: the account's own agent reads `model`, another agent its
 *   own `machineModel`. A model saved for another agent is not borrowed: it could move a run to a key or a dearer
 *   model nobody chose. The planning model is the account's own agent's; another agent's planner or reviewer takes
 *   one only where it was chosen for the item;
 * - listed as it was saved, a model runs as saved, so one picked from a key's list (`openai/x`) runs on that key;
 * - where the list lacks it as saved, or the person saved a Pay with choice for the agent, it runs in another
 *   spelling of the same model (`runnableModelId`) where something pays for that and it is paid as they asked
 *   (`named`); else it is left out, with the effort saved beside it, so the next saved layer's model applies, else
 *   the agent's default there;
 * - a saved model that does not take the effort the person chose gives way to one that does;
 * - a saved effort goes where the model that runs does not take it, or is not the one saved beside it for this role
 *   (a review role's effort is saved with the review model).
 * Where the agent's list is not known (no place, or a stand-in), nothing saved is judged.
 */
export function shownRun(
	context: RunContext,
	role: RunRole,
	held: Held,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	const at = atOf(held);
	const layers = runLayers(context);
	if (part) {
		const { agent, needs } = part;
		const own = usesAccountModels(agent?.harness)
			? { model: agent?.model, effort: agent?.effort }
			: { machineModel: agent?.model, machineEffort: agent?.effort };
		layers.push(["item", { harness: agent?.harness, ...own, hostedSize: needs?.hostedSize }]);
	}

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
	const agent = agentLayer?.[1].harness ?? DEFAULT_AGENT;
	const account = usesAccountModels(agent);
	const values: RunValues = {
		place,
		fallback: "wait",
		agent,
		model: null,
		effort: null,
		size: ITEM_HOSTED_SIZE,
		payer: account ? "windlass" : place === "hosted" ? "key" : "machine",
	};
	const sources: ResolvedRun["sources"] = {
		place: placeLayer?.[0] ?? "deployment",
		fallback: "deployment",
		agent: agentLayer?.[0] ?? "deployment",
		model: "deployment",
		effort: "deployment",
		size: "deployment",
		payer: "deployment",
	};
	function set<K extends keyof RunValues>(key: K, value: RunValues[K] | undefined | null, source: Source) {
		if (value == null) return;
		values[key] = value;
		sources[key] = source;
	}
	// The agent's list at the place; none where it is not known, or is a stand-in.
	const known = at?.lists[agent];
	const list = known && !known.standIn ? known : null;
	const listed = (id: string) => !!list?.models.some(model => model.id === id);
	// A Pay with choice the person saved for the agent orders its spellings of a model; with none, a model runs as saved.
	const choice = at?.payWith?.find(one => one.harness === agent && one.updatedAt !== null)?.payWith;
	const order: PayOrder | undefined = choice === "key" ? ["key"] : choice === "plan" ? ["plan"] : undefined;
	/** The agent in scope at each layer. */
	let scope: HarnessId = DEFAULT_AGENT;
	const scopes = layers.map(([, layer]) => (scope = layer.harness ?? scope));
	/** The model a layer saved for the run's agent: the account's own agent reads `model`, another its `machineModel`. */
	const own = (layer: RunSettings, i: number) =>
		savedModelOf(layer, scopes[i]!).find(saved => (saved.of === "account" ? account : saved.of === agent));
	// The effort the person chose, which a saved model must take to run.
	const wanted = layers.reduce<string | null>((found, [source, layer], i) => {
		if (source !== "item") return found;
		const chosen = account
			? (planning && layer.reviewEffort) || layer.effort
			: scopes[i] === agent && layer.machineEffort;
		return chosen || found;
	}, null);
	// What pays for a model of the agent here; null where nothing does, undefined where it is not judged (no `paidBy`).
	const paidBy = at?.paidBy && ((model: string | null) => at.paidBy!(agent, model));
	const byDefault = paidBy?.(null);
	/**
	 * Whether a saved model that does not run here gives way to `instead` (another layer's model, null for the default).
	 * The account's own agent's gives way where its list lacks it as saved, as it always has. Any other (another
	 * agent's, or one that does not take the effort the person chose) only where `instead` takes that effort and is paid the same
	 * way the saved model would have been: the same plan, or the same provider's key. Else it goes as saved and the
	 * launch refuses it, saying why: nobody chose to pay another way.
	 */
	const givesWay = (saved: string, instead: string | null) => {
		if (!list) return false;
		if (account && !listed(saved)) return true;
		if ((wanted && !takes(list, instead, wanted, !account)) || !paidBy) return false;
		const was = paidBy(saved);
		return was !== null && was === paidBy(instead);
	};
	/**
	 * A model saved for the agent as it runs here (`model`), or the saved model that gives way (`gaveWay`), or both
	 * where another model of its family runs. A choice is judged at launch, and with no list nothing saved is: both go
	 * as saved. Listed as saved, it runs as saved. In another spelling (the list lacks it as saved, or a Pay with choice
	 * orders the spellings) it runs where something pays for that spelling and it is paid as the person asked: by a
	 * plan, by what pays for the agent's default there, by their saved choice, or by a key where the model was saved
	 * in a key's own spelling. `instead` is what runs if it gives way.
	 */
	type Named = { model?: string; gaveWay?: NonNullable<ResolvedRun["gaveWay"]> };
	const named = (saved: Pick<SavedModel, "raw" | "id">, chosen: boolean, instead: string | null): Named => {
		if (chosen || !list) return { model: saved.raw };
		const fits = (id: string) => !wanted || takes(list, id, wanted, !account);
		if (!choice && listed(saved.raw) && fits(saved.raw)) return { model: saved.raw };
		const keyed = modelIdParts(saved.raw).provider !== undefined;
		const paid = (id: string) => {
			if (!paidBy) return false;
			const by = paidBy(id);
			// A plan pays, or asks the person about it.
			return by !== null && (/^(plan|asks) /.test(by) || by === byDefault || !!choice || keyed);
		};
		// A model saved in a key's own spelling keeps the key first (`OpenAI/x` finds `openai/x`), the plan after it.
		const ordered = (order || keyed) && { order: order ?? (["key", "plan"] as const) };
		const offered = list.models.map(model => model.id).filter(id => id === saved.raw || paid(id));
		const runs = runnableModelId(agent, saved.id, { offered: offered.filter(fits), ...ordered });
		if (runs !== "default") {
			// A family's current model (Claude Code's `opus` for a full id its list lacks) is another model: say so.
			const family = !agentModelIds(agent, saved.id).includes(runs);
			return family ? { model: runs, gaveWay: { model: saved.raw } } : { model: runs };
		}
		// No spelling the choice pays for runs here: as saved, where the list has it, for the launch to judge.
		if (listed(saved.raw) && fits(saved.raw)) return { model: saved.raw };
		// The effort is why where, but for it, a spelling of the model runs here.
		const forEffort =
			!!wanted && (listed(saved.raw) || runnableModelId(agent, saved.id, { offered, ...ordered }) !== "default");
		if (!givesWay(saved.raw, instead)) return { model: saved.raw };
		return { gaveWay: { model: saved.raw, ...(forEffort && { effort: wanted }) } };
	};
	// The build model and the planning model, each with the saved model that gave way to it.
	let gaveWay: ResolvedRun["gaveWay"];
	let review: { model: string; source: Source } | undefined;
	let reviewGaveWay: ResolvedRun["gaveWay"];
	// The model saved beside the effort that runs.
	let beside: string | undefined;
	layers.forEach(([source, layer], i) => {
		set("fallback", layer.placeFallback, source);
		set("size", layer.hostedSize, source);
		const chosen = source === "item";
		const saved = own(layer, i);
		const build = saved ? named(saved, chosen, values.model) : {};
		// A layer that sets the model has the last word: what gave way below it is no longer said.
		if (build.model) set("model", build.model, source);
		if (saved) gaveWay = build.gaveWay;
		// The planning model is the account's own agent's. Another agent's planner or reviewer takes one chosen for the
		// item, where it can name it, to be judged at launch like a build model; a saved one is not its own.
		let planned: Named = {};
		if (planning && layer.reviewModel != null) {
			const id = canonicalModelId(layer.reviewModel);
			if (account) planned = named({ raw: layer.reviewModel, id }, chosen, review?.model ?? values.model);
			else if (chosen) planned = { model: agentModelIds(agent, id)[0] };
			if (planned.model) review = { model: planned.model, source };
			reviewGaveWay = planned.gaveWay;
		}
		// The effort saved for this agent, the planning one first for a step that plans, unless the model beside it gave way.
		const builds = account ? layer.effort : scopes[i] === agent ? layer.machineEffort : null;
		const efforts: [string | null | undefined, string | undefined][] = [
			[account && planning && !(planned.gaveWay && !planned.model) ? layer.reviewEffort : null, planned.model],
			[build.gaveWay && !build.model ? null : builds, build.model],
		];
		const found = efforts.find(([value]) => value != null);
		if (found) {
			set("effort", found[0], source);
			beside = found[1];
		}
	});
	// A planning model at any layer takes precedence over the build model.
	if (review) {
		set("model", review.model, review.source);
		gaveWay = undefined;
	}
	gaveWay = reviewGaveWay ?? gaveWay;
	// A saved effort beside another model than the one that runs, or one that model does not take, goes.
	if (list && values.effort && sources.effort !== "item") {
		const another = account && !!beside && beside !== values.model;
		// A model the list does not have is the launch's to judge, with its effort; so is any effort of an agent whose
		// list says nothing of efforts (a hosted agent's catalog), as it always was.
		const judged =
			listed(values.model ?? list.defaultModel) && (account || list.models.some(m => m.efforts.length > 0));
		if (another || (judged && !takes(list, values.model, values.effort, !account))) {
			values.effort = null;
			sources.effort = "deployment";
		}
	}
	// The spelling of the account's own agent says what pays for the run: its key's are `provider/model`.
	if (account && rawKeyProvider(values.model)) set("payer", "key", sources.model);
	return { ...values, sources, ...(gaveWay && { gaveWay }) };
}
