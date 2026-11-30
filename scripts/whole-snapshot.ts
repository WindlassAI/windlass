// A session's snapshot with its whole timeline, for checks that look at everything a session stored.
import type { SessionSnapshot, TimelineItem, TimelinePage } from "../server/src/contract.js";

interface PagedSession {
	snapshot(): Promise<SessionSnapshot>;
	timelineBefore(input: { before: number }): Promise<TimelinePage>;
}

/** `snapshot()` carries the newest page of a long timeline. This reads the pages before it too and puts them in front. */
export async function wholeSnapshot(session: PagedSession): Promise<SessionSnapshot> {
	const snapshot = await session.snapshot();
	const pages: TimelineItem[][] = [];
	for (let older = snapshot.olderBefore; older !== null; ) {
		const page = await session.timelineBefore({ before: older });
		pages.unshift(page.items);
		older = page.olderBefore;
	}
	if (pages.length === 0) return snapshot;
	const { earlier: _, ...rest } = snapshot;
	return { ...rest, timeline: [...pages.flat(), ...snapshot.timeline], olderBefore: null };
}
