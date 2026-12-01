/**
 * One decision for every run (docs/architecture.md, "Models"): `decideRun(account, layers, role, ask)` gives the agent,
 * the model spelled for it, the effort, what pays and the place, or a refusal that says what to change. Every launch
 * (session, item builder, plan parts and repairs, planner, reviewer, critic, setup) and every screen that says what runs
 * calls it. An environment build runs no agent: its agent is its own rule (user-environments.ts). Browser-safe: the web shows the same answer.
 *
 * The rules (the vault's "Run rules - decideRun"):
 * 1. Model: the nearest layer's (item > repository > account); the planning model for planner, reviewer and critic;
 *    a part's or repair's own. Nothing saved: the agent's default at the place.
 * 2. Agent: the nearest saved or chosen one; else, from the model, the first agent that runs it at the place with
 *    something paying (Windlass first); else Windlass where something pays for it, else the first connected agent.
 *    Setup never takes a saved agent. The critic runs Windlass where something pays for it, else the builder's agent.
 * 3. Spelling follows what pays (`agentModelIds`), never the other way round.
 * 4. What pays is `whatPays` alone, in Pay with's order: a plan the person connected that offers the model pays for it
 *    unless Pay with says otherwise; a key pays only where Pay with lets it, or the model is one no plan of theirs runs.
 * 5. A saved model the agent can't run there runs the default only where the default is paid the same way; a chosen one
 *    never gives way. A list not known offers nothing it doesn't name, except a machine's catalog still being read.
 * 6. The effort goes with the model it was saved beside; a chosen effort the model does not take is refused.
 */
import type {
	DefaultPlace,
	HarnessId,
	HostedSize,
	ItemPlaceDefaults,
	MachineSummary,
	PlanProvider,
	PlanSubtask,
	RunPayer,
	SandboxPlace,
} from "../contract.js";
import { ITEM_HOSTED_SIZE } from "../contract/hosted-sizes.js";
import { type PayingAccount, type PayingAsk, type Paying, whatPays } from "../paying.js";
import type { Role } from "../sandbox/availability.js";
import {
	DEFAULT_AGENT,
	agentModelIds,
	canonicalModelId,
	capabilitiesOf,
	harnessName,
	machineHarnesses,
	planProviders,
	providerOf,
	runnableModelId,
} from "../sandbox/harnesses.js";
import { type NoModels, type PlaceList, runnable } from "./agent-models.js";

export type RunRole = "builder" | "planner" | "part" | "repair" | "reviewer" | "critic" | "setup" | "session";
export type Source = "deployment" | "account" | "repository" | "item";

/** One layer of saved or chosen settings. The model is canonical (`provider/model`); nothing here says what pays. */
export interface RunSettings extends ItemPlaceDefaults {
	model?: string | null;
	effort?: string | null;
	reviewModel?: string | null;
	reviewEffort?: string | null;
	hostedSize?: HostedSize | null;
}
export interface RunContext {
	deployment?: RunSettings;
	account?: RunSettings;
	repository?: RunSettings;
	repositories?: Record<string, RunSettings>;
	item?: RunSettings;
}

export type { RunPayer };

export interface ResolvedRun {
	place: DefaultPlace;
	fallback: "wait" | "hosted";
	agent: HarnessId;
	/** As the agent spells it; null is the agent's own default. */
	model: string | null;
	effort: string | null;
	size: HostedSize;
	/** Null where payment is not judged (the demo, or an account not read). */
	payer: RunPayer | null;
	sources: Record<"place" | "fallback" | "agent" | "model" | "effort" | "size", Source>;
	/** The saved model that gave way to the agent's default, paid the same way (`gaveWayWords`). */
	gaveWay?: { model: string; effort?: string };
	/** Where this is a refusal as a view shows it (`asShown`): why it cannot run. */
	refused?: string;
}
export type ActualRun = Omit<ResolvedRun, "size"> & { size: HostedSize | number | null };
export const runAgent = (run: Pick<ResolvedRun, "agent" | "model" | "effort">) => ({
	harness: run.agent,
	model: run.model ?? undefined,
	effort: run.effort ?? undefined,
});

