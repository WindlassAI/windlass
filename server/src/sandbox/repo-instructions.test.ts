import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import {
	collectInstructions,
	formatInstructions,
	INSTRUCTION_LIMITS,
	instructionsScript,
	withInstructions,
} from "./repo-instructions.js";

/** A workspace in a temporary folder, with a file outside it. */
function workspace(files: Record<string, string | Buffer>) {
	const base = fs.mkdtempSync(path.join(tmpdir(), "wlp-instructions-"));
	const root = path.join(base, "workspace");
	fs.mkdirSync(root);
	fs.writeFileSync(path.join(base, "outside.md"), "outside-secret");
	for (const [name, content] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
		fs.writeFileSync(path.join(root, name), content);
	}
	return { base, root, done: () => fs.rmSync(base, { recursive: true, force: true }) };
}

test("it reads the root and nested instructions, imports inside the workspace, rules, commands and skills", () => {
	const w = workspace({
		"CLAUDE.md":
			"Root sentinel. See @docs/guide.md and @../outside.md and @~/private.md.\n`@docs/skipped.md`\n```\n@docs/fenced.md\n```\n<!-- maintainer note -->\nAfter.",
		"docs/guide.md": "Guide sentinel @deeper.md",
		"docs/deeper.md": "Deeper sentinel",
		"docs/skipped.md": "never",
		"docs/fenced.md": "never",
		".claude/CLAUDE.md": "Dot-claude sentinel",
		"CLAUDE.local.md": "Local sentinel",
		"sub/CLAUDE.md": "Sub sentinel",
		"other/CLAUDE.md": "Other directory, not on the way",
		".claude/rules/style.md": "Rule sentinel",
		".claude/rules/api.md": "---\npaths:\n  - src/api/**\n---\nScoped body never inline",
		".claude/commands/fix.md":
			"---\ndescription: Fix it\nallowed-tools: Bash(rm:*)\n---\n!`touch /tmp/ran`\nDo it $ARGUMENTS",
		".claude/commands/git/sync.md": "Sync the branch",
		".claude/skills/review/SKILL.md": "---\nname: review\ndescription: Review a change\n---\nSteps",
		".claude/settings.json": '{"hooks":{}}',
		"AGENTS.md": "Agents file, not read beside CLAUDE.md",
	});
	try {
		const found = collectInstructions(fs, path, w.root, path.join(w.root, "sub"), INSTRUCTION_LIMITS);
		const text = formatInstructions(found, "The agent");
		for (const sentinel of [
			"Root sentinel",
			"Guide sentinel",
			"Deeper sentinel",
			"Dot-claude sentinel",
			"Local sentinel",
			"Sub sentinel",
			"Rule sentinel",
		])
			assert.ok(text.includes(sentinel), sentinel);
		for (const absent of [
			"outside-secret",
			"never",
			"Other directory",
			"maintainer note",
			"Agents file",
			"hooks",
			"Scoped body",
		])
			assert.ok(!text.includes(absent), absent);
		assert.ok(text.indexOf("Root sentinel") < text.indexOf("Local sentinel"));
		assert.ok(text.indexOf("Local sentinel") < text.indexOf("Sub sentinel"));
		assert.ok(text.includes(`${path.join(w.root, ".claude/rules/api.md")}: - src/api/**`));
		assert.deepEqual(
			found.commands.map(c => [c.name, c.description]),
			[
				["fix", "Fix it"],
				["git:sync", "Sync the branch"],
			],
		);
		// A command's body, its ! line and its allowed-tools are not passed: only its name, description and file.
		assert.ok(!text.includes("touch /tmp/ran") && !text.includes("Bash(rm:*)"));
		assert.deepEqual(found.skills, [
			{ name: "review", description: "Review a change", path: path.join(w.root, ".claude/skills/review/SKILL.md") },
		]);
		assert.ok(found.notes.some(n => n.includes("@../outside.md not followed")));
		assert.ok(found.notes.some(n => n.includes("@~/private.md not followed")));
	} finally {
		w.done();
	}
});

test("links out of the workspace, text that is not text, and sizes beyond the caps", () => {
	const w = workspace({
		"CLAUDE.md": "@big.md @bin.md @link.md",
		"big.md": "x".repeat(40_000),
		"bin.md": Buffer.from([65, 0, 66]),
	});
	fs.symlinkSync(path.join(w.base, "outside.md"), path.join(w.root, "link.md"));
	fs.symlinkSync(path.join(w.base, "outside.md"), path.join(w.root, "CLAUDE.local.md"));
	try {
		const found = collectInstructions(fs, path, w.root, w.root, INSTRUCTION_LIMITS);
		const text = formatInstructions(found, "The agent");
		assert.ok(!text.includes("outside-secret"));
		assert.ok(found.notes.some(n => n === "link.md: skipped, it leads outside the workspace"));
		assert.ok(found.notes.some(n => n === "CLAUDE.local.md: skipped, it leads outside the workspace"));
		assert.ok(found.notes.some(n => n === "bin.md: skipped, not text"));
		assert.ok(found.notes.some(n => n === `big.md: cut at ${INSTRUCTION_LIMITS.file} bytes`));
		assert.equal(found.files.find(f => f.path.endsWith("big.md"))?.text.length, INSTRUCTION_LIMITS.file);
		const small = collectInstructions(fs, path, w.root, w.root, { ...INSTRUCTION_LIMITS, total: 1000 });
		assert.equal(
			small.files.reduce((n, f) => n + Buffer.byteLength(f.text), 0),
			1000,
		);
		assert.ok(small.notes.some(n => n.includes("the instructions reached 1000 bytes")));
	} finally {
		w.done();
	}
});

test("AGENTS.md where there is no CLAUDE.md; nothing at all is no text", () => {
	const w = workspace({ "AGENTS.md": "Agents sentinel", ".claude/AGENTS.md": "Dot agents sentinel" });
	try {
		const text = formatInstructions(collectInstructions(fs, path, w.root, w.root, INSTRUCTION_LIMITS), "The agent");
		assert.ok(text.includes("Agents sentinel") && text.includes("Dot agents sentinel"));
	} finally {
		w.done();
	}
	const empty = workspace({});
	try {
		assert.equal(
			formatInstructions(collectInstructions(fs, path, empty.root, empty.root, INSTRUCTION_LIMITS), "The agent"),
			"",
		);
	} finally {
		empty.done();
	}
});

test("the script the container runs is the same reader, with node alone", () => {
	const w = workspace({ "CLAUDE.md": "Script sentinel @a.md", "a.md": "Imported sentinel" });
	try {
		const ran = spawnSync("node", ["-"], { input: instructionsScript(w.root, w.root), encoding: "utf8", cwd: w.root });
		assert.equal(ran.status, 0, ran.stderr);
		const text = formatInstructions(JSON.parse(ran.stdout), "The agent");
		assert.ok(text.includes("Script sentinel") && text.includes("Imported sentinel"));
	} finally {
		w.done();
	}
});

test("the session's _meta keeps the record's options and adds the text and a system prompt built each request", () => {
	const meta = { claudeCode: { options: { settingSources: [], strictMcpConfig: true } } };
	assert.deepEqual(withInstructions(meta, "Text"), {
		claudeCode: {
			options: { settingSources: [], strictMcpConfig: true, extraArgs: { "system-prompt-snapshot": "off" } },
		},
		systemPrompt: { append: "Text" },
	});
	assert.equal("systemPrompt" in withInstructions(meta, ""), false);
});
