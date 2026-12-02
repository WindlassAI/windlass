/**
 * What a machine is called on the page. Its name is the host name its runner reported when it was
 * paired; a runner in a Docker container reports the container's id ("f892b469d6c5"), which reads as
 * something broke. Such a machine is called by what it is instead, its OS and architecture, with the
 * start of that id so two of them stay apart: "Linux arm64 machine (f892b4)".
 */

interface Described {
	name: string;
	os: string;
	arch: string;
}

export { isMachineIdName, machineLabel } from "@contract";
import {
	type EgressMode,
	type MachineSummary,
	type RepositoryNetworkSetting,
	type SandboxProfile,
	isMachineIdName,
	NETWORK_SETTING_NAMES,
	narrowsNetwork,
	repositoryEgress,
	repositoryReach,
} from "@contract";

/** The host name the runner reported, where the label does not show it whole: shown beside the label, for finding the container. */
export function machineHostNote(machine: Described): string | null {
	const name = machine.name.trim();
	return name !== "" && isMachineIdName(name) ? name : null;
}

/** The most an owner may write of when to use a machine, and of its tags (server/src/machines/details.ts, `machineDetails`). */
/** How many characters the end of a machine key has: the half the person types to approve it (`machineKeyParts`). */
export const KEY_END_LENGTH = 5;

/** What was typed as the key's end: its letters and digits, and of a whole key pasted in, the second half. */
export function typedKeyEnd(raw: string): string {
	const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
	return clean.length === 2 * KEY_END_LENGTH ? clean.slice(KEY_END_LENGTH) : clean.slice(0, KEY_END_LENGTH);
}

export const MAX_WHEN_TO_USE = 500;
export const MAX_MACHINE_TAGS = 12;
const TAG = /^[a-z0-9][a-z0-9_-]{0,23}$/i;
/** Tags the runner reports itself: an owner's may not take their names. */
const RUNNER_TAGS = /^(os|arch|screenshots)$/i;

/** The tags as typed, split at commas and spaces, each once. */
export function tagsOf(text: string): string[] {
	return [...new Set(text.split(/[\s,]+/).filter(tag => tag !== ""))];
}

/** What the server would refuse in a machine's details, in a sentence; null when it takes them. */
export function machineDetailsProblem(whenToUse: string, tags: string[]): string | null {
	if (whenToUse.length > MAX_WHEN_TO_USE)
		return `Use at most ${MAX_WHEN_TO_USE} characters for when to use this machine.`;
	if (tags.length > MAX_MACHINE_TAGS) return `Use at most ${MAX_MACHINE_TAGS} tags; there are ${tags.length}.`;
	const reserved = tags.find(tag => RUNNER_TAGS.test(tag));
	if (reserved) return `“${reserved}” comes from the runner: OS, arch and screenshots are reported, not set.`;
	const bad = tags.find(tag => !TAG.test(tag));
	if (bad) return `“${bad}” is not a tag: letters, digits, - and _, at most 24, starting with a letter or digit.`;
	return null;
}

/**
 * Network reach of a process outside a per-command sandbox, including repository setup. `hosted`: a hosted sandbox of a
 * deployment with a network mode (`PlatformInfo.hostedEgress`). `domains`: a machine's count of allowed public hosts (`MachineSummary.egressDomains`).
 * `setting`: hosted, the repository's narrower setting when it set one (`SessionSummary.networkSetting`); `egress` is then the narrowed mode.
 */
