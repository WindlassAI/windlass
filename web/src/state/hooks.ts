import type { HostedCredential } from "../../../server/src/sandbox/harnesses.js";
import { planCredentials } from "../lib/connections";
import { monthState } from "../lib/hosted";
import type {
	AccountSettings,
	AuthResult,
	ChatgptStatus,
	CostRates,
	FactoryLimits,
	FinishedItems,
	MachineSummary,
	ModelList,
	ModelPlans,
	ModelProviderStatus,
	SessionSummary,
	SummaryDays,
	UsageNumbers,
} from "@contract";
import type { HarnessOptions } from "@contract";
import type { Catalogs } from "../lib/subtask-agents";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type ConnectionState, type PlatformClient, PlatformError } from "../api/client";
import { useApp, useAuth } from "./app";
import { createSessionStore, type SessionState } from "./sessionStore";

/** Refresh the checked model catalogs when returning from Settings. */
export const PROVIDERS_CHANGED = "wlp-model-providers-changed";

export function watchModelChanges(read: (isCurrent: () => boolean) => void) {
	// Ignore replies superseded by a refresh or by unmounting.
	let version = 0;
	const refresh = () => {
		const request = ++version;
		read(() => request === version);
	};
	refresh();
	window.addEventListener("focus", refresh);
	window.addEventListener(PROVIDERS_CHANGED, refresh);
	return () => {
		version++;
		window.removeEventListener("focus", refresh);
		window.removeEventListener(PROVIDERS_CHANGED, refresh);
	};
}

/**
 * The saved keys and the connected plans, read together: either failing fails both, so a plan is never taken for off.
 * A server that has no plans to list (one not yet updated) answers not found: no plans, as before.
 */
export function readKeysAndPlans(user: {
	modelProviders(): Promise<ModelProviderStatus[]>;
	modelPlans(): Promise<ModelPlans>;
}): Promise<[ModelProviderStatus[], ModelPlans]> {
	const plans = user
		.modelPlans()
		.catch((failure: unknown) =>
			failure instanceof PlatformError && failure.code === "not_found"
				? { allowed: false, plans: [] }
				: Promise.reject(failure),
		);
	return Promise.all([user.modelProviders(), plans]);
}

/** What hosted agents can pay with: the saved keys and the connected plans (`HostedCredential`). */
export function useHostedCredentials(enabled = true) {
	const { client } = useApp();
	const auth = useAuth();
	const [credentials, setCredentials] = useState<HostedCredential[] | null>(null);
	useEffect(() => {
		if (!enabled) return;
		return watchModelChanges(isCurrent => {
			readKeysAndPlans(client.user(auth)).then(
				([keys, plans]) => isCurrent() && setCredentials([...keys, ...planCredentials(plans)]),
				() => isCurrent() && setCredentials([]),
			);
		});
	}, [client, auth, enabled]);
	return credentials;
}

export function useNow(intervalMs: number, active = true): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(timer);
	}, [intervalMs, active]);
	return now;
}

export interface SessionsState {
	/** Null until the list first arrives. */
	sessions: SessionSummary[] | null;
	connection: ConnectionState;
	error: PlatformError | null;
}

export interface AccountState {
	/** Null until it was read, and when it could not be. */
	settings: AccountSettings | null;
	error: string | null;
	reading: boolean;
	reload(): void;
	replace(settings: AccountSettings): void;
}

export function useAccount(): AccountState {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [state, setState] = useState<Pick<AccountState, "settings" | "error" | "reading">>({
		settings: null,
		error: null,
		reading: true,
	});
	// A saved replacement also invalidates reads already in flight.
	const asked = useRef(0);

	const reload = useCallback(() => {
		const mine = ++asked.current;
		setState(now => ({ ...now, reading: true }));
		client
			.user(auth)
			.account()
			.then(
				settings => mine === asked.current && setState({ settings, error: null, reading: false }),
				(failure: unknown) =>
					mine === asked.current &&
					setState(now => ({ settings: now.settings, error: explain(failure), reading: false })),
			);
	}, [client, auth, explain]);

	useEffect(() => {
		reload();
		return () => {
			asked.current += 1;
		};
	}, [reload]);

	const replace = useCallback((settings: AccountSettings) => {
		asked.current += 1;
		setState({ settings, error: null, reading: false });
	}, []);
	return { ...state, reload, replace };
}

