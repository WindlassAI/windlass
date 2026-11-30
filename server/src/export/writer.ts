/**
 * Where an export's files go: a directory, or a tar stream (to stdout, so `docker exec` hands the export to the
 * host without a mount or a copy inside the container). Every file is hashed as it is written, for the manifest.
 */
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Where a tar stream goes: anything with a callback `write`, such as stdout's. */
export type Sink = { write(chunk: Buffer, done: (error?: Error | null) => void): unknown };

export type WrittenFile = { sha256: string; bytes: number };

export interface ExportWriter {
	/** Writes one file whole. `path` is relative, with `/` separators. */
	file(path: string, data: Buffer): Promise<WrittenFile>;
	close(): Promise<void>;
}

const written = (data: Buffer): WrittenFile => ({
	sha256: createHash("sha256").update(data).digest("hex"),
	bytes: data.length,
});

function checkPath(path: string) {
	if (!/^[A-Za-z0-9._%~-]+(\/[A-Za-z0-9._%~-]+)*$/.test(path) || path.split("/").some(part => /^\.+$/.test(part)))
		throw new Error(`not an export path: ${path}`);
}

export function directoryWriter(root: string): ExportWriter {
	return {
		async file(path, data) {
			checkPath(path);
			const target = join(root, path);
			await mkdir(dirname(target), { recursive: true });
			await writeFile(target, data, { mode: 0o600 });
			return written(data);
		},
		async close() {},
	};
}

const BLOCK = 512;

function header(name: string, size: number, type: "0" | "x", mtime: number): Buffer {
	const block = Buffer.alloc(BLOCK);
	const field = (value: string, offset: number, length: number) => block.write(value, offset, length, "utf8");
	const octal = (value: number, offset: number, length: number) =>
		field(value.toString(8).padStart(length - 1, "0"), offset, length - 1);
	field(name, 0, 100);
	octal(0o600, 100, 8);
	octal(0, 108, 8);
	octal(0, 116, 8);
	octal(size, 124, 12);
	octal(mtime, 136, 12);
	block.fill(" ", 148, 156);
	field(type, 156, 1);
	field("ustar\0", 257, 6);
	field("00", 263, 2);
	let sum = 0;
	for (const byte of block) sum += byte;
	field(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
	return block;
}

/** A PAX record: "<length> path=<value>\n", where the length counts itself. */
function paxRecord(key: string, value: string) {
	const body = ` ${key}=${value}\n`;
	let length = Buffer.byteLength(body);
	while (String(length).length + Buffer.byteLength(body) !== length)
		length = String(length).length + Buffer.byteLength(body);
	return Buffer.from(`${length}${body}`);
}

/** A POSIX tar stream of regular files; a name longer than ustar allows gets a PAX header. */
export function tarWriter(out: Sink, now = Date.now()): ExportWriter {
	const mtime = Math.floor(now / 1000);
	const write = (chunk: Buffer) =>
		new Promise<void>((resolve, reject) => {
			out.write(chunk, error => (error ? reject(error) : resolve()));
		});
	const padded = async (data: Buffer) => {
		await write(data);
		const rest = data.length % BLOCK;
		if (rest) await write(Buffer.alloc(BLOCK - rest));
	};
	return {
		async file(path, data) {
			checkPath(path);
			if (Buffer.byteLength(path) > 100) {
				const pax = paxRecord("path", path);
				await write(header(`PaxHeaders/${path.slice(-80)}`, pax.length, "x", mtime));
				await padded(pax);
			}
			await write(header(path.slice(0, 100), data.length, "0", mtime));
			await padded(data);
			return written(data);
		},
		async close() {
			await write(Buffer.alloc(BLOCK * 2));
		},
	};
}

/** Splits one actor's lines into files of at most `limit` bytes: `<base>.jsonl`, or `<base>.000.jsonl`, `.001` ... */
export class PartedFile {
	private chunks: Buffer[] = [];
	private size = 0;
	private part = 0;
	readonly files: Record<string, WrittenFile> = {};

	constructor(
		private readonly writer: ExportWriter,
		private readonly base: string,
		private readonly limit = 64 * 1024 * 1024,
	) {}

	async line(value: unknown) {
		const data = Buffer.from(`${JSON.stringify(value)}\n`);
		if (this.size > 0 && this.size + data.length > this.limit) await this.flush(true);
		this.chunks.push(data);
		this.size += data.length;
	}

	private async flush(more: boolean) {
		const name =
			more || this.part > 0 ? `${this.base}.${String(this.part).padStart(3, "0")}.jsonl` : `${this.base}.jsonl`;
		this.files[name] = await this.writer.file(name, Buffer.concat(this.chunks));
		this.chunks = [];
		this.size = 0;
		this.part++;
	}

	async close() {
		if (this.size > 0 || this.part === 0) await this.flush(false);
	}

	get bytes() {
		return Object.values(this.files).reduce((total, file) => total + file.bytes, 0) + this.size;
	}
}
