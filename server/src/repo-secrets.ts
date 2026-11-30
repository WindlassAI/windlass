/**
 * A repository's secrets: named values (an API key, a registry token, a database address) a user saves
 * for a repository of their GitHub connection, which the platform hands to that repository's sessions
 * as environment variables. This file has the rules: what may be saved, who is handed a
 * secret, how a value is sealed, and how saved values are taken out of text.
 *
 * Whose they are. The user's, saved in their `user` actor, one row per repository and name, the value
 * sealed (signin/seal.ts, purpose "secret", bound to the user, the repository and the name). A session
 * reads its repository's secrets from there when a turn starts and holds the values in memory for
 * that turn only: never in its stored state. A value is never sent to a browser after it is saved.
 * Which repository a session's secrets are for is what its setup command is saved for
 * (`setupProjectOf`, setup-command.ts): a session on a pasted address or with no repository has none.
 *
 * Who gets them. Every secret goes to the setup command, to MCP servers and to the agent's commands, on every
 * agent. Windlass is handed them in its own environment: an MCP server gets the variables its definition names
 * (`${NAME}`), and a command gets every variable but the credential-looking ones Windlass keeps from the commands
 * it sandboxes, so the session opener names every secret in `passEnv`. An ACP agent is handed them in its
 * environment, which its commands and the platform's checks get.
 *
 * Redaction. Every saved value of a session's repository is taken out of what the sandbox layer hands
 * on: a turn's events, a setup run's output, error text. `SecretRedactor` does it by value, also for
 * a value split over two pieces of a stream. A value a program changed before printing it (base64,
 * a part of it) is not found, and nothing here keeps a value from a program that was handed it.
 */

import {
	MAX_SECRETS_PER_REPOSITORY,
	MAX_SECRET_NAME_CHARS,
	MAX_SECRET_VALUE_BYTES,
	MIN_SECRET_VALUE_CHARS,
	type RepositorySecrets,
	isReservedSecretName,
	reservedSecretName,
} from "./contract.js";
import type { DefaultsDb } from "./repository-defaults.js";
import type { Sealer } from "./signin/seal.js";

/** How many secrets one user may have over all repositories. Reaching it refuses a new one: nothing is dropped to make room. */
export const MAX_SECRETS_PER_USER = 2_000;

export { MAX_SECRETS_PER_REPOSITORY };

/** The database belongs to one user; the value is already sealed for uid, project and name. */
export async function saveRepoSecret(
	db: DefaultsDb,
	{
		project,
		label,
		name,
		sealed,
		now,
	}: { uid: string; project: string; label: string; name: string; sealed: string; now: number },
): Promise<"saved" | "replaced" | "repository_full" | "account_full"> {
	for (let attempt = 0; attempt < 2; attempt += 1) {
		// Keep the pre-write existence check so RETURNING can distinguish two concurrent saves of the same name.
		const [saved] = await db.execute<{ replaced: number }>(
			`WITH prior AS MATERIALIZED (SELECT EXISTS (SELECT 1 FROM repo_secret WHERE project = ? AND name = ?) AS present)
			-- scope: a column of stored tables that nothing reads any more; it takes a constant.
			INSERT INTO repo_secret (project, name, label, scope, sealed, updated_at)
			SELECT ?, ?, ?, 'agent', ?, ? FROM prior WHERE present OR (
				(SELECT COUNT(*) FROM repo_secret WHERE project = ?) < ? AND (SELECT COUNT(*) FROM repo_secret) < ?)
			ON CONFLICT (project, name) DO UPDATE SET label = CASE WHEN excluded.label = '' THEN label ELSE excluded.label END,
				sealed = excluded.sealed, updated_at = excluded.updated_at
			RETURNING (SELECT present FROM prior) AS replaced`,
			project,
			name,
			project,
			name,
			label,
			sealed,
			now,
			project,
			MAX_SECRETS_PER_REPOSITORY,
			MAX_SECRETS_PER_USER,
		);
		if (saved) return saved.replaced ? "replaced" : "saved";
		const [counts] = await db.execute<{ here: number; total: number }>(
			"SELECT (SELECT COUNT(*) FROM repo_secret WHERE project = ?) AS here, COUNT(*) AS total FROM repo_secret",
			project,
		);
		if (counts && counts.here >= MAX_SECRETS_PER_REPOSITORY) return "repository_full";
		if (counts && counts.total >= MAX_SECRETS_PER_USER) return "account_full";
		// A deletion freed a place between the refused write and the count. Try once more.
	}
	throw new Error("the repository secret could not be saved");
}

