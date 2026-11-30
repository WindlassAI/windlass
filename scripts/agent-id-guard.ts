// node scripts/agent-id-guard.ts [--update]
//
// The platform and the screens decide by the capability flags on an agent's record (`capabilitiesOf`,
// `usesAccountModels`, `machineHarness` in server/src/sandbox/harnesses.ts), never by comparing an agent's id, so one
// shared path serves every agent. This guard finds such comparisons. Those already in the code are listed in
// agent-id-baseline.json; a new one fails, and so does a listed one that is gone, so the list only shrinks.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const IDS = ["windlass", "claude", "codex", "opencode"];
const ROOTS = ["server/src/", "web/src/", "runner/src/", "cli/src/"];
/** Files where the ids are data, not decisions. */
const ALLOWED: Record<string, string> = {
	"server/src/sandbox/harnesses.ts": "the agents' records: the one place that turns an id into capabilities",
};
/** Tests and the web's mock API pin one agent to set up a case; nothing ships from them. */
const SKIPPED = /(\.test\.tsx?|\.spec\.tsx?|\.d\.ts)$|(^|\/)__tests__\/|^web\/src\/api\/mock[^/]*\.ts$/;
/**
 * Names whose values share a word with an agent id and mean something else: a capability's value (`events`,
 * `resume`), the kind of a timeline item, the command sandbox, who signs a webhook, who pays for a model, an issue
 * label, a model's provider. Comparing those is not choosing by agent.
 */
const OTHER_FIELDS = new Set(
	"events resume kind sandbox commands commandSandbox signer payer label labels title provider source".split(" "),
);
/** Whether a compared operand is one of those: by its last property, or by a call's own name and arguments. */
function otherField(operand: string | undefined): boolean {
	const text = operand?.replace(/!$/, "") ?? "";
	const names = text.endsWith(")") ? text.match(/[\w$]+/g) : text.match(/[\w$]+$/);
	return !!names?.some(name => OTHER_FIELDS.has(name));
}

/**
 * The source with comments and the text of strings blanked, offsets and lines kept. A string that is exactly an agent
 * id stays, written with double quotes; code inside a template's `${}` is read as code.
 */
export function mask(source: string): string {
	const out = source.split("");
	// The brace depth at which each open template's `${` began.
	const templates: number[] = [];
	let i = 0,
		depth = 0;
	const at = (k = 0) => source[i + k] ?? "";
	const blank = (from: number, to: number) => {
		for (let k = from; k < to; k++) if (out[k] !== "\n") out[k] = " ";
	};
	const literal = (quote: string, opened = true) => {
		const open = i;
		const start = ++i;
		let whole = opened;
		while (i < source.length && at() !== quote) {
			if (at() === "\\") {
				i += 2;
				continue;
			}
			if (at() === "\n" && quote !== "`") break;
			if (quote === "`" && at() === "$" && at(1) === "{") {
				blank(opened ? start : open, i);
				templates.push(depth++);
				i += 2;
				return;
			}
			i++;
		}
		whole &&= at() === quote;
		if (whole && IDS.includes(source.slice(start, i))) out[open] = out[i] = '"';
		else blank(opened ? start : open, i);
		i++;
	};
	while (i < source.length) {
		const ch = at();
		if (ch === "/" && at(1) === "/") {
			const from = i;
			while (i < source.length && at() !== "\n") i++;
			blank(from, i);
		} else if (ch === "/" && at(1) === "*") {
			const from = i;
			i += 2;
			while (i < source.length && !(at() === "*" && at(1) === "/")) i++;
			i += 2;
			blank(from, i);
		} else if (ch === '"' || ch === "'" || ch === "`") literal(ch);
		else if (ch === "{") {
			depth++;
			i++;
		} else if (ch === "}") {
			depth--;
			// The end of a template's `${}`: the template goes on from here.
			if (templates.at(-1) === depth) {
				templates.pop();
				literal("`", false);
			} else i++;
		} else i++;
	}
	return out.join("");
}

