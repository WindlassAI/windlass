// The comparison of the resolver differential (scripts/resolver-differential.ts): every case whose outcome differs
// from the frozen one is put in a class, and a class is its invariant: a test of the case and its two outcomes that a
// program checks. A difference no class takes fails; so does one that breaks a global invariant its class does not
// lift. The classes are the ones the step that reads one saved model is expected to produce (the script's header says
// why each is intended).
import { HARNESS_IDS, type HarnessId } from "../../server/src/contract.js";
import { harnessName, planProviders, usesAccountModels } from "../../server/src/sandbox/harnesses.js";
import type { Outcome } from "./launch.js";
import { type Case, caseSize, caseWords, tierOf } from "./space.js";

/** The provider an agent's bare ids belong to: the one its plan is of; none for an agent that names every provider. */
const bareProvider = (agent: HarnessId) => planProviders(agent)[0];

/** A model as one id, `provider/model`, from an agent's spelling of it; null for the agent's default. */
export function canonical(agent: HarnessId, model: string | null): string | null {
	if (!model || model === "default") return null;
	if (model.includes("/")) return model.toLowerCase();
	const provider = bareProvider(agent);
	return provider ? `${provider}/${model}` : model;
}
/** Whether two ids name one model: the same id, or a family and a full id of it (`sonnet`, `claude-sonnet-5-5`). */
export function sameModel(a: string | null, b: string | null): boolean {
	if (a === null || b === null) return a === b;
	if (a === b) return true;
	const [pa, ma = ""] = a.split(/\/(.*)/s);
	const [pb, mb = ""] = b.split(/\/(.*)/s);
	return pa === pb && (ma.split("-").includes(mb) || mb.split("-").includes(ma));
}

/** Every model the case saved or chose, as one id each, with the field it was kept in. */
export function savedModels(one: Case): { id: string; field: string; raw: string }[] {
	const found: ReturnType<typeof savedModels> = [];
	let scope: HarnessId = HARNESS_IDS.find(usesAccountModels)!;
	for (const layer of [one.layers.account, one.layers.repository]) {
		if (!layer) continue;
		scope = layer.harness ?? scope;
		const own = HARNESS_IDS.find(usesAccountModels)!;
		const add = (agent: HarnessId, raw: string | null | undefined, field: string) => {
			const id = canonical(agent, raw ?? null);
			if (id && raw) found.push({ id, field, raw });
		};
		add(own, layer.model, "model");
		add(own, layer.reviewModel, "reviewModel");
		add(scope, layer.machineModel, "machineModel");
	}
	for (const agent of HARNESS_IDS) {
		const raw = one.chosen.model(agent);
		const id = canonical(agent, raw);
		// A model the person chose is the agent's it was chosen for.
		if (id && raw && (one.chosen.agent === agent || !one.chosen.agent))
			found.push({ id, field: `chosen for ${agent}`, raw });
	}
	return found;
}

const launched = (o: Outcome) => o.state === "launched";
/** What kind of thing pays: a plan, a key, the machine's own sign-in; null where nothing is said to. */
const payerKind = (o: Outcome): "plan" | "key" | "machine" | null =>
	o.payer.startsWith("plan") || o.payer.startsWith("waits plan")
		? "plan"
		: o.payer.startsWith("key")
			? "key"
			: o.payer === "machine"
				? "machine"
				: null;
const runsId = (o: Outcome) => (o.agent ? canonical(o.agent, o.runs) : null);
/** Not launched for a saved model or effort its place does not take: the code names which, and the person chose neither. */
const savedNotTaken = (o: Outcome) =>
	!launched(o) &&
	((o.code === "bad_model" && !o.chosen.includes("model")) ||
		(o.code === "bad_effort" && !o.chosen.includes("effort")));

/** The steps that plan or review: the planning model, saved at any layer, comes before a build model, chosen or not. */
const plans = (one: Case) => one.role === "planner" || one.role === "reviewer" || one.role === "critic";
/** Whether the resolver picks the agent: none was saved or chosen for this step (setup and the critic take none). */
const picksAgent = (one: Case) =>
	one.role === "setup" || one.role === "critic" || !(one.role === "session" ? one.chosen.agent : one.override);
