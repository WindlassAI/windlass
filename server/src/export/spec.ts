/**
 * What the application-level export does with each table of each actor type. Every table an actor's
 * `onMigrate` creates has a rule here; `scripts/export-coverage-check.ts` fails when one is missing, so a new
 * table is classified before it ships. Columns and primary keys are read from SQLite at export time
 * (`PRAGMA table_info`), never from here.
 */

/**
 * - `keep`: exported, and imported as it is.
 * - `sealed`: holds sealed values (`wlps1.<keyId>…`, signin/seal.ts). Exported as ciphertext, never opened; it can only
 *   be imported into the same actor key with the columns its seal is bound to unchanged.
 * - `queue`: a queue or outbox that leads to outbound work. Exported; an import holds it until an operator releases it.
 * - `handle`: an engine schedule id. Exported for inspection only; the actor arms its timers again after an import.
 * - `live`: a running turn, a sandbox, a held slot. Not exported.
 * - `transient`: OAuth nonces, pairing codes, rate-limit buckets, short replay caches. Not exported.
 * - `derived`: a cache that is rebuilt. Not exported.
 */
export type TableClass = "keep" | "sealed" | "queue" | "handle" | "live" | "transient" | "derived";

export type TableRule = {
	class: TableClass;
	/** Columns holding sealed values. Required for `sealed` tables and only allowed there or on a skipped table. */
	sealed?: readonly string[];
	/** Columns of a kept table that hold an engine schedule id: written empty on import. */
	handles?: readonly string[];
	/** Columns of in-flight state: cleared on import. */
	clear?: readonly string[];
	/**
	 * The column by which rows are only ever added. The export reads its largest value first and pages up to it, so the
	 * table comes out as a consistent prefix while the actor keeps writing.
	 */
	appendOnly?: string;
	/** Read whole, with the append-only bounds, in one consistent read: rows that must agree with those prefixes. */
	snapshot?: true;
	note?: string;
};

export type ExportSpec = {
	/** The registry name of the actor type. */
	type: string;
	/** Goes up whenever the meaning of the spec changes: a new table, a new rule. */
	version: number;
	tables: Readonly<Record<string, TableRule>>;
};

const SKIPPED: ReadonlySet<TableClass> = new Set(["live", "transient", "derived"]);

/** Whether a table's rows go into an export. */
export const isExported = (rule: TableRule) => !SKIPPED.has(rule.class);

/** The tables of a spec whose rows go into an export, in a stable order. */
export const exportedTables = (spec: ExportSpec) =>
	Object.keys(spec.tables)
		.filter(name => isExported(spec.tables[name]!))
		.sort();

export const defineSpec = <const T extends ExportSpec>(spec: T) => spec;