const ID = `"(?:${IDS.join("|")})"`;
// A name or a bracketed expression with its property, index and call tail: `item.harness`, `row?.agent`,
// `harnessOf(s)`, `byId[k]`, `(harness ?? "windlass")`.
const OPERAND = String.raw`(?:[\w$]+|\([^()\n]*\))(?:\s*\??\.\s*[\w$]+|\[[^\][\n]*\]|\([^()\n]*\))*!?`;
const ENDS_WITH_OPERAND = new RegExp(String.raw`(${OPERAND})\s*$`);
// Each pattern starts at something rare, so the scan stays quick; `left` reads the compared operand backwards from it.
const PATTERNS: Array<{ pattern: RegExp; left?: true }> = [
	// harness === "claude", agent !== "windlass", also with == and !=
	{ pattern: new RegExp(String.raw`[!=]==?\s*${ID}`, "g"), left: true },
	// "claude" === harness
	{ pattern: new RegExp(String.raw`${ID}\s*[!=]==?\s*(${OPERAND})`, "g") },
	// switch (harness) { case "opencode": … }
	{ pattern: new RegExp(String.raw`\bcase\s+${ID}\s*:`, "g") },
	// harnesses.includes("codex"), agents.has("claude"), list.indexOf("codex")
	{ pattern: new RegExp(String.raw`\??\.(?:includes|has|indexOf)\(\s*${ID}\s*\)`, "g"), left: true },
	// ["claude", "codex"].includes(harness), new Set(["claude"]).has(harness)
	{ pattern: new RegExp(String.raw`\[\s*${ID}(?:\s*,\s*${ID})*\s*,?\s*\]\s*\)?\s*\.(?:includes|has|indexOf)\(`, "g") },
	// { claude: a, codex: b }[harness]: an object of ids indexed where it is written
	{ pattern: new RegExp(String.raw`\{\s*(?:${IDS.join("|")})\s*:[^{}]*\}\s*\[`, "g") },
];

export type Finding = { line: number; text: string };

/** The comparisons against an agent id in one file's source, in the order they are written. */
export function comparisons(source: string): Finding[] {
	const code = mask(source);
	const found: Array<Finding & { from: number; to: number }> = [];
	for (const { pattern, left } of PATTERNS)
		for (const match of code.matchAll(pattern)) {
			const before = left ? code.slice(Math.max(0, match.index - 200), match.index).match(ENDS_WITH_OPERAND) : null;
			if (otherField(before?.[1] ?? match[1])) continue;
			const from = match.index - (before?.[0].length ?? 0);
			const to = match.index + match[0].length;
			const text = code.slice(from, to).replace(/\s+/g, " ").trim();
			// Two patterns can meet on one comparison (`"x" === id` inside `a["x"] === id`): the longer text stands.
			const met = found.findIndex(f => f.from < to && from < f.to);
			if (met >= 0 && found[met]!.text.length >= text.length) continue;
			if (met >= 0) found.splice(met, 1);
			found.push({ from, to, line: code.slice(0, from).split("\n").length, text });
		}
	return found.sort((a, b) => a.from - b.from).map(({ line, text }) => ({ line, text }));
}

type Baseline = Record<string, Record<string, number>>;

