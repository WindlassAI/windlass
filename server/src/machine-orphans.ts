/**
 * Lists the `machine` actors that no row of their owner's machine index names, and with --remove destroys them (a
 * runner still connected to one is told it was removed; its sandboxes stay). A machine the index names, offline or
 * not, is never touched. Run from server/ in the server's environment, which holds WLP_SECRET and the engine's address
 * and admin token:
 *
 *   node --import tsx src/machine-orphans.ts [--uid U]            report only
 *   node --import tsx src/machine-orphans.ts [--uid U] --remove   destroy the orphans it reports
 */
import { parseArgs } from "node:util";
import { isActorGone } from "./actor-errors.js";
import { serviceParams } from "./auth.js";
import { createClient, type Registry } from "./client.js";
import { ownEngineEndpoint } from "./config.js";
import { listActors } from "./engine-actors.js";
import { sweepMachines } from "./machines/orphans.js";

const { values } = parseArgs({
	options: { uid: { type: "string" }, remove: { type: "boolean", default: false } },
});
if (values.uid !== undefined && !/^u_[A-Za-z0-9_-]{1,62}$/.test(values.uid)) {
	console.error("Usage: node --import tsx src/machine-orphans.ts [--uid U] [--remove]");
	process.exit(2);
}
const client = createClient<Registry>({ endpoint: ownEngineEndpoint() });
const machine = (uid: string, id: string) => client.machine.get([uid, id], { params: serviceParams() });
try {
	const totals = await sweepMachines(
		{
			machines: () => listActors("machine"),
			indexed: async (uid, id) => {
				try {
					return await client.user.get([uid], { params: serviceParams() }).internalMachineIndexed(id);
				} catch (error) {
					if (isActorGone(error)) return null;
					throw error;
				}
			},
			status: async (uid, id) => (await machine(uid, id).internalFacts()).status,
			forget: (uid, id) => machine(uid, id).internalForgetOrphan(),
		},
		{ remove: values.remove, uid: values.uid, print: line => console.log(line) },
	);
	if (totals.skipped) process.exitCode = 1;
} finally {
	await client.dispose();
}
process.exit();
