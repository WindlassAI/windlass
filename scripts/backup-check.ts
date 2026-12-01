/**
 * Checks of the bucket seam (server/src/bucket/) and of the copies of Windlass's session data that are
 * kept through it (server/src/sandbox/backup.ts). Run with:
 *
 *   cd server && npx tsx ../scripts/backup-check.ts               no network, no Docker: the stand-in, the
 *                                                                 signer against AWS's published example,
 *                                                                 and the backups on a scripted sandbox
 *   cd server && npx tsx ../scripts/backup-check.ts --bucket      and the S3 store against a real bucket
 *   cd server && npx tsx ../scripts/backup-check.ts --bucket --docker
 *                                                                 and the real scripts in real containers
 *                                                                 of the sandbox image, with a real
 *                                                                 Windlass, through that bucket
 *
 *   cd server && npx tsx ../scripts/backup-check.ts --agents-docker[=claude,codex,opencode]
 *                                                                 and Claude Code's, Codex's and OpenCode's
 *                                                                 copies in real containers of their local
 *                                                                 harness images, one at a time
 *
 * `--agents-docker` needs no bucket and no sign-in. For each agent, in its newest local harness image
 * (ghcr.io/windlassai/windlass-platform-<agent>, or WLP_CHECK_<AGENT>_IMAGE): a real ACP turn in a
 * container with no network (`session/new`, then a prompt to a model URL nothing answers, which the
 * agent records before it gives up), the real pack script, a second container where `session/resume`
 * of that id must first fail, the real restore script there (the transfer is a stand-in curl handing
 * over the archive the first packed: the bucket's part is `--docker`'s), and then `session/resume` of
 * the same id, which must succeed. The containers carry the label dev.windlass-platform=1 and are
 * removed at the end.
 *
 * `--bucket` needs the bucket's settings in the environment: the server's own (WLP_BUCKET_ENDPOINT,
 * WLP_BUCKET_NAME, WLP_BUCKET_ACCESS_KEY_ID, WLP_BUCKET_SECRET_ACCESS_KEY; config.ts), or, when those
 * are not set, R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. Everything it writes
 * is under a prefix of this run's own (`wlp-check-<random>/`), is removed in `finally`, and the run
 * ends by listing that prefix to show nothing is left. It sends a few dozen small requests.
 *
 * `--docker` runs scripted (demo) turns: Windlass's real engine and real tool calls with a scripted
 * model, so no model is called, no sign-in is needed and no token exists. Each sandbox is a container
 * with a data volume of its own, so a second one is what a sandbox that replaces a lost one is on E2B:
 * a disk that has never seen the session. The containers and volumes carry the label
 * dev.windlass-platform=1 and are removed at the end.
 *
 * Nothing this prints holds a setting of the bucket, a link or a signature: its last check reads its
 * own output for them.
 */

import { imageId } from "./check-image.js";
import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { bucketSettings } from "./check-bucket.js";
import { S3ObjectStore, type S3Settings } from "../server/src/bucket/s3.js";
import { StandInObjectStore } from "../server/src/bucket/stand-in.js";
import { ObjectStoreError, type ObjectStore } from "../server/src/bucket/store.js";
import { backupConfig } from "../server/src/config.js";
import { HARNESS_IDS, type HarnessId, type WindlassEvent } from "../server/src/contract.js";
import type { ExecOptions, ExecResult, SandboxHandle, ScriptedModel } from "../server/src/sandbox/api.js";
import {
	BACKUP_ENV,
	LINK_TTL_MS,
	SandboxSessionBackups,
	findCommand,
	packScript,
	restoreScript,
	sessionFilesEnv,
} from "../server/src/sandbox/backup.js";
import { capabilitiesOf } from "../server/src/sandbox/harnesses.js";
import { WINDLASS_SESSION_FILES, sessionFilesOf } from "../server/src/sandbox/session-files.js";
import { DATA_DIR, randomId } from "../server/src/sandbox/provider.js";
import { sleep } from "./check-wait.js";
import { Report } from "./check-report.js";

const withBucket = process.argv.includes("--bucket");
const withDocker = process.argv.includes("--docker");
const withAgentsDocker = process.argv.some(arg => arg === "--agents-docker" || arg.startsWith("--agents-docker="));
const run = randomId(4);
const tally = new Report({ print: say });
const { expect } = tally;
/** Everything printed, for the last check. */
let printed = "";
/** What must never be printed: the bucket's settings, and every link this run was handed. */
const secrets: string[] = [];

