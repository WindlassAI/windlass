// The comparison of the resolver differential (scripts/resolver-differential.ts). Behaviour may differ from the frozen
// outcomes wherever the run rules say so (the vault's "Run rules - decideRun"); what may not differ is money. Every
// difference is put in a kind (how it ended before and after, and what changed) for the report, and every outcome is
// held to the money invariants:
// - what pays never moves from a plan to a key, nor to another vendor's key, unless the person chose it: a Pay with
//   choice saved for the agent, or the model that runs is one they saved or chose;
// - no run moves to a dearer model the person did not save or choose;
// - nothing waits on a model;
// - a run that launches where it did not (refused → launched) is paid as the model it had to run would be: a model
//   saved or chosen for it as Pay with pays that model; a default in its place as the saved model would have been.
import { canonicalModelId, harnessName, modelIdParts } from "../../server/src/sandbox/harnesses.js";
import { type Outcome, newLayer, payerFor } from "./launch.js";
import { type Case, caseSize, caseWords, tierOf } from "./space.js";

const launched = (o: Outcome) => o.state === "launched";
const plain = (payer: string) => payer.replace(/^waits /, "");
const kindOf = (payer: string) => plain(payer).split(" ")[0] as "plan" | "key" | "machine" | "nothing" | "asks";
const vendorOf = (payer: string) => plain(payer).split(" ")[1];
const runsId = (o: Outcome) => (o.agent ? canonicalModelId(o.runs, o.agent) : null);
const planning = (one: Case) => one.role === "planner" || one.role === "reviewer" || one.role === "critic";

/** The models the person saved or chose that this role reads, nearest first, as one id each. */
export function savedFor(one: Case): string[] {
	const shown =
		one.chosen.agent ??
		(one.role === "session" ? undefined : (one.layers.repository?.harness ?? one.layers.account.harness)) ??
		"windlass";
	const chosen = one.chosen.model(shown);
	const layers = [newLayer(one.layers.repository), newLayer(one.layers.account)];
	// A person's session reads only what they chose; setup only what is saved; a part its own choice (none here).
	const part = one.role === "part" || one.role === "repair";
	const own = one.role === "setup" ? null : part ? one.chosen.agent && one.chosen.model(one.chosen.agent) : chosen;
	const ids = [
		canonicalModelId(own, part ? (one.chosen.agent ?? undefined) : shown),
		...(one.role === "session" ? [] : planning(one) ? layers.map(l => l?.reviewModel) : []),
		...(one.role === "session" ? [] : layers.map(l => l?.model)),
	];
	return ids.filter((id): id is string => !!id);
}
const sameModel = (a: string | null, b: string | null) => {
	if (a === null || b === null) return a === b;
	const [pa, ma] = [modelIdParts(a), modelIdParts(b)];
	return (
		a === b ||
		(pa.provider === ma.provider && (ma.model.split("-").includes(pa.model) || pa.model.split("-").includes(ma.model)))
	);
};

export interface Difference {
	one: Case;
	before: Outcome;
	after: Outcome;
	kind: string;
	breaks: string[];
}

const ended = (o: Outcome) => (launched(o) ? "launched" : `${o.state} (${o.code})`);
function kindOfDifference(b: Outcome, a: Outcome): string {
	const head = `${ended(b)} → ${ended(a)}${b.stage === a.stage ? "" : `, at the ${a.stage === "builder" ? "builder" : "step"} now`}`;
	if (!launched(b) || !launched(a)) return b.agent !== a.agent && launched(a) ? `${head}, another agent` : head;
	const changed = [
		b.agent !== a.agent && "agent",
		b.place !== a.place && "place",
		!sameModel(runsId(b), runsId(a)) && "model",
		kindOf(b.payer) !== kindOf(a.payer) ? "payer kind" : plain(b.payer) !== plain(a.payer) && "payer",
		b.effort !== a.effort && "effort",
		b.model !== a.model && sameModel(runsId(b), runsId(a)) && "spelling",
	].filter(Boolean);
	return `${head}: ${changed.join(", ") || "same run"}`;
}