// ---------------------------------------------------------------------------------------------
// What may be saved
// ---------------------------------------------------------------------------------------------

/** Thrown for a name or value that cannot be saved; `message` is fit to show and never holds a value. */
export class SecretProblem extends Error {}

/** A request may name a variable a person could save under Secrets, in capitals. */
export function validRequestedSecretName(name: unknown): name is string {
	return typeof name === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(name) && !isReservedSecretName(name);
}

export const unavailableSecretName = (name: string) =>
	`${name} cannot be requested; ask your person to set it under Secrets if you need it.`;
export const MAX_SECRET_REQUESTS = 3;

/** Ordinary questions count toward the point at which a builder must stop requesting secrets. */
export function secretRequestLimit(
	name: string,
	asks: number,
	declined: readonly string[],
	period: "run" | "session",
): string | null {
	if (asks >= MAX_SECRET_REQUESTS)
		return `No more secret requests are allowed in this ${period}; three questions have already been recorded.`;
	return declined.includes(name) ? unavailableSecretName(name) : null;
}

/** The name as it is saved: an environment variable's. Throws SecretProblem. */
export function cleanSecretName(raw: unknown): string {
	if (typeof raw !== "string" || raw === "") throw new SecretProblem("A secret needs a name.");
	if (raw.length > MAX_SECRET_NAME_CHARS)
		throw new SecretProblem(`A secret's name can be at most ${MAX_SECRET_NAME_CHARS} characters long.`);
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw))
		throw new SecretProblem(
			"A secret's name is an environment variable's: letters, digits and underscores, not starting with a digit.",
		);
	if (isReservedSecretName(raw)) throw new SecretProblem(reservedSecretName(raw));
	return raw;
}

/**
 * The value as it is saved: exactly what was sent, with the line ends of a text field made plain.
 * Throws SecretProblem for anything else than text, for one shorter than MIN_SECRET_VALUE_CHARS (it
 * could not be taken out of what is shown), longer than MAX_SECRET_VALUE_BYTES, or with a NUL, which no
 * environment can carry. The message never repeats the value.
 */
export function cleanSecretValue(raw: unknown): string {
	if (typeof raw !== "string") throw new SecretProblem("A secret's value must be text.");
	const value = raw.replace(/\r\n?/g, "\n");
	if (value.includes("\0"))
		throw new SecretProblem("A secret's value holds a character an environment variable cannot take.");
	if (value.trim().length < MIN_SECRET_VALUE_CHARS)
		throw new SecretProblem(
			`A secret's value must be at least ${MIN_SECRET_VALUE_CHARS} characters long: a shorter one could not be taken out of what the platform shows.`,
		);
	const bytes = Buffer.byteLength(value, "utf8");
	if (bytes > MAX_SECRET_VALUE_BYTES)
		throw new SecretProblem(
			`A secret's value can be at most ${MAX_SECRET_VALUE_BYTES.toLocaleString("en-US")} bytes long; this one is ${bytes.toLocaleString("en-US")}.`,
		);
	return value;
}

/**
 * A repository's secrets as a client is sent them: the name and when each last changed. Each
 * entry is made here from those fields and no other, so whatever else a row holds, the value
 * included, is not in the answer.
 */
export function listedSecrets(rows: ReadonlyArray<{ name: string; updated_at: number }>): RepositorySecrets {
	return { secrets: rows.map(row => listed(String(row.name), Number(row.updated_at))) };
}

/** A listed secret: one saved before its name was reserved says so (`handedOver` leaves it out). */
export const listed = (name: string, updatedAt: number) => ({
	name,
	updatedAt,
	...(isReservedSecretName(name) && { reserved: true as const }),
});

/** Opened secrets by whether they are handed to anything: one saved before its name was reserved is not. */
export function handedOver<T extends OpenedSecret>(opened: readonly T[]): { given: T[]; reserved: string[] } {
	return {
		given: opened.filter(secret => !isReservedSecretName(secret.name)),
		reserved: opened.filter(secret => isReservedSecretName(secret.name)).map(secret => secret.name),
	};
}

