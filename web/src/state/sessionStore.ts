/**
 * Reduce one session feed, batch notifications per frame and recover missing timeline items from a snapshot.
 *
 * A snapshot holds the newest part of a long timeline. The store keeps what it was given (`Loaded`: the stored
 * items and the streaming output, in the order applied), so that an earlier page can be put in front and the
 * view folded again from its first item. Earlier pages stay through a reconnect whose snapshot joins what is held.
 */
import type {
	OthersTextQuestion,
	PendingQuestion,
	SandboxProfile,
	SecretRequest,
	SessionSnapshot,
	SessionSummary,
	TimelineItem,
} from "@contract";
import type { ConnectionState, PlatformError, SessionApi } from "../api/client";
import {
	applyDelta,
	applyItem,
	emptyView,
	fromLoaded,
	isItem,
	withOlder,
	type Loaded,
	type SessionView,
} from "../lib/timeline";

/** The most streaming output kept for folding again; the oldest goes first. A turn's goes when the turn ends. */
const MAX_HELD_DELTAS = 5_000;

export interface SessionState {
	/** "loading" until the first snapshot; "missing" when there is no such session; "failed" when it cannot be opened. */
	phase: "loading" | "ready" | "missing" | "failed";
	/** The last known owner of a deleted agent, when its summary was available. */
	missingSection?: "factory" | "home";
	connection: ConnectionState;
	error: PlatformError | null;
	summary: SessionSummary | null;
	profile: SandboxProfile | null;
	view: SessionView;
	/**
	 * The items stored before the part `view` holds: "none" when it holds them all, "more" when `loadOlder` has a
	 * page to fetch, "loading" while one is on its way, "failed" when the last one could not be read (`loadOlder` tries again).
	 */
	older: "none" | "more" | "loading" | "failed";
	question: PendingQuestion | null;
	/** Counts the turns that ended while the session was open: the changes list reloads when it moves. */
	turnsEnded: number;
	machine: SessionSnapshot["machine"];
	/** Personal sessions hold this request until the next turn. Builders ask on the item. */
	secretRequest: (SecretRequest & { id: string }) | null;
	/** A personal session's open question about text from someone else, until the person answers it. */
	othersText: OthersTextQuestion | null;
}

/** The open question about text from someone else once `item` is in: asked by its line, closed by the line with the answer. */
export function othersTextAfter(open: SessionState["othersText"], item: TimelineItem): SessionState["othersText"] {
	if (item.kind !== "platform" || !item.othersText) return open;
	const { answer, ...question } = item.othersText;
	return answer ? null : question;
}

/** The open secret request once `item` is in: asked by its line, closed by a turn that starts (a message that steers leaves it). */
export function secretRequestAfter(
	open: SessionState["secretRequest"],
	item: TimelineItem,
	summary: SessionSummary | null,
): SessionState["secretRequest"] {
	if (item.kind === "platform" && item.secretRequest)
		return summary?.item
			? null
			: {
					id: item.secretRequest.id,
					name: item.secretRequest.name,
					why: item.secretRequest.why,
					...(item.secretRequest.notice !== undefined && { notice: item.secretRequest.notice }),
				};
	if (item.kind === "user" && item.steer !== true) return null;
	return open;
}

export interface SessionStore {
	getState(): SessionState;
	subscribe(listener: () => void): () => void;
	start(): () => void;
	/** Fetches the page before the part held and puts it in front. Does nothing when none is left or one is on its way. */
	loadOlder(): void;
}

const frame = (run: () => void): void => {
	if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
	else setTimeout(run, 0);
};

