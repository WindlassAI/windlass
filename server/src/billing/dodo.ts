/**
 * Dodo Payments, as the billing provider (WLP_BILLING_PROVIDER=dodo). The pages followed, fetched 2026-11-23:
 *
 *   API base and keys    https://docs.dodopayments.com/api-reference/introduction.md
 *                        test mode https://test.dodopayments.com, live mode https://live.dodopayments.com;
 *                        `Authorization: Bearer <key>`, a test key refused by live and the other way round
 *   checkout             https://docs.dodopayments.com/api-reference/checkout-sessions/create.md
 *                        https://docs.dodopayments.com/developer-resources/checkout-session.md
 *                        https://docs.dodopayments.com/developer-resources/subscription-integration-guide.md
 *                        POST /checkouts { product_cart: [{ product_id, quantity }], customer?, return_url, metadata }
 *                        answers { session_id, checkout_url }; a subscription product in the cart is a subscription
 *   checkout status      https://docs.dodopayments.com/api-reference/checkout-sessions/get-checkouts.md
 *                        GET /checkouts/{id} returns created_at and payment status. Default sessions last 24 hours.
 *   create customer      https://docs.dodopayments.com/api-reference/customers/create-customer.md
 *                        POST /customers { name, email, metadata } answers { customer_id, ... }
 *   customer portal      https://docs.dodopayments.com/api-reference/customers/create-customer-portal-session.md
 *                        POST /customers/{customer_id}/customer-portal/session?return_url=… answers { link }
 *   product price        https://docs.dodopayments.com/api-reference/products/get-products-1.md (fetched 2026-12-01)
 *                        GET /products/{id} answers { product_id, is_recurring, price, ... }; a subscription's price is
 *                        { type: "recurring_price", price, currency, payment_frequency_interval, payment_frequency_count,
 *                        discount_bps?, ... }, `price` "in the lowest denomination of the currency (e.g., cents for USD)"
 *                        and the interval one of Day, Week, Month, Year; a subscription with an associated meter (the
 *                        monthly Pro product, docs/billing.md) is { type: "usage_based_price", fixed_price, ... } instead
 *   metadata             https://docs.dodopayments.com/api-reference/metadata.md
 *                        string values; "Webhook payloads include the metadata of the object"
 *   webhooks             https://docs.dodopayments.com/developer-resources/webhooks.md (Standard Webhooks)
 *                        https://docs.dodopayments.com/developer-resources/webhooks/intents/webhook-events-guide.md
 *                        https://docs.dodopayments.com/developer-resources/webhooks/intents/subscription.md
 *                        envelope { business_id, type, timestamp, data }; the Subscription object as
 *                        https://docs.dodopayments.com/api-reference/subscriptions/get-subscriptions.md has it
 *   usage                https://docs.dodopayments.com/features/usage-based-billing/meters.md
 *                        https://docs.dodopayments.com/features/usage-based-billing/event-ingestion.md
 *                        https://docs.dodopayments.com/api-reference/usage-events/ingest-events.md
 *                        POST /events/ingest { events: [{ event_id, customer_id, event_name, timestamp, metadata }] };
 *                        "Subsequent requests with existing `event_id` values are ignored (idempotent behavior)"
 *
 * Nothing of a customer but their id is logged or kept: no name, email, card or address.
 */

import type { BillingPeriod } from "../contract.js";
import {
	BillingProviderError,
	type BillingEvent,
	type BillingProvider,
	type CheckoutInput,
	type ProPrices,
	type UsageReport,
} from "./provider.js";
import { verify } from "./standard-webhooks.js";

export interface DodoSettings {
	apiKey: string;
	webhookSecret: string;
	environment: "test_mode" | "live_mode";
	/** The subscription products for Pro, billed monthly and yearly. */
	products: Record<BillingPeriod, string>;
	/** The event name the overage meter counts (its "Event Name"), summed over the `minutes` property. */
	meterEvent: string;
}

/** The metadata key the checkout puts the account in, which Dodo carries to the subscription and its webhooks. */
export const UID_KEY = "wlp_uid";