/** The timeline's line for saved secrets that are handed to nothing, once a session. */
export const reservedNote = (names: readonly string[]): string =>
	`${names.join(", ")} ${names.length === 1 ? "is saved under a name that is" : "are saved under names that are"} no longer allowed, so ${names.length === 1 ? "it was" : "they were"} not given to the setup command, MCP servers or the agent. Delete ${names.length === 1 ? "it" : "them"} under Secrets, or save ${names.length === 1 ? "it" : "them"} under another name.`;

/**
 * Of a turn's secrets, those an agent is not handed because it reads the name as its own sign-in
 * (`HarnessCapabilities.ownSignIn`): with one it would stop paying through the platform's relay.
 */
export function withoutOwnSignIn(
	env: Readonly<Record<string, string>>,
	ownSignIn: readonly string[],
): { env: Record<string, string>; withheld: string[] } {
	const withheld = Object.keys(env).filter(name => ownSignIn.includes(name));
	return { env: Object.fromEntries(Object.entries(env).filter(([name]) => !withheld.includes(name))), withheld };
}

/** The timeline's line for one, once a session. */
export const ownSignInNote = (name: string, agent: string): string =>
	`${name} was not given to ${agent}: it would sign in with it instead of your plan or key. Its commands do not get it either; save it under another name if your tests need it.`;

/** A secret with its value, as a session holds it in memory for one turn. */
export interface OpenedSecret {
	name: string;
	value: string;
}

/** Secrets as environment variables: what a setup command, an MCP server's `${NAME}`, an agent and a check are handed. */
export function secretEnvironment(secrets: readonly OpenedSecret[]): Record<string, string> {
	return Object.fromEntries(secrets.map(secret => [secret.name, secret.value]));
}

/** What Windlass is handed of the saved secrets for one turn, and told about them when its session is opened. */
export interface WindlassSecrets {
	/** What is put into Windlass's own environment, where an MCP server's definition reads it: every secret. */
	env: Record<string, string>;
	/** Their names: Windlass keeps a credential-looking variable from the commands it sandboxes unless it is named here. */
	passEnv: string[];
}

export function windlassEnvironment(secrets: readonly OpenedSecret[]): WindlassSecrets {
	return { env: secretEnvironment(secrets), passEnv: secrets.map(secret => secret.name) };
}

// ---------------------------------------------------------------------------------------------
// Sealing
// ---------------------------------------------------------------------------------------------

/** What a sealed value is bound to: its user, its repository and its name. It opens as nothing else. */
function subject(uid: string, project: string, name: string): string {
	return `${uid}\n${project}\n${name}`;
}

export function sealSecret(sealer: Sealer, uid: string, project: string, name: string, value: string): string {
	return sealer.seal("secret", subject(uid, project, name), value);
}

/** Throws `SealError` (signin/seal.ts) for a blob that is not this user's value of that name for that repository, or was sealed with another key. */
export function openSecret(sealer: Sealer, uid: string, project: string, name: string, sealed: string): string {
	return sealer.open("secret", subject(uid, project, name), sealed);
}

// ---------------------------------------------------------------------------------------------
// Taking values out of text
// ---------------------------------------------------------------------------------------------

/** What stands where a value was: which secret it was, never anything of the value. */
export function secretMark(name: string): string {
	return `[secret:${name}]`;
}

/** What the sandbox layer needs of a redactor (sandbox/api.ts). */
export interface Redactor {
	/** False when there is nothing to take out: every method then returns what it was given. */
	readonly active: boolean;
	/** `text` with every value replaced by its mark. */
	text(text: string): string;
	/** Redact every JSON string, including object keys. Returns the value itself when nothing was replaced. */
	deep<T>(value: T): T;
	/** How many characters at the end of `text` may be the beginning of a value that continues in what comes next. */
	held(text: string): number;
}

/**
 * Takes the values of secrets out of text, by value. Besides a value as it is (without white space
 * at its ends, which is left standing), it knows the value as a JSON string holds it (a quote or a
 * line end in it is escaped there), each line of a value of several lines, since a program prints
 * a key's lines one by one, the value with `%` escapes as an address holds it, and the value in base64.
 * Longer forms are replaced first.
 */
/** A base64 form shorter than this is not looked for: it would be found in ordinary text. */
const MIN_BASE64_FORM = 12;

/**
 * The value as base64 holds it, alone or inside something longer (a Basic `user:value` header): for each of the
 * three places a value can start in a group of three bytes, the characters that depend on the value only.
 */