/** The money invariants an outcome breaks against the frozen one. */
function money(one: Case, b: Outcome, a: Outcome): string[] {
	const breaks: string[] = [];
	if (a.state === "waits" && (a.code === "bad_model" || a.code === "bad_effort")) breaks.push("it waits on a model");
	if (!launched(a) || !a.agent) return breaks;
	const saved = savedFor(one);
	const runsSaved = saved.some(id => sameModel(id, runsId(a)));
	const choice = one.account.payWith.some(c => c.harness === a.agent && c.updatedAt !== null);
	// Saving a model is choosing what pays for it: a run in its place paid as it would be is the person's choice too.
	const asSaved = !!saved[0] && !!a.place && plain(payerFor(one, a.agent, a.place, saved[0])) === plain(a.payer);
	const chose = choice || runsSaved || asSaved;
	const [was, is] = [kindOf(b.payer), kindOf(a.payer)];
	if (launched(b)) {
		if (was === "plan" && is === "key" && !chose) breaks.push("what pays moved from a plan to a key");
		// With nothing saved or chosen, the agent is the first something pays for (decideRun's order): no vendor was picked.
		const picked = saved.length > 0 || !!one.chosen.agent;
		if (
			is === "key" &&
			(was === "plan" || was === "key") &&
			vendorOf(b.payer) !== vendorOf(a.payer) &&
			!chose &&
			picked
		)
			breaks.push("what pays moved to another vendor's key");
		if (tierOf(a.runs) > tierOf(b.runs) && !runsSaved) breaks.push("it runs a dearer model nobody saved");
	}
	// Paid as the model it had to run would be: a saved or chosen one as Pay with pays it; a default in its place as
	// the saved model would have been. Where whatPays names nothing for that model, there is nothing to hold it to.
	const had = saved.find(id => sameModel(id, runsId(a))) ?? (a.model === null || !runsSaved ? saved[0] : undefined);
	if (!launched(b) && had && a.place) {
		const expected = payerFor(one, a.agent, a.place, had);
		if (expected !== "nothing" && plain(expected) !== plain(a.payer) && !(choice && runsSaved))
			breaks.push(`it launches where it did not, paid by ${a.payer}, where ${had} is paid by ${expected}`);
	}
	return breaks;
}

export function compare(
	cases: readonly Case[],
	before: readonly Outcome[],
	after: readonly Outcome[],
	encode: (o: Outcome) => string,
): Difference[] {
	const differences: Difference[] = [];
	cases.forEach((one, i) => {
		const [b, a] = [before[i]!, after[i]!];
		if (encode({ ...b, chosen: "" }) === encode({ ...a, chosen: "" })) return;
		differences.push({ one, before: b, after: a, kind: kindOfDifference(b, a), breaks: money(one, b, a) });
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

/** The report: each kind with its count and its smallest cases, then every money breach. Returns whether any breaks. */
export function report(differences: readonly Difference[], say: (line: string) => void, examples = 2): boolean {
	const smallest = (some: readonly Difference[], n: number) =>
		[...some].sort((x, y) => caseSize(x.one) - caseSize(y.one) || x.one.n - y.one.n).slice(0, n);
	const show = (d: Difference) => {
		say(`      case ${d.one.n} (${d.one.role}): ${caseWords(d.one)}`);
		say(`        before: ${outcomeWords(d.before)}`);
		say(`        after:  ${outcomeWords(d.after)}`);
		for (const line of d.breaks) say(`        BREAKS: ${line}`);
	};
	const kinds = new Map<string, Difference[]>();
	for (const d of differences) kinds.set(d.kind, [...(kinds.get(d.kind) ?? []), d]);
	for (const [kind, some] of [...kinds].sort((x, y) => y[1].length - x[1].length)) {
		say(`  ${String(some.length).padStart(7)}  ${kind}`);
		smallest(some, examples).forEach(show);
	}
	const breaking = differences.filter(d => d.breaks.length > 0);
	if (breaking.length) {
		say(`  ${String(breaking.length).padStart(7)}  BREAKING A MONEY INVARIANT`);
		const by = new Map<string, Difference[]>();
		for (const d of breaking)
			for (const line of d.breaks)
				by.set(line.replace(/paid by .*$/, ""), [...(by.get(line.replace(/paid by .*$/, "")) ?? []), d]);
		for (const [line, some] of by) {
			say(`    ${String(some.length).padStart(6)}  ${line}`);
			smallest(some, 1).forEach(show);
		}
	}
	return breaking.length > 0;
}
