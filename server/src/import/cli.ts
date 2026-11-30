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
import { actorKey } from "../export/run.js";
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
	policy: ImportPolicy;
	actors: { imported: number; mismatched: number; failed: number };
	rows: number;
	byType: Record<string, { actors: number; rows: number }>;
	problems: ActorResult[];
	orphans: { type: string; key: string[]; detail: string }[];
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

/** Index rows of imported users whose actor is not in the export: reported, as the export reports them. */
export function orphanIndexRows(files: { type: string; key: string[]; rows: Record<string, ExportRow[]> }[]) {
	const present = new Set(files.map(file => `${file.type}/${file.key.join("/")}`));
	const orphans: ImportReport["orphans"] = [];
	for (const file of files) {
		if (file.type !== "user") continue;
		for (const [table, type] of [
			["sessions", "agentSession"],
			["items", "workItem"],
			["machines", "machine"],
		] as const)
			for (const row of file.rows[table] ?? [])
				if (typeof row.id === "string" && !present.has(`${type}/${file.key[0]}/${row.id}`))
					orphans.push({ type, key: [file.key[0]!, row.id], detail: `user.${table} names an actor the export lacks` });
	}
	return orphans;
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
			release: { type: "boolean", default: false },
			"release-only": { type: "string" },
			report: { type: "string" },
		},
	});
	const endpoint = ownEngineEndpoint();
	const namespace = process.env.RIVET_NAMESPACE || "default";
	const adminToken = (process.env.RIVET_ADMIN_TOKEN ?? "").trim() || "default";
	const client = createClient<Registry>({ endpoint });
	const params = () => ({ params: { token: issueServiceToken(IMPORT_SUBJECT) } });
	const handle = (type: string, key: string[]) =>
		(client as unknown as Record<string, { get(key: string[], options: object): Handle }>)[type]!.get(key, params());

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

	/** Releases every actor held for the export: what no wake arms is armed, then each wakes in full once. */
	async function releaseAll(exportId: string): Promise<NonNullable<ImportReport["released"]>> {
		const failed: { type: string; key: string[]; detail: string }[] = [];
		let released = 0;
		const waking: [string, string[]][] = [];
		// Children before the accounts, so an account's wake finds its sessions and items already released.
		const types = [...HELD_TYPES].sort((a, b) => Number(a === "user") - Number(b === "user"));
		for (const type of types)
			for await (const key of listActors(type))
				try {
					if ((await handle(type, key).internalImportRelease(exportId)).released) {
						released++;
						waking.push([type, key]);
					}
				} catch (error) {
					failed.push({ type, key, detail: errorText(error) });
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
		const policy: ImportPolicy = { at: Date.now(), keepPairings: values["keep-pairings"]!, revokeApiTokens: false };
		const report: ImportReport = {
			exportId: manifest.exportId,
			startedAt: new Date(policy.at).toISOString(),
			policy,
			actors: { imported: 0, mismatched: 0, failed: 0 },
			rows: 0,
			byType: {},
			problems: [],
			orphans: [],
			pass: false,
		};
		const rank = (type: string) => (ORDER.includes(type) ? ORDER.indexOf(type) : ORDER.length);
		const groups = actorFiles(manifest).sort((a, b) => {
			const ta = a.base.split("/")[1]!;
			const tb = b.base.split("/")[1]!;
			return rank(ta) - rank(tb) || (a.base < b.base ? -1 : 1);
		});
		const index: { type: string; key: string[]; rows: Record<string, ExportRow[]> }[] = [];
		let type = "";
		for (const { parts } of groups) {
			let file: ActorFile;
			try {
				file = await readActor(root, manifest, parts);
			} catch (error) {
				report.actors.failed++;
				report.problems.push({ type: "?", key: [parts[0]!], outcome: "failed", rows: 0, detail: errorText(error) });
				continue;
			}
			if (file.type !== type) {
				type = file.type;
				log(`${type}: importing`);
			}
			index.push({
				type: file.type,
				key: file.key,
				rows: file.type === "user" ? pick(file.rows) : {},
			});
			const result = await importActor(manifest.exportId, file, policy).catch(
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
		report.orphans = orphanIndexRows(index);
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

	/** By default only into an empty stack: no actor of an exported type exists. `--resume` goes on with one begun. */
	async function preflightTarget() {
		if (values.resume) return;
		const types = Object.keys(registry.config.use).filter(
			t => EXPORT_SPECS[t] && exportedTables(EXPORT_SPECS[t]!).length,
		);
		for (const type of types)
			for await (const key of listActors(type, 1))
				throw new ExportProblem(
					`the target stack is not empty (it has ${type} ${key.join("/")}); import into an empty stack, or pass --resume to finish an import begun here`,
				);
	}

	async function importActor(exportId: string, file: ActorFile, policy: ImportPolicy): Promise<ActorResult> {
		const spec = EXPORT_SPECS[file.type]!;
		const schema = await migratedColumns(file.type);
		const formed = (table: string) =>
			(file.rows[table] ?? [])
				.map(row => importRow(file.type, table, row, policy, schema[table] ?? []))
				.filter((row): row is ExportRow => row !== null);
		let actor: Handle;
		if ((RESTORED_KINDS as readonly string[]).includes(file.type)) {
			const kind = file.type as RestoredKind;
			const [singleton] = formed(SINGLETON[kind]);
			if (!singleton) throw new ExportProblem(`no ${SINGLETON[kind]} row`);
			await createRestored(client, kind, file.key, exportId, singleton);
			actor = handle(kind, file.key);
			const status = await actor.internalImportStatus();
			if (status.held?.exportId !== exportId)
				throw new ExportProblem(
					status.held ? `held for import ${status.held.exportId}` : "exists and is not held for this import",
				);
		} else if ((HELD_TYPES as readonly string[]).includes(file.type))
			actor = (await createHeld(client, file.type, file.key, exportId)) as Handle;
		else
			actor = (client as unknown as Record<string, { getOrCreate(key: string[], options: object): Handle }>)[
				file.type
			]!.getOrCreate(file.key, params());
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
}

function pick(rows: Record<string, ExportRow[]>) {
	return { sessions: rows.sessions ?? [], items: rows.items ?? [], machines: rows.machines ?? [] };
}
