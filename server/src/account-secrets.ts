/**
 * The account's secrets: named values a user saves once, for their own MCP servers
 * (personal-servers.ts), which read them as `${NAME}` in a definition's `env` or `headers`. They are
 * built on a repository's secrets (repo-secrets.ts) and differ from them in whose they are and whom
 * they reach.
 *
 * Whose they are. The user's, in their `user` actor, one row per name, the value sealed as a
 * repository's is (signin/seal.ts, purpose "secret") and bound to the user, to the account in place
 * of a repository (`ACCOUNT_SECRET_PROJECT`) and to the name: a value put into another row, or into
 * a repository's, does not open there. A value comes in from the user's browser once and is never
 * sent back: the listing reads no value. What may be saved is what a repository's secret may be
 * (`cleanSecretName`, `cleanSecretValue`).
 *
 * Whom they reach. MCP servers and the agent's commands, as a repository's secret does
 * (repo-secrets.ts), and never a repository's setup command.
 *
 * One name, two secrets. A session on a repository that has a secret of the same name as one of the
 * account's is handed the repository's and not the account's: what
 * is saved for the one repository is the more particular choice, as with the defaults. Both values
 * are taken out of what the session shows.
 *
 * Saving. One statement, which reads nothing first: the value is written under its name, and a new
 * name only while the account keeps fewer than it may. So secrets saved together both stay, and the
 * limit holds however they interleave.
 *
 * This file has no actor in it: the `user` actor hands its database to these functions, and
 * scripts/account-check.ts runs them against a database of its own.
 */

import { type AccountSecret, type AccountSecrets, MAX_ACCOUNT_SECRETS } from "./contract.js";
import { type OpenedSecret, SecretProblem } from "./repo-secrets.js";
import type { DefaultsDb } from "./repository-defaults.js";
import { turnTakesOwnServers } from "./sandbox/harnesses.js";

/** What an account's sealed value is bound to where a repository's is bound to its repository. No repository's key can be this. */
export const ACCOUNT_SECRET_PROJECT = "account";

/**
 * One row per name. `sealed` is the value, encrypted for this user, the account and the name; nothing else here
 * is secret. `scope` is a column of an earlier design that nothing reads any more.
 */
export const ACCOUNT_SECRETS_TABLE = `
	CREATE TABLE IF NOT EXISTS account_secret (
		name TEXT PRIMARY KEY,
		scope TEXT NOT NULL DEFAULT 'setup',
		sealed TEXT NOT NULL,
		updated_at INTEGER NOT NULL
	)
`;

/** A secret of the account with its value, as a session holds it in memory for one turn. */
export type OpenedAccountSecret = OpenedSecret;

/** The account's secrets a session is handed: those no secret of its repository has the name of. */
export function accountSecretsFor(
	account: readonly OpenedAccountSecret[],
	repository: readonly Pick<OpenedSecret, "name">[],
): OpenedAccountSecret[] {
	return account.filter(secret => !repository.some(other => other.name === secret.name));
}

/**
 * The saved secrets a turn is handed, for any agent: its repository's and the account's, and none in a planning,
 * plan critic, summary, readiness or review turn (`turnTakesOwnServers`). Each goes to the agent's commands and
 * to MCP servers; how is the agent's record's to say (`HarnessCapabilities.savedSecrets`).
 */
export function turnSecrets(
	turn: { planner: boolean; reviewer: boolean },
	repository: readonly OpenedSecret[],
	account: readonly OpenedAccountSecret[],
): OpenedSecret[] {
	return turnTakesOwnServers(turn) ? [...repository, ...accountSecretsFor(account, repository)] : [];
}

// ---------------------------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------------------------

/** Thrown when the account keeps as many secrets as it may. */
export class TooManySecrets extends SecretProblem {}
/**
 * Saves a value sealed already under a name cleaned already: a new secret, or a new value for the one of that
 * name. One statement writes it, a new name only while the account keeps fewer than `limit`. Throws
 * TooManySecrets at the limit.
 */
export async function saveAccountSecret(
	db: DefaultsDb,
	name: string,
	sealed: string,
	now: number,
	limit = MAX_ACCOUNT_SECRETS,
): Promise<void> {
	for (let attempt = 0; attempt < 2; attempt += 1) {
		await db.execute(
			`INSERT INTO account_secret (name, sealed, updated_at)
			SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM account_secret WHERE name = ?) OR (SELECT COUNT(*) FROM account_secret) < ?
			ON CONFLICT (name) DO UPDATE SET sealed = excluded.sealed, updated_at = excluded.updated_at`,
			name,
			sealed,
			now,
			name,
			limit,
		);
		// Another value saved under the name since is the newer one, and stays.
		const [row] = await db.execute<{ name: string }>("SELECT name FROM account_secret WHERE name = ?", name);
		if (row) return;
		const [count] = await db.execute<{ n: number }>("SELECT COUNT(*) AS n FROM account_secret");
		if (Number(count?.n ?? 0) >= limit)
			throw new TooManySecrets(`An account can keep ${limit} secrets, and yours has that many. Delete one first.`);
		// Neither saved nor at the limit: a secret was deleted between the two statements. Once more.
	}
	throw new Error("the secret could not be saved");
}

export async function deleteAccountSecret(db: DefaultsDb, name: string): Promise<void> {
	await db.execute("DELETE FROM account_secret WHERE name = ?", name);
}

/** The names of the account's secrets. */
export async function accountSecretNames(db: DefaultsDb): Promise<Set<string>> {
	const rows = await db.execute<{ name: string }>("SELECT name FROM account_secret");
	return new Set(rows.map(row => String(row.name)));
}

/**
 * The account's secrets as a client is sent them: the name, when each last changed, and
 * the repositories that have a secret of their own under its name. The value's column is not read, so no value can be in the answer. `repositories` are
 * the rows of the repositories' secrets that share a name with one of these: the key
 * ("github:<GitHub's id>") and what the repository was called when it was saved.
 */
export function listedAccountSecrets(
	rows: ReadonlyArray<{ name: string; updated_at: number }>,
	repositories: ReadonlyArray<{ name: string; project: string; label: string }>,
): AccountSecrets {
	return {
		secrets: rows.map((row): AccountSecret => {
			const name = String(row.name);
			const shared = repositories
				.filter(other => other.name === name)
				.map(other => (other.label !== "" ? other.label : `repository ${other.project.replace(/^github:/, "")}`));
			return {
				name,
				updatedAt: Number(row.updated_at),
				repositories: [...new Set(shared)].sort((a, b) => a.localeCompare(b)),
			};
		}),
	};
}
