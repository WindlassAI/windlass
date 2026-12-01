// cd server && npx tsx ../scripts/resolver-differential.ts
//
// The resolver against what it did before: for a fixed sample of cases (what an account connected, what it saved and
// chose, the role, the place) the run the resolver gives and what the launch does with it, compared with the same
// frozen from main. Every difference must be in a named class and keep the global invariants; anything else fails.
// It guards the step that makes the resolver read one saved model, spell it for the agent that runs, and let a saved
// default give way: that step points resolver-differential/after.ts at the new function and reads this report.
//
// What is where (scripts/resolver-differential/):
// - space.ts     the cases: the dimensions, the sample, each case in words;
// - after.ts     the resolver judged, behind the few questions the server asks of it (today main's own functions);
// - launch.ts    what happens to a case: the resolver's run, then the launch as each call site judges it
//                (`availability` with the role, `checkRunPlace`, `windlassLaunchProblem`, `chosenModel`,
//                `checkItemEffort`, `criticUnpaid`, then `whatPays`), as launched / waits / refused with a code;
// - classes.ts   the classes, each an invariant a program checks, and the global invariants;
// - before.json.gz, before.json   the frozen outcomes, and what they were frozen from.
//
// "Before" is data, not code: an outcome per case, as main gave it at the commit before.json names. It is regenerated
// only on purpose: `npx tsx ../scripts/resolver-differential.ts --freeze "<why>"`, which refuses unless after.ts still
// answers with main's resolver (`AFTER`) and server/src has no uncommitted change, so the data always belongs to one
// commit. The check fails where the data's digest, the case space or the sample differ from what before.json records,
// so a changed space or a swapped file cannot pass unseen. A change that means to alter what launches or what pays
// freezes it again and says why; any other change that makes a difference here has changed more than it meant to.
//
// The classes the step is expected to produce, and why each is intended (classes.ts holds the invariants):
// 1. "a saved model or effort the place does not take gives way". Today only Windlass's saved model gives way where
//    its list lacks it; another agent's saved model goes to launch as saved and is refused there (hosted: bad_model)
//    or waits for ever on its machine. The rule is one for every agent: a saved default gives way, a choice is judged.
// 2. "a saved model runs in the spelling the place offers, not the default". Today a saved id is compared as it was
//    typed, so Windlass's `openai/x` falls to the default once its key no longer lists it though the plan lists `x`,
//    and a plan's `x` where only the key pays. Read as one id, the model runs wherever the agent can name it.
// 3. Not a class: an agent running the model saved for ANOTHER agent. It can move a run to a key or to a dearer model
//    with nobody having chosen that, so it waits for the steps where the person sees the model they picked.
// 4. Not a class either: another agent's planner or reviewer running the planning model saved for Windlass.
// 5. "the effort follows the model it was saved beside". An effort saved with a model goes where that model gives
//    way, and comes with it where another agent runs it and takes it.
// 6. "a saved model that does not take the effort the person chose gives way". An effort chosen for the item is kept
//    and judged; a saved model that does not list it does not run, so the choice meets a model that may take it.
// 7. "a step whose builder now starts is reached". A reviewer, a critic, a part or a repair of an item whose builder was
//    refused under class 1 now exists, and ends by its own rules: it launches, or is refused for its own reason.
// 8. "a wait with no end is a refusal said at once, for the same reason", and "not launched both times, for the same
//    reason". Where a run launches neither before nor after, at the same step with the same code, the model it would
//    have run may differ: nobody sees one.
// 9. "a part is placed by its own agent's list". Placement judged a part's or a repair's model against Windlass's list
//    whatever agent ran it, so another agent's own model was not placed; it now reads that agent's list at the place.
// Money, held on every difference whatever its class: what pays moves from a plan to a key only by the person's word
// (a Pay with choice they saved, or a model they saved in a key's own spelling); a key's pick does not leave its key;
// and no run moves to a dearer model than it ran unless the person saved that model for that agent. A run that did not
// launch and now does (or waits on another model) is paid as the model it runs would be: a model saved for its agent
// by that model's provider; where a saved model gave way, by what would have paid that model (the account's own agent's
// model its list lacks gives way as it always did, to what pays for its default). For a step reached because its
// builder now starts, the builder's own change must be in a class too.
// Not expected from that step, so in no class: a change of agent (choosing the agent from the model is the step after),
// a change of place, and any launch that worked becoming a refusal. Since the earlier run of this comparison two of
// its classes went with main: the summary has no run of its own now, and setup runs the connected agent, so neither
// reads "the Windlass model" any more.
//
// What the launch here leaves out: a machine that is offline or full, the demo, an environment build, a plan's
// parallel-turn cap, "use my key" once, an item filed from another surface, and the wording of every sentence (codes
// are compared, not words). `availability` is asked with the case's role, as placement and the default ask it; the
// session launch itself asks "quick" for every step of an item.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import type { RunContext, RunRole } from "../server/src/factory/resolve-run.js";
import { machineHarness } from "../server/src/sandbox/harnesses.js";
import { AFTER, type Lists, type Resolver, type Run, main, resolver } from "./resolver-differential/after.js";
import { CLASSES, compare, report } from "./resolver-differential/classes.js";
import { type Outcome, decode, encode, listedAt, outcomeOf, payerAt } from "./resolver-differential/launch.js";
import { type Case, SAMPLE, SPACE_HASH, TOTAL, caseOf, uncoveredPairs } from "./resolver-differential/space.js";

