// Git blob IDs identify content at the exact tree the session will check out.
import { createHash } from "node:crypto";

export const digest = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export interface SnapshotKey {
	repo: string;
	generation: string;
	inputs: string;
}
/** Fresh per create, so a runner adopting an earlier container cannot publish it or silently skip setup. */
export interface SnapshotRequest extends SnapshotKey {
	attempt: string;
}
/** Lookups from children, reviewers and work branches cannot authorize a later commit. */
export interface SnapshotSelection extends SnapshotRequest {
	writer: boolean;
}
export interface SnapshotSource extends SnapshotRequest {
	commit: string;
	created: number;
}
export const DEFERRED_INPUTS = "cold";
/**
 * Where an agent keeps its sign-in, relative to the agent user's home, which the check reads in the sandbox: no build
 * signs one in, and a prepared image holding any of them is never saved. Claude Code's ~/.claude.json is not one: it
 * holds settings and state, and an API key it may hold is found by the key scan below.
 */
export const AGENT_SIGN_IN_FILES = [".claude/.credentials.json", ".codex/auth.json", ".local/share/opencode/auth.json"];
/** Codex's CODEX_HOME in its image (sandbox/harness/codex/Dockerfile): its sign-in is there, not in the home. */
const CODEX_HOME = "/opt/wlp-codex/home";
/** An Anthropic or OpenAI key (`sk-ant-…`, `sk-proj-…`, `sk-…`), for `grep -E`. */
export const MODEL_KEY_PATTERN = "\\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}";
/**
 * Shell lines run as root before a save: each prints `refused <what>` and exits when the sandbox holds an agent's
 * sign-in file, or a model key in the agents' homes, or when the agent user's home cannot be read. Silent otherwise.
 */
export const AGENT_SECRETS_CHECK = [
	`h=$(getent passwd agent | cut -d: -f6); case "$h" in /?*) ;; *) echo "refused home"; exit 0;; esac`,
	`for f in ${AGENT_SIGN_IN_FILES.map(f => `"$h/${f}"`).join(" ")} ${CODEX_HOME}/auth.json; do if [ -e "$f" ] || [ -L "$f" ]; then echo "refused sign-in"; exit 0; fi; done`,
	`timeout 60 grep -rqIE --exclude-dir=.cache --exclude-dir=node_modules '${MODEL_KEY_PATTERN}' "$h" ${CODEX_HOME} 2>/dev/null`,
	'case $? in 0) echo "refused key"; exit 0;; 124) echo "refused scan"; exit 0;; esac',
];
export const SNAPSHOT_MIN_SETUP_MS = 30_000;
export const snapshotGeneration = (repo: string, savedAt: number | null, connectedAt: number) =>
	digest([repo, savedAt, connectedAt]);
export const SHA = /^[a-f0-9]{40}$/;
export const HASH = /^[a-f0-9]{64}$/;
export function canReuseSnapshot(enabled: boolean, repositorySecretCount: number) {
	return enabled && repositorySecretCount === 0;
}
export function snapshotWriter(origin: { role?: string; owns?: string[] } | undefined) {
	return origin?.role !== "reviewer" && origin?.owns === undefined;
}
export function canSaveSnapshot(
	origin: { role?: string; owns?: string[] } | undefined,
	handed: number,
	succeeded: boolean,
	duration: number,
	minimum = SNAPSHOT_MIN_SETUP_MS,
) {
	return snapshotWriter(origin) && handed === 0 && succeeded && duration >= minimum;
}
export function snapshotPrompt(commit: string) {
	return `[Platform note: Setup came from a snapshot of the repository base at commit ${commit}. The source is checked out for this session. Rebuild if you need current build outputs.]\n\n`;
}

const lock =
	/^(?:package-lock\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|uv\.lock|Gemfile\.lock|composer\.lock|Pipfile\.lock|poetry\.lock|pyproject\.toml|requirements[^/]*\.txt|flake\.lock|mix\.lock|Cargo\.lock|go\.sum)$/;
export interface TreeEntry {
	path: string;
	sha: string;
	mode: string;
	type: string;
}
export function dependencyHash(tree: TreeEntry[], requireLock = true): string | null {
	let locked = false;
	const entries: [string, string][] = [];
	for (const file of tree) {
		const name = file.path.slice(file.path.lastIndexOf("/") + 1);
		if (lock.test(name)) locked = true;
		else if (!["package.json", ".nvmrc", ".tool-versions"].includes(name)) continue;
		if (!/^100(644|755)$/.test(file.mode) || file.type !== "blob" || !SHA.test(file.sha))
			throw new Error("Unsupported dependency input");
		entries.push([file.path, file.sha]);
	}
	return locked || !requireLock ? digest(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : null;
}
