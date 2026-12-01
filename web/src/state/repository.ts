/**
 * A repository of the user's GitHub connection, live: what is saved for it, whether GitHub still lets new agents be
 * launched on it, and the user's sessions on it. The Factory filtered to it reads it for its head and setup card,
 * and so do its own pages (its pull requests and saved settings).
 */
import type { GithubId, GithubRepository, RepositoryView, SavedRepository, SessionSummary } from "@contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { hasReason, type ConnectionState } from "../api/client";
import { repositoryName, sessionsOn } from "../lib/repositories";
import { readTwice } from "../lib/retry";
import { useApp, useAuth } from "./app";
import { useGithub } from "./github";
import { useSessions } from "./hooks";

/** Whether new agents can be launched on the repository, as GitHub says now. */
export type RepositoryAccess =
	| { state: "checking" }
	/** The connection covers it and the connected user may read it. */
	| { state: "usable"; repository: GithubRepository }
	/** It cannot be launched on, and asking again does not change that: `why` says what is in the way. */
	| { state: "unusable"; reason: "github_off" | "github_not_connected" | "github_gone" | "github_denied"; why: string }
	/** GitHub could not be asked: nothing is known either way. */
	| { state: "unknown"; why: string };

export interface RepositoryPage {
	id: GithubId;
	/** "owner/name": GitHub's own once it answered, otherwise as the agents on it or what was saved for it have it. Null when nothing names it. */
	name: string | null;
	/** Null until it was read. */
	view: RepositoryView | null;
	/** Why what is saved could not be read. */
	error: string | null;
	access: RepositoryAccess;
	/** The user's sessions on it, the most recently used first, their work items' among them (`ownAgents` leaves those out); null until the list arrived. */
	sessions: SessionSummary[] | null;
	connection: ConnectionState;
	/** Reads what is saved again. */
	reload(): void;
	/** Takes the page as an action answered it. */
	replace(view: RepositoryView): void;
	/** Asks GitHub again. */
	recheck(): void;
}

const UNUSABLE = ["github_off", "github_not_connected", "github_gone", "github_denied"] as const;

/** Everything a repository's page shows, live: what is saved, what GitHub says, and the agents on it. */
export function useRepository(id: GithubId): RepositoryPage {
	const { client, explain } = useApp();
	const auth = useAuth();
	const github = useGithub();
	const { sessions, connection } = useSessions();
	const [view, setView] = useState<RepositoryView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [access, setAccess] = useState<RepositoryAccess>({ state: "checking" });
	const [asked, setAsked] = useState(0);
	const reading = useRef(0);

	const reload = useCallback(() => {
		const mine = ++reading.current;
		readTwice(() => client.user(auth).repository(id)).then(
			next => {
				if (mine !== reading.current) return;
				setView(next);
				setError(null);
			},
			(failure: unknown) => mine === reading.current && setError(explain(failure)),
		);
	}, [client, auth, explain, id]);

	const connected = github.enabled ? (github.status === null ? null : (github.status.connection?.connectedAt ?? 0)) : 0;
	useEffect(() => {
		setView(null);
		setError(null);
		reload();
		return () => {
			reading.current += 1;
		};
	}, [reload, connected]);

	// GitHub is asked when the page opens, when the connection changes, and when the user asks again.
	const connectionError = github.status === null ? github.error : null;
	// `asked` is not read here: a change of it is when to ask again.
	useEffect(() => {
		if (!github.enabled) {
			setAccess({
				state: "unusable",
				reason: "github_off",
				why: "This deployment has no GitHub App any more, so no agent can be launched on a repository of GitHub's here.",
			});
			return;
		}
		// Until the connection is known there is nothing to ask with; when it could not be read, nothing is known.
		if (connected === null) {
			setAccess(connectionError === null ? { state: "checking" } : { state: "unknown", why: connectionError });
			return;
		}
		if (connected === 0) {
			setAccess({
				state: "unusable",
				reason: "github_not_connected",
				why: "GitHub is not connected, so no agent can be launched on it.",
			});
			return;
		}
		let current = true;
		setAccess({ state: "checking" });
		client
			.user(auth)
			.githubRepository(id)
			.then(
				repository => current && setAccess({ state: "usable", repository }),
				(failure: unknown) => {
					if (!current) return;
					const reason = UNUSABLE.find(code => hasReason(failure, code));
					setAccess(
						reason ? { state: "unusable", reason, why: explain(failure) } : { state: "unknown", why: explain(failure) },
					);
				},
			);
		return () => {
			current = false;
		};
	}, [client, auth, explain, id, github.enabled, connected, connectionError, asked]);

	const mine = sessions === null ? null : sessionsOn(sessions, id);
	const newest = mine?.reduce<SessionSummary | null>(
		(found, session) => (found === null || session.createdAt > found.createdAt ? session : found),
		null,
	)?.repository;
	const name =
		access.state === "usable"
			? repositoryName(access.repository)
			: newest
				? repositoryName(newest)
				: (view?.name ?? null);
	const reloadGithub = github.reload;
	const recheck = useCallback(() => {
		// Without the connection there is nothing to ask GitHub with: that is read again first.
		if (connectionError !== null) reloadGithub();
		setAsked(count => count + 1);
	}, [connectionError, reloadGithub]);
	return { id, name, view, error, access, sessions: mine, connection, reload, replace: setView, recheck };
}

/** The repositories something is saved for: asked when the screen opens and when a session is added or deleted. Empty until they arrive, or where they could not be read. */
export function useSavedRepositories(sessions: readonly SessionSummary[] | null): SavedRepository[] {
	const { client } = useApp();
	const auth = useAuth();
	const [saved, setSaved] = useState<SavedRepository[]>([]);
	const known = sessions?.length ?? -1;
	// `known` is not read here: a change of it is when to ask again.
	useEffect(() => {
		let current = true;
		client
			.user(auth)
			.savedRepositories()
			.then(
				list => current && setSaved(list),
				// The list of agents does not depend on it: without it, the line is left out.
				() => current && setSaved([]),
			);
		return () => {
			current = false;
		};
	}, [client, auth, known]);
	return saved;
}
