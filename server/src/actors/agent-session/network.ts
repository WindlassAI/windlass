/**
 * A hosted session's network: its repository's setting and hosts (repository-network.ts) as the session
 * holds them in `meta`, kept in order, and given to its sandbox.
 *
 * Order. Every read of the network (a turn's secrets, a read before a connect between turns, a changed
 * setting, a host allowed from the session) takes a ticket when it is asked for, and its answer is kept only
 * if no later-asked read was kept first (`keepNetwork`): two reads that cross cannot leave the older one in
 * `meta`. Each kept answer adds one to `meta.networkSeq`, the session's change number. A connect hands the
 * provider a reader of `meta` (`latestNetwork` in `connectOptions`), read when the provider applies it, and
 * the provider drops a change whose number is older than the one it gave last (e2b/sandboxes.ts
 * `applyNetwork`): the last writer to E2B is always the newest.
 *
 * Failing closed. A read that fails narrows the session to `none` without its list (the platform's own hosts,
 * GitHub and the model among them), says so in its timeline and the log, and is tried again in the background
 * until it succeeds, which gives the sandbox the true setting at once.
 */
import { describeError } from "../../auth.js";
import type { RepositoryNetworkSetting } from "../../contract.js";
import type { Sandboxes } from "../../sandbox/api.js";
import { setupProjectOf } from "../../setup-command.js";
import { userActor } from "../internal.js";
import { connectOptions } from "./common.js";
import { layerOf } from "./runner.js";
import { publish } from "./summary.js";
import { note, persist } from "./timeline.js";
import type { Ctx, SessionMeta } from "./state.js";

/** The actor's own voice: a note on its timeline, and its state saved and published. */
export function sessionVoice(c: Ctx, meta: SessionMeta): NetworkVoice {
	return {
		say: text => note(c, meta.turns, "warn", text),
		saved: () => {
			publish(c);
			void persist(c);
		},
	};
}

/** The session's sandbox layer, for a change given at once. */
export const sandboxesOf = (c: Ctx, meta: SessionMeta) => () => layerOf(c, meta).then(layer => layer.sandboxes);

/** `freshConnectOptions` with the actor's own voice and layer. */
export function sessionConnectOptions(c: Ctx, meta: SessionMeta) {
	return freshConnectOptions(c, meta, sessionVoice(c, meta), sandboxesOf(c, meta));
}

/** A ticket for a read of the network, taken when the read is asked for. */
export function networkTicket(c: Ctx): number {
	c.vars.networkIssued = (c.vars.networkIssued ?? 0) + 1;
	return c.vars.networkIssued;
}

/**
 * Keeps a read's answer in `meta` unless a read asked for later was kept already; one more change
 * (`meta.networkSeq`) when it is. False when it was older and left out.
 */
export function keepNetwork(
	c: Ctx,
	meta: SessionMeta,
	read: { setting: RepositoryNetworkSetting | null; hosts: readonly string[] },
	ticket: number,
): boolean {
	if (ticket < (c.vars.networkKept ?? 0)) return false;
	c.vars.networkKept = ticket;
	meta.networkSetting = meta.place.kind === "hosted" ? (read.setting ?? undefined) : undefined;
	meta.networkHosts = meta.place.kind === "hosted" && read.hosts.length > 0 ? [...read.hosts] : undefined;
	meta.networkSeq = (meta.networkSeq ?? 0) + 1;
	return true;
}

/** What a session says in its timeline and log about its network; the actor's own by default. */
export interface NetworkVoice {
	say(text: string): void;
	saved(): void;
}

/** The longest the background read waits between tries after a failed one, and how many it makes. */
const RETRY_MS = [2_000, 8_000, 30_000, 60_000, 120_000];

/** The sandbox layer's calls a change needs. */
type NetworkLayer = Pick<Sandboxes, "setNetwork" | "state">;

/**
 * The session's network read again (`internalSessionNetwork` of `user`) into `meta`. On a failure it fails
 * closed (`networkUnread`). True when it read.
 */
export async function refreshNetwork(
	c: Ctx,
	meta: SessionMeta,
	voice: NetworkVoice,
	sandboxes?: () => Promise<NetworkLayer>,
): Promise<boolean> {
	const project = setupProjectOf(meta);
	if (meta.place.kind !== "hosted" || !project) return true;
	const ticket = networkTicket(c);
	const read = await userActor(c, meta.uid)
		.internalSessionNetwork(meta.sessionId)
		.catch(() => null);
	if (read) {
		keepNetwork(c, meta, read, ticket);
		if (c.vars.networkDegraded) {
			c.vars.networkDegraded = false;
			console.log(`[wlp] network.restored session=${meta.sessionId}`);
			voice.say(`The network setting for ${project.label} could be read again: this agent's sandbox has it back.`);
			voice.saved();
		}
		return true;
	}
	networkUnread(c, meta, voice, ticket, sandboxes);
	return false;
}

/**
 * A read of the network that failed, or answered without it: the session fails closed to `none` without its
 * list (the platform's own hosts, the git host and the model among them), says so once in its timeline and the
 * log, and tries again in the background (`retryNetwork`) when it can give the sandbox what it reads.
 */
export function networkUnread(
	c: Ctx,
	meta: SessionMeta,
	voice: NetworkVoice,
	ticket: number,
	sandboxes?: () => Promise<NetworkLayer>,
): void {
	const project = setupProjectOf(meta);
	if (meta.place.kind !== "hosted" || !project) return;
	keepNetwork(c, meta, { setting: "none", hosts: [] }, ticket);
	if (!c.vars.networkDegraded) {
		c.vars.networkDegraded = true;
		console.warn(
			`[wlp] network.unread session=${meta.sessionId}: narrowed to the platform's own hosts until it can be read`,
		);
		voice.say(
			`The network setting for ${project.label} could not be read, so this agent's sandbox was narrowed to GitHub and the model only until it can be. An install or a download may fail meanwhile. It is read again shortly.`,
		);
		voice.saved();
	}
	if (sandboxes) retryNetwork(c, meta, voice, sandboxes);
}