/** The fields this agent's kind already read a model from; an agent picked for the saved model reads `model` too. */
const ownField = (one: Case, agent: HarnessId): string[] =>
	usesAccountModels(agent)
		? ["model", `chosen for ${agent}`, ...(plans(one) ? ["reviewModel"] : [])]
		: ["machineModel", `chosen for ${agent}`, ...(picksAgent(one) ? ["model"] : [])];
/** Refusals that are about the model the run had: it was not listed, did not take the effort, or nothing paid for it. */
const ABOUT_THE_MODEL = ["bad_model", "bad_effort", "harness_signed_out", "critic_unpaid"];
/**
 * What the classes of a saved model that now runs share: "after" launches the same agent at the same step on another
 * model; "before" launched, or was refused for something about the model it had; and a build model the person chose
 * is replaced only by the planning model of a step that plans or reviews.
 */
const runsSaved = (one: Case, b: Outcome, a: Outcome) =>
	launched(a) &&
	a.agent === b.agent &&
	a.stage === b.stage &&
	a.model !== b.model &&
	a.model !== null &&
	(launched(b) || ABOUT_THE_MODEL.includes(b.code ?? "")) &&
	(!b.chosen.includes("model") || plans(one));

export interface Class {
	name: string;
	/** The invariant: what must hold of a difference for it to be this class. */
	fits(one: Case, before: Outcome, after: Outcome): boolean;
	/** Whether what pays may move from a key to a plan in this class. From a plan to a key no class allows. */
	toPlan?: true;
}

/** Tried in this order; the first whose invariant holds takes the difference. */
export const CLASSES: readonly Class[] = [
	{
		// "Before" did not launch for a model or effort its place does not take, which the person did not choose:
		// "after" is the same agent at the same place without it, launched, or stopped by the next rule in line.
		name: "a saved model or effort the place does not take gives way",
		fits: (_one, b, a) =>
			savedNotTaken(b) &&
			(launched(a) || a.code !== b.code) &&
			a.stage === b.stage &&
			a.agent === b.agent &&
			a.place === b.place &&
			(a.model !== b.model || a.effort !== b.effort),
		toPlan: true,
	},
	{
		// A later step of an item whose builder did not start, for something about the model the builder had (not
		// listed and not chosen, an effort it does not take, nothing paying for it): the builder now runs another
		// under one of the classes below, so the step is reached and ends by its own rules, launched or not.
		name: "a step whose builder now starts is reached",
		fits: (_one, b, a) =>
			!launched(b) &&
			b.stage === "builder" &&
			a.stage === "step" &&
			ABOUT_THE_MODEL.includes(b.code ?? "") &&
			!(b.code === "bad_model" && b.chosen.includes("model")),
		toPlan: true,
	},
	{
		// The person chose an effort, and "before" ran a saved model that does not take it, so it did not launch (for the
		// effort, or for a rule judged before it). "After" the saved model gives way to one that takes the effort: the
		// same agent at the same step, on another model, launched or stopped by the next rule.
		name: "a saved model that does not take the effort the person chose gives way",
		fits: (_one, b, a) =>
			!launched(b) && b.chosen === "effort" && a.stage === b.stage && a.agent === b.agent && a.model !== b.model,
		toPlan: true,
	},
	{
		// "After" runs a model the case saved in the field this agent's kind already read (`model` for an account
		// agent, with the planning model for its planning steps; `machineModel` for another), which "before" left out
		// because its spelling was not in the list. What pays may change with the spelling.
		name: "a saved model runs in the spelling the place offers, not the default",
		fits: (one, b, a) =>
			runsSaved(one, b, a) &&
			savedModels(one).some(s => ownField(one, a.agent!).includes(s.field) && sameModel(s.id, runsId(a))),
		toPlan: true,
	},
	{
		// Launched both times, the same agent on the same model, paid by the same kind: only the effort differs, and
		// "after" has none, or the one the case saved.
		name: "the effort follows the model it was saved beside",
		fits: (one, b, a) =>
			launched(b) &&
			launched(a) &&
			a.agent === b.agent &&
			a.model === b.model &&
			a.payer === b.payer &&
			a.effort !== b.effort &&
			!b.chosen.includes("effort") &&
			!a.chosen.includes("effort") &&
			(a.effort === null || a.effort === one.layers.account.effort || a.effort === one.layers.account.reviewEffort),
	},
	{
		// "Before" waited, with no end, for a reason no wait cures; "after" is refused at once for the same reason, the
		// same agent at the same place and step.
		name: "a wait with no end is a refusal said at once, for the same reason",
		fits: (_one, b, a) =>
			b.state === "waits" &&
			a.state === "refused" &&
			a.code === b.code &&
			a.stage === b.stage &&
			a.agent === b.agent &&
			a.place === b.place,
	},
	{
		// Neither launches, at the same step for the same reason, the same agent at the same place: only the model or
		// effort the run would have had differs.
		name: "not launched both times, for the same reason",
		fits: (_one, b, a) =>
			!launched(b) &&
			!launched(a) &&
			a.state === b.state &&
			a.code === b.code &&
			a.stage === b.stage &&
			a.agent === b.agent &&
			a.place === b.place,
	},
	{
		// No agent was saved or chosen, and the agent is now picked for the saved model (Windlass first): "after" is
		// another agent, launched on the model saved in \`model\`, or not launched both times for the same reason at
		// the same place and step. What pays is held by the global invariants like any other difference.
		name: "with no agent saved or chosen, the agent is picked for the saved model",
		fits: (one, b, a) =>
			picksAgent(one) &&
			a.agent !== b.agent &&
			(launched(a)
				? savedModels(one).some(s => s.field === "model" && sameModel(s.id, runsId(a)))
				: !launched(b) && a.code === b.code && a.stage === b.stage && a.place === b.place),
		toPlan: true,
	},
	{
		// A part or a repair on another agent than Windlass that placement refused because it judged the agent's model
		// against Windlass's list: it is now judged against the agent's own list, so it is placed and launches, the
		// same agent at the same place and step.
		name: "a part is placed by its own agent's list",
		fits: (one, b, a) =>
			(one.role === "part" || one.role === "repair") &&
			b.code === "not_placed" &&
			!!b.agent &&
			!usesAccountModels(b.agent) &&
			launched(a) &&
			a.agent === b.agent &&
			a.place === b.place &&
			a.stage === b.stage,
	},
];

