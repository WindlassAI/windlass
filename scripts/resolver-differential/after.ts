// The resolver the differential judges (scripts/resolver-differential.ts): the few questions the server asks of it,
// answered here by main's own functions as its call sites call them. This file is the one seam: the step that makes
// the resolver read one saved model points these answers at the new function and changes nothing else in the check.
// "Before" is not computed from this file: it is frozen data (before.json.gz).
import type { DefaultPlace, HarnessId, ModelList, PlanSubtask } from "../../server/src/contract.js";
import {
	type PlacedAt,
	type ResolvedRun,
	type RunContext,
	type RunRole,
	filedAgentSettings,
	partRunFor,
	resolveRun,
	rulesAt,
	runFor,
	runsOnMachine,
	setupContext,
	withConnectedDefault,
} from "../../server/src/factory/resolve-run.js";
import type { PayingAccount } from "../../server/src/paying.js";
import { type Connections, connectedDefault } from "../../server/src/sandbox/connected-default.js";

/** What this file answers with: "main" while it is main's resolver. Freezing "before" is refused for anything else. */
export const AFTER: string = "one saved model";

/** Every agent's models at a place (`modelsAt`), as the server reads them (`runnable`): null where none runs. */
export type Lists = (place: DefaultPlace) => Partial<Record<HarnessId, ModelList | null>>;
type Task = Pick<PlanSubtask, "agent" | "needs" | "repo" | "place">;
/** What the account connected, as the default reads it (`Connections`) and as `whatPays` reads it (`PayingAccount`). */
export type Known = { connections: Connections; account: PayingAccount };
/** A run as the launch reads it: the placed run's values and where each came from. */
export type Run = Pick<ResolvedRun, "agent" | "place" | "model" | "effort" | "sources">;

export interface Resolver {
	/**
	 * Whether the item's builder is held to the machine it goes to (user-items.ts `defaultBuilder`): on "any machine"
	 * placed for each machine in turn, and a planner's build model asked of that machine too. Main does neither.
	 */
	heldPerMachine?: true;
	/** A person's session with the agent and the place they named, either or neither (user.ts `makeSession`). */
	session(
		connections: Connections,
		named: { harness?: HarnessId; place?: DefaultPlace },
	): { harness: HarnessId; place?: { machine: string } };
	/** An item as filed: its settings with the person's choice stored, and its run at the place it resolves to (user-items.ts `makeItem`). */
	filed(
		layers: RunContext,
		known: Known,
		role: RunRole,
		choice: { model: (agent: HarnessId) => string | null; effort: string | null },
		lists: Lists,
	): { context: RunContext; run: Run };
	/** A run of settings already filed, at a kind of place (`runFor`): the builder's, the reviewer's, the critic's, setup's. */
	placed(
		context: RunContext,
		role: RunRole,
		lists: Lists,
		at: PlacedAt,
		known: Known,
		machine?: { machine: string },
	): Run;
	/** A part's or a repair's run at the place it was given (user-items.ts, `partRunFor`). */
	part(context: RunContext, task: Task, role: "part" | "repair", lists: Lists, at: PlacedAt, known: Known): Run;
	/** Repository setup's settings and the place they resolve to before anything is placed (user.ts `runRepositorySetup`). */
	setup(layers: RunContext, connections: Connections): { context: RunContext; unplaced: ResolvedRun };
}

/** The place's rules as the launch has them (user.ts `placeRules`): every agent's list there, Pay with, and what pays. */
const rules = ({ connections, account }: Known, lists: Lists, place: DefaultPlace) =>
	rulesAt(
		account,
		lists(place),
		place,
		typeof place === "object" ? connections.machines.find(m => m.machineId === place.machine) : undefined,
	);
/** The place a run of `context` is held to, of the kind it is placed for: a machine named for it comes first. */
const placeOf = (context: RunContext, role: RunRole, at: PlacedAt, machine?: { machine: string }): DefaultPlace => {
	const { place } = resolveRun(context, role);
	return at === "hosted" ? "hosted" : (machine ?? (place === "hosted" ? "any-machine" : place));
};

export const main: Resolver = {
	heldPerMachine: true,
	session: (connections, named) =>
		named.harness && named.place ? { harness: named.harness } : connectedDefault(connections, named, "session"),
	filed(layers, known, role, choice, lists) {
		const current = withConnectedDefault(layers, known.connections, role);
		const agent = resolveRun(current, role).agent;
		const item = { ...current.item, ...filedAgentSettings(current, choice.model(agent), choice.effort) };
		const context = { ...current, item };
		const { place } = resolveRun(context, role);
		const at = runsOnMachine({ place }) ? "machine" : "hosted";
		return { context, run: runFor(context, role, rules(known, lists, place), at) };
	},
	placed: (context, role, lists, at, known, machine) =>
		runFor(context, role, rules(known, lists, placeOf(context, role, at, machine)), at),
	part(context, task, role, lists, at, known) {
		const prefer = task.place?.prefer;
		const place: DefaultPlace = !prefer || prefer === "hosted" ? "hosted" : { machine: prefer };
		return partRunFor(context, task, role, rules(known, lists, place), at);
	},
	setup(layers, connections) {
		const context = setupContext(layers, connections);
		return { context, unplaced: resolveRun(context, "setup") };
	},
};

/** The resolver under test. */
export const resolver: Resolver = main;
