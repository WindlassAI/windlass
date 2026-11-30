/**
 * The rules of a repository's secrets (server/src/repo-secrets.ts), on their own: no server, no
 * sandbox, nothing sent anywhere. Every value in it is made up here, at random.
 *
 *   cd server && npx tsx ../scripts/secrets-check.ts
 *
 * What it holds to: a name is an environment variable's and none the sandbox relies on; a value has a
 * least and a greatest length and is kept exactly; every secret is handed to the setup command, to
 * Windlass and, by name, to the commands Windlass sandboxes. A sealed value opens for its user,
 * repository and name and as nothing else; the list a client gets has no value; and a saved value is
 * taken out of text, whole, escaped, line by line, and split over two pieces.
 */

import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { DefaultsDb } from "../server/src/repository-defaults.js";
import { MAX_SECRET_NAME_CHARS, MAX_SECRET_VALUE_BYTES, MIN_SECRET_VALUE_CHARS } from "../server/src/contract.js";
import {
	NO_REDACTION,
	RedactingStream,
	SecretProblem,
	SecretRedactor,
	cleanSecretName,
	cleanSecretValue,
	handedOver,
	listedSecrets,
	openSecret,
	ownSignInNote,
	reservedNote,
	saveRepoSecret,
	sealSecret,
	secretMark,
	secretEnvironment,
	validRequestedSecretName,
	windlassEnvironment,
	withoutOwnSignIn,
} from "../server/src/repo-secrets.js";
import { isReservedSecretName, reservedSecretName } from "../server/src/contract.js";
import { capabilitiesOf } from "../server/src/sandbox/harnesses.js";
import { hostedKeyEnv, windlassPlanEnv } from "../server/src/sandbox/hosted-keys.js";
import { SealError, createSealer } from "../server/src/signin/seal.js";
import { OkReport } from "./check-report.js";

const tally = new OkReport();
const { expect } = tally;

function refused(clean: () => unknown): string | null {
	try {
		clean();
		return null;
	} catch (error) {
		return error instanceof SecretProblem ? error.message : `another error: ${String(error)}`;
	}
}

/** A made-up value: nothing here is a real credential. */
const made = (bytes = 18) => `wlpcheck_${randomBytes(bytes).toString("base64url")}`;

if (process.argv.includes("--redaction")) {
	checkRedaction();
	process.exit(tally.failures ? 1 : 0);
}

