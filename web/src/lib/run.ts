/**
 * What will run, in words, from the server's resolver (server/src/factory/resolve-run.ts): the web app
 * never layers settings itself. It hands the resolver the layers it holds (account, repository, the
 * item's own choices) and says the result and where each part of it comes from.
 */
import {
	machineLabel,
	type AccountDefaults,
	type DefaultPlace,
	type HarnessId,
	type HostedSizeOption,
	type MachineSummary,
	type ModelList,
	type RepositoryDefaults,
} from "@contract";
import {
	deploymentSize,
	withConnectedDefault,
	resolveRun,
	rulesAt,
	shownRun,
	type At,
	type ResolvedRun,
	type RunRole,
	type RunSettings,
} from "../../../server/src/factory/resolve-run";
import { HARNESS_NAMES } from "./acp";
import { windlassProblem } from "./availability";
import { type ConnectionInputs, paidByWords } from "./connections";
import { cleanModelName } from "./models";
import { modelsAt } from "../../../server/src/factory/agent-models.js";
import { type PayingAccount, hostedCredentialsOf } from "../../../server/src/paying.js";
import { usesAccountModels } from "../../../server/src/sandbox/harnesses.js";
import type { Connections } from "../../../server/src/sandbox/connected-default.js";

export type RunSource = ResolvedRun["sources"]["place"];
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
		/** The account as `whatPays` reads it (`payingAccount`): what pays for a model in another spelling than it was saved in. */
		paying?: PayingAccount | null;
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
	// Held as the server's launch holds it (user.ts `placeRules`): the account's list, on Hosted every other agent's
	// from what pays for it, Pay with, and what pays (`whatPays`). A machine agent's own list is the machine's, not read
	// here. Without the account (`paying`) only the account's own list judges, and a model runs only as saved.
	const { offered, paying } = layers;
	if (!offered || !paying) return shownRun(context, role, offered);
	const { place } = resolveRun(context, role);
	return shownRun(context, role, placeRulesOf(paying, offered, place, layers.connections?.machines));
}

/**
 * What a run is held to at a place, as the server's launch holds it (user.ts `placeRules`): the account's list, on
 * Hosted every other agent's from what pays for it, Pay with, and what pays (`rulesAt`).
 */
export function placeRulesOf(
	paying: PayingAccount,
	offered: ModelList,
	place: DefaultPlace,
	machines: readonly MachineSummary[] | undefined,
): At {
	const credentials = hostedCredentialsOf(paying.keys, paying.plans, paying.plansAllowed);
	const lists = modelsAt({ account: offered, ...(place === "hosted" && { credentials }) }, place);
	const machine = typeof place === "object" ? machines?.find(m => m.machineId === place.machine) : undefined;
	return rulesAt(paying, lists, place, machine);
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

/**
 * Whose default the agent is where none is chosen for this run: what the account's connections pay for
 * (`connectedDefault`, the resolver's lowest layer), the default saved in Settings, or this repository's.
 */
export type AgentDefaultFrom = "connections" | "account" | "repository" | "item";

/** The agent a run resolves to with none chosen on it, and whose default that is (`agentDefaultWords`). */
export interface DefaultAgent {
	/** Null while what it is worked out from (the connections) is still read. */
	agent: HarnessId | null;
	from: AgentDefaultFrom;
}

/**
 * The default agent of a run resolved with no agent of its own (`runOf` without an item's or this layer's agent):
 * `known` false while the connections it may come from are read, so no agent is named for it yet.
 */
export function defaultAgentOf(run: Pick<ResolvedRun, "agent" | "sources">, known = true): DefaultAgent {
	const source = run.sources.agent;
	const from: AgentDefaultFrom = source === "deployment" ? "connections" : source;
	return { agent: known || from !== "connections" ? run.agent : null, from };
}

/**
 * "Automatic (Windlass)", "Your default (Claude Code)", "This repository's default (Codex)", and for a feature's
 * parts "This item's agent (…)": one wording everywhere.
 */
export function agentDefaultWords({ agent, from }: DefaultAgent): string {
	return `${agentDefaultWho(from)} (${agent ? HARNESS_NAMES[agent] : "checking…"})`;
}

/** Whose default it is, without the agent, where the agent is named beside it: "Automatic", "Your default". */
export function agentDefaultWho(from: AgentDefaultFrom): string {
	if (from === "account") return "Your default";
	if (from === "repository") return "This repository's default";
	if (from === "item") return "This item's agent";
	return "Automatic";
}

/** What the words say about where the agent comes from, for a field's note. */
export const AGENT_DEFAULT_NOTES: Record<AgentDefaultFrom, string> = {
	connections: "The agent your plans, keys and machines run",
	account: "The agent saved in Settings → Models",
	repository: "The agent saved for this repository",
	item: "The agent chosen for this item",
};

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
 * Who approves a plan another agent files: the person, unless automatic approval is on and something pays for
 * Windlass, whose plan check then approves it as it would Windlass's own (blueprint.ts `considerCritic`).
 */
export const OTHER_AGENT_PLAN_APPROVAL =
	"You approve its plans, unless automatic approval is on and something pays for Windlass: then a Windlass check may approve them.";

/**
 * Who plans a Plan-first item and who reviews it, in one line: the agent that builds, as the server resolves the
 * planner and the reviewer (resolve-run.ts). Windlass plans on the planning model; another agent plans on the model
 * it builds with, and who approves its plans is `OTHER_AGENT_PLAN_APPROVAL`.
 */
export function planningLine(planner: HarnessId, model: string): string {
	return planner === "windlass"
		? `Planning and review run on Windlass with ${model}.`
		: `${HARNESS_NAMES[planner]} plans and reviews the work too. ${OTHER_AGENT_PLAN_APPROVAL}`;
}
