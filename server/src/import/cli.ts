/** The import run behind src/import.ts: options, preflight, each actor written and read back, the release. */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { IMPORT_SUBJECT } from "../auth.js";
import { createClient, type Registry } from "../client.js";
import { ownEngineEndpoint } from "../config.js";
import type { ExportRow } from "../export/actor-tables.js";
import { actorKey, actorPath } from "../export/run.js";
import { isActorGone } from "../actor-errors.js";
import { serviceParams } from "../auth.js";
import { exportedTables } from "../export/spec.js";
import { EXPORT_SPECS } from "../export/specs/index.js";
import { registry } from "../registry.js";
import { serverSealingKeyIds } from "../signin/seal.js";
import { issueServiceToken } from "../tokens.js";
import { errorText } from "../util.js";
import { type ColumnInfo, type ImportCheck, importedTables, rowLine, storedForm } from "./actor-rows.js";
import { EXPORT_ID, HELD_TYPES, type HoldStatus } from "./hold.js";
import { type ImportPolicy, importRow } from "./policy.js";
import { migratedColumns } from "./schema.js";
import { type ActorFile, actorFiles, ExportProblem, type Manifest, readActor, readManifest, untar } from "./read.js";
import { createHeld, createRestored, RESTORED_KINDS, type RestoredKind } from "./restore.js";
import { actorOfPath, mergedRows, PER_USER, planFor, type Scope } from "./scope.js";
import { callBudget, type ImportPart, pageRows, rowParts, wireBytes } from "./wire.js";

/** Accounts first, then what they index, then the directories that name them. */
const ORDER = ["user", "agentSession", "workItem", "machine", "userGitlab", "gitlabInbox"];
const SINGLETON: Record<RestoredKind, string> = { agentSession: "meta", workItem: "item", machine: "machine" };
const PAGE_ROWS = 500;
/** What one import call's rows may take, under RivetKit's limit on an incoming action (registry.ts, import/wire.ts). */
export const CALL_BYTES = callBudget(
	(registry.config as { maxIncomingMessageSize?: number }).maxIncomingMessageSize ?? 64 * 1024,
);

export type ActorResult = {
	type: string;
	key: string[];
	outcome: "imported" | "mismatch" | "failed";
	rows: number;
	detail?: string;
};

export type ImportReport = {
	exportId: string;
	startedAt: string;
	finishedAt?: string;
	scope:
		| { kind: "all" }
		| { kind: "users"; uids: string[] }
		| { kind: "sessions"; sessions: readonly (readonly [string, string])[] };
	policy: ImportPolicy;
	actors: { imported: number; mismatched: number; failed: number };
	rows: number;
	byType: Record<string, { actors: number; rows: number }>;
	problems: ActorResult[];
	orphans: { type: string; key: string[]; detail: string }[];
	/** Rows a partial restore did not merge into a directory, because the target has rows of those keys. */
	conflicts: { type: string; key: string[]; table: string; rows: number; detail: string }[];
	released?: { released: number; failed: { type: string; key: string[]; detail: string }[] };
	pass: boolean;
};

type Handle = {
	internalImportRows(
		exportId: string,
		table: string,
		rows: ExportRow[],
	): Promise<{ inserted: number; skipped: number }>;
	internalImportPart(exportId: string, table: string, part: ImportPart): Promise<{ inserted: number; skipped: number }>;
	internalImportFinish(exportId: string): Promise<ImportCheck>;
	internalImportStatus(): Promise<HoldStatus>;
	internalImportRelease(exportId: string): Promise<{ released: boolean }>;
};

const log = (line: string) => process.stderr.write(`[import] ${line}\n`);
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * What the import expects to read back: the rows it sends (after the policy) as the target table holds them, columns
 * the rows leave out at the table's defaults (`storedForm`), counted and hashed as the actor hashes them (`rowLine`).
 */
export function expected(rows: readonly ExportRow[], columns: readonly ColumnInfo[] = []) {
	const hash = createHash("sha256");
	for (const row of rows) hash.update(rowLine(storedForm(row, columns)));
	return { count: rows.length, sha256: hash.digest("hex") };
}

/** Pages of at most PAGE_ROWS rows and `budget` bytes; a row larger than the budget alone, for `writeRows` to cut. */
export function pages(rows: readonly ExportRow[], budget = CALL_BYTES): ExportRow[][] {
	return pageRows(rows, budget, PAGE_ROWS);
}