// Names.
expect(
	"an environment variable's name is taken as it is",
	cleanSecretName("NPM_TOKEN") === "NPM_TOKEN" &&
		cleanSecretName("_x9") === "_x9" &&
		cleanSecretName("database_url") === "database_url",
);
expect(
	"anything else is refused",
	["", "9LIVES", "MY-TOKEN", "MY TOKEN", "A=B", "TOKEN\n", "É", undefined, null, 7, ["A"]].every(
		name => refused(() => cleanSecretName(name)) !== null,
	),
);
expect(
	`a name of ${MAX_SECRET_NAME_CHARS} characters is taken, and one more is refused`,
	cleanSecretName("A".repeat(MAX_SECRET_NAME_CHARS)).length === MAX_SECRET_NAME_CHARS &&
		refused(() => cleanSecretName("A".repeat(MAX_SECRET_NAME_CHARS + 1))) !== null,
);
// One rule for a name saved under Secrets and for one an agent asks for.
const reserved = [
	"PATH",
	"HOME",
	"path",
	"WLP_SETUP",
	"WLP_RUN_TAG",
	"WINDLASS_ACCESS_TOKEN_FILE",
	"windlass_wake",
	"LD_PRELOAD",
	"LD_LIBRARY_PATH",
	"DYLD_INSERT_LIBRARIES",
	"XDG_DATA_HOME",
	"BUN_BE_BUN",
	"NODE_OPTIONS",
	"DOCKER_HOST",
	"E2B_SANDBOX",
	"BASH_ENV",
	"ENV",
	"IFS",
	"TMPDIR",
	"HTTPS_PROXY",
	"https_proxy",
	"FTP_PROXY",
	"LC_ALL",
	"SHELL",
	"USER",
	// What configures or redirects an agent.
	"ANTHROPIC_AUTH_TOKEN",
	"ANTHROPIC_BASE_URL",
	"ANTHROPIC_MODEL",
	"ANTHROPIC_CUSTOM_HEADERS",
	"CLAUDE_CODE_USE_BEDROCK",
	"CLAUDE_CODE_USE_VERTEX",
	"CLAUDE_CODE_USE_FOUNDRY",
	"CLAUDE_CODE_OAUTH_TOKEN",
	"CLAUDE_CONFIG_DIR",
	"CODEX_CONFIG",
	"CODEX_HOME",
	"CODEX_SQLITE_HOME",
	"CODEX_API_KEY",
	"OPENCODE_CONFIG",
	"OPENCODE_PERMISSION",
	"OPENAI_BASE_URL",
	"INITIAL_AGENT_MODE",
	// Git and TLS.
	"GIT_SSH_COMMAND",
	"GIT_ASKPASS",
	"GIT_CONFIG",
	"GIT_CONFIG_COUNT",
	"GIT_CONFIG_KEY_0",
	"GIT_SSL_CAINFO",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
	"REQUESTS_CA_BUNDLE",
	"CURL_CA_BUNDLE",
	"OPENSSL_CONF",
	"GCONV_PATH",
];
const upper = (name: string) => name === name.toUpperCase();
expect(
	"a name that would change how the sandbox or an agent runs is refused, in any case of letters, where it is saved and where an agent asks for it",
	reserved.every(
		name =>
			isReservedSecretName(name) &&
			refused(() => cleanSecretName(name)) === reservedSecretName(name) &&
			!validRequestedSecretName(name),
	),
	reserved.filter(name => !isReservedSecretName(name) || validRequestedSecretName(name)).join(", "),
);
const allowed = [
	"PATHS",
	"MY_HOME",
	"WLPX",
	"NODE",
	"DATABASE_URL",
	"SENTRY_DSN",
	"PGPASSWORD",
	"AWS_ACCESS_KEY_ID",
	// A person's own GitHub identity and registry settings: the platform's git and publish never run with a secret.
	"GITHUB_TOKEN",
	"GH_TOKEN",
	"NPM_CONFIG_REGISTRY",
	// Model keys an application's tests need; an agent that would sign in with one is not handed it (below).
	"ANTHROPIC_API_KEY",
	"OPENAI_API_KEY",
	"GEMINI_API_KEY",
	"OPENROUTER_API_KEY",
	// What only a person's own commands load: no agent and no helper of the platform's is such a program.
	"PYTHONPATH",
	"PYTHONSTARTUP",
	"PYTHONHOME",
	"PYTHONINSPECT",
	"PYTHONUSERBASE",
	"PYTHONWARNINGS",
	"PERL5OPT",
	"PERL5LIB",
	"PERLLIB",
	"RUBYOPT",
	"RUBYLIB",
	"RUBYGEMS_GEMDEPS",
	"GEM_HOME",
	"GEM_PATH",
	"JAVA_TOOL_OPTIONS",
	"JDK_JAVA_OPTIONS",
	"DOTNET_STARTUP_HOOKS",
];
expect(
	"names that only look like them, a GitHub token, npm's settings, model keys and what an interpreter loads are taken on both paths",
	allowed.every(
		name => cleanSecretName(name) === name && validRequestedSecretName(name) === upper(name) && upper(name),
	),
	allowed.filter(name => isReservedSecretName(name)).join(", "),
);
expect(
	"an agent asks in capitals only",
	!validRequestedSecretName("service_token") && validRequestedSecretName("SERVICE_TOKEN"),
);

