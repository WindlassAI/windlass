// What happens to a case (scripts/resolver-differential.ts): the resolver's run, then the launch as the server's call
// sites judge it, each with its own function and the inputs that call site passes. An outcome is "launched as this
// agent, on this model and effort, paid by this", "waits" (a saved default whose machine cannot take it yet) or
// "refused" with the code of the step that refused. The launch's functions are the tree's own: only the resolver
// (after.ts) is swapped by the step this check guards.
import { ModelProblem, checkItemEffort, chosenModel } from "../../server/src/account-models.js";
import type { DefaultPlace, HarnessId, MachineSummary, PlanSubtask, TurnOrigin } from "../../server/src/contract.js";
import { modelsAt, runnable } from "../../server/src/factory/agent-models.js";
import { checkRunPlace } from "../../server/src/factory/default-place.js";
import { type AgentModels, choosePlacement } from "../../server/src/factory/placement.js";
import { type PlacedAt, type RunContext, partRun, startedOn } from "../../server/src/factory/resolve-run.js";
import { plannerMachines } from "../../server/src/machines/details.js";
import { criticAllowed } from "../../server/src/factory/review.js";
import { whatPays } from "../../server/src/paying.js";
import {
	type Role,
	availability,
	credentialsOf,
	criticUnpaid,
	hostedPays,
	windlassCredentials,
	windlassLaunchProblem,
} from "../../server/src/sandbox/availability.js";
import { DEFAULT_AGENT, machineHarness, usesAccountModels } from "../../server/src/sandbox/harnesses.js";
import type { Lists, Resolver, Run } from "./after.js";
import { type Case, MACHINE_ID, NOW } from "./space.js";

export interface Outcome {
	state: "launched" | "waits" | "refused";
	/** The step's code where it did not launch: an availability code, a launch refusal's, or one of this file's own. */
	code: string | null;
	agent: HarnessId | null;
	place: PlacedAt | null;
	/** The model as the resolver gave it to the agent; null is the agent's default. */
	model: string | null;
	/** The model the turn runs: `model`, else the default of the agent's list at the place. */
	runs: string | null;
	effort: string | null;
	/** What pays, as `whatPays` says it: "plan openai", "key anthropic", "machine", "waits plan openai", "asks", "nothing". */
	payer: string;
	/** What of the run the person chose (for this item, part or session), which is judged, never replaced. */
	chosen: "" | "model" | "effort" | "model+effort";
	/** Where it ended: at the role's own run ("step"), or before it, at the item's builder, which the step needs first. */
	stage: "step" | "builder";
}

export const encode = (o: Outcome): string =>
	[
		o.state,
		o.code ?? "",
		o.agent ?? "",
		o.place ?? "",
		o.model ?? "",
		o.runs ?? "",
		o.effort ?? "",
		o.payer,
		o.chosen,
		o.stage,
	].join("|");
export function decode(text: string): Outcome {
	const [state, code, agent, place, model, runs, effort, payer, chosen, stage] = text.split("|") as string[];
	const or = <T extends string>(value: string | undefined) => (value ? (value as T) : null);
	return {
		state: state as Outcome["state"],
		code: or(code),
		agent: or<HarnessId>(agent),
		place: or<PlacedAt>(place),
		model: or(model),
		runs: or(runs),
		effort: or(effort),
		payer: payer ?? "nothing",
		chosen: (chosen ?? "") as Outcome["chosen"],
		stage: stage === "builder" ? "builder" : "step",
	};
}

type Where = { kind: "hosted" } | { kind: "machine"; machineId: string };
const choseIt = (run?: Run): Outcome["chosen"] =>
	[run?.sources.model === "item" && "model", run?.sources.effort === "item" && "effort"]
		.filter(Boolean)
		.join("+") as Outcome["chosen"];
const none = (state: Outcome["state"], code: string, run?: Run, place?: PlacedAt): Outcome => ({
	state,
	code,
	agent: run?.agent ?? null,
	place: place ?? null,
	model: run?.model ?? null,
	runs: null,
	effort: run?.effort ?? null,
	payer: "nothing",
	chosen: choseIt(run),
	stage: "step",
});

/** What pays for the turn, in a few words (`whatPays`). */
function payerOf(
	one: Case,
	agent: HarnessId,
	machine: MachineSummary | undefined,
	model: string | undefined,
	role: Role,
	origin: TurnOrigin,
) {
	const paying = whatPays(one.account, {
		agent,
		place: machine ? { kind: "machine", machine } : { kind: "hosted" },
		...(model !== undefined && { model }),
		role,
		origin,
		at: NOW,
	});
	if ("pays" in paying)
		return paying.pays === "machine" ? "machine" : `${paying.pays.plan ? "plan" : "key"} ${paying.pays.provider}`;
	if ("waits" in paying) return `waits plan ${paying.plan}`;
	if ("asks" in paying) return "asks";
	return `nothing (${paying.at}: ${paying.cause})`;
}

