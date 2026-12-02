import type { HarnessId, MachineSummary } from "@contract";
import { capabilitiesOf } from "../../../server/src/sandbox/harnesses.js";

export type PlacePurpose = "agent" | "item";

// Offline machines can accept work; it waits for the runner to return.
export function machineUnusable(
	machine: MachineSummary,
	_minRunnerVersion: string,
	purpose: PlacePurpose,
): string | null {
	if (machine.warnings.some(w => w.kind === "signing-disabled"))
		return "This runner requires signed connections to be enabled on the platform.";
	if (machine.warnings.some(warning => warning.kind === "outdated")) return "Its runner needs an update.";
	if (machine.profile === null) return machine.status === "waiting" ? "Not connected yet." : "Still connecting.";
	if (purpose === "item" && !machine.profile.available) return "Can't run sandboxes right now.";
	return null;
}

export function onPullRequest(harness: HarnessId): string {
	return capabilitiesOf(harness).checks === "platform"
		? " The platform runs this repository's saved checks when it ends a turn, and CI's result is on the pull request."
		: "";
}
