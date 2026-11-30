/** Service-only directory shared by the webhook receiver and account actors. Customer ownership is immutable. */
import type { createClient } from "rivetkit/client";
import type { Registry } from "../registry.js";
import { issueServiceToken } from "../tokens.js";
import { actor } from "rivetkit";
import { db } from "rivetkit/db";
import { assertOrigin, requireServiceConnection, requireServiceFor } from "../auth.js";
import { exportPage, exportSchema } from "../export/actions.js";
import type { ExportCursor, ExportRow, PageOptions } from "../export/actor-tables.js";
import { type ImportPart, importFinish, importPart, importRows } from "../import/actor-rows.js";
import { billingCustomersSpec } from "../export/specs/directories.js";

export const billingCustomers = actor({
	onBeforeConnect: (c, params) => {
		assertOrigin(c);
		requireServiceConnection({ key: c.key, conn: { params } }, "billing");
	},
	db: db({
		onMigrate: async db => {
			await db.execute("CREATE TABLE IF NOT EXISTS customers (customer TEXT PRIMARY KEY, uid TEXT NOT NULL)");
		},
	}),
	actions: {
		internalExportSchema: c => exportSchema(c, billingCustomersSpec),
		internalExportPage: (c, table: string, after: ExportCursor | null, options?: PageOptions) =>
			exportPage(c, billingCustomersSpec, { table, after, options }),
		internalImportRows: (c, exportId: string, table: string, rows: ExportRow[]) =>
			importRows(c, billingCustomersSpec, { exportId, table, rows }),
		internalImportPart: (c, exportId: string, table: string, part: ImportPart) =>
			importPart(c, billingCustomersSpec, { exportId, table, part }),
		internalImportFinish: (c, exportId: string) => importFinish(c, billingCustomersSpec, exportId),
		lookup: async (c, customer: string): Promise<string | null> => {
			requireServiceFor(c, "billing");
			const [row] = await c.db.execute<{ uid: string }>("SELECT uid FROM customers WHERE customer = ?", customer);
			return row?.uid ?? null;
		},
		claim: async (c, customer: string, uid: string): Promise<string> => {
			requireServiceFor(c, "billing");
			await c.db.execute("INSERT INTO customers (customer, uid) VALUES (?, ?) ON CONFLICT DO NOTHING", customer, uid);
			const [row] = await c.db.execute<{ uid: string }>("SELECT uid FROM customers WHERE customer = ?", customer);
			return row!.uid;
		},
	},
});

export function customerDirectory(client: unknown) {
	return (client as ReturnType<typeof createClient<Registry>>).billingCustomers.getOrCreate(["dodo"], {
		params: { token: issueServiceToken("billing") },
	});
}
