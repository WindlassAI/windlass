import type { ItemBudget, ItemSpend, ModelUse } from "@contract";
import { describe, expect, it } from "vitest";
import { budgetStop, countedSpend } from "../../../server/src/factory/budget.js";
import {
	budgetNote,
	heldFigures,
	moneyFields,
	partBudget,
	planOnly,
	spendWords,
	tokenDetail,
	usdLabel,
} from "./budget";

const budget: ItemBudget = { tokens: 2_000_000, hostedSeconds: 7200, usd: 4 };
const spent = (more: Partial<ItemSpend> = {}): ItemSpend => ({
	tokens: 900_000,
	rawTokens: 5_000_000,
	turns: 2,
	activeSeconds: 60,
	hostedSeconds: 30,
	...more,
});

describe("budget words", () => {
	it("says the dollars API keys paid, and no tokens", () => {
		expect(heldFigures(budget, spent({ usd: 3 }))).toEqual(["usd"]);
		expect(spendWords(budget, spent({ usd: 3 }))).toBe("$3 of $4 on API keys");
		expect(spendWords(budget, null)).toBe("$4 on API keys");
		expect(spendWords(budget, spent({ turns: 0 }))).toBe("$4 on API keys");
	});

	it("gives a part dollars in proportion to its planned tokens", () => {
		const part = partBudget(budget, 500_000);
		expect(part).toEqual({ tokens: 500_000, hostedSeconds: 7200, usd: 1 });
		expect(spendWords(part, null)).toBe("$1 on API keys");
	});

	it("adds tokens while a turn could not be priced, and holds an item without dollars to tokens", () => {
		expect(heldFigures(budget, spent({ usd: 1, usdUnknown: true }))).toEqual(["usd", "tokens"]);
		expect(spendWords(budget, spent({ usd: 1, usdUnknown: true }))).toBe("$1 of $4 on API keys · 900k of 2M tokens");
		expect(spendWords({ tokens: 2_000_000, hostedSeconds: 1 }, spent())).toBe("900k of 2M tokens");
	});

	it("keeps tokens as a detail", () => {
		expect(tokenDetail(budget, spent({ usd: 1 }))).toBe("900k cost-weighted tokens (5M as reported).");
		expect(moneyFields(budget, spent({ usd: 1 })).map(field => field.label)).toEqual(["Paid with API keys"]);
	});

	it("says which turns the dollar budget counted where a plan carried some", () => {
		const line = (payer: ModelUse["payer"], turns: number): ModelUse => ({
			harness: "claude",
			model: "sonnet",
			provider: "anthropic",
			payer,
			turns,
			unreported: 0,
			agentUsd: 0,
			inputTokens: 1,
			cachedInputTokens: 0,
			outputTokens: 1,
			priced: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1 },
		});
		const plan = spent({ usage: { models: [line("plan", 6)], sandbox: [] } });
		expect(planOnly(plan)).toBe(true);
		expect(budgetNote(budget, plan)).toBe("Plan turns don't count toward its $4 budget.");
		// An item from before plan turns stopped counting kept their value in `usd`: it is no key's, and holds nothing.
		const old = spent({ usd: 5.1, usdUnknown: true, usage: plan.usage });
		expect(planOnly(old)).toBe(true);
		expect(countedSpend(old).usd).toBeUndefined();
		expect(countedSpend(old).usdUnknown).toBeUndefined();
		expect(budgetStop(budget, countedSpend(old), { kind: "hosted" })).toBeNull();
		const mixed = spent({ usd: 0.8, usage: { models: [line("plan", 6), line("key", 2)], sandbox: [] } });
		expect(planOnly(mixed)).toBe(false);
		expect(budgetNote(budget, { ...mixed, keysOnly: true })).toBe(
			"Only the 2 turns paid with your Anthropic key count toward its $4 budget.",
		);
		// An older mixed item's figure also holds its plan turns' value: neither its label nor its note calls it the keys'.
		expect(usdLabel(mixed)).toBe("Work, at API prices");
		expect(budgetNote(budget, mixed)).toBe(
			"Its figure also holds plan turns from before they stopped counting toward its $4 budget.",
		);
		expect(usdLabel({ ...mixed, keysOnly: true })).toBe("Paid with API keys");
		const keyed = spent({ usd: 0.8, usage: { models: [line("key", 2)], sandbox: [] } });
		expect(planOnly(keyed)).toBe(false);
		expect(budgetNote(budget, keyed)).toBeNull();
	});
});
