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
 *    Setup never takes a saved agent. The critic runs Windlass where something pays for it, else the builder's agent
 *    where its record gives it a verdict channel (`planVerdict`; availability refuses the critic role otherwise).
 * 3. Spelling follows what pays (`agentModelIds`), never the other way round.
 * 4. What pays is `whatPays` alone, in Pay with's order: a plan the person connected that offers the model pays for it
 *    unless Pay with says otherwise; a key pays only where Pay with lets it, or the model is one no plan of theirs runs.
 * 5. No substitution: a saved or chosen model the agent can't run there is refused, saying to pick another; nothing
 *    saved runs the agent's default. 5b: an agent chosen on a nearer layer than the model (a session naming Claude Code
 *    over an account's GPT model) runs its own default instead, dropping the effort saved with that model; so does one
 *    that nothing it may use pays for that model, where its default is paid. A list not known offers nothing it doesn't name, except a machine's catalog still
 *    being read.
 * 6. The effort goes with the model it was saved beside; an effort the model does not take is refused, saved or chosen.
 */
import {
	PROVIDER_NAMES,
	type DefaultPlace,
	type HarnessId,
	type HostedSize,
	type ItemPlaceDefaults,
	type MachineSummary,
	type PlanProvider,
	type PlanSubtask,
	type RunPayer,
	type SandboxPlace,
} from "../contract.js";
import { ITEM_HOSTED_SIZE } from "../contract/hosted-sizes.js";
import { payWithCause } from "../pay-with.js";
import { type PayingAccount, type PayingAsk, type Paying, whatPays } from "../paying.js";
import type { Role } from "../sandbox/availability.js";
import {
	DEFAULT_AGENT,
	agentModelIds,
	canonicalModelId,
	capabilitiesOf,
	harnessName,
	machineHarnesses,
	modelWords,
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
	/** Where this is a refusal as a view shows it (`asShown`): why it cannot run, and its kind. */
	refused?: string;
	refusedCode?: RefusalCode;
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
	const { refused, code, agent, place, model, sources } = decision;
	return {
		place,
		fallback: "wait",
		agent,
		model,
		effort: null,
		size: ITEM_HOSTED_SIZE,
		payer: null,
		sources,
		refused,
		refusedCode: code,
	};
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
 * by the owner, 2026-12-01). "Plan only" and "Key only" hold whatever the model's vendor: a model no plan of the
 * agent's runs is refused under "Plan only", never put on a key. `paying` null: payment is not judged.
 */
