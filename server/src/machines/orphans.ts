/**
 * The sweep behind src/machine-orphans.ts: a `machine` actor [uid, machineId] is an orphan when no row of that user's
 * machine index names it (listed, offline or a pairing being confirmed). Orphans are reported, and destroyed only
 * when asked; the machine actor checks its owner's index again before it goes.
 */
export interface OrphanSeams {
	/** Every machine actor's key the engine lists. */
	machines(): AsyncIterable<string[]>;
	/** Whether the user's index names the machine; null when the user has no actor. */
	indexed(uid: string, machineId: string): Promise<boolean | null>;
	/** What the machine's actor says of itself: removed, offline, waiting or online. */
	status(uid: string, machineId: string): Promise<string>;
	/** Removes and destroys the machine unless the index names it after all. */
	forget(uid: string, machineId: string): Promise<"forgotten" | "listed">;
}

export interface SweepTotals {
	listed: number;
	orphans: number;
	destroyed: number;
	skipped: number;
}

export async function sweepMachines(
	seams: OrphanSeams,
	options: { remove: boolean; uid?: string; print(line: string): void },
): Promise<SweepTotals> {
	const totals: SweepTotals = { listed: 0, orphans: 0, destroyed: 0, skipped: 0 };
	for await (const key of seams.machines()) {
		const [uid, machineId] = key;
		const name = key.join("/");
		if (key.length !== 2 || !uid || !machineId) {
			totals.skipped++;
			options.print(`skipped  ${name}  not a [uid, machineId] key`);
			continue;
		}
		if (options.uid !== undefined && uid !== options.uid) continue;
		try {
			const indexed = await seams.indexed(uid, machineId);
			if (indexed === null) {
				totals.skipped++;
				options.print(`skipped  ${name}  the user has no actor`);
				continue;
			}
			if (indexed) {
				totals.listed++;
				continue;
			}
			totals.orphans++;
			const status = await seams.status(uid, machineId);
			if (!options.remove) {
				options.print(`orphan   ${name}  ${status}`);
				continue;
			}
			if ((await seams.forget(uid, machineId)) === "listed") {
				totals.orphans--;
				totals.listed++;
				options.print(`kept     ${name}  the user's index names it now`);
				continue;
			}
			totals.destroyed++;
			options.print(`removed  ${name}  was ${status}`);
		} catch (error) {
			totals.skipped++;
			options.print(`skipped  ${name}  ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	const counts = `${totals.listed} listed, ${totals.orphans} orphans, ${totals.skipped} skipped`;
	options.print(
		options.remove
			? `machine actors: ${counts}; ${totals.destroyed} destroyed.`
			: `machine actors: ${counts}. Nothing was changed: run again with --remove to destroy the orphans.`,
	);
	return totals;
}
