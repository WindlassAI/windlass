import { AsyncLocalStorage } from "node:async_hooks";

/** The time (epoch ms) by which the work under way must end, where a caller set one (`withDeadline`). */
const deadlines = new AsyncLocalStorage<number>();

/** What the deadlines are measured with; checks set their own (`setDeadlineClock`). */
let clock: () => number = Date.now;

/** The time deadlines are measured against: github/app.ts and github/git.ts read it here, not from a clock of their own. */
export function now(): number {
	return clock();
}

/** For checks: measures deadlines with `next` from now on, or with the system clock again when it is absent. */
export function setDeadlineClock(next?: () => number): void {
	clock = next ?? Date.now;
}

/**
 * The least one cleanup step (a token's revoke, a transport directory's removal) is given under a deadline, and the
 * most it runs past it: it runs outside the deadline (`withoutDeadline`), on its usual limit while that much time is
 * left, and on this once it is not.
 */
export const CLEANUP_MS = 5_000;

/**
 * Runs `step` with a deadline every GitHub call (github/app.ts `request`) and git command in a sandbox (github/git.ts)
 * under it is held to, however many it makes: each gets what is left, and none starts once nothing is left, except
 * cleanup, which runs on `CLEANUP_MS` of its own. An outer deadline that ends sooner still holds, but for cleanup
 * (`withoutDeadline`), which drops every deadline so that a token is revoked and the sandbox cleared even late.
 */
export function withDeadline<T>(deadline: number, step: () => Promise<T>): Promise<T> {
	const outer = deadlines.getStore();
	return deadlines.run(outer === undefined ? deadline : Math.min(outer, deadline), step);
}

/**
 * Runs cleanup outside every deadline the work is held to, so that a revoke or a removal still happens once one has
 * passed. `step` is given the limit it keeps to: `otherwise`, or under a deadline what is left of it, never less than
 * `CLEANUP_MS`.
 */
export function withoutDeadline<T>(otherwise: number, step: (limitMs: number) => Promise<T>): Promise<T> {
	const limitMs = deadlines.getStore() === undefined ? otherwise : Math.max(CLEANUP_MS, timeLeft(otherwise));
	return deadlines.exit(() => step(limitMs));
}

/** The deadline the current work is held to, if any. */
export function currentDeadline(): number | undefined {
	return deadlines.getStore();
}

/** `ms`, or less when the current deadline comes sooner: what a step may take now (0 or below when nothing is left). */
export function timeLeft(ms: number): number {
	const deadline = deadlines.getStore();
	return deadline === undefined ? ms : Math.min(ms, deadline - now());
}
