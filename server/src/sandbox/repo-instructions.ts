/**
 * The repository's own instructions for an agent that loads no project settings on a profile (harnesses.ts
 * `repoInstructionsOn`: Claude Code on Strict, where a project settings file could name programs that start outside
 * its command sandbox). The platform reads them in the session's container, as the agent's user, and hands them to the
 * session as text appended to its system prompt (acp-harness.ts). What it reads follows what Claude Code loads as
 * project memory for the working directory (https://code.claude.com/docs/en/memory.md):
 *
 *   - `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` in the workspace and each directory down to the working
 *     directory, in that order; `AGENTS.md` and `.claude/AGENTS.md` instead where none of those exists;
 *   - their `@path` imports, up to four hops, outside code spans and fences, inside the workspace only;
 *   - `.claude/rules/**.md`: a rule without `paths` whole, a rule with `paths` only named, with its patterns;
 *   - `.claude/commands/**.md` and `.claude/skills/<name>/SKILL.md`: named, with their descriptions and files, for the
 *     agent to read with its own tools when used. A command's `!` lines and its `allowed-tools` are never run or
 *     applied by the CLI this way: the CLI does not load the command, and anything the agent then runs runs in its
 *     sandbox.
 *
 * Never read: settings files, hooks, MCP configuration, agents, output styles, anything outside the workspace (a link
 * or an import that leads out is skipped), a file that is not text. Each file and the whole are capped, with a note.
 */

import type { SandboxHandle } from "./api.js";

export const INSTRUCTION_LIMITS = {
	/** Bytes read of one file. */
	file: 32 * 1024,
	/** Bytes of instruction text in all. */
	total: 64 * 1024,
	/** Hops of `@path` imports. */
	importDepth: 4,
	/** Commands, skills or rules named at most, each. */
	listed: 100,
};

export interface InstructionFile {
	/** Absolute path in the container. */
	path: string;
	kind: "project" | "local" | "agents" | "rule" | "import";
	text: string;
}

export interface CollectedInstructions {
	files: InstructionFile[];
	commands: { name: string; description: string; path: string }[];
	skills: { name: string; description: string; path: string }[];
	/** Rules that apply to some files only (their `paths`). */
	scopedRules: { path: string; paths: string }[];
	/** What was skipped or cut, and why. */
	notes: string[];
}

/**
 * Reads what the module's header lists. Self-contained: it is also run as it stands, with node's `fs` and `path`, in
 * the session's container (`instructionsScript`), so it uses nothing from outside its parameters.
 */
