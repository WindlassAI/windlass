/**
 * What will run, in words, from the server's one decision (server/src/factory/decide-run.ts): the web app never
 * layers settings or judges models itself. It hands decideRun what it read of the account (`runAccountFrom`) and the
 * layers it holds (account, repository, the item's own choices), and says the answer and where each part comes from.
 */
import {
	machineLabel,
	PLAN_NAMES,
	PROVIDER_NAMES,
	type AccountDefaults,
	type HarnessId,
	type HostedSizeOption,
	type MachineSummary,
	type ModelList,
	type RepositoryDefaults,
	type RunPayer,
} from "@contract";
import {
	AGENT_ORDER,
	asShown,
	decideRun,
	deploymentSize,
	isRefused,
	offeredModels,
	type OfferedModel,
	type ResolvedRun,
	type RunAccount,
	type RunAsk,
	type RunContext,
	type RunRole,
	type RunSettings,
} from "../../../server/src/factory/decide-run";
import { modelsAt, runnable, type ModelSources } from "../../../server/src/factory/agent-models.js";
import { hasRoom } from "../../../server/src/factory/default-place";
import { capabilitiesOf } from "../../../server/src/sandbox/harnesses.js";
import type { ListedProfile } from "../../../server/src/sandbox/availability.js";
import { HARNESS_NAMES } from "./acp";
import { accountSources } from "./availability";
import { type ConnectionInputs, hostedCredentialsFrom } from "./connections";
import { payingAccount } from "./connections-page";
import { cleanModelName } from "./models";
import type { Catalogs } from "./subtask-agents";

export type RunSource = ResolvedRun["sources"]["place"];
const ORDER: RunSource[] = ["deployment", "account", "repository", "item"];

/** What a page read of the account, which decideRun reads (`runAccountFrom`). */
export interface RunRead {
	/** The account's own models (`useModels`); null where they could not be read. */
	list: ModelList | null;
	/** The connections with the Pay with choices (`usePayerInputs`). */
	inputs: ConnectionInputs;
	machines: readonly MachineSummary[];
	/** The machines' catalogs as the page read them: an agent whose catalog is not read is not judged there. */
	catalogs?: Catalogs;
	/**
	 * The deployment's hosted profile (its info's `profile`), as the server's account carries it: Hosted's launch check
	 * (a relay, a profile) is judged only where it is given. Absent while the info is read.
	 */
	hostedProfile?: ListedProfile | null;
}

/**
 * The account as decideRun reads it, from what the page read, as the server's `runAccount` builds it: what pays
 * (`payingAccount`, with the deployment's hosted profile; none for the demo, which judges nothing), every agent's
 * models at each place (`modelsAt`) and the machines.
 */
export function runAccountFrom({ list, inputs, machines, catalogs = {}, hostedProfile }: RunRead): RunAccount {
	const sources: ModelSources = {
		...accountSources(list, inputs),
		credentials: hostedCredentialsFrom(inputs),
		payWith: inputs.payWith,
		machines: Object.fromEntries(
			machines.map(m => [
				m.machineId,
				(m.harnesses ?? []).map(entry => ({ ...entry, catalog: catalogs[m.machineId]?.[entry.id] })),
			]),
		),
	};
	return {
		paying: inputs.canConnectChatgpt
			? { ...payingAccount(inputs), ...(hostedProfile !== undefined && { hostedProfile }) }
			: null,
		machines,
		hasRoom,
		models: place => modelsAt(sources, place),
	};
}

/** The layers a page holds, as decideRun reads them: the deployment's hosted size under the saved ones. */
export function runContext(layers: {
	account?: AccountDefaults | null;
	repository?: RepositoryDefaults | null;
	item?: RunSettings;
	sizes?: readonly HostedSizeOption[];
}): RunContext {
	const sizes = layers.sizes?.map(size => size.id) ?? [];
	return {
		deployment: sizes.length ? { hostedSize: deploymentSize(sizes) } : {},
		account: layers.account ?? undefined,
		repository: layers.repository ?? undefined,
		item: layers.item,
	};
}

/** decideRun's answer as a view shows it: a refusal is the run it was judged for, with why (`refused`). */
export const shownRun = (account: RunAccount, context: RunContext, role: RunRole = "builder", ask: RunAsk = {}) =>
	asShown(decideRun(account, context, role, ask));

/** Whether decideRun refuses the run for its model (rule 5, no substitution): another pick in the model picker answers it. */
export const refusedForModel = (run: Pick<ResolvedRun, "refused" | "refusedCode">) =>
	!!run.refused && run.refusedCode === "bad_model";

