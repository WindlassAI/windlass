import { checkGeneration } from "../../auth.js";
import type { Caller } from "../../tokens.js";

/**
 * How long a token generation read from the user's actor is trusted before the session asks again.
 *
 * Sign out everywhere bumps the generation in `user` and then pushes it to each of the user's sessions
 * (`internalDisconnectRevoked`, retried by `user` when a session cannot be reached). So a token issued before
 * a sign-out everywhere is refused by a session:
 * - at once, when the push has arrived: the push raises the floor below which every token is refused;
 * - at most this long after the sign-out, when the push did not arrive: a read that started before the bump
 *   is trusted only until this long after it started, and the next request then asks `user` again.
 */
export const GENERATION_TTL_MS = 30_000;

/**
 * The user's current token generation, as one session knows it, so that a session's reads do not each cost a
 * call to the user's actor. Lives in the session's memory only; a woken session starts by asking.
 */
export class TokenGenerations {
	/** The highest generation heard, from a read or a push; -1 before either. */
	private known = -1;
	/** When the last read whose answer is in `known` started; a push does not move it. */
	private readAt = Number.NEGATIVE_INFINITY;
	/** The read under way, shared by the requests that arrive while it runs. */
	private reading: { startedAt: number; answer: Promise<number> } | null = null;

	constructor(private readonly now: () => number = Date.now) {}

	/** The push from sign out everywhere: tokens older than `generation` are refused from now on. */
	revoked(generation: number): void {
		if (Number.isSafeInteger(generation)) this.known = Math.max(this.known, generation);
	}

	/**
	 * Throws `invalid_token` unless the caller's token is of the current generation, as `checkGeneration` does.
	 * Asks `read` (the user's actor) only when the known generation is older than the TTL, or when the token
	 * is newer than it (a sign-in after a sign out everywhere whose push has not arrived here).
	 */
	async check(caller: Caller, read: () => Promise<number>): Promise<void> {
		if (caller.kind !== "user") return;
		// Older than a generation heard: refused without asking, however fresh the last read.
		if (caller.generation < this.known) return checkGeneration(caller, this.known);
		if (caller.generation === this.known && this.fresh(this.readAt)) return;
		let current = await this.ask(read, false);
		// A shared read may have started before the sign-in that made this token: ask once more on our own.
		if (caller.generation > current) current = await this.ask(read, true);
		checkGeneration(caller, current);
	}

	private fresh(startedAt: number): boolean {
		return this.now() - startedAt < GENERATION_TTL_MS;
	}

	private ask(read: () => Promise<number>, own: boolean): Promise<number> {
		// A read started longer ago than the TTL could answer from before a bump the TTL promises to catch.
		if (!own && this.reading && this.fresh(this.reading.startedAt)) return this.reading.answer;
		const startedAt = this.now();
		const answer = read().then(generation => {
			if (Number.isSafeInteger(generation)) {
				// A push that arrived while reading may be newer than the answer: the floor never goes down.
				this.known = Math.max(this.known, generation);
				this.readAt = Math.max(this.readAt, startedAt);
			}
			return this.known;
		});
		const reading = { startedAt, answer };
		this.reading = reading;
		const clear = () => {
			if (this.reading === reading) this.reading = null;
		};
		answer.then(clear, clear);
		return answer;
	}
}
