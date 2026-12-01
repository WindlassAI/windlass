/**
 * Pro's prices from its Dodo products (billing/prices.ts, DodoProvider.proPrices): the price read from a product as
 * GET /products/{id} answers it, the refresh interval, and what is shown when Dodo cannot be read. Dodo is a fake
 * fetch in this process; no request leaves it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DodoProvider, dodoPeriodPrice } from "./dodo.js";
import { PLANS } from "./plans.js";
import { PlanPrices, PRICE_REFRESH_MS, PRICE_RETRY_MS } from "./prices.js";

const MONTHLY = "pdt_month";
const YEARLY = "pdt_year";

/** A recurring product as https://docs.dodopayments.com/api-reference/products/get-products-1.md describes it. */
function product(id: string, price: Record<string, unknown>) {
	return {
		product_id: id,
		business_id: "bus_1",
		created_at: "2026-11-01T00:00:00Z",
		updated_at: "2026-11-01T00:00:00Z",
		is_recurring: true,
		tax_category: "saas",
		license_key_enabled: false,
		brand_id: "brd_1",
		metadata: {},
		credit_entitlements: [],
		entitlements: [],
		price: {
			type: "recurring_price",
			price: 1900,
			currency: "USD",
			payment_frequency_count: 1,
			payment_frequency_interval: "Month",
			subscription_period_count: 20,
			subscription_period_interval: "Year",
			tax_inclusive: false,
			...price,
		},
	};
}

function provider(answers: Record<string, Response | (() => Response)>) {
	const paths: string[] = [];
	const fetchImpl = async (url: string, init: RequestInit) => {
		const { pathname } = new URL(url);
		paths.push(`${init.method} ${pathname}`);
		const answer = answers[pathname];
		if (answer === undefined) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
		return typeof answer === "function" ? answer() : answer;
	};
	const dodo = new DodoProvider(
		{
			apiKey: "dodo_test_fake",
			webhookSecret: "whsec_fake",
			environment: "test_mode",
			products: { month: MONTHLY, year: YEARLY },
			meterEvent: "hosted_minutes",
		},
		fetchImpl,
	);
	return { dodo, paths };
}

test("a recurring USD product's price is read in cents for its period", () => {
	assert.equal(dodoPeriodPrice(product(MONTHLY, {}), "month"), 1900);
	assert.equal(dodoPeriodPrice(product(YEARLY, { price: 18_000, payment_frequency_interval: "Year" }), "year"), 18_000);
	assert.equal(
		dodoPeriodPrice(product(YEARLY, { price: 18_000, payment_frequency_count: 12 }), "year"),
		18_000,
		"billed every 12 months is yearly",
	);
	assert.equal(dodoPeriodPrice(product(MONTHLY, { discount_bps: 2500 }), "month"), 1425, "a product discount is off");
	assert.equal(
		dodoPeriodPrice(
			product(MONTHLY, {
				type: "usage_based_price",
				price: undefined,
				fixed_price: 1900,
				meters: [{ meter_id: "mtr_1" }],
			}),
			"month",
		),
		1900,
		"a product with a meter is priced at its fixed part",
	);
});

test("a product that is not a USD subscription for the period has no price", () => {
	assert.equal(dodoPeriodPrice(product(MONTHLY, { currency: "EUR" }), "month"), null);
	assert.equal(dodoPeriodPrice(product(YEARLY, {}), "year"), null, "a monthly product is not yearly");
	assert.equal(dodoPeriodPrice(product(MONTHLY, { payment_frequency_interval: "Year" }), "month"), null);
	assert.equal(dodoPeriodPrice(product(MONTHLY, { payment_frequency_count: 3 }), "month"), null);
	assert.equal(dodoPeriodPrice(product(MONTHLY, { type: "one_time_price" }), "month"), null);
	assert.equal(dodoPeriodPrice(product(MONTHLY, { price: "19.00" }), "month"), null);
	assert.equal(dodoPeriodPrice({ product_id: MONTHLY }, "month"), null);
	assert.equal(dodoPeriodPrice(null, "month"), null);
});