// A row saved before its name was reserved, and a name an agent would sign in with.
{
	const rows = [
		{ name: "ANTHROPIC_API_KEY", value: made() },
		{ name: "CODEX_CONFIG", value: made() },
		{ name: "OPENAI_API_KEY", value: made() },
		{ name: "DEPLOY_KEY", value: made() },
	];
	const { given, reserved: skipped } = handedOver(rows);
	expect(
		"a secret saved under a name that is now refused is handed to nothing, and the others are",
		given.map(row => row.name).join() === "ANTHROPIC_API_KEY,OPENAI_API_KEY,DEPLOY_KEY" &&
			skipped.join() === "CODEX_CONFIG",
	);
	expect(
		"the timeline says so in one line, and the list marks it",
		reservedNote(skipped) ===
			"CODEX_CONFIG is saved under a name that is no longer allowed, so it was not given to the setup command, MCP servers or the agent. Delete it under Secrets, or save it under another name." &&
			JSON.stringify(
				listedSecrets(rows.map(row => ({ name: row.name, updated_at: 1 }))).secrets.map(row => row.reserved),
			) === "[null,true,null,null]" &&
			new SecretRedactor(rows).text(rows[1]!.value) === secretMark("CODEX_CONFIG"),
	);
	const env = secretEnvironment(given);
	const kept = (id: "claude" | "codex" | "opencode") =>
		Object.keys(withoutOwnSignIn(env, capabilitiesOf(id).ownSignIn).env).join();
	expect(
		"an agent is not handed the name it would sign in with, and the other agents are",
		kept("claude") === "OPENAI_API_KEY,DEPLOY_KEY" &&
			kept("codex") === "ANTHROPIC_API_KEY,DEPLOY_KEY" &&
			kept("opencode") === "DEPLOY_KEY",
		[kept("claude"), kept("codex"), kept("opencode")].join(" | "),
	);
	// Windlass reads the key variable of the provider its turn names: the one a key-paid turn sets, none on a plan.
	const lease = { placeholder: "wlp-model.fixture", env: { WINDLASS_MODEL_BASE_URL: "http://127.0.0.1:1" } } as never;
	const windlass = (turnSets: Record<string, string>) =>
		withoutOwnSignIn(
			env,
			capabilitiesOf("windlass").ownSignIn.filter(name => name in turnSets),
		).withheld.join();
	expect(
		"Windlass is not handed the key variable its turn signs in with, by the same rule, and is on a plan",
		windlass(hostedKeyEnv("windlass", { provider: "openai" }, lease)) === "OPENAI_API_KEY" &&
			windlass(hostedKeyEnv("windlass", { provider: "anthropic" }, lease)) === "ANTHROPIC_API_KEY" &&
			windlass(windlassPlanEnv(lease, "/run/token.json")) === "" &&
			(["openai", "anthropic", "google", "openrouter"] as const).every(provider =>
				Object.keys(hostedKeyEnv("windlass", { provider }, lease)).some(name =>
					capabilitiesOf("windlass").ownSignIn.includes(name),
				),
			),
	);
	expect(
		"its line says what was withheld, from whom and why",
		withoutOwnSignIn(env, capabilitiesOf("claude").ownSignIn).withheld.join() === "ANTHROPIC_API_KEY" &&
			ownSignInNote("ANTHROPIC_API_KEY", "Claude Code") ===
				"ANTHROPIC_API_KEY was not given to Claude Code: it would sign in with it instead of your plan or key. Its commands do not get it either; save it under another name if your tests need it.",
	);
}