/** The agent's list at a place, as `launch` reads it; the machine is the case's own. */
const listAt = (one: Case, agent: HarnessId, place: PlacedAt) =>
	runnable(modelsAt(one.sources, place === "machine" ? { machine: MACHINE_ID } : "hosted")[agent]);

/** Whether the agent's list at a place has `model` as it is spelled. */
export const listedAt = (one: Case, agent: HarnessId, place: PlacedAt, model: string): boolean =>
	!!listAt(one, agent, place)?.models.some(m => m.id === model);

/** What pays for an agent on `model` at a place (null: its default), as `launch` says it. */
export function payerAt(one: Case, agent: HarnessId, place: PlacedAt, role: Role, model: string | null): string {
	const machine = place === "machine" ? one.machines.find(m => m.machineId === MACHINE_ID) : undefined;
	const asked = model ?? (usesAccountModels(agent) ? listAt(one, agent, place)?.defaultModel : undefined);
	return payerOf(one, agent, machine, asked ?? undefined, role, role === "session" ? "interactive" : "item");
}

/**
 * The session's launch for a run at a place (user.ts `makeSession`): whether the agent can do the work there
 * (`availability`), then Windlass's payer, model and effort (`windlassLaunchProblem`) or another agent's model against
 * its own list (`chosenModel`), its payer for that model (`hostedPays`) and its effort (`checkItemEffort`); then what
 * pays (`whatPays`).
 */
function launch(one: Case, run: Run, where: Where, role: Role, origin: TurnOrigin): Outcome {
	const { agent } = run;
	const at: PlacedAt = where.kind;
	const machine = where.kind === "machine" ? one.machines.find(m => m.machineId === where.machineId) : undefined;
	if (where.kind === "machine" && !machine) return none("refused", "no_machine", run, at);
	const refused = (code: string): Outcome => none("refused", code, run, at);
	const account = usesAccountModels(agent);
	const { connections } = one;
	const hosted =
		where.kind === "hosted" ? connections.credentials : connections.credentials.filter(c => c.plan && c.stopped);
	const credentials = account
		? windlassCredentials(connections, at === "machine", true)
		: credentialsOf(hosted, connections.payWith);
	const verdict = availability({
		agent,
		role,
		place: machine ? { kind: "machine", machine } : { kind: "hosted", profile: connections.hosted },
		credentials,
		repo: false,
	});
	if (!verdict.ok) return refused(verdict.code);
	const listed = modelsAt(one.sources, machine ? { machine: machine.machineId } : "hosted")[agent];
	if (listed && "none" in listed) return refused(`no_model_${listed.none}`);
	const list = runnable(listed);
	if (!list) return refused("model_list_unread");
	let runs: string;
	if (account) {
		const problem = windlassLaunchProblem(credentials, list, run);
		if (problem) return refused(problem.code);
		runs = run.model ?? list.defaultModel;
	} else {
		try {
			runs = chosenModel(list, run.model ?? undefined);
			const acp = machineHarness(agent);
			if (
				at === "hosted" &&
				acp &&
				!hostedPays(acp.id, runs, credentialsOf(connections.credentials, connections.payWith))
			)
				return refused("harness_signed_out");
			if (run.effort != null && role !== "session") checkItemEffort(list, runs, run.effort, true);
		} catch (error) {
			if (!(error instanceof ModelProblem)) throw error;
			return refused(error.code);
		}
	}
	const payer = payerOf(one, agent, machine, account ? runs : (run.model ?? undefined), role, origin);
	return {
		state: "launched",
		code: null,
		agent,
		place: at,
		model: run.model,
		runs,
		effort: run.effort,
		payer,
		chosen: choseIt(run),
		stage: "step",
	};
}

/**
 * An item's builder at filing (user-items.ts `defaultBuilder`): where it goes (`checkRunPlace`, with the machine's
 * lists read as it reads them), a refusal thrown only for what the person chose, a wait for a saved default.
 */