/**
 * Sends one table's rows to an actor, every call under the incoming limit: pages of rows, and each row larger than a
 * call in parts (`internalImportPart`), which the actor writes whole once the last part is in.
 */
export async function writeRows(
	actor: Pick<Handle, "internalImportRows" | "internalImportPart">,
	exportId: string,
	table: string,
	rows: readonly ExportRow[],
	budget = CALL_BYTES,
): Promise<{ inserted: number; skipped: number }> {
	const total = { inserted: 0, skipped: 0 };
	const add = (done: { inserted: number; skipped: number }) => {
		total.inserted += done.inserted;
		total.skipped += done.skipped;
	};
	for (const page of pages(rows, budget))
		if (page.length === 1 && wireBytes(page[0]) > budget)
			for (const part of rowParts(page[0]!, budget, randomUUID()))
				add(await actor.internalImportPart(exportId, table, part));
		else add(await actor.internalImportRows(exportId, table, page));
	return total;
}

const INDEXES = [
	["sessions", "agentSession"],
	["items", "workItem"],
	["machines", "machine"],
] as const;

/**
 * A user's index rows (sessions, items, machines) that name an actor the export lacks: an actor made while the export
 * ran, or one that could not be read. The import leaves them out, so the restored index names only restored actors,
 * and reports them.
 */
export function orphanIndexRows(
	uid: string,
	rows: Readonly<Record<string, readonly ExportRow[]>>,
	present: ReadonlySet<string>,
): ImportReport["orphans"] {
	const orphans: ImportReport["orphans"] = [];
	for (const [table, type] of INDEXES)
		for (const row of rows[table] ?? [])
			if (typeof row.id === "string" && !present.has(`${type}/${uid}/${row.id}`))
				orphans.push({ type, key: [uid, row.id], detail: `user.${table} names an actor the export lacks; left out` });
	return orphans;
}

/** The user's rows without its orphan index rows. */
export function withoutOrphans(
	uid: string,
	rows: Readonly<Record<string, ExportRow[]>>,
	present: ReadonlySet<string>,
): Record<string, ExportRow[]> {
	const out = { ...rows };
	for (const [table, type] of INDEXES)
		if (out[table])
			out[table] = out[table].filter(row => typeof row.id !== "string" || present.has(`${type}/${uid}/${row.id}`));
	return out;
}