function say(line: string): void {
	printed += `${line}\n`;
	console.log(line);
}
function info(text: string): void {
	say(`INFO  ${text.trim().replace(/\s*\n\s*/g, " | ")}`);
}
async function section(name: string, body: () => Promise<void>): Promise<void> {
	say(`\n== ${name}`);
	try {
		await body();
	} catch (error) {
		tally.failures += 1;
		say(`FAIL  ${name}: unexpected error  ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
	}
}
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

// ---------------------------------------------------------------------------------------------
// The stand-in
// ---------------------------------------------------------------------------------------------

async function standIn(name: string, make: (now: () => number) => StandInObjectStore): Promise<void> {
	let clock = 1_000_000;
	const store = make(() => clock);
	const key = "sessions/u1/s_1.tgz";
	const body = Buffer.from("eleven byte");
	expect(`${name}: an object that was never written has no size`, (await store.size(key)) === null);
	const put = await store.linkToPut(key, { size: body.length, ttlMs: 60_000 });
	expect(
		`${name}: a link to upload takes exactly the bytes it was made for`,
		store.use(put.url, "PUT", Buffer.from("twelve bytes")).status === 403 &&
			(await store.size(key)) === null &&
			store.use(put.url, "PUT", body).status === 200 &&
			(await store.size(key)) === body.length,
	);
	expect(`${name}: a link to upload downloads nothing`, store.use(put.url, "GET").status === 403);
	const get = await store.linkToGet(key, { ttlMs: 60_000 });
	const fetched = store.use(get.url, "GET");
	expect(
		`${name}: a link to download gives the object back, and uploads nothing`,
		fetched.status === 200 && fetched.body?.equals(body) === true && store.use(get.url, "PUT", body).status === 403,
	);
	expect(
		`${name}: a link reaches one key`,
		store.use(get.url.replace("s_1.tgz", "s_2.tgz"), "GET").status === 403 &&
			store.use(get.url.replace(/signature=[0-9a-f]{8}/, "signature=00000000"), "GET").status === 403,
	);
	expect(
		`${name}: a ranged read returns just the requested prefix`,
		Buffer.from((await store.readStart(key, 3))!).equals(body.subarray(0, 3)) &&
			(await store.readStart("missing", 33)) === null,
	);
	const other = make(() => clock);
	expect(`${name}: a link of another store opens nothing`, other.use(get.url, "GET").status === 403);
	clock += 60_001;
	expect(
		`${name}: a link stops working when its time is up`,
		store.use(get.url, "GET").status === 403 &&
			store.use(put.url, "PUT", body).status === 403 &&
			get.expiresAt === 1_060_000,
	);
	const copyKey = "sessions/u2/s_1.tgz";
	expect(
		`${name}: a copy inside the store gives the other key the same bytes, and a copy of nothing is false`,
		(await store.copy(key, copyKey)) === true &&
			store.use((await store.linkToGet(copyKey, { ttlMs: 60_000 })).url, "GET").body?.equals(body) === true &&
			(await store.copy("sessions/u1/none.tgz", "sessions/u2/none.tgz")) === false &&
			(await store.size("sessions/u2/none.tgz")) === null,
	);
	const copyRefused = await store.copy(key, "sessions/../other").then(
		() => "copied",
		(error: unknown) => (error instanceof ObjectStoreError ? "refused" : "another error"),
	);
	expect(`${name}: a copy to a key that would leave its place is refused`, copyRefused === "refused");
	await store.remove(copyKey);
	await store.remove(key);
	const again = await store.linkToGet(key, { ttlMs: 60_000 });
	expect(
		`${name}: a removed object is gone, removing it again is no error, and a download of it answers 404`,
		(await store.size(key)) === null &&
			(await store.remove(key).then(() => true)) &&
			store.use(again.url, "GET").status === 404,
	);
	const refused = await store.linkToGet("sessions/../other", { ttlMs: 1 }).then(
		() => "signed",
		(error: unknown) => (error instanceof ObjectStoreError ? "refused" : "another error"),
	);
	expect(`${name}: a key that would leave its place is refused`, refused === "refused");
}

// ---------------------------------------------------------------------------------------------
// The signer, with no network
// ---------------------------------------------------------------------------------------------

async function signer(): Promise<void> {
	// The example of AWS's own documentation ("Authenticating Requests: Using Query Parameters"), whose key pair is published there.
	const example: S3Settings = {
		endpoint: "https://s3.amazonaws.com",
		region: "us-east-1",
		bucket: "examplebucket",
		accessKeyId: "AKIAIOSFODNN7EXAMPLE",
		secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
		style: "virtual",
	};
	const at = Date.UTC(2013, 4, 24, 0, 0, 0);
	const store = new S3ObjectStore(example, { now: () => at });
	const link = await store.linkToGet("test.txt", { ttlMs: 86_400_000 });
	expect(
		"a link to download is the presigned URL of AWS's published example, to the signature",
		link.url ===
			"https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404" &&
			link.expiresAt === at + 86_400_000,
		link.url.replace(/X-Amz-Signature=.*/, "X-Amz-Signature=..."),
	);
	const put = await store.linkToPut("sessions/u1/s_1.tgz", { size: 1234, ttlMs: 5 * 60_000 });
	const url = new URL(put.url);
	expect(
		"a link to upload signs the size, lasts as long as it was asked to, and holds the key's id but not its secret",
		url.searchParams.get("X-Amz-SignedHeaders") === "content-length;host" &&
			url.searchParams.get("X-Amz-Expires") === "300" &&
			url.pathname === "/sessions/u1/s_1.tgz" &&
			!put.url.includes(example.secretAccessKey) &&
			!put.url.includes(encodeURIComponent(example.secretAccessKey)),
		`${url.pathname}, signed headers ${url.searchParams.get("X-Amz-SignedHeaders")}`,
	);
	const other = await store.linkToPut("sessions/u1/s_1.tgz", { size: 1235, ttlMs: 5 * 60_000 });
	expect(
		"another size is another signature",
		new URL(other.url).searchParams.get("X-Amz-Signature") !== url.searchParams.get("X-Amz-Signature"),
	);

	const path = new S3ObjectStore(
		{ ...example, endpoint: "https://account.example.com/examplebucket/", style: "path" },
		{ now: () => at },
	);
	const pathLink = new URL((await path.linkToGet("a/b.tgz", { ttlMs: 60_000 })).url);
	expect(
		"in path style the bucket is in the path, once, also when the endpoint was given with it",
		pathLink.host === "account.example.com" && pathLink.pathname === "/examplebucket/a/b.tgz",
		`${pathLink.host}${pathLink.pathname}`,
	);

	// The server's own requests, on a `fetch` that answers as a store does when it refuses.
	const seen: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
	const answers: Array<() => Response | Promise<Response>> = [];
	const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
		seen.push({ url: String(input), method: init?.method ?? "GET", headers: init?.headers as Record<string, string> });
		const next = answers.shift();
		if (next === undefined) throw new Error("no answer prepared");
		return next();
	}) as typeof fetch;
	const asked = new S3ObjectStore(example, { now: () => at, fetch: fake });
	answers.push(() => new Response(null, { status: 200, headers: { "content-length": "4321" } }));
	expect(
		"size() is a signed HEAD of the object, with nothing in its address but the key",
		(await asked.size("test.txt")) === 4321 &&
			seen[0].method === "HEAD" &&
			seen[0].url === "https://examplebucket.s3.amazonaws.com/test.txt" &&
			/^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(
				seen[0].headers.authorization,
			),
	);
	answers.push(() => new Response(null, { status: 404 }));
	expect("an object that is not there has no size", (await asked.size("test.txt")) === null);
	const leaky = `<?xml version="1.0"?><Error><Code>SignatureDoesNotMatch</Code><Message>The request signature we calculated does not match</Message><AWSAccessKeyId>${example.accessKeyId}</AWSAccessKeyId><StringToSign>AWS4-HMAC-SHA256 ${example.secretAccessKey}</StringToSign></Error>`;
	answers.push(() => new Response(leaky, { status: 403 }));
	const refused = await asked.remove("test.txt").then(
		() => "removed",
		(error: unknown) =>
			error instanceof ObjectStoreError ? `${error.status}: ${error.message}` : `another error: ${String(error)}`,
	);
	expect(
		"a refusal is told by its status and the store's code, and by nothing else the store wrote",
		refused === "403: the bucket answered 403 (SignatureDoesNotMatch) to DELETE",
		refused,
	);
	answers.push(() => {
		throw Object.assign(new TypeError("fetch failed"), {
			cause: Object.assign(
				new Error(`getaddrinfo ENOTFOUND examplebucket.s3.amazonaws.com ${example.secretAccessKey}`),
				{ code: "ENOTFOUND" },
			),
		});
	});
	const unreachable = await asked.size("test.txt").then(
		() => "answered",
		(error: unknown) => (error instanceof Error ? error.message : String(error)),
	);
	expect(
		"a store that cannot be reached is told by the kind of failure, without its address",
		unreachable === "the bucket could not be reached for HEAD (ENOTFOUND)",
		unreachable,
	);
	answers.push(() => new Response(null, { status: 204 }));
	expect(
		"remove() is a signed DELETE",
		(await asked.remove("test.txt").then(() => true)) && seen.at(-1)?.method === "DELETE",
	);
	answers.push(() => new Response("<CopyObjectResult><ETag>x</ETag></CopyObjectResult>", { status: 200 }));
	const copied = await asked.copy("sessions/u1/s_1.tgz", "sessions/u2/s_2.tgz").catch(() => "threw");
	const copyAsk = seen.at(-1);
	expect(
		"copy() is a signed PUT of the destination naming its source in the bucket, with no body",
		copied === true &&
			copyAsk?.method === "PUT" &&
			copyAsk.url === "https://examplebucket.s3.amazonaws.com/sessions/u2/s_2.tgz" &&
			copyAsk.headers["x-amz-copy-source"] === "/examplebucket/sessions/u1/s_1.tgz" &&
			/SignedHeaders=host;x-amz-content-sha256;x-amz-copy-source;x-amz-date,/.test(copyAsk.headers.authorization),
		`${copyAsk?.method} ${copyAsk?.url}`,
	);
	answers.push(() => new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 }));
	answers.push(
		() => new Response(`<Error><Code>InternalError</Code><Key>${example.accessKeyId}</Key></Error>`, { status: 200 }),
	);
	answers.push(() => new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 }));
	const missing = await asked.copy("a", "b");
	const late = await asked.copy("a", "b").then(
		() => "copied",
		(error: unknown) => (error instanceof ObjectStoreError ? error.message : String(error)),
	);
	const noBucket = await asked.copy("a", "b").then(
		() => "copied",
		(error: unknown) => (error instanceof ObjectStoreError ? error.message : String(error)),
	);
	expect(
		"a copy of nothing is false; a copy that fails in a 200 answer, or in a missing bucket, is an error told by its code alone",
		missing === false &&
			late === "the bucket answered 200 (InternalError) to COPY" &&
			noBucket === "the bucket answered 404 (NoSuchBucket) to COPY",
		`${missing}; ${late}; ${noBucket}`,
	);
	const shown = `${inspect(asked, { depth: 5, showHidden: true })} ${JSON.stringify(asked)} ${String(asked)}`;
	expect(
		"printing the store shows none of its settings",
		!shown.includes(example.secretAccessKey) &&
			!shown.includes(example.accessKeyId) &&
			!shown.includes("examplebucket"),
		shown.slice(0, 80),
	);
	const bad = [
		() => new S3ObjectStore({ ...example, endpoint: "not a url with a secret" }),
		() => new S3ObjectStore({ ...example, endpoint: "https://user:password@example.com" }),
		() => new S3ObjectStore({ ...example, secretAccessKey: " " }),
	].map(make => {
		try {
			make();
			return "made";
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	});
	expect(
		"settings that cannot work are refused without being repeated",
		bad.every(message => message !== "made" && !/not a url with a secret|user:password|example\.com/.test(message)),
		bad.join("; "),
	);

	const env = {
		WLP_BUCKET_ENDPOINT: "https://account.example.com",
		WLP_BUCKET_NAME: "b",
		WLP_BUCKET_ACCESS_KEY_ID: "id",
		WLP_BUCKET_SECRET_ACCESS_KEY: "secret",
	};
	const none = backupConfig({});
	const some = backupConfig({ WLP_BUCKET_ENDPOINT: env.WLP_BUCKET_ENDPOINT, WLP_BUCKET_NAME: "b" });
	const all = backupConfig({ ...env, WLP_BUCKET_PREFIX: "/staging/", WLP_BACKUP_MAX_BYTES: "1000" });
	expect(
		"the settings: with none the feature is off, with some it is off and the missing ones are named, with all it is on",
		none.bucket === null &&
			none.missing.length === 0 &&
			none.maxBytes === 64 * 1024 * 1024 &&
			some.bucket === null &&
			some.missing.join(",") === "WLP_BUCKET_ACCESS_KEY_ID,WLP_BUCKET_SECRET_ACCESS_KEY" &&
			all.bucket?.region === "auto" &&
			all.bucket.style === "path" &&
			all.prefix === "staging/" &&
			all.maxBytes === 1000,
		`${some.missing.join(", ")}; prefix "${all.prefix}"`,
	);
}

// ---------------------------------------------------------------------------------------------
// The backups, on a sandbox that answers as it is told
// ---------------------------------------------------------------------------------------------

/** A sandbox whose answers are a test's; what it was asked is kept. */
class ScriptedSandbox implements SandboxHandle {
	readonly id = "scripted";
	readonly cwd = "/workspace";
	readonly profile = "e2b-open" as const;
	readonly asked: Array<{ command: string; options: ExecOptions }> = [];
	constructor(
		private readonly answer: (step: string, options: ExecOptions) => Partial<ExecResult> | Promise<Partial<ExecResult>>,
	) {}
	async run(command: string, options: ExecOptions = {}): Promise<ExecResult> {
		this.asked.push({ command, options });
		return {
			exitCode: 0,
			timedOut: false,
			aborted: false,
			stdout: "",
			stderr: "",
			...(await this.answer(options.env?.[BACKUP_ENV.step] ?? "", options)),
		};
	}
	async readTextFile(): Promise<string> {
		throw new Error("not a file system");
	}
	async writeTextFile(): Promise<void> {
		throw new Error("not a file system");
	}
}

async function scripted(): Promise<void> {
	const owner = { uid: "user-1", sessionId: "s_0123456789abcdef" };
	const windlass = { harness: "windlass", sessionId: "ses_abc123" } as const;
	const hash = sha256("an archive");
	const store = new StandInObjectStore();
	const backups = new SandboxSessionBackups(store, { maxBytes: 1000, prefix: "staging/" });
	const key = "staging/sessions/user-1/s_0123456789abcdef.tgz";
	const linkOf = (options: ExecOptions) => /^url = "(.*)"\n$/.exec(options.stdin ?? "")?.[1] ?? "";

	// A sandbox that does what the scripts do: its archive is ten bytes.
	const archive = Buffer.from("0123456789");
	const honest = new ScriptedSandbox((step, options) => {
		if (step === "pack") return { stdout: `packed ${archive.length} ${sha256(archive)}\n` };
		if (step === "upload") return { stdout: `some noise\nhttp ${store.use(linkOf(options), "PUT", archive).status}\n` };
		const fetched = store.use(linkOf(options), "GET");
		return { stdout: fetched.status === 200 ? "restored\n" : `http ${fetched.status}\n` };
	});
	const saved = await backups.save(honest, owner, windlass);
	expect(
		"a save packs, signs a link for exactly that size, has the sandbox upload, and reports what was saved",
		saved.outcome === "saved" &&
			saved.backup.size === 10 &&
			saved.backup.sha256 === sha256(archive) &&
			(await store.size(key)) === 10,
		JSON.stringify(saved),
	);
	const upload = honest.asked[1];
	const everything = honest.asked.map(asked => `${asked.command} ${JSON.stringify(asked.options.env)}`).join(" ");
	expect(
		"the link reaches the sandbox on standard input only: it is on no command line and in no environment",
		linkOf(upload.options).startsWith("wlp-stand-in://") &&
			!everything.includes("wlp-stand-in") &&
			honest.asked[0].options.stdin === undefined &&
			upload.options.env?.[BACKUP_ENV.size] === "10" &&
			honest.asked[0].options.env?.[BACKUP_ENV.max] === "1000",
	);
	const restored = await backups.restore(honest, owner, { size: 10, sha256: sha256(archive), at: 0 }, windlass);
	const restoreEnv = honest.asked[2].options.env ?? {};
	expect(
		"a restore signs a link to download and tells the sandbox the size, the hash and the session to look for",
		restored.outcome === "restored" &&
			restoreEnv[BACKUP_ENV.size] === "10" &&
			restoreEnv[BACKUP_ENV.sha256] === sha256(archive) &&
			restoreEnv[BACKUP_ENV.session] === "ses_abc123" &&
			restoreEnv[BACKUP_ENV.data] === DATA_DIR,
		JSON.stringify(restored),
	);
	await backups.remove(owner);
	expect(
		"remove takes the object away, and a restore then finds no copy",
		(await store.size(key)) === null &&
			(await backups.restore(honest, owner, { size: 10, sha256: sha256(archive), at: 0 }, windlass)).outcome ===
				"missing",
	);

	const other = { uid: "user-2", sessionId: "s_fedcba9876543210" };
	const sourced = await backups.save(honest, owner, windlass);
	const copied = await backups.copy(owner, other);
	const copyOfNothing = await backups.copy({ uid: "user-1", sessionId: "s_none" }, other);
	const badCopy = await backups.copy(owner, { uid: "../x", sessionId: "s_1" }).then(
		() => "copied",
		() => "refused",
	);
	expect(
		"a session's copy is copied to another session's name in the store; a copy of nothing is false; a name that could not be a key is refused",
		sourced.outcome === "saved" &&
			copied &&
			(await store.size("staging/sessions/user-2/s_fedcba9876543210.tgz")) === 10 &&
			!copyOfNothing &&
			badCopy === "refused",
	);
	await backups.remove(owner);
	await backups.remove(other);
	// The save above is not one the checks below count.
	honest.asked.splice(4);

	const answers = async (stdout: Record<string, string>, extra: Partial<ExecResult> = {}) => {
		const sandbox = new ScriptedSandbox(step => ({ stdout: stdout[step] ?? "", ...extra }));
		return { save: await backups.save(sandbox, owner, windlass), sandbox };
	};
	const empty = await answers({ pack: "empty\n" });
	expect(
		"a sandbox in which Windlass has no session yet has nothing to copy, and is asked nothing more",
		empty.save.outcome === "empty" && empty.sandbox.asked.length === 1,
	);
	const large = await answers({ pack: "too_large 2000\n" });
	const lying = await answers({ pack: `packed 2000 ${hash}\n` });
	expect(
		"over the limit nothing is uploaded: no link is signed, whatever the sandbox says of its archive",
		large.save.outcome === "too_large" &&
			large.save.size === 2000 &&
			large.save.limit === 1000 &&
			large.sandbox.asked.length === 1 &&
			lying.save.outcome === "too_large" &&
			lying.sandbox.asked.length === 1,
		JSON.stringify(large.save),
	);
	const claimed = await answers({ pack: `packed 10 ${hash}\n`, upload: "http 200\n" });
	expect(
		"an upload the sandbox only claims is not recorded: the store is asked",
		claimed.save.outcome === "failed" && /the bucket has no such object/.test(claimed.save.reason),
		JSON.stringify(claimed.save),
	);
	const refusedUpload = await answers({ pack: `packed 10 ${hash}\n`, upload: "http 403\n" });
	const noAnswer = await answers({ pack: `packed 10 ${hash}\n`, upload: "curl 28\n" });
	expect(
		"an upload the store refused, or that got no answer, is a failed save that says which",
		refusedUpload.save.outcome === "failed" &&
			refusedUpload.save.reason.includes("http 403") &&
			noAnswer.save.outcome === "failed" &&
			noAnswer.save.reason.includes("curl 28"),
	);
	// What a broken sandbox might print: the link itself. Nothing of it may come back.
	const echo = new ScriptedSandbox((step, options) =>
		step === "pack"
			? { stdout: `packed 10 ${hash}\n` }
			: { stdout: `curl: (6) could not resolve ${linkOf(options)}\n`, stderr: linkOf(options), exitCode: 6 },
	);
	const echoed = await backups.save(echo, owner, windlass);
	const broken = new ScriptedSandbox(() => {
		throw new Error("the command was: curl wlp-stand-in://bucket/secret-link");
	});
	const thrown = await backups.save(broken, owner, windlass);
	const slow = await answers({ pack: "" }, { timedOut: true, exitCode: null });
	expect(
		"a step that prints something else, cannot be run or takes too long is a failed save, and what the sandbox printed is not repeated",
		echoed.outcome === "failed" &&
			thrown.outcome === "failed" &&
			slow.save.outcome === "failed" &&
			![echoed, thrown, slow.save].some(result => JSON.stringify(result).includes("wlp-stand-in")) &&
			/no answer/.test(echoed.reason) &&
			/could not be run/.test(thrown.reason) &&
			/took longer/.test(slow.save.reason),
		`${echoed.outcome === "failed" ? echoed.reason : ""}; ${thrown.outcome === "failed" ? thrown.reason : ""}; ${slow.save.outcome === "failed" ? slow.save.reason : ""}`,
	);
	const said = async (answer: string) => {
		const result = await backups.restore(
			new ScriptedSandbox(() => ({ stdout: `${answer}\n` })),
			owner,
			{ size: 10, sha256: hash, at: 0 },
			windlass,
		);
		return result.outcome === "failed" ? result.reason : result.outcome;
	};
	expect(
		"a restore that the sandbox turned down says why: not the copy that was saved, a file that does not belong, no such session",
		/not the copy this session saved/.test(await said("size 11")) &&
			/not the copy this session saved/.test(await said(`hash ${sha256("x")}`)) &&
			/a file a copy never holds/.test(await said("contents")) &&
			/does not hold the Windlass session/.test(await said("no_session")) &&
			(await said("http 404")) === "missing" &&
			/http 500/.test(await said("http 500")),
	);
	const before = honest.asked.length;
	const notCopied = await backups.save(honest, owner, { harness: "claude", sessionId: "ses_abc123" });
	const foreignId = await backups.save(honest, owner, { harness: "windlass", sessionId: "0b5e-not-windlass" });
	const notRestored = await backups.restore(
		honest,
		owner,
		{ size: 10, sha256: hash, at: 0 },
		{
			harness: "codex",
			sessionId: "ses_abc123",
		},
	);
	expect(
		"an agent whose sessions are not copied, or an id that is not the agent's own, reaches no sandbox",
		notCopied.outcome === "failed" &&
			foreignId.outcome === "failed" &&
			notRestored.outcome === "failed" &&
			honest.asked.length === before,
	);
	honest.asked.splice(before);
	const unusable = await backups.restore(honest, owner, { size: 10, sha256: "not a hash", at: 0 }, windlass);
	const badName = await backups.save(honest, { uid: "../other", sessionId: "s_1" }, windlass);
	expect(
		"a record that is not one, or an owner whose name could not be a key, reaches no sandbox and no store",
		unusable.outcome === "failed" && badName.outcome === "failed" && honest.asked.length === 4,
	);
}

// ---------------------------------------------------------------------------------------------
// The agents' session files, and Windlass's copy as it was before they were described per agent
// ---------------------------------------------------------------------------------------------

// Frozen copies of backup.ts's Windlass scripts before #133, for the check that Windlass's copy is unchanged.
const BEFORE_HELD = "^(sessions/[^/]+\\.db(-wal)?|blobs/[0-9a-f][0-9a-f]/[^/]+|memory/.+\\.(md|json|jsonl))$";
const BEFORE_PACK = [
	"set -euo pipefail",
	"umask 077",
	'cd "$WLP_BACKUP_DATA"',
	"rm -f /tmp/.wlp-backup-*",
	'list="$WLP_BACKUP_PACK.list"',
	"{",
	"  if [ -d sessions ]; then find sessions -maxdepth 1 -type f \\( -name '*.db' -o -name '*.db-wal' \\) -print0; fi",
	"  if [ -d blobs ]; then find blobs -mindepth 2 -maxdepth 2 -type f -path 'blobs/[0-9a-f][0-9a-f]/*' ! -name '.*' -print0; fi",
	"  if [ -d memory ]; then find memory -type f \\( -name '*.md' -o -name '*.json' -o -name '*.jsonl' \\) ! -name '.*' -print0; fi",
	'} | LC_ALL=C sort -z > "$list"',
	'if ! grep -qz "^sessions/" "$list"; then rm -f "$list"; echo empty; exit 0; fi',
	'raw=$(xargs -0 -r stat -c %s < "$list" | awk \'{ sum += $1 } END { printf "%.0f", sum }\')',
	'if [ "$raw" -gt $((WLP_BACKUP_MAX * 10)) ]; then rm -f "$list"; echo "too_large $raw"; exit 0; fi',
	'tar --null --no-recursion -T "$list" -cf - | gzip -n > "$WLP_BACKUP_PACK"',
	'rm -f "$list"',
	'size=$(stat -c %s "$WLP_BACKUP_PACK")',
	'if [ "$size" -gt "$WLP_BACKUP_MAX" ]; then rm -f "$WLP_BACKUP_PACK"; echo "too_large $size"; exit 0; fi',
	'echo "packed $size $(sha256sum < "$WLP_BACKUP_PACK" | cut -d" " -f1)"',
].join("\n");
const BEFORE_RESTORE = [
	"set -u",
	"umask 077",
	`trap 'rm -f -- "$WLP_BACKUP_PACK"' EXIT`,
	`code=$(curl -q -s -K - -o "$WLP_BACKUP_PACK" -w '%{http_code}' --connect-timeout 15 --max-time "$WLP_BACKUP_SECONDS" --retry 2 --retry-delay 1 --retry-max-time "$WLP_BACKUP_SECONDS" 2>/dev/null) || { echo "curl $?"; exit 0; }`,
	'if [ "$code" != 200 ]; then echo "http $code"; exit 0; fi',
	'size=$(stat -c %s "$WLP_BACKUP_PACK")',
	'if [ "$size" != "$WLP_BACKUP_SIZE" ]; then echo "size $size"; exit 0; fi',
	'hash=$(sha256sum < "$WLP_BACKUP_PACK" | cut -d" " -f1)',
	'if [ "$hash" != "$WLP_BACKUP_SHA256" ]; then echo "hash $hash"; exit 0; fi',
	`names=$(tar -tzf "$WLP_BACKUP_PACK" 2>/dev/null) || { echo unpack; exit 0; }`,
	`if printf '%s\\n' "$names" | grep -qvE '${BEFORE_HELD}'; then echo contents; exit 0; fi`,
	'mkdir -p "$WLP_BACKUP_DATA" && tar -xzf "$WLP_BACKUP_PACK" -C "$WLP_BACKUP_DATA" --no-same-owner --no-same-permissions 2>/dev/null || { echo unpack; exit 0; }',
	'if [ ! -f "$WLP_BACKUP_DATA/sessions/$WLP_BACKUP_SESSION.db" ]; then echo no_session; exit 0; fi',
	"echo restored",
].join("\n");

/** A `curl` for the restore scripts: whatever the link, it "downloads" `$WLP_CHECK_ARCHIVE` and answers 200. */
const FAKE_CURL = [
	"#!/bin/sh",
	'out=""',
	'while [ $# -gt 0 ]; do if [ "$1" = -o ]; then out="$2"; shift; fi; shift; done',
	"cat > /dev/null",
	'cp "$WLP_CHECK_ARCHIVE" "$out" && printf 200',
].join("\n");

/** Runs a script with bash as a sandbox would, in a directory of its own instead of /tmp. */
function bash(script: string, env: Record<string, string>, scratch: string, stdin = ""): string {
	const local = script.replaceAll("rm -f /tmp/.wlp-backup-*", `rm -f ${scratch}/.wlp-backup-*`);
	const result = spawnSync("bash", ["-c", local], {
		env: { PATH: `${join(scratch, "bin")}:${process.env.PATH ?? ""}`, ...env },
		input: stdin,
		encoding: "utf8",
	});
	return `${result.stdout.trim().split("\n").pop() ?? ""}|${result.status}`;
}

/** Every file under `dir`, as relative paths, sorted. */
function tree(dir: string): string {
	const found = spawnSync("sh", ["-c", 'cd "$1" && find . -type f | LC_ALL=C sort', "sh", dir], { encoding: "utf8" });
	return found.stdout.trim().replace(/\n/g, ",");
}

async function sessionFiles(): Promise<void> {
	const table = (["windlass", ...HARNESS_IDS.filter(id => id !== "windlass")] as HarnessId[]).map(id => ({
		id,
		backups: capabilitiesOf(id).backups,
		files: sessionFilesOf(id),
	}));
	expect(
		"an agent has a description of its session files exactly when its record says its sessions are copied",
		table.every(row => row.backups === (row.files !== null)),
		table.map(row => `${row.id}: ${row.backups ? "copied" : "not copied"}`).join(", "),
	);
	expect(
		"Windlass's, Claude Code's, Codex's and OpenCode's sessions are copied, each from a data directory of its own",
		table
			.filter(row => row.backups)
			.map(row => row.id)
			.sort()
			.join(",") === "claude,codex,opencode,windlass" &&
			new Set(table.map(row => row.files?.root).filter(Boolean)).size === 4,
		table.map(row => `${row.id}: ${row.files?.root ?? "-"}`).join(", "),
	);
	const hostile = [
		"",
		"ses_",
		"ses_a/b",
		"ses_*",
		"ses_a b",
		"ses_$(id)",
		"ses_a;b",
		"../ses_a",
		"ses_a\nses_b",
		"-ses_a",
	];
	for (const row of table) {
		const files = row.files;
		if (files === null) continue;
		expect(
			`${row.id}: its id pattern takes no id a glob, a regex or a shell would read as more than a name`,
			hostile.every(id => !new RegExp(files.id).test(id)),
		);
		expect(
			`${row.id}: its patterns hold no space, and every rule searches a plain folder`,
			![files.present, files.held, files.proof].some(pattern => /\s/.test(pattern)) &&
				files.copied.every(rule => findCommand(rule).startsWith(`if [ -d ${rule.under} ]`)),
		);
	}
	expect(
		"a rule that would search outside the data directory, or pass a find option, is refused",
		["..", "a/../..", "-delete", "/etc", "a b"].every(under => {
			try {
				findCommand({ under });
				return false;
			} catch {
				return true;
			}
		}),
	);
	const idRule = findCommand({ under: "projects", minDepth: 2, maxDepth: 2, names: ["<id>.jsonl"] });
	expect(
		"an <id> in a rule's pattern is the checked session id from the environment, never text in the script",
		idRule ===
			`if [ -d projects ]; then find projects -mindepth 2 -maxdepth 2 -type f -name "$${BACKUP_ENV.session}".jsonl -print0; fi`,
		idRule,
	);

	// Windlass, as it was.
	const windlass = WINDLASS_SESSION_FILES;
	const pack = packScript(windlass);
	const beforeFinds = BEFORE_PACK.split("\n").filter(line => line.includes("find "));
	const nowFinds = pack.split("\n").filter(line => line.includes("find "));
	expect(
		"Windlass: the files listed for a copy are the ones listed before, to the character",
		nowFinds.join("\n") === beforeFinds.join("\n") && nowFinds.length === 3,
		nowFinds.join(" | "),
	);
	const session = "ses_abc123";
	const env = sessionFilesEnv({ harness: "windlass", sessionId: session })?.env ?? {};
	expect(
		"Windlass: the root, the names a restore takes and the proof are the ones of before",
		windlass.root === DATA_DIR &&
			env[BACKUP_ENV.data] === DATA_DIR &&
			env[BACKUP_ENV.held] === BEFORE_HELD &&
			env[BACKUP_ENV.proof] === `sessions/${session}.db` &&
			env[BACKUP_ENV.present] === "^sessions/" &&
			sessionFilesEnv({ sessionId: session })?.files === windlass,
		JSON.stringify(env),
	);
	expect(
		"an id that is not the agent's own, or an agent whose sessions are not copied, gets no description",
		sessionFilesEnv({ harness: "windlass", sessionId: "not-a-windlass-id" }) === null &&
			sessionFilesEnv({ harness: "windlass", sessionId: "ses_a/../b" }) === null &&
			table.filter(row => !row.backups).every(row => sessionFilesEnv({ harness: row.id, sessionId: session }) === null),
	);

	// The scripts themselves, before and now, on the same files with this machine's bash, find, tar and gzip.
	const scratch = mkdtempSync(join(tmpdir(), "wlp-backup-files-"));
	try {
		spawnSync("mkdir", ["-p", join(scratch, "bin")]);
		writeFileSync(join(scratch, "bin", "curl"), FAKE_CURL, { mode: 0o755 });
		const data = join(scratch, "data");
		const layouts: Record<string, string> = {
			"no data at all": "mkdir -p data",
			"only what is never copied": `mkdir -p data/sessions data/wake && echo x > data/sessions/${session}.db-shm && echo x > data/wake/wake.db && echo x > data/auth.json`,
			"a whole directory": [
				"mkdir -p data/sessions/sub data/blobs/ab data/blobs/zz data/blobs/ab/deeper data/memory/user/deep data/wake data/snapshots/h data/spill data/approvals",
				`echo db > data/sessions/${session}.db && echo wal > data/sessions/${session}.db-wal && echo shm > data/sessions/${session}.db-shm`,
				"echo x > data/sessions/ses_other.db && echo x > data/sessions/.hidden.db && echo x > data/sessions/ses_x.db-lock && echo x > data/sessions/ses_x.db-holder && echo x > data/sessions/sub/nested.db",
				"echo png > data/blobs/ab/0123 && echo x > data/blobs/ab/.tmp-1 && echo x > data/blobs/zz/nothex && echo x > data/blobs/ab/deeper/f && echo x > data/blobs/top",
				"echo n > data/memory/user/m_1.md && echo j > data/memory/user/deep/a.json && echo l > data/memory/b.jsonl && echo x > data/memory/user/.lock && echo x > data/memory/user/.h.md && echo x > data/memory/user/notes.txt",
				"echo x > data/wake/wake.db && echo x > data/index.db && echo x > data/access-token-1.json && echo x > data/auth.json && echo x > data/host-id && echo x > data/snapshots/h/HEAD && echo x > data/spill/o.txt && echo x > data/approvals/a.json",
			].join(" && "),
		};
		for (const [name, layout] of Object.entries(layouts)) {
			spawnSync("sh", ["-c", `rm -rf data && ${layout}`], { cwd: scratch });
			const answers: string[] = [];
			const archives: Buffer[] = [];
			for (const script of [BEFORE_PACK, pack]) {
				const archive = join(scratch, `.wlp-backup-${archives.length}.tgz`);
				answers.push(
					bash(
						script,
						{ ...env, [BACKUP_ENV.data]: data, [BACKUP_ENV.pack]: archive, [BACKUP_ENV.max]: "1000000" },
						scratch,
					),
				);
				archives.push(answers.at(-1)?.startsWith("packed") ? readFileSync(archive) : Buffer.alloc(0));
			}
			expect(
				`Windlass, ${name}: the pack script answers as before, with the same archive to the byte`,
				answers[0] === answers[1] && archives[0].equals(archives[1]),
				`${answers[0]} / ${answers[1]}`,
			);
		}
		const tooLarge = [BEFORE_PACK, pack].map(script =>
			bash(
				script,
				{
					...env,
					[BACKUP_ENV.data]: data,
					[BACKUP_ENV.pack]: join(scratch, ".wlp-backup-big.tgz"),
					[BACKUP_ENV.max]: "10",
				},
				scratch,
			),
		);
		expect(
			"Windlass: over the limit, as before",
			tooLarge[0] === tooLarge[1] && tooLarge[0].startsWith("too_large"),
			tooLarge.join(" / "),
		);
		const refused = bash(
			pack,
			{
				...env,
				[BACKUP_ENV.data]: data,
				[BACKUP_ENV.session]: "ses_$(id)",
				[BACKUP_ENV.pack]: join(scratch, ".wlp-backup-x.tgz"),
				[BACKUP_ENV.max]: "1000000",
			},
			scratch,
		);
		expect(
			"the pack script itself refuses a session id that is not the agent's, before it lists anything",
			refused === "|2",
			refused,
		);

		// Restores of archives made here: what each script answers, and what each leaves in a fresh directory.
		const made: Record<string, string> = {
			"a copy": `mkdir -p sessions blobs/ab memory/u && echo db > sessions/${session}.db && echo w > sessions/${session}.db-wal && echo p > blobs/ab/0123 && echo n > memory/u/m.md && find sessions blobs memory -type f | tar -czf "$1" --no-recursion -T -`,
			"a copy with a sign-in in it": `mkdir -p sessions && echo db > sessions/${session}.db && echo x > auth.json && tar -czf "$1" --no-recursion sessions/${session}.db auth.json`,
			"a copy of another session":
				'mkdir -p sessions && echo db > sessions/ses_other.db && tar -czf "$1" sessions/ses_other.db',
			"a copy with a lock in it": `mkdir -p sessions && echo db > sessions/${session}.db && echo x > sessions/${session}.db-lock && tar -czf "$1" --no-recursion sessions/${session}.db sessions/${session}.db-lock`,
			"a copy of several sessions": `mkdir -p sessions && echo db > sessions/${session}.db && echo db > sessions/ses_sub.db && tar -czf "$1" --no-recursion sessions/${session}.db sessions/ses_sub.db`,
			"a copy with a folder entry": `mkdir -p sessions && echo db > sessions/${session}.db && tar -czf "$1" sessions`,
			"not an archive": 'echo nonsense > "$1"',
		};
		for (const [name, recipe] of Object.entries(made)) {
			const work = mkdtempSync(join(scratch, "make-"));
			const archive = join(scratch, "fetched.tgz");
			spawnSync("sh", ["-c", recipe, "sh", archive], { cwd: work });
			const bytes = readFileSync(archive);
			const results = [BEFORE_RESTORE, restoreScript(windlass)].map((script, index) => {
				const into = join(scratch, `restored-${index}`);
				rmSync(into, { recursive: true, force: true });
				const answer = bash(
					script,
					{
						...env,
						[BACKUP_ENV.data]: into,
						[BACKUP_ENV.pack]: join(scratch, `.wlp-backup-r${index}.tgz`),
						[BACKUP_ENV.size]: String(bytes.length),
						[BACKUP_ENV.sha256]: sha256(bytes),
						[BACKUP_ENV.seconds]: "5",
						WLP_CHECK_ARCHIVE: archive,
					},
					scratch,
					'url = "https://example.invalid/x"\n',
				);
				return `${answer} [${tree(into)}]`;
			});
			expect(
				`Windlass, ${name}: the restore script answers as before and unpacks the same files`,
				results[0] === results[1],
				results.join(" / "),
			);
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

// ---------------------------------------------------------------------------------------------
// Claude Code's, Codex's and OpenCode's copies, with this machine's bash, on realistic directories
// ---------------------------------------------------------------------------------------------

const CLAUDE_ID = "0b6e4f3a-2c1d-4e5f-9a8b-7c6d5e4f3a2b";
const CODEX_ID = "01a21dbe-67fa-73e0-9c87-51e223d40b2e";
const OPENCODE_ID = "ses_de23f80afffeDgTVbjBa8XRj5d";
const OTHER_UUID = "11111111-2222-7333-8444-555555555555";

/**
 * An `opencode` for the hooks: `export <id>` prints `$WLP_CHECK_EXPORT` when the id is the session's,
 * `import <file>` copies the file there (it is the "database"), unless `$WLP_CHECK_IMPORT_FAILS`. Each
 * call notes the provider's key and settings it was given, and the data directory, in `$WLP_CHECK_LOG`.
 */
const FAKE_OPENCODE = [
	"#!/bin/sh",
	'printf "%s %s %s\\n" "${OPENCODE_AUTH_CONTENT-unset}" "${OPENCODE_CONFIG_CONTENT-unset}" "$XDG_DATA_HOME" >> "$WLP_CHECK_LOG"',
	'case "$1" in',
	'  export) [ "$2" = "$WLP_BACKUP_SESSION" ] && [ -f "${WLP_CHECK_EXPORT:-/nonexistent}" ] && cat "$WLP_CHECK_EXPORT" ;;',
	'  import) [ -z "${WLP_CHECK_IMPORT_FAILS:-}" ] && cp "$2" "$WLP_CHECK_EXPORT" ;;',
	"  *) exit 1 ;;",
	"esac",
].join("\n");

/** An export of OpenCode 1.19.6's shape (`opencode export`), changed by `change`. */
interface OpenCodeExport {
	[key: string]: unknown;
	info: { [key: string]: unknown; id: string };
	messages: {
		info: { [key: string]: unknown; sessionID: string };
		parts: { [key: string]: unknown; sessionID: string }[];
	}[];
}

function openCodeExport(id: string, change: (data: OpenCodeExport) => void = () => {}): string {
	const data: OpenCodeExport = {
		info: {
			id,
			slug: "silent-star",
			projectID: "95a41bedf6bf1d734b50af39e3ebf3cdfd71e609",
			directory: "/workspace",
			title: "New session",
			version: "1.19.6",
			time: { created: 1, updated: 2 },
		},
		messages: [
			{
				info: { role: "user", id: "msg_1", sessionID: id, time: { created: 1 } },
				parts: [{ type: "text", text: "say hi", id: "prt_1", sessionID: id, messageID: "msg_1" }],
			},
			{
				info: { role: "assistant", id: "msg_2", sessionID: id, time: { created: 2 } },
				parts: [
					{
						type: "tool",
						tool: "bash",
						id: "prt_2",
						sessionID: id,
						messageID: "msg_2",
						state: { status: "completed", input: { command: "ls" }, output: "README.md" },
					},
				],
			},
		],
	};
	change(data);
	return JSON.stringify(data, null, 2);
}

async function agentCopies(): Promise<void> {
	const scratch = mkdtempSync(join(tmpdir(), "wlp-backup-agents-"));
	try {
		spawnSync("mkdir", ["-p", join(scratch, "bin")]);
		writeFileSync(join(scratch, "bin", "curl"), FAKE_CURL, { mode: 0o755 });
		writeFileSync(join(scratch, "bin", "opencode"), FAKE_OPENCODE, { mode: 0o755 });
		const data = join(scratch, "data");
		const log = join(scratch, "opencode.log");

		/** Lays out `data` with `layout` (sh, `$ID` the session's id, `$OTHER` another's) and packs it. */
		const pack = (harness: HarnessId, id: string, layout: string, extra: Record<string, string> = {}) => {
			spawnSync("sh", ["-c", `rm -rf data && ${layout}`], {
				cwd: scratch,
				env: { ...process.env, ID: id, OTHER: harness === "opencode" ? "ses_AAAAAAAAAAAAAAAAAAAAAAAAAA" : OTHER_UUID },
			});
			const described = sessionFilesEnv({ harness, sessionId: id });
			if (described === null) throw new Error(`${harness}: no description for ${id}`);
			const archive = join(scratch, `.wlp-backup-${randomId(4)}.tgz`);
			const answer = bash(
				packScript(described.files),
				{
					...described.env,
					[BACKUP_ENV.data]: data,
					[BACKUP_ENV.pack]: archive,
					[BACKUP_ENV.max]: "1000000",
					WLP_CHECK_LOG: log,
					...extra,
				},
				scratch,
			);
			const packed = answer.startsWith("packed");
			// Kept under a name the next pack's sweep of `.wlp-backup-*` leaves alone.
			const kept = join(scratch, `packed-${randomId(4)}.tgz`);
			if (packed) writeFileSync(kept, readFileSync(archive));
			const names = packed
				? spawnSync("tar", ["-tzf", kept], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean)
				: [];
			return { answer, names, archive: packed ? kept : null };
		};
		/** Restores `archive` into a directory that does not exist yet, as a new sandbox's has no session. */
		const restore = (harness: HarnessId, id: string, archive: string, extra: Record<string, string> = {}) => {
			const described = sessionFilesEnv({ harness, sessionId: id });
			if (described === null) throw new Error(`${harness}: no description for ${id}`);
			const into = join(scratch, `restored-${randomId(4)}`);
			const bytes = readFileSync(archive);
			const answer = bash(
				restoreScript(described.files),
				{
					...described.env,
					[BACKUP_ENV.data]: into,
					[BACKUP_ENV.pack]: join(scratch, `.wlp-backup-r-${randomId(4)}.tgz`),
					[BACKUP_ENV.size]: String(bytes.length),
					[BACKUP_ENV.sha256]: sha256(bytes),
					[BACKUP_ENV.seconds]: "5",
					WLP_CHECK_ARCHIVE: archive,
					WLP_CHECK_LOG: log,
					...extra,
				},
				scratch,
				'url = "https://example.invalid/x"\n',
			);
			return { answer, files: tree(into), into };
		};
		/** An archive of the files `make` writes (sh, in a directory of its own), named as listed. */
		const archiveOf = (id: string, make: string, names: string[]) => {
			const work = mkdtempSync(join(scratch, "make-"));
			const archive = join(scratch, `made-${randomId(4)}.tgz`);
			spawnSync("sh", ["-c", make], { cwd: work, env: { ...process.env, ID: id } });
			spawnSync("tar", ["-czf", archive, "--no-recursion", ...names], { cwd: work });
			return archive;
		};

		// --- Claude Code ---------------------------------------------------------------------
		const claudeCopied = [
			`projects/-tmp-wlp-review/${CLAUDE_ID}.jsonl`,
			`projects/-workspace/${CLAUDE_ID}.jsonl`,
			`projects/-workspace/${CLAUDE_ID}/subagents/agent-a1b2c3.jsonl`,
			`projects/-workspace/${CLAUDE_ID}/tool-results/toolu_01.txt`,
		];
		const claudeLayout = [
			"mkdir -p data/projects/-workspace/$ID/subagents/deeper data/projects/-workspace/$ID/tool-results data/projects/-tmp-wlp-review data/projects/-workspace/memory data/projects/plain",
			"mkdir -p data/backups data/session-env/$ID data/shell-snapshots data/file-history/$ID data/todos data/sessions data/statsig",
			`echo '{"type":"user","sessionId":"'$ID'"}' > data/projects/-workspace/$ID.jsonl`,
			"echo sub > data/projects/-workspace/$ID/subagents/agent-a1b2c3.jsonl",
			"echo out > data/projects/-workspace/$ID/tool-results/toolu_01.txt",
			"echo review > data/projects/-tmp-wlp-review/$ID.jsonl",
			// What is never copied: other sessions, other names, credentials, environments, history.
			"echo x > data/projects/-workspace/$OTHER.jsonl && echo x > data/projects/-workspace/$ID.jsonl.bak && echo x > data/projects/$ID.jsonl && echo x > data/projects/plain/$ID.jsonl",
			"echo x > data/projects/-workspace/$ID/subagents/notes.txt && echo x > data/projects/-workspace/$ID/subagents/deeper/agent-x.jsonl && echo x > data/projects/-workspace/$ID/tool-results/.partial",
			"echo x > data/projects/-workspace/memory/MEMORY.md",
			"echo SECRET > data/.credentials.json && echo SECRET > data/backups/.claude.json.backup.1 && echo SECRET > .claude.json",
			"echo SECRET > data/session-env/$ID/sessionstart-hook-0.sh && echo SECRET > data/shell-snapshots/snapshot-bash-1.sh",
			"echo x > data/file-history/$ID/abc@v1 && echo x > data/settings.json && echo x > data/todos/$ID-agent-$ID.json && echo x > data/sessions/42.json && echo x > data/statsig/s",
			"ln -s ../../../../.credentials.json data/projects/-workspace/$ID/tool-results/link.txt",
		].join(" && ");
		const claude = pack("claude", CLAUDE_ID, claudeLayout);
		expect(
			"Claude Code: a copy holds the session's transcripts (any project folder), its subagents' and its long tool output, and nothing else: no credentials, no .claude.json, no other session, no environment, no history",
			claude.answer.endsWith("|0") && claude.names.join(",") === claudeCopied.join(","),
			`${claude.answer} ${claude.names.join(",")}`,
		);
		if (claude.archive !== null) {
			const back = restore("claude", CLAUDE_ID, claude.archive);
			expect(
				"Claude Code: the copy restores into a sandbox that has never seen the session, with exactly those files",
				back.answer === "restored|0" && back.files === claudeCopied.map(name => `./${name}`).join(","),
				`${back.answer} [${back.files}]`,
			);
		}
		for (const [name, layout] of Object.entries({
			"no data directory at all": "true",
			"a data directory with no session in it":
				"mkdir -p data/projects/-workspace && echo x > data/settings.json && echo SECRET > data/.credentials.json",
			"only a subagent's transcript":
				"mkdir -p data/projects/-workspace/$ID/subagents && echo x > data/projects/-workspace/$ID/subagents/agent-1.jsonl",
		}))
			expect(`Claude Code, ${name}: nothing to copy`, pack("claude", CLAUDE_ID, layout).answer === "empty|0");
		const claudeRestores: Record<string, [string, string[], string]> = {
			"a copy with the sign-in in it": [
				"mkdir -p projects/-workspace && echo t > projects/-workspace/$ID.jsonl && echo SECRET > .credentials.json",
				[`projects/-workspace/${CLAUDE_ID}.jsonl`, ".credentials.json"],
				"contents|0",
			],
			"a copy with another session's transcript": [
				`mkdir -p projects/-workspace && echo t > projects/-workspace/$ID.jsonl && echo t > projects/-workspace/${OTHER_UUID}.jsonl`,
				[`projects/-workspace/${CLAUDE_ID}.jsonl`, `projects/-workspace/${OTHER_UUID}.jsonl`],
				"contents|0",
			],
			"a copy with a shell's environment": [
				"mkdir -p projects/-workspace shell-snapshots && echo t > projects/-workspace/$ID.jsonl && echo SECRET > shell-snapshots/s.sh",
				[`projects/-workspace/${CLAUDE_ID}.jsonl`, "shell-snapshots/s.sh"],
				"contents|0",
			],
			"a copy whose transcript is empty": [
				"mkdir -p projects/-workspace && : > projects/-workspace/$ID.jsonl",
				[`projects/-workspace/${CLAUDE_ID}.jsonl`],
				"no_session|0",
			],
		};
		for (const [name, [make, names, expected]] of Object.entries(claudeRestores)) {
			const back = restore("claude", CLAUDE_ID, archiveOf(CLAUDE_ID, make, names));
			expect(
				`Claude Code, ${name}: the restore answers ${expected.split("|")[0]}${expected.startsWith("contents") ? " and unpacks nothing" : ""}`,
				back.answer === expected && (!expected.startsWith("contents") || back.files === ""),
				`${back.answer} [${back.files}]`,
			);
		}

		// --- Codex -----------------------------------------------------------------------------
		const rollout = `sessions/2026/11/27/rollout-2026-11-27T17-04-31-${CODEX_ID}.jsonl`;
		const codexLayout = [
			"D=data/sessions/2026/11/27",
			"mkdir -p $D/deeper data/sessions/abcd/11/27 data/archived_sessions data/sqlite data/shell_snapshots data/log data/tmp data/thread-writer-locks data/rules",
			`echo '{"type":"session_meta"}' > $D/rollout-2026-11-27T17-04-31-$ID.jsonl`,
			// What is never copied: other threads, archived ones, sign-ins, configuration, databases, environments.
			"echo x > $D/rollout-2026-11-27T17-05-00-$OTHER.jsonl && echo x > $D/rollout-2026-11-27T17-04-31-$ID.jsonl.tmp && echo x > $D/deeper/rollout-x-$ID.jsonl",
			"echo x > data/sessions/rollout-x-$ID.jsonl && echo x > data/sessions/abcd/11/27/rollout-x-$ID.jsonl && echo x > data/archived_sessions/rollout-2026-11-27T17-04-31-$ID.jsonl",
			"echo SECRET > data/auth.json && echo 00000000-0000-0000-0000-000000000000 > data/installation_id && echo x > data/config.toml && echo SECRET > data/.env && echo x > data/hooks.json && echo x > data/rules/r",
			"echo x > data/sqlite/state_5.sqlite && echo x > data/sqlite/state_5.sqlite-wal && echo x > data/sqlite/logs_2.sqlite",
			"echo SECRET > data/shell_snapshots/s.sh && echo x > data/log/codex.log && echo x > data/tmp/rollout-x-$ID.jsonl && echo x > data/thread-writer-locks/$ID",
		].join(" && ");
		const codex = pack("codex", CODEX_ID, codexLayout);
		expect(
			"Codex: a copy holds the thread's rollout, and nothing else: no sign-in, no installation id, no configuration, no database, no other or archived thread",
			codex.answer.endsWith("|0") && codex.names.join(",") === rollout,
			`${codex.answer} ${codex.names.join(",")}`,
		);
		if (codex.archive !== null) {
			const back = restore("codex", CODEX_ID, codex.archive);
			expect(
				"Codex: the copy restores the rollout at its own path into a sandbox that has never seen the thread",
				back.answer === "restored|0" && back.files === `./${rollout}`,
				`${back.answer} [${back.files}]`,
			);
		}
		for (const [name, layout] of Object.entries({
			"no data directory at all": "true",
			"a data directory with no thread in it":
				"mkdir -p data/sessions data/sqlite && echo x > data/sqlite/state_5.sqlite && echo SECRET > data/auth.json",
		}))
			expect(`Codex, ${name}: nothing to copy`, pack("codex", CODEX_ID, layout).answer === "empty|0");
		const codexDir = "sessions/2026/11/27";
		const codexRestores: Record<string, [string, string[], string]> = {
			"a copy with a sign-in in it": [
				`mkdir -p ${codexDir} && echo r > ${rollout} && echo SECRET > auth.json`,
				[rollout, "auth.json"],
				"contents|0",
			],
			"a copy with a database in it": [
				`mkdir -p ${codexDir} sqlite && echo r > ${rollout} && echo x > sqlite/state_5.sqlite`,
				[rollout, "sqlite/state_5.sqlite"],
				"contents|0",
			],
			"a copy of an archived rollout": [
				`mkdir -p archived_sessions && echo r > archived_sessions/rollout-x-$ID.jsonl`,
				[`archived_sessions/rollout-x-${CODEX_ID}.jsonl`],
				"contents|0",
			],
		};
		for (const [name, [make, names, expected]] of Object.entries(codexRestores)) {
			const back = restore("codex", CODEX_ID, archiveOf(CODEX_ID, make, names));
			expect(
				`Codex, ${name}: the restore answers ${expected.split("|")[0]} and unpacks nothing`,
				back.answer === expected && back.files === "",
				`${back.answer} [${back.files}]`,
			);
		}
		expect(
			"Codex: only a UUID v7 is a thread's id, and Claude Code's ids are lower-case UUIDs",
			sessionFilesEnv({ harness: "codex", sessionId: CLAUDE_ID }) === null &&
				sessionFilesEnv({ harness: "codex", sessionId: CODEX_ID }) !== null &&
				sessionFilesEnv({ harness: "claude", sessionId: CLAUDE_ID.toUpperCase() }) === null &&
				sessionFilesEnv({ harness: "claude", sessionId: OPENCODE_ID }) === null,
		);

		// --- OpenCode --------------------------------------------------------------------------
		const exported = join(scratch, "export.json");
		const exportedName = `wlp-backup/${OPENCODE_ID}.json`;
		const openCodeLayout = [
			"mkdir -p data/log data/snapshot/x data/repos data/tool-output data/wlp-backup",
			"echo 'SECRET access_token' > data/opencode.db && echo SECRET > data/opencode.db-wal && echo x > data/opencode.db-shm",
			"echo SECRET > data/auth.json && echo x > data/log/opencode.log && echo x > data/snapshot/x/HEAD && echo x > data/tool-output/t",
			"echo stale > data/wlp-backup/$ID.json && echo x > data/wlp-backup/$OTHER.json && echo x > data/wlp-backup/.export",
		].join(" && ");
		const withExport = (text: string) => {
			writeFileSync(exported, text);
			writeFileSync(log, "");
			return {
				WLP_CHECK_EXPORT: exported,
				OPENCODE_AUTH_CONTENT: "SECRET-AUTH",
				OPENCODE_CONFIG_CONTENT: "SECRET-CONFIG",
			};
		};
		const good = openCodeExport(OPENCODE_ID);
		const openCode = pack("opencode", OPENCODE_ID, openCodeLayout, withExport(good));
		const packedExport =
			openCode.archive === null
				? ""
				: spawnSync("tar", ["-xzOf", openCode.archive, exportedName], { encoding: "utf8" }).stdout;
		expect(
			"OpenCode: a copy holds the session's export, made fresh, and nothing else: never the shared database, its WAL, a sign-in, logs or another session's export",
			openCode.answer.endsWith("|0") && openCode.names.join(",") === exportedName && packedExport === good,
			`${openCode.answer} ${openCode.names.join(",")}`,
		);
		expect(
			"OpenCode: the export runs without the provider's key and settings, on the agent's own data directory",
			readFileSync(log, "utf8").trim() === "unset unset /home/agent/.local/share",
			readFileSync(log, "utf8").trim(),
		);
		const refusedExports: Record<string, string> = {
			"an export with a credential-named key": openCodeExport(OPENCODE_ID, d => {
				d.info.share = { url: "https://x", secret: "s" };
			}),
			"an export with a token in a part": openCodeExport(OPENCODE_ID, d => {
				d.messages[1].parts[0].state = { status: "completed", input: { refresh_token: "t" } };
			}),
			"an export with more than the session and its messages": openCodeExport(OPENCODE_ID, d => {
				d.credential = [{ value: "k" }];
			}),
			"an export of another session": openCodeExport("ses_BBBBBBBBBBBBBBBBBBBBBBBBBB"),
			"an export with another session's message": openCodeExport(OPENCODE_ID, d => {
				d.messages[0].info.sessionID = "ses_BBBBBBBBBBBBBBBBBBBBBBBBBB";
			}),
			"an export with another session's part": openCodeExport(OPENCODE_ID, d => {
				d.messages[0].parts[0].sessionID = "ses_BBBBBBBBBBBBBBBBBBBBBBBBBB";
			}),
			"an export that is not JSON": "Exporting session...\n{",
		};
		for (const [name, text] of Object.entries(refusedExports)) {
			const result = pack("opencode", OPENCODE_ID, openCodeLayout, withExport(text));
			expect(
				`OpenCode, ${name}: packing answers export, and nothing is packed`,
				result.answer === "export|0" && result.archive === null,
				result.answer,
			);
		}
		const failed = pack("opencode", OPENCODE_ID, openCodeLayout, { WLP_CHECK_EXPORT: join(scratch, "none.json") });
		expect("OpenCode: an export that fails answers export", failed.answer === "export|0", failed.answer);
		for (const [name, layout] of Object.entries({
			"no data directory at all": "true",
			"a data directory without a database": "mkdir -p data/log data/repos && echo stale > data/log/x",
		}))
			expect(
				`OpenCode, ${name}: nothing to copy, and nothing is exported`,
				pack("opencode", OPENCODE_ID, layout, withExport(good)).answer === "empty|0" &&
					readFileSync(log, "utf8") === "",
			);
		if (openCode.archive !== null) {
			const db = join(scratch, "imported.json");
			rmSync(db, { force: true });
			writeFileSync(log, "");
			const back = restore("opencode", OPENCODE_ID, openCode.archive, {
				WLP_CHECK_EXPORT: db,
				OPENCODE_AUTH_CONTENT: "SECRET-AUTH",
			});
			expect(
				"OpenCode: the copy restores by importing the export, without the provider's key, and the exported file is removed after",
				back.answer === "restored|0" &&
					back.files === "" &&
					readFileSync(db, "utf8") === good &&
					readFileSync(log, "utf8")
						.trim()
						.split("\n")
						.every(line => line === "unset unset /home/agent/.local/share"),
				`${back.answer} [${back.files}] ${readFileSync(log, "utf8").trim()}`,
			);
			const refused = restore("opencode", OPENCODE_ID, openCode.archive, {
				WLP_CHECK_EXPORT: join(scratch, "never.json"),
				WLP_CHECK_IMPORT_FAILS: "1",
			});
			expect("OpenCode: an import that fails answers import", refused.answer === "import|0", refused.answer);
		}
		const openCodeRestores: Record<string, [string, string[], string]> = {
			"a copy with the database in it": [
				`mkdir -p wlp-backup && printf '%s' '${good}' > wlp-backup/$ID.json && echo SECRET > opencode.db`,
				[exportedName, "opencode.db"],
				"contents|0",
			],
			"a copy with another session's export": [
				"mkdir -p wlp-backup && echo x > wlp-backup/ses_BBBBBBBBBBBBBBBBBBBBBBBBBB.json",
				["wlp-backup/ses_BBBBBBBBBBBBBBBBBBBBBBBBBB.json"],
				"contents|0",
			],
			"a copy whose export is empty": [
				"mkdir -p wlp-backup && : > wlp-backup/$ID.json",
				[exportedName],
				"no_session|0",
			],
			"a copy whose export is of another session": [
				`mkdir -p wlp-backup && printf '%s' '${openCodeExport("ses_BBBBBBBBBBBBBBBBBBBBBBBBBB")}' > wlp-backup/$ID.json`,
				[exportedName],
				"import|0",
			],
		};
		for (const [name, [make, names, expected]] of Object.entries(openCodeRestores)) {
			const db = join(scratch, `db-${randomId(4)}.json`);
			const back = restore("opencode", OPENCODE_ID, archiveOf(OPENCODE_ID, make, names), { WLP_CHECK_EXPORT: db });
			expect(
				`OpenCode, ${name}: the restore answers ${expected.split("|")[0]}, and nothing is imported`,
				back.answer === expected && !existsSync(db),
				`${back.answer} [${back.files}]`,
			);
		}

		// --- Every agent, and Windlass as it was ------------------------------------------------
		const windlassMissing = bash(
			packScript(WINDLASS_SESSION_FILES),
			{
				...(sessionFilesEnv({ harness: "windlass", sessionId: "ses_abc123" })?.env ?? {}),
				[BACKUP_ENV.data]: join(scratch, "nowhere"),
				[BACKUP_ENV.pack]: join(scratch, ".wlp-backup-w.tgz"),
				[BACKUP_ENV.max]: "1000000",
			},
			scratch,
		);
		expect(
			"Windlass: a missing data directory still fails the save (its volume is always there), as before",
			!windlassMissing.startsWith("empty") && !windlassMissing.endsWith("|0"),
			windlassMissing,
		);
		for (const harness of ["claude", "codex", "opencode"] as const) {
			const files = sessionFilesOf(harness);
			expect(
				`${harness}: the pack script refuses a session id that is not the agent's, before it lists or exports anything`,
				files !== null &&
					bash(
						packScript(files),
						{
							...(sessionFilesEnv({
								harness,
								sessionId: { claude: CLAUDE_ID, codex: CODEX_ID, opencode: OPENCODE_ID }[harness],
							})?.env ?? {}),
							[BACKUP_ENV.session]: "ses_$(id)",
							[BACKUP_ENV.data]: data,
							[BACKUP_ENV.pack]: join(scratch, ".wlp-backup-x.tgz"),
							[BACKUP_ENV.max]: "1000000",
						},
						scratch,
					) === "|2",
			);
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}

	// What the server makes of the new answers.
	const store = new StandInObjectStore();
	const backups = new SandboxSessionBackups(store, { maxBytes: 1000 });
	const owner = { uid: "user-1", sessionId: "s_0123456789abcdef" };
	const exportFails = new ScriptedSandbox(() => ({ stdout: "export\n" }));
	const saved = await backups.save(exportFails, owner, { harness: "opencode", sessionId: OPENCODE_ID });
	expect(
		"a save whose export failed is a failed save that says so, and nothing is uploaded",
		saved.outcome === "failed" && /OpenCode could not export/.test(saved.reason) && exportFails.asked.length === 1,
		JSON.stringify(saved),
	);
	await store.linkToPut(backups.keyOf(owner), { size: 1, ttlMs: 60_000 });
	const importFails = new ScriptedSandbox(() => ({ stdout: "import\n" }));
	const restored = await backups.restore(
		importFails,
		owner,
		{ size: 1, sha256: sha256("x"), at: 0 },
		{ harness: "opencode", sessionId: OPENCODE_ID },
	);
	expect(
		"a restore whose import failed is a failed restore that says so",
		restored.outcome === "failed" && /OpenCode could not import/.test(restored.reason),
		JSON.stringify(restored),
	);
	const roots = (["claude", "codex", "opencode"] as const).map(harness => {
		const sandbox = new ScriptedSandbox(() => ({ stdout: "empty\n" }));
		return backups
			.save(sandbox, owner, {
				harness,
				sessionId: { claude: CLAUDE_ID, codex: CODEX_ID, opencode: OPENCODE_ID }[harness],
			})
			.then(result => `${result.outcome}:${sandbox.asked[0]?.options.env?.[BACKUP_ENV.data]}`);
	});
	expect(
		"each agent's save packs from its own data directory",
		(await Promise.all(roots)).join(",") ===
			"empty:/home/agent/.claude,empty:/opt/wlp-codex/home,empty:/home/agent/.local/share/opencode",
		(await Promise.all(roots)).join(","),
	);
}

