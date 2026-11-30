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
 * default still holds. Without connections (where none were read) it inherits the item's place.
 */
export function partRun(
	context: RunContext,
	task: Pick<PlanSubtask, "agent" | "needs" | "repo" | "place">,
	role: "part" | "repair" = "part",
	machines?: readonly { name: string; machineId: string }[],
	connections?: Connections | null,
) {
	const repository = task.repo ? (context.repositories?.[task.repo] ?? context.repository) : context.repository;
	const place = task.place?.prefer;
	const layers = { ...context, repository };
	const own = task.agent?.harness;
	if (place)
		return resolveRun(
			contextAtPlace(
				layers,
				place === "hosted" ? "hosted" : { machine: machines?.find(m => m.name === place)?.machineId ?? place },
			),
			role,
			task,
		);
	if (!own || !connections || resolveRun(layers, role).agent === own) return resolveRun(layers, role, task);
	const { harness: _harness, place: _place, ...rest } = layers.deployment ?? {};
	const found = withConnectedDefault(
		{ ...layers, deployment: rest, item: { ...layers.item, harness: own } },
		connections,
		role,
	);
	return resolveRun({ ...found, item: layers.item }, role, task);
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
 * Repository setup's run (and its review's): the agent the account's connections pay for at the place the saved
 * settings name, Hosted when they name none (`connectedDefault` for the setup role, with that place fixed). A saved
 * agent never steers it (`resolveRun` takes setup's agent from the lowest layer only), and the default never moves it
 * to a machine: setup runs where the saved settings or Hosted put it, and where nothing pays there the agent is the
 * fallback and the place's checks refuse it with what to connect. Null connections (the demo) leave Windlass.
 */
export function setupRun(context: RunContext, connections: Connections | null): ResolvedRun {
	const place = resolveRun(context, "setup").place;
	const harness = connections ? connectedDefault(connections, { place }, DEFAULT_ROLES.setup).harness : undefined;
	return resolveRun({ ...context, deployment: { ...context.deployment, harness } }, "setup");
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
 * A saved default with any Windlass model the account's list no longer offers left out, so the next layer's model
 * applies. The repository and Settings pages already say such a default is ignored (web/src/lib/repositories.ts,
 * `startingChoices`); without this, an item filed under it would wait on a model that cannot be had.
 */
export function withoutUnofferedModels(settings: RunSettings | undefined, list: ModelList): RunSettings | undefined {
	if (!settings) return settings;
	const offered = (model: string | null | undefined) => !model || list.models.some(candidate => candidate.id === model);
	if (offered(settings.model) && offered(settings.reviewModel)) return settings;
	return {
		...settings,
		...(!offered(settings.model) && { model: null }),
		...(!offered(settings.reviewModel) && { reviewModel: null }),
	};
}

/** Whether a saved default names a Windlass model, so filing needs the account's list to check it. */
export const namesModel = (settings: RunSettings | undefined) => !!(settings?.model || settings?.reviewModel);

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
	// The planner and the reviewer run the item's agent, the one that builds. Setup runs the agent the account's
	// connections pay for (the deployment layer's), never a saved one. The plan's critic and the summary are Windlass's.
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