function base64Forms(value: string): string[] {
	const forms: string[] = [];
	for (let before = 0; before < 3; before += 1) {
		const bytes = Buffer.concat([Buffer.alloc(before), Buffer.from(value, "utf8")]);
		const text = bytes.toString("base64");
		// The first group mixes in what stands before the value, the last one what follows it.
		const form = text.slice(before === 0 ? 0 : 4, bytes.length % 3 === 0 ? undefined : text.length - 4);
		if (form.length >= MIN_BASE64_FORM) forms.push(form, form.replace(/\+/g, "-").replace(/\//g, "_"));
	}
	return forms;
}

export class SecretRedactor implements Redactor {
	private readonly forms: Array<{ text: string; mark: string }> = [];

	constructor(secrets: readonly Pick<OpenedSecret, "name" | "value">[]) {
		const seen = new Set<string>();
		const add = (text: string, name: string) => {
			if (text.length < MIN_SECRET_VALUE_CHARS || seen.has(text)) return;
			seen.add(text);
			this.forms.push({ text, mark: secretMark(name) });
		};
		for (const { name, value } of secrets) {
			// Without the white space around it: a value that ends in a line end is found either way, and the line end stays where it was.
			const whole = value.trim();
			add(whole, name);
			add(JSON.stringify(whole).slice(1, -1), name);
			if (whole.includes("\n")) for (const line of whole.split("\n")) add(line.trim(), name);
			add(encodeURIComponent(whole), name);
			for (const form of base64Forms(whole)) add(form, name);
		}
		this.forms.sort((a, b) => b.text.length - a.text.length);
	}

	get active(): boolean {
		return this.forms.length > 0;
	}

	text(text: string): string {
		if (typeof text !== "string" || text.length < MIN_SECRET_VALUE_CHARS) return text;
		for (const form of this.forms) if (text.includes(form.text)) text = text.split(form.text).join(form.mark);
		return text;
	}

	deep<T>(value: T): T {
		if (!this.active) return value;
		if (typeof value === "string") return this.text(value) as T;
		if (Array.isArray(value)) {
			let changed = false;
			const out = value.map((item: unknown) => {
				const next = this.deep(item);
				if (next !== item) changed = true;
				return next;
			});
			return changed ? (out as T) : value;
		}
		if (typeof value === "object" && value !== null) {
			let changed = false;
			const entries = Object.entries(value).map(([key, item]) => {
				const name = this.text(key);
				const next = this.deep(item);
				if (next !== item || name !== key) changed = true;
				return [name, next];
			});
			return changed ? (Object.fromEntries(entries) as T) : value;
		}
		return value;
	}

	held(text: string): number {
		let longest = 0;
		for (const form of this.forms) {
			const first = form.text[0]!;
			// A value that began earlier than this would be whole, or longer than what is left of the text.
			const from = Math.max(0, text.length - (form.text.length - 1));
			for (let at = text.indexOf(first, from); at !== -1; at = text.indexOf(first, at + 1)) {
				const rest = text.length - at;
				if (rest <= longest) break;
				let fits = true;
				for (let index = 1; index < rest; index += 1) {
					if (text.charCodeAt(at + index) !== form.text.charCodeAt(index)) {
						fits = false;
						break;
					}
				}
				if (fits) {
					longest = rest;
					break;
				}
			}
		}
		return longest;
	}
}

/** A redactor with nothing to take out. */
export const NO_REDACTION: Redactor = { active: false, text: text => text, deep: value => value, held: () => 0 };

/**
 * A stream of text with the values taken out, also one that arrives in two pieces: what may be the
 * beginning of a value is held back until the next piece shows whether it is one.
 */
export class RedactingStream {
	private waiting = "";

	constructor(private readonly redactor: Redactor) {}

	/** What of the stream so far can be passed on. */
	push(text: string): string {
		if (!this.redactor.active) return text;
		const whole = this.redactor.text(this.waiting + text);
		const held = this.redactor.held(whole);
		this.waiting = held === 0 ? "" : whole.slice(whole.length - held);
		return held === 0 ? whole : whole.slice(0, whole.length - held);
	}

	get hasTail(): boolean {
		return this.waiting !== "";
	}

	/** The stream ended: what was held back was not a value. */
	flush(): string {
		const rest = this.waiting;
		this.waiting = "";
		return rest;
	}
}