export function createSessionStore(api: SessionApi): SessionStore {
	let state: SessionState = {
		phase: "loading",
		connection: "connecting",
		error: null,
		summary: null,
		profile: null,
		view: emptyView(),
		older: "none",
		question: null,
		turnsEnded: 0,
		machine: undefined,
		secretRequest: null,
		othersText: null,
	};
	const listeners = new Set<() => void>();
	let scheduled = false;
	let resyncing = false;
	let loaded: Loaded = { entries: [], earlier: undefined, windlassSessionId: null };
	/** Where the next earlier page ends (`olderBefore`), and the one being fetched. */
	let olderBefore: number | null = null;
	let fetching: number | null = null;
	let deltas = 0;
	/** The number each streaming output held was applied at (`SessionView.nextId`): folding again from the first one's keeps the ids. */
	const appliedAt = new WeakMap<object, number>();
	const refold = (): SessionView => {
		const firstDelta = loaded.entries.find(entry => !isItem(entry));
		return fromLoaded(loaded, (firstDelta && appliedAt.get(firstDelta)) ?? 1);
	};
	const olderState = (): SessionState["older"] =>
		olderBefore === null ? "none" : fetching === olderBefore ? "loading" : "more";

	// A snapshot after a reconnect holds the newest part again. Earlier pages stay in front of it when it joins
	// what is held; with items missing in between, only the snapshot's part is whole.
	const afterSnapshot = (snapshot: SessionSnapshot): void => {
		const held = loaded.entries.filter(isItem);
		const first = snapshot.timeline[0]?.seq;
		const from = held[0]?.seq;
		const to = held.at(-1)?.seq;
		const joins =
			state.phase === "ready" &&
			first !== undefined &&
			from !== undefined &&
			to !== undefined &&
			from < first &&
			to + 1 >= first;
		const front = joins ? held.filter(item => item.seq < first) : [];
		loaded = {
			entries: [...front, ...snapshot.timeline, ...snapshot.pending],
			earlier: joins ? loaded.earlier : snapshot.earlier,
			windlassSessionId: snapshot.windlassSessionId,
		};
		if (!joins) olderBefore = snapshot.olderBefore;
		deltas = snapshot.pending.length;
	};

	const keep = (entry: Loaded["entries"][number]): void => {
		loaded.entries.push(entry);
		if (isItem(entry)) {
			// The ending closes what the turn's streaming output left open: nothing of it is needed again.
			if (entry.kind === "turn.ended") dropDeltas(delta => delta.turn === entry.turn);
			return;
		}
		appliedAt.set(entry, state.view.nextId);
		deltas += 1;
		if (deltas > MAX_HELD_DELTAS) {
			let extra = deltas - MAX_HELD_DELTAS + 500;
			dropDeltas(() => extra-- > 0);
		}
	};
	const dropDeltas = (drop: (delta: Exclude<Loaded["entries"][number], { seq: number }>) => boolean): void => {
		loaded.entries = loaded.entries.filter(entry => isItem(entry) || !drop(entry));
		deltas = loaded.entries.reduce((count, entry) => (isItem(entry) ? count : count + 1), 0);
	};

	const set = (patch: Partial<SessionState>) => {
		state = { ...state, ...patch };
		if (scheduled) return;
		scheduled = true;
		frame(() => {
			scheduled = false;
			for (const listener of listeners) listener();
		});
	};

	return {
		getState: () => state,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		start() {
			return api.open({
				onSnapshot(snapshot) {
					resyncing = false;
					afterSnapshot(snapshot);
					set({
						phase: "ready",
						error: null,
						summary: snapshot.summary,
						profile: snapshot.profile,
						view: refold(),
						older: olderState(),
						question: snapshot.question ?? null,
						machine: snapshot.machine,
						secretRequest: snapshot.summary.item ? null : (snapshot.secretRequest ?? null),
						othersText: snapshot.summary.item ? null : (snapshot.othersText ?? null),
					});
				},
				onItem(item) {
					if (state.phase !== "ready") return;
					const view = applyItem(state.view, item);
					if (view === state.view) return;
					keep(item);
					set({
						view,
						turnsEnded: item.kind === "turn.ended" ? state.turnsEnded + 1 : state.turnsEnded,
						secretRequest: secretRequestAfter(state.secretRequest, item, state.summary),
						othersText: othersTextAfter(state.othersText, item),
					});
					// Items were lost between the last one and this one: rebuild from a fresh snapshot.
					if (view.gap && !resyncing) {
						resyncing = true;
						api.resync();
					}
				},
				onDelta(delta) {
					if (state.phase !== "ready") return;
					keep(delta);
					set({ view: applyDelta(state.view, delta) });
				},
				onSummary(summary) {
					set({ summary });
				},
				onQuestion(question) {
					set({ question });
				},
				onMachine(machine) {
					set({ machine });
				},
				onConnection(connection, error) {
					if (connection !== "failed") {
						set({ connection });
						return;
					}
					if (error?.code === "not_found") {
						const missingSection = state.summary?.item ? "factory" : state.summary ? "home" : state.missingSection;
						set({ connection, error, phase: "missing", missingSection, summary: null, question: null });
					} else {
						set({ connection, error: error ?? null, phase: state.phase === "ready" ? "ready" : "failed" });
					}
				},
			});
		},
		loadOlder() {
			const before = olderBefore;
			if (state.phase !== "ready" || before === null || fetching === before) return;
			fetching = before;
			set({ older: "loading" });
			api.timelineBefore(before).then(
				page => {
					if (fetching === before) fetching = null;
					// A snapshot that arrived meanwhile replaced what is held: the page belongs in front of nothing.
					if (olderBefore !== before) return;
					loaded = withOlder(loaded, page);
					olderBefore = page.olderBefore;
					set({ view: refold(), older: olderState() });
				},
				() => {
					if (fetching === before) fetching = null;
					if (olderBefore === before) set({ older: "failed" });
				},
			);
		},
	};
}