export function workspaceNetwork(
	egress?: EgressMode,
	hosted = false,
	domains?: number,
	setting?: RepositoryNetworkSetting,
): string {
	if (hosted && setting === "none" && egress === "none")
		return "The workspace can reach only the model API and GitHub: this repository is set to GitHub and the model only, so installs from package registries fail.";
	if (hosted && setting === "listed" && egress === "restricted")
		return "The workspace can reach only the model API, GitHub and the hosts this repository allows.";
	if (hosted)
		switch (egress) {
			case "restricted":
				return "The workspace can reach only the model API, GitHub and the hosts this deployment allows.";
			case "none":
				return "The workspace can reach only the model API.";
		}
	switch (egress) {
		case "open":
			return "The workspace can reach the internet and the local network.";
		case "restricted":
			return domains
				? `The workspace can reach only the ${domains} public ${domains === 1 ? "host" : "hosts"} the owner allows, through the web proxy.`
				: "The workspace can reach public sites and hosts allowed by the owner through the web proxy.";
		case "none":
			return "The workspace has no direct outbound network access.";
		default:
			return "Network access follows the workspace’s network policy.";
	}
}

/**
 * A hosted session's network, as its repository's setting narrows the deployment's (`repositoryEgress`):
 * the mode its sandbox has, for the facts and the setup note (undefined for `open`, as `PlatformInfo.hostedEgress`
 * is), and the profile with its command-network fact in the narrowed words. A machine's session, or one whose
 * repository sets nothing, is as before.
 */
export function hostedSessionNetwork(
	profile: SandboxProfile,
	deployment: EgressMode | undefined,
	setting: RepositoryNetworkSetting | undefined,
): { egress?: EgressMode; profile: SandboxProfile; network: string } {
	const mode = repositoryEgress(deployment ?? "open", setting);
	const egress = mode === "open" ? undefined : mode;
	const reach = repositoryReach(deployment ?? "open", setting);
	const network =
		setting && narrowsNetwork(deployment ?? "open", setting)
			? `${NETWORK_SETTING_NAMES[setting]}, your setting for this repository`
			: deployment === "restricted"
				? "Restricted by the deployment"
				: deployment === "none"
					? "The model API only, by the deployment"
					: "Any host";
	if (!narrowsNetwork(deployment ?? "open", setting) || reach === null) return { egress, profile, network };
	// Under the setting `none` commands still reach GitHub (the platform's clone and push need it): allowed hosts, not "only the model".
	return { egress, profile: { ...profile, commandNetwork: true, commandNetworkText: reach }, network };
}

/** What a work item's commands do and reach on this machine; nothing while it cannot make a sandbox. */
export function machineItemNote(machine: MachineSummary): string {
	if (!machine.profile?.available) return "";
	return " Commands run freely. " + workspaceNetwork(machine.egress, false, machine.egressDomains);
}

/** Free disk in a sentence: "61 GB", "3.2 GB", "820 MB". */
export function diskSize(bytes: number): string {
	if (bytes >= 1e12) return `${(bytes / 1e12).toFixed(1).replace(/\.0$/, "")} TB`;
	if (bytes >= 1e9)
		return `${bytes >= 1e10 ? Math.round(bytes / 1e9) : (bytes / 1e9).toFixed(1).replace(/\.0$/, "")} GB`;
	return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/** The snapshot and Git mirror limits in force on a machine (`MachineSummary.storeLimits`). */
export function storeLimits(limits: NonNullable<MachineSummary["storeLimits"]>): string {
	return `${diskSize(limits.machine)} in all, ${diskSize(limits.user)} per user, keeps ${limits.free === 0 ? "no disk" : diskSize(limits.free)} free`;
}

/** How many sandboxes the machine's runner may run and keep, as its owner started it: "no limit" unless a cap is set. */
export function sandboxLimit(machine: MachineSummary): string {
	const caps = [
		machine.maxRunning === undefined ? null : `at most ${machine.maxRunning} running at once`,
		machine.maxSandboxes === undefined ? null : `at most ${machine.maxSandboxes} kept`,
	].filter(cap => cap !== null);
	return caps.length === 0 ? "no limit" : caps.join(", ");
}

/** Why the machine cannot relay the user's API keys yet, or null when it can. */
export function settingsKeyUpgrade(machine: MachineSummary) {
	return machine.harnesses?.some(h => !h.keyRelay) ? "Update the machine software to use your API keys here." : null;
}
