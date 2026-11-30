/**
 * One export run: each actor's tables into its own JSON-lines file, and what the manifest says about all of them
 * (counts, hashes, the sealing key ids a restore needs, the bucket objects rows point at, index rows with no actor).
 * The run reads actors through `ExportHandle`s; src/export.ts gives it handles that call the actors' export actions.
 */
import { createHash } from "node:crypto";
import type { ExportCursor, ExportPage, ExportRow, ExportSchema, PageOptions } from "./actor-tables.js";
import { sealedKeyId } from "./actor-tables.js";
import { EXPORT_SPECS } from "./specs/index.js";
import { REMOVED_MACHINE_KEEP_MS } from "../contract.js";
import { type ExportWriter, PartedFile, type WrittenFile } from "./writer.js";

export const FORMAT = "windlass-export";
export const FORMAT_VERSION = 1;

export interface ExportHandle {
	schema(): Promise<ExportSchema>;
	page(table: string, after: ExportCursor | null, options: PageOptions): Promise<ExportPage>;
}

export type RunOptions = {
	/** Rows and bytes per page asked of an actor. */
	page: { rows: number; bytes: number };
	/** Waited between two pages of one actor, so a big actor does not hold the host. */
	pauseMs: number;
	/** Where an actor's file is split. */
	partBytes?: number;
	/** WLP_BUCKET_PREFIX as the server has it, for the keys of session backups. */
	bucketPrefix: string;
};

export type BucketObject = { key: string; size: number | null; sha256: string | null; type: string; actor: string[] };
export type ExportProblem = { kind: string; type?: string; key?: string[]; detail: string };
type TypeTotals = { exportVersion: number; instances: number; rows: number; bytes: number };

/** A key part as a path segment: nothing but letters, digits and `%XX`, `-`, `_`, `.`, `~`; never `.` or `..`. */
export function pathPart(part: string): string {
	const encoded = encodeURIComponent(part).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
	return /^\.*$/.test(encoded) ? encoded.replaceAll(".", "%2E") || "%00" : encoded;
}