function destinationOf(one: Case, run: Run): { where: Where } | Outcome {
	let models: AgentModels | undefined;
	if (run.place !== "hosted" && !usesAccountModels(run.agent) && (run.model || run.effort)) {
		const list = runnable(modelsAt(one.sources, { machine: MACHINE_ID })[run.agent]);
		models = { machines: list ? { [MACHINE_ID]: { [run.agent]: list } } : {} };
	}
	const placed = (given: Run) => checkRunPlace(given as Parameters<typeof checkRunPlace>[0], one.machines, models);
	const destination = placed(run);
	const chosen = [run.sources.place, run.sources.agent, run.sources.model, run.sources.effort].includes("item");
	const refusal = chosen ? destination.refusal : undefined;
	if (refusal || destination.wait) {
		// Why, by asking again without the model, then without the effort: a machine that takes the run then was
		// refusing that, whatever code its sentence carried (a model of a catalog is refused as `bad_input`).
		const cured = (without: Partial<Run>) => {
			const again = placed({ ...run, ...without });
			return !again.wait && !(chosen && again.refusal);
		};
		const cause = cured({ model: null })
			? "bad_model"
			: cured({ effort: null })
				? "bad_effort"
				: cured({ model: null, effort: null })
					? "bad_model"
					: (refusal?.code ?? destination.refusal?.code ?? "place");
		return none(refusal ? "refused" : "waits", cause, run, destination.place.kind);
	}
	return {
		where:
			destination.place.kind === "hosted"
				? { kind: "hosted" }
				: { kind: "machine", machineId: destination.place.machineId },
	};
}

