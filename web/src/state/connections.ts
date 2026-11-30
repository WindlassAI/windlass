/**
 * What the Connections page and the first-run setup read: the saved keys, the connected plans and the ChatGPT
 * sign-in (`ConnectionInputs`, lib/connections.ts), read again whenever a key or plan changes (`PROVIDERS_CHANGED`),
 * and the Pay-with choices (server/src/pay-with.ts).
 */
import type { MachineSummary, PayWithChoice, PayWithPatch } from "@contract";
import { useCallback, useEffect, useState } from "react";
import type { Connections } from "../../../server/src/sandbox/connected-default.js";
import { type ConnectionInputs, connectionsOf } from "../lib/connections";
import { useApp, useAuth } from "./app";
import { PROVIDERS_CHANGED, readKeysAndPlans, useChatgpt, watchModelChanges } from "./hooks";

/** Reads the keys and plans again, wherever they are shown. */
const rereadProviders = () => window.dispatchEvent(new Event(PROVIDERS_CHANGED));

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
	const { client, explain } = useApp();
	const auth = useAuth();
	const chatgpt = useChatgpt();
	const [read, setRead] = useState<Pick<ConnectionInputs, "keys" | "plans"> | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(
		() =>
			watchModelChanges(isCurrent => {
				readKeysAndPlans(client.user(auth)).then(
					([keys, plans]) => {
						if (!isCurrent()) return;
						setRead({ keys, plans });
						setError(null);
					},
					(failure: unknown) => isCurrent() && setError(explain(failure)),
				);
			}),
		[client, auth, explain],
	);
	const demo = auth.profile.demo;
	// The demo user has no ChatGPT sign-in to wait for.
	const inputs =
		read && (demo || chatgpt.status || chatgpt.error)
			? {
					...read,
					chatgpt: Boolean(chatgpt.status?.connected),
					canConnectChatgpt: !demo,
					chatgptAccount: chatgpt.status?.email ?? null,
				}
			: null;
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
 * What the account connected, as the server's default agent and place read it (`connectionsOf`), from one read of the
 * connections. Undefined for the demo, and while the connections, the ChatGPT sign-in or the machines (null) are not
 * known: a ChatGPT status that could not be read is not taken for "not connected".
 */
export function useConnections(
	machines: readonly MachineSummary[] | null,
	read: ReturnType<typeof useConnectionInputs>,
): Connections | undefined {
	const auth = useAuth();
	const hosted = useApp().platform.info?.profiles;
	if (auth.profile.demo || !read.inputs || read.chatgptUnknown || !machines || !hosted) return undefined;
	return connectionsOf(read.inputs, machines, hosted);
}

/** How long a first read of what the default reads may take before it is said not to have answered. */
export const DEFAULT_READ_MS = 15_000;

/**
 * Whether what the default agent and place are worked out from is known: the keys and plans, the ChatGPT sign-in and
 * the machines (`machines` null where the deployment has none). While a read is out, `pending`; once one failed, or
 * one has been out for `DEFAULT_READ_MS`, `problem` says which, and `retry` reads them again. Nothing is sent
 * meanwhile: what is shown when sending is what runs, so a guess is never sent.
 */
export function useDefaultReads(
	read: ReturnType<typeof useConnectionInputs>,
	machines: { list: readonly MachineSummary[] | null; error: string | null; reload(): void } | null,
): { pending: boolean; problem: string | null; retry(): void } {
	const machinesPending = !!machines && machines.list === null && machines.error === null;
	const pending = read.reading || machinesPending;
	const [late, setLate] = useState(false);
	useEffect(() => {
		if (!pending) {
			setLate(false);
			return;
		}
		const timer = setTimeout(() => setLate(true), DEFAULT_READ_MS);
		return () => clearTimeout(timer);
	}, [pending]);
	const problem = read.error
		? `Your keys and plans could not be read: ${read.error}`
		: read.chatgptError
			? `Your ChatGPT sign-in could not be checked: ${read.chatgptError}`
			: machines && machines.list === null && machines.error
				? `Your machines could not be read: ${machines.error}`
				: late
					? "Your connections and machines did not answer in time."
					: null;
	const reloadConnections = read.reload;
	const reloadMachines = machines?.reload;
	const retry = useCallback(() => {
		setLate(false);
		reloadConnections();
		reloadMachines?.();
	}, [reloadConnections, reloadMachines]);
	return { pending: pending && problem === null, problem, retry };
}

/**
 * What a run line says pays (lib/connections.ts `paidByWords`): the Connections inputs with the saved Pay with
 * choices. A page that reads the connections already passes its read, so they are read once. Choices that could not
 * be read are taken as the defaults rather than waited for.
 */
export function usePayerInputs(read: ReturnType<typeof useConnectionInputs>): ConnectionInputs | null {
	const { choices, error } = usePayWith();
	if (!read.inputs || (!choices && !error)) return null;
	return choices ? { ...read.inputs, payWith: choices } : read.inputs;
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
