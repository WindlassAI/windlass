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
	initialHarnessModels,
	machineHarnesses,
} from "../sandbox/harnesses.js";

/** An agent as a machine's runner listed it, with the catalog its digest names once that is read (null: unreadable). */
export type MachineAgent = Pick<
	NonNullable<MachineSummary["harnesses"]>[number],
	"id" | "keyRelay" | "machineProviders" | "platformKeys" | "options" | "optionsDigest"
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

/** One place's lists by agent. An agent left out has no list known there; null is a list that could not be read. */
export type PlaceModels = Partial<Record<HarnessId, ModelList | null>>;

/**
 * The models each agent can run at `place`:
 * - an agent on the account's models (`ACCOUNT_AGENTS`): the account's list, or its keys' models alone where the
 *   ChatGPT plan does not pay there (`unpaidPlanModels`). It is the same on every machine;
 * - any other agent on Hosted: what the keys and plans that can pay for it offer (`hostedCatalog`), its default alone
 *   where none does;
 * - any other agent on a machine: what its runner reported, held to the providers the owner has there
 *   (`availableCatalog`); left out while a catalog named by digest is not read.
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
		if (!sources.credentials) return lists;
		for (const { id } of Object.values(machineHarnesses))
			lists[id] = initialHarnessModels(hostedCatalog(id, sources.credentials));
	} else if (place !== "any-machine") {
		for (const agent of sources.machines?.[place.machine] ?? []) {
			const options = agent.optionsDigest ? (agent.catalog ?? null) : agent.options;
			if (options !== null) lists[agent.id] = initialHarnessModels(availableCatalog(options, agent));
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
