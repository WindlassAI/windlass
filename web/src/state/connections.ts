/**
 * What the Connections page and the first-run setup read: the saved keys, the connected plans and the ChatGPT
 * sign-in (`ConnectionInputs`, lib/connections.ts), read again whenever a key or plan changes (`PROVIDERS_CHANGED`),
 * and the Pay-with choices (server/src/pay-with.ts).
 */
import type { HarnessId, MachineSummary, PayWithChoice, PayWithPatch } from "@contract";
import { capabilitiesOf } from "../../../server/src/sandbox/harnesses.js";
import { useCallback, useEffect, useState } from "react";
import type { Connections } from "../../../server/src/paying.js";
import { type ConnectionInputs, anyAgentConnected, chatgptPlanUsable, connectionsOf } from "../lib/connections";
import { useApp, useAuth } from "./app";
import { PROVIDERS_CHANGED, readKeysAndPlans, useChatgpt, useModels, watchModelChanges } from "./hooks";
import { decideRun, isRefused } from "../../../server/src/factory/decide-run";
import { runAccountFrom } from "../lib/run";

/** Reads the keys and plans again, wherever they are shown. */
const rereadProviders = () => window.dispatchEvent(new Event(PROVIDERS_CHANGED));

/**
 * The connections as every page reads them (`useConnectionInputs`), from the keys and plans read, the ChatGPT sign-in's
 * status and the deployment's info: null until both are read (the demo user has no ChatGPT sign-in to wait for).
 */
export function connectionInputsOf(
	read: Pick<ConnectionInputs, "keys" | "plans"> | null,
	chatgpt: { status: { connected: boolean } | null; error: string | null },
	demo: boolean,
	machinesOffered: boolean,
): ConnectionInputs | null {
	if (!read || !(demo || chatgpt.status || chatgpt.error)) return null;
	return {
		...read,
		chatgpt: chatgptPlanUsable(Boolean(chatgpt.status?.connected), read.plans),
		canConnectChatgpt: !demo,
		machinesOffered,
	};
}

export function useConnectionInputs(): {
	inputs: ConnectionInputs | null;
	error: string | null;
	/** The ChatGPT sign-in could not be read, and never was: `inputs.chatgpt` is a guess. */
	chatgptUnknown: boolean;
	/** Why the ChatGPT sign-in is unknown, where its read failed. */
	chatgptError: string | null;
	/** A first read is still out: the keys and plans, or the ChatGPT sign-in. A failed read is not reading. */
	reading: boolean;
	reload(): void;
} {
	const { client, explain, platform } = useApp();
	const auth = useAuth();
	const chatgpt = useChatgpt();
	const [read, setRead] = useState<Pick<ConnectionInputs, "keys" | "plans" | "payWith"> | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(
		() =>
			watchModelChanges(isCurrent => {
				const user = client.user(auth);
				// The Pay with choices decide what pays as the keys and plans do (`payerUnder`); where they cannot be read,
				// the defaults are shown and the server judges the choice when the work is sent.
				Promise.all([readKeysAndPlans(user), user.payWith().catch(() => undefined)]).then(
					([[keys, plans], payWith]) => {
						if (!isCurrent()) return;
						setRead({ keys, plans, ...(payWith && { payWith }) });
						setError(null);
					},
					(failure: unknown) => isCurrent() && setError(explain(failure)),
				);
			}),
		[client, auth, explain],
	);
	const demo = auth.profile.demo;
	const inputs = connectionInputsOf(read, chatgpt, demo, platform.info?.machines != null);
	return {
		inputs,
		error,
		chatgptUnknown: !demo && chatgpt.status === null,
		chatgptError: !demo && chatgpt.status === null ? chatgpt.error : null,
		reading: (read === null && error === null) || (!demo && chatgpt.status === null && chatgpt.error === null),
		reload: rereadProviders,
	};
}

/**
 * What the account connected, as the server's launch checks read it (`connectionsOf`), from one read of the
 * connections. Undefined for the demo, and while the connections, the ChatGPT sign-in or the machines (null) are not
 * known: a ChatGPT status that could not be read is not taken for "not connected".
 */
export function useConnections(
	machines: readonly MachineSummary[] | null,
	read: ReturnType<typeof useConnectionInputs>,
): Connections | undefined {
	const auth = useAuth();
	const hosted = useApp().platform.info?.profile;
	if (auth.profile.demo || !read.inputs || read.chatgptUnknown || !machines || !hosted) return undefined;
	return connectionsOf(read.inputs, machines, hosted.available ? hosted : null);
}

