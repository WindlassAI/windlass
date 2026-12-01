/**
 * What Pro costs, as the payment provider's products charge it: the provider is the one place a price is set, so the
 * plans the server shows cannot disagree with what checkout asks.
 *
 * The prices are read in the background and kept in memory: once at start (index.ts), and again when a request finds
 * them older than the refresh interval. A request never waits for the provider and never fails because of it. When a
 * read fails, the last prices read stay; before any read has worked, the prices in plans.ts are shown, and one warning
 * says that they may differ from checkout. Everything else of a plan (minutes, machines, sizes, overage, caps) is the
 * platform's own and stays as plans.ts has it.
 */

import type { PlanInfo } from "../contract.js";
import { PLAN_LIST } from "./plans.js";
import type { ProPrices } from "./provider.js";

/** How long prices read are kept before they are read again, and how soon a failed read is tried again. */
export const PRICE_REFRESH_MS = 60 * 60_000;
export const PRICE_RETRY_MS = 5 * 60_000;

export interface PlanPricesOptions {
	now?: () => number;
	warn?: (message: string) => void;
}

export class PlanPrices {
	private good: ProPrices | null = null;
	private attemptedAt: number | null = null;
	private lastOk = false;
	private inFlight: Promise<void> | null = null;
	private warned = false;
	private readonly now: () => number;
	private readonly warn: (message: string) => void;

	constructor(
		private readonly read: () => Promise<ProPrices>,
		options: PlanPricesOptions = {},
	) {
		this.now = options.now ?? Date.now;
		this.warn = options.warn ?? (message => console.warn(message));
	}

	/** The plans to show, with Pro's prices as last read. Starts a background read when they are due. */
	plans(): PlanInfo[] {
		if (this.due()) void this.refresh();
		const prices = this.good;
		if (prices === null) return PLAN_LIST;
		return PLAN_LIST.map(plan => (plan.id === "pro" ? { ...plan, ...prices } : plan));
	}

	/** Reads the prices now, unless a read is already running. Never rejects. */
	refresh(): Promise<void> {
		this.inFlight ??= this.load().finally(() => {
			this.inFlight = null;
		});
		return this.inFlight;
	}

	private due(): boolean {
		if (this.inFlight !== null) return false;
		if (this.attemptedAt === null) return true;
		return this.now() - this.attemptedAt >= (this.lastOk ? PRICE_REFRESH_MS : PRICE_RETRY_MS);
	}

	private async load(): Promise<void> {
		this.attemptedAt = this.now();
		try {
			const prices = await this.read();
			if (!Number.isSafeInteger(prices.monthlyCents) || prices.monthlyCents <= 0)
				throw new Error("the monthly price is not usable");
			this.good = {
				monthlyCents: prices.monthlyCents,
				yearlyCents:
					prices.yearlyCents !== null && Number.isSafeInteger(prices.yearlyCents) && prices.yearlyCents > 0
						? prices.yearlyCents
						: null,
			};
			this.lastOk = true;
		} catch (error) {
			this.lastOk = false;
			// Once is enough: the read is retried quietly, and the shown prices change as soon as one works.
			if (this.good === null && !this.warned) {
				this.warned = true;
				const reason = error instanceof Error ? error.message : "unknown error";
				this.warn(
					`[wlp] WARNING: Pro's price could not be read from the billing provider (${reason}); showing the prices in billing/plans.ts, which may differ from what checkout charges.`,
				);
			}
		}
	}
}
