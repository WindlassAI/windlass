/**
 * The account as decideRun reads it (lib/run.ts `runAccountFrom`), from one read of the account's models, its
 * connections with Pay with, and the machines with their catalogs.
 */
import type { MachineSummary } from "@contract";
import type { RunAccount } from "../../../server/src/factory/decide-run";
import { runAccountFrom } from "../lib/run";
import type { Catalogs } from "../lib/subtask-agents";
import { useApp } from "./app";
import { type useConnectionInputs, usePayerInputs } from "./connections";
import { useCatalogs, useModels } from "./hooks";

/**
 * The account as decideRun reads it; null while the connections, Pay with, the models or the machines (null) are
 * read, so that no answer is shown before it can be the server's.
 */
export function useRunAccount(
	machines: readonly MachineSummary[] | null,
	read: ReturnType<typeof useConnectionInputs>,
	/** The machines' catalogs where the page reads them itself (`useCatalogReads`), so that each is fetched once. */
	catalogs?: Catalogs,
): RunAccount | null {
	const models = useModels();
	const inputs = usePayerInputs(read);
	const own = useCatalogs(catalogs ? null : machines);
	const hostedProfile = useApp().platform.info?.profile;
	if (!inputs || !machines || models.reading) return null;
	return runAccountFrom({ list: models.list, inputs, machines, catalogs: catalogs ?? own, hostedProfile });
}
