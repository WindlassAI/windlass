/**
 * What part of an export an import takes. A whole-stack import restores every actor. A partial one (`--uid`,
 * `--session`) restores a user's own actors, or single sessions, and merges into the shared directories only the rows
 * that name the user, by key: a row whose key the target has already stays as the target has it, and is reported.
 * Pure.
 */
import type { ExportRow } from "../export/actor-tables.js";

export type Scope =
	| { kind: "all" }
	| { kind: "users"; uids: ReadonlySet<string> }
	| { kind: "sessions"; sessions: readonly (readonly [string, string])[] };

/** Actor types keyed by a uid first: a user's own. */
export const PER_USER: ReadonlySet<string> = new Set([
	"user",
	"agentSession",
	"workItem",
	"machine",
	"userGitlab",
	"gitlabInbox",
]);

/** Shared actors whose rows name users: a partial restore merges the named user's rows into them. */
export const DIRECTORIES: ReadonlySet<string> = new Set([
	"accountIdentities",
	"billingCustomers",
	"surfaceAccounts",
	"githubAccount",
	"githubHooks",
	"githubRepository",
	"linearWorkspace",
	"jiraSite",
	"slackWorkspace",
]);

/** `restore`: created with its key and read back whole. `merge`: rows added by key. `skip`: left out. */
export type Plan = "restore" | "merge" | "skip";

export function planFor(scope: Scope, type: string, key: readonly string[]): Plan {
	if (scope.kind === "all") return "restore";
	if (scope.kind === "users") {
		if (PER_USER.has(type)) return scope.uids.has(key[0]!) ? "restore" : "skip";
		return DIRECTORIES.has(type) ? "merge" : "skip";
	}
	return type === "agentSession" && scope.sessions.some(([uid, id]) => key[0] === uid && key[1] === id)
		? "restore"
		: "skip";
}

/**
 * The rows of a directory's table that a partial restore of `uids` merges: rows with a `uid` column that names one
 * of them; a Slack install they own, with its channel mappings; a surface tenant's name (shared, merged by key).
 */
export function mergedRows(
	type: string,
	table: string,
	rows: readonly ExportRow[],
	uids: ReadonlySet<string>,
	all: Readonly<Record<string, readonly ExportRow[]>>,
): ExportRow[] {
	const named = (value: unknown) => typeof value === "string" && uids.has(value);
	if (type === "slackWorkspace") {
		const owned = (all.install ?? []).some(row => named(row.owner));
		if (table === "install") return rows.filter(row => named(row.owner));
		if (table === "mapping") return owned ? [...rows] : [];
		if (table === "thread") return rows.filter(row => named(row.uid));
		return [];
	}
	if (type === "surfaceAccounts" && table === "tenant") return [...rows];
	if (type === "githubHooks" && table !== "installation_links") return [];
	return rows.filter(row => named(row.uid));
}

/** `actors/<type>/<key parts>` back to the type and key (export/run.ts `actorPath`). */
export function actorOfPath(base: string): { type: string; key: string[] } {
	const [, type, ...parts] = base.split("/");
	return { type: type!, key: parts.map(part => decodeURIComponent(part)) };
}