export function dodoBaseUrl(environment: DodoSettings["environment"]): string {
	return environment === "live_mode" ? "https://live.dodopayments.com" : "https://test.dodopayments.com";
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** A subscription as Dodo's webhooks carry it in `data` (payload_type "Subscription"); only what is read. */
interface DodoSubscription {
	payload_type?: string;
	subscription_id?: string;
	status?: "pending" | "active" | "on_hold" | "paused" | "cancelled" | "failed" | "expired" | "past_due";
	product_id?: string;
	customer?: { customer_id?: string; metadata?: Record<string, unknown> };
	metadata?: Record<string, unknown>;
	created_at?: string;
	previous_billing_date?: string;
	next_billing_date?: string;
	cancel_at_next_billing_date?: boolean;
	payment_frequency_interval?: "Day" | "Week" | "Month" | "Year";
}

/** A payment (payload_type "Payment"); only what is read. */
interface DodoPayment {
	payload_type?: string;
	payment_id?: string;
	subscription_id?: string | null;
	customer?: { customer_id?: string; metadata?: Record<string, unknown> };
	metadata?: Record<string, unknown>;
}

/** A product's price as GET /products/{id} answers it; only what is read. */
interface DodoProductPrice {
	type?: string;
	price?: unknown;
	/** The usage-based variant's fixed part: what each period charges before metered usage. */
	fixed_price?: unknown;
	currency?: unknown;
	payment_frequency_interval?: unknown;
	payment_frequency_count?: unknown;
	discount_bps?: unknown;
}

/**
 * The price a subscription product charges for one billing period, in US cents: what a checkout for it asks. Null when
 * the product is not a USD subscription billed once every `period` (a yearly product may also be billed every 12
 * months): the plan's price is then unknown rather than a wrong number. A product with a meter is priced at its fixed
 * part, since its metered usage is the overage that plans.ts prices. A discount set on the product is taken off, as
 * Dodo takes it off at checkout.
 */
export function dodoPeriodPrice(product: unknown, period: BillingPeriod): number | null {
	const price = (
		typeof product === "object" && product !== null ? (product as { price?: unknown }).price : null
	) as DodoProductPrice | null;
	if (typeof price !== "object" || price === null) return null;
	const amount =
		price.type === "recurring_price" ? price.price : price.type === "usage_based_price" ? price.fixed_price : null;
	if (price.currency !== "USD") return null;
	if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) return null;
	const interval = price.payment_frequency_interval;
	const count = price.payment_frequency_count;
	const once =
		period === "month"
			? interval === "Month" && count === 1
			: (interval === "Year" && count === 1) || (interval === "Month" && count === 12);
	if (!once) return null;
	const discount = price.discount_bps;
	if (discount === undefined || discount === null) return amount;
	if (typeof discount !== "number" || !Number.isInteger(discount) || discount < 0 || discount > 10_000) return null;
	return Math.round((amount * (10_000 - discount)) / 10_000);
}

const ACTIVE_TYPES = new Set(["subscription.active", "subscription.renewed", "subscription.unpaused"]);
const CHANGED_TYPES = new Set(["subscription.updated", "subscription.plan_changed"]);
const FAILED_TYPES = new Set(["subscription.on_hold", "subscription.past_due"]);
const ENDED_TYPES = new Set(["subscription.cancelled", "subscription.expired", "subscription.failed"]);

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);
const time = (value: unknown) => {
	const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
	return Number.isFinite(ms) ? ms : null;
};

export class DodoProvider implements BillingProvider {
	readonly name = "dodo";
	private readonly base: string;

	constructor(
		private readonly settings: DodoSettings,
		private readonly fetchImpl: Fetch = fetch,
		base?: string,
	) {
		this.base = base ?? dodoBaseUrl(settings.environment);
	}

	private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
		const response = await this.fetchImpl(`${this.base}${path}`, {
			method,
			headers: { authorization: `Bearer ${this.settings.apiKey}`, "content-type": "application/json" },
			...(body !== undefined && { body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(20_000),
		});
		const raw = await response.text();
		if (!response.ok) {
			// Only the provider's own error code, never the message: it may repeat what was sent.
			let code = "";
			try {
				code = text((JSON.parse(raw) as { code?: unknown }).code) ?? "";
			} catch {
				/* not JSON */
			}
			throw new BillingProviderError(response.status, code.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 64));
		}
		return (raw === "" ? {} : JSON.parse(raw)) as T;
	}

	async createCustomer(uid: string, email: string): Promise<string> {
		const answer = await this.call<{ customer_id?: string }>("POST", "/customers", {
			name: uid,
			email,
			metadata: { [UID_KEY]: uid },
		});
		const id = text(answer.customer_id);
		if (!id) throw new BillingProviderError(502, "no_customer_id");
		return id;
	}

	async createCheckout(input: CheckoutInput): Promise<{ id: string; url: string }> {
		const answer = await this.call<{ session_id?: string; checkout_url?: string | null }>("POST", "/checkouts", {
			product_cart: [{ product_id: this.settings.products[input.period], quantity: 1 }],
			customer: { customer_id: input.customerId },
			return_url: input.returnUrl,
			metadata: { [UID_KEY]: input.uid },
		});
		const id = text(answer.session_id);
		if (!id) throw new BillingProviderError(502, "no_checkout_id");
		const url = text(answer.checkout_url);
		if (!url || !url.startsWith("https://")) throw new BillingProviderError(502, "no_checkout_url");
		return { id, url };
	}

	async checkoutReplaceable(session: string, now: number): Promise<boolean> {
		// Dodo has no checkout void endpoint. An in-flight or successful payment still needs its webhook.
		const status = await this.call<{
			id: string;
			created_at: string;
			payment_id: string | null;
			payment_status: string | null;
		}>("GET", `/checkouts/${encodeURIComponent(session)}`);
		if (status.id !== session) return false;
		if (status.payment_status === "failed" || status.payment_status === "cancelled") return true;
		const created = time(status.created_at);
		return (
			status.payment_id === null &&
			status.payment_status === null &&
			created !== null &&
			now >= created + 24 * 60 * 60_000
		);
	}

