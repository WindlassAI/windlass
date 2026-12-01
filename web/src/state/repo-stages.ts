/**
 * The onboarding stage of every repository the user set up, in one call (`repositoryStages`): what the Factory's
 * setup rows, its onboarding card and the bar's needs-you count read. Read once for the whole app, it is asked
 * when the list of agents grows or shrinks, when asked to (`refresh`: a setup was started, or the Factory shows
 * everything again), every little while as long as a setup runs, so its step moves on and the row leaves when it
 * ends, and now and then while a guide waits for review, so a merged one turns the row ready.
 */
import type { RepositoryStage, SessionSummary } from "@contract";
import { useCallback, useEffect, useState } from "react";
import { useApp } from "./app";

/** How often a running setup is asked about again. */
const RUNNING_POLL_MS = 10_000;
/** How often a guide that waits for review is: its pull request is merged on the code host, unannounced. */
const REVIEW_POLL_MS = 60_000;

export interface RepositoryStages {
	/** Null until the stages first arrive, and where Repo setup is off (`enabled` false). */
	list: RepositoryStage[] | null;
	/** Asks again now. */
	refresh(): void;
}

export function useRepositoryStages(enabled: boolean, sessions: readonly SessionSummary[] | null): RepositoryStages {
	const { client, auth } = useApp();
	const [list, setList] = useState<RepositoryStage[] | null>(null);
	const [asked, setAsked] = useState(0);
	const refresh = useCallback(() => setAsked(count => count + 1), []);
	const known = sessions?.length ?? -1;
	const poll = list?.some(stage => stage.stage === "running")
		? RUNNING_POLL_MS
		: list?.some(stage => stage.stage === "review")
			? REVIEW_POLL_MS
			: null;

	// `known` and `asked` are not read here: a change of either is when to ask again.
	useEffect(() => {
		if (!enabled || !auth) {
			setList(null);
			return;
		}
		let current = true;
		client
			.user(auth)
			.repositoryStages()
			.then(
				next => current && setList(next),
				// A failed ask keeps the last list: the rows are an extra, and its polling goes on.
				() => {},
			);
		return () => {
			current = false;
		};
	}, [client, auth, enabled, known, asked]);

	useEffect(() => {
		if (!enabled || poll === null) return;
		const timer = window.setInterval(refresh, poll);
		return () => window.clearInterval(timer);
	}, [enabled, poll, refresh]);

	return { list, refresh };
}