// Values.
const value = made();
expect("a value is kept exactly, spaces at its ends included", cleanSecretValue(` ${value} `) === ` ${value} `);
expect(
	"the line ends of a text field are made plain, and nothing else is changed",
	cleanSecretValue("-----BEGIN KEY-----\r\nabc\r\n-----END KEY-----\r\n") ===
		"-----BEGIN KEY-----\nabc\n-----END KEY-----\n",
);
expect(
	`a value shorter than ${MIN_SECRET_VALUE_CHARS} characters is refused, also one padded with spaces`,
	refused(() => cleanSecretValue("1234567")) !== null &&
		refused(() => cleanSecretValue("  1234567  ")) !== null &&
		cleanSecretValue("12345678") === "12345678",
);
expect(
	`a value of ${MAX_SECRET_VALUE_BYTES} bytes is taken, and one byte more is refused`,
	cleanSecretValue("x".repeat(MAX_SECRET_VALUE_BYTES)).length === MAX_SECRET_VALUE_BYTES &&
		refused(() => cleanSecretValue("x".repeat(MAX_SECRET_VALUE_BYTES + 1))) !== null,
);
expect(
	"the limit is in bytes: characters of several bytes count as that many",
	refused(() => cleanSecretValue("é".repeat(MAX_SECRET_VALUE_BYTES / 2 + 1))) !== null &&
		refused(() => cleanSecretValue("é".repeat(MAX_SECRET_VALUE_BYTES / 2))) === null,
);
expect(
	"a NUL and anything that is not text are refused",
	[`${value}\0`, undefined, null, 12345678, [value], { value }].every(
		raw => refused(() => cleanSecretValue(raw)) !== null,
	),
);
expect(
	"no refusal repeats the value",
	[`${value}\0`, `${value}${"x".repeat(MAX_SECRET_VALUE_BYTES)}`].every(
		raw => !(refused(() => cleanSecretValue(raw)) ?? "").includes(value),
	),
);
// Whom a secret is given to.
const held = [
	{ name: "NPM_TOKEN", value: made() },
	{ name: "SENTRY_DSN", value: made() },
	{ name: "PREVIEW_HOST", value: made() },
	{ name: "DEPLOY_KEY", value: made() },
];
const sorted = (names: Iterable<string>) => [...names].sort().join();
{
	const handed = windlassEnvironment(held);
	expect(
		"the setup command and Windlass are handed every secret, with the saved values",
		sorted(Object.keys(secretEnvironment(held))) === "DEPLOY_KEY,NPM_TOKEN,PREVIEW_HOST,SENTRY_DSN" &&
			held.every(secret => handed.env[secret.name] === secret.value),
	);
	expect(
		"Windlass is told to pass every one to the commands it sandboxes, whatever its name looks like",
		sorted(handed.passEnv) === "DEPLOY_KEY,NPM_TOKEN,PREVIEW_HOST,SENTRY_DSN",
	);
}

// Sealing.
{
	const sealer = createSealer(randomBytes(32));
	const secret = made(24);
	const sealed = sealSecret(sealer, "u_ada", "github:7101", "NPM_TOKEN", secret);
	const opens = (how: () => string): string => {
		try {
			return how();
		} catch (error) {
			return error instanceof SealError ? `SealError:${error.reason}` : `another error: ${String(error)}`;
		}
	};
	expect(
		"a sealed value opens as what it was",
		openSecret(sealer, "u_ada", "github:7101", "NPM_TOKEN", sealed) === secret,
	);
	expect(
		"the blob does not hold the value, in any plain form",
		!sealed.includes(secret) &&
			!sealed.includes(Buffer.from(secret).toString("base64url")) &&
			!Buffer.from(sealed.split(".")[3] ?? "", "base64url")
				.toString("latin1")
				.includes(secret),
	);
	expect(
		"two sealings of one value differ",
		sealSecret(sealer, "u_ada", "github:7101", "NPM_TOKEN", secret) !== sealed,
	);
	expect(
		"it does not open for another user",
		opens(() => openSecret(sealer, "u_bob", "github:7101", "NPM_TOKEN", sealed)) === "SealError:tampered",
	);
	expect(
		"nor for another repository",
		opens(() => openSecret(sealer, "u_ada", "github:7102", "NPM_TOKEN", sealed)) === "SealError:tampered",
	);
	expect(
		"nor under another name",
		opens(() => openSecret(sealer, "u_ada", "github:7101", "NPM_TOKEN2", sealed)) === "SealError:tampered",
	);
	expect(
		"nor as a sign-in, nor a sign-in as a secret",
		opens(() => sealer.open("user", "u_ada", sealed)) === "SealError:tampered" &&
			opens(() => openSecret(sealer, "u_ada", "github:7101", "NPM_TOKEN", sealer.seal("user", "u_ada", secret))) ===
				"SealError:tampered",
	);
	expect(
		"nor with another server secret, which is said as that",
		opens(() => openSecret(createSealer(randomBytes(32)), "u_ada", "github:7101", "NPM_TOKEN", sealed)) ===
			"SealError:key",
	);
	const parts = sealed.split(".");
	parts[3] = `${parts[3]![0] === "A" ? "B" : "A"}${parts[3]!.slice(1)}`;
	expect(
		"nor after a change",
		opens(() => openSecret(sealer, "u_ada", "github:7101", "NPM_TOKEN", parts.join("."))) === "SealError:tampered",
	);
	expect(
		"a value of several lines and of the greatest length comes back exactly",
		[`-----BEGIN-----\n${made(40)}\n-----END-----\n`, "é".repeat(MAX_SECRET_VALUE_BYTES / 2)].every(
			long => openSecret(sealer, "u", "p", "N", sealSecret(sealer, "u", "p", "N", long)) === long,
		),
	);
}