// ---------------------------------------------------------------------------------------------
// Real containers of each agent's harness image: a real turn, a copy, a new container, a resume
// ---------------------------------------------------------------------------------------------

/**
 * Drives one ACP agent over stdio inside a container: argv[2] the command, argv[3] a JSON list of
 * [method, params, timeoutMs?] sent in order, each waiting for its answer. "$SESSION" in params is the id
 * the last `session/new` answered. Prints one JSON line per answer, `{method, result: {sessionId}}` or
 * `{method, error}`. The agent's own requests are refused; a timeout is an answer too, and the next step
 * is sent anyway.
 */
const ACP_DRIVE = `
import { spawn } from "node:child_process";
const [command, steps] = [process.argv[2], JSON.parse(process.argv[3])];
const child = spawn(command, [], { stdio: ["pipe", "pipe", "ignore"] });
let buffer = "";
const waiting = new Map();
child.stdout.on("data", chunk => {
	buffer += chunk;
	for (let at = buffer.indexOf("\\n"); at >= 0; at = buffer.indexOf("\\n")) {
		const line = buffer.slice(0, at);
		buffer = buffer.slice(at + 1);
		let msg;
		try { msg = JSON.parse(line); } catch { continue; }
		if (msg.method && msg.id !== undefined) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no" } }) + "\\n");
		else if (msg.id !== undefined && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
	}
});
let session = "";
let id = 0;
for (const [method, raw, timeoutMs] of steps) {
	const params = JSON.parse(JSON.stringify(raw).replaceAll("$SESSION", session));
	const n = ++id;
	const answer = await new Promise(resolve => {
		waiting.set(n, resolve);
		setTimeout(() => resolve({ error: { code: "timeout" } }), timeoutMs ?? 60000);
		child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\\n");
	});
	if (method === "session/new" && answer.result?.sessionId) session = answer.result.sessionId;
	console.log(JSON.stringify({ method, ...(answer.error ? { error: { code: answer.error.code } } : { result: { sessionId: answer.result?.sessionId } }) }));
}
child.kill("SIGINT");
setTimeout(() => { child.kill("SIGKILL"); process.exit(0); }, 3000);
`;

