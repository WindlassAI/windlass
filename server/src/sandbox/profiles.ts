/**
 * The sandbox profile of each place and what it promises. Every agent's commands run directly in the
 * sandbox machine (a Docker container, an E2B microVM, a Daytona VM): nothing inside it confines them. The
 * user's ChatGPT sign-in stays out of the sandbox: a turn's token file in a session-private place
 * (token-file.ts) holds either a short-lived access token or, where the sandbox has Windlass's model relay
 * (`modelRelay`, docs/model-relay.md), a placeholder for the turn, while the token stays outside. A command
 * can read that file. The details are written for both (`withModelRelay`). web/src/api/mock.ts repeats
 * these texts for the web app's mock.
 *
 * `profileFor` is the profile a server on local Docker or on E2B runs. Records saved with
 * a profile that confined commands are read as the place's profile (contract/profiles.ts, `readStored`).
 */

import type { EgressMode, HarnessId, SandboxProfile, SessionMode, SessionSummary } from "../contract.js";
import { itemModeOf, machineHarness } from "./harnesses.js";
import { hostedNetworkText } from "./hosted-network.js";
import { WINDLASS_MODES, openLine } from "../contract/profiles.js";

export function cpuFlags(cpus: number) {
	return ["--cpu-shares", "256", "--cpus", String(cpus)];
}

/** Docker accepts an integer byte count, or an exact MiB count with the m suffix. */
export function resourceFlags(cpus: number, bytes = 1536 * 2 ** 20, pids = 512) {
	const memory = bytes % 2 ** 20 === 0 ? bytes / 2 ** 20 + "m" : String(bytes);
	return ["--memory", memory, "--memory-swap", memory, ...cpuFlags(cpus), "--pids-limit", String(pids)];
}

export const commonRunFlags = (cpus: number, network = "bridge", memoryBytes?: number, pids?: number) => [
	"--init",
	"--user",
	"agent",
	"--security-opt",
	"no-new-privileges",
	"--cap-drop",
	"ALL",
	"--network",
	network,
	...resourceFlags(cpus, memoryBytes, pids),
	"--hostname",
	"sandbox",
];

export const COMMON_RUN_FLAGS = commonRunFlags(1);

/** The relay's caps per turn as a summary says them: sandbox/relay/server.cjs `limits` and relay-leases.ts `ROUTE_LIMITS`. */
const RELAY_CAPS = "8 at once, 32 waiting";

const DOCKER: SandboxProfile = {
	id: "docker-hardened",
	summary: openLine("open"),
	details:
		"Commands run directly in a container under Docker's default seccomp and AppArmor profiles. They have network access and can read the session's access token and its replacements during the turn. The session has a data directory of its own, so they cannot read your other sessions' conversations. Setup finishes before the token arrives. Approved local MCP servers can read it and its replacements. Each token lasts about an hour from issue. Your ChatGPT sign-in is never in the container.",
	layers: [
		"Docker container (default seccomp and AppArmor, non-root, no capabilities, resource limits, a data directory of the session's own)",
	],
	commandNetwork: true,
	available: true,
};

/** What a command with the microVM's network reaches, for the facts. */
function hostedNetworkFields(network: EgressMode): Pick<SandboxProfile, "commandNetwork" | "commandNetworkText"> {
	return network === "open"
		? { commandNetwork: true }
		: { commandNetwork: network !== "none", commandNetworkText: hostedNetworkText(network) };
}

const reachOf = (network: EgressMode) =>
	network === "open"
		? "They can reach any host on the network"
		: network === "restricted"
			? "They can reach the model API, GitHub and the hosts this deployment allows, and no other host"
			: "They can reach the model API and no other host";

/** `e2b-open`: an E2B microVM and nothing inside it. A command has the microVM's network, a writable home directory and the turn's token file. */
export function e2bProfile(network: EgressMode = "open"): SandboxProfile {
	return {
		id: "e2b-open",
		summary: openLine(network),
		details: `Agent commands run directly in this session's E2B microVM without asking first. ${reachOf(network)}, write outside the workspace and read the session's access token and its replacements during the turn. Setup finishes before the token arrives. Approved local MCP servers can read it and its replacements. Each token lasts about an hour from issue. Your ChatGPT sign-in is never in the microVM.`,
		layers: ["E2B microVM (Firecracker, hosted by E2B; commands run in it directly, as a non-root user)"],
		...hostedNetworkFields(network),
		available: true,
	};
}

/** What a placeholder lets whoever reads it do, where the token is kept outside `where`. */
export function relayPlaceholderSentences(reader: string, where: string): string {
	return `${reader} can read only a placeholder for this turn. With it they can make model requests on your ChatGPT plan through the relay while the turn runs (${RELAY_CAPS}). The access token never enters the ${where}.`;
}

/**
 * The profile as a sandbox with Windlass's model relay has it: `modelRelay`, and details whose sentences
 * about the access token say what holds instead (the token file then holds the placeholder).
 */
export function withModelRelay(profile: SandboxProfile, network: EgressMode = "open"): SandboxProfile {
	const details =
		profile.id === "e2b-open"
			? `Agent commands run directly in this session's E2B microVM without asking first. ${reachOf(network)}, and write outside the workspace. ${relayPlaceholderSentences("Commands", "microVM")} Your ChatGPT sign-in is never in the microVM.`
			: `Commands run directly in a container under Docker's default seccomp and AppArmor profiles. They have network access. The session has a data directory of its own, so they cannot read your other sessions' conversations. ${relayPlaceholderSentences("Commands", "container")} Your ChatGPT sign-in is never in the container.`;
	return { ...profile, layers: [...profile.layers], details, modelRelay: true };
}

/**
 * The one profile a server of this kind offers. A deployment has one provider: a server on Docker cannot
 * reach E2B, and one on E2B makes no local containers, since a container on one server machine is out of
 * reach of the others.
 */
export function profileFor(
	provider: "docker" | "e2b",
	network: EgressMode = "open",
	modelRelay = false,
): SandboxProfile {
	const profile = provider === "e2b" ? e2bProfile(network) : { ...DOCKER, layers: [...DOCKER.layers] };
	return modelRelay ? withModelRelay(profile, provider === "e2b" ? network : "open") : profile;
}

/**
 * A session's first mode and the modes it lists. A person's session starts in its agent's own choice
 * (`sessionMode`; Windlass's Full) where the modes reported have it, else in the first of them. A work item's (`fixed`) session of a machine harness
 * starts in that harness's mode for items (`itemMode`), which never asks, whether or not the machine's
 * last report listed it: the turn refuses to start where the agent does not offer it (acp-harness.ts, `unattended`).
 */
export function initialSessionModes(
	harness?: HarnessId,
	fixed = false,
	reported?: SessionMode[],
): Pick<SessionSummary, "mode" | "availableModes"> {
	const machine = machineHarness(harness);
	// An agent held to the platform's modes lists those, whatever was reported.
	if (machine?.fixedModes) reported = [...machine.fixedModes];
	const itemMode = fixed ? itemModeOf(harness) : undefined;
	if (machine && itemMode !== undefined) return { mode: itemMode, availableModes: reported ?? [] };
	const preferred = machine?.sessionMode ?? "full";
	const availableModes = reported ?? (fixed || (harness && harness !== "windlass") ? [] : WINDLASS_MODES);
	return {
		mode:
			availableModes.length && !availableModes.some(mode => mode.id === preferred) ? availableModes[0]!.id : preferred,
		availableModes,
	};
}