// Let every database statement yield so saves started together overlap, including their limit checks.
{
	const sqlite = new DatabaseSync(":memory:");
	sqlite.exec(
		"CREATE TABLE repo_secret (project TEXT, name TEXT, label TEXT, scope TEXT NOT NULL, sealed TEXT, updated_at INTEGER, PRIMARY KEY (project, name))",
	);
	const db: DefaultsDb = {
		async execute<Row extends Record<string, unknown>>(query: string, ...args: unknown[]): Promise<Row[]> {
			await new Promise<void>(done => setImmediate(done));
			return sqlite.prepare(query).all(...(args as Array<string | number>)) as Row[];
		},
	};
	const initial = {
		uid: "u_ada",
		project: "here",
		label: "acme/harbor",
		sealed: "fixture",
		now: 10,
	};
	const save = (name: string) => saveRepoSecret(db, { ...initial, name });
	const seed = sqlite.prepare("INSERT INTO repo_secret VALUES (?, ?, '', 'setup', 'fixture', 1)");
	for (let i = 0; i < 49; i++) seed.run("here", `OLD_${i}`);
	const count = (project?: string) =>
		(project === undefined
			? sqlite.prepare("SELECT COUNT(*) AS n FROM repo_secret").get()
			: sqlite.prepare("SELECT COUNT(*) AS n FROM repo_secret WHERE project = ?").get(project)
		)?.n;
	const pair = await Promise.all([save("NEW_0"), save("NEW_1")]);
	expect(
		"two concurrent saves at 49 leave 50 secrets and one repository refusal",
		count("here") === 50 && pair.sort().join() === "repository_full,saved",
	);

	sqlite.exec("DELETE FROM repo_secret WHERE name LIKE 'NEW%'");
	for (let i = 0; i < 1950; i++) seed.run(`other_${Math.floor(i / 50)}`, `OLD_${i}`);
	const many = await Promise.all(Array.from({ length: 20 }, (_, i) => save(`NEW_${i}`)));
	expect(
		"twenty saves at 49 in the repository and 1,999 in the account fill the last place once",
		count("here") === 50 &&
			count() === 2000 &&
			many.filter(r => r === "saved").length === 1 &&
			many.filter(r => r === "repository_full").length === 19,
	);
	expect(
		"a repository with room reports the account limit",
		(await saveRepoSecret(db, { ...initial, project: "empty", name: "NEW" })) === "account_full" && count() === 2000,
	);
	const winner = `NEW_${many.indexOf("saved")}`;
	const replaced = await saveRepoSecret(db, {
		...initial,
		name: winner,
		label: "",
		sealed: "replacement",
		now: 20,
	});
	const row = sqlite
		.prepare(
			"SELECT label, updated_at, sealed = 'replacement' AS updated FROM repo_secret WHERE project = 'here' AND name = ?",
		)
		.get(winner);
	expect(
		"at both limits a replacement updates the value and time and keeps the last known label",
		replaced === "replaced" && row?.label === initial.label && row.updated_at === 20 && row.updated === 1,
	);
	sqlite.exec("DELETE FROM repo_secret WHERE project = 'here'");
	const same = await Promise.all([save("SAME"), save("SAME")]);
	expect(
		"concurrent saves of one new name report one creation and one replacement",
		same.sort().join() === "replaced,saved" && count("here") === 1,
	);
	sqlite.close();
}