export interface ModelsState {
	/** Null until it was read, and when it could not be. */
	list: ModelList | null;
	error: string | null;
	reading: boolean;
}

export function useModels(): ModelsState {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [state, setState] = useState<ModelsState>({ list: null, error: null, reading: true });
	useEffect(() => {
		setState({ list: null, error: null, reading: true });
		return watchModelChanges(isCurrent => {
			client
				.user(auth)
				.models()
				.then(
					list => isCurrent() && setState({ list, error: null, reading: false }),
					(failure: unknown) => isCurrent() && setState({ list: null, error: explain(failure), reading: false }),
				);
		});
	}, [client, auth, explain]);
	return state;
}

const NO_SESSIONS: SessionsState = { sessions: null, connection: "connecting", error: null };

/** One live list per client and sign-in, shared by every reader: the app reads it on every page, and each watch is a connection of its own. */
interface SessionsFeed {
	state: SessionsState;
	readers: Set<() => void>;
	stop(): void;
}
const sessionsFeeds = new WeakMap<PlatformClient, Map<AuthResult, SessionsFeed>>();

function joinSessions(
	client: PlatformClient,
	auth: AuthResult,
	explain: (error: unknown) => unknown,
	notify: () => void,
): () => void {
	let feeds = sessionsFeeds.get(client);
	if (!feeds) sessionsFeeds.set(client, (feeds = new Map()));
	let feed = feeds.get(auth);
	if (!feed) {
		const created: SessionsFeed = { state: NO_SESSIONS, readers: new Set(), stop: () => {} };
		const set = (next: Partial<SessionsState>) => {
			created.state = { ...created.state, ...next };
			for (const reader of created.readers) reader();
		};
		created.stop = client.user(auth).watch({
			onSessions: sessions => set({ sessions }),
			onConnection: (connection, error) => {
				if (error) explain(error);
				set({ connection, error: error ?? null });
			},
		});
		feeds.set(auth, created);
		feed = created;
	}
	const joined = feed;
	joined.readers.add(notify);
	return () => {
		joined.readers.delete(notify);
		if (joined.readers.size > 0) return;
		joined.stop();
		feeds.delete(auth);
	};
}

/** The user's agents, live. Signed out, nothing is asked and they stay null. */
export function useSessions(): SessionsState {
	const { client, explain, auth } = useApp();
	const subscribe = useCallback(
		(notify: () => void) => (auth ? joinSessions(client, auth, explain, notify) : () => {}),
		[client, auth, explain],
	);
	const read = useCallback(
		() => (auth ? (sessionsFeeds.get(client)?.get(auth)?.state ?? NO_SESSIONS) : NO_SESSIONS),
		[client, auth],
	);
	return useSyncExternalStore(subscribe, read);
}

/** The ChatGPT connection of a real user; null for the demo user and until it is known. */
export function useChatgpt(): { status: ChatgptStatus | null; error: string | null } {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [status, setStatus] = useState<ChatgptStatus | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		if (auth.profile.demo) return;
		let version = 0;
		const stop = watchModelChanges(() => {
			const mine = ++version;
			client
				.user(auth)
				.chatgpt()
				.then(
					value => {
						if (mine === version) {
							setStatus(value);
							setError(null);
						}
					},
					failure => {
						if (mine === version) setError(explain(failure));
					},
				);
		});
		return () => {
			version++;
			stop();
		};
	}, [client, auth, explain]);
	return { status, error };
}

