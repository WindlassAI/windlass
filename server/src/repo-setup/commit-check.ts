import { blobOid, storedMessage, type OutgoingListing } from "../github/git.js";

/** A path's entry in a tree: its mode and object id. */
export interface TreeEntry {
	mode: string;
	oid: string;
}

/** What the setup commit may hold, every value computed on the server from what it accepted. */
export interface SetupCommitExpectation {
	/** The commit the push sends. */
	head: string;
	/** Its only parent: the scanned commit, or the setup branch's head when a setup pull request is open. */
	parent: string;
	/** The accepted guides and skills, by path, with their exact bytes. */
	files: ReadonlyMap<string, string>;
	/** Paths the publish may add as a symbolic link, with its target (`.claude/skills`); present or absent. */
	links: ReadonlyMap<string, string>;
	/** Paths the publish puts back as the scanned commit has them (an earlier publication's files the draft no longer has). */
	restored: readonly string[];
}

const ZERO = "0".repeat(40);

/** `git ls-tree -r -z` output: path → entry. Null when a record is not one. */
export function parseTree(text: string): Map<string, TreeEntry> | null {
	const entries = new Map<string, TreeEntry>();
	for (const record of text.split("\0")) {
		if (record === "") continue;
		const match = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40})\t(.+)$/s.exec(record);
		if (!match || entries.has(match[4]!)) return null;
		entries.set(match[4]!, { mode: match[1]!, oid: match[3]! });
	}
	return entries;
}

/** One path's change in `git diff-tree --raw`: its mode before (`000000` when it was absent) and its new entry, null for a deletion. */
export interface TreeChange {
	from: string;
	to: TreeEntry | null;
}

/** `git diff-tree -r -z --raw --no-renames --no-abbrev` output: path → its change. */
export function parseChanges(text: string): Map<string, TreeChange> | null {
	const parts = text.split("\0");
	if (parts.at(-1) === "") parts.pop();
	if (parts.length % 2) return null;
	const changes = new Map<string, TreeChange>();
	for (let i = 0; i < parts.length; i += 2) {
		const match = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}) ([0-9a-f]{40}) ([ADMT])$/.exec(parts[i]!);
		const path = parts[i + 1]!;
		if (!match || !path || changes.has(path)) return null;
		const [, from, mode, , oid, status] = match;
		if (status === "D" ? oid !== ZERO || mode !== "000000" : oid === ZERO) return null;
		changes.set(path, { from: from!, to: status === "D" ? null : { mode: mode!, oid: oid! } });
	}
	return changes;
}

/**
 * The first path the commit changes that was a symbolic link or a submodule and is not one setup puts back (under a
 * `restored` path): setup never replaces one, as the guide would land somewhere else, or nowhere.
 */
export function replacedLink(
	changes: ReadonlyMap<string, TreeChange>,
	restored: readonly string[],
): { path: string; kind: "symbolic link" | "submodule" } | null {
	for (const [path, { from }] of changes)
		if ((from === "120000" || from === "160000") && !restored.some(r => path === r || path.startsWith(r + "/")))
			return { path, kind: from === "120000" ? "symbolic link" : "submodule" };
	return null;
}

const same = (a: TreeEntry | null | undefined, b: TreeEntry | null | undefined) =>
	(a ?? null) === null ? (b ?? null) === null : !!b && a!.mode === b.mode && a!.oid === b.oid;

/**
 * Why the commit setup is about to push is not exactly the accepted files, or null when it is: one commit,
 * on `parent`, changing at least one path and only the accepted paths (each to the blob of its accepted bytes, as a
 * regular file, and none that was a symbolic link or a submodule), the links the publish adds (where nothing was, to
 * their target) and the paths it restores (to the scanned commit's entry), and holding each accepted file. A pure
 * function of git's listing (`buildCommit`) and the server's draft.
 */
export function setupCommitRefusal(
	listing: OutgoingListing,
	expect: SetupCommitExpectation,
	changes = parseChanges(listing.changes),
): string | null {
	const commits = listing.commits.split("\n").filter(Boolean);
	if (commits.length !== 1) return `The setup commit is ${commits.length} commits, not one.`;
	const [head, ...parents] = commits[0]!.split(" ");
	if (head !== expect.head) return "The setup commit is not the one that was scanned.";
	if (parents.length !== 1 || parents[0] !== expect.parent)
		return "The setup commit is not on the commit setup started from.";
	const after = parseTree(listing.after);
	const before = parseTree(listing.before);
	if (!changes || !after || !before) return "Git's listing of the setup commit could not be read.";
	// Every path the commit may touch, and what it must be once it does: absent (null) or one entry.
	const wanted = new Map<string, TreeEntry | null>();
	for (const [path, content] of expect.files) wanted.set(path, { mode: "100644", oid: blobOid(content) });
	for (const path of expect.restored) {
		const kept = [...before].filter(([p]) => p === path || p.startsWith(path + "/"));
		if (!kept.length) wanted.set(path, null);
		for (const [p, entry] of kept) wanted.set(p, entry);
	}
	const linked = new Map([...expect.links].map(([path, target]) => [path, { mode: "120000", oid: blobOid(target) }]));
	const allowed = (path: string, { from, to }: TreeChange) =>
		wanted.has(path) ? same(wanted.get(path), to) : linked.has(path) && from === "000000" && same(linked.get(path), to);
	if (!changes.size) return "The setup commit changes nothing.";
	const link = replacedLink(changes, expect.restored);
	if (link) return `${link.path} is a ${link.kind} in the repository, and setup does not replace it.`;
	for (const [path, change] of changes) {
		if (!allowed(path, change))
			return wanted.has(path) || linked.has(path)
				? `${path} in the setup commit is not what was accepted.`
				: `The setup commit also changes ${path}, which setup did not write.`;
	}
	// `after` lists the accepted and restored paths only: a link is judged by the change it makes, if any.
	for (const [path, entry] of after)
		if (!wanted.has(path) || !same(wanted.get(path), entry))
			return `${path} in the setup commit is not what was accepted.`;
	for (const [path, entry] of wanted)
		if (!same(entry, after.get(path)))
			return entry ? `${path} is missing from the setup commit.` : `${path} was not removed from the setup commit.`;
	return null;
}

/**
 * Why `raw` (`git cat-file commit`) is not exactly the commit the server asked for, or null when it is: a tree, the
 * one parent, author and committer with the server's name and email (any time), no other header (a signature, an
 * encoding, a merge tag), and the server's message byte for byte.
 */
export function commitObjectRefusal(
	raw: string,
	expect: { parent: string; author: { name: string; email: string }; message: string },
): string | null {
	const split = raw.indexOf("\n\n");
	if (split < 0) return "The setup commit could not be read.";
	const headers = raw.slice(0, split).split("\n");
	const person = (role: string) => new RegExp(`^${role} (.*) <(.*)> \\d+ [+-]\\d{4}$`);
	const identity = (line: string | undefined, role: string) => {
		const match = line === undefined ? null : person(role).exec(line);
		return !!match && match[1] === expect.author.name && match[2] === expect.author.email;
	};
	if (headers.length !== 4 || !/^tree [0-9a-f]{40}$/.test(headers[0]!)) return "The setup commit has other headers.";
	if (headers[1] !== `parent ${expect.parent}`) return "The setup commit is not on the commit setup started from.";
	if (!identity(headers[2], "author") || !identity(headers[3], "committer"))
		return "The setup commit is not authored as the platform authors it.";
	if (raw.slice(split + 2) !== storedMessage(expect.message))
		return "The setup commit's message is not the platform's.";
	return null;
}