export const actorPath = (type: string, key: string[]) => `actors/${type}/${key.map(pathPart).join("/")}`;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export class ExportRun {
	readonly files: Record<string, WrittenFile> = {};
	readonly types: Record<string, TypeTotals> = {};
	readonly problems: ExportProblem[] = [];
	readonly bucket: BucketObject[] = [];
	private readonly keyIds = new Map<string, number>();
	private readonly sealedColumns: Record<string, number> = {};
	/** What each user's index rows name, to compare with the actors the engine listed. */
	private readonly indexed = {
		agentSession: new Set<string>(),
		workItem: new Set<string>(),
		machine: new Set<string>(),
	};
	/** Removed machines whose actor is kept a while for its runner (`REMOVED_MACHINE_KEEP_MS`): no index row names them. */
	private readonly removedMachines = new Set<string>();
	private readonly listed = {
		agentSession: new Set<string>(),
		workItem: new Set<string>(),
		machine: new Set<string>(),
	};

	constructor(
		private readonly writer: ExportWriter,
		private readonly options: RunOptions,
	) {}

	listedActor(type: string, key: string[]) {
		if (type in this.listed) this.listed[type as keyof typeof this.listed].add(key.join("/"));
	}

	problem(problem: ExportProblem) {
		this.problems.push(problem);
	}

	/** Reads one actor whole and writes its file. Throws when the actor could not be read; nothing of it is counted. */
	async exportActor(type: string, key: string[], handle: ExportHandle): Promise<void> {
		const spec = EXPORT_SPECS[type];
		if (!spec) throw new Error(`no export spec for ${type}`);
		const schema = await handle.schema();
		if (schema.type !== type || schema.version !== spec.version)
			throw new Error(
				`${type} answered for ${schema.type} version ${schema.version}, expected version ${spec.version}`,
			);
		const file = new PartedFile(this.writer, actorPath(type, key), this.options.partBytes);
		await file.line({
			t: "actor",
			type,
			key,
			schema: {
				version: schema.version,
				tables: Object.fromEntries(schema.tables.map(table => [table.name, table.columns])),
				keys: Object.fromEntries(schema.tables.map(table => [table.name, table.pk])),
				bounds: schema.bounds,
			},
			exportedAt: Date.now(),
		});
		const counts: Record<string, number> = {};
		const sha256: Record<string, string> = {};
		const seen = { keyIds: new Map<string, number>(), columns: {} as Record<string, number> };
		const bucket: BucketObject[] = [];
		const indexed: [keyof typeof this.indexed, string][] = [];
		let removedMachine = false;
		for (const table of [...schema.tables].sort((a, b) => (a.name < b.name ? -1 : 1))) {
			const hash = createHash("sha256");
			let count = 0;
			const rule = spec.tables[table.name]!;
			const emit = async (row: ExportRow) => {
				await file.line({ t: "row", table: table.name, row });
				hash.update(`${JSON.stringify(row)}\n`);
				count++;
				for (const column of rule.sealed ?? []) {
					const id = sealedKeyId(row[column] ?? null);
					if (!id) continue;
					seen.keyIds.set(id, (seen.keyIds.get(id) ?? 0) + 1);
					const name = `${type}.${table.name}.${column}`;
					seen.columns[name] = (seen.columns[name] ?? 0) + 1;
				}
				bucket.push(...this.objectsOf(type, key, table.name, row));
				if (type === "user") indexed.push(...indexRows(key[0]!, table.name, row));
				// A day's slack for the destroy alarm; an older tombstone missed it and is an orphan.
				if (
					type === "machine" &&
					table.name === "machine" &&
					typeof row.removed_at === "number" &&
					row.removed_at > Date.now() - REMOVED_MACHINE_KEEP_MS - 86_400_000
				)
					removedMachine = true;
			};
			const snapshot = schema.snapshot[table.name];
			if (snapshot) for (const row of snapshot) await emit(row);
			else {
				let after: ExportCursor | null = null;
				do {
					const page: ExportPage = await handle.page(table.name, after, {
						...this.options.page,
						...(table.name in schema.bounds && { upTo: schema.bounds[table.name] }),
					});
					for (const row of page.rows) await emit(row);
					after = page.next;
					if (after && this.options.pauseMs > 0) await sleep(this.options.pauseMs);
				} while (after);
				// Rows written or removed between the count and the pages; an append-only table is read to its bound.
				if (!(table.name in schema.bounds) && count !== table.rows)
					this.problem({
						kind: "changed-during-read",
						type,
						key,
						detail: `${table.name}: ${table.rows} rows when the export began, ${count} read`,
					});
			}
			counts[table.name] = count;
			sha256[table.name] = hash.digest("hex");
		}
		await file.line({ t: "end", counts, sha256 });
		await file.close();
		// Counted only once the actor's file is whole.
		Object.assign(this.files, file.files);
		const totals = (this.types[type] ??= { exportVersion: spec.version, instances: 0, rows: 0, bytes: 0 });
		totals.instances++;
		totals.rows += Object.values(counts).reduce((a, b) => a + b, 0);
		totals.bytes += file.bytes;
		for (const [id, n] of seen.keyIds) this.keyIds.set(id, (this.keyIds.get(id) ?? 0) + n);
		for (const [name, n] of Object.entries(seen.columns))
			this.sealedColumns[name] = (this.sealedColumns[name] ?? 0) + n;
		this.bucket.push(...bucket);
		for (const [kind, id] of indexed) this.indexed[kind].add(id);
		if (removedMachine) this.removedMachines.add(key.join("/"));
	}

	/** The bucket objects a row points at: a session's backup, an item's screenshot. */
	private objectsOf(type: string, key: string[], table: string, row: ExportRow): BucketObject[] {
		if (type === "agentSession" && table === "meta" && typeof row.data === "string") {
			let backup: { size?: unknown; sha256?: unknown } | null | undefined;
			try {
				backup = (JSON.parse(row.data) as { backup?: typeof backup }).backup;
			} catch {
				return [];
			}
			if (!backup) return [];
			return [
				{
					key: `${this.options.bucketPrefix}sessions/${key[0]}/${key[1]}.tgz`,
					size: typeof backup.size === "number" ? backup.size : null,
					sha256: typeof backup.sha256 === "string" ? backup.sha256 : null,
					type,
					actor: key,
				},
			];
		}
		if (type === "user" && table === "attachments" && typeof row.key === "string")
			return [
				{
					key: row.key,
					size: typeof row.bytes === "number" ? row.bytes : null,
					sha256: typeof row.sha256 === "string" ? row.sha256 : null,
					type,
					actor: key,
				},
			];
		return [];
	}

	/**
	 * Index rows of exported users with no actor listed, and listed actors of exported users with no index row. Only
	 * meaningful when every user and every child type was read whole: pass the types that were.
	 */
	orphans(complete: ReadonlySet<string>, users: ReadonlySet<string>) {
		if (!complete.has("user")) return;
		for (const kind of ["agentSession", "workItem", "machine"] as const) {
			if (!complete.has(kind)) continue;
			for (const id of this.indexed[kind])
				if (!this.listed[kind].has(id))
					this.problem({ kind: "orphan-index", type: kind, key: id.split("/"), detail: "an index row names no actor" });
			for (const id of this.listed[kind])
				if (users.has(id.split("/")[0]!) && !this.indexed[kind].has(id) && !this.removedMachines.has(id))
					this.problem({
						kind: "orphan-actor",
						type: kind,
						key: id.split("/"),
						detail: "no index row names this actor (or it was created during the export)",
					});
		}
	}

	manifest(extra: Record<string, unknown>) {
		return {
			format: FORMAT,
			formatVersion: FORMAT_VERSION,
			...extra,
			actorTypes: this.types,
			files: this.files,
			sealing: {
				keyIds: [...this.keyIds.keys()].sort(),
				byKeyId: Object.fromEntries([...this.keyIds].sort()),
				byColumn: this.sealedColumns,
			},
			bucket: { objects: this.bucket.length, listing: "bucket.jsonl", copied: false },
			consistency: "per-actor",
			errors: this.problems.length,
		};
	}
}

function indexRows(uid: string, table: string, row: ExportRow): ["agentSession" | "workItem" | "machine", string][] {
	if (typeof row.id !== "string") return [];
	if (table === "sessions") return [["agentSession", `${uid}/${row.id}`]];
	if (table === "items") return [["workItem", `${uid}/${row.id}`]];
	if (table === "machines") return [["machine", `${uid}/${row.id}`]];
	return [];
}

/** The engine's own form of a key (RivetKit's serializeActorKey): parts joined by "/", "\" escapes, "\0" an empty part. */
export function actorKey(serialized: string): string[] {
	if (serialized === "/") return [];
	const parts: string[] = [];
	let current = "",
		escaping = false,
		empty = false;
	for (const char of serialized) {
		if (escaping) {
			if (char === "0") empty = true;
			else current += char;
			escaping = false;
		} else if (char === "\\") escaping = true;
		else if (char === "/") {
			parts.push(empty ? "" : current);
			current = "";
			empty = false;
		} else current += char;
	}
	if (escaping) parts.push(`${current}\\`);
	else if (empty) parts.push("");
	else if (current !== "" || parts.length > 0) parts.push(current);
	return parts;
}
