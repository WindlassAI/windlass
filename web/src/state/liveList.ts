/**
 * A Settings list the user actor keeps and sends again after every change (`UserEvents.schedules`, `.hooks`): read
 * when the card opens, replaced by each change's answer and by each event, and read again after a reconnect, since
 * what was sent while the feed was down is lost.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UserApi, UserFeed } from "../api/client";
import { useApp, useAuth } from "./app";

export interface LiveList<T> {
	list: T[] | null;
	error: string | null;
	reload(): void;
	replace(list: T[]): void;
}

export function useLiveList<T>(
	read: (api: UserApi) => Promise<T[]>,
	event: keyof Pick<UserFeed, "onSchedules" | "onHooks">,
): LiveList<T> {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [state, setState] = useState<{ list: T[] | null; error: string | null }>({ list: null, error: null });
	const asked = useRef(0);
	const reader = useRef(read);
	reader.current = read;

	const reload = useCallback(() => {
		const mine = ++asked.current;
		reader.current(client.user(auth)).then(
			list => mine === asked.current && setState({ list, error: null }),
			(failure: unknown) => mine === asked.current && setState(now => ({ list: now.list, error: explain(failure) })),
		);
	}, [client, auth, explain]);

	const replace = useCallback((list: T[]) => {
		asked.current += 1;
		setState({ list, error: null });
	}, []);

	useEffect(() => {
		reload();
		let connected = false;
		const close = client.user(auth).watch({
			onSessions: () => undefined,
			[event]: (list: T[]) => replace(list),
			onConnection: connection => {
				if (connection !== "connected") return;
				if (connected) reload();
				connected = true;
			},
		});
		return () => {
			asked.current += 1;
			close();
		};
	}, [client, auth, reload, replace, event]);

	return { ...state, reload, replace };
}