/** Reads the network again in the background after a failed read, a bounded number of times, and gives the sandbox what it read. */
function retryNetwork(c: Ctx, meta: SessionMeta, voice: NetworkVoice, sandboxes: () => Promise<NetworkLayer>): void {
	if (c.vars.networkRetry || c.vars.networkStopped) return;
	let attempt = 0;
	const next = () => {
		const wait = RETRY_MS[attempt++];
		if (wait === undefined) {
			c.vars.networkRetry = null;
			// Said once: it stays narrowed until a read succeeds, at the next turn or the next save.
			voice.say(
				"The network setting still could not be read, so this agent's sandbox stays narrowed to GitHub and the model only. It is read again at the next turn, or when the setting is saved.",
			);
			voice.saved();
			return;
		}
		c.vars.networkRetry = setTimeout(async () => {
			if (c.vars.networkStopped) return;
			const read = await refreshNetwork(c, meta, voice).catch(() => false);
			if (!read) return next();
			c.vars.networkRetry = null;
			await applyNetworkNow(c, meta, await sandboxes(), voice).catch(() => undefined);
		}, wait);
		c.vars.networkRetry.unref?.();
	};
	next();
}

/** Stops the session's network work as its actor sleeps or is deleted: the retry, and every reader it handed out. */
export function stopNetwork(c: Ctx): void {
	c.vars.networkStopped = true;
	if (c.vars.networkRetry) clearTimeout(c.vars.networkRetry);
	c.vars.networkRetry = null;
}

/** `connectOptions` after `refreshNetwork`: for every connect outside a turn's start, which reads them with the secrets. */
export async function freshConnectOptions(
	c: Ctx,
	meta: SessionMeta,
	voice: NetworkVoice,
	sandboxes?: () => Promise<NetworkLayer>,
): Promise<ReturnType<typeof connectOptions>> {
	await refreshNetwork(c, meta, voice, sandboxes);
	return connectOptions(meta, c);
}

/**
 * What giving the sandbox its network now came to: given to E2B ("applied"), left for a paused sandbox's next
 * start ("kept"), left for the next connect of a running one nobody could change now ("next"), or failed.
 */
export type NetworkOutcome = "applied" | "kept" | "next" | "failed";

/**
 * Gives the session's sandbox its network now, where it runs (e2b/sandboxes.ts `applyEgress` with `unheld`):
 * under a turn's hold with the names pinned again, otherwise E2B's list alone. The provider reads `meta` when it
 * applies (the reader of `connectOptions`), so a change made meanwhile is the one given. A failure is said in
 * the timeline.
 */
export async function applyNetworkNow(
	c: Ctx,
	meta: SessionMeta,
	sandboxes: NetworkLayer,
	voice: NetworkVoice,
): Promise<NetworkOutcome> {
	if (meta.place.kind !== "hosted" || !meta.sandboxId || !sandboxes.setNetwork) return "kept";
	const id = meta.sandboxId;
	try {
		const applied = await sandboxes.setNetwork(id, meta.networkHosts ?? [], meta.networkSetting ?? null, {
			unheld: true,
			seq: meta.networkSeq ?? 0,
			...(connectOptions(meta, c).latestNetwork && { latest: connectOptions(meta, c).latestNetwork }),
		});
		const outcome: NetworkOutcome = applied
			? "applied"
			: (await sandboxes.state(id).catch(() => "none")) === "running"
				? "next"
				: "kept";
		console.log(`[wlp] network.pushed session=${meta.sessionId} ${outcome} change=${meta.networkSeq ?? 0}`);
		return outcome;
	} catch (error) {
		console.warn(`[wlp] network.push_failed session=${meta.sessionId}: ${describeError(error)}`);
		voice.say(
			"Its repository's network setting changed, but this agent's running sandbox could not be given it now. It gets it at its next connect at the latest.",
		);
		voice.saved();
		return "failed";
	}
}

/**
 * The connect right after a sandbox was made: the network read again first (a save while it was being made may
 * not have found this session, which had no sandbox yet), then the connect, which gives the sandbox what the
 * session holds when it applies, then the session's own check (`checkNetworkGiven`).
 */
export async function connectMadeSandbox<H extends { networkSeq?: number }>(
	c: Ctx,
	meta: SessionMeta,
	voice: NetworkVoice,
	sandboxes: NetworkLayer,
	connect: (options: ReturnType<typeof connectOptions>) => Promise<H | undefined>,
): Promise<H | undefined> {
	await refreshNetwork(c, meta, voice, async () => sandboxes);
	const handle = await connect(connectOptions(meta, c));
	await checkNetworkGiven(c, meta, handle, sandboxes, voice);
	return handle;
}

/**
 * After a connect, the session's own check that its sandbox has the network it holds now: where the sandbox
 * was given an older change (a save the push could not find, such as one that landed while the sandbox was
 * being made), it is given the current one. Correctness does not depend on the push from `user`; that only
 * makes a change arrive sooner.
 */
export async function checkNetworkGiven(
	c: Ctx,
	meta: SessionMeta,
	handle: { networkSeq?: number } | undefined,
	sandboxes: NetworkLayer,
	voice: NetworkVoice,
): Promise<void> {
	if (meta.place.kind !== "hosted" || !handle || handle.networkSeq === undefined) return;
	if (handle.networkSeq === (meta.networkSeq ?? 0)) return;
	await applyNetworkNow(c, meta, sandboxes, voice);
}
