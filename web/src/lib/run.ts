/**
 * What will run, in words, from the server's resolver (server/src/factory/resolve-run.ts): the web app
 * never layers settings itself. It hands the resolver the layers it holds (account, repository, the
 * item's own choices) and says the result and where each part of it comes from.
 */
import {
	machineLabel,
	type AccountDefaults,
	type HarnessId,
	type HostedSizeOption,
	type MachineSummary,
	type ModelList,
	type RepositoryDefaults,
} from "@contract";
import {
	deploymentSize,
	hostedAgentLists,
	resolveRun,
	withConnectedDefault,
	shownRun,
	type PlaceList,
	type ResolvedRun,
	type RunRole,
	type RunSettings,
} from "../../../server/src/factory/resolve-run";
import { HARNESS_NAMES } from "./acp";
import { windlassProblem } from "./availability";
import { type ConnectionInputs, paidByWords } from "./connections";
import { cleanModelName } from "./models";
import { usesAccountModels } from "../../../server/src/sandbox/harnesses.js";
import type { Connections } from "../../../server/src/sandbox/connected-default.js";

export type RunSource = ResolvedRun["sources"]["place"];
/** Windlass's list where it has not been read: it judges nothing of Windlass, and carries the other agents' lists. */
const UNREAD: PlaceList = { standIn: true, defaultModel: "", models: [] };
const ORDER: RunSource[] = ["deployment", "account", "repository", "item"];

export function runOf(
	layers: {
		account?: AccountDefaults | null;
		repository?: RepositoryDefaults | null;
		item?: RunSettings;
		sizes?: readonly HostedSizeOption[];
		/** What the account connected: where no agent or place is saved or chosen, what it pays for (`withConnectedDefault`). */
		connections?: Connections;
		/** Windlass's models where this runs: the run is held to them, as filing and launch hold it (`runFor`). */
		offered?: ModelList | null;
	},
	role: RunRole = "builder",
): ResolvedRun {
	const sizes = layers.sizes?.map(size => size.id) ?? [];
	const context = withConnectedDefault(
		{
			deployment: sizes.length ? { hostedSize: deploymentSize(sizes) } : {},
			account: layers.account ?? undefined,
			repository: layers.repository ?? undefined,
			item: layers.item,
		},
		layers.connections ?? null,
		// An item's parts run at its default, which its planner's work decides as much (server: the item's role).
		role === "part" ? "planner" : role,
	);
	// On Hosted the other agents' lists are what pays for them there, as the server's launch reads them (`placeListOf`).
	const paying = resolveRun(context, role).place === "hosted" ? layers.connections?.credentials : undefined;
	const offered = layers.offered ?? (paying ? UNREAD : null);
	return shownRun(context, role, offered && paying ? { ...offered, agents: hostedAgentLists(paying) } : offered);
}

/** The strongest source among some of the run's parts: an item's choice over a repository's over yours. */
export function sourceOf(
	run: Pick<ResolvedRun, "sources">,
	keys: readonly (keyof ResolvedRun["sources"])[],
): RunSource {
	return keys
		.map(key => run.sources[key])
		.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), "deployment");
}

export const SOURCE_WORDS: Record<RunSource, string> = {
	deployment: "the default",
	account: "your default",
	repository: "set for this repository",
	item: "chosen for this item",
};

export function placeName(place: ResolvedRun["place"], machines: readonly MachineSummary[] | null): string {
	if (place === "hosted") return "Hosted";
	if (place === "any-machine") return "Any of your machines";
	const machine = machines?.find(m => m.machineId === place.machine);
	return machine ? machineLabel(machine) : machines ? "A removed machine" : "Your machine";
}

/** The model's name; an unset one is the agent's own default. */
export function runModelName(run: Pick<ResolvedRun, "agent" | "model">, list: ModelList | null): string {
	const id = run.model ?? (usesAccountModels(run.agent) ? list?.defaultModel : null);
	if (!id) return "its default model";
	return cleanModelName(id, usesAccountModels(run.agent) ? null : (list?.models.find(m => m.id === id)?.name ?? null));
}

/** "mac · Codex · Astra · high". */
export function runWords(
	run: ResolvedRun,
	machines: readonly MachineSummary[] | null,
	list: ModelList | null,
	parts: { place?: boolean } = {},
): string {
	return [
		parts.place === false ? null : placeName(run.place, machines),
		HARNESS_NAMES[run.agent],
		runModelName(run, list),
		run.effort,
	]
		.filter(Boolean)
		.join(" · ");
}

/**
 * What pays for the run's turns, in the Connections page's words (`paidByWords`): Pay with's answer, or a login kept
 * on the machine. Windlass's own models say nothing unless nothing connected pays for the model (`windlassProblem`);
 * its `openai/…` models run on your key. Null until `inputs` are read, and for "any of your machines", where it
 * depends on the machine.
 */
export function payerWords(
	run: Pick<ResolvedRun, "agent" | "payer" | "place"> & Partial<Pick<ResolvedRun, "model">>,
	machines: readonly MachineSummary[] | null,
	inputs: ConnectionInputs | null,
): string | null {
	if (usesAccountModels(run.agent)) {
		if (windlassProblem(inputs, run.model, run.place !== "hosted")) return "nothing connected pays for it";
		return run.payer === "key" ? "your key" : null;
	}
	if (!inputs) return null;
	if (run.place === "hosted") return paidByWords(run.agent, "hosted", inputs)?.words ?? null;
	if (run.place === "any-machine") return null;
	const machine = machines?.find(m => m.machineId === (run.place as { machine: string }).machine);
	return machine ? (paidByWords(run.agent, machine, inputs)?.words ?? null) : null;
}

/**
 * Who plans a Plan-first item and who reviews it, in one line: the agent that builds, as the server resolves the
 * planner and the reviewer (resolve-run.ts). Windlass plans on the planning model; another agent plans on the model
 * it builds with, and a plan it files over MCP always comes to the person (blueprint.ts `considerCritic`).
 */
export function planningLine(planner: HarnessId, model: string): string {
	return planner === "windlass"
		? `Planning and review run on Windlass with ${model}.`
		: `${HARNESS_NAMES[planner]} plans and reviews the work too. Its plans come to you for approval.`;
}