/**
 * A model URL that lists one model and fails every other request, for an agent that lists the provider's
 * models before it makes a session (codex-acp's `providers/set`). Not port 9: Node's fetch refuses it.
 */
const MODEL_STUB_PORT = 17999;
const MODEL_STUB = `require("http").createServer((q, r) => { if (q.method === "GET" && /\\/models$/.test(q.url.split("?")[0])) { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ object: "list", data: [{ id: "gpt-5.1-codex", object: "model", created: 0, owned_by: "openai" }] })); } else { r.statusCode = 500; r.end("{}"); } }).listen(${MODEL_STUB_PORT}, "127.0.0.1");`;

/** What a turn of each agent is given in a container with no network: a model URL nothing answers, and a placeholder key. */
const PLACEHOLDER = `wlp-check-placeholder-${randomBytes(6).toString("hex")}`;
const AGENT_TURNS: Record<
	"claude" | "codex" | "opencode",
	{
		command: string;
		env: Record<string, string>;
		setup?: [string, unknown];
		clientCapabilities?: Record<string, unknown>;
		modelList?: boolean;
	}
> = {
	claude: {
		command: "wlp-claude-acp",
		env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: PLACEHOLDER },
	},
	codex: {
		clientCapabilities: { auth: { _meta: { gateway: true } } },
		command: "wlp-codex-acp",
		env: { WLP_CODEX_BASE_URL: `http://127.0.0.1:${MODEL_STUB_PORT}/v1`, WLP_SESSION_BEARER: PLACEHOLDER },
		modelList: true,
		setup: [
			"providers/set",
			{ providerId: "openai", apiType: "openai", baseUrl: "http://127.0.0.1:17892/codex/v1", headers: {} },
		],
	},
	opencode: {
		command: "wlp-opencode-acp",
		env: {
			OPENCODE_AUTH_CONTENT: JSON.stringify({ anthropic: { type: "api", key: PLACEHOLDER } }),
			OPENCODE_CONFIG_CONTENT: JSON.stringify({
				enabled_providers: ["anthropic"],
				provider: { anthropic: { options: { baseURL: "http://127.0.0.1:9/v1" } } },
			}),
		},
	},
};