/** Why the run cannot be made, saying what to change, with the agent and place it was judged for. */
export interface RunRefusal {
	refused: string;
	code: RefusalCode;
	agent: HarnessId;
	place: DefaultPlace;
	model: string | null;
	sources: ResolvedRun["sources"];
}
export type RefusalCode = "nothing_pays" | "bad_model" | "bad_effort";
export type Decision = ResolvedRun | RunRefusal;
export const isRefused = (decision: Decision): decision is RunRefusal => "code" in decision;

/** A decision as a view or a part's row keeps it: a refusal is the run it was judged for, with why. */
export function asShown(decision: Decision): ResolvedRun {
	if (!isRefused(decision)) return decision;
	const { refused, agent, place, model, sources } = decision;
	return { place, fallback: "wait", agent, model, effort: null, size: ITEM_HOSTED_SIZE, payer: null, sources, refused };
}

/** What the account has, as decideRun reads it. */
export interface RunAccount {
	/** As `whatPays` reads it; null where payment is not judged (the demo, an item between inventories). */
	paying: PayingAccount | null;
	/** The account's machines as the server lists them; empty where they are not known. */
	machines: readonly MachineSummary[];
	/** Every agent's models at a place (`modelsAt`); an agent left out is not judged there. */
	models: (place: DefaultPlace) => Partial<Record<HarnessId, PlaceList | NoModels | null>>;
	/** Whether a machine has room now: machines with room are tried first for "any machine". */
	hasRoom?: (machine: MachineSummary) => boolean;
}

/** What the caller fixes: a session's named agent and place, a step's builder, a part's place and own choices. */
export interface RunAsk {
	place?: DefaultPlace;
	agent?: HarnessId;
	part?: Pick<PlanSubtask, "agent" | "needs">;
}

/** Every agent, in the order a model or a connection picks one: Windlass first. */
export const AGENT_ORDER: readonly HarnessId[] = [
	DEFAULT_AGENT,
	...Object.values(machineHarnesses).map(agent => agent.id),
];

/**
 * The launch check's refusals that are about what pays (`availability`): any other is the place itself unable to run
 * the agent (no relay, no profile, an outdated runner), which holds no other agent back (decision A holds an agent to
 * its plan only where paying is why).
 */
const PAYMENT_CODES: ReadonlySet<string> = new Set([
	"nothing_pays",
	"windlass_not_connected",
	"chatgpt_plan_off",
	"plan_stopped",
]);

const PLANNING: ReadonlySet<RunRole> = new Set(["planner", "reviewer", "critic"]);

/** The work `availability` judges for a role. */
const WORK: Record<RunRole, Role> = {
	builder: "quick",
	planner: "planner",
	part: "part",
	repair: "repair",
	reviewer: "reviewer",
	critic: "critic",
	setup: "setup",
	session: "session",
};

export const runPlace = (place: SandboxPlace): DefaultPlace =>
	place.kind === "machine" ? { machine: place.machineId } : "hosted";

export function deploymentSize(offered: readonly HostedSize[], preferred = ITEM_HOSTED_SIZE) {
	return offered.includes(preferred) ? preferred : offered[0];
}

/** The settings of a part: its own repository's, for a part of a feature over several. */
export function partContext(context: RunContext, repo?: string): RunContext {
	return repo ? { ...context, repository: context.repositories?.[repo] ?? context.repository } : context;
}

/** A chosen or saved agent and model as a layer keeps them: the model canonical (`provider/model`), from the agent's spelling. */
export function canonicalLayer({ harness, model, ...rest }: RunSettings): RunSettings {
	return { ...rest, ...(harness && { harness }), model: canonicalModelId(model, harness ?? undefined) };
}

/** The one line for a saved model that gave way: which, and what runs instead. Null where none did. */
export function gaveWayWords(run: Pick<ResolvedRun, "agent" | "model" | "gaveWay">): string | null {
	if (!run.gaveWay) return null;
	const runs = run.model ?? "its default model";
	return `${run.gaveWay.model} can't run on ${harnessName(run.agent)} here, so it runs ${runs}, paid the same way.`;
}

