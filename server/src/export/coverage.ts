import { isExported, type ExportSpec } from "./spec.js";

/** The tables an actor type's `onMigrate` created, with their columns. */
export type MigratedTables = Readonly<Record<string, readonly string[]>>;

/**
 * Where the specs and the migrated schemas disagree: an actor type or a table with no rule, a rule for a table or
 * column that does not exist, or a rule that contradicts its class. Empty when every table is classified.
 */
export function coverageProblems(
	specs: Readonly<Record<string, ExportSpec>>,
	schemas: Readonly<Record<string, MigratedTables>>,
): string[] {
	const problems: string[] = [];
	for (const type of Object.keys(schemas)) if (!specs[type]) problems.push(`${type}: actor type has no export spec`);
	for (const [key, spec] of Object.entries(specs)) {
		if (spec.type !== key) problems.push(`${key}: spec names type ${spec.type}`);
		const tables = schemas[key];
		if (!tables) {
			problems.push(`${key}: spec for an actor type that is not registered`);
			continue;
		}
		if (!Number.isInteger(spec.version) || spec.version < 1)
			problems.push(`${key}: version must be a positive integer`);
		for (const table of Object.keys(tables))
			if (!spec.tables[table]) problems.push(`${key}.${table}: table has no export rule`);
		for (const [table, rule] of Object.entries(spec.tables)) {
			const columns = tables[table];
			if (!columns) {
				problems.push(`${key}.${table}: rule for a table onMigrate does not create`);
				continue;
			}
			for (const field of ["sealed", "handles", "clear"] as const)
				for (const column of rule[field] ?? [])
					if (!columns.includes(column))
						problems.push(`${key}.${table}: ${field} names column ${column}, which the table does not have`);
			if (rule.class === "sealed" && !rule.sealed?.length)
				problems.push(`${key}.${table}: a sealed table must name its sealed columns`);
			if (rule.sealed?.length && rule.class !== "sealed" && isExported(rule))
				problems.push(`${key}.${table}: exported with sealed columns, so its class must be sealed`);
			if (rule.appendOnly && !columns.includes(rule.appendOnly))
				problems.push(`${key}.${table}: appendOnly names column ${rule.appendOnly}, which the table does not have`);
			if (!isExported(rule) && (rule.handles?.length || rule.clear?.length || rule.appendOnly || rule.snapshot))
				problems.push(`${key}.${table}: export reading rules on a table that is not exported`);
		}
	}
	return problems;
}
