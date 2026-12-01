import {
	machineLabel,
	type HarnessId,
	type ItemPlaceDefaults,
	type MachineSummary,
	type SandboxPlace,
} from "../contract.js";
import { type Code, availability, refusalText } from "../sandbox/availability.js";
import { DEFAULT_AGENT, knownHarness } from "../sandbox/harnesses.js";
import type { ResolvedRun } from "./decide-run.js";
import { machineSlots, runnerProblem } from "./placement.js";

/** The place, agent and fallback the nearest saved layer names, where one names any. */
export function savedPlace(
	repo?: ItemPlaceDefaults | null,
	account?: ItemPlaceDefaults | null,
): ItemPlaceDefaults | undefined {
	if (!repo?.place && !account?.place && !repo?.harness && !account?.harness) return;
	return {
		place: repo?.place ?? account?.place ?? "hosted",
		harness: repo?.harness ?? account?.harness ?? null,
		placeFallback: repo?.placeFallback ?? account?.placeFallback ?? "wait",
	};
}

export function placeMachines(place: ItemPlaceDefaults["place"], machines: readonly MachineSummary[]) {
	if (place === "any-machine") return machines;
	return typeof place === "object" && place ? machines.filter(m => m.machineId === place.machine) : [];
}

/** Whether a work item can run this agent on the machine (availability.ts). */
function itemAvailability(machine: MachineSummary, harness: HarnessId) {
	return availability({
		agent: harness,
		role: "quick",
		place: { kind: "machine", machine },
		credentials: NO_CREDENTIALS,
	});
}
/**
 * The rules no wait cures: the choice itself has to change, or the runner be started another way. Chosen when
 * filing, they are refused there; a saved default waits and says why, as for anything else.
 */
const NO_WAIT_CURES: readonly Code[] = ["machine_lacks_agent", "profile_unknown"];

/** A machine's report says what pays for its agents; Windlass's payer is judged when its session is made (user.ts). */
const NO_CREDENTIALS = { keys: [] };

export function placeProblem(policy: ItemPlaceDefaults, machines: readonly MachineSummary[]): string | null {
	const { place, harness, placeFallback } = policy;
	if (placeFallback != null && placeFallback !== "wait" && placeFallback !== "hosted")
		return "Choose whether to wait or run hosted.";
	if (harness != null && !knownHarness(harness)) return "Choose an agent from the list.";
	if (place == null || place === "hosted") return null;
	if (place !== "any-machine" && (typeof place !== "object" || typeof place.machine !== "string"))
		return "Choose where items run.";
	const candidates = placeMachines(place, machines);
	if (!candidates.length)
		return place === "any-machine"
			? "There are no paired machines."
			: "The selected machine is no longer in your account.";
	const verdicts = candidates.map(m => itemAvailability(m, harness ?? "windlass"));
	const refused = verdicts.find(v => !v.ok);
	if (verdicts.some(v => v.ok) || !refused || refused.ok) return null;
	return (candidates.length > 1 ? "None of your machines can run this. " : "") + refusalText(refused);
}

export function defaultPlaceRetryAt(at: number, attempt: number) {
	const minutes = [1, 2, 5][attempt] ?? 10;
	return at + minutes * 60_000;
}

function roomProblem(machine: MachineSummary): string | null {
	if (machine.sandboxes.filter(b => b.state === "running").length >= (machine.maxRunning ?? Infinity))
		return "is at its running sandbox limit.";
	if (machine.sandboxes.length >= (machine.maxSandboxes ?? Infinity)) return "is at its kept sandbox limit.";
	const slots = machineSlots(machine);
	return slots.max === null || slots.busy < slots.max ? null : "has no free slot.";
}

export function hasRoom(machine: MachineSummary) {
	return machine.status === "online" && roomProblem(machine) === null;
}

export interface DefaultDestination {
	place: SandboxPlace;
	harness: HarnessId;
	wait?: string;
	refusal?: { code: "bad_input"; message: string };
}

export function resolveDefaultPlace(
	defaults: ItemPlaceDefaults,
	machines: readonly MachineSummary[],
): DefaultDestination {
	return checkRunPlace({ place: defaults.place ?? "hosted", agent: defaults.harness ?? DEFAULT_AGENT }, machines);
}

/**
 * Where a decided run goes now: Hosted, or the machine it was decided for (on "any machine", the first that takes it).
 * Its model and payer are decideRun's; here only what the machine says of itself: online, its runner, the agent's
 * rules there and room. A saved default waits for these; a chosen machine that never can is refused.
 */
export function checkRunPlace(
	run: Pick<ResolvedRun, "place" | "agent">,
	machines: readonly MachineSummary[],
): DefaultDestination {
	const harness = run.agent;
	if (run.place === "hosted") return { place: { kind: "hosted" }, harness };
	const candidates = placeMachines(run.place, machines);
	const reasons: string[] = [];
	let refusal: DefaultDestination["refusal"];
	for (const machine of candidates) {
		const label = machineLabel(machine);
		const verdict = itemAvailability(machine, harness);
		const runner = runnerProblem(machine.warnings);
		if (machine.status !== "online") reasons.push(`“${label}” is offline.`);
		else if (runner) reasons.push(`“${label}”: ${runner}`);
		else if (!verdict.ok) {
			const line = refusalText(verdict);
			if (NO_WAIT_CURES.includes(verdict.code)) refusal = { code: "bad_input", message: line };
			reasons.push(line);
		} else {
			const room = roomProblem(machine);
			const place = { kind: "machine" as const, machineId: machine.machineId };
			if (room) reasons.push(`“${label}” ${room}`);
			else return { place, harness };
		}
	}
	const wait = reasons.join(" ") || "No paired machine matches this choice.";
	const machineId = typeof run.place === "object" ? run.place.machine : candidates[0]?.machineId;
	return {
		place: { kind: "machine", machineId: machineId ?? "any-machine" },
		harness,
		wait,
		...(typeof run.place === "object" && refusal && { refusal }),
	};
}

export const changesPlace = (change: ItemPlaceDefaults) =>
	[change.place, change.harness, change.placeFallback].some(v => v !== undefined);

export function changedPlace(before: ItemPlaceDefaults, change: ItemPlaceDefaults): ItemPlaceDefaults {
	const place = change.place === undefined ? before.place : change.place;
	return {
		place: typeof place === "object" && place ? { machine: place.machine } : (place ?? null),
		harness: change.harness === undefined ? (before.harness ?? null) : change.harness,
		placeFallback: change.placeFallback === undefined ? (before.placeFallback ?? null) : change.placeFallback,
	};
}
