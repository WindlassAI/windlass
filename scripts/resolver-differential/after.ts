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
	runFor,
	runsOnMachine,
	setupContext,
	withConnectedDefault,
} from "../../server/src/factory/resolve-run.js";
import { type Connections, connectedDefault } from "../../server/src/sandbox/connected-default.js";
import { DEFAULT_AGENT } from "../../server/src/sandbox/harnesses.js";

/** What this file answers with: "main" while it is main's resolver. Freezing "before" is refused for anything else. */
export const AFTER: string = "main";

/** Every agent's models at a place (`modelsAt`), as the server reads them (`runnable`): null where none runs. */
export type Lists = (place: DefaultPlace) => Partial<Record<HarnessId, ModelList | null>>;
type Task = Pick<PlanSubtask, "agent" | "needs" | "repo" | "place">;
/** A run as the launch reads it: the placed run's values and where each came from. */
export type Run = Pick<ResolvedRun, "agent" | "place" | "model" | "effort" | "sources">;

export interface Resolver {
	/** A person's session with the agent and the place they named, either or neither (user.ts `makeSession`). */
	session(
		connections: Connections,
		named: { harness?: HarnessId; place?: DefaultPlace },
	): { harness: HarnessId; place?: { machine: string } };
	/** An item as filed: its settings with the person's choice stored, and its run at the place it resolves to (user-items.ts `makeItem`). */
	filed(
		layers: RunContext,
		connections: Connections,
		role: RunRole,
		choice: { model: (agent: HarnessId) => string | null; effort: string | null },
		lists: Lists,
	): { context: RunContext; run: Run };
	/** A run of settings already filed, at a kind of place (`runFor`): the builder's, the reviewer's, the critic's, setup's. */
	placed(context: RunContext, role: RunRole, lists: Lists, at: PlacedAt, connections: Connections): Run;
	/** A part's or a repair's run at the place it was given (user-items.ts, `partRunFor`). */
	part(
		context: RunContext,
		task: Task,
		role: "part" | "repair",
		lists: Lists,
		at: PlacedAt,
		connections: Connections,
	): Run;
	/** Repository setup's settings and the place they resolve to before anything is placed (user.ts `runRepositorySetup`). */
	setup(layers: RunContext, connections: Connections): { context: RunContext; unplaced: ResolvedRun };
}

/** Main reads one list: Windlass's at the kind of place (signin.ts `modelsOf`). */
const windlassList = (lists: Lists, at: PlacedAt) => lists(at === "machine" ? "any-machine" : "hosted")[DEFAULT_AGENT]!;

export const main: Resolver = {
	session: (connections, named) =>
		named.harness && named.place ? { harness: named.harness } : connectedDefault(connections, named, "session"),
	filed(layers, connections, role, choice, lists) {
		const current = withConnectedDefault(layers, connections, role);
		const agent = resolveRun(current, role).agent;
		const item = { ...current.item, ...filedAgentSettings(current, choice.model(agent), choice.effort) };
		const context = { ...current, item };
		const at = runsOnMachine(resolveRun(context, role)) ? "machine" : "hosted";
		return { context, run: runFor(context, role, windlassList(lists, at), at) };
	},
	placed: (context, role, lists, at) => runFor(context, role, windlassList(lists, at), at),
	part: (context, task, role, lists, at) => partRunFor(context, task, role, windlassList(lists, at), at),
	setup(layers, connections) {
		const context = setupContext(layers, connections);
		return { context, unplaced: resolveRun(context, "setup") };
	},
};

/** The resolver under test. */
export const resolver: Resolver = main;
