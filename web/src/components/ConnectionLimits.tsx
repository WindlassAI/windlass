/**
 * Connections' "Pay with" (screens/Connections.tsx): each plan with a key of the same provider
 * (lib/connection-limits.ts `limitRows`) as a heading, and under it a row per agent that runs on it, one form for
 * every agent: Pay with and what happens at the limit, and what that means (`limitMeaning`).
 */
import { PLAN_NAMES, type PayWith, type PayWithChoice, type WhenLimited } from "@contract";
import { Loading, Select, Skeleton, SkeletonField } from "./ui";
import { HARNESS_NAMES } from "../lib/acp";
import { type LimitRow, limitMeaning, savingChanges, stoppedMeaning } from "../lib/connection-limits";
import { SOURCE_NAMES } from "../lib/models";

const PAY_WITH_WORDS: Record<PayWith, string> = {
	"plan-then-key": "Plan first, then key",
	plan: "Plan only",
	key: "Key only",
};
const WHEN_LIMITED_WORDS: Record<WhenLimited, string> = {
	wait: "Wait for the reset",
	key: "Use my key",
	ask: "Ask me",
};
/** The select's value for "no choice saved": the defaults by origin. */
const DEFAULT_LIMITED = "default";
/** Pay with's value while nothing is saved: the default, marked as one. */
const DEFAULT_PAY = "default";

/**
 * Pay with's cards: a heading per plan (who it is connected as, the key beside it), then a row per agent that runs on
 * it, led by the agent's name. `target`: the row a link landed on; `saving`: the agent whose choice is being saved.
 */
export function LimitCards({
	rows,
	choices,
	target,
	saving,
	onSave,
}: {
	rows: readonly LimitRow[];
	choices: readonly PayWithChoice[];
	target: string | null;
	saving: string | null;
	onSave(patch: Pick<PayWithChoice, "harness" | "payWith" | "whenLimited">): void;
}) {
	const plans = [...new Set(rows.map(row => row.provider))];
	return plans.map(provider => {
		const onPlan = rows.filter(row => row.provider === provider);
		const plan = onPlan.find(row => row.plan)?.plan;
		const key = onPlan.find(row => row.key)?.key;
		return (
			<section key={provider} className="conn-pay-plan" aria-label={PLAN_NAMES[provider]}>
				<header className="conn-pay-head">
					<h3 className="conn-limit-name">{PLAN_NAMES[provider]}</h3>
					<p className="conn-pay-what">
						<span>{plan ? (plan.account ?? "Connected") : "Not connected"}</span>
						{key ? <span>{`${SOURCE_NAMES[provider]} key …${key.last4}`}</span> : null}
					</p>
				</header>
				{onPlan.map(row => (
					<LimitCard
						key={row.harness}
						row={row}
						choices={choices}
						target={target === `pay-${row.harness}`}
						saving={saving === row.harness}
						onSave={onSave}
					/>
				))}
			</section>
		);
	});
}

/** One agent's choice on its plan: the agent's name, Pay with and what happens at the limit, and what that means. */
function LimitCard({
	row,
	choices,
	target,
	saving,
	onSave,
}: {
	row: LimitRow;
	choices: readonly PayWithChoice[];
	target: boolean;
	saving: boolean;
	onSave(patch: Pick<PayWithChoice, "harness" | "payWith" | "whenLimited">): void;
}) {
	const { harness, key } = row;
	const choice = choices.find(one => one.harness === harness) ?? {
		harness,
		payWith: "plan-then-key" as const,
		whenLimited: null,
		updatedAt: null,
	};
	const limitedApplies = choice.payWith === "plan-then-key" && key !== null;
	// Where it no longer applies, a choice saved earlier can still go back to the default (and the card with it), and
	// nothing else is offered.
	const limitedFixed = !limitedApplies && choice.whenLimited === null;
	const ids = { pay: `pay-${harness}-with`, limited: `pay-${harness}-limited` };
	const name = HARNESS_NAMES[harness];
	// Nothing saved: the default is marked as one. Where saving "Plan first, then key" would pay differently (what
	// happens once the plan stops working), that choice is offered beside it; the sentence below says which holds.
	const unsaved = choice.updatedAt === null;
	const offered = (Object.keys(PAY_WITH_WORDS) as PayWith[]).filter(
		id => !unsaved || id !== choice.payWith || savingChanges(choices, harness),
	);
	const stopped = stoppedMeaning(choices, harness, row);
	return (
		// biome-ignore lint/a11y/useSemanticElements: a fieldset's legend cannot sit in the row's grid.
		<div
			className={`conn-pay${target ? " conn-target" : ""}`}
			id={`pay-${harness}`}
			role="group"
			aria-label={name}
			aria-current={target || undefined}
		>
			<div className="conn-pay-who">
				<h4 className="conn-pay-agent">{name}</h4>
				{row.where === "machine" ? <p className="conn-pay-what">On your own machines only</p> : null}
			</div>
			<div className="conn-pay-field conn-pay-with">
				<label className="label" htmlFor={ids.pay}>
					Pay with
				</label>
				<Select<string>
					id={ids.pay}
					menuLabel={`${name}: pay with`}
					value={unsaved ? DEFAULT_PAY : choice.payWith}
					disabled={saving}
					onChange={payWith => onSave({ ...choice, payWith: payWith as PayWith })}
					options={[
						...(unsaved ? [{ value: DEFAULT_PAY, label: `${PAY_WITH_WORDS[choice.payWith]} (default)` }] : []),
						...offered.map(id => ({ value: id as string, label: PAY_WITH_WORDS[id] })),
					]}
				/>
			</div>
			<div className="conn-pay-field conn-pay-limited">
				<label className="label" htmlFor={ids.limited}>
					At the plan's limit
				</label>
				<Select<string>
					id={ids.limited}
					menuLabel={`${name}: at the plan's limit`}
					value={choice.whenLimited ?? DEFAULT_LIMITED}
					disabled={saving || limitedFixed}
					onChange={next => onSave({ ...choice, whenLimited: next === DEFAULT_LIMITED ? null : (next as WhenLimited) })}
					options={[
						{ value: DEFAULT_LIMITED, label: "Items wait, sessions ask" },
						...(Object.keys(WHEN_LIMITED_WORDS) as WhenLimited[])
							.filter(id => limitedApplies || id === choice.whenLimited)
							.map(id => ({ value: id, label: WHEN_LIMITED_WORDS[id] })),
					]}
				/>
			</div>
			<p className="conn-pay-meaning" role="status">
				{limitMeaning(choices, harness, row)}
				{stopped ? ` ${stopped}` : null}
			</p>
		</div>
	);
}

export function LimitsSkeleton() {
	return (
		<Loading label="Loading what happens at a plan's limit" className="conn-pays">
			<div className="conn-pay-head" aria-hidden="true">
				<Skeleton width={160} />
			</div>
			<div className="conn-pay" aria-hidden="true">
				<div className="conn-pay-who">
					<Skeleton width={90} />
				</div>
				<SkeletonField className="conn-pay-with" />
				<SkeletonField className="conn-pay-limited" />
			</div>
		</Loading>
	);
}