function main() {
	const checkout = fileURLToPath(new URL("../", import.meta.url));
	const baselinePath = join(checkout, "scripts/agent-id-baseline.json");
	const files = execFileSync("git", ["ls-files", "-z", "--", ...ROOTS], { cwd: checkout, encoding: "utf8" })
		.split("\0")
		.filter(file => /\.tsx?$/.test(file) && !SKIPPED.test(file) && !ALLOWED[file]);
	const now: Baseline = {};
	const lines = new Map<string, number[]>();
	let total = 0;
	for (const file of files.sort()) {
		let source: string;
		try {
			source = readFileSync(join(checkout, file), "utf8");
		} catch {
			continue; // deleted in the working tree
		}
		for (const { line, text } of comparisons(source)) {
			now[file] ??= {};
			now[file][text] = (now[file][text] ?? 0) + 1;
			lines.set(`${file}\0${text}`, [...(lines.get(`${file}\0${text}`) ?? []), line]);
			total++;
		}
	}
	if (process.argv.includes("--update")) {
		const sorted = Object.fromEntries(
			Object.keys(now).map(file => [file, Object.fromEntries(Object.entries(now[file]!).sort())]),
		);
		writeFileSync(baselinePath, JSON.stringify(sorted, null, "\t") + "\n");
		console.log(`Wrote ${total} comparisons against an agent id in ${Object.keys(now).length} files to the baseline.`);
		return;
	}
	const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as Baseline;
	const added: string[] = [];
	const gone: string[] = [];
	for (const file of new Set([...Object.keys(now), ...Object.keys(baseline)])) {
		const texts = new Set([...Object.keys(now[file] ?? {}), ...Object.keys(baseline[file] ?? {})]);
		for (const text of texts) {
			const have = now[file]?.[text] ?? 0;
			const listed = baseline[file]?.[text] ?? 0;
			// Which of several equal comparisons is the new one cannot be told, so each of their lines is given.
			if (have > listed)
				for (const line of lines.get(`${file}\0${text}`)!.slice(listed ? 0 : -have))
					added.push(`${file}:${line}: ${text}${listed ? ` (${have} here, ${listed} in the baseline)` : ""}`);
			else if (have < listed) gone.push(`${file}: ${text}${listed > 1 ? ` (${have} here, ${listed} listed)` : ""}`);
		}
	}
	if (added.length) {
		console.error("A comparison against an agent id is new:");
		for (const line of added) console.error(`  ${line}`);
		console.error(
			"Decide by a capability on the agent's record instead (capabilitiesOf, usesAccountModels, machineHarness in\n" +
				"server/src/sandbox/harnesses.ts), adding the flag there if none fits.",
		);
	}
	if (gone.length) {
		console.error("The baseline lists a comparison that is no longer in the code:");
		for (const line of gone) console.error(`  ${line}`);
		console.error("Run `node scripts/agent-id-guard.ts --update` and commit scripts/agent-id-baseline.json.");
	}
	if (added.length || gone.length) process.exitCode = 1;
	else
		console.log(
			`No new comparison against an agent id in ${files.length} files; ${total} from before remain in the baseline.`,
		);
}

/** The scanner itself: what counts as a comparison and what does not. */
function selfCheck() {
	const sample = [
		'if (harness === "claude" || "codex" == run.agent) return;',
		"const a = id !== 'opencode' ? 1 : 2;",
		'switch (h) { case "windlass": break; }',
		'list?.includes("codex"); ["claude", "codex"].includes(h); new Set(["claude"]).has(h);',
		"const n = { claude: 1, codex: 2 }[h];",
		'const b = (h ?? "windlass") === "windlass";',
		'const t = `${h === `codex` ? 1 : 2} harness === "claude"`;',
		// None of these is a comparison against an agent's id.
		'// harness === "claude"',
		'const s = "harness === \'claude\'"; const ids = ["claude", "codex"]; const m = { claude: 1 };',
		'caps.events === "windlass"; item.kind !== "windlass"; labels.includes("windlass"); f(label) === "windlass";',
		'capabilitiesOf("claude"); const d = harness ?? "windlass"; name === "claude-code";',
	].join("\n");
	const want = [
		'harness === "claude"',
		'"codex" == run.agent',
		'id !== "opencode"',
		'case "windlass":',
		'list?.includes("codex")',
		'["claude", "codex"].includes(',
		'["claude"]).has(',
		"{ claude: 1, codex: 2 }[",
		'(h ?? "windlass") === "windlass"',
		'h === "codex"',
	];
	const got = comparisons(sample).map(c => c.text);
	if (JSON.stringify(got) !== JSON.stringify(want))
		throw new Error(`agent-id-guard's scanner is off:\n${JSON.stringify(got, null, 1)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	selfCheck();
	main();
}
