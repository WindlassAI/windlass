/**
 * What fits in one import call. RivetKit refuses an action whose request is larger than the registry's
 * `maxIncomingMessageSize` (registry.ts; the native core answers "Incoming message too long"), and an import call is an
 * action like any other. The client sends an action's arguments as CBOR in a BARE envelope, so a call's size is bounded
 * here from above (`wireBytes`) and every import call is kept under a share of that limit (`callBudget`).
 *
 * A row larger than a call (a session's timeline item can be hundreds of KB) is sent as parts (`rowParts`): its JSON
 * cut into pieces that each fit, which the actor joins and writes whole, in one transaction, once the last one is in
 * (`importPart`, actor-rows.ts). The limit stays as it is for every other action.
 */
import type { ExportRow } from "../export/actor-tables.js";

/** The import's own share of a call left for the other arguments (export id, table name, part header) and framing. */
const FRAME_BYTES = 4 * 1024;

/**
 * An upper bound of a value's size as CBOR: every string its UTF-8 bytes plus the longest header, every number as a
 * float64, every map and array with the longest header. RivetKit's encoder never writes more than this.
 */
export function wireBytes(value: unknown): number {
	if (value === null || value === undefined || typeof value === "boolean") return 1;
	if (typeof value === "number" || typeof value === "bigint") return 9;
	if (typeof value === "string") return 9 + Buffer.byteLength(value);
	if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + wireBytes(item), 9);
	if (typeof value === "object")
		return Object.entries(value).reduce((sum, [key, item]) => sum + wireBytes(key) + wireBytes(item), 9);
	return 9 + Buffer.byteLength(String(value));
}

/** The bytes an import call's rows (or a part's data) may take: seven eighths of the limit, less the frame. */
export function callBudget(maxIncomingMessageSize: number): number {
	const budget = Math.floor((maxIncomingMessageSize * 7) / 8) - FRAME_BYTES;
	if (budget < 16 * 1024) throw new Error(`maxIncomingMessageSize ${maxIncomingMessageSize} is too small to import`);
	return budget;
}

/**
 * Pages of at most `maxRows` rows and `budget` bytes (`wireBytes`). A row larger than the budget is a page of its own,
 * which the caller sends as parts (`rowParts`).
 */
export function pageRows(rows: readonly ExportRow[], budget: number, maxRows: number): ExportRow[][] {
	const out: ExportRow[][] = [];
	let page: ExportRow[] = [];
	let bytes = 9;
	for (const row of rows) {
		const size = wireBytes(row);
		if (page.length && (page.length >= maxRows || bytes + size > budget)) {
			out.push(page);
			page = [];
			bytes = 9;
		}
		page.push(row);
		bytes += size;
	}
	if (page.length) out.push(page);
	return out;
}

/** One piece of a row too large for one call: `count` pieces with the same `id`, sent in order. */
export type ImportPart = { id: string; index: number; count: number; data: string };

export const PART_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A row's JSON cut into pieces of at most `budget` bytes each: a UTF-16 unit is at most three bytes of UTF-8, and no
 * piece ends inside a surrogate pair, so each piece survives the trip as it is and the pieces join to the same JSON.
 */
export function rowParts(row: ExportRow, budget: number, id: string): ImportPart[] {
	const json = JSON.stringify(row);
	const units = Math.max(1, Math.floor((budget - 64) / 3));
	const pieces: string[] = [];
	for (let at = 0; at < json.length; ) {
		let end = Math.min(json.length, at + units);
		const last = json.charCodeAt(end - 1);
		if (end < json.length && last >= 0xd800 && last <= 0xdbff) end = end - 1 > at ? end - 1 : end + 1;
		pieces.push(json.slice(at, end));
		at = end;
	}
	return pieces.map((data, index) => ({ id, index, count: pieces.length, data }));
}
