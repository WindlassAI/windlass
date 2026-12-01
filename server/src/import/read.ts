/**
 * Reads an export as src/export.ts wrote it (export/run.ts): the manifest, then one actor at a time from its
 * JSON-lines file (or its parts, `<base>.000.jsonl`, `.001` ...). Every file is checked against the manifest's hash,
 * and every table against its file's `end` line, before anything of that actor is written.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { ExportRow } from "../export/actor-tables.js";
import { FORMAT, FORMAT_VERSION } from "../export/run.js";

export type Manifest = {
	format: string;
	formatVersion: number;
	exportId: string;
	complete?: boolean;
	scope?: { kind: string; uids?: string[] };
	actorTypes: Record<string, { exportVersion: number; instances: number; rows: number; bytes: number }>;
	files: Record<string, { sha256: string; bytes: number }>;
	sealing: { keyIds: string[] };
	errors?: number;
};

export type ActorFile = {
	type: string;
	key: string[];
	version: number;
	/** Columns per table as the source's SQLite had them. */
	tables: Record<string, [string, string][]>;
	rows: Record<string, ExportRow[]>;
	counts: Record<string, number>;
	sha256: Record<string, string>;
};

export class ExportProblem extends Error {}

export async function readManifest(root: string): Promise<Manifest> {
	const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8")) as Manifest;
	if (manifest.format !== FORMAT || manifest.formatVersion !== FORMAT_VERSION)
		throw new ExportProblem(`not a ${FORMAT} version ${FORMAT_VERSION}: ${manifest.format} ${manifest.formatVersion}`);
	if (typeof manifest.exportId !== "string") throw new ExportProblem("the manifest names no export id");
	return manifest;
}

/** The actor files of the manifest, grouped: each base with its parts in order. */
export function actorFiles(manifest: Manifest): { base: string; parts: string[] }[] {
	const groups = new Map<string, string[]>();
	for (const path of Object.keys(manifest.files).sort()) {
		if (!path.startsWith("actors/")) continue;
		const base = path.replace(/(\.\d{3})?\.jsonl$/, "");
		const parts = groups.get(base) ?? [];
		parts.push(path);
		groups.set(base, parts);
	}
	return [...groups].map(([base, parts]) => ({ base, parts }));
}

/** Reads one actor's file whole, checking the file hashes and each table's count and hash against its end line. */
export async function readActor(root: string, manifest: Manifest, parts: string[]): Promise<ActorFile> {
	const lines: string[] = [];
	for (const part of parts) {
		const data = await readFile(join(root, part));
		const want = manifest.files[part]?.sha256;
		if (createHash("sha256").update(data).digest("hex") !== want)
			throw new ExportProblem(`${part} does not match the manifest's hash`);
		lines.push(...data.toString("utf8").split("\n").filter(Boolean));
	}
	const header = JSON.parse(lines[0] ?? "null") as {
		t: string;
		type: string;
		key: string[];
		schema: { version: number; tables: Record<string, [string, string][]> };
	} | null;
	const end = JSON.parse(lines.at(-1) ?? "null") as {
		t: string;
		counts: Record<string, number>;
		sha256: Record<string, string>;
	} | null;
	if (header?.t !== "actor" || end?.t !== "end") throw new ExportProblem(`${parts[0]} is not a whole actor file`);
	const rows: Record<string, ExportRow[]> = {};
	const hashes = new Map<string, ReturnType<typeof createHash>>();
	for (const line of lines.slice(1, -1)) {
		const entry = JSON.parse(line) as { t: string; table: string; row: ExportRow };
		if (entry.t !== "row") throw new ExportProblem(`${parts[0]}: an unexpected line`);
		(rows[entry.table] ??= []).push(entry.row);
		if (!hashes.has(entry.table)) hashes.set(entry.table, createHash("sha256"));
		hashes.get(entry.table)!.update(`${JSON.stringify(entry.row)}\n`);
	}
	for (const [table, count] of Object.entries(end.counts)) {
		const got = rows[table]?.length ?? 0;
		const hash = hashes.get(table)?.digest("hex") ?? createHash("sha256").digest("hex");
		if (got !== count || hash !== end.sha256[table])
			throw new ExportProblem(`${parts[0]}: ${table} does not match its end line (${got} rows, ${count} counted)`);
	}
	return {
		type: header.type,
		key: header.key,
		version: header.schema.version,
		tables: header.schema.tables,
		rows,
		counts: end.counts,
		sha256: end.sha256,
	};
}

/**
 * Unpacks a tar stream (as src/export.ts --tar writes it: ustar, with PAX `path` records for long names) into `root`.
 * Only regular files with export paths are written; anything else in the stream is refused.
 */
export async function untar(data: Buffer, root: string): Promise<void> {
	const top = resolve(root);
	let at = 0;
	let longName: string | null = null;
	const field = (block: Buffer, offset: number, length: number) =>
		block
			.subarray(offset, offset + length)
			.toString("utf8")
			.replace(/\0.*$/s, "");
	while (at + 512 <= data.length) {
		const block = data.subarray(at, at + 512);
		if (block.every(byte => byte === 0)) break;
		const size = Number.parseInt(field(block, 124, 12).trim() || "0", 8);
		const type = field(block, 156, 1) || "0";
		const body = data.subarray(at + 512, at + 512 + size);
		at += 512 + Math.ceil(size / 512) * 512;
		if (type === "x") {
			const match = /\d+ path=([^\n]*)\n/.exec(body.toString("utf8"));
			longName = match ? match[1]! : null;
			continue;
		}
		if (type !== "0") throw new ExportProblem(`the archive holds an entry of type ${type}`);
		const name = longName ?? field(block, 0, 100);
		longName = null;
		if (!/^[A-Za-z0-9._%~-]+(\/[A-Za-z0-9._%~-]+)*$/.test(name) || name.split("/").some(part => /^\.+$/.test(part)))
			throw new ExportProblem(`the archive holds a path that is not an export's: ${name}`);
		const target = resolve(top, name);
		if (relative(top, target).startsWith("..") || !target.startsWith(top + sep))
			throw new ExportProblem(`the archive holds a path outside the export: ${name}`);
		await mkdir(dirname(target), { recursive: true });
		await writeFile(target, body, { mode: 0o600 });
	}
}

/** Every file under a directory, relative, with `/` separators. */
export async function listFiles(root: string): Promise<string[]> {
	const entries = await readdir(root, { recursive: true, withFileTypes: true });
	return entries
		.filter(entry => entry.isFile())
		.map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"));
}