/** `docker exec` as the container's user (the agent's), as a provider runs a step: stdin given, the last line and the status back. */
function inContainer(
	container: string,
	argv: string[],
	options: { env?: Record<string, string>; stdin?: string | Buffer; cwd?: string; timeoutMs?: number } = {},
) {
	const env = Object.entries(options.env ?? {}).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
	const result = spawnSync("docker", ["exec", "-i", "-w", options.cwd ?? "/", ...env, container, ...argv], {
		input: options.stdin ?? "",
		maxBuffer: 64 * 1024 * 1024,
		timeout: options.timeoutMs ?? 240_000,
	});
	return { status: result.status, stdout: result.stdout ?? Buffer.alloc(0), stderr: result.stderr?.toString() ?? "" };
}

/** The newest local image of an agent's harness, or the one `WLP_CHECK_<AGENT>_IMAGE` names. */
function harnessImage(harness: string): string | null {
	const named = process.env[`WLP_CHECK_${harness.toUpperCase()}_IMAGE`];
	if (named) return named;
	const listed = spawnSync(
		"docker",
		["images", "--format", "{{.ID}}", `ghcr.io/windlassai/windlass-platform-${harness}`],
		{ encoding: "utf8" },
	);
	return listed.stdout.trim().split("\n")[0] || null;
}