const PLANNING: readonly RunRole[] = ["planner", "reviewer", "critic"];

/** The layer key a role's model is chosen in: the planning model for planner, reviewer and critic. */
export const modelKey = (role: RunRole) => (PLANNING.includes(role) ? "reviewModel" : "model");

/** The models a picker lists (`offeredModels`), with the run each makes. */
export { offeredModels, type OfferedModel };

/** The agents decideRun runs `model` on (null: the layers' model) as the item's choice, in its order. */
export function agentsFor(
	account: RunAccount,
	context: RunContext,
	role: RunRole,
	ask: RunAsk = {},
	model?: string | null,
): HarnessId[] {
	return AGENT_ORDER.filter(agent => {
		const item = { ...context.item, harness: agent, ...(model && { [modelKey(role)]: model }) };
		return !isRefused(decideRun(account, { ...context, item }, role, ask));
	});
}

/** The efforts the run's model takes, as its agent lists them where it runs. */
export function runEfforts(account: RunAccount, run: Pick<ResolvedRun, "agent" | "model" | "place">): string[] {
	const list = runnable(account.models(run.place)[run.agent]);
	const id = run.model ?? list?.defaultModel;
	return list?.models.find(model => model.id === id)?.efforts ?? [];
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
 * The agent with none chosen on this layer, as an agent picker's first row says it: "Automatic (Claude Code)". A run
 * decideRun refuses names no agent: just "Automatic".
 */
export const automaticWords = (run: Pick<ResolvedRun, "agent" | "refused"> | null | undefined) =>
	run && !run.refused ? `Automatic (${HARNESS_NAMES[run.agent]})` : "Automatic";

/** An agent picker's choices: the agent decideRun picks with none chosen here, then those it accepts. */
export const agentOptions = (automatic: Pick<ResolvedRun, "agent" | "refused">, agents: readonly HarnessId[]) => [
	{ value: "" as const, label: automaticWords(automatic) },
	...agents.map(agent => ({ value: agent, label: HARNESS_NAMES[agent] })),
];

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

/** The model's name as the agent spells it; an unset one is the agent's own default. */
export function runModelName(run: Pick<ResolvedRun, "model">, list?: ModelList | null): string {
	if (!run.model) return "its default model";
	return cleanModelName(run.model, list?.models.find(m => m.id === run.model)?.name ?? null);
}

/** "mac · Codex · Astra · high". */
export function runWords(
	run: ResolvedRun,
	machines: readonly MachineSummary[] | null,
	parts: { place?: boolean } = {},
): string {
	return [
		parts.place === false ? null : placeName(run.place, machines),
		HARNESS_NAMES[run.agent],
		runModelName(run),
		run.effort,
	]
		.filter(Boolean)
		.join(" · ");
}

/** What pays for the run, as decideRun decided it: "your ChatGPT plan", "your Anthropic key". Null where not judged. */
export function payerWords(payer: RunPayer | null | undefined): string | null {
	if (!payer) return null;
	if (payer === "machine") return "its own sign-in there";
	const [kind, provider] = payer.split(" ") as ["plan" | "key", keyof typeof PROVIDER_NAMES];
	if (kind === "plan") return `your ${PLAN_NAMES[provider as keyof typeof PLAN_NAMES]}`;
	return `your ${PROVIDER_NAMES[provider]} key`;
}

/**
 * Who approves a plan another agent files, with automatic approval on: Windlass's plan check where something pays for
 * it, else the agent's own, where its record gives it a verdict channel the sandbox can't fake (`planVerdict`);
 * otherwise the person.
 */
export function otherAgentPlanApproval(agent: HarnessId): string {
	return capabilitiesOf(agent).planVerdict
		? "With automatic approval on, Windlass checks its plans where something pays for Windlass, and it checks them itself where nothing does."
		: "You approve its plans. With automatic approval on, only Windlass's plan check can approve one, where something pays for Windlass.";
}

/**
 * Who plans a Plan-first item and who reviews it, in one line, from decideRun's planner: Windlass plans on the
 * planning model; another agent plans on the model it builds with.
 */
export function planningLine(planner: HarnessId, model: string): string {
	return capabilitiesOf(planner).models === "account"
		? `Planning and review run on Windlass with ${model}.`
		: `${HARNESS_NAMES[planner]} plans and reviews the work too. ${otherAgentPlanApproval(planner)}`;
}
