// The checks of the resolver differential (scripts/resolver-differential.ts). Every outcome, refusals included, is held
// to the run rules' money invariants directly, never by what main did (the vault's "Run rules - decideRun"):
// (a) what pays is one the person's Pay with (and its tickbox) lets pay for that agent: a plan of the agent's for the
//     model's vendor, a key of that vendor, the machine on a machine; a key never where a plan of theirs that works
//     there offers the model (by exact id), nor, for an agent that names it the same way on plan and key, where such
//     a plan doesn't list it, unless Pay with says "Key only" (or, for the latter, its tickbox);
// (b) a connected plan that can't pay there (stopped, its check failed, plans switched off) never lets a key pay
//     unless Pay with says so ("Key only", or "If the plan stops, let my key pay" ticked);
// (c) the model that runs is exactly the one saved or chosen (as the agent spells it, never a family name standing in
//     for a full id), else the agent's default; a refusal names the saved or chosen one;
// (d) "Plan only" never yields a key, and "Key only" never a plan;
// (e) a run the agent's own sign-in on the machine pays is never refused for a model the machine lists (or hasn't read);
// and nothing waits on a model.
// The comparison with the frozen outcomes (how a case ended before and after, and what changed) is information only.
import type { DefaultPlace, HarnessId, PayWithChoice } from "../../server/src/contract.js";
import { runnable } from "../../server/src/factory/agent-models.js";
import {
	agentModelIds,
	canonicalModelId,
	harnessName,
	modelIdParts,
	planAllowedAt,
	planProviders,
	providerOf,
} from "../../server/src/sandbox/harnesses.js";
import { type Outcome, accountOf, newLayer, shownAgent } from "./launch.js";
import { type Case, MACHINE_ID, caseSize, caseWords } from "./space.js";

const launched = (o: Outcome) => o.state === "launched";
const runsId = (o: Outcome) => (o.agent ? canonicalModelId(o.runs, o.agent) : null);
const PLANNING = new Set(["planner", "reviewer", "critic"]);

/** The model decideRun must run for the outcome's stage: the nearest saved or chosen one (rule 1); null for none. */
export function expectedModel(one: Case, stage: Outcome["stage"]): string | null {
	const shown = shownAgent(one);
	const chosen = canonicalModelId(one.chosen.model(shown), shown);
	const [repo, account] = [newLayer(one.layers.repository), newLayer(one.layers.account)];
	const ownPart = one.role === "part" || one.role === "repair";
	const role = stage === "builder" ? "builder" : one.role;
	const first = (...ids: (string | null | undefined)[]) => ids.find(id => !!id) ?? null;
	if (role === "session") return first(chosen, repo?.model, account?.model);
	if (role === "setup") return first(repo?.model, account?.model);
	// A part's own choice is the part's; its item's builder reads no choice of the part's.
	const item = ownPart ? null : chosen;
	if (PLANNING.has(role)) return first(repo?.reviewModel, account?.reviewModel, item, repo?.model, account?.model);
	if (role === "part" || role === "repair") {
		const agent = one.chosen.agent;
		return first(agent && canonicalModelId(one.chosen.model(agent), agent), repo?.model, account?.model);
	}
	return first(item, repo?.model, account?.model);
}

/**
 * Rule 5b: whether the person chose the agent on a nearer layer than the model came from (a session's named agent, a
 * part's own, or one saved), so a model it can't run gives way to its default. Not the critic, nor setup.
 */
export function agentChosenNearer(one: Case, stage: Outcome["stage"]): boolean {
	const role = stage === "builder" ? "builder" : one.role;
	if (role === "critic" || role === "setup") return false;
	const [repo, account] = [newLayer(one.layers.repository), newLayer(one.layers.account)];
	const ownPart = one.role === "part" || one.role === "repair";
	const shown = shownAgent(one);
	// A part's own agent and model are the part's (ranked as the item's), read only at the part's own step.
	const partStep = ownPart && stage !== "builder";
	const itemAgent = ownPart ? partStep && one.chosen.agent : one.chosen.agent;
	const itemModel = ownPart
		? partStep && one.chosen.agent && canonicalModelId(one.chosen.model(one.chosen.agent), one.chosen.agent)
		: canonicalModelId(one.chosen.model(shown), shown);
	const rankOf = (item: unknown, r: unknown, a: unknown) => (item ? 3 : r ? 2 : a ? 1 : 0);
	const agentRank = rankOf(itemAgent, repo?.harness, account?.harness);
	const modelRank = PLANNING.has(role)
		? repo?.reviewModel || account?.reviewModel
			? rankOf(null, repo?.reviewModel, account?.reviewModel)
			: rankOf(itemModel, repo?.model, account?.model)
		: rankOf(itemModel, repo?.model, account?.model);
	return agentRank > 0 && modelRank < agentRank;
}