async function realAgentSandboxes(): Promise<void> {
	const only = process.argv
		.find(arg => arg.startsWith("--agents-docker="))
		?.split("=")[1]
		?.split(",");
	for (const harness of ["claude", "codex", "opencode"] as const) {
		if (only && !only.includes(harness)) continue;
		const image = harnessImage(harness);
		if (image === null) {
			expect(
				`${harness}: a local harness image to run`,
				false,
				`no ghcr.io/windlassai/windlass-platform-${harness} image`,
			);
			continue;
		}
		info(`${harness}: image ${image}`);
		const turn = AGENT_TURNS[harness];
		const files = sessionFilesOf(harness)!;
		const names = [`wlp-check-${run}-${harness}-old`, `wlp-check-${run}-${harness}-new`];
		const start = (name: string) =>
			spawnSync("docker", [
				"run",
				"-d",
				"--name",
				name,
				"--network",
				"none",
				"--label",
				"dev.windlass-platform=1",
				image,
				"sleep",
				"1200",
			]).status === 0;
		const drive = (container: string, steps: unknown[]) => {
			inContainer(container, ["sh", "-c", "cat > /tmp/wlp-acp-drive.mjs"], { stdin: ACP_DRIVE });
			const answered = inContainer(container, ["node", "/tmp/wlp-acp-drive.mjs", turn.command, JSON.stringify(steps)], {
				env: turn.env,
				cwd: "/workspace",
				timeoutMs: 300_000,
			});
			return answered.stdout
				.toString()
				.trim()
				.split("\n")
				.flatMap(line => {
					try {
						return [JSON.parse(line) as { method: string; result?: { sessionId?: string }; error?: { code: unknown } }];
					} catch {
						return [];
					}
				});
		};
		const init: unknown[] = [
			[
				"initialize",
				{
					protocolVersion: 1,
					clientCapabilities: {
						...turn.clientCapabilities,
						fs: { readTextFile: false, writeTextFile: false },
						terminal: false,
					},
				},
			],
			...(turn.setup ? [turn.setup] : []),
		];
		try {
			if (!start(names[0]) || !start(names[1])) throw new Error("the containers could not be started");
			// The workspace is a repository with one commit, as a cloned one is (OpenCode keys its project by the root commit).
			for (const name of names)
				inContainer(name, [
					"sh",
					"-c",
					"cd /workspace && git init -q && git -c user.email=c@example.invalid -c user.name=check commit -q --allow-empty -m init",
				]);

			if (turn.modelList) {
				for (const name of names) spawnSync("docker", ["exec", "-d", name, "node", "-e", MODEL_STUB]);
				await sleep(1000);
			}
			// A real turn in the old sandbox: the session is made and the prompt sent; the model URL answers nothing.
			const made = drive(names[0], [
				...init,
				["session/new", { cwd: "/workspace", mcpServers: [] }],
				["session/prompt", { sessionId: "$SESSION", prompt: [{ type: "text", text: "Say hi." }] }, 45_000],
			]);
			const session = made.find(answer => answer.method === "session/new")?.result?.sessionId ?? "";
			expect(
				`${harness}: a real turn in the old sandbox makes a session whose id is of the agent's own pattern`,
				new RegExp(files.id).test(session),
				`${session || JSON.stringify(made)}`,
			);
			if (!new RegExp(files.id).test(session)) continue;
			const described = sessionFilesEnv({ harness, sessionId: session })!;

			// Packed with the real script, as the server runs it: the step's environment, the container's user, cwd /.
			const pack = `/tmp/.wlp-backup-${randomId(6)}.tgz`;
			const packed = inContainer(names[0], ["bash", "-c", packScript(files)], {
				env: { ...described.env, [BACKUP_ENV.pack]: pack, [BACKUP_ENV.max]: String(backupConfig().maxBytes) },
			});
			const answerLine = packed.stdout.toString().trim().split("\n").pop() ?? "";
			const archive = inContainer(names[0], ["cat", pack]).stdout;
			const listed = spawnSync("tar", ["-tzf", "-"], { input: archive, encoding: "utf8" })
				.stdout.trim()
				.split("\n")
				.filter(Boolean);
			const contents = spawnSync("tar", ["-xzOf", "-"], { input: archive }).stdout ?? Buffer.alloc(0);
			expect(
				`${harness}: the real pack script copies the session, only names the agent's description holds`,
				/^packed \d+ [0-9a-f]{64}$/.test(answerLine) &&
					listed.length > 0 &&
					listed.every(name => new RegExp(described.env[BACKUP_ENV.held]).test(name)),
				`${answerLine} ${listed.join(",")}`,
			);
			expect(
				`${harness}: the copy holds neither the turn's key nor anything named for a sign-in`,
				!contents.includes(PLACEHOLDER) &&
					!listed.some(name => /credential|auth|\.claude\.json|sqlite|opencode\.db|shell|session-env/.test(name)),
			);
			info(`${harness}: ${answerLine.split(" ").slice(0, 2).join(" ")} bytes, ${listed.join(", ")}`);

			// The new sandbox, which has never seen the session: the agent cannot resume it there yet.
			const resume = ["session/resume", { sessionId: session, cwd: "/workspace", mcpServers: [] }];
			const before = drive(names[1], [...init, resume]).find(answer => answer.method === "session/resume");
			expect(
				`${harness}: a new sandbox without the copy cannot resume the session (the check below means something)`,
				before?.error !== undefined,
				JSON.stringify(before),
			);

			// Restored with the real script. The transfer is a stand-in curl that hands over the archive the old sandbox packed.
			inContainer(
				names[1],
				["sh", "-c", "mkdir -p /tmp/wlp-check-bin && cat > /tmp/wlp-check-archive && cat > /dev/null"],
				{ stdin: archive },
			);
			inContainer(names[1], ["sh", "-c", "cat > /tmp/wlp-check-bin/curl && chmod 755 /tmp/wlp-check-bin/curl"], {
				stdin: FAKE_CURL,
			});
			const path = inContainer(names[1], ["sh", "-c", 'printf %s "$PATH"']).stdout.toString();
			const restored = inContainer(names[1], ["bash", "-c", restoreScript(files)], {
				env: {
					...described.env,
					PATH: `/tmp/wlp-check-bin:${path}`,
					WLP_CHECK_ARCHIVE: "/tmp/wlp-check-archive",
					[BACKUP_ENV.pack]: `/tmp/.wlp-backup-${randomId(6)}.tgz`,
					[BACKUP_ENV.size]: String(archive.length),
					[BACKUP_ENV.sha256]: sha256(archive),
					[BACKUP_ENV.seconds]: "30",
				},
				stdin: 'url = "https://example.invalid/x"\n',
			});
			const restoredLine = restored.stdout.toString().trim().split("\n").pop() ?? "";
			expect(
				`${harness}: the real restore script restores the copy into the new sandbox`,
				restoredLine === "restored",
				restoredLine,
			);

			// What the platform does next (acp-harness.ts): `session/resume` with the same id, in the new sandbox.
			const after = drive(names[1], [...init, resume]).find(answer => answer.method === "session/resume");
			expect(
				`${harness}: after the restore, the agent resumes the same session in the new sandbox`,
				after?.result !== undefined && after.error === undefined,
				JSON.stringify(after),
			);
		} finally {
			spawnSync("docker", ["rm", "-f", ...names]);
		}
	}
}

