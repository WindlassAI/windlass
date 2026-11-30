import { machineLabel, type MachineSummary, type SandboxPlace, type StartPlace } from "./contract.js";

/** Paired machines can accept a personal launch while offline. */
export function canStart(machine: MachineSummary): boolean {
	if (machine.warnings.some(w => w.kind === "outdated" || w.kind === "signing-disabled")) return false;
	return machine.profile?.available === true;
}

/** Also checks the shape at the action boundary before anything is stored. */
export function startPlaceProblem(place: StartPlace, machines: readonly MachineSummary[]): string | null {
	if (place?.kind === "hosted") return null;
	if (place?.kind !== "machine") return "Choose Hosted or one of your paired machines.";
	const machine = machines.find(m => m.machineId === place.machineId);
	if (!machine) return "The selected machine is no longer in your account.";
	return canStart(machine) ? null : `“${machineLabel(machine)}” cannot make a sandbox now.`;
}

type Source = "launch" | "repository default" | "account default" | "deployment default";

interface StartDestination {
	source: Source;
	machine: MachineSummary | null;
	notes: string[];
	pending?: boolean;
}

/** A missing inventory is still loading. An empty inventory has no paired machines. */
export function resolveStartPlace(input: {
	launch?: SandboxPlace;
	repository?: StartPlace | null;
	account?: StartPlace | null;
	/** The machine an account with nothing paying on Hosted starts on (`connectedDefault`), under every saved place. */
	connected?: { machine: string };
	machines: readonly MachineSummary[] | null;
}): StartDestination {
	const notes: string[] = [];
	const candidates: [Source, SandboxPlace | StartPlace | null | undefined][] = [
		["launch", input.launch],
		["repository default", input.repository],
		["account default", input.account],
		["deployment default", input.connected && { kind: "machine", machineId: input.connected.machine }],
	];
	for (const [source, place] of candidates) {
		if (!place) continue;
		if (place.kind === "hosted") return { source, machine: null, notes };
		if (!input.machines) return { source, machine: null, notes, pending: true };
		const machine = input.machines.find(m => m.machineId === place.machineId);
		if (machine && canStart(machine)) return { source, machine, notes };
		notes.push(
			machine
				? `The machine from your ${source}, “${machineLabel(machine)}”, cannot make a sandbox now.`
				: `The machine from your ${source} is no longer paired.`,
		);
	}
	return { source: "deployment default", machine: null, notes };
}
