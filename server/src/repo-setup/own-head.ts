import type { CommitOf, GithubApp, Pull } from "../github/app.js";
import { safePath, storedMessage } from "../github/git.js";
import { isGuide } from "./guide-check.js";
import type { SetupPublication } from "./types.js";

/** The message of every setup commit (`publishSetup`). */
export const SETUP_COMMIT_MESSAGE = "docs: add repository guides";

/** The link a publish with skills adds for Claude Code. */
export const CLAUDE_SKILLS = ".claude/skills";

/** The most commits a setup branch's head is read back through to the last publication or the base. */
const WALK = 10;

/** What setup's own commits on an open setup pull request's branch changed: its guide files, and the skills link. */
export interface SetupHead {
	files: string[];
	linkedToClaude?: boolean;
}

/** The sentence a setup branch with commits setup did not make is refused with. */
export const foreignSetupBranch = (pull: Pick<Pull, "head" | "number">) =>
	`The setup branch ${pull.head} has commits setup did not make. Merge or close pull request #${pull.number} (or delete the branch), then run setup again.`;

/**
 * Why `commit` is not one setup's build makes, or null when it is: one parent, author and committer the platform's
 * commit identity (`authorOf`), setup's message, no signature, and changes to guide paths and the skills link only.
 * What GitHub's API shows of it, so headers it does not show (an encoding) are not seen; nothing else is needed, as
 * whoever could write one by hand could change those paths anyway.
 */
export function setupCommitShape(commit: CommitOf, author: { name: string; email: string }): string | null {
	const same = (person: { name: string; email: string }) =>
		person.name === author.name && person.email === author.email;
	if (commit.parents.length !== 1) return "it is not on one parent";
	if (!same(commit.author) || !same(commit.committer)) return "it is not authored as the platform authors it";
	if (storedMessage(commit.message) !== storedMessage(SETUP_COMMIT_MESSAGE)) return "its message is not setup's";
	if (commit.signed) return "it is signed";
	const own = (path: string) => path === CLAUDE_SKILLS || (safePath(path) && isGuide(path));
	if (!commit.filesComplete || !commit.files.length) return "its changes could not all be read";
	const other = commit.files.find(f => !own(f.path) || (f.previous !== undefined && !own(f.previous)));
	if (other) return `it changes ${other.previous && !own(other.previous) ? other.previous : other.path}`;
	return null;
}

/**
 * Whether the open setup pull request `pull` (into `base`) is setup's own, and what setup's commits on it changed;
 * otherwise the refusal to say. It is when its head is the last recorded publication (`previous`), or when every
 * commit from its head back to that publication, or to the commit it shares with `base`, is one setup's build makes
 * (`setupCommitShape`): a push whose answer was lost, or a branch the owner opened a pull request from by hand.
 *
 * This keeps no state, and needs none: the agent never holds a write token (the commit is built and pushed by the
 * platform's transport user, github/publish.ts `pushBuilt`), so only the platform and the repository's writers can put
 * commits on the branch. A writer could make one that looks like setup's, but only to guide paths and the skills link,
 * which a writer can change anyway; anything else on the branch is refused, so no one's code rides along under a pull
 * request that describes guides.
 */
export async function ownSetupHead(
	app: GithubApp,
	token: string,
	repository: { owner: string; name: string },
	base: string,
	pull: Pick<Pull, "head" | "headSha" | "number">,
	previous: SetupPublication | null,
	author: { name: string; email: string },
): Promise<SetupHead | { refused: string }> {
	if (previous && previous.pull.number === pull.number && previous.head === pull.headSha)
		return { files: previous.files, linkedToClaude: previous.linkedToClaude };
	const refused = { refused: foreignSetupBranch(pull) };
	if (!/^[0-9a-f]{40}$/.test(pull.headSha)) return refused;
	const shared = await app.mergeBase(token, repository.owner, repository.name, base, pull.headSha);
	const walked: CommitOf[] = [];
	let sha = pull.headSha;
	let onPrevious = false;
	while (sha !== shared) {
		if (previous?.head === sha) {
			onPrevious = true;
			break;
		}
		if (walked.length === WALK) return refused;
		const commit = await app.commitOf(token, repository.owner, repository.name, sha);
		if (setupCommitShape(commit, author)) return refused;
		walked.push(commit);
		sha = commit.parents[0]!;
	}
	// Oldest first, so the skills link ends as the newest commit left it.
	const files = new Set(onPrevious ? previous!.files : []);
	let linked = onPrevious && !!previous!.linkedToClaude;
	for (const commit of walked.reverse())
		for (const f of commit.files) {
			if (f.path === CLAUDE_SKILLS) linked = f.status !== "removed";
			else files.add(f.path);
			if (f.previous !== undefined && f.previous !== CLAUDE_SKILLS) files.add(f.previous);
		}
	return { files: [...files], ...(linked && { linkedToClaude: true }) };
}

/**
 * The refusal of a setup run whose open setup pull request carries commits setup did not make, said before the agent
 * drafts anything; null when there is none, or it is setup's own (`ownSetupHead`). The publication checks again.
 */
export async function setupBranchRefusal(
	app: GithubApp,
	token: string,
	repository: { owner: string; name: string; id: Parameters<GithubApp["openSetupPull"]>[3] },
	base: string,
	previous: SetupPublication | null,
	author: { name: string; email: string },
): Promise<string | null> {
	const open = await app.openSetupPull(token, repository.owner, repository.name, repository.id, base, {
		number: previous?.pull.number,
	});
	if (!open) return null;
	const own = await ownSetupHead(app, token, repository, base, open, previous, author);
	return "refused" in own ? own.refused : null;
}