export interface Difference {
	one: Case;
	before: Outcome;
	after: Outcome;
	/** Its class; null for one no class takes. */
	class: string | null;
	/** The global invariants it breaks that its class does not lift. */
	breaks: string[];
}

/**
 * The global invariants, on a difference: no case that launched is refused or made to wait; none changes what kind of
 * thing pays (a plan, a key) unless its class says the model's spelling changed; none changes agent where one was
 * saved or chosen. Setup and the critic take no saved agent, so the last does not bind them.
 */
function broken(one: Case, before: Outcome, after: Outcome, toPlan: boolean): string[] {
	const breaks: string[] = [];
	if (launched(before) && !launched(after)) breaks.push("it launched before and does not launch after");
	const [was, is] = [payerKind(before), payerKind(after)];
	// What the person saved or chose for the agent that runs: its own models, and the planning model for a step that plans.
	const mine = after.agent ? savedModels(one).filter(s => ownField(one, after.agent!).includes(s.field)) : [];
	const saved = mine.filter(s => sameModel(s.id, runsId(after)));
	const choice = one.account.payWith.some(c => c.harness === after.agent && c.updatedAt !== null);
	if (was === "key" && is === "plan" && !toPlan) breaks.push("what pays changed from a key to a plan");
	// From a plan to a key only by the person's word: a Pay with choice they saved for the agent, or a model they
	// saved or chose in a key's own spelling (`provider/model`) for an agent that has a plan's spelling too.
	const keyPick = saved.some(
		s => s.raw.includes("/") && planProviders(after.agent!).some(p => s.raw.toLowerCase().startsWith(`${p}/`)),
	);
	if (was === "plan" && is === "key" && !choice && !keyPick) breaks.push("what pays changed from a plan to a key");
	// No run moves to a dearer model than it ran, unless the person saved or chose that model for that agent.
	if (launched(before) && launched(after) && tierOf(after.runs) > tierOf(before.runs) && saved.length === 0)
		breaks.push("it runs a dearer model, which the person did not save for this agent");
	// An account that saved a key's pick of a model its plan also runs (`openai/x`, in its account or repository
	// default), and no Pay with choice for that agent, keeps paying with the key: nothing that key paid for moves to a plan.
	const picks = [one.layers.account, one.layers.repository].flatMap(layer => [layer?.model, layer?.reviewModel]);
	const picked =
		!!before.agent &&
		planProviders(before.agent).some(p => before.payer === `key ${p}` && picks.some(raw => raw?.startsWith(`${p}/`)));
	const chose = one.account.payWith.some(c => c.harness === before.agent && c.updatedAt !== null);
	if (picked && !chose && is === "plan") breaks.push("a key's pick moved from the key to a plan");
	const follows = one.role !== "setup" && one.role !== "critic";
	const sameRun = before.stage === after.stage;
	// A person's session takes only the agent they named; nothing saved steers it.
	const fixed = one.role === "session" ? !!one.chosen.agent : one.override;
	if (fixed && follows && sameRun && before.agent && after.agent && before.agent !== after.agent)
		breaks.push("the agent changed though one was saved or chosen");
	return breaks;
}