/** Whether what the account connected runs anything, as the home screen and the account menu say it. */
export type WhatRuns =
	| { state: "reading" }
	| { state: "error"; error: string }
	/** The server's default agent launches somewhere. */
	| { state: "runs" }
	/** No plan, key, ChatGPT sign-in or signed-in machine agent. */
	| { state: "none" }
	/**
	 * Something is connected, but nothing it pays for launches anywhere: the launch check's sentence where it is about
	 * what was connected (the ChatGPT sign-in), else a plain line that sends the person to Connections.
	 */
	| { state: "refused"; why: string };

/**
 * Said where something is connected and nothing it pays for runs, and the launch check's sentence would not be about
 * it: a plan listed while plans are off for the account, which that sentence does not name.
 */
export const NOTHING_RUNS = "Nothing you connected can run an agent yet.";

/** The last answer per account, so a screen opened later (the account menu) starts on it while it reads again. */
const lastWhatRuns = new Map<string, WhatRuns>();

/**
 * Whether anything the account connected launches an agent at any place, as decideRun answers with nothing saved.
 * `machines` is the machines read (`useMachines`), null where the deployment has none: a failed read of them is said,
 * never taken for no machines. A read that has not answered in `DEFAULT_READ_MS` is said too.
 */
export function useWhatRuns(
	machines: { list: readonly MachineSummary[] | null; error: string | null } | null,
): WhatRuns & { stale?: string } {
	const read = useConnectionInputs();
	const inputs = usePayerInputs(read);
	const models = useModels();
	const { platform } = useApp();
	const uid = useAuth().profile.uid;
	const info = platform.info;
	const now = ((): WhatRuns => {
		if (!read.inputs && read.error) return { state: "error", error: read.error };
		if (read.chatgptError) return { state: "error", error: read.chatgptError };
		if (!inputs || read.chatgptUnknown || !info || models.reading) return { state: "reading" };
		const judge = (list: readonly MachineSummary[]): WhatRuns => {
			const decided = decideRun(
				runAccountFrom({ list: models.list, inputs, machines: list, hostedProfile: info.profile }),
				{},
				"builder",
			);
			if (!isRefused(decided)) return { state: "runs" };
			const connected = anyAgentConnected(inputs, list) || inputs.plans.plans.some(plan => plan.ok);
			if (!connected) return { state: "none" };
			return { state: "refused", why: inputs.chatgpt ? decided.refused : NOTHING_RUNS };
		};
		if (!machines || machines.list) return judge(machines?.list ?? []);
		// The machines are not known (still read, or the read failed). Machines only add places to run: where Hosted
		// already runs, the answer does not hang on them.
		const hosted = judge([]);
		if (hosted.state === "runs") return hosted;
		return machines.error ? { state: "error", error: machines.error } : { state: "reading" };
	})();
	const [late, setLate] = useState(false);
	const reading = now.state === "reading";
	useEffect(() => {
		if (!reading) {
			setLate(false);
			return;
		}
		const timer = setTimeout(() => setLate(true), DEFAULT_READ_MS);
		return () => clearTimeout(timer);
	}, [reading]);
	if (!reading) {
		lastWhatRuns.set(uid, now);
		return now;
	}
	const last = lastWhatRuns.get(uid);
	if (!late) return last ?? now;
	// Past the bound: the last answer, said to be one that could not be checked again; or that nothing answered.
	return last
		? { ...last, stale: "Your connections did not answer in time, so the last answer is shown." }
		: { state: "error", error: "Your connections and machines did not answer in time." };
}

/** How long a first read of what the default reads may take before it is said not to have answered. */
export const DEFAULT_READ_MS = 15_000;

/**
 * Which reads the current choice depends on: none where the agent, the place and the model are all chosen; the
 * machines not where Hosted is chosen. An agent with models of its own (not on the account's models) starts on its own
 * default, so a model left to it depends on nothing read here.
 */
export function defaultNeeds(chosen: { agent: HarnessId | null; place: "hosted" | "machine" | null; model: boolean }): {
	connections: boolean;
	machines: boolean;
} {
	const model = chosen.model || (chosen.agent !== null && capabilitiesOf(chosen.agent).models !== "account");
	const all = chosen.agent !== null && chosen.place !== null && model;
	return { connections: !all, machines: !all && chosen.place !== "hosted" };
}