/** The payer of `whatPays`'s answer; null where nothing pays. */
export function payerOfPaying(paying: Paying): RunPayer | null {
	if ("pays" in paying)
		return paying.pays === "machine"
			? "machine"
			: paying.pays.plan
				? `plan ${paying.pays.provider as PlanProvider}`
				: `key ${paying.pays.provider}`;
	if ("waits" in paying) return `plan ${paying.plan}`;
	if ("asks" in paying && paying.plan) return `plan ${paying.plan}`;
	return null;
}

/** Whether a model takes an effort, as the launch judges it (`checkItemEffort`). */
function takes(list: PlaceList | null, model: string | null, effort: string, machineAgent: boolean): boolean | null {
	if (!list || list.standIn) return null;
	const id = model ?? list.defaultModel;
	const found = list.models.find(candidate => candidate.id === id);
	if (!found) return null;
	// A machine agent reports a model's efforts only once it is selected: any of its models' efforts is taken.
	if (machineAgent && found.efforts.length === 0 && id !== list.defaultModel)
		return list.models.some(m => m.efforts.includes(effort));
	if (machineAgent && list.models.every(m => m.efforts.length === 0)) return null;
	return found.efforts.includes(effort);
}

const byPreference = (room?: (m: MachineSummary) => boolean) => (a: MachineSummary, b: MachineSummary) =>
	Number(b.status === "online") - Number(a.status === "online") ||
	Number(!!room?.(b)) - Number(!!room?.(a)) ||
	a.name.localeCompare(b.name, "en") ||
	a.machineId.localeCompare(b.machineId);

/**
 * The payers Pay with lets pay for `agent` on `model` (canonical), in its order. A plan of the agent's that runs the
 * model's vendor comes first wherever the person connected it, unless Pay with says otherwise; under the default ("Plan
 * first, then key", saved or not) the key pays only where no such plan is connected or it does not offer the model: a
 * stopped or switched-off plan refuses; only "If the plan stops, let my key pay" ticked lets the key stand in (decided
 * by the owner, 2026-12-01). `paying` null: payment is not judged.
 */
export function payKindsOf(
	paying: PayingAccount | null,
	agent: HarnessId,
	model: string | null,
	/** The agent's own list of the plan's models where it keeps one (Windlass: `windlass --models`); null: not read. */
	ownList?: readonly string[] | null,
): ("plan" | "key")[] {
	const provider = model ? providerOf(model) : planProviders(agent)[0];
	const plan = planProviders(agent).find(p => p === provider);
	if (!plan) return ["key"];
	const saved = paying?.payWith.find(one => one.harness === agent && one.updatedAt !== null);
	if (saved?.payWith === "key") return ["key"];
	if (saved?.payWith === "plan") return ["plan"];
	if (saved?.payWith === "plan-then-key" && saved.keyIfStopped) return ["plan", "key"];
	const connected = paying?.plans.find(p => p.provider === plan);
	if (!connected) return paying ? ["key"] : ["plan", "key"];
	// What the plan offers the agent: an agent on the account's models by its own list of them (Windlass's, not the
	// provider's catalog), any other by the plan's checked list; families included (Claude Code's `sonnet` runs
	// `claude-sonnet-5-5`). A list not read offers all.
	const offered = capabilitiesOf(agent).models === "account" ? ownList : connected.models;
	const offers =
		!model || !offered?.length || runnableModelId(agent, model, { offered, order: ["plan"] }) !== "default";
	return offers ? ["plan"] : ["key"];
}

/**
 * What pays for a run of `ask.agent` on `ask.model` (as spelled for it; absent, its default) as decideRun holds Pay
 * with (`payKindsOf`), for a view that names the agent and place itself (the Connections page): Pay with as saved
 * where its payer is one decideRun lets pay, else the first payer decideRun lets pay, held to it (a key-only account's
 * key); else Pay with's own answer, whose refusal says why, as decideRun's does.
 */
export function heldPaying(paying: PayingAccount, ask: Omit<PayingAsk, "via">): Paying {
	const kinds = payKindsOf(paying, ask.agent, canonicalModelId(ask.model, ask.agent));
	const lets = (answer: Paying, kind?: "plan" | "key") => {
		const payer = payerOfPaying(answer);
		return !!payer && (payer === "machine" || (kind ? [kind] : kinds).some(one => payer.startsWith(one)));
	};
	const saved = whatPays(paying, ask);
	if (lets(saved)) return saved;
	let held: Paying | undefined;
	for (const via of kinds) {
		held = whatPays(paying, { ...ask, via });
		if (lets(held, via)) return held;
	}
	return "refused" in saved || !held ? saved : held;
}

