/**
 * What an account runs where nothing is saved or chosen: the agent its connections pay for, and where. It is the
 * lowest layer of the run settings (`withConnectedDefault` in server/src/factory/resolve-run.ts) and what a session
 * named with no agent or no place starts with. Browser-safe: web shows the default the server will run.
 *
 * It depends on `./harnesses.ts` and `./availability.ts`, which import neither it nor each other's dependents.
 */
import type { DefaultPlace, HarnessId, MachineSummary } from "../contract.js";
import { type Role, availability } from "./availability.js";
import {
	type ChatgptSignIn,
	DEFAULT_AGENT,
	type HostedCredential,
	chatgptPays,
	hostedProviders,
	machineHarnesses,
	usesAccountModels,
} from "./harnesses.js";

/** What the account connected, as the default reads it now. */
export interface Connections {
	/** The plans and keys that pay on Hosted (`hostedCredentials`: plans only where the user may use them). */
	credentials: readonly HostedCredential[];
	chatgpt: ChatgptSignIn;
	machines: readonly MachineSummary[];
}

/** What a saved or chosen setting already decides; the default fills in the rest. */
export interface Fixed {
	harness?: HarnessId | null;
	place?: DefaultPlace | null;
}

export interface ConnectedDefault {
	harness: HarnessId;
	/** The machine to run on, where the place was not fixed and it is not Hosted. */
	place?: { machine: string };
}

/** Every agent in the order the default prefers them: Windlass first, wherever it can be paid for. */
const PREFERRED: readonly HarnessId[] = [DEFAULT_AGENT, ...Object.values(machineHarnesses).map(agent => agent.id)];

/** An online machine before the others, then by name, then by id. */
const byPreference = (a: MachineSummary, b: MachineSummary) =>
	Number(b.status === "online") - Number(a.status === "online") ||
	a.name.localeCompare(b.name, "en") ||
	a.machineId.localeCompare(b.machineId);

/**
 * The default under what is fixed: an agent that can run at the place it names, never a pair that cannot.
 *
 * - On Hosted (fixed, or nothing fixed): the first agent something connected pays for there, Windlass first.
 * - On a machine (fixed, or where nothing pays on Hosted and the place is free): the first agent that runs there,
 *   Windlass where the ChatGPT sign-in or a key pays for it, another agent where it is signed in on that machine and
 *   can do the work (`availability`). With the place free, the best such machine (`byPreference`); an offline one
 *   still counts, and the work waits for it.
 * - Otherwise the fixed agent, else Windlass, on the place fixed or Hosted: it is refused there, with what to connect.
 */
export function connectedDefault(connections: Connections, fixed: Fixed = {}, role: Role = "quick"): ConnectedDefault {
	const { credentials, chatgpt, machines } = connections;
	const agents = fixed.harness ? [fixed.harness] : PREFERRED;
	const fallback = { harness: agents[0] ?? DEFAULT_AGENT };
	const place = fixed.place ?? null;
	const paysOnHosted = (agent: HarnessId) =>
		(usesAccountModels(agent) && chatgptPays(chatgpt, false)) || hostedProviders(agent, credentials).length > 0;
	if (place === null || place === "hosted") {
		const paid = agents.find(paysOnHosted);
		if (paid) return { harness: paid };
		if (place === "hosted") return fallback;
	}
	const runsOn = (agent: HarnessId, machine: MachineSummary) => {
		const paid = usesAccountModels(agent)
			? chatgptPays(chatgpt, true) || hostedProviders(agent, credentials).length > 0
			: machine.harnesses?.some(entry => entry.id === agent && entry.signIn === "token");
		// What pays is judged above; the rest (isolation, runner, sign-in method) is the agent's own rule there.
		return paid && availability({ agent, role, place: { kind: "machine", machine }, credentials: { keys: [] } }).ok;
	};
	const candidates =
		typeof place === "object" && place ? machines.filter(m => m.machineId === place.machine) : machines;
	for (const machine of [...candidates].sort(byPreference)) {
		const agent = agents.find(candidate => runsOn(candidate, machine));
		if (agent) return place === null ? { harness: agent, place: { machine: machine.machineId } } : { harness: agent };
	}
	return fallback;
}