const DATA = fileURLToPath(new URL("./resolver-differential/before.json.gz", import.meta.url));
const MANIFEST = fileURLToPath(new URL("./resolver-differential/before.json", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

interface Manifest {
	/** The commit of main the outcomes were computed at, and why they were frozen then. */
	frozenFrom: string;
	why: string;
	space: string;
	total: number;
	cases: number;
	sha256: string;
	/** How the cases ended, for a reader of the diff when it is frozen again. */
	outcomes: Record<string, number>;
}

const started = Date.now();
const cases: Case[] = Array.from({ length: SAMPLE }, (_, n) => caseOf(n));
const outcomesOf = (under: Resolver, some: readonly Case[] = cases): Outcome[] =>
	some.map(one => outcomeOf(one, under));
const tally = (outcomes: readonly Outcome[]) => {
	const counts: Record<string, number> = {};
	for (const o of outcomes) {
		const key = o.state === "launched" ? "launched" : `${o.state}: ${o.code}`;
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return Object.fromEntries(Object.entries(counts).sort());
};

const freeze = process.argv.indexOf("--freeze");
if (freeze >= 0) {
	const why = process.argv[freeze + 1];
	assert.ok(why && !why.startsWith("--"), 'say why: --freeze "<why the frozen outcomes are replaced>"');
	assert.equal(
		AFTER,
		"main",
		"the outcomes are frozen from main's resolver: check out the commit to freeze, not this one",
	);
	assert.equal(
		git("status", "--porcelain", "--", "server/src"),
		"",
		"server/src has uncommitted changes: commit or drop them first",
	);
	const outcomes = outcomesOf(main);
	const texts = outcomes.map(encode);
	const distinct = [...new Set(texts)];
	const place = new Map(distinct.map((text, i) => [text, i]));
	const data = gzipSync(JSON.stringify({ outcomes: distinct, cases: texts.map(text => place.get(text)!) }), {
		level: 9,
	});
	const manifest: Manifest = {
		frozenFrom: git("rev-parse", "HEAD"),
		why,
		space: SPACE_HASH,
		total: TOTAL,
		cases: SAMPLE,
		sha256: digest(data),
		outcomes: tally(outcomes),
	};
	writeFileSync(DATA, data);
	writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, "\t")}\n`);
	console.log(
		`froze ${SAMPLE} outcomes (${distinct.length} distinct, ${data.length} bytes) from ${manifest.frozenFrom}`,
	);
	process.exit(0);
}

// The frozen outcomes, and that they are the ones recorded for this space.
const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
const data = readFileSync(DATA);
assert.equal(digest(data), manifest.sha256, "before.json.gz is not the file before.json records");
assert.equal(
	manifest.space,
	SPACE_HASH,
	"the case space changed since the outcomes were frozen: freeze them again, on purpose",
);
assert.equal(manifest.cases, SAMPLE);
const frozen = JSON.parse(gunzipSync(data).toString("utf8")) as { outcomes: string[]; cases: number[] };
const before = frozen.cases.map(i => decode(frozen.outcomes[i]!));
assert.equal(before.length, SAMPLE);
assert.deepEqual(tally(before), manifest.outcomes, "the frozen outcomes are not the ones before.json counts");
assert.deepEqual(uncoveredPairs(), [], "the sample leaves a pair of values out");

// The classes cannot pass by saying nothing. Each is tried with a stand-in resolver, judged against main's resolver as
// it is now (not the frozen outcomes): one that makes only that class's difference, and where a look-alike exists one
// that makes a difference a person would not expect, which must end in no class or break a global invariant.
{
	const some = cases.filter((_, n) => n % 9 === 0);
	// A stand-in for a class presupposes the resolver the outcomes were frozen from: once the resolver judged makes those
	// differences itself, the frozen comparison below tries the classes, and only the look-alikes are tried here.
	const stands = AFTER === "main";
	const was = outcomesOf(main, some);
	const yields = (run: Run, lists: Lists): Run => {
		const list = lists(run.place === "hosted" ? "hosted" : run.place)[run.agent];
		const gone = !!machineHarness(run.agent) && !!run.model && run.sources.model !== "item" && !!list;
		if (!gone || list.models.some(m => m.id === run.model)) return run;
		return { ...run, model: null, ...(run.sources.effort !== "item" && { effort: null }) };
	};
	const givesWay: Resolver = {
		...main,
		filed(layers, connections, role, choice, lists) {
			const found = main.filed(layers, connections, role, choice, lists);
			return { ...found, run: yields(found.run, lists) };
		},
		placed: (context, role, lists, at, known, machine) =>
			yields(main.placed(context, role, lists, at, known, machine), lists),
		part: (context, task, role, lists, at, known) => yields(main.part(context, task, role, lists, at, known), lists),
	};
	if (stands) {
		const gave = compare(some, was, outcomesOf(givesWay, some), encode);
		assert.ok(gave.length > 0, "the stand-in that gives way changed nothing");
		if (gave.some(d => d.class === null || d.breaks.length)) report(gave, line => console.log(line));
		const names = new Set(gave.map(d => d.class));
		const allowed = [CLASSES[0]!.name, CLASSES[1]!.name, CLASSES[2]!.name, CLASSES[6]!.name];
		assert.ok(names.has(CLASSES[0]!.name), "nothing gave way");
		assert.deepEqual(
			[...names].filter(name => name === null || !allowed.includes(name)),
			[],
			"giving way is its own class, the steps it lets through, a chosen effort met, and refusals unchanged",
		);
		assert.deepEqual(
			gave.filter(d => d.breaks.length),
			[],
			"giving way breaks no global invariant",
		);
	}
	// One that reads Windlass's saved model as one id (its plan's `x` and its key's `openai/x` are one model) changes
	// only runs that were on the default, and what pays may change with the spelling: the second class, and no other.
	const respelled = (run: Run, context: RunContext, lists: Lists): Run => {
		const list = lists(run.place === "hosted" ? "hosted" : "any-machine")[run.agent];
		// Not where the person chose an effort: the model that then runs may not take it, and a launch that worked would
		// be refused, which the comparison rightly fails. The step itself has to settle that case.
		if (machineHarness(run.agent) || run.model !== null || !list || list.standIn || run.sources.effort === "item")
			return run;
		for (const layer of [context.repository, context.account]) {
			const saved = layer?.model;
			// From the key's spelling to the plan's only: the other way is a plan's pick paid by a key, which no class allows.
			const other = saved?.startsWith("openai/") ? saved.slice(7) : null;
			if (other && list.models.some(m => m.id === other)) return { ...run, model: other, effort: null };
		}
		return run;
	};
	const oneId: Resolver = {
		...main,
		filed(layers, connections, role, choice, lists) {
			const found = main.filed(layers, connections, role, choice, lists);
			return found.run.sources.model === "item" ? found : { ...found, run: respelled(found.run, found.context, lists) };
		},
	};
	if (stands) {
		const spelled = compare(some, was, outcomesOf(oneId, some), encode);
		assert.ok(
			spelled.some(d => d.class === CLASSES[3]!.name),
			"the stand-in that reads one id changed nothing",
		);
		if (spelled.some(d => d.class === null || d.breaks.length)) report(spelled, line => console.log(line));
		assert.deepEqual(
			spelled.filter(d => d.class === null || d.breaks.length),
			[],
			"reading one id breaks nothing",
		);
	}
	// The three classes left: each has a stand-in that makes only its difference (the positive case), and a twin that
	// makes one a person would not expect (the negative case), which must end in no class.
	type Change = (run: Run, context: RunContext, role: RunRole, lists: Lists) => Run;
	const changed = (change: Change): Resolver => ({
		...main,
		filed(layers, connections, role, choice, lists) {
			const found = main.filed(layers, connections, role, choice, lists);
			return { ...found, run: change(found.run, found.context, role, lists) };
		},
		placed: (context, role, lists, at, known, machine) =>
			change(main.placed(context, role, lists, at, known, machine), context, role, lists),
		part: (context, task, role, lists, at, known) =>
			change(main.part(context, task, role, lists, at, known), context, role, lists),
	});
	const listOf = (run: Run, lists: Lists) => lists(run.place === "hosted" ? "hosted" : "any-machine")[run.agent];
	/** A saved id as the list spells it: as saved, without its provider, or with OpenAI's. */
	const spelt = (saved: string | null | undefined, ids: string[]) =>
		saved ? [saved, saved.replace(/^[^/]+\//, ""), `openai/${saved}`].find(id => ids.includes(id)) : undefined;
	const untouched = (run: Run) => run.model !== null || run.sources.effort === "item";
	const judged = (name: string, under: Resolver, allowed: readonly string[], must: string | null) => {
		if (must !== null && !stands) return;
		// A stand-in for a class makes its change only where the run then launches, as a resolver that holds a saved
		// model to what pays would: a model in the list is not paid for under every Pay with choice or on every machine.
		const made = outcomesOf(under, some).map((o, i) => (must === null || o.state === "launched" ? o : was[i]!));
		const found = compare(some, was, made, encode);
		const names = new Set(found.map(d => d.class));
		// A look-alike is caught where any of its differences is in no class or breaks an invariant.
		if (must === null) {
			assert.ok(names.has(null) || found.some(d => d.breaks.length > 0), `${name}: passed the comparison`);
			return;
		}
		assert.ok(names.has(must), `${name}: nothing landed in ${must}`);
		const strays = found.filter(d => d.class === null || !allowed.includes(d.class) || d.breaks.length > 0);
		if (strays.length) report(strays, line => console.log(line));
		assert.deepEqual(
			strays,
			[],
			`${name}: a difference in a class it should not reach, in none, or breaking an invariant`,
		);
	};
	const [gaveWay, reached, , , effort, , same] = CLASSES.map(c => c.name) as [
		string,
		string,
		string,
		string,
		string,
		string,
		string,
	];
	// A look-alike: Windlass, on its default, runs the model saved for another agent (`machineModel`). No class takes
	// that: a model nobody saved for this agent must not arrive unseen.
	const others: Change = (run, context, _role, lists) => {
		const list = listOf(run, lists);
		if (machineHarness(run.agent) || untouched(run) || !list || list.standIn) return run;
		const ids = list.models.map(m => m.id);
		const model = [context.repository, context.account].map(layer => spelt(layer?.machineModel, ids)).find(Boolean);
		// Only a plan's own spelling: a key's model in the list is not paid for under every Pay with choice, and a
		// launch that worked would be refused. The step itself has to hold a saved model to what pays, not to the list alone.
		return model && !model.includes("/") ? { ...run, model, effort: null } : run;
	};
	judged("another agent's model", changed(others), [], null);
	// The twin runs a listed model nobody saved.
	const unsaved: Change = (run, _context, _role, lists) => {
		const list = listOf(run, lists);
		const model = list?.models.map(m => m.id).find(id => id !== list.defaultModel && id !== "default");
		return machineHarness(run.agent) || untouched(run) || !list || list.standIn || !model ? run : { ...run, model };
	};
	judged("a model nobody saved", changed(unsaved), [], null);
	// The planning model, as another agent's own list spells it.
	const plans =
		(roles: readonly RunRole[]): Change =>
		(run, context, role, lists) => {
			const list = lists(run.place === "hosted" ? "hosted" : run.place)[run.agent];
			if (!machineHarness(run.agent) || !roles.includes(role) || run.sources.effort === "item" || !list) return run;
			if (run.sources.model === "item") return run;
			const ids = list.models.map(m => m.id);
			const model = [context.repository, context.account].map(layer => spelt(layer?.reviewModel, ids)).find(Boolean);
			return model && model !== run.model ? { ...run, model, effort: null } : run;
		};
	// A look-alike: another agent's planner or reviewer, or its builder, runs the planning model saved for Windlass.
	judged(
		"the planning model for another agent",
		changed(plans(["planner", "reviewer", "builder", "part", "repair"])),
		[],
		null,
	);
	// A saved effort goes, where the person chose none.
	const drops: Change = run => (run.sources.effort === "item" || run.effort === null ? run : { ...run, effort: null });
	judged("the effort", changed(drops), [effort, gaveWay, reached, same], effort);
	// The twin runs an effort nobody saved.
	const invents: Change = run =>
		run.sources.effort === "item" || run.model === null ? run : { ...run, effort: "low" };
	judged("an effort nobody saved", changed(invents), [effort, gaveWay, reached, same], null);

	const breaks: Resolver = {
		...main,
		filed(layers, connections, role, choice, lists) {
			const found = main.filed(layers, connections, role, choice, lists);
			return { ...found, run: { ...found.run, model: "model-no-list-has" } };
		},
	};
	const broke = compare(some, was, outcomesOf(breaks, some), encode);
	assert.ok(
		report(broke, () => {}),
		"a resolver that breaks launches passed the comparison",
	);
	assert.ok(broke.some(d => d.breaks.includes("it launched before and does not launch after")));
}

const after = outcomesOf(resolver);
const differences = compare(cases, before, after, encode, {
	// As each step is launched: an item's builder as a Quick one, setup as an interactive session.
	payer: (one, outcome, model) =>
		payerAt(
			one,
			outcome.agent!,
			outcome.place!,
			outcome.stage === "builder" ? "quick" : one.role === "setup" ? "session" : one.role,
			model,
		),
	listed: (one, outcome, model) => listedAt(one, outcome.agent!, outcome.place!, model),
	builder: one => outcomeOf(one, resolver, "builder"),
});
console.log(
	`${SAMPLE} of ${TOTAL} cases, frozen from ${manifest.frozenFrom.slice(0, 8)}, against ${AFTER}: ${differences.length} differ (${((Date.now() - started) / 1000).toFixed(0)} s)`,
);
const failed = report(differences, line => console.log(line));
if (AFTER === "main") assert.equal(differences.length, 0, "main's resolver no longer gives what was frozen from it");
assert.ok(!failed, "a difference is in no class, or breaks a global invariant");
console.log("ok  every difference from the frozen outcomes is in a named class and keeps the global invariants");