export function compare(
	cases: readonly Case[],
	before: readonly Outcome[],
	after: readonly Outcome[],
	encode: (o: Outcome) => string,
) {
	const differences: Difference[] = [];
	cases.forEach((one, i) => {
		const [b, a] = [before[i]!, after[i]!];
		// What the person chose is read by the classes, not compared: it is not something that happens.
		if (encode({ ...b, chosen: "" }) === encode({ ...a, chosen: "" })) return;
		const found = CLASSES.find(c => c.fits(one, b, a));
		differences.push({
			one,
			before: b,
			after: a,
			class: found?.name ?? null,
			breaks: broken(one, b, a, !!found?.toPlan),
		});
	});
	return differences;
}

/** An outcome in plain words. */
export function outcomeWords(o: Outcome): string {
	const agent = o.agent ? harnessName(o.agent) : "no agent";
	const where = o.place === "machine" ? "on the machine" : o.place === "hosted" ? "on Hosted" : "nowhere";
	const model = o.model ?? `its default${o.runs ? ` (${o.runs})` : ""}`;
	const effort = o.effort ? ` at ${o.effort}` : "";
	if (o.state === "launched") return `launched ${agent} ${where} on ${model}${effort}, paid by ${o.payer}`;
	return `${o.state === "waits" ? "waits" : "refused"} (${o.code}): ${agent} ${where} on ${model}${effort}`;
}

/** The report: each class with its count and its three smallest cases, then what fails. Returns whether anything fails. */
export function report(differences: readonly Difference[], say: (line: string) => void): boolean {
	const smallest = (some: readonly Difference[]) =>
		[...some].sort((x, y) => caseSize(x.one) - caseSize(y.one) || x.one.n - y.one.n).slice(0, 3);
	const show = (d: Difference) => {
		say(`      case ${d.one.n}: ${caseWords(d.one)}`);
		say(`        before: ${outcomeWords(d.before)}`);
		say(`        after:  ${outcomeWords(d.after)}`);
		for (const line of d.breaks) say(`        BREAKS: ${line}`);
	};
	for (const { name } of CLASSES) {
		const some = differences.filter(d => d.class === name);
		if (!some.length) continue;
		say(`  ${String(some.length).padStart(7)}  ${name}`);
		smallest(some).forEach(show);
	}
	const unclassed = differences.filter(d => d.class === null);
	const breaking = differences.filter(d => d.class !== null && d.breaks.length > 0);
	if (unclassed.length) {
		say(`  ${String(unclassed.length).padStart(7)}  IN NO CLASS`);
		// By how they ended before and after, each kind with its smallest case: what to read first.
		const kinds = new Map<string, Difference[]>();
		const ended = (o: Outcome) => (o.state === "launched" ? "launched" : `${o.state} (${o.code})`);
		for (const d of unclassed) {
			const kind = `${ended(d.before)} -> ${ended(d.after)}${d.before.stage === d.after.stage ? "" : ", at another stage"}`;
			kinds.set(kind, [...(kinds.get(kind) ?? []), d]);
		}
		for (const [kind, some] of [...kinds].sort((x, y) => y[1].length - x[1].length)) {
			say(`    ${String(some.length).padStart(6)}  ${kind}`);
			smallest(some).slice(0, 1).forEach(show);
		}
	}
	if (breaking.length) {
		say(`  ${String(breaking.length).padStart(7)}  IN A CLASS, BREAKING A GLOBAL INVARIANT`);
		smallest(breaking).forEach(show);
	}
	return unclassed.length > 0 || breaking.length > 0;
}