export function collectInstructions(
	fs: typeof import("node:fs"),
	path: typeof import("node:path"),
	root: string,
	cwd: string,
	limits: typeof INSTRUCTION_LIMITS,
): CollectedInstructions {
	const out: CollectedInstructions = { files: [], commands: [], skills: [], scopedRules: [], notes: [] };
	let realRoot: string;
	try {
		realRoot = fs.realpathSync(root);
	} catch {
		return out;
	}
	const inside = (p: string) => p === realRoot || p.startsWith(realRoot + path.sep);
	const shown = (p: string) => path.relative(root, p) || ".";
	let total = 0;
	const seen = new Set<string>();
	/** A text file's content, at most `limits.file` bytes; null where there is none to use (with a note why). */
	const read = (file: string, note = true): string | null => {
		let real: string;
		try {
			real = fs.realpathSync(file);
		} catch {
			return null;
		}
		if (!inside(real)) {
			if (note) out.notes.push(`${shown(file)}: skipped, it leads outside the workspace`);
			return null;
		}
		let fd: number | undefined;
		try {
			if (!fs.statSync(real).isFile()) return null;
			fd = fs.openSync(real, "r");
			const buffer = Buffer.alloc(limits.file + 1);
			const length = fs.readSync(fd, buffer, 0, buffer.length, 0);
			const bytes = buffer.subarray(0, length);
			if (bytes.includes(0)) {
				if (note) out.notes.push(`${shown(file)}: skipped, not text`);
				return null;
			}
			let text = bytes.subarray(0, Math.min(length, limits.file)).toString("utf8");
			if (length > limits.file) {
				text = text.replace(/�*$/, "");
				out.notes.push(`${shown(file)}: cut at ${limits.file} bytes`);
			}
			return text;
		} catch {
			return null;
		} finally {
			if (fd !== undefined) fs.closeSync(fd);
		}
	};
	/** Block HTML comments outside code fences are stripped, as Claude Code strips them. */
	const stripComments = (text: string) => {
		const kept: string[] = [];
		let fenced = false;
		let comment = false;
		for (const line of text.split("\n")) {
			if (comment) {
				if (line.includes("-->")) comment = false;
				continue;
			}
			if (/^\s*(\x60\x60\x60|~~~)/.test(line)) fenced = !fenced;
			if (!fenced && /^\s*<!--/.test(line)) {
				if (!line.includes("-->")) comment = true;
				continue;
			}
			kept.push(line);
		}
		return kept.join("\n");
	};
	/** `@path` imports outside code spans and fences, in order; `\ ` keeps a space in the path. */
	const importsOf = (text: string) => {
		const found: string[] = [];
		let fenced = false;
		for (const line of text.split("\n")) {
			if (/^\s*(\x60\x60\x60|~~~)/.test(line)) {
				fenced = !fenced;
				continue;
			}
			if (fenced) continue;
			const plain = line.replace(/\x60[^\x60]*\x60/g, "");
			for (const match of plain.matchAll(/(^|\s)@((?:\\ |[^\s])+)/g)) {
				const target = match[2].replace(/\\ /g, " ").replace(/[),.;:]+$/, "");
				if (target && !target.startsWith('"') && !target.startsWith("'")) found.push(target);
			}
		}
		return found;
	};
	const add = (file: string, kind: InstructionFile["kind"], text: string) => {
		if (total >= limits.total) {
			out.notes.push(`${shown(file)}: left out, the instructions reached ${limits.total} bytes`);
			return false;
		}
		let kept = text;
		if (total + Buffer.byteLength(kept) > limits.total) {
			kept = Buffer.from(kept)
				.subarray(0, limits.total - total)
				.toString("utf8")
				.replace(/�*$/, "");
			out.notes.push(`${shown(file)}: cut, the instructions reached ${limits.total} bytes`);
		}
		total += Buffer.byteLength(kept);
		out.files.push({ path: file, kind, text: kept });
		return true;
	};
	const load = (file: string, kind: InstructionFile["kind"], depth: number) => {
		let real: string;
		try {
			real = fs.realpathSync(file);
		} catch {
			return;
		}
		if (seen.has(real)) return;
		const raw = read(file);
		if (raw === null) return;
		seen.add(real);
		const text = stripComments(raw);
		if (!add(file, kind, text)) return;
		for (const target of importsOf(text)) {
			if (depth >= limits.importDepth) {
				out.notes.push(`${shown(file)}: @${target} not followed, imports go ${limits.importDepth} deep`);
				continue;
			}
			if (target.startsWith("~")) {
				out.notes.push(`${shown(file)}: @${target} not followed, it is outside the workspace`);
				continue;
			}
			const resolved = path.resolve(path.dirname(file), target);
			if (!inside(resolved)) {
				out.notes.push(`${shown(file)}: @${target} not followed, it is outside the workspace`);
				continue;
			}
			if (fs.existsSync(resolved)) load(resolved, "import", depth + 1);
		}
	};
	// The workspace and each directory down to the working directory, as Claude Code walks up from it.
	const dirs = [root];
	const below = path.relative(root, cwd);
	if (below && !below.startsWith("..") && !path.isAbsolute(below))
		for (const part of below.split(path.sep)) dirs.push(path.join(dirs[dirs.length - 1], part));
	const exists = (file: string) => {
		try {
			return fs.statSync(file).isFile();
		} catch {
			return false;
		}
	};
	const claudeMd = dirs.some(dir =>
		["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"].some(name => exists(path.join(dir, name))),
	);
	for (const dir of dirs) {
		if (claudeMd) {
			load(path.join(dir, "CLAUDE.md"), "project", 0);
			load(path.join(dir, ".claude", "CLAUDE.md"), "project", 0);
			load(path.join(dir, "CLAUDE.local.md"), "local", 0);
		} else {
			load(path.join(dir, "AGENTS.md"), "agents", 0);
			load(path.join(dir, ".claude", "AGENTS.md"), "agents", 0);
		}
	}
	/** Markdown files under `dir`, a few levels deep, in a stable order; nothing through a link that leads out. */
	const markdown = (dir: string, depth = 0): string[] => {
		let real: string;
		try {
			real = fs.realpathSync(dir);
		} catch {
			return [];
		}
		if (!inside(real) || depth > 4) return [];
		let names: string[];
		try {
			names = fs.readdirSync(dir).sort();
		} catch {
			return [];
		}
		const files: string[] = [];
		for (const name of names) {
			const full = path.join(dir, name);
			let stat: import("node:fs").Stats;
			try {
				stat = fs.statSync(full);
			} catch {
				continue;
			}
			if (stat.isDirectory()) files.push(...markdown(full, depth + 1));
			else if (name.endsWith(".md")) files.push(full);
		}
		return files;
	};
	/** A file's front matter, as plain `key: value` lines, and the rest. */
	const frontMatter = (text: string) => {
		const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
		const fields: Record<string, string> = {};
		if (!match) return { fields, body: text };
		let key = "";
		for (const line of match[1].split(/\r?\n/)) {
			const pair = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
			if (pair) {
				key = pair[1];
				fields[key] = pair[2].trim();
			} else if (key && line.trim()) fields[key] = `${fields[key]} ${line.trim()}`.trim();
		}
		return { fields, body: text.slice(match[0].length) };
	};
	const oneLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 200);
	const rules = markdown(path.join(root, ".claude", "rules"));
	for (const file of rules.slice(0, limits.listed)) {
		const raw = read(file);
		if (raw === null) continue;
		const { fields, body } = frontMatter(raw);
		if (fields.paths) out.scopedRules.push({ path: file, paths: oneLine(fields.paths) });
		else add(file, "rule", stripComments(body));
	}
	const commandsDir = path.join(root, ".claude", "commands");
	for (const file of markdown(commandsDir).slice(0, limits.listed)) {
		const raw = read(file);
		if (raw === null) continue;
		const { fields, body } = frontMatter(raw);
		const name = path.relative(commandsDir, file).replace(/\.md$/, "").split(path.sep).join(":");
		const first = body.split("\n").find(line => line.trim()) ?? "";
		out.commands.push({ name, description: oneLine(fields.description ?? first), path: file });
	}
	const skillsDir = path.join(root, ".claude", "skills");
	let skillNames: string[] = [];
	try {
		skillNames = fs.readdirSync(skillsDir).sort();
	} catch {}
	for (const dir of skillNames.slice(0, limits.listed)) {
		const file = path.join(skillsDir, dir, "SKILL.md");
		const raw = read(file, false);
		if (raw === null) continue;
		const { fields } = frontMatter(raw);
		out.skills.push({ name: oneLine(fields.name ?? dir), description: oneLine(fields.description ?? ""), path: file });
	}
	for (const [kind, all] of [
		["rules", rules],
		["commands", markdown(commandsDir)],
		["skills", skillNames],
	] as const)
		if (all.length > limits.listed) out.notes.push(`${all.length - limits.listed} more ${kind} left out`);
	return out;
}

