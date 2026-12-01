/**
 * What an account runs where nothing is saved or chosen: the agent its connections pay for, and where. It is the
 * lowest layer of the run settings (`withConnectedDefault` in server/src/factory/resolve-run.ts) and what a session
 * named with no agent or no place starts with. Browser-safe: web shows the default the server will run.
 *
 * It depends on `./harnesses.ts` and `./availability.ts`, which import neither it nor each other's dependents.
 */
import type { DefaultPlace, HarnessId, MachineSummary, PayWithChoice } from "../contract.js";
import {
	type HostedProfile,
	type Role,
	availability,
	credentialsOf,
	windlassCredentials,
	windlassRefusal,
} from "./availability.js";
import {
	type ChatgptSignIn,
	DEFAULT_AGENT,
	type HostedCredential,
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
	/** The deployment's hosted profile, as listed (`sandboxes.profile()`); null where it runs no hosted sandboxes. */
	hosted: HostedProfile | null;
	/** Connections → Pay with: an agent its choice leaves nothing to pay for is not the default. Absent: the defaults. */
	payWith?: readonly PayWithChoice[];
}

/** What a saved or chosen setting already decides; the default fills in the rest. */
export interface Fixed {
	harness?: HarnessId | null;
	place?: DefaultPlace | null;
}

export interface ConnectedDefault {
	harness: HarnessId;
	/** Every agent that can do the work there, in this order (`harness` first): the saved model picks among them (`agentFor`). */
	agents: readonly HarnessId[];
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
 * - On Hosted (fixed, or nothing fixed): the first agent something connected pays for there and a hosted profile can
 *   run (`availability`), Windlass first.
 * - On a machine (fixed, or where nothing pays on Hosted and the place is free): the first agent that runs there,
 *   Windlass where the ChatGPT sign-in or a key pays for it, another agent where it is signed in on that machine and
 *   can do the work (`availability`). With the place free, the best such machine (`byPreference`); for unattended work
 *   an offline one still counts, and the work waits for it; a session, which someone is waiting for, takes online ones only.
 * - Otherwise the fixed agent, else the first agent only its Pay with choice keeps from Hosted (its refusal names that
 *   choice as what to change), else Windlass, on the place fixed or Hosted: it is refused there, with what to connect.
 *
 * `roles` is the work the agent must be able to do: every one of them (a Plan-first item's agent plans it and builds its parts).
 */
export function connectedDefault(
	connections: Connections,
	fixed: Fixed = {},
	roles: Role | readonly Role[] = "quick",
): ConnectedDefault {
	const { credentials, chatgpt, machines, hosted, payWith } = connections;
	const work: readonly Role[] = typeof roles === "string" ? [roles] : roles;
	const agents = fixed.harness ? [fixed.harness] : PREFERRED;
	const only = (harness: HarnessId) => ({ harness, agents: [harness] });
	let fallback = only(agents[0] ?? DEFAULT_AGENT);
	const place = fixed.place ?? null;
	const doesAll = (judge: (role: Role) => boolean) => work.every(judge);
	// Windlass is paid for at a place where its list there has a model something pays for, as its launch judges it
	// (`windlassRefusal`): the ChatGPT plan where it may pay, a key's Windlass model, and Pay with between them.
	const windlassPaid = (onMachine: boolean, choices = payWith) =>
		windlassRefusal(windlassCredentials({ credentials, chatgpt, payWith: choices }, onMachine, true)) === null;
	// What pays is judged here; the rest (roles, profiles, the relay) is the agent's own rule on Hosted.
	const runsOnHosted = (agent: HarnessId, choices = payWith) =>
		(usesAccountModels(agent) ? windlassPaid(false, choices) : hostedProviders(agent, credentials).length > 0) &&
		doesAll(
			role =>
				availability({
					agent,
					role,
					place: { kind: "hosted", profile: hosted },
					credentials: credentialsOf(credentials, choices),
					repo: false,
				}).ok,
		);
	if (place === null || place === "hosted") {
		const paid = agents.filter(agent => runsOnHosted(agent));
		if (paid[0]) return { harness: paid[0], agents: paid };
		// Where only a saved Pay with choice keeps an agent from running, that agent's refusal says what to change.
		const narrowed = fixed.harness ? undefined : agents.find(agent => runsOnHosted(agent, []));
		if (narrowed) fallback = only(narrowed);
		if (place === "hosted") return fallback;
	}
	const runsOn = (agent: HarnessId, machine: MachineSummary) => {
		const paid = usesAccountModels(agent)
			? windlassPaid(true)
			: machine.harnesses?.some(entry => entry.id === agent && entry.signIn === "token");
		// What pays is judged above; the rest (isolation, runner, sign-in method) is the agent's own rule there.
		return (
			paid &&
			doesAll(
				role =>
					availability({ agent, role, place: { kind: "machine", machine }, credentials: { keys: [], payWith } }).ok,
			)
		);
	};
	const fixedMachine = typeof place === "object" && place ? place.machine : null;
	const candidates = machines.filter(m =>
		fixedMachine ? m.machineId === fixedMachine : !work.includes("session") || m.status === "online",
	);
	for (const machine of [...candidates].sort(byPreference)) {
		const able = agents.filter(candidate => runsOn(candidate, machine));
		const found = { harness: able[0]!, agents: able };
		if (able.length) return place === null ? { ...found, place: { machine: machine.machineId } } : found;
	}
	return fallback;
}