// ---------------------------------------------------------------------------------------------
// A real bucket
// ---------------------------------------------------------------------------------------------

/** What a sandbox does with a link, done here: curl, the link on its standard input. Returns the HTTP status. */
function curl(url: string, args: string[]): string {
	secrets.push(url);
	const result = spawnSync("curl", ["-q", "-s", "-K", "-", "-w", "%{http_code}", "--max-time", "60", ...args], {
		input: `url = "${url}"\n`,
		encoding: "utf8",
	});
	return result.status === 0 ? result.stdout.slice(-3) : `curl ${result.status}`;
}

/**
 * The keys under a prefix, by S3's ListObjectsV2. Not part of the seam, which never lists: only this
 * check does, to show that it left nothing behind. Signed here, the same way as the store signs.
 */
async function listKeys(settings: S3Settings, prefix: string): Promise<string[]> {
	const url = new URL(settings.endpoint);
	const encode = (text: string) =>
		encodeURIComponent(text).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
	const hmac = (key: Buffer | string, text: string) => createHmac("sha256", key).update(text).digest();
	const amzDate = new Date()
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}Z$/, "Z");
	const date = amzDate.slice(0, 8);
	const scope = `${date}/${settings.region}/s3/aws4_request`;
	const empty = sha256("");
	const query = `list-type=2&prefix=${encode(prefix)}`;
	const path = `/${encode(settings.bucket)}`;
	const canonical = [
		"GET",
		path,
		query,
		`host:${url.host}\nx-amz-content-sha256:${empty}\nx-amz-date:${amzDate}\n`,
		"host;x-amz-content-sha256;x-amz-date",
		empty,
	].join("\n");
	const signingKey = hmac(
		hmac(hmac(hmac(`AWS4${settings.secretAccessKey}`, date), settings.region), "s3"),
		"aws4_request",
	);
	const signature = hmac(signingKey, ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n")).toString(
		"hex",
	);
	const response = await fetch(`${url.origin}${path}?${query}`, {
		headers: {
			"x-amz-content-sha256": empty,
			"x-amz-date": amzDate,
			authorization: `AWS4-HMAC-SHA256 Credential=${settings.accessKeyId}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`,
		},
	});
	if (!response.ok) throw new Error(`the bucket answered ${response.status} to the listing`);
	return [...(await response.text()).matchAll(/<Key>([^<]*)<\/Key>/g)].map(match => match[1]);
}

async function realBucket(settings: S3Settings, store: ObjectStore, prefix: string, dir: string): Promise<void> {
	const key = `${prefix}sessions/check/s_1.tgz`;
	const file = join(dir, "object.bin");
	const fetched = join(dir, "fetched.bin");
	const body = randomBytes(2048);
	writeFileSync(file, body);
	expect("an object that was never written has no size", (await store.size(key)) === null);
	let began = Date.now();
	const put = await store.linkToPut(key, { size: body.length, ttlMs: LINK_TTL_MS });
	const uploaded = curl(put.url, ["-T", file, "-o", "/dev/null"]);
	expect(
		"curl uploads through a signed link, and the store then knows the object's size",
		uploaded === "200" && (await store.size(key)) === body.length,
		`HTTP ${uploaded}, ${Date.now() - began} ms for the link, the upload and the HEAD`,
	);
	writeFileSync(file, Buffer.concat([body, Buffer.from("x")]));
	const larger = curl(put.url, ["-T", file, "-o", "/dev/null"]);
	writeFileSync(file, body.subarray(0, 100));
	const smaller = curl(put.url, ["-T", file, "-o", "/dev/null"]);
	expect(
		"the link uploads exactly the size it was signed for: a byte more, or fewer bytes, are refused and the object stays",
		larger === "403" && smaller === "403" && (await store.size(key)) === body.length,
		`HTTP ${larger} and ${smaller}`,
	);
	const withPut = curl(put.url, ["-o", "/dev/null"]);
	began = Date.now();
	const get = await store.linkToGet(key, { ttlMs: LINK_TTL_MS });
	const downloaded = curl(get.url, ["-o", fetched]);
	expect(
		"curl downloads through a signed link, and gets the bytes that were uploaded",
		downloaded === "200" && readFileSync(fetched).equals(body),
		`HTTP ${downloaded}, ${Date.now() - began} ms`,
	);
	writeFileSync(file, body);
	const withGet = curl(get.url, ["-T", file, "-o", "/dev/null"]);
	const elsewhere = curl(get.url.replace("s_1.tgz", "s_2.tgz"), ["-o", "/dev/null"]);
	const removal = curl(get.url, ["-X", "DELETE", "-o", "/dev/null"]);
	expect(
		"a link is good for one method and one object: no download with an upload's, no upload or removal with a download's, no other key",
		withPut === "403" &&
			withGet === "403" &&
			elsewhere === "403" &&
			removal === "403" &&
			(await store.size(key)) === body.length,
		`HTTP ${withPut}, ${withGet}, ${elsewhere}, ${removal}`,
	);
	const short = await store.linkToGet(key, { ttlMs: 1000 });
	await sleep(2500);
	const late = curl(short.url, ["-o", "/dev/null"]);
	expect(
		"a link stops working when its time is up",
		late === "403",
		`HTTP ${late} two and a half seconds after a link that lasts one`,
	);
	// The same upload again replaces the object: one object per session, however many turns.
	const second = randomBytes(700);
	writeFileSync(file, second);
	const replaced = curl((await store.linkToPut(key, { size: second.length, ttlMs: LINK_TTL_MS })).url, [
		"-T",
		file,
		"-o",
		"/dev/null",
	]);
	expect(
		"an upload to the same key replaces the object",
		replaced === "200" && (await store.size(key)) === second.length && (await listKeys(settings, prefix)).length === 1,
	);
	await store.remove(key);
	const gone = curl(get.url, ["-o", "/dev/null"]);
	expect(
		"a removed object is gone, a download of it answers 404, and removing it again is no error",
		(await store.size(key)) === null && gone === "404" && (await store.remove(key).then(() => true)),
		`HTTP ${gone}`,
	);
	const wrong = new S3ObjectStore({ ...settings, secretAccessKey: `${settings.secretAccessKey.slice(0, -4)}0000` });
	const refused = await wrong.size(key).then(
		() => "answered",
		(error: unknown) => (error instanceof ObjectStoreError ? error.message : `another error`),
	);
	expect(
		"a wrong secret is refused by the store, and the error says so without it",
		/^the bucket answered 403/.test(refused),
		refused,
	);
}

// ---------------------------------------------------------------------------------------------
// Real containers, a real Windlass, the real bucket
// ---------------------------------------------------------------------------------------------

type Response_ = ScriptedModel["responses"][number];
const answer = (text: string): Response_ => [
	{ type: "text", text },
	{ type: "finish", reason: "stop" },
];
const shell = (callId: string, command: string): Response_ => [
	{ type: "tool_call", callId, name: "shell", input: { command } },
	{ type: "finish", reason: "tool_calls" },
];