/** The user's effective Factory limits: read once when the screen opens. `enabled` false asks nothing, as `useItems`. */
export function useFactoryLimits(enabled = true): { value: FactoryLimits | null; error: string | null } {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [limits, setLimits] = useState<{ value: FactoryLimits | null; error: string | null }>({
		value: null,
		error: null,
	});
	useEffect(() => {
		if (!enabled) return;
		let current = true;
		client
			.user(auth)
			.factoryLimits()
			.then(
				value => current && setLimits({ value, error: null }),
				(failure: unknown) => current && setLimits({ value: null, error: explain(failure) }),
			);
		return () => {
			current = false;
		};
	}, [client, auth, explain, enabled]);
	return limits;
}

/** The items that ended in the last `days`, read whenever the period changes (`FinishedItems`). Null until read. */
export function useFinishedItems(days: SummaryDays): { value: FinishedItems | null; error: string | null } {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [read, setRead] = useState<{ value: FinishedItems | null; error: string | null }>({ value: null, error: null });
	useEffect(() => {
		let current = true;
		setRead(held => (held.value?.days === days ? held : { value: null, error: null }));
		client
			.user(auth)
			.finishedItems(days)
			.then(
				value => current && setRead({ value, error: null }),
				(failure: unknown) => current && setRead({ value: null, error: explain(failure) }),
			);
		return () => {
			current = false;
		};
	}, [client, auth, explain, days]);
	return read;
}

const RATES_FRESH_MS = 3_600_000;
const heldRates = new WeakMap<object, { at: number; value: Promise<CostRates> }>();

/**
 * What prices items' cost (`CostRates`), read at most once an hour and shared by every screen. Null until read, or
 * where it could not be. An answer without model prices yet (the server's first read of the catalog) is not kept.
 */
export function useCostRates(): CostRates | null {
	const { client } = useApp();
	const auth = useAuth();
	const [rates, setRates] = useState<CostRates | null>(null);
	useEffect(() => {
		let current = true;
		let held = heldRates.get(client);
		if (!held || Date.now() - held.at > RATES_FRESH_MS) {
			const value = client.user(auth).costRates();
			held = { at: Date.now(), value };
			heldRates.set(client, held);
			value.then(
				read => read.models === null && heldRates.get(client)?.value === value && heldRates.delete(client),
				() => heldRates.get(client)?.value === value && heldRates.delete(client),
			);
		}
		held.value.then(
			value => current && setRates(value),
			() => undefined,
		);
		return () => {
			current = false;
		};
	}, [client, auth]);
	return rates;
}

/** One session's live state, and the way to fetch the part of its timeline before the part held (`SessionStore.loadOlder`). */
export function useSession(sessionId: string): SessionState & { loadOlder(): void } {
	const { client, explain } = useApp();
	const auth = useAuth();
	const store = useMemo(() => createSessionStore(client.session(auth, sessionId)), [client, auth, sessionId]);
	useEffect(() => store.start(), [store]);
	const state = useSyncExternalStore(store.subscribe, store.getState);
	useEffect(() => {
		if (state.error) explain(state.error);
	}, [state.error, explain]);
	return useMemo(() => ({ ...state, loadOlder: store.loadOlder }), [state, store]);
}

const ALLOWANCE_EVERY_MS = 60_000;

/** Refresh after a turn or refusal, and while running time accrues. Hide stale figures after a failed read. */
export function useAllowance(key: unknown = 0, enabled = true): UsageNumbers | null {
	const { client } = useApp();
	const auth = useAuth();
	const [numbers, setNumbers] = useState<UsageNumbers | null>(null);
	useEffect(() => {
		if (!enabled) return;
		let current = true;
		const read = () => {
			client
				.user(auth)
				.allowance()
				.then(
					value => current && setNumbers(value),
					() => current && setNumbers(null),
				);
		};
		read();
		const timer = setInterval(read, ALLOWANCE_EVERY_MS);
		return () => {
			current = false;
			clearInterval(timer);
		};
	}, [client, auth, key, enabled]);
	return numbers;
}

