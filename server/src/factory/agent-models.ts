/**
 * The models every agent can run at a place, for one account (docs/architecture.md, "Models"): `modelsAt`. Each
 * agent's list is a `ModelList` in that agent's own spelling of its models, each with the efforts it takes. What pays
 * is `whatPays`'s answer (paying.ts), not this file's: a list only says whose it is (`ModelList.source`).
 */
import type { DefaultPlace, HarnessId, HarnessOptions, MachineSummary, ModelChoice, ModelList } from "../contract.js";
import { unpaidPlanModels } from "../account-models.js";
import {
	ACCOUNT_AGENTS,
	availableCatalog,
	type CheckedProvider,
	hostedCatalog,
	type HostedCredential,
	hostedProviders,
	initialHarnessModels,
	machineHarnesses,
} from "../sandbox/harnesses.js";

/**
 * An agent as a machine's runner listed it, with the catalog its digest names once that is read (null: unreadable).
 * The catalog is the only list a machine has: a summary carries none inline (runner/catalog.ts `compactReport`).
 */
export type MachineAgent = Pick<
	NonNullable<MachineSummary["harnesses"]>[number],
	"id" | "keyRelay" | "machineProviders" | "platformKeys" | "optionsDigest"
> & { catalog?: HarnessOptions | null };

/** What the lists are made from. Each part is read by whoever has it; a part left out lists nothing. */
export interface ModelSources {
	/**
	 * The account's models where its ChatGPT plan pays: the plan's, then its keys' (`windlassModels`). Null where it
	 * could not be read.
	 */
	account?: ModelList | null;
	/** The ChatGPT plan as a turn finds it. Absent (the demo): the account's list holds at every place. */
	chatgpt?: {
		plansAllowed: boolean;
		signedIn: boolean;
		stopped: boolean;
		/** The saved Pay with choice where it narrows what pays (pay-with.ts `narrowingChoice`). Absent: it does not. */
		narrowed?: "plan" | "key" | null;
	};
	/** Every saved key with its check, which the account's list is made from. */
	keys?: readonly CheckedProvider[];
	/** What a hosted turn can pay with (`hostedCredentialsOf`): the keys whose check passed and the connected plans. */
	credentials?: readonly HostedCredential[];
	/** Each machine's agents, by machine id. */
	machines?: Readonly<Record<string, readonly MachineAgent[]>>;
}

/**
 * No model of the agent runs at the place, and why: nothing the account connected pays for it there (`unpaid`, which
 * the launch refuses), or the machine's runner does not offer the agent (`not-offered`).
 */
export interface NoModels {
	readonly none: "unpaid" | "not-offered";
}

/**
 * One place's lists by agent. Left out: no list is known yet (its source is not read, a machine's catalog is not read
 * or could not be, or the place is "any-machine" for an agent whose list belongs to a machine). `NoModels`: known, and
 * none runs. A `ModelList`: known; null for the account's list that could not be read.
 */
export type PlaceModels = Partial<Record<HarnessId, ModelList | NoModels | null>>;

/** The list an agent runs at a place; null where none runs or none is known yet. */
export const runnable = (models: ModelList | NoModels | null | undefined): ModelList | null =>
	!models || "none" in models ? null : models;

/**
 * The models each agent can run at `place`:
 * - an agent on the account's models (`ACCOUNT_AGENTS`): the account's list, or its keys' models alone where the
 *   ChatGPT plan does not pay there (`unpaidPlanModels`). It is the same on every machine;
 * - any other agent on Hosted: what the keys and plans that can pay for it offer (`hostedCatalog`), its default alone
 *   where they list no model; none where nothing pays for it;
 * - any other agent on a machine: the catalog its digest names, held to the providers the owner has there
 *   (`availableCatalog`), its default alone where it names none; left out while that catalog is not read. These are
 *   the lists the launch holds a model to (user.ts `makeSession`).
 * On "any-machine" only the first kind is listed: the others' lists belong to a machine, so they are asked for each
 * candidate machine once placement names them.
 */
export function modelsAt(sources: ModelSources, place: DefaultPlace): PlaceModels {
	const lists: PlaceModels = {};
	if (sources.account !== undefined) {
		const plan = sources.chatgpt;
		const keysOnly =
			plan &&
			unpaidPlanModels(
				plan.plansAllowed,
				place !== "hosted",
				sources.keys ?? [],
				plan.stopped,
				plan.signedIn,
				plan.narrowed,
			);
		for (const agent of ACCOUNT_AGENTS) lists[agent] = keysOnly || sources.account;
	}
	if (place === "hosted") {
		const credentials = sources.credentials;
		if (!credentials) return lists;
		for (const { id } of Object.values(machineHarnesses))
			lists[id] = hostedProviders(id, credentials).length
				? initialHarnessModels(hostedCatalog(id, credentials))
				: { none: "unpaid" };
	} else if (place !== "any-machine") {
		const agents = sources.machines?.[place.machine];
		if (!agents) return lists;
		for (const { id } of Object.values(machineHarnesses)) {
			const agent = agents.find(one => one.id === id);
			if (!agent) lists[id] = { none: "not-offered" };
			else if (!agent.optionsDigest || agent.catalog)
				lists[id] = initialHarnessModels(availableCatalog(agent.catalog ?? undefined, agent));
		}
	}
	return lists;
}

/**
 * What the run rule reads of one of these lists (resolve-run.ts): each model's id and efforts, the default, and whether
 * it is a stand-in (`standInModels`), which knows nothing of the account and so judges nothing. A `ModelList` is one.
 */
export type PlaceList = Pick<ModelList, "defaultModel" | "standIn"> & {
	readonly models: readonly Readonly<Pick<ModelChoice, "id" | "efforts">>[];
};

/** A list as an item keeps it: only what the rule reads. */
export function placeListOf({ defaultModel, standIn, models }: ModelList): PlaceList {
	return { defaultModel, ...(standIn && { standIn }), models: models.map(({ id, efforts }) => ({ id, efforts })) };
}