	async portalLink(input: { customerId: string; returnUrl: string }): Promise<{ url: string }> {
		const query = new URLSearchParams({ return_url: input.returnUrl });
		const answer = await this.call<{ link?: string }>(
			"POST",
			`/customers/${encodeURIComponent(input.customerId)}/customer-portal/session?${query}`,
		);
		const url = text(answer.link);
		if (!url || !url.startsWith("https://")) throw new BillingProviderError(502, "no_portal_link");
		return { url };
	}

	async reportUsage(report: UsageReport): Promise<void> {
		if (!Number.isSafeInteger(report.minutes) || report.minutes <= 0)
			throw new Error("A usage report needs whole minutes above zero.");
		await this.call("POST", "/events/ingest", {
			events: [
				{
					event_id: report.eventId,
					customer_id: report.customerId,
					event_name: this.settings.meterEvent,
					// Dodo refuses an event older than an hour, so a retry is sent with its own time; its id keeps it one event.
					timestamp: new Date().toISOString(),
					metadata: {
						minutes: report.minutes,
						period_start: new Date(report.periodStart).toISOString(),
						subscription_id: report.subscriptionId,
					},
				},
			],
		});
	}

	async proPrices(): Promise<ProPrices> {
		const monthly = dodoPeriodPrice(await this.product(this.settings.products.month), "month");
		// Without a usable monthly price there is nothing to show: the caller keeps what it had.
		if (monthly === null) throw new BillingProviderError(502, "monthly_price_unusable");
		let yearly: number | null = null;
		try {
			yearly = dodoPeriodPrice(await this.product(this.settings.products.year), "year");
		} catch (error) {
			// A yearly product that is gone leaves Pro without a yearly price; any other failure is a failed read.
			if (!(error instanceof BillingProviderError && error.status === 404)) throw error;
		}
		return { monthlyCents: monthly, yearlyCents: yearly };
	}

	private product(id: string): Promise<unknown> {
		return this.call<unknown>("GET", `/products/${encodeURIComponent(id)}`);
	}

	private period(subscription: DodoSubscription): BillingPeriod | null {
		if (subscription.product_id === this.settings.products.month) return "month";
		if (subscription.product_id === this.settings.products.year) return "year";
		return null;
	}

	parseWebhook(headers: Headers, body: string, now: number): BillingEvent[] | null {
		const delivery = verify(this.settings.webhookSecret, headers, body, now);
		if (delivery === null) return null;
		let envelope: { type?: unknown; timestamp?: unknown; data?: unknown };
		try {
			envelope = JSON.parse(body);
		} catch {
			return [];
		}
		const type = text(envelope.type) ?? "";
		const occurredAt = time(envelope.timestamp) ?? delivery.timestamp * 1000;
		const data = (
			typeof envelope.data === "object" && envelope.data !== null ? envelope.data : {}
		) as DodoSubscription & DodoPayment;
		const uid = text(data.metadata?.[UID_KEY]) ?? text(data.customer?.metadata?.[UID_KEY]);
		const base = {
			id: delivery.id,
			occurredAt,
			uid,
			customerId: text(data.customer?.customer_id),
			subscriptionId: text(data.subscription_id),
			type,
		};

		if (type === "payment.failed") {
			// A payment of no subscription is not ours to act on.
			if (base.subscriptionId === null) return [];
			return [
				{ ...base, kind: "payment_failed", period: null, periodStart: null, periodEnd: null, cancelAtPeriodEnd: false },
			];
		}
		if (!type.startsWith("subscription.")) return [];
		const period = this.period(data);
		// A subscription to another product of the same Dodo account is not Pro.
		if (period === null) return [];
		const facts = {
			period,
			periodStart: time(data.previous_billing_date) ?? time(data.created_at),
			periodEnd: time(data.next_billing_date),
			cancelAtPeriodEnd: data.cancel_at_next_billing_date === true,
		};
		const status = data.status;
		let kind: BillingEvent["kind"] | null = null;
		if (ACTIVE_TYPES.has(type)) kind = status === undefined || status === "active" ? "active" : null;
		else if (FAILED_TYPES.has(type)) kind = "payment_failed";
		else if (type === "subscription.paused") kind = "paused";
		else if (ENDED_TYPES.has(type)) kind = "ended";
		else if (CHANGED_TYPES.has(type)) {
			kind =
				status === "active"
					? "changed"
					: status === "on_hold" || status === "past_due"
						? "payment_failed"
						: status === "paused"
							? "paused"
							: status === "cancelled" || status === "expired" || status === "failed"
								? "ended"
								: null;
		}
		return kind === null ? [] : [{ ...base, kind, ...facts }];
	}
}