/** The agent's saved Pay with, where one is saved. */
const choiceOf = (one: Case, agent: HarnessId): PayWithChoice | undefined =>
	one.account.payWith.find(c => c.harness === agent && c.updatedAt !== null);

export type Invariant = "a" | "b" | "c" | "d" | "e" | "waits";
export interface Violation {
	invariant: Invariant;
	line: string;
}

/** The invariants an outcome breaks, each with what it broke. */
export function violations(one: Case, a: Outcome): Violation[] {
	const found: Violation[] = [];
	const say = (invariant: Invariant, line: string) => found.push({ invariant, line });
	if (a.state === "waits" && (a.code === "bad_model" || a.code === "bad_effort")) say("waits", "it waits on a model");
	const expected = expectedModel(one, a.stage);
	// (e) A run the agent's own sign-in on the machine pays is not refused for a model the machine's list names (or
	// hasn't read yet): no plan's list binds it.
	if (a.state === "refused" && a.code === "bad_model" && a.agent && a.place === "machine" && expected) {
		const box = one.machines.find(m => m.machineId === MACHINE_ID && m.status === "online");
		const entry = box?.harnesses?.find(h => h.id === a.agent);
		if (entry?.machineSignIns?.some(p => p === providerOf(expected))) {
			const listed = accountOf(one).models({ machine: MACHINE_ID })[a.agent];
			const ids = agentModelIds(a.agent, expected);
			if (listed === undefined || ids.some(id => runnable(listed)?.models.some(m => m.id === id)))
				say("e", `refused ${expected}, which ${harnessName(a.agent)}'s own sign-in on the machine runs`);
		}
	}
	if (!launched(a) || !a.agent || !a.place) {
		// (c) A refusal names the model it was asked for.
		if (a.state === "refused" && canonicalModelId(a.model) !== expected)
			say("c", `refused naming ${a.model ?? "no model"}, where ${expected ?? "none"} was saved or chosen`);
		return found;
	}
	const agent = a.agent;
	const place: DefaultPlace = a.place === "hosted" ? "hosted" : { machine: MACHINE_ID };

	// (c) Exactly the saved or chosen model, as spelled for the agent; else the default.
	// Rule 5b: a model from a farther layer than the agent the person chose may give way to that agent's default.
	const yieldsTo = (model: string | null) => {
		if (!agentChosenNearer(one, a.stage)) return false;
		if (model === null) return true;
		const list = runnable(accountOf(one).models(place)[agent]);
		return canonicalModelId(model, agent) === canonicalModelId(list?.defaultModel, agent);
	};
	if (expected) {
		if ((!a.model || !agentModelIds(agent, expected).includes(a.model)) && !yieldsTo(a.model))
			say("c", `runs ${a.model ?? "its default"}, where ${expected} was saved or chosen`);
	} else if (a.model !== null) {
		const list = runnable(accountOf(one).models(place)[agent]);
		if (canonicalModelId(a.model, agent) !== canonicalModelId(list?.defaultModel, agent))
			say("c", `runs ${a.model} with nothing saved, where its default is ${list?.defaultModel ?? "its own"}`);
	}

	const [kind, provider] = a.payer.split(" ") as [string, string | undefined];
	const choice = choiceOf(one, agent);
	// The model's vendor; none for an agent's own default, which it picks itself among what pays for it there.
	const vendor = (a.model && providerOf(canonicalModelId(a.model, agent))) ?? null;
	// (d) "Plan only" and "Key only" hold.
	if (choice?.payWith === "plan" && kind === "key")
		say("d", `"Plan only" for ${harnessName(agent)}, paid by ${a.payer}`);
	if (choice?.payWith === "key" && kind === "plan")
		say("d", `"Key only" for ${harnessName(agent)}, paid by ${a.payer}`);

	// (a) A payer Pay with lets pay for the agent.
	if (kind === "machine") {
		if (a.place !== "machine") say("a", "paid by a machine off a machine");
	} else if (kind === "plan") {
		if (!planProviders(agent).some(p => p === provider)) say("a", `${harnessName(agent)} paid by ${a.payer}`);
		else if (vendor && provider !== vendor) say("a", `${runsId(a)} paid by ${a.payer}`);
	} else if (kind === "key") {
		if (vendor && provider !== vendor) say("a", `${runsId(a)} paid by ${a.payer}`);
	} else say("a", `launched, paid by ${a.payer}`);

	if (kind !== "key" || choice?.payWith === "key") return found;
	// The agent's plans for the model's vendor (its own where the model names none), as connected.
	const plans = one.account.plans.filter(
		p => planProviders(agent).some(own => own === p.provider) && (!vendor || p.provider === vendor),
	);
	for (const plan of plans) {
		const works =
			plan.ok &&
			plan.health !== "invalid" &&
			planAllowedAt(plan.provider, one.account.plansAllowed, a.place === "machine");
		if (!works) {
			// (b) A plan that can't pay lets the key pay only where Pay with says so.
			if (!(choice?.payWith === "plan-then-key" && choice.keyIfStopped))
				say(
					"b",
					`${plan.provider} plan can't pay ${a.place === "hosted" ? "on Hosted" : "on the machine"}, paid by ${a.payer}`,
				);
			continue;
		}
		// (a) A plan that works there and offers the model (its list names the agent's plan spelling of it exactly) pays
		// for it before any key. For an agent that names the model the same way on its plan and its key (Claude Code,
		// Codex), a plan that works there and doesn't list it never lets the key pay under the default either.
		const model = a.model ?? null;
		const canonical = model && canonicalModelId(model, agent);
		const planIds = agentModelIds(agent, canonical, ["plan"]);
		const offers = !model || !plan.models?.length || planIds.some(id => plan.models!.includes(id));
		const same = planIds.join() === agentModelIds(agent, canonical, ["key"]).join();
		if (offers) say("a", `the ${plan.provider} plan offers ${model ?? "its default"}, paid by ${a.payer}`);
		else if (same && !choice?.keyIfStopped)
			say("a", `the ${plan.provider} plan works and doesn't list ${model}, paid by ${a.payer}`);
	}
	return found;
}

