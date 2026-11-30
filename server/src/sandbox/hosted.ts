import { SandboxWindlass, type TurnOptions } from "./turn.js";
import type {
	EgressMode,
	HarnessId,
	HostedSizeOption,
	RepositoryNetworkSetting,
	SandboxProfile,
	SandboxProfileId,
} from "../contract.js";
import {
	SandboxUserError,
	type SandboxLayer,
	type ConnectOptions,
	type CreateSandboxInput,
	type ListedSandbox,
	type Sandboxes,
	type SandboxObservation,
	type SandboxPrice,
} from "./api.js";
import type { TurnSandbox } from "./provider.js";
import { type E2bNetwork, networkChoices, repositoryNetwork } from "./e2b/network.js";
import { MAX_HOSTS } from "./hosted-network.js";
import { hostedAgentScreenshots } from "./hosted-settings.js";

type SnapshotOperations = Required<
	Pick<Sandboxes, "hasSnapshot" | "saveSnapshot" | "dropSnapshots" | "sweepSnapshots">
>;

/** One configured deployment. Only acquire may wake a retained workspace. Inspect and inventory
 * must reject on ambiguous state or incomplete reads so actors keep their existing claims. */
export interface HostedSandboxProvider {
	readonly supportsAllowList: boolean;
	readonly idleStopMs: number;
	readonly network: { mode: EgressMode; hosts: readonly string[]; maxHosts?: number; parts?: E2bNetwork["parts"] };
	readonly artifacts?: SnapshotOperations;
	sizes(): HostedSizeOption[];
	price(): SandboxPrice;
	profiles(): SandboxProfile[];
	readonly openProfileId: SandboxProfileId;
	provision(input: CreateSandboxInput): Promise<string>;
	acquire(id: string, options?: ConnectOptions): Promise<TurnSandbox | undefined>;
	inspect(id: string): Promise<SandboxObservation>;
	inventory(uid: string): Promise<ListedSandbox[]>;
	owners(): Promise<string[]>;
	suspend(id: string): Promise<void>;
	destroy(id: string): Promise<void>;
	applyEgress(
		id: string,
		hosts: readonly string[],
		setting?: RepositoryNetworkSetting | null,
		options?: { unheld?: boolean; seq?: number; latest?: ConnectOptions["latestNetwork"] },
	): Promise<boolean>;
}

const ALLOW_LIST_UNAVAILABLE = "This provider cannot enforce a network allow-list.";

export class HostedSandboxes implements Sandboxes {
	readonly sessionsLiveInSandbox = true;
	readonly hasSnapshot?: Sandboxes["hasSnapshot"];
	readonly saveSnapshot?: Sandboxes["saveSnapshot"];
	readonly dropSnapshots?: Sandboxes["dropSnapshots"];
	readonly sweepSnapshots?: Sandboxes["sweepSnapshots"];

	/** `agentScreenshots`: the agents other than Windlass whose screenshots image the deployment has (`config.hostedAgentScreenshots`). */
	constructor(
		readonly provider: HostedSandboxProvider,
		private readonly agentScreenshots: readonly HarnessId[] = [],
	) {
		if (!provider.supportsAllowList && provider.network.mode !== "open")
			throw new SandboxUserError("This provider cannot enforce the deployment's network allow-list.");
		const snapshots = provider.artifacts;
		this.hasSnapshot = snapshots?.hasSnapshot.bind(snapshots);
		this.saveSnapshot = snapshots?.saveSnapshot.bind(snapshots);
		this.dropSnapshots = snapshots?.dropSnapshots.bind(snapshots);
		this.sweepSnapshots = snapshots?.sweepSnapshots.bind(snapshots);
	}

	get idleStopMs() {
		return this.provider.idleStopMs;
	}
	price() {
		return this.provider.price();
	}
	sizes() {
		return this.provider.sizes();
	}
	egress() {
		return this.provider.network.mode;
	}
	allowedHosts() {
		return this.provider.network.hosts;
	}
	repositoryChoices() {
		return networkChoices(this.provider.network);
	}
	repositoryReach(setting: RepositoryNetworkSetting | null, hosts: readonly string[]) {
		const { mode, maxHosts = MAX_HOSTS, parts } = this.provider.network;
		const deployment: E2bNetwork = { mode, hosts: [...this.provider.network.hosts], maxHosts, ...(parts && { parts }) };
		const reach = repositoryNetwork(deployment, setting, hosts).network;
		return { mode: reach.mode, base: repositoryNetwork(deployment, setting, []).network.hosts, hosts: reach.hosts };
	}
	setNetwork(
		id: string,
		hosts: readonly string[],
		setting?: RepositoryNetworkSetting | null,
		options?: { unheld?: boolean; seq?: number; latest?: ConnectOptions["latestNetwork"] },
	) {
		return this.provider.applyEgress(id, hosts, setting, options);
	}
	owners() {
		return this.provider.owners();
	}

	profiles(): SandboxProfile[] {
		if (this.provider.supportsAllowList) return this.provider.profiles();
		return this.provider
			.profiles()
			.map(profile =>
				profile.available && profile.id !== this.provider.openProfileId
					? { ...profile, available: false, unavailableReason: ALLOW_LIST_UNAVAILABLE }
					: profile,
			);
	}

	profile(id: SandboxProfileId) {
		const profile = this.profiles().find(item => item.id === id);
		if (!profile) throw new Error(`unknown sandbox profile: ${String(id)}`);
		return profile;
	}

	async create(input: CreateSandboxInput) {
		if (!this.provider.supportsAllowList && input.profile !== this.provider.openProfileId)
			throw new SandboxUserError(ALLOW_LIST_UNAVAILABLE);
		// An agent whose screenshots template or snapshot the deployment does not list gets its base one (hosted-settings.ts).
		return this.provider.provision({
			...input,
			screenshots: !!input.screenshots && hostedAgentScreenshots(input.harness, this.agentScreenshots),
		});
	}

	list(uid: string) {
		return this.provider.inventory(uid);
	}
	observe(id: string) {
		return this.provider.inspect(id);
	}
	async state(id: string) {
		return (await this.observe(id)).state;
	}
	connect(id: string, options?: ConnectOptions) {
		return this.provider.acquire(id, options);
	}
	suspend(id: string) {
		return this.provider.suspend(id);
	}
	destroy(id: string) {
		return this.provider.destroy(id);
	}
}

export function hostedLayer(
	{ logins, tokens, backups }: Pick<SandboxLayer, "logins" | "tokens" | "backups">,
	provider: HostedSandboxProvider & { forgetTokenFiles(uid: string): Promise<void> },
	version: () => Promise<string | null>,
	turn?: TurnOptions,
	agentScreenshots: readonly HarnessId[] = [],
) {
	return {
		sandboxes: new HostedSandboxes(provider, agentScreenshots),
		windlass: new SandboxWindlass({ version, problem: async () => null }, turn),
		tokens,
		backups: backups ?? null,
		logins: {
			status: uid => logins.status(uid),
			ensureUserVolume: uid => logins.ensureUserVolume(uid),
			async logout(uid) {
				await logins.logout(uid);
				await provider
					.forgetTokenFiles(uid)
					.catch(() =>
						console.warn(`[wlp] hosted.token_files_left uid=${uid}: could not clear all running workspaces`),
					);
			},
		} satisfies SandboxLayer["logins"],
	};
}
