import { AsyncLocalStorage } from "node:async_hooks";

/** The time (epoch ms) by which the work under way must end, where a caller set one (`withDeadline`). */
const deadlines = new AsyncLocalStorage<number>();

/**
 * Runs `step` with a deadline every GitHub call (github/app.ts `request`) and git command in a sandbox (github/git.ts)
 * under it is held to, however many it makes: each gets what is left, and none starts once nothing is. An outer
 * deadline that ends sooner still holds.
 */
export function withDeadline<T>(deadline: number, step: () => Promise<T>): Promise<T> {
	const outer = deadlines.getStore();
	return deadlines.run(outer === undefined ? deadline : Math.min(outer, deadline), step);
}

/** The deadline the current work is held to, if any. */
export function currentDeadline(): number | undefined {
	return deadlines.getStore();
}

/** `ms`, or less when the current deadline comes sooner: what a step may take now (0 or below when nothing is left). */
export function timeLeft(ms: number): number {
	const deadline = deadlines.getStore();
	return deadline === undefined ? ms : Math.min(ms, deadline - Date.now());
}