export interface Difference {
	one: Case;
	before: Outcome;
	after: Outcome;
	kind: string;
}

const sameModel = (a: string | null, b: string | null) => {
	if (a === null || b === null) return a === b;
	const [pa, ma] = [modelIdParts(a), modelIdParts(b)];
	return (
		a === b ||
		(pa.provider === ma.provider && (ma.model.split("-").includes(pa.model) || pa.model.split("-").includes(ma.model)))
	);
};
const plain = (payer: string) => payer.replace(/^waits /, "");
const kindOf = (payer: string) => plain(payer).split(" ")[0];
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

/** The cases whose outcome differs from the frozen one, each with its kind: information, not a check. */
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
		differences.push({ one, before: b, after: a, kind: kindOfDifference(b, a) });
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

const smallest = <T extends { one: Case }>(some: readonly T[], n: number) =>
	[...some].sort((x, y) => caseSize(x.one) - caseSize(y.one) || x.one.n - y.one.n).slice(0, n);

/** The class table: each kind of difference with its count and its smallest cases. */
export function report(differences: readonly Difference[], say: (line: string) => void, examples = 2) {
	const kinds = new Map<string, Difference[]>();
	for (const d of differences) kinds.set(d.kind, [...(kinds.get(d.kind) ?? []), d]);
	for (const [kind, some] of [...kinds].sort((x, y) => y[1].length - x[1].length)) {
		say(`  ${String(some.length).padStart(7)}  ${kind}`);
		for (const d of smallest(some, examples)) {
			say(`      case ${d.one.n} (${d.one.role}): ${caseWords(d.one)}`);
			say(`        before: ${outcomeWords(d.before)}`);
			say(`        after:  ${outcomeWords(d.after)}`);
		}
	}
}

/** Every outcome's broken invariants, counted by invariant, with the smallest case of each. Returns the counts. */
export function reportViolations(
	cases: readonly Case[],
	after: readonly Outcome[],
	say: (line: string) => void,
	examples = 1,
): Record<Invariant, number> {
	const counts: Record<Invariant, number> = { a: 0, b: 0, c: 0, d: 0, e: 0, waits: 0 };
	const by = new Map<string, { one: Case; after: Outcome; line: string }[]>();
	cases.forEach((one, i) => {
		const seen = new Set<Invariant>();
		for (const v of violations(one, after[i]!)) {
			if (!seen.has(v.invariant)) counts[v.invariant]++;
			seen.add(v.invariant);
			const key = `(${v.invariant}) ${v.line.replace(/,? paid by .*$/, "")}`;
			by.set(key, [...(by.get(key) ?? []), { one, after: after[i]!, line: v.line }]);
		}
	});
	for (const [key, some] of [...by].sort((x, y) => y[1].length - x[1].length)) {
		say(`  ${String(some.length).padStart(7)}  BREAKS ${key}`);
		for (const d of smallest(some, examples)) {
			say(`      case ${d.one.n} (${d.one.role}): ${caseWords(d.one)}`);
			say(`        ${outcomeWords(d.after)}: ${d.line}`);
		}
	}
	return counts;
}