export async function main(argv: string[], stdin: () => Promise<Buffer>): Promise<number> {
	const { values } = parseArgs({
		args: argv,
		options: {
			from: { type: "string" },
			tar: { type: "boolean", default: false },
			resume: { type: "boolean", default: false },
			"keep-pairings": { type: "boolean", default: false },
			"allow-incomplete": { type: "boolean", default: false },
			uid: { type: "string" },
			session: { type: "string", multiple: true },
			"into-live": { type: "boolean", default: false },
			release: { type: "boolean", default: false },
			"release-only": { type: "string" },
			report: { type: "string" },
		},
	});
	const scope = scopeOf(values.uid, values.session);
	if (values["into-live"] && scope.kind === "all")
		throw new Error(
			"--into-live is for a partial restore (--uid or --session): a whole stack goes only into an empty one",
		);
	const endpoint = ownEngineEndpoint();
	const namespace = process.env.RIVET_NAMESPACE || "default";
	const adminToken = (process.env.RIVET_ADMIN_TOKEN ?? "").trim() || "default";
	const client = createClient<Registry>({ endpoint });
	const params = () => ({ params: { token: issueServiceToken(IMPORT_SUBJECT) } });
	const actors = client as unknown as Record<
		string,
		{ get(key: string[], options: object): Handle; getOrCreate(key: string[], options: object): Handle }
	>;
	/** A service token lasts a minute, and a big actor takes longer: each call gets a handle with a fresh one. */
	const handle = (type: string, key: string[]): Handle => ({
		internalImportRows: (...args) => actors[type]!.get(key, params()).internalImportRows(...args),
		internalImportPart: (...args) => actors[type]!.get(key, params()).internalImportPart(...args),
		internalImportFinish: (...args) => actors[type]!.get(key, params()).internalImportFinish(...args),
		internalImportStatus: () => actors[type]!.get(key, params()).internalImportStatus(),
		internalImportRelease: (...args) => actors[type]!.get(key, params()).internalImportRelease(...args),
	});

	async function* listActors(name: string, limit = 100): AsyncGenerator<string[]> {
		let cursor: string | undefined;
		for (;;) {
			const query = new URLSearchParams({ namespace, name, limit: String(limit), ...(cursor && { cursor }) });
			const response = await fetch(`${endpoint}/actors?${query}`, {
				headers: { authorization: `Bearer ${adminToken}` },
				signal: AbortSignal.timeout(30_000),
			});
			if (!response.ok) throw new Error(`the engine refused to list ${name}: HTTP ${response.status}`);
			const body = (await response.json()) as {
				actors?: { key: string; destroy_ts?: number | null }[];
				pagination?: { cursor?: string | null };
			};
			for (const actor of body.actors ?? []) if (!actor.destroy_ts) yield actorKey(actor.key);
			cursor = body.pagination?.cursor ?? undefined;
			if (!cursor || !body.actors?.length) return;
		}
	}

	/** The held actors a release goes through: all of them, or only the partial scope's (a live stack is not woken whole). */
	async function* heldActors(): AsyncGenerator<[string, string[]]> {
		// Children before the accounts, so an account's wake finds its sessions and items already released.
		const types = [...HELD_TYPES].sort((a, b) => Number(a === "user") - Number(b === "user"));
		if (scope.kind === "sessions") {
			for (const [uid, id] of scope.sessions) yield ["agentSession", [uid, id]];
			return;
		}
		for (const type of types) {
			if (scope.kind === "users" && !PER_USER.has(type)) continue;
			for await (const key of listActors(type)) if (scope.kind === "all" || scope.uids.has(key[0]!)) yield [type, key];
		}
	}

	/**
	 * Releases every actor held for the export: what no wake arms is armed, then each wakes in full once. A released
	 * session's summary then goes to its account's index, so the index shows the session as it is.
	 */
	async function releaseAll(exportId: string): Promise<NonNullable<ImportReport["released"]>> {
		const failed: { type: string; key: string[]; detail: string }[] = [];
		let released = 0;
		const waking: [string, string[]][] = [];
		for await (const [type, key] of heldActors())
			try {
				if ((await handle(type, key).internalImportRelease(exportId)).released) {
					released++;
					waking.push([type, key]);
				}
			} catch (error) {
				if (!isActorGone(error)) failed.push({ type, key, detail: errorText(error) });
			}
		// A status call starts each again: its wake, without the hold, is the deferred work.
		for (const [type, key] of waking)
			for (let attempt = 0; ; attempt++) {
				const status = await handle(type, key)
					.internalImportStatus()
					.catch(() => null);
				if (status && !status.awaitingWake && !status.held) break;
				if (attempt > 40) {
					failed.push({ type, key, detail: "did not start again after its release" });
					break;
				}
				await sleep(250);
			}
		for (const [type, key] of waking) {
			if (type !== "agentSession") continue;
			const call = { params: serviceParams() };
			try {
				const summary = await client.agentSession.get(key, call).internalSummary();
				await client.user.get([key[0]!], call).internalSessionChanged(summary);
			} catch (error) {
				failed.push({ type, key, detail: `its summary did not reach the account's index: ${errorText(error)}` });
			}
		}
		log(`released ${released} actors${failed.length ? `, ${failed.length} failed` : ""}`);
		return { released, failed };
	}

	try {
		if (values["release-only"] !== undefined) {
			if (!EXPORT_ID.test(values["release-only"])) throw new Error("--release-only takes an export id");
			const released = await releaseAll(values["release-only"]);
			process.stdout.write(`${JSON.stringify({ released })}\n`);
			return released.failed.length ? 1 : 0;
		}
		if (!values.tar === !values.from) throw new Error("Usage: import.ts --from DIR | --tar [options]");
		let root = values.from ?? "";
		let unpacked: string | null = null;
		if (values.tar) {
			unpacked = root = await mkdtemp(join(tmpdir(), "wlp-import-"));
			await untar(await stdin(), root);
		}
		try {
			const report = await importExport(root);
			if (values.report) await writeFile(values.report, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
			process.stdout.write(`${JSON.stringify(report)}\n`);
			log(report.pass ? `IMPORT PASS ${report.exportId}` : `IMPORT FAIL ${report.exportId}`);
			return report.pass ? 0 : 1;
		} finally {
			if (unpacked) await rm(unpacked, { recursive: true, force: true });
		}
	} finally {
		await client.dispose();
	}

	async function importExport(root: string): Promise<ImportReport> {
		const manifest = await readManifest(root);
		preflightManifest(manifest);
		await preflightTarget();
		const policy: ImportPolicy = {
			at: Date.now(),
			keepPairings: values["keep-pairings"]!,
			// Tokens issued since the export would otherwise come back with one account of a live stack.
			revokeApiTokens: scope.kind === "users",
		};
		const report: ImportReport = {
			exportId: manifest.exportId,
			startedAt: new Date(policy.at).toISOString(),
			scope: scope.kind === "all" ? scope : scope.kind === "users" ? { kind: "users", uids: [...scope.uids] } : scope,
			policy,
			actors: { imported: 0, mismatched: 0, failed: 0 },
			rows: 0,
			byType: {},
			problems: [],
			orphans: [],
			conflicts: [],
			pass: false,
		};
		const rank = (type: string) => (ORDER.includes(type) ? ORDER.indexOf(type) : ORDER.length);
		const groups = actorFiles(manifest)
			.map(group => ({ ...group, ...actorOfPath(group.base) }))
			.sort((a, b) => rank(a.type) - rank(b.type) || (a.base < b.base ? -1 : 1));
		const present = new Set(groups.map(group => `${group.type}/${group.key.join("/")}`));
		let type = "";
		for (const group of groups) {
			const plan = planFor(scope, group.type, group.key);
			if (plan === "skip") continue;
			let file: ActorFile;
			try {
				file = await readActor(root, manifest, group.parts);
			} catch (error) {
				report.actors.failed++;
				report.problems.push({ ...group, outcome: "failed", rows: 0, detail: errorText(error) });
				continue;
			}
			if (file.type !== type) {
				type = file.type;
				log(`${type}: importing`);
			}
			if (file.type === "user") {
				report.orphans.push(...orphanIndexRows(file.key[0]!, file.rows, present));
				file.rows = withoutOrphans(file.key[0]!, file.rows, present);
			}
			const result = await (plan === "merge"
				? mergeActor(manifest.exportId, file, policy, report)
				: importActor(manifest.exportId, file, policy)
			)
				.then(result =>
					result.outcome === "imported" && scope.kind === "sessions"
						? indexSession(root, manifest, file, policy, present).then(() => result)
						: result,
				)
				.catch(
					(error): ActorResult => ({
						type: file.type,
						key: file.key,
						outcome: "failed",
						rows: 0,
						detail: errorText(error),
					}),
				);
			const totals = (report.byType[file.type] ??= { actors: 0, rows: 0 });
			totals.actors++;
			totals.rows += result.rows;
			report.rows += result.rows;
			if (result.outcome === "imported") report.actors.imported++;
			else {
				if (result.outcome === "mismatch") report.actors.mismatched++;
				else report.actors.failed++;
				report.problems.push(result);
				log(`${file.type} ${file.key.join("/")}: ${result.outcome}: ${result.detail}`);
			}
		}
		if (scope.kind === "sessions")
			for (const [uid, id] of scope.sessions)
				if (!present.has(`agentSession/${uid}/${id}`)) {
					report.actors.failed++;
					report.problems.push({
						type: "agentSession",
						key: [uid, id],
						outcome: "failed",
						rows: 0,
						detail: "not in the export",
					});
				}
		report.pass = report.actors.failed === 0 && report.actors.mismatched === 0;
		if (report.pass && values.release) report.released = await releaseAll(manifest.exportId);
		if (report.released?.failed.length) report.pass = false;
		report.finishedAt = new Date().toISOString();
		return report;
	}

	function preflightManifest(manifest: Manifest) {
		if (manifest.complete === false && !values["allow-incomplete"])
			throw new ExportProblem("the export stopped before it was complete (pass --allow-incomplete to import it)");
		const ring = serverSealingKeyIds();
		const missing = (manifest.sealing?.keyIds ?? []).filter(id => !ring.has(id));
		if (missing.length)
			throw new ExportProblem(
				`the sealing ring lacks key ids ${missing.join(", ")} that sealed values in the export use; set WLP_SIGNIN_KEYS (or the key the source stack sealed with) before importing`,
			);
		for (const [type, totals] of Object.entries(manifest.actorTypes)) {
			const spec = EXPORT_SPECS[type];
			if (!spec) throw new ExportProblem(`the export holds actor type ${type}, which this platform has no spec for`);
			if (totals.exportVersion > spec.version)
				throw new ExportProblem(`${type} was exported by a newer spec (${totals.exportVersion} > ${spec.version})`);
		}
	}

	/**
	 * By default only into an empty stack: no actor of an exported type exists. `--resume` goes on with an import begun
	 * here; `--into-live` lets a partial restore into a live stack (support only), where it never overwrites an actor.
	 */
	async function preflightTarget() {
		if (values.resume || values["into-live"]) return;
		const types = Object.keys(registry.config.use).filter(
			t => EXPORT_SPECS[t] && exportedTables(EXPORT_SPECS[t]!).length,
		);
		for (const type of types)
			for await (const key of listActors(type, 1))
				throw new ExportProblem(
					`the target stack is not empty (it has ${type} ${key.join("/")}); import into an empty stack, pass --resume to finish an import begun here, or --into-live for a partial restore into a live stack`,
				);
	}

	/** Makes an actor of a type that is never held, if it is not there: its first call creates it. */
	async function created(type: string, key: string[], exportId: string) {
		await actors[type]!.getOrCreate(key, params()).internalImportRows(
			exportId,
			importedTables(EXPORT_SPECS[type]!)[0]!,
			[],
		);
	}

	/** Whether the target has the actor: absent, held for this import, or there on its own (live). */
	async function inTarget(type: string, key: string[], exportId: string): Promise<"absent" | "ours" | "live"> {
		try {
			if (!(HELD_TYPES as readonly string[]).includes(type)) {
				// A type with no hold has nothing to ask: any call answers whether it exists.
				await handle(type, key).internalImportRows(exportId, importedTables(EXPORT_SPECS[type]!)[0]!, []);
				return "live";
			}
			const status = await handle(type, key).internalImportStatus();
			return status.held?.exportId === exportId ? "ours" : "live";
		} catch (error) {
			if (isActorGone(error)) return "absent";
			throw error;
		}
	}

	function formedRows(file: ActorFile, policy: ImportPolicy, schema: Record<string, ColumnInfo[]>) {
		return (table: string) =>
			(file.rows[table] ?? [])
				.map(row => importRow(file.type, table, row, policy, schema[table] ?? []))
				.filter((row): row is ExportRow => row !== null);
	}

	async function importActor(exportId: string, file: ActorFile, policy: ImportPolicy): Promise<ActorResult> {
		const spec = EXPORT_SPECS[file.type]!;
		const schema = await migratedColumns(file.type);
		const formed = formedRows(file, policy, schema);
		// A partial restore never overwrites: what the target has on its own stays, and this actor is not restored.
		if (scope.kind !== "all" && (await inTarget(file.type, file.key, exportId)) === "live")
			throw new ExportProblem("exists in the target; a partial restore never overwrites an actor");
		if (scope.kind === "sessions" && (await inTarget("user", [file.key[0]!], exportId)) === "absent")
			throw new ExportProblem("its account is not in the target; restore the account first (--uid)");
		let actor: Handle;
		if ((RESTORED_KINDS as readonly string[]).includes(file.type)) {
			const kind = file.type as RestoredKind;
			const [singleton] = formed(SINGLETON[kind]);
			if (!singleton) throw new ExportProblem(`no ${SINGLETON[kind]} row`);
			actor = handle(kind, file.key);
			// An actor of this key still being destroyed (a session deleted a moment ago) makes the creation a duplicate
			// with nothing behind it: tried again once it is gone.
			let status: HoldStatus | null = null;
			for (let attempt = 0; !status; attempt++) {
				await createRestored(client, kind, file.key, exportId, singleton);
				status = await actor.internalImportStatus().catch((error: unknown) => {
					if (!isActorGone(error) || attempt >= 20) throw error;
					return null;
				});
				if (!status) await sleep(500);
			}
			if (status.held?.exportId !== exportId)
				throw new ExportProblem(
					status.held ? `held for import ${status.held.exportId}` : "exists and is not held for this import",
				);
		} else if ((HELD_TYPES as readonly string[]).includes(file.type)) {
			await createHeld(client, file.type, file.key, exportId);
			actor = handle(file.type, file.key);
		} else {
			await created(file.type, file.key, exportId);
			actor = handle(file.type, file.key);
		}
		const want: Record<string, { count: number; sha256: string }> = {};
		let rows = 0;
		for (const table of importedTables(spec)) {
			if (!(table in file.tables)) continue;
			const written = formed(table);
			want[table] = expected(written, schema[table] ?? []);
			rows += written.length;
			await writeRows(actor, exportId, table, written);
		}
		const got = await actor.internalImportFinish(exportId);
		const differ = Object.entries(want)
			.filter(([table, w]) => got.counts[table] !== w.count || got.sha256[table] !== w.sha256)
			.map(([table, w]) => `${table} (${got.counts[table] ?? 0} rows read back, ${w.count} written)`);
		return differ.length
			? { type: file.type, key: file.key, outcome: "mismatch", rows, detail: differ.join("; ") }
			: { type: file.type, key: file.key, outcome: "imported", rows };
	}

	/**
	 * A shared directory in a partial restore: only the rows that name the restored users, added by key. A row whose key
	 * the target has already keeps the target's value and is reported as a conflict. Never held: it may be live.
	 */
	async function mergeActor(
		exportId: string,
		file: ActorFile,
		policy: ImportPolicy,
		report: ImportReport,
	): Promise<ActorResult> {
		if (scope.kind !== "users") throw new Error("only a users restore merges directories");
		const spec = EXPORT_SPECS[file.type]!;
		const formed = formedRows(file, policy, await migratedColumns(file.type));
		const tables = importedTables(spec)
			.filter(table => table in file.tables)
			.map(table => ({ table, rows: mergedRows(file.type, table, formed(table), scope.uids, file.rows) }))
			.filter(({ rows }) => rows.length);
		if (!tables.length) return { type: file.type, key: file.key, outcome: "imported", rows: 0 };
		await created(file.type, file.key, exportId);
		const actor = handle(file.type, file.key);
		let rows = 0;
		for (const { table, rows: merged } of tables) {
			const { skipped } = await writeRows(actor, exportId, table, merged);
			rows += merged.length - skipped;
			if (skipped)
				report.conflicts.push({
					type: file.type,
					key: file.key,
					table,
					rows: skipped,
					detail: "the target has rows of these keys already; its rows were kept",
				});
		}
		return { type: file.type, key: file.key, outcome: "imported", rows };
	}

	/** A session restored on its own: its row in the account's index and its per-session rows, into the account. */
	async function indexSession(
		root: string,
		manifest: Manifest,
		file: ActorFile,
		policy: ImportPolicy,
		present: ReadonlySet<string>,
	) {
		const [uid, id] = file.key as [string, string];
		const userGroup = actorFiles(manifest).find(group => group.base === actorPath("user", [uid]));
		if (!userGroup || !present.has(`user/${uid}`)) throw new ExportProblem("the export has no account row for it");
		const userFile = await readActor(root, manifest, userGroup.parts);
		const formed = formedRows(userFile, policy, await migratedColumns("user"));
		const [row] = formed("sessions").filter(r => r.id === id);
		if (!row) throw new ExportProblem("the account's index in the export does not name it");
		// Only this session's rows: one call, which must fit under the incoming limit as every import call does.
		const ofSession = (table: string) => formed(table).filter(r => r.session_id === id);
		// An older export's per-session secret grants are left behind: saved secrets reach every agent without one.
		const perSession = { receipts: ofSession("requested_secret_receipt") };
		if (wireBytes([manifest.exportId, row, perSession]) > CALL_BYTES)
			throw new ExportProblem(
				`its index row and secret receipts take more than one import call (${CALL_BYTES} bytes); restore its account (--uid) instead`,
			);
		// Already in the index: an earlier run of this import put it there (the session itself was absent or ours).
		await (
			actors.user!.get([uid], params()) as unknown as {
				internalImportSession(
					exportId: string,
					row: ExportRow,
					perSession: { receipts: ExportRow[] },
				): Promise<unknown>;
			}
		)
			.internalImportSession(manifest.exportId, row, perSession)
			.catch((error: { code?: string }) => {
				if (error?.code !== "import_conflict") throw error;
			});
	}
}

function scopeOf(uid: string | undefined, sessions: string[] | undefined): Scope {
	if (uid !== undefined && sessions?.length) throw new Error("choose --uid or --session, not both");
	const userId = /^[A-Za-z0-9_-]{1,64}$/;
	if (uid !== undefined) {
		const uids = uid.split(",").filter(Boolean);
		if (!uids.length || !uids.every(u => userId.test(u))) throw new Error("--uid takes user ids, comma-separated");
		return { kind: "users", uids: new Set(uids) };
	}
	if (sessions?.length) {
		const pairs = sessions.map(session => session.split("/"));
		if (!pairs.every(pair => pair.length === 2 && pair.every(part => userId.test(part))))
			throw new Error("--session takes uid/sessionId");
		return { kind: "sessions", sessions: pairs as [string, string][] };
	}
	return { kind: "all" };
}
