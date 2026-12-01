// cd server && npx tsx ../scripts/resolver-differential.ts
//
// decideRun held to the run rules' money invariants: for a fixed sample of cases (what an account connected, what it
// saved and chose, the role, the place) the run decideRun gives or what it is refused for, each outcome checked
// directly (classes.ts: the payer is one Pay with allows, a plan that can't pay never lets a key pay unless chosen, the
// model is exactly the saved or chosen one, "Plan only" and "Key only" hold). Any breach fails. The differences from
// the outcomes frozen from main are reported by kind, as information only: behaviour may differ where the rules say so.
//
// What is where (scripts/resolver-differential/):
// - space.ts     the cases: the dimensions, the sample, each case in words;
// - launch.ts    what happens to a case: decideRun for its role, the item's builder first, as launched or refused;
// - classes.ts   the money invariants, and the kinds of difference;
// - before.json.gz, before.json   the frozen outcomes, and what they were frozen from.
//
// "Before" is data, not code: an outcome per case, as the tree gave it at the commit before.json names. It is frozen
// again only on purpose, from a commit with no uncommitted change in server/src:
// `npx tsx ../scripts/resolver-differential.ts --freeze "<why>"`. The check fails where the data's digest, the case
// space or the sample differ from what before.json records.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { compare, report, reportViolations } from "./resolver-differential/classes.js";
import { type Outcome, decode, encode, outcomeOf } from "./resolver-differential/launch.js";
import {
	type Case,
	EXTRA_SAMPLE,
	SAMPLE,
	SPACE_HASH,
	TOTAL,
	caseOf,
	extraCaseOf,
	uncoveredPairs,
} from "./resolver-differential/space.js";

const DATA = fileURLToPath(new URL("./resolver-differential/before.json.gz", import.meta.url));
const MANIFEST = fileURLToPath(new URL("./resolver-differential/before.json", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

interface Manifest {
	frozenFrom: string;
	why: string;
	space: string;
	total: number;
	cases: number;
	sha256: string;
	outcomes: Record<string, number>;
}

const started = Date.now();
const cases: Case[] = Array.from({ length: SAMPLE }, (_, n) => caseOf(n));
const tally = (outcomes: readonly Outcome[]) => {
	const counts: Record<string, number> = {};
	for (const o of outcomes) {
		const key = o.state === "launched" ? "launched" : `${o.state}: ${o.code}`;
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return Object.fromEntries(Object.entries(counts).sort());
};
const after = cases.map(one => outcomeOf(one));

const freeze = process.argv.indexOf("--freeze");
if (freeze >= 0) {
	const why = process.argv[freeze + 1];
	assert.ok(why && !why.startsWith("--"), 'say why: --freeze "<why the frozen outcomes are replaced>"');
	assert.equal(git("status", "--porcelain", "--", "server/src"), "", "server/src has uncommitted changes");
	const texts = after.map(encode);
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
		outcomes: tally(after),
	};
	writeFileSync(DATA, data);
	writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, "\t")}\n`);
	console.log(`froze ${SAMPLE} outcomes (${distinct.length} distinct) from ${manifest.frozenFrom}`);
	process.exit(0);
}

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
const data = readFileSync(DATA);
assert.equal(digest(data), manifest.sha256, "before.json.gz is not the file before.json records");
assert.equal(manifest.space, SPACE_HASH, "the case space changed since the outcomes were frozen: freeze them again");
assert.equal(manifest.cases, SAMPLE);
const frozen = JSON.parse(gunzipSync(data).toString("utf8")) as { outcomes: string[]; cases: number[] };
const before = frozen.cases.map(i => decode(frozen.outcomes[i]!));
assert.deepEqual(tally(before), manifest.outcomes, "the frozen outcomes are not the ones before.json counts");
assert.deepEqual(uncoveredPairs(), [], "the sample leaves a pair of values out");

const differences = compare(cases, before, after, encode);
console.log(
	`${SAMPLE} of ${TOTAL} cases, frozen from ${manifest.frozenFrom.slice(0, 8)}: ${differences.length} differ (information only)`,
);
console.log(`  after: ${JSON.stringify(tally(after))}`);
const examples = Number(process.env.WLP_DIFF_EXAMPLES ?? 1);
report(differences, line => console.log(line), examples);

// The invariants, on every outcome: the frozen sample's, and a walk over what the frozen space predates.
const extra = Array.from({ length: EXTRA_SAMPLE }, (_, n) => extraCaseOf(n));
const all = [...cases, ...extra];
console.log(`invariants on ${all.length} outcomes (${EXTRA_SAMPLE} beyond the frozen space):`);
const counts = reportViolations(all, [...after, ...extra.map(one => outcomeOf(one))], line => console.log(line));
console.log(`  violations by invariant: ${JSON.stringify(counts)} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
assert.ok(
	Object.values(counts).every(n => n === 0),
	"an outcome breaks a money invariant",
);
console.log("ok  no outcome breaks a money invariant");