async function realSandboxes(settings: S3Settings, store: ObjectStore, prefix: string): Promise<void> {
	const { createSandboxLayer } = await import("../server/src/sandbox/index.js");
	const { docker } = await import("../server/src/sandbox/docker.js");
	// No sign-in exists here and no turn asks for a token: every turn is scripted.
	const layer = createSandboxLayer({ image: await imageId(), signIns: "memory", tokenNetwork: "none" });
	const backups = new SandboxSessionBackups(store, { maxBytes: 8 * 1024 * 1024, prefix });
	const uids: string[] = [];
	const ids: string[] = [];
	/** A container with a data volume of its own: a disk that has seen no session, as a new microVM's. */
	const sandbox = async (name: string) => {
		const uid = `backup-check-${run}-${name}`;
		uids.push(uid);
		await layer.logins.ensureUserVolume(uid);
		const id = await layer.sandboxes.create({
			uid,
			sessionId: `backup-check-${run}`,
			profile: "docker-hardened",
		});
		ids.push(id);
		const handle = await layer.sandboxes.connect(id);
		if (handle === undefined) throw new Error("the new sandbox could not be connected to");
		return handle;
	};
	const turn = async (handle: SandboxHandle, prompt: string, script: ScriptedModel, windlassSessionId?: string) => {
		const events: WindlassEvent[] = [];
		const result = await layer.windlass.runTurn(handle, {
			prompt,
			script,
			windlassSessionId,
			onEvent: event => events.push(event),
			onQuestion: async question => ({ choice: question.choices.find(choice => choice.approve)?.id ?? "" }),
		});
		const seqs = events.flatMap(event => (typeof event.seq === "number" ? [event.seq] : []));
		return {
			result,
			events,
			outcome: (result.summary as { outcome?: string } | null)?.outcome,
			first: Math.min(...seqs),
			last: Math.max(...seqs),
			types: events.map(event => event.type),
		};
	};
	const files = async (handle: SandboxHandle) =>
		(
			await handle.run(
				`cd ${DATA_DIR} && find . -mindepth 1 -type f -not -path './snapshots/*' -printf '%P\\n' | LC_ALL=C sort`,
			)
		).stdout
			.trim()
			.split("\n")
			.filter(line => line !== "");
	const owner = { uid: "check", sessionId: `s_${run}` };
	const key = backups.keyOf(owner);
	const agent = (sessionId: string) => ({ harness: "windlass", sessionId }) as const;

	try {
		const first = await sandbox("a");
		const tools = await first.run(
			"command -v curl tar gzip sha256sum find sort xargs awk stat | wc -l; curl --version | head -1 | cut -d' ' -f1-2",
		);
		expect(
			"the image has what the scripts use",
			tools.stdout.trim().startsWith("9"),
			tools.stdout.trim().replace("\n", ", "),
		);
		// Before there is a session there is no id: Windlass's copy names none, so any of its pattern does.
		const before = await backups.save(first, owner, agent("ses_none"));
		expect(
			"before Windlass has a session there is nothing to copy, and nothing is uploaded",
			before.outcome === "empty" && (await store.size(key)) === null,
			JSON.stringify(before),
		);

		const one = await turn(first, "Write a small script and run it", {
			responses: [
				shell("write", "printf 'echo from-the-script\\n' > hello.sh && sh hello.sh"),
				answer("Done. The word is heron."),
			],
		});
		const session = one.result.windlassSessionId ?? "";
		expect(
			"a scripted turn runs in the first sandbox",
			one.outcome === "succeeded" && /^ses_/.test(session),
			`${one.outcome}, ${session}, seq ${one.first}..${one.last}`,
		);
		// What must never leave a sandbox, put where the scripts would find it if they took too much.
		await first.run(
			`cd ${DATA_DIR} && mkdir -p wake memory/user spill blobs/ab && echo decoy > wake/wake.db && echo decoy > access-token-decoy.json && echo decoy > auth.json && echo decoy > host-id && echo decoy > sessions/${session}.db-shm && echo decoy > index.db && echo decoy > spill/output-1.txt && echo decoy > memory/user/.lock && printf 'note\\n' > memory/user/m_1.md && printf 'image/png\\nPNG' > blobs/ab/${"ab".repeat(32)} && echo decoy > blobs/ab/.tmp-1`,
		);
		const there = await files(first);
		info(`Windlass's data directory after one turn (snapshots/ left out): ${there.join(", ")}`);
		const saved = await backups.save(first, owner, agent(session));
		const size = await store.size(key);
		expect(
			"the sandbox packs Windlass's session and uploads it to the bucket by itself",
			saved.outcome === "saved" && size === saved.backup.size,
			saved.outcome === "saved" ? `${saved.backup.size} bytes in ${saved.ms} ms` : JSON.stringify(saved),
		);
		const left = await first.run("ls /tmp/.wlp-backup-* 2>/dev/null | wc -l; ps -eo args= | grep -c '[c]url'");
		expect(
			"the save leaves no archive and no process behind in the sandbox",
			left.stdout.trim().split(/\s+/).join(" ") === "0 0",
			left.stdout.trim(),
		);
		if (saved.outcome !== "saved") return;

		const tiny = new SandboxSessionBackups(store, { maxBytes: 2000, prefix });
		const over = await tiny.save(first, owner, agent(session));
		expect(
			"over the limit nothing is uploaded, and the earlier copy is left as it is",
			over.outcome === "too_large" && over.size > 2000 && (await store.size(key)) === saved.backup.size,
			JSON.stringify(over),
		);

		// The second sandbox: another disk, on which Windlass has never run.
		const second = await sandbox("b");
		const wrongHash = await backups.restore(
			second,
			owner,
			{ ...saved.backup, sha256: sha256("another archive") },
			agent(session),
		);
		expect(
			"a copy whose hash is not the one the session recorded is not unpacked",
			wrongHash.outcome === "failed" &&
				/not the copy this session saved/.test(wrongHash.reason) &&
				(await files(second)).length === 0,
			JSON.stringify(wrongHash),
		);
		const wrongSession = await backups.restore(await sandbox("c"), owner, saved.backup, agent("ses_0000000000000000"));
		expect(
			"a copy that does not hold the Windlass session is a failed restore",
			wrongSession.outcome === "failed" && /does not hold the Windlass session/.test(wrongSession.reason),
			JSON.stringify(wrongSession),
		);
		const restored = await backups.restore(second, owner, saved.backup, agent(session));
		const arrived = await files(second);
		expect(
			"the second sandbox downloads the copy and unpacks it",
			restored.outcome === "restored",
			restored.outcome === "restored" ? `${restored.ms} ms` : JSON.stringify(restored),
		);
		expect(
			"what arrived is the session's database, the media and the notes, and nothing else: no token file, no sign-in, no wake-ups, no lock",
			arrived.join(",") === [`blobs/ab/${"ab".repeat(32)}`, "memory/user/m_1.md", `sessions/${session}.db`].join(","),
			arrived.join(", "),
		);
		const modes = await second.run(
			`cd ${DATA_DIR} && stat -c '%a %U' sessions/${session}.db memory/user/m_1.md | sort -u`,
		);
		expect(
			"the files belong to the agent and are closed to others",
			modes.stdout.trim() === "600 agent",
			modes.stdout.trim(),
		);
		const two = await turn(
			second,
			"What was the word?",
			{ responses: [shell("look", "ls"), answer("heron")] },
			session,
		);
		expect(
			"a turn in the second sandbox continues the same Windlass session: its log goes on where the first one's ended",
			two.outcome === "succeeded" &&
				two.result.windlassSessionId === session &&
				two.result.failure === null &&
				two.first === one.last + 1 &&
				!two.types.includes("session.created"),
			`${two.outcome}, session ${two.result.windlassSessionId}, seq ${two.first}..${two.last} after ${one.first}..${one.last}; ${two.result.failure?.message ?? ""}`,
		);

		// A turn whose engine is killed leaves its last appends in the write-ahead log: the copy has to carry it.
		const cut = turn(second, "Sleep a while", { responses: [shell("nap", "sleep 30"), answer("Slept.")] }, session);
		await sleep(6000);
		await second.run("pkill -9 -f 'windlass acp'");
		const killed = await cut;
		const wal = (await files(second)).filter(name => name.endsWith(".db-wal") || name.endsWith(".db-shm"));
		expect(
			"an engine that is killed in the middle of a turn leaves a write-ahead log beside the database",
			killed.result.failure?.reason === "engine" && wal.includes(`sessions/${session}.db-wal`),
			`${killed.result.failure?.reason}; ${wal.join(", ")}`,
		);
		const again = await backups.save(second, owner, agent(session));
		if (again.outcome !== "saved") {
			expect("the session is saved again, with its write-ahead log", false, JSON.stringify(again));
			return;
		}
		const third = await sandbox("d");
		const back = await backups.restore(third, owner, again.backup, agent(session));
		const carried = await files(third);
		const three = await turn(third, "And now?", { responses: [answer("Still here.")] }, session);
		expect(
			"restored with its write-ahead log, the session has what the killed turn wrote: Windlass repairs that turn and goes on after it",
			back.outcome === "restored" &&
				carried.includes(`sessions/${session}.db-wal`) &&
				!carried.some(name => name.endsWith("-shm") || name.endsWith("-lock") || name.endsWith("-holder")) &&
				three.outcome === "succeeded" &&
				three.result.windlassSessionId === session &&
				three.first > killed.last,
			`${carried.filter(name => name.startsWith("sessions/")).join(", ")}; the killed turn reached seq ${killed.last}, the next one runs ${three.first}..${three.last} (${three.types.slice(0, 4).join(", ")}, ...)`,
		);
		info(
			`save: ${saved.ms} ms for ${saved.backup.size} bytes, then ${again.ms} ms for ${again.backup.size} bytes; restore: ${restored.outcome === "restored" ? restored.ms : "?"} ms and ${back.outcome === "restored" ? back.ms : "?"} ms (local containers, the real bucket)`,
		);

		// An archive that holds a file a copy never holds, put where the session's copy is.
		const dir = mkdtempSync(join(tmpdir(), "wlp-backup-check-"));
		try {
			spawnSync("sh", [
				"-c",
				`cd "$1" && mkdir -p sessions && echo x > sessions/${session}.db && echo '{}' > auth.json && tar -czf bad.tgz sessions auth.json`,
				"sh",
				dir,
			]);
			const bad = readFileSync(join(dir, "bad.tgz"));
			const put = await store.linkToPut(key, { size: bad.length, ttlMs: LINK_TTL_MS });
			const sent = curl(put.url, ["-T", join(dir, "bad.tgz"), "-o", "/dev/null"]);
			const fourth = await sandbox("e");
			const refused = await backups.restore(
				fourth,
				owner,
				{ size: bad.length, sha256: sha256(bad), at: 0 },
				agent(session),
			);
			expect(
				"an archive that holds anything but what a copy holds is not unpacked at all",
				sent === "200" &&
					refused.outcome === "failed" &&
					/a file a copy never holds/.test(refused.reason) &&
					(await files(fourth)).length === 0,
				JSON.stringify(refused),
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
		await backups.remove(owner);
		expect(
			"remove takes the session's object out of the bucket",
			(await store.size(key)) === null && (await listKeys(settings, prefix)).length === 0,
		);
	} finally {
		await backups.remove(owner).catch(() => undefined);
		for (const id of ids) await layer.sandboxes.destroy(id).catch(() => undefined);
		const stuck: string[] = [];
		for (const uid of uids) if ((await docker(["volume", "rm", "-f", `wlp-user-${uid}`])).code !== 0) stuck.push(uid);
		const containers = await docker([
			"ps",
			"-a",
			"--filter",
			"label=dev.windlass-platform=1",
			"--format",
			"{{.Names}}",
		]);
		const mine = containers.stdout.split("\n").filter(name => ids.some(id => name.includes(id)));
		expect(
			"the containers and volumes of this check are removed",
			stuck.length === 0 && mine.length === 0,
			`${ids.length} containers, ${uids.length} volumes${stuck.length + mine.length > 0 ? `; left: ${[...stuck, ...mine].join(", ")}` : ""}`,
		);
	}
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<number> {
	await section("the stand-in for a bucket", async () => {
		await standIn("in memory", now => new StandInObjectStore({ now }));
		const dir = mkdtempSync(join(tmpdir(), "wlp-backup-check-"));
		try {
			await standIn("in a directory", now => new StandInObjectStore({ dir, now }));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
	await section("the S3 store, without a network", signer);
	await section("the backups, on a scripted sandbox", scripted);
	await section("the agents' session files, and Windlass's copy as before", sessionFiles);
	await section("Claude Code's, Codex's and OpenCode's copies, on realistic directories", agentCopies);
	if (withAgentsDocker)
		await section(
			"real containers of Claude Code, Codex and OpenCode: a turn, a copy, a new container, a resume",
			realAgentSandboxes,
		);
	else say("\n== real containers of Claude Code, Codex and OpenCode\n      skipped: run with --agents-docker");

	const settings = withBucket ? bucketSettings() : null;
	if (withBucket && settings === null) {
		tally.failures += 1;
		say(
			"\nFAIL  --bucket: no bucket is configured. Set WLP_BUCKET_ENDPOINT, WLP_BUCKET_NAME, WLP_BUCKET_ACCESS_KEY_ID and WLP_BUCKET_SECRET_ACCESS_KEY (or the R2_* names).",
		);
	}
	if (settings === null) {
		say(
			`\n== a real bucket\n      skipped: run with --bucket and the bucket's settings in the environment${withDocker ? " (--docker needs it too)" : ""}`,
		);
	} else {
		secrets.push(settings.secretAccessKey, settings.accessKeyId, settings.bucket, new URL(settings.endpoint).host);
		const store = new S3ObjectStore(settings);
		const prefix = `wlp-check-${run}/`;
		const dir = mkdtempSync(join(tmpdir(), "wlp-backup-check-"));
		try {
			await section("a real bucket", () => realBucket(settings, store, prefix, dir));
			if (withDocker)
				await section("real containers, a real Windlass, the real bucket", () =>
					realSandboxes(settings, store, prefix),
				);
			else say("\n== real containers, a real Windlass, the real bucket\n      skipped: run with --docker");
		} finally {
			rmSync(dir, { recursive: true, force: true });
			say("\n== cleanup");
			try {
				const left = await listKeys(settings, prefix);
				for (const key of left) await store.remove(key);
				const after = await listKeys(settings, prefix);
				const all = await listKeys(settings, "");
				expect(
					"nothing of this run is left in the bucket",
					after.length === 0,
					`${left.length} object(s) had to be removed here; the bucket now holds ${all.length} object(s) in all`,
				);
			} catch (error) {
				expect(
					"nothing of this run is left in the bucket",
					false,
					`the listing failed: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
		}
	}

	const leaked = secrets.filter(secret => secret.length >= 6 && printed.includes(secret));
	const signatures = /X-Amz-Signature=[0-9a-f]{16}|wlp-stand-in:\/\/\S+signature=/.test(
		printed.replace(/X-Amz-Signature=\.\.\./g, ""),
	);
	expect(
		"nothing printed here holds a setting of the bucket, a link or a signature",
		leaked.length === 0 && !signatures,
		`${leaked.length} value(s) found${signatures ? ", and a signature" : ""}`,
	);
	return tally.summary();
}

main().then(
	code => process.exit(code),
	(error: unknown) => {
		console.error(`backup-check: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	},
);
