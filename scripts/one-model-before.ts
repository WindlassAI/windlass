// The run resolver as it was before one saved model served every agent (server/src/factory/resolve-run.ts at
// e2618bd6), frozen: the rule `one-model-differential.ts` holds the resolver of today against. Not product code, and
// not to be kept in step with it: it changes only if that commit is found to have been copied wrongly.
import type { HarnessId, PlanSubtask } from "../server/src/contract.js";
import { ITEM_HOSTED_SIZE } from "../server/src/contract/hosted-sizes.js";
import type {
	PlaceList,
	PlacedAt,
	PlacedRun,
	ResolvedRun,
	RunContext,
	RunRole,
	RunSettings,
} from "../server/src/factory/resolve-run.js";
import { usesAccountModels, windlassProvider } from "../server/src/sandbox/harnesses.js";

type Source = "deployment" | "account" | "repository" | "item";
type RunValues = Omit<ResolvedRun, "sources">;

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

/** The roles that plan or review: their model is a layer's `reviewModel`, their effort its `reviewEffort`. */
const PLANNING_ROLES: ReadonlySet<RunRole> = new Set(["planner", "reviewer", "critic", "summary"]);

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

export function runFor(
	context: RunContext,
	role: RunRole,
	list: PlaceList,
	placedFor: PlacedAt,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): PlacedRun {
	return { ...shownRun(context, role, list, part), placedFor } as PlacedRun;
}

export function shownRun(
	context: RunContext,
	role: RunRole,
	list: PlaceList | null | undefined,
	part?: Pick<PlanSubtask, "agent" | "needs">,
): ResolvedRun {
	return list && !list.standIn ? heldRun(context, role, list, part) : resolveRun(context, role, part);
}

export function filedAgentSettings(context: RunContext, model: string | null, effort: string | null): RunSettings {
	const agent = agentLayerOf(runLayers(context))?.[1].harness ?? "windlass";
	const settings = usesAccountModels(agent) ? { model, effort } : { machineModel: model, machineEffort: effort };
	return model || effort ? { harness: agent, ...settings } : settings;
}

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
