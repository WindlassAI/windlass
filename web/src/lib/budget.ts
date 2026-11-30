/**
 * An item's budget as the screens say it (server/src/factory/budget.ts holds the rules): dollars that API keys paid for
 * its turns, a plan's turns not counted, and tokens only while some key turn could not be priced.
 */
import type { ItemBudget, ItemSpend } from "@contract";
export { planOnly } from "../../../server/src/factory/budget.js";
import {
	budgetUnits,
	countsToBudget,
	keyDollars,
	partShare,
	spellTokens,
	spellUsd,
} from "../../../server/src/factory/budget.js";
import { payerName } from "./cost";
import { plural } from "./format";

export type MoneyFigure = "usd" | "tokens";

/** The figures that hold an item now, in the order a stop names them. */
export function heldFigures(budget: ItemBudget, spent: Pick<ItemSpend, "usdUnknown">): MoneyFigure[] {
	const units = budgetUnits(budget, spent);
	return (["usd", "tokens"] as const).filter(figure => units[figure]);
}

/** One figure's amount: "$1.25 on API keys", "400k tokens"; with `unit` false, "$1.25", "400k". */
export function figureWords(figure: MoneyFigure, value: number, unit = true): string {
	if (figure === "usd") return unit ? `${spellUsd(value)} on API keys` : spellUsd(value);
	return unit ? `${spellTokens(value)} tokens` : spellTokens(value);
}

/**
 * What an item spent of its budget: "$0.40 of $1.25 on API keys", with "· 900k of 2M tokens" while a key turn could not
 * be priced. Before it spent anything it says what it may: "$1.25 on API keys".
 */
export function spendWords(budget: ItemBudget, spent: ItemSpend | null): string {
	const figures = heldFigures(budget, spent ?? {});
	if (!spent || spent.turns === 0) return figures.map(figure => figureWords(figure, budget[figure] ?? 0)).join(" or ");
	return figures
		.map(figure =>
			figure === "usd"
				? `${spellUsd(spent.usd ?? 0)} of ${figureWords(figure, budget.usd ?? 0)}`
				: `${spellTokens(spent.tokens)} of ${figureWords(figure, budget.tokens)}`,
		)
		.join(" · ");
}

/** A part's budget from its planned tokens: an item's dollars in proportion (budget.ts `partShare`). */
export function partBudget(single: ItemBudget, tokens: number): ItemBudget {
	return { tokens, hostedSeconds: single.hostedSeconds, ...partShare(single, tokens) };
}

/** A tokens line for "How this is counted": the cost-weighted figure, and its budget where tokens hold. */
export function tokenDetail(budget: ItemBudget, spent: ItemSpend): string {
	const raw = spent.rawTokens ?? spent.tokens;
	const held = heldFigures(budget, spent).includes("tokens");
	return `${spellTokens(spent.tokens)} cost-weighted tokens (${spellTokens(raw)} as reported)${held ? ` of a ${spellTokens(budget.tokens)}-token budget` : ""}.`;
}

const FIELD_LABELS: Record<MoneyFigure, string> = { usd: "Paid with API keys", tokens: "Tokens" };

/** The dollar row's name: an older mixed item's figure also holds its plan turns' value (`keyDollars`). */
export const usdLabel = (spent: Pick<ItemSpend, "usage" | "keysOnly">): string =>
	keyDollars(spent) ? FIELD_LABELS.usd : "Work, at API prices";

/** The rows of `ItemSpend` for the figures that hold an item now. */
export function moneyFields(
	budget: ItemBudget,
	spent: ItemSpend,
): Array<{ key: MoneyFigure; label: string; spelled(value: number): string }> {
	return heldFigures(budget, spent).map(key => ({
		key,
		label: key === "usd" ? usdLabel(spent) : FIELD_LABELS[key],
		spelled: value => figureWords(key, value, false),
	}));
}

/**
 * Which of an item's own turns its dollar budget counted, where a plan carried some: "Plan turns don't count toward
 * its $5 budget.", or on a mixed item "Only the 2 turns paid with your Anthropic key count toward its $5 budget." Null
 * where keys alone paid, or the item has no dollar budget. What the plan's turns were worth is `planValue` (cost.ts).
 */
export function budgetNote(budget: ItemBudget, spent: Pick<ItemSpend, "usage" | "keysOnly">): string | null {
	const lines = spent.usage?.models ?? [];
	const plans = lines.filter(line => !countsToBudget(line));
	if (budget.usd === undefined || plans.length === 0) return null;
	const keys = lines.filter(countsToBudget);
	const cap = spellUsd(budget.usd);
	if (keys.length === 0) return `Plan turns don't count toward its ${cap} budget.`;
	if (!keyDollars(spent))
		return `Its figure also holds plan turns from before they stopped counting toward its ${cap} budget.`;
	const turns = keys.reduce((sum, line) => sum + line.turns, 0);
	const names = [...new Set(keys.map(payerName))].join(" and ");
	const verb = turns === 1 ? "counts" : "count";
	return `Only the ${plural(turns, "turn")} paid with ${names} ${verb} toward its ${cap} budget.`;
}
