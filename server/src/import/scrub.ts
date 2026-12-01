/**
 * What a restored actor's singleton row must not carry: the live state of the stack it came from. A restored session is
 * idle with no sandbox and no timer; a restored item has no schedule id. Browser-safe and pure.
 */

type Json = Record<string, unknown>;

/**
 * A session's `meta` as a restore writes it: idle, no turn, no sandbox, no idle-check schedule, no meter, no setup or
 * copy in progress. A turn that was running is recorded as interrupted. Title, place, harness, model, repository,
 * origin, pull request, verification and the backup (whose bucket copy the next turn restores from) are kept.
 */
export function scrubSessionMeta(meta: Json): Json {
	const running = meta.status !== "idle";
	const out: Json = {
		...meta,
		status: "idle",
		run: null,
		turnStartedAt: null,
		sandboxId: null,
		sandbox: "none",
		ownDataSandbox: null,
		cloned: false,
		idleCheck: null,
		meter: null,
		meterAsked: null,
		unsettled: [],
		setupRunning: null,
		unpushed: null,
	};
	if (running) out.lastOutcome = "interrupted";
	for (const field of ["pauseNow", "pendingCopy", "secretRequest"]) delete out[field];
	return out;
}