export function decideRun(account: RunAccount, context: RunContext, role: RunRole, ask: RunAsk = {}): Decision {
	const layers: [Source, RunSettings][] = [
		["deployment", context.deployment ?? {}],
		["account", context.account ?? {}],
		["repository", context.repository ?? {}],
		["item", context.item ?? {}],
	];
	const own = ask.part?.agent;
	if (ask.part)
		layers.push([
			"item",
			{
				harness: own?.harness,
				model: canonicalModelId(own?.model, own?.harness),
				effort: own?.effort,
				hostedSize: ask.part.needs?.hostedSize,
			},
		]);
	const nearest = (key: keyof RunSettings) => [...layers].reverse().find(([, s]) => s[key] != null);

	const planning = PLANNING.has(role);
	const reviewed = planning ? nearest("reviewModel") : undefined;
	const modelLayer = reviewed ?? nearest("model");
	const saved = reviewed ? reviewed[1].reviewModel : modelLayer?.[1].model;
	const target = canonicalModelId(saved);
	const chosenModel = modelLayer?.[0] === "item";
	// The effort chosen for this item or part; else the one saved beside the model; else the nearest saved.
	const effortOf = (s: RunSettings) => (reviewed ? (s.reviewEffort ?? s.effort) : s.effort);
	const chosenEffort = layers
		.filter(([source]) => source === "item")
		.reduce<string | null>((found, [, s]) => effortOf(s) ?? found, null);
	const savedEffort = modelLayer ? effortOf(modelLayer[1]) : (nearest("effort")?.[1].effort ?? null);
	const effort = chosenEffort ?? savedEffort ?? null;
	// With no model saved, the effort saved alone is the nearest layer's, named as that layer's.
	const effortLayer = modelLayer ?? nearest("effort");
	const effortSource: Source = chosenEffort ? "item" : effortLayer && savedEffort ? effortLayer[0] : "deployment";

	const placeLayer = nearest("place");
	const fallbackLayer = nearest("placeFallback");
	const sizeLayer = nearest("hostedSize");
	const agentLayer = role === "setup" ? undefined : nearest("harness");
	const sources: ResolvedRun["sources"] = {
		place: ask.place ? "item" : (placeLayer?.[0] ?? "deployment"),
		fallback: fallbackLayer?.[0] ?? "deployment",
		agent: ask.agent && role !== "critic" ? "item" : (agentLayer?.[0] ?? "deployment"),
		model: modelLayer?.[0] ?? "deployment",
		effort: effortSource,
		size: sizeLayer?.[0] ?? "deployment",
	};
	const base = {
		fallback: fallbackLayer?.[1].placeFallback ?? "wait",
		size: sizeLayer?.[1].hostedSize ?? ITEM_HOSTED_SIZE,
	} as const;

	const { paying } = account;
	const work = WORK[role];
	/** What pays for `agent` on a spelled model at a place, with Pay with held to one payer (`via`). */
	const pays = (agent: HarnessId, place: DefaultPlace, model: string | null, via?: "plan" | "key") => {
		if (!paying) return null;
		const machine = typeof place === "object" ? account.machines.find(m => m.machineId === place.machine) : undefined;
		return whatPays(paying, {
			agent,
			place: place === "hosted" ? { kind: "hosted" } : { kind: "machine", ...(machine && { machine }) },
			...(model && { model }),
			role: work,
			origin: role === "session" ? "interactive" : "item",
			...(via && { via }),
		});
	};
	/**
	 * The agent's own list of the plan's models at a place: Windlass lists a plan's models by their own names beside its
	 * keys' `provider/…` ones. Null where it lists none of a plan's (a stand-in, or a list of keys only): not read.
	 */
	const ownList = (agent: HarnessId, place: DefaultPlace) => {
		const list = runnable(account.models(place)[agent]);
		const plan = list && !list.standIn ? list.models.map(m => m.id).filter(id => !id.includes("/")) : [];
		return plan.length ? plan : null;
	};
	const payKinds = (agent: HarnessId, model: string | null, place: DefaultPlace) =>
		payKindsOf(paying, agent, model, ownList(agent, place));

	type Spelled =
		| { model: string | null; payer: RunPayer | null; family?: boolean }
		| { why: string; code: RefusalCode; held?: true };
	/** Whether, under the default Pay with (saved or not, its box unticked), the agent's connected plan is the only payer for `model` (`payKinds`). */
	const heldToPlan = (agent: HarnessId, model: string | null, place: DefaultPlace) =>
		!!paying &&
		!paying.payWith.some(
			one => one.harness === agent && one.updatedAt !== null && (one.payWith !== "plan-then-key" || one.keyIfStopped),
		) &&
		paying.plans.some(p => planProviders(agent).includes(p.provider)) &&
		payKinds(agent, model, place).join() === "plan";
	/** The model as `agent` runs it at `place`, and what pays: in Pay with's order, the first spelling the place lists that something pays for. */
	const spell = (agent: HarnessId, place: DefaultPlace, model: string | null): Spelled => {
		const listed = account.models(place)[agent];
		const list = runnable(listed);
		const known = list && !list.standIn ? list : null;
		// A list not known offers nothing it does not name, except one that judges nothing yet: a machine's catalog still
		// being read (left out off Hosted; reading it ends, rule 7), a plan's list that could not be read, or its stand-in.
		const unread = listed === undefined ? place !== "hosted" : listed === null || !!list?.standIn;
		let why: string | null = null;
		let whyCode: string | undefined;
		for (const kind of payKinds(agent, model, place)) {
			let id: string | null = null;
			let family = false;
			if (model) {
				const ids = agentModelIds(agent, model, [kind]);
				if (!ids.length) continue;
				if (known) {
					const runs = runnableModelId(agent, model, { offered: known.models.map(m => m.id), order: [kind] });
					if (runs === "default") continue;
					id = runs;
					family = !ids.includes(runs);
				} else if (unread) id = ids[0]!;
				else continue;
			}
			const paid = pays(agent, place, id, kind);
			if (!paid) return { model: id, payer: null, ...(family && { family }) };
			const payer = payerOfPaying(paid);
			if (payer && (payer === "machine" || payer.startsWith(kind)))
				return { model: id, payer, ...(family && { family }) };
			if (!why && "refused" in paid) [why, whyCode] = [paid.refused, paid.code];
		}
		// Why, in Pay with's own words for the agent: the launch's sentence.
		const said = pays(agent, place, model && agentModelIds(agent, model)[0] ? agentModelIds(agent, model)[0]! : null);
		// Held to its plan only where paying is why: a place that can't run the agent at all holds no other agent back.
		const heldBy = (code: string | undefined) =>
			(code === undefined || PAYMENT_CODES.has(code)) && heldToPlan(agent, model, place)
				? ({ held: true } as const)
				: {};
		// Where the model's own vendor pays for the agent here and only the model is not offered, that is the reason.
		const listLacks =
			!!model &&
			payKinds(agent, null, place).some(kind => {
				const paid = pays(agent, place, null, kind);
				const payer = paid && payerOfPaying(paid);
				return payer === "machine" || payer === `${kind} ${providerOf(model)}`;
			});
		if (said && "refused" in said && !listLacks)
			return { why: said.refused, code: "nothing_pays", ...heldBy(said.code) };
		if (listed && "none" in listed)
			return { why: `${harnessName(agent)} has no model to run ${placeWords(place)}.`, code: "nothing_pays" };
		if (model && !agentModelIds(agent, model).length)
			return {
				why: `${harnessName(agent)} can't run ${model}. Pick a model ${harnessName(agent)} runs, or another agent.`,
				code: "bad_model",
			};
		if (why && !listLacks) return { why, code: "nothing_pays", ...heldBy(whyCode) };
		return {
			// Named as the agent names it where it has one name for it (Claude Code's `opus`), as its list there would.
			why: `${spelledOnce(agent, model) ?? "Its default model"} isn't offered to ${harnessName(agent)} ${placeWords(place)}. Pick a model it lists there.`,
			code: "bad_model",
		};
	};
	/**
	 * The agent's default at a place: an agent on the account's list runs that list's default, spelled for what pays;
	 * any other agent its own default, which it picks itself (null).
	 */
	const byDefault = (agent: HarnessId, place: DefaultPlace): Spelled => {
		if (capabilitiesOf(agent).models !== "account") return spell(agent, place, null);
		const list = runnable(account.models(place)[agent]);
		return spell(agent, place, canonicalModelId(list?.defaultModel, agent));
	};

	/** The run of `agent` at `place`, or why not. */
	const runOf = (agent: HarnessId, place: DefaultPlace, mayGiveWay: boolean): Decision => {
		const refusal = (refused: string, code: RefusalCode): RunRefusal => ({
			refused,
			code,
			agent,
			place,
			model: saved ?? null,
			sources,
		});
		const list = runnable(account.models(place)[agent]);
		let found = target ? spell(agent, place, target) : byDefault(agent, place);
		let gaveWay: ResolvedRun["gaveWay"];
		let runsEffort = effort;
		if ("why" in found) {
			if (found.held) held.add(agent);
			if (!target || chosenModel || !mayGiveWay) return refusal(found.why, found.code);
			// A saved model gives way to the default only where the default is paid as the saved model would be.
			const would = wouldPay(place);
			const instead = byDefault(agent, place);
			// Where what pays is not judged (the demo), only the list is, and the default runs.
			if (!("why" in instead) && (!paying || (would !== null && instead.payer === would))) {
				gaveWay = { model: saved! };
				found = instead;
				if (!chosenEffort) runsEffort = null;
			} else
				return refusal(
					`${found.why}${would === null ? "" : ` ${harnessName(agent)}'s default here isn't paid the way ${saved} would be, so it doesn't run in its place.`}`,
					found.code,
				);
		}
		if (found.family && !gaveWay) gaveWay = { model: saved! };
		if (runsEffort) {
			const fits = takes(list, found.model, runsEffort, agent !== DEFAULT_AGENT);
			if (fits === false) {
				if (chosenEffort)
					return refusal(
						`${found.model ?? "Its default model"} doesn't take the effort ${runsEffort}. Pick another effort or model.`,
						"bad_effort",
					);
				runsEffort = null;
			}
		}
		return {
			...base,
			place,
			agent,
			model: found.model,
			effort: runsEffort,
			payer: found.payer,
			sources: { ...sources, effort: runsEffort ? sources.effort : "deployment" },
			...(gaveWay && { gaveWay }),
		};
	};
	/** What would pay for the saved model as Pay with orders it, whether or not the place lists it. */
	const payerOfSaved = (agent: HarnessId, place: DefaultPlace, model: string): RunPayer | null => {
		for (const kind of payKinds(agent, model, place)) {
			const id = agentModelIds(agent, model, [kind])[0];
			if (!id) continue;
			const paid = pays(agent, place, id, kind);
			const payer = paid && payerOfPaying(paid);
			if (payer && (payer === "machine" || payer.startsWith(kind))) return payer;
		}
		return null;
	};

	/**
	 * What would pay for the saved model at a place: as the first agent to try that something pays for it would be
	 * paid, never as another agent would pay for it (a plan model is the plan's, whichever agent gives way).
	 */
	const paidAs = new Map<string, RunPayer | null>();
	const wouldPay = (place: DefaultPlace): RunPayer | null => {
		const key = JSON.stringify(place);
		if (!paidAs.has(key))
			paidAs.set(
				key,
				agentsAt().reduce<RunPayer | null>((found, agent) => found ?? payerOfSaved(agent, place, target!), null),
			);
		return paidAs.get(key)!;
	};

	/** The agents to try at a place, in order. */
	const agentsAt = (): readonly HarnessId[] => {
		if (role === "critic") return [DEFAULT_AGENT, ...(ask.agent && ask.agent !== DEFAULT_AGENT ? [ask.agent] : [])];
		const fixed = ask.agent ?? agentLayer?.[1].harness;
		return fixed ? [fixed] : AGENT_ORDER;
	};
	/** The places to try, in order: the one fixed or saved, else Hosted then the machines. */
	const placesToTry = (): DefaultPlace[] => {
		const fixed = ask.place ?? placeLayer?.[1].place;
		if (fixed && fixed !== "any-machine") return [fixed];
		const machines = [...account.machines]
			.filter(m => role !== "session" || m.status === "online")
			.sort(byPreference(account.hasRoom))
			.map(m => ({ machine: m.machineId }));
		if (fixed === "any-machine") return machines.length ? machines : ["any-machine"];
		return ["hosted", ...machines];
	};

	// Where the agent is not fixed, one that runs the saved model as saved comes before one whose default runs instead.
	const agents = agentsAt();
	const passes = agents.length > 1 && target && !chosenModel ? [false, true] : [true];
	// An agent whose connected plan cannot pay now, with no Pay with saved, is refused, and no other agent runs in its
	// place on another payer (decided by the owner, 2026-12-01): the person is told and chooses.
	const held = new Set<HarnessId>();
	let first: RunRefusal | undefined;
	let blocked: RunRefusal | undefined;
	/**
	 * Where no agent runs the saved model as saved, the agent is the one with no model saved would run: the first whose
	 * default something pays for here (Windlass first). Only its default may give way; no other agent is tried in its
	 * place.
	 */
	const givingWay = (place: DefaultPlace) => agents.filter(agent => !("why" in byDefault(agent, place))).slice(0, 1);
	places: for (const place of placesToTry())
		for (const mayGiveWay of passes)
			for (const agent of mayGiveWay && passes.length > 1 ? givingWay(place) : agents) {
				const decided = runOf(agent, place, mayGiveWay);
				if (!isRefused(decided)) return decided;
				// A chosen effort the model does not take is refused, not moved to another agent.
				if (decided.code === "bad_effort") return decided;
				first ??= decided;
				if (held.has(agent) && agents.length > 1) {
					blocked ??= decided;
					continue places;
				}
			}
	if (blocked) return blocked;
	// No agent the person linked runs the saved model here: say that first, then why the first agent does not.
	if (agents.length > 1 && target && first)
		return { ...first, refused: `No agent you linked runs ${saved} ${placeWords(first.place)}. ${first.refused}` };
	return first!;
}