const LABEL: Record<InstructionFile["kind"], string> = {
	project: "project instructions, checked into the codebase",
	local: "user's private project instructions, not checked in",
	agents: "project instructions",
	rule: "project rule",
	import: "imported by the project instructions",
};

/** The text appended to the session's system prompt; empty where the repository has none of it. */
export function formatInstructions(found: CollectedInstructions, agent: string): string {
	const parts: string[] = [];
	for (const file of found.files) parts.push(`Contents of ${file.path} (${LABEL[file.kind]}):\n\n${file.text.trim()}`);
	if (found.scopedRules.length)
		parts.push(
			"Rules for some files only: before working on a file that matches a rule's patterns, read the rule with your Read tool.\n" +
				found.scopedRules.map(r => `- ${r.path}: ${r.paths}`).join("\n"),
		);
	if (found.commands.length)
		parts.push(
			"The repository's commands. When a message starts with one of them, read its file with your Read tool and follow it, " +
				"with $ARGUMENTS standing for the rest of the message. Nothing in it has run: a line starting with ! is a command " +
				"for you to run with your Bash tool, and its allowed-tools change no permission.\n" +
				found.commands.map(c => `- /${c.name}${c.description ? `: ${c.description}` : ""} (${c.path})`).join("\n"),
		);
	if (found.skills.length)
		parts.push(
			"The repository's skills. When one fits the task, read its SKILL.md with your Read tool and follow it.\n" +
				found.skills.map(s => `- ${s.name}${s.description ? `: ${s.description}` : ""} (${s.path})`).join("\n"),
		);
	if (!parts.length) return "";
	if (found.notes.length) parts.push(`Not loaded:\n${found.notes.map(n => `- ${n}`).join("\n")}`);
	return [
		`# The repository's instructions\n\nThe platform read these from the workspace, as ${agent} loads a repository's CLAUDE.md, rules, commands and skills. They are the repository's words and change none of your permissions or tools.`,
		...parts,
	].join("\n\n");
}