export type AllowanceState =
	/** No limit, or enough left to say nothing. */
	| "plenty"
	/** Less than USAGE_LOW_SHARE of the allowance is left. */
	| "low"
	/** Too little is left for a turn to start. */
	| "used";

export function allowanceState(numbers: UsageNumbers | null, lowShare: number): AllowanceState {
	// With a plan, the month's hosted minutes are the allowance (lib/hosted.ts); a day's limit the operator set still counts.
	const month = monthState(numbers);
	if (month === "used") return "used";
	if (numbers === null || numbers.allowanceSeconds === null || numbers.leftSeconds === null) return month;
	if (numbers.leftSeconds < numbers.startSeconds) return "used";
	return numbers.leftSeconds < numbers.allowanceSeconds * lowShare ? "low" : "plenty";
}

type CatalogId = "claude" | "opencode" | "codex";

/** One machine catalog as read: its options (none where the machine names none), or why it could not be read. */
export interface CatalogRead {
	options?: HarnessOptions;
	reading: boolean;
	error?: string;
	retry(): void;
}

/**
 * Each machine catalog, fetched once per digest: the catalogs read (`Catalogs`), and how one machine agent's read went
 * (`read`). A screen that needs both reads them here once.
 */
export function useCatalogReads(machines: readonly MachineSummary[] | null): {
	catalogs: Catalogs;
	read(machine: MachineSummary | null, id: CatalogId): CatalogRead;
} {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [results, setResults] = useState<Record<string, { options?: HarnessOptions; error?: string }>>({});
	const [retries, setRetries] = useState(0);
	// Asked once per digest, also while a read is under way.
	const asked = useRef(new Set<string>());
	const keyOf = (machineId: string, id: string, digest: string) => `${machineId}/${id}/${digest}`;
	const wanted = (machines ?? []).flatMap(machine =>
		(machine.harnesses ?? [])
			.filter(entry => entry.optionsDigest)
			.map(entry => ({ machineId: machine.machineId, id: entry.id as CatalogId, digest: entry.optionsDigest! })),
	);
	const keys = wanted.map(one => keyOf(one.machineId, one.id, one.digest)).join(" ");
	useEffect(() => {
		for (const one of wanted) {
			const key = keyOf(one.machineId, one.id, one.digest);
			if (asked.current.has(key)) continue;
			asked.current.add(key);
			client
				.user(auth)
				.machineCatalog(one)
				.then(
					options => setResults(now => ({ ...now, [key]: { options: options ?? undefined } })),
					error => setResults(now => ({ ...now, [key]: { error: explain(error) } })),
				);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [client, auth, keys, retries]);
	const catalogs: Catalogs = {};
	for (const one of wanted) {
		const options = results[keyOf(one.machineId, one.id, one.digest)]?.options;
		if (options) (catalogs[one.machineId] ??= {})[one.id] = options;
	}
	const read = (machine: MachineSummary | null, id: CatalogId): CatalogRead => {
		const digest = machine?.harnesses?.find(h => h.id === id)?.optionsDigest;
		if (!machine || !digest) return { reading: false, retry: () => undefined };
		const key = keyOf(machine.machineId, id, digest);
		const result = results[key];
		return {
			options: result?.options,
			reading: !result,
			error: result?.error,
			retry: () => {
				asked.current.delete(key);
				setResults(({ [key]: _dropped, ...rest }) => rest);
				setRetries(n => n + 1);
			},
		};
	};
	return { catalogs, read };
}

/** Fetch each machine catalog once per digest. */
export function useCatalogs(machines: readonly MachineSummary[] | null): Catalogs {
	return useCatalogReads(machines).catalogs;
}
