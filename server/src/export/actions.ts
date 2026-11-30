/**
 * The bodies of the export actions every exported actor type carries, `internalExportSchema` and `internalExportPage`,
 * for the export script (src/export.ts) alone: they accept only a service token made for the export (`EXPORT_SUBJECT`),
 * which no other internal action accepts. Each actor declares the two actions itself, so RivetKit types their context,
 * and passes how it reads consistently.
 */
import type { RawAccess } from "rivetkit/db";
import { UserError } from "rivetkit";
import { EXPORT_SUBJECT, requireServiceFor } from "../auth.js";
import {
	ExportRefusal,
	readPage,
	readSchema,
	type ExportCursor,
	type ExportPage,
	type ExportSchema,
	type PageOptions,
} from "./actor-tables.js";
import type { ExportSpec } from "./spec.js";

type Db = Pick<RawAccess, "execute">;
type Caller = { key: string[]; conn?: { params: unknown } | null; db: RawAccess };
/** Runs a read the way the actor keeps it consistent: in a transaction, behind a write queue. */
export type ExportRead = <T>(read: (db: Db) => Promise<T>) => Promise<T>;

function refused(error: unknown): never {
	if (error instanceof ExportRefusal) throw new UserError(error.message, { code: "bad_request" });
	throw error;
}

/** The schema read: bounds and snapshot rows together. By default in one transaction. */
export async function exportSchema(c: Caller, spec: ExportSpec, run?: ExportRead): Promise<ExportSchema> {
	requireServiceFor(c, EXPORT_SUBJECT);
	const read = (db: Db) => readSchema(db, spec);
	return (run ? run(read) : c.db.transaction(tx => read(tx))).catch(refused);
}

/** One page of a table. By default read as it comes: each page is one statement per chunk. */
export async function exportPage(
	c: Caller,
	spec: ExportSpec,
	args: { table: string; after: ExportCursor | null; options?: PageOptions },
	run?: ExportRead,
): Promise<ExportPage> {
	requireServiceFor(c, EXPORT_SUBJECT);
	const read = (db: Db) => readPage(db, spec, args.table, args.after, args.options);
	return (run ? run(read) : read(c.db)).catch(refused);
}