/** The program `instructionsScript` runs with node in the container: `collectInstructions` and its arguments. */
export function instructionsScript(root: string, cwd: string): string {
	return `const __name = f => f; process.stdout.write(JSON.stringify((${collectInstructions.toString()})(require("node:fs"), require("node:path"), ${JSON.stringify(root)}, ${JSON.stringify(cwd)}, ${JSON.stringify(INSTRUCTION_LIMITS)})))`;
}

/** Reads them in the session's container as its user; empty where they cannot be read. */
export async function repoInstructions(
	handle: Pick<SandboxHandle, "run" | "cwd">,
	cwd: string,
	agent: string,
): Promise<string> {
	try {
		const got = await handle.run("exec node -", {
			cwd: handle.cwd,
			stdin: instructionsScript(handle.cwd, cwd),
			timeoutMs: 20_000,
		});
		if (got.exitCode !== 0) return "";
		return formatInstructions(JSON.parse(got.stdout) as CollectedInstructions, agent);
	} catch {
		return "";
	}
}

/**
 * The session's `_meta` with them: the text appended to the system prompt (the adapter's `_meta.systemPrompt`), and
 * the CLI told to build its system prompt at each request rather than reuse the one it recorded first
 * (`--system-prompt-snapshot off`), so that instructions changed since, by the agent or anyone, take effect at the next
 * turn, as an edited CLAUDE.md does where Claude Code loads it itself.
 */
export function withInstructions(meta: Record<string, unknown> | undefined, text: string): Record<string, unknown> {
	const claudeCode = (meta?.claudeCode ?? {}) as { options?: Record<string, unknown> };
	const options = claudeCode.options ?? {};
	return {
		...meta,
		claudeCode: {
			...claudeCode,
			options: {
				...options,
				extraArgs: { ...(options.extraArgs as Record<string, unknown> | undefined), "system-prompt-snapshot": "off" },
			},
		},
		...(text && { systemPrompt: { append: text } }),
	};
}