/** The case's outcome under `resolver`, by the path the server takes for its role; `upTo` its item's builder's. */
export function outcomeOf(one: Case, resolver: Resolver, upTo?: "builder"): Outcome {
	const lists: Lists = (place: DefaultPlace) =>
		Object.fromEntries(Object.entries(modelsAt(one.sources, place)).map(([agent, list]) => [agent, runnable(list)]));
	const { role, chosen } = one;
	const named = one.place === "hosted" || (one.place && typeof one.place === "object") ? one.place : undefined;

	if (role === "session") {
		// A person's session takes what they named and nothing saved: the web sends the model it shows (user.ts `makeSession`).
		const found = resolver.session(one.connections, {
			...(chosen.agent && { harness: chosen.agent }),
			...(named && { place: named }),
		});
		const place: DefaultPlace = named ?? (found.place ? { machine: found.place.machine } : "hosted");
		const sources = { agent: "item", place: "item", model: "item", effort: "item" } as Run["sources"];
		const run: Run = { agent: found.harness, place, model: chosen.model(found.harness), effort: null, sources };
		return launch(
			one,
			run,
			place === "hosted" ? { kind: "hosted" } : { kind: "machine", machineId: MACHINE_ID },
			"session",
			"interactive",
		);
	}

	if (role === "setup") {
		// Repository setup (user.ts `runRepositorySetup`): never a saved or chosen agent; a place that cannot take it is refused.
		const { context, unplaced } = resolver.setup(one.layers, one.connections);
		const destination = checkRunPlace(unplaced, one.machines);
		if (destination.wait) return none("refused", "place_unavailable", unplaced, destination.place.kind);
		const at = destination.place.kind;
		const run = resolver.placed(context, "setup", lists, at, one);
		if (destination.place.kind === "hosted") {
			const verdict = availability({
				agent: run.agent,
				role: "setup",
				place: { kind: "hosted", profile: one.connections.hosted },
				credentials: credentialsOf(one.connections.credentials),
			});
			if (!verdict.ok) return none("refused", verdict.code, run, at);
		}
		const where: Where =
			destination.place.kind === "hosted"
				? { kind: "hosted" }
				: { kind: "machine", machineId: destination.place.machineId };
		return launch(one, run, where, "session", "interactive");
	}

	// A step of an item. A part, a repair and the critic belong to a Plan-first item, the reviewer to a Quick one; the
	// person's choice is the item's for the builder, the planner and the reviewer, and the part's own for a part.
	const planFirst = role === "planner" || role === "part" || role === "repair" || role === "critic";
	const ownPart = role === "part" || role === "repair";
	const layers: RunContext = {
		...one.layers,
		item: ownPart || !chosen.agent ? {} : { harness: chosen.agent },
	};
	const choice = ownPart ? { model: () => null, effort: null } : { model: chosen.model, effort: chosen.effort };
	const first = resolver.filed(layers, one, planFirst ? "planner" : "builder", choice, lists);
	// Where the server holds the builder to its machine (`heldPerMachine`), on "any machine" the run is placed for each
	// machine in turn, held to that machine's own lists, and the first
	// machine that takes it is the one it is for (user-items.ts `defaultBuilder`).
	let placed = first.run;
	if (resolver.heldPerMachine && placed.place === "any-machine")
		for (const { machineId: machine } of one.machines) {
			const there = resolver.placed(first.context, planFirst ? "planner" : "builder", lists, "machine", one, {
				machine,
			});
			const at = { ...there, place: { machine } } as Parameters<typeof checkRunPlace>[0];
			if (checkRunPlace(at, one.machines).wait) continue;
			placed = there;
			break;
		}
	const filed = { ...first, run: placed };
	const destination = destinationOf(one, filed.run);
	// A step of an item that has no builder ends there, at the builder.
	if ("state" in destination) return role === "quick" ? destination : { ...destination, stage: "builder" };
	const { where } = destination;
	if (role === "quick") return launch(one, filed.run, where, "quick", "item");
	// Every other step needs the item's own session first, which is its builder's, on the build model (user-items.ts
	// `defaultBuilder`): a builder the launch refuses leaves no item for the step.
	// A run made once the item has its place is held to that place: the machine it is on, where it is on one.
	const machine = where.kind === "machine" ? { machine: where.machineId } : undefined;
	const builder = planFirst ? resolver.placed(filed.context, "builder", lists, where.kind, one, machine) : filed.run;
	// Where its planner runs another model than it builds with, the place is asked about the build model too.
	if (resolver.heldPerMachine && planFirst && where.kind === "machine") {
		const builds = destinationOf(one, { ...builder, place: { machine: where.machineId } });
		if ("state" in builds) return { ...builds, stage: "builder" };
	}
	const built = launch(one, builder, where, "quick", "item");
	if (built.state !== "launched" || upTo) return { ...built, stage: "builder" };
	if (role === "planner") return launch(one, filed.run, where, "planner", "item");

	// The steps made once the builder's session exists: its agent and place are the item's from then on (`startedOn`).
	const started = startedOn(filed.context, { place: where, harness: builder.agent });
	if (role === "reviewer")
		return launch(
			one,
			resolver.placed(started, "reviewer", lists, where.kind, one, machine),
			where,
			"reviewer",
			"item",
		);
	if (role === "critic") {
		// The plan's second check runs hosted, and only where Windlass is paid for there (user.ts `internalCriticProblem`).
		if (!criticAllowed(where)) return none("refused", "critic_on_machine", undefined, where.kind);
		const run = resolver.placed(started, "critic", lists, "hosted", one);
		const list = lists("hosted")[run.agent];
		const paying = windlassCredentials(one.connections, false, true);
		if (list && criticUnpaid(paying, list, run.model)) return none("refused", "critic_unpaid", run, "hosted");
		return launch(one, run, { kind: "hosted" }, "critic", "item");
	}
	// A part or a repair at the item's place, with its own agent, model and effort where the plan names them.
	const agent: PlanSubtask["agent"] = chosen.agent
		? {
				harness: chosen.agent,
				...(chosen.model(chosen.agent) && { model: chosen.model(chosen.agent)! }),
				...(chosen.effort && { effort: chosen.effort }),
			}
		: undefined;
	const prefer = where.kind === "hosted" ? "hosted" : where.machineId;
	const task = { ...(agent && { agent }), place: { prefer, reason: "" } };
	const run = resolver.part(started, task, role, lists, where.kind, one);
	// The queue places it before its session is made (placement.ts `choosePlacement`), from the feature's settings and
	// what the account has at the place: a part it does not place waits, or is refused there.
	const hosted = modelsAt(one.sources, "hosted");
	const there = modelsAt(one.sources, { machine: MACHINE_ID });
	// A machine agent's list where it has one to run (`runnable`), as user-machines.ts `machineModelLists` gives it.
	const others = Object.fromEntries(
		Object.entries(there).flatMap(([id, list]) => (machineHarness(id) && runnable(list) ? [[id, runnable(list)]] : [])),
	);
	const placing = choosePlacement(
		{
			key: "part",
			title: "",
			brief: "",
			acceptance: [],
			dependsOn: [],
			owns: [],
			budget: {} as PlanSubtask["budget"],
			...(agent && { agent }),
			resolved: partRun(started, { ...(agent && { agent }) }, role),
		},
		{ preferred: where, alternatives: [] },
		{
			defaults: started,
			machines: plannerMachines(one.machines),
			hosted: one.connections.hosted,
			hostedCredentials: one.connections.credentials,
			connections: one.connections,
			paying: one.account,
			machinesOffered: true,
			models: {
				windlass: runnable(there[DEFAULT_AGENT]),
				windlassHosted: runnable(hosted[DEFAULT_AGENT]),
				machines: { [MACHINE_ID]: others as NonNullable<AgentModels["machines"]>[string] },
			},
		},
		[],
		NOW,
	);
	if (!("decision" in placing)) return none("wait" in placing ? "waits" : "refused", "not_placed", run, where.kind);
	return launch(one, run, where, role, "item");
}
