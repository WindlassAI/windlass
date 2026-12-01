// The comparison of the resolver differential (scripts/resolver-differential.ts): every case whose outcome differs
// from the frozen one is put in a class, and a class is its invariant: a test of the case and its two outcomes that a
// program checks. A difference no class takes fails; so does one that breaks a global invariant its class does not
// lift. The classes are the ones the step that reads one saved model is expected to produce (the script's header says
// why each is intended).
import { HARNESS_IDS, type HarnessId } from "../../server/src/contract.js";
import { harnessName, planProviders, usesAccountModels } from "../../server/src/sandbox/harnesses.js";
import type { Outcome } from "./launch.js";
import { type Case, caseSize, caseWords } from "./space.js";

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
export function savedModels(one: Case): { id: string; field: "model" | "machineModel" | "reviewModel" | "chosen" }[] {
	const found: ReturnType<typeof savedModels> = [];
	let scope: HarnessId = HARNESS_IDS.find(usesAccountModels)!;
	for (const layer of [one.layers.account, one.layers.repository]) {
		if (!layer) continue;
		scope = layer.harness ?? scope;
		const add = (id: string | null, field: (typeof found)[number]["field"]) => id && found.push({ id, field });
		add(canonical(HARNESS_IDS.find(usesAccountModels)!, layer.model ?? null), "model");
		add(canonical(HARNESS_IDS.find(usesAccountModels)!, layer.reviewModel ?? null), "reviewModel");
		add(canonical(scope, layer.machineModel ?? null), "machineModel");
	}
	for (const agent of HARNESS_IDS) {
		const id = canonical(agent, one.chosen.model(agent));
		if (id && (one.chosen.agent === agent || !one.chosen.agent)) found.push({ id, field: "chosen" });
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

export interface Class {
	name: string;
	/** The invariant: what must hold of a difference for it to be this class. */
	fits(one: Case, before: Outcome, after: Outcome): boolean;
	/** The global invariants this class lifts: a launch refused after, a payer that changes kind. */
	lifts?: readonly ("payer" | "refusal")[];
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
		lifts: ["payer"],
	},
	{
		// A later step of an item whose builder did not start, for a saved model or effort its place does not take:
		// the builder gives way as above, so the step is reached and ends by its own rules, launched or not.
		name: "a step whose builder gave way is reached",
		fits: (_one, b, a) => savedNotTaken(b) && b.stage === "builder" && a.stage === "step",
		lifts: ["payer"],
	},
	{
		// The same agent launched both times, "before" on its default; "after" runs a model the case saved in the field
		// this agent's kind already read (`model` for an account agent, `machineModel` for another), which "before" left
		// out only because its spelling was not in the list. What pays may change with the spelling.
		name: "a saved model runs in the spelling the place offers, not the default",
		fits: (one, b, a) =>
			launched(b) &&
			launched(a) &&
			a.agent === b.agent &&
			b.model === null &&
			a.model !== null &&
			savedModels(one).some(
				s => s.field === (usesAccountModels(a.agent!) ? "model" : "machineModel") && sameModel(s.id, runsId(a)),
			),
		lifts: ["payer"],
	},
	{
		// The same agent launched both times; "after" runs a model the case saved for another agent's kind.
		name: "an agent runs the model saved for another agent",
		fits: (one, b, a) =>
			launched(b) &&
			launched(a) &&
			a.agent === b.agent &&
			a.model !== b.model &&
			savedModels(one).some(
				s =>
					s.field !== "reviewModel" &&
					s.field !== (usesAccountModels(a.agent!) ? "model" : "machineModel") &&
					sameModel(s.id, runsId(a)),
			),
		lifts: ["payer"],
	},
	{
		// A planner or a reviewer of an agent other than Windlass, launched both times; "after" runs the planning model.
		name: "another agent's planner or reviewer runs the planning model",
		fits: (one, b, a) =>
			(one.role === "planner" || one.role === "reviewer") &&
			launched(b) &&
			launched(a) &&
			a.agent === b.agent &&
			!usesAccountModels(a.agent!) &&
			a.model !== b.model &&
			savedModels(one).some(s => s.field === "reviewModel" && sameModel(s.id, runsId(a))),
		lifts: ["payer"],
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
		// Neither launches, at the same step for the same reason, the same agent at the same place: only the model or
		// effort the run would have had differs.
		name: "refused or waiting both times for the same reason",
		fits: (_one, b, a) =>
			!launched(b) &&
			!launched(a) &&
			a.state === b.state &&
			a.code === b.code &&
			a.stage === b.stage &&
			a.agent === b.agent &&
			a.place === b.place,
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
function broken(one: Case, before: Outcome, after: Outcome, lifts: readonly string[]): string[] {
	const breaks: string[] = [];
	if (launched(before) && !launched(after) && !lifts.includes("refusal"))
		breaks.push("it launched before and does not launch after");
	const [was, is] = [payerKind(before), payerKind(after)];
	if (
		was &&
		is &&
		was !== is &&
		(was === "plan" || was === "key") &&
		(is === "plan" || is === "key") &&
		!lifts.includes("payer")
	)
		breaks.push(`what pays changed from a ${was} to a ${is}`);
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
		if (encode(b) === encode(a)) return;
		const found = CLASSES.find(c => c.fits(one, b, a));
		differences.push({
			one,
			before: b,
			after: a,
			class: found?.name ?? null,
			breaks: broken(one, b, a, found?.lifts ?? []),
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
		smallest(unclassed).forEach(show);
	}
	if (breaking.length) {
		say(`  ${String(breaking.length).padStart(7)}  IN A CLASS, BREAKING A GLOBAL INVARIANT`);
		smallest(breaking).forEach(show);
	}
	return unclassed.length > 0 || breaking.length > 0;
}