export function payKindsOf(
	paying: PayingAccount | null,
	agent: HarnessId,
	model: string | null,
	/** The agent's own list of the plan's models where it keeps one (Windlass: `windlass --models`); null: not read. */
	ownList?: readonly string[] | null,
): ("plan" | "key")[] {
	const provider = model ? providerOf(model) : planProviders(agent)[0];
	const saved = paying?.payWith.find(one => one.harness === agent && one.updatedAt !== null);
	if (saved?.payWith === "key") return ["key"];
	if (saved?.payWith === "plan") return ["plan"];
	const plan = planProviders(agent).find(p => p === provider);
	if (!plan) return ["key"];
	if (saved?.payWith === "plan-then-key" && saved.keyIfStopped) return ["plan", "key"];
	const connected = paying?.plans.find(p => p.provider === plan);
	if (!connected) return paying ? ["key"] : ["plan", "key"];
	// What the plan offers the agent: an agent on the account's models by its own list of them (Windlass's, not the
	// provider's catalog), any other by the plan's checked list, by exact id. A list not read offers all.
	const offered = capabilitiesOf(agent).models === "account" ? ownList : connected.models;
	const offers =
		!model || !offered?.length || runnableModelId(agent, model, { offered, order: ["plan"] }) !== "default";
	if (offers) return ["plan"];
	// An agent that names the model the same way on its plan and its key (Claude Code, Codex): a plan that doesn't
	// list it refuses it (one that can't pay, in its own words); the key never stands in for the plan's list.
	if (agentModelIds(agent, model, ["plan"]).join() !== agentModelIds(agent, model, ["key"]).join()) return ["key"];
	return connected.ok && connected.health !== "invalid" ? [] : ["plan"];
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
	// Rule 5b: an agent the person chose (saved on a layer, or named for a session; not one a step is pinned to) on a
	// nearer layer than the model; the model then gives way where that agent can't run it, and the effort stays only
	// where it was chosen at least as near as the agent, apart from the model.
	const RANK: readonly Source[] = ["deployment", "account", "repository", "item"];
	const chosenAgent: Source | undefined =
		role === "session" && ask.agent ? "item" : role === "critic" ? undefined : agentLayer?.[0];
	const modelYields = !!chosenAgent && RANK.indexOf(sources.model) < RANK.indexOf(chosenAgent);
	const effortStays =
		!!chosenAgent && RANK.indexOf(sources.effort) >= RANK.indexOf(chosenAgent) && sources.effort !== sources.model;
	// A saved model that no longer runs is one the person picked before: "any more"; one chosen now is just not offered.
	const anyMore = sources.model === "item" ? "" : " any more";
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

	type Spelled = { model: string | null; payer: RunPayer | null } | { why: string; code: RefusalCode; held?: true };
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
		const vendor = model ? providerOf(model) : undefined;
		const payWith = paying?.payWith.find(one => one.harness === agent && one.updatedAt !== null)?.payWith;
		/**
		 * Why one payer refused, held to it (`via`): whatPays then reads Pay with as saved to that payer, so where the
		 * person saved no such choice its "is set to pay with" (`payWithCause`) is not why; the payer missing is. Any
		 * other reason (a plan stopped, limited or switched off; nothing linked for the model) is kept. Held to a plan,
		 * or with no model named, the launch's own sentence (`said`: a plan off, stopped or failed) comes first (`generic`).
		 */
		let generic: string | null = null;
		const whyHeld = (kind: "plan" | "key", paid: Extract<Paying, { refused: string }>): string | null => {
			const choiceSaid = [payWithCause(agent, kind), payWithCause(agent, kind, vendor)];
			if (payWith === kind || !choiceSaid.some(said => paid.refused.startsWith(said))) return paid.refused;
			const what = model ? modelWords(model) : `${harnessName(agent)} ${placeWords(place)}`;
			const provider = vendor ?? planProviders(agent)[0];
			const keyWhy =
				kind === "key" &&
				provider &&
				`No working ${PROVIDER_NAMES[provider]} key is linked for ${what}. Add one on Connections, or pick another model.`;
			// A model of a vendor's named: that vendor's key is why. Else the launch's sentence comes first.
			if (keyWhy && vendor) return keyWhy;
			generic ??= keyWhy || `No plan of yours can pay for ${what}. Pick another model, or add a key on Connections.`;
			return null;
		};
		const kinds = payKinds(agent, model, place);
		// A plan's list that refuses the model (`payKindsOf`) binds what the plan or a key pays, not the agent's own
		// sign-in on a machine: there the machine's list decides, and only the machine may pay.
		const machineOnly = !kinds.length && typeof place === "object";
		for (const kind of machineOnly ? (["key"] as const) : kinds) {
			let id: string | null = null;
			if (model) {
				const ids = agentModelIds(agent, model, [kind]);
				if (!ids.length) continue;
				if (known) {
					const runs = runnableModelId(agent, model, { offered: known.models.map(m => m.id), order: [kind] });
					if (runs === "default") continue;
					id = runs;
				} else if (unread) id = ids[0]!;
				else continue;
			}
			const paid = pays(agent, place, id, kind);
			if (!paid) return { model: id, payer: null };
			const payer = payerOfPaying(paid);
			// Paid as asked: by the machine, or by a plan or key of the model's own vendor (never the ChatGPT plan for a Claude model).
			if (
				payer &&
				(payer === "machine" || (!machineOnly && payer.startsWith(kind) && (!vendor || payer === `${kind} ${vendor}`)))
			)
				return { model: id, payer };
			const heldWhy: string | null = !machineOnly && !why && "refused" in paid ? whyHeld(kind, paid) : null;
			if (heldWhy && "refused" in paid) [why, whyCode] = [heldWhy, paid.code];
		}
		// "Plan only" for a model no plan of the agent's runs: Pay with is why, whatever the key would do.
		if (payWith === "plan" && vendor && !planProviders(agent).some(p => p === vendor))
			return {
				why: `${modelWords(model!)} needs a key, and Pay with for ${harnessName(agent)} is “Plan only”. Pick another model, or change Pay with.`,
				code: "nothing_pays",
			};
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
		// The reason the payer Pay with lets pay gave, held to it, first; else the launch's own sentence.
		if (why && !listLacks) return { why, code: "nothing_pays", ...heldBy(whyCode) };
		if (said && "refused" in said && !listLacks)
			return { why: said.refused, code: "nothing_pays", ...heldBy(said.code) };
		if (generic && !listLacks) return { why: generic, code: "nothing_pays", ...heldBy(undefined) };
		if (listed && "none" in listed)
			return { why: `${harnessName(agent)} has no model to run ${placeWords(place)}.`, code: "nothing_pays" };
		if (model && !agentModelIds(agent, model).length)
			return {
				why: `${harnessName(agent)} can't run ${modelWords(model)}. Pick another model or agent.`,
				code: "bad_model",
			};
		return {
			why: model
				? `${modelWords(model)} isn't offered to ${harnessName(agent)} ${placeWords(place)}${anyMore}. Pick another model.`
				: `${harnessName(agent)} has no default model ${placeWords(place)}. Pick a model.`,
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

	/** The run of `agent` at `place`, or why not. A model saved or chosen runs as it is or not at all (rule 5). */
	const runOf = (agent: HarnessId, place: DefaultPlace): Decision => {
		const refusal = (refused: string, code: RefusalCode): RunRefusal => ({
			refused,
			code,
			agent,
			place,
			model: saved ?? null,
			sources,
		});
		let found = target ? spell(agent, place, target) : byDefault(agent, place);
		// Rule 5b: an agent chosen nearer than the model gives way to an inherited model it can't run (or that nothing it
		// may use pays for): its own default runs, with the effort saved beside that model dropped (decided by the owner,
		// 2026-12-02). An unpaid model gives way only where the default is paid; otherwise the model's refusal stands.
		let yields = false;
		if (target && "why" in found && modelYields && (found.code === "bad_model" || found.code === "nothing_pays")) {
			const own = byDefault(agent, place);
			if (found.code === "bad_model" || !("why" in own)) {
				found = own;
				yields = true;
			}
		}
		if ("why" in found) {
			if (found.held) held.add(agent);
			return refusal(found.why, found.code);
		}
		const runEffort = yields && !effortStays ? null : effort;
		if (
			runEffort &&
			takes(runnable(account.models(place)[agent]), found.model, runEffort, agent !== DEFAULT_AGENT) === false
		)
			return refusal(
				`${found.model ? modelWords(found.model) : `${harnessName(agent)}'s default model`} doesn't take ${runEffort} effort. Pick another effort.`,
				"bad_effort",
			);
		return {
			...base,
			place,
			agent,
			model: found.model,
			effort: runEffort,
			payer: found.payer,
			sources: yields
				? { ...sources, model: "deployment", ...(!effortStays && { effort: "deployment" as const }) }
				: sources,
		};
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

	const agents = agentsAt();
	// An agent whose connected plan cannot pay now, with no Pay with saved, is refused, and no other agent runs in its
	// place on another payer (decided by the owner, 2026-12-01): the person is told and chooses.
	const held = new Set<HarnessId>();
	let first: RunRefusal | undefined;
	let blocked: RunRefusal | undefined;
	// An agent whose connected plan of the model's vendor doesn't list the model: that, not what else could pay, is why.
	const vendor = target ? providerOf(target) : undefined;
	let unlisted: RunRefusal | undefined;
	places: for (const place of placesToTry())
		for (const agent of agents) {
			const decided = runOf(agent, place);
			if (!isRefused(decided)) return decided;
			// An effort the model does not take is refused, not moved to another agent.
			if (decided.code === "bad_effort") return decided;
			first ??= decided;
			if (
				decided.code === "bad_model" &&
				planProviders(agent).some(p => p === vendor && paying?.plans.some(plan => plan.provider === p))
			)
				unlisted ??= decided;
			if (held.has(agent) && agents.length > 1) {
				blocked ??= decided;
				continue places;
			}
		}
	if (blocked) return blocked;
	// No agent runs the model here: one sentence, with no agent named, as the person chose none.
	const offeredNot = first?.code === "bad_model" ? first : unlisted;
	if (agents.length > 1 && target && offeredNot)
		return {
			...offeredNot,
			refused: `${modelWords(target)} isn't offered ${placeWords(offeredNot.place)}${anyMore}. Pick another model.`,
		};
	return first!;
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
	return offeredAt(runOptions(account, context, role, ask));
}

/** One choice in the item's layer: absent keeps the context's own; null chooses none (automatic, the default model). */
export interface RunChoice {
	agent?: HarnessId | null;
	/** Canonical (`provider/model`). */
	model?: string | null;
	/** Decided as if the ask fixed this place; absent: where the ask and layers put it. */
	place?: DefaultPlace;
}

/**
 * Every run a launch tray or settings picker shows, from one context (`runOptions`): `decide` gives decideRun's answer
 * for one choice, deciding each place × agent × model at most once, and only when a selector asks for it.
 */
export interface RunOptions {
	readonly account: RunAccount;
	readonly context: RunContext;
	readonly role: RunRole;
	readonly ask: RunAsk;
	/** The place the ask or the layers fix; undefined where the run may go anywhere ("any-machine" fixes none). */
	readonly fixed: DefaultPlace | undefined;
	/** Every place of the account: Hosted, then the machines. */
	readonly places: readonly DefaultPlace[];
	/** Where the run could go: the fixed place, else the machines for "any-machine", else every place. */
	readonly reach: readonly DefaultPlace[];
	decide(choice?: RunChoice): Decision;
	/** How many times decideRun ran: at most (1 + places) × (1 + AGENT_ORDER) × (2 + models listed at them). */
	readonly decided: number;
}

const placeKey = (place: DefaultPlace) => (typeof place === "object" ? `machine:${place.machine}` : place);

/**
 * The runs every picker reads, decided lazily over one context: each place (as asked, or one of `places`) × agent
 * (as given, none, or one of AGENT_ORDER) × model (as given, none, or one the agents list) is decided at most once.
 */
export function runOptions(account: RunAccount, context: RunContext, role: RunRole, ask: RunAsk = {}): RunOptions {
	const saved = ask.place ?? [context.item, context.repository, context.account].find(l => l?.place)?.place;
	const key = PLANNING.has(role) ? "reviewModel" : "model";
	const givenAgent = context.item?.harness ?? null;
	const givenModel = context.item?.[key] ?? null;
	const decisions = new Map<string, Decision>();
	const decide = (choice: RunChoice = {}): Decision => {
		const agent = choice.agent === undefined ? givenAgent : choice.agent;
		const model = choice.model === undefined ? givenModel : choice.model;
		const id = JSON.stringify([choice.place ? placeKey(choice.place) : null, agent, model]);
		let decision = decisions.get(id);
		if (!decision) {
			const item = {
				...context.item,
				...(choice.agent !== undefined && { harness: choice.agent }),
				...(choice.model !== undefined && { [key]: choice.model }),
			};
			decision = decideRun(account, { ...context, item }, role, choice.place ? { ...ask, place: choice.place } : ask);
			decisions.set(id, decision);
		}
		return decision;
	};
	const fixed = saved && saved !== "any-machine" ? saved : undefined;
	const machines = account.machines.map(m => ({ machine: m.machineId }));
	return {
		account,
		context,
		role,
		ask,
		fixed,
		places: ["hosted", ...machines],
		reach: fixed ? [fixed] : saved ? machines : ["hosted", ...machines],
		decide,
		get decided() {
			return decisions.size;
		},
	};
}

/** Each canonical model the agents list at some places, once, in the lists' order: the fixed agent's only where one is fixed. */
function listedModels(options: RunOptions, places: readonly DefaultPlace[]): string[] {
	const { account, context, role, ask } = options;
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
	return ids;
}

/** The run as decided for the context as given, as a view shows it. */
export const chosenRun = (options: RunOptions) => asShown(options.decide());
/** The run with no model chosen in the item's layer: what "Default model" runs. */
export const defaultModelRun = (options: RunOptions) => asShown(options.decide({ model: null }));
/** The run with no agent chosen in the item's layer: the agent "Automatic" picks, or its refusal. */
export const automaticRun = (options: RunOptions) => asShown(options.decide({ agent: null }));

/**
 * The models a picker lists, each with its run (`offeredModels`). With no place given, at the places the run could go,
 * decided where the ask and layers put it; with a place, the models listed there, decided there.
 */
export function offeredAt(options: RunOptions, place?: DefaultPlace): OfferedModel[] {
	return listedModels(options, place ? [place] : options.reach).flatMap(model => {
		const run = options.decide({ model, ...(place && { place }) });
		return isRefused(run) ? [] : [{ model, run }];
	});
}

/** An agent as a picker offers it: decideRun's refusal of it on the model, and whether it runs on its own default. */
export interface AgentChoiceRun {
	agent: HarnessId;
	refused: string | null;
	/**
	 * Refused on the model (it can't run it, nothing pays for that model, or its effort): with no model chosen it runs,
	 * on its own default. Choosing the agent then switches to that default, so no agent is a dead end because of the model.
	 */
	onDefault: boolean;
	/**
	 * Refused at the fixed place even on its own default: the first other place of the account where it runs, on the
	 * model (`onDefault` false) or on its own default. Choosing the agent then moves the run there.
	 */
	elsewhere: { place: DefaultPlace; onDefault: boolean } | null;
}

/**
 * Every agent in AGENT_ORDER chosen in the item's layer on `model` (canonical; absent: the context's own), with
 * decideRun's refusal of it, or null where it runs, and whether it runs on its own default where the model refuses it.
 */
export function agentChoices(options: RunOptions, model?: string): AgentChoiceRun[] {
	return AGENT_ORDER.map(agent => {
		const decision = options.decide({ agent, ...(model && { model }) });
		let onDefault = false;
		// Any refusal with a model in play may be the model's: the agent with none chosen says whether it is.
		if (isRefused(decision) && decision.model) {
			const own = options.decide({ agent, model: null });
			onDefault = !isRefused(own) || own.code === "bad_effort";
		}
		const elsewhere = isRefused(decision) && !onDefault ? agentElsewhere(options, agent, model) : null;
		return { agent, refused: asShown(decision).refused ?? null, onDefault, elsewhere };
	});
}

/** Where else of the account's places `agent` runs, on `model` (absent: the context's own) or on its own default. */
function agentElsewhere(options: RunOptions, agent: HarnessId, model?: string): AgentChoiceRun["elsewhere"] {
	const { fixed } = options;
	if (!fixed) return null;
	for (const place of options.places) {
		if (placeKey(place) === placeKey(fixed)) continue;
		const there = options.decide({ agent, place, ...(model && { model }) });
		if (!isRefused(there)) return { place, onDefault: false };
		if (there.model && !isRefused(options.decide({ agent, place, model: null }))) return { place, onDefault: true };
	}
	return null;
}

/** A place as a picker offers it: decideRun's refusal of the run there, and the one change that lets it run there. */
export interface PlaceChoiceRun {
	place: DefaultPlace;
	refused: string | null;
	/**
	 * Where the choice as it stands can't run there, the one change that lets it, and the agent that then runs (`runs`):
	 * `model: null` runs that agent's own default; `agent: null` chooses none (Automatic); an agent names one, for a
	 * layer that inherits an agent Automatic can't put aside. Null where it runs as it is, or no one change makes it run.
	 */
	fix: { runs: HarnessId; agent?: HarnessId | null; model?: null } | null;
}

/** Hosted and each machine of the account, each with decideRun's refusal of the run there and the change that fixes it. */
export function placeChoices(options: RunOptions): PlaceChoiceRun[] {
	return options.places.map(place => {
		const decision = options.decide({ place });
		if (!isRefused(decision)) return { place, refused: null, fix: null };
		return { place, refused: asShown(decision).refused ?? null, fix: placeFix(options, place, !!decision.model) };
	});
}

/** The one change that lets the run go to `place`, tried from the least to the most it changes. */
function placeFix(options: RunOptions, place: DefaultPlace, model: boolean): PlaceChoiceRun["fix"] {
	const runs = (choice: RunChoice) => {
		const decision = options.decide({ place, ...choice });
		return isRefused(decision) ? null : decision.agent;
	};
	const tries: { agent?: HarnessId | null; model?: null }[] = [
		...(model ? [{ model: null }] : []),
		{ agent: null },
		{ agent: null, model: null },
		...AGENT_ORDER.flatMap(agent => [{ agent }, { agent, model: null }]),
	];
	for (const change of tries) {
		const agent = runs(change);
		if (agent) return { runs: agent, ...change };
	}
	return null;
}

/**
 * The models an agent lists where the run could go that nothing pays for as the choice stands (a Pay with choice, a
 * key not linked): a picker shows them disabled with why, so none is missing without a word. Not those offered at
 * another place (`offeredElsewhere`).
 */
export function unpaidAt(options: RunOptions): { model: string; refused: string }[] {
	const offered = new Set(offeredAt(options).map(one => one.model));
	const elsewhere = new Set(offeredElsewhere(options).map(one => one.model));
	return listedModels(options, options.reach).flatMap(model => {
		if (offered.has(model) || elsewhere.has(model)) return [];
		const decision = options.decide({ model });
		return isRefused(decision) && decision.code === "nothing_pays" ? [{ model, refused: decision.refused }] : [];
	});
}

/** The efforts the run's model takes, as its agent lists them where it runs. */
export function runEfforts(account: RunAccount, run: Pick<ResolvedRun, "agent" | "model" | "place">): string[] {
	const list = runnable(account.models(run.place)[run.agent]);
	const id = run.model ?? list?.defaultModel;
	return list?.models.find(model => model.id === id)?.efforts ?? [];
}

/** The efforts the chosen run's model takes. */
export const chosenEfforts = (options: RunOptions) => runEfforts(options.account, chosenRun(options));

/** A model not offered at the fixed place, with each other place of the account where it is, and its run there. */
export interface ElsewhereModel {
	model: string;
	places: { place: DefaultPlace; run: ResolvedRun }[];
}

/** The models offered at the account's other places but not at the fixed one; none where no place is fixed. */
export function offeredElsewhere(options: RunOptions): ElsewhereModel[] {
	const { fixed } = options;
	if (!fixed) return [];
	const here = new Set(offeredAt(options).map(one => one.model));
	const found: ElsewhereModel[] = [];
	for (const place of options.places) {
		if (placeKey(place) === placeKey(fixed)) continue;
		for (const { model, run } of offeredAt(options, place)) {
			if (here.has(model)) continue;
			let entry = found.find(one => one.model === model);
			if (!entry) {
				entry = { model, places: [] };
				found.push(entry);
			}
			entry.places.push({ place, run });
		}
	}
	return found;
}