/**
 * Whether what the default agent and place are worked out from is known: the keys and plans, the ChatGPT sign-in and
 * the machines (`machines` null where the deployment has none), as far as the current choice depends on them
 * (`defaultNeeds`). While a first read it needs is out, `pending`; once one failed, or has been out for
 * `DEFAULT_READ_MS`, `problem` says which, and `retry` reads them again. Nothing is sent meanwhile: what is shown when
 * sending is what runs, so a guess is never sent. A read again that fails after a good one keeps the last values:
 * `stale` says so quietly, and nothing is held.
 */
export function useDefaultReads(
	read: ReturnType<typeof useConnectionInputs>,
	machines: { list: readonly MachineSummary[] | null; error: string | null; reload(): void } | null,
	needs: { connections: boolean; machines: boolean } = { connections: true, machines: true },
): { pending: boolean; problem: string | null; stale: string | null; retry(): void } {
	const machinesNeeded = needs.machines && !!machines;
	const machinesPending = machinesNeeded && machines.list === null && machines.error === null;
	const pending = (needs.connections && read.reading) || machinesPending;
	const [late, setLate] = useState(false);
	useEffect(() => {
		if (!pending) {
			setLate(false);
			return;
		}
		const timer = setTimeout(() => setLate(true), DEFAULT_READ_MS);
		return () => clearTimeout(timer);
	}, [pending]);
	const connectionsUnknown = needs.connections && read.inputs === null;
	const problem =
		connectionsUnknown && read.error
			? `Your keys and plans could not be read: ${read.error}`
			: needs.connections && read.chatgptError
				? `Your ChatGPT sign-in could not be checked: ${read.chatgptError}`
				: machinesNeeded && machines.list === null && machines.error
					? `Your machines could not be read: ${machines.error}`
					: late
						? "Your connections and machines did not answer in time."
						: null;
	const keysStale = read.inputs !== null && !!read.error;
	const machinesStale = !!machines?.list && !!machines.error;
	const stale =
		keysStale && machinesStale
			? "Your keys, plans and machines could not be refreshed, so the last ones read are shown."
			: keysStale
				? "Your keys and plans could not be refreshed, so the last ones read are shown."
				: machinesStale
					? "Your machines could not be refreshed, so the last ones read are shown."
					: null;
	const reloadConnections = read.reload;
	const reloadMachines = machines?.reload;
	const retry = useCallback(() => {
		setLate(false);
		reloadConnections();
		reloadMachines?.();
	}, [reloadConnections, reloadMachines]);
	return { pending: pending && problem === null, problem, stale, retry };
}

/**
 * What a run line says pays (lib/connections.ts `paidByWords`): the Connections inputs with the saved Pay with
 * choices. A page that reads the connections already passes its read, so they are read once.
 */
export function usePayerInputs(read: ReturnType<typeof useConnectionInputs>): ConnectionInputs | null {
	const { choices } = usePayWith();
	return read.inputs && choices ? { ...read.inputs, payWith: choices } : null;
}

/** The Pay-with choices, and saving one agent's: the list comes back whole from the save. */
export function usePayWith() {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [choices, setChoices] = useState<PayWithChoice[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [saving, setSaving] = useState<PayWithPatch["harness"] | null>(null);
	const [round, setRound] = useState(0);
	useEffect(() => {
		let live = true;
		client
			.user(auth)
			.payWith()
			.then(
				list => live && setChoices(list),
				(failure: unknown) => live && setError(explain(failure)),
			);
		return () => {
			live = false;
		};
	}, [client, auth, explain, round]);
	const reload = useCallback(() => {
		setError(null);
		setRound(n => n + 1);
	}, []);
	const save = useCallback(
		async (patch: PayWithPatch) => {
			setSaving(patch.harness);
			setError(null);
			// Shown at once; the server's answer replaces it.
			setChoices(now => now?.map(one => (one.harness === patch.harness ? { ...one, ...patch } : one)) ?? now);
			try {
				setChoices(await client.user(auth).savePayWith(patch));
				// What every other reader shows as paid follows the choice (`useConnectionInputs`).
				rereadProviders();
			} catch (failure) {
				setError(explain(failure));
				client
					.user(auth)
					.payWith()
					.then(setChoices, () => undefined);
			} finally {
				setSaving(null);
			}
		},
		[client, auth, explain],
	);
	return { choices, error, saving, save, reload };
}