/** The agent's one name for a canonical model; the canonical id where it has two (Windlass's plan and key) or none. */
function spelledOnce(agent: HarnessId, model: string | null): string | null {
	const ids = agentModelIds(agent, model);
	return ids.length === 1 ? ids[0]! : model;
}

function placeWords(place: DefaultPlace): string {
	return place === "hosted" ? "on Hosted" : place === "any-machine" ? "on your machines" : "on this machine";
}

/** A model a picker offers: its one id, and the run decideRun makes of it (agent, spelling, effort, payer, place). */
export interface OfferedModel {
	model: string;
	run: ResolvedRun;
}

/**
 * The models a picker lists for `role`: exactly those decideRun runs as the person's choice, each with its run.
 * Every model an agent lists at the places the run could go (the fixed or saved place, else Hosted and the machines),
 * the fixed agent's only where one is fixed, tried in the item's layer; one id once, in the lists' order.
 */
export function offeredModels(
	account: RunAccount,
	context: RunContext,
	role: RunRole,
	ask: RunAsk = {},
): OfferedModel[] {
	const saved = ask.place ?? [context.item, context.repository, context.account].find(l => l?.place)?.place;
	const places: DefaultPlace[] =
		saved && saved !== "any-machine"
			? [saved]
			: [...(saved ? [] : ["hosted" as const]), ...account.machines.map(m => ({ machine: m.machineId }))];
	const agent = ask.agent ?? (role === "setup" ? undefined : context.item?.harness);
	const ids: string[] = [];
	for (const place of places)
		for (const [id, list] of Object.entries(account.models(place)) as [HarnessId, PlaceList | NoModels | null][]) {
			if (agent && id !== agent) continue;
			for (const one of runnable(list)?.models ?? []) {
				const model = canonicalModelId(one.id, id);
				if (model && !ids.includes(model)) ids.push(model);
			}
		}
	const key = PLANNING.has(role) ? "reviewModel" : "model";
	return ids.flatMap(model => {
		const run = decideRun(account, { ...context, item: { ...context.item, [key]: model } }, role, ask);
		return isRefused(run) ? [] : [{ model, run }];
	});
}