// What a client is sent.
{
	const secret = made();
	const rows = [
		{
			name: "NPM_TOKEN",
			scope: "setup",
			updated_at: 1_700_000_000_000,
			sealed: `wlps1.x.y.${secret}.z`,
			value: secret,
			label: "acme/harbor",
			project: "github:7101",
		},
	];
	const listed = listedSecrets(rows);
	expect(
		"the list has the name and the time",
		listed.secrets.length === 1 &&
			listed.secrets[0]!.name === "NPM_TOKEN" &&
			listed.secrets[0]!.updatedAt === 1_700_000_000_000,
	);
	expect(
		"and nothing else of a row: no value, sealed or not",
		!JSON.stringify(listed).includes(secret) && Object.keys(listed.secrets[0]!).sort().join() === "name,updatedAt",
	);
}

function checkRedaction() {
	{
		const value = "p@ss w/rd+" + made(8);
		const redactor = new SecretRedactor([{ name: "DB_PASSWORD", value }]);
		const basic = Buffer.from(`deploy:${value}`).toString("base64");
		const shown = redactor.text(
			`postgres://app:${encodeURIComponent(value)}@db/x Authorization: Basic ${basic} ${Buffer.from(value).toString("base64url")}`,
		);
		const decoded = (text: string) => Buffer.from(text, "base64").toString("utf8");
		expect(
			"a value is taken out with % escapes in an address, and in base64, alone or after a user name",
			!shown.includes(encodeURIComponent(value)) &&
				shown.split(secretMark("DB_PASSWORD")).length === 4 &&
				!shown.split(/\s+/).some(piece => decoded(piece).includes(value.slice(4))),
			shown,
		);
	}
	const token = made();
	const quoted = `pa"ss\\word ${made(6)}`;
	const key = `-----BEGIN PRIVATE KEY-----\n${made(30)}\n${made(30)}\n-----END PRIVATE KEY-----\n`;
	const redactor = new SecretRedactor([
		{ name: "NPM_TOKEN", value: token },
		{ name: "DB_PASSWORD", value: quoted },
		{ name: "DEPLOY_KEY", value: key },
	]);
	const mark = secretMark("NPM_TOKEN");
	expect(
		"a value is replaced by the name of its secret, wherever it stands and however often",
		redactor.text(`a ${token} b ${token}`) === `a ${mark} b ${mark}` && redactor.text(token) === mark,
	);
	expect(
		"text without one is left as it is",
		redactor.text("npm ci\nadded 3 packages\n") === "npm ci\nadded 3 packages\n" && redactor.text("") === "",
	);
	const asJson = JSON.stringify({ output: `password is ${quoted}` });
	const escaped = JSON.stringify(quoted).slice(1, -1);
	expect(
		"a value is found as a JSON string holds it, with its quote and backslash escaped",
		escaped !== quoted &&
			asJson.includes(escaped) &&
			!redactor.text(asJson).includes(escaped) &&
			redactor.text(asJson).includes(secretMark("DB_PASSWORD")),
	);
	const printed = redactor.text(`cat key.pem\n${key}`);
	expect(
		"a value of several lines is taken out whole, and line by line when its lines are printed apart",
		!key
			.split("\n")
			.filter(line => line.length >= MIN_SECRET_VALUE_CHARS)
			.some(line => printed.includes(line)) &&
			!redactor
				.text(
					key
						.split("\n")
						.map(line => `  | ${line}`)
						.join("\n"),
				)
				.includes(key.split("\n")[1]!),
	);
	const event = {
		type: "tool.settled",
		data: {
			callId: "c1",
			output: `token=${token}`,
			nested: [{ text: `again ${token}` }],
			count: 3,
			flag: true,
			none: null,
		},
		[token]: "field name",
	};
	const cleaned = redactor.deep(event);
	expect(
		"every text of an event is cleaned, at any depth, and nothing else of it is touched",
		cleaned.data.output === `token=${mark}` &&
			cleaned.data.nested[0]!.text === `again ${mark}` &&
			cleaned.data.count === 3 &&
			cleaned.data.flag === true &&
			cleaned.data.none === null &&
			cleaned.type === "tool.settled" &&
			!(token in cleaned) &&
			cleaned[mark] === "field name",
	);
	const untouched = { type: "step.started", data: { step: 1 } };
	expect(
		"an event without a value is handed on as the same object",
		redactor.deep(untouched) === untouched && event.data.output.includes(token),
	);
	expect(
		"a redactor with nothing to take out changes nothing",
		!new SecretRedactor([]).active &&
			new SecretRedactor([]).text(token) === token &&
			NO_REDACTION.deep(event) === event,
	);

	// A stream cut at every possible place: no piece that is passed on, and no joining of them, holds the value.
	const whole = `before ${token} between ${token} after`;
	let leaks = 0;
	let wrong = 0;
	for (let cut = 0; cut <= whole.length; cut += 1) {
		const stream = new RedactingStream(redactor);
		const pieces = [stream.push(whole.slice(0, cut)), stream.push(whole.slice(cut)), stream.flush()];
		if (pieces.some(piece => piece.includes(token)) || pieces.join("").includes(token)) leaks += 1;
		if (pieces.join("") !== `before ${mark} between ${mark} after`) wrong += 1;
	}
	expect(
		"a value split over two pieces of a stream is taken out wherever the split falls, and nothing else is lost",
		leaks === 0 && wrong === 0,
		`${leaks} leaks, ${wrong} wrong joins`,
	);
	let dribbled = "";
	const slow = new RedactingStream(redactor);
	for (const character of whole) dribbled += slow.push(character);
	dribbled += slow.flush();
	expect("also when it arrives one character at a time", dribbled === `before ${mark} between ${mark} after`);
	const partial = new RedactingStream(redactor);
	const first = partial.push(`ends with ${token.slice(0, 10)}`);
	expect(
		"what only begins like a value is held back, and passed on when the stream ends or goes on otherwise",
		first === "ends with " &&
			partial.flush() === token.slice(0, 10) &&
			(() => {
				const other = new RedactingStream(redactor);
				return (
					other.push(`x ${token.slice(0, 10)}`) + other.push("!? and more") === `x ${token.slice(0, 10)}!? and more`
				);
			})(),
	);
	expect(
		"held counts no more than a value's beginning",
		redactor.held(`abc ${token.slice(0, 5)}`) === 5 &&
			// Not the first character of a form of the value (its base64 forms begin with b, c and d).
			redactor.held("xyz") === 0 &&
			redactor.held(`${token} tail`) === 0,
	);
	const big = "x".repeat(200_000) + token;
	const began = performance.now();
	const out = redactor.text(big);
	redactor.held(big.slice(0, -3));
	expect(
		"a long output costs little",
		!out.includes(token) && performance.now() - began < 500,
		`${Math.round(performance.now() - began)} ms`,
	);
}

checkRedaction();
process.exit(tally.summary("\nAll checks passed.", failed => `\n${failed} check(s) failed.`));