test("proPrices reads both products, and a yearly product that is wrong or gone is null", async () => {
	const yearly = product(YEARLY, { price: 18_000, payment_frequency_interval: "Year" });
	const both = provider({
		[`/products/${MONTHLY}`]: Response.json(product(MONTHLY, {})),
		[`/products/${YEARLY}`]: Response.json(yearly),
	});
	assert.deepEqual(await both.dodo.proPrices(), { monthlyCents: 1900, yearlyCents: 18_000 });
	assert.deepEqual(both.paths, [`GET /products/${MONTHLY}`, `GET /products/${YEARLY}`]);

	const wrong = provider({
		[`/products/${MONTHLY}`]: Response.json(product(MONTHLY, {})),
		[`/products/${YEARLY}`]: Response.json(product(YEARLY, {})),
	});
	assert.deepEqual(await wrong.dodo.proPrices(), { monthlyCents: 1900, yearlyCents: null });

	const gone = provider({ [`/products/${MONTHLY}`]: Response.json(product(MONTHLY, {})) });
	assert.deepEqual(await gone.dodo.proPrices(), { monthlyCents: 1900, yearlyCents: null });

	const down = provider({
		[`/products/${MONTHLY}`]: Response.json(product(MONTHLY, {})),
		[`/products/${YEARLY}`]: Response.json({ code: "INTERNAL" }, { status: 500 }),
	});
	await assert.rejects(down.dodo.proPrices(), "a yearly read that fails is a failed read, not a missing price");

	const euro = provider({ [`/products/${MONTHLY}`]: Response.json(product(MONTHLY, { currency: "EUR" })) });
	await assert.rejects(euro.dodo.proPrices(), "a monthly price not in USD is refused");
});

test("prices are read once, kept, and read again after the refresh interval", async () => {
	let clock = 1_000_000;
	let monthly = 1900;
	let reads = 0;
	const prices = new PlanPrices(
		async () => {
			reads += 1;
			return { monthlyCents: monthly, yearlyCents: 18_000 };
		},
		{ now: () => clock, warn: () => assert.fail("no warning while reads work") },
	);
	await prices.refresh();
	const pro = () => prices.plans().find(plan => plan.id === "pro")!;
	assert.equal(pro().monthlyCents, 1900);
	assert.equal(pro().yearlyCents, 18_000);
	assert.equal(pro().hostedMinutes, PLANS.pro.hostedMinutes, "limits stay as plans.ts has them");
	assert.deepEqual(
		prices.plans().find(plan => plan.id === "free"),
		PLANS.free,
	);
	assert.equal(PLANS.pro.monthlyCents, 1500, "the constants are not changed");

	monthly = 2100;
	clock += PRICE_REFRESH_MS - 1;
	prices.plans();
	await prices.refresh();
	assert.equal(reads, 2, "an explicit refresh reads");
	clock += 1;
	assert.equal(pro().monthlyCents, 2100);
	assert.equal(reads, 2, "not due yet: plans() does not read");
	clock += PRICE_REFRESH_MS;
	assert.equal(pro().monthlyCents, 2100, "a due read runs in the background; the request does not wait");
	await prices.refresh();
	assert.equal(reads, 3);
});

test("a failed read keeps the last good prices, quietly", async () => {
	let clock = 0;
	let fail = false;
	const warnings: string[] = [];
	const prices = new PlanPrices(
		async () => {
			if (fail) throw new Error("the billing provider answered 503");
			return { monthlyCents: 1900, yearlyCents: null };
		},
		{ now: () => clock, warn: message => warnings.push(message) },
	);
	await prices.refresh();
	fail = true;
	clock += PRICE_REFRESH_MS;
	await prices.refresh();
	const pro = prices.plans().find(plan => plan.id === "pro")!;
	assert.equal(pro.monthlyCents, 1900);
	assert.equal(pro.yearlyCents, null, "a missing yearly price is null, not the constant");
	assert.deepEqual(warnings, []);
});

test("before any read works, the constants are shown with one warning, and retried sooner", async () => {
	let clock = 0;
	let reads = 0;
	let fail = true;
	const warnings: string[] = [];
	const prices = new PlanPrices(
		async () => {
			reads += 1;
			if (fail) throw new Error("fetch failed");
			return { monthlyCents: 1900, yearlyCents: 18_000 };
		},
		{ now: () => clock, warn: message => warnings.push(message) },
	);
	assert.equal(prices.plans().find(plan => plan.id === "pro")!.monthlyCents, PLANS.pro.monthlyCents);
	await prices.refresh();
	assert.equal(reads, 1, "the read plans() started is the one refresh() waits for");
	await prices.refresh();
	assert.equal(reads, 2);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0]!, /may differ from what checkout charges/);
	const pro = prices.plans().find(plan => plan.id === "pro")!;
	assert.equal(pro.monthlyCents, PLANS.pro.monthlyCents);
	assert.equal(pro.yearlyCents, PLANS.pro.yearlyCents);

	fail = false;
	clock += PRICE_RETRY_MS;
	prices.plans();
	await prices.refresh();
	assert.equal(reads, 3, "a failed read is retried after the retry interval");
	assert.equal(prices.plans().find(plan => plan.id === "pro")!.monthlyCents, 1900);
});
