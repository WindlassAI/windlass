/** The export run behind src/export.ts: options, the engine's list of actors, pacing, the manifest. */
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { EXPORT_SUBJECT } from "../auth.js";
import { createClient, type Registry } from "../client.js";
import { backupConfig, ownEngineEndpoint } from "../config.js";
import { PAGE_BYTES, PAGE_ROWS, type ExportCursor, type PageOptions } from "./actor-tables.js";
import { exportedTables } from "./spec.js";
import { EXPORT_SPECS } from "./specs/index.js";
import { actorKey, type ExportHandle, ExportRun } from "./run.js";
import { directoryWriter, type Sink, tarWriter } from "./writer.js";
import { registry } from "../registry.js";
import { issueServiceToken } from "../tokens.js";
import { errorText } from "../util.js";

/** Children before the users that index them, so an index is at least as new as what it names; directories last. */
const FIRST = ["agentSession", "workItem", "machine", "userGitlab", "gitlabInbox", "user"];
/** Actor types keyed by a uid first: the ones `--uid` narrows. */
const PER_USER = new Set(["user", "agentSession", "workItem", "machine", "userGitlab", "gitlabInbox"]);

export async function main(argv: string[], stdout: Sink): Promise<void> {
	const { values } = parseArgs({
		args: argv,
		options: {
			out: { type: "string" },
			tar: { type: "boolean", default: false },
			types: { type: "string" },
			uid: { type: "string" },
			concurrency: { type: "string", default: "1" },
			"pause-ms": { type: "string", default: "50" },
			"max-minutes": { type: "string", default: "60" },
			"page-rows": { type: "string", default: String(PAGE_ROWS) },
			"page-bytes": { type: "string", default: String(PAGE_BYTES) },
		},
	});
	const whole = (name: string, min: number, max: number) => {
		const value = Number(values[name as keyof typeof values]);
		if (!Number.isSafeInteger(value) || value < min || value > max)
			throw new Error(`--${name} must be ${min} to ${max}`);
		return value;
	};
	if (!values.tar === !values.out) throw new Error("Usage: export.ts --out DIR | --tar [options]");
	const concurrency = whole("concurrency", 1, 2);
	const pauseMs = whole("pause-ms", 0, 60_000);
	const deadline = Date.now() + whole("max-minutes", 1, 24 * 60) * 60_000;
	const page = { rows: whole("page-rows", 1, 2_000), bytes: whole("page-bytes", 1_024, 8 * 1024 * 1024) };
	const registered = Object.keys(registry.config.use);
	const exportable = registered.filter(type => EXPORT_SPECS[type] && exportedTables(EXPORT_SPECS[type]!).length > 0);
	for (const type of registered) if (!EXPORT_SPECS[type]) throw new Error(`${type} has no export spec`);
	const types = values.types ? values.types.split(",") : exportable;
	for (const type of types) if (!exportable.includes(type)) throw new Error(`${type} is not an exported actor type`);
	types.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
	if (values.uid !== undefined && !/^u_[A-Za-z0-9_-]{1,62}$/.test(values.uid))
		throw new Error("--uid must be a user id");

	function rank(type: string) {
		const at = FIRST.indexOf(type);
		return at < 0 ? FIRST.length : at;
	}

	const log = (line: string) => process.stderr.write(`[export] ${line}\n`);
	const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
	const endpoint = ownEngineEndpoint();
	const namespace = process.env.RIVET_NAMESPACE || "default";
	// A local engine (RIVET_RUN_ENGINE_PORT) asks for no token; the self-hosted one gets RIVET_ADMIN_TOKEN.
	const adminToken = (process.env.RIVET_ADMIN_TOKEN ?? "").trim() || "default";

	type Listed = { actor_id: string; key: string; destroy_ts?: number | null };
	async function* listActors(name: string): AsyncGenerator<string[]> {
		let cursor: string | undefined;
		for (;;) {
			const query = new URLSearchParams({ namespace, name, limit: "100", ...(cursor && { cursor }) });
			const response = await fetch(`${endpoint}/actors?${query}`, {
				headers: { authorization: `Bearer ${adminToken}` },
				signal: AbortSignal.timeout(30_000),
			});
			if (!response.ok) throw new Error(`the engine refused to list ${name}: HTTP ${response.status}`);
			const body = (await response.json()) as { actors?: Listed[]; pagination?: { cursor?: string | null } };
			for (const actor of body.actors ?? []) if (!actor.destroy_ts) yield actorKey(actor.key);
			cursor = body.pagination?.cursor ?? undefined;
			if (!cursor || !body.actors?.length) return;
		}
	}

	async function engineVersion() {
		try {
			const response = await fetch(`${endpoint}/health`, { signal: AbortSignal.timeout(10_000) });
			return ((await response.json()) as { version?: string }).version ?? null;
		} catch {
			return null;
		}
	}

	type ExportActions = {
		internalExportSchema(): ReturnType<ExportHandle["schema"]>;
		internalExportPage(
			table: string,
			after: ExportCursor | null,
			options: PageOptions,
		): ReturnType<ExportHandle["page"]>;
	};
	const client = createClient<Registry>({ endpoint });
	/** A service token lasts a minute, so each call gets a handle with a fresh one. */
	function handleOf(type: string, key: string[]): ExportHandle {
		const actor = () =>
			(client as unknown as Record<string, { get(key: string[], options: object): ExportActions }>)[type]!.get(key, {
				params: { token: issueServiceToken(EXPORT_SUBJECT) },
			});
		return {
			schema: () => actor().internalExportSchema(),
			page: (table, after, options) => actor().internalExportPage(table, after, options),
		};
	}

	const exportId = `x_${randomBytes(8).toString("hex")}`;
	const createdAt = new Date().toISOString();
	if (values.out) await mkdir(values.out, { recursive: true });
	const writer = values.out ? directoryWriter(values.out) : tarWriter(stdout);
	const run = new ExportRun(writer, { page, pauseMs, bucketPrefix: backupConfig().prefix });
	const complete = new Set<string>();
	const users = new Set<string>();
	let stopped: { type: string; after: string[] | null } | null = null;

	try {
		for (const type of types) {
			if (stopped) break;
			log(`${type}: listing`);
			let last: string[] | null = null;
			const running = new Set<Promise<void>>();
			for await (const key of listActors(type)) {
				if (values.uid && PER_USER.has(type) && key[0] !== values.uid) continue;
				if (Date.now() > deadline) {
					stopped = { type, after: last };
					break;
				}
				run.listedActor(type, key);
				if (type === "user") users.add(key[0]!);
				const job = run
					.exportActor(type, key, handleOf(type, key))
					.catch(error => run.problem({ kind: "unreadable", type, key, detail: errorText(error) }))
					.then(async () => {
						await sleep(pauseMs);
					});
				running.add(job);
				void job.finally(() => running.delete(job));
				last = key;
				if (running.size >= concurrency) await Promise.race(running);
			}
			await Promise.all(running);
			if (!stopped) complete.add(type);
			const totals = run.types[type];
			log(`${type}: ${totals?.instances ?? 0} actors, ${totals?.rows ?? 0} rows, ${totals?.bytes ?? 0} bytes`);
		}
		if (!values.uid) run.orphans(complete, users);
		await writer.file("bucket.jsonl", Buffer.from(run.bucket.map(object => `${JSON.stringify(object)}\n`).join("")));
		await writer.file(
			"errors.jsonl",
			Buffer.from(run.problems.map(problem => `${JSON.stringify(problem)}\n`).join("")),
		);
		const server = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as {
			dependencies: Record<string, string>;
		};
		const manifest = run.manifest({
			exportId,
			createdAt,
			finishedAt: new Date().toISOString(),
			complete: stopped === null,
			...(stopped && { stoppedAt: stopped }),
			platform: { commit: process.env.WLP_COMMIT || null, rivetkit: server.dependencies.rivetkit ?? null },
			engine: { version: await engineVersion(), namespace },
			scope: values.uid ? { kind: "users", uids: [values.uid] } : { kind: "all" },
			exportedTypes: types,
			limits: { concurrency, pauseMs, page },
		});
		await writer.file("manifest.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`));
		await writer.close();
		log(
			`${exportId}: ${Object.keys(run.files).length} actor files, ${run.problems.length} problems${stopped ? `, stopped in ${stopped.type} (time budget)` : ""}`,
		);
	} finally {
		await client.dispose();
	}
}
