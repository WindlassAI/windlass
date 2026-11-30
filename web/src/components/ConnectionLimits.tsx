/**
 * Connections' "When a plan hits its limit" (screens/Connections.tsx): a card per plan with a key of the same provider
 * (lib/connection-limits.ts `limitRows`), one form for every plan: what agents with no choice of their own do, then
 * Pay with and what happens at the limit, and what that means (`limitMeaning`).
 */
import { PLAN_NAMES, type PayWith, type PayWithChoice, type WhenLimited } from "@contract";
import { Loading, Select, Skeleton, SkeletonField } from "./ui";
import { HARNESS_NAMES } from "../lib/acp";
import { type LimitRow, limitMeaning } from "../lib/connection-limits";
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

export function LimitCard({
	row,
	choices,
	account,
	target,
	saving,
	onSave,
}: {
	row: LimitRow;
	choices: readonly PayWithChoice[];
	/** Who the plan is connected as; null where no plan can pay (a choice saved earlier outlived it). */
	account: string | null;
	target: boolean;
	saving: boolean;
	onSave(patch: Pick<PayWithChoice, "harness" | "payWith" | "whenLimited">): void;
}) {
	const { harness, provider, key, fixed } = row;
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
	// Agents that run on the plan with no choice of their own (Windlass on the ChatGPT plan) follow their own rule,
	// said first; the choice below is the plan agent's, named on every card so that both read the same.
	const name = HARNESS_NAMES[harness];
	return (
		<div className={`conn-pay${target ? " conn-target" : ""}`} id={`pay-${harness}`} aria-current={target || undefined}>
			<div className="conn-pay-who">
				<h3 className="conn-limit-name">{PLAN_NAMES[provider]}</h3>
				<p className="conn-pay-what">
					<span>{row.plan ? (account ?? "Connected") : "Not connected"}</span>
					{key ? <span>{`${SOURCE_NAMES[provider]} key …${key.last4}`}</span> : null}
					{row.where === "machine" ? <span>On your own machines only</span> : null}
				</p>
			</div>
			{fixed.map(agent => (
				<p key={agent} className="conn-pay-windlass">
					{limitMeaning(choices, agent, row, HARNESS_NAMES[agent])}
				</p>
			))}
			<div className="conn-pay-field conn-pay-with">
				<label className="label" htmlFor={ids.pay}>
					{`When ${name} runs: pay with`}
				</label>
				<Select<PayWith>
					id={ids.pay}
					menuLabel="Pay with"
					value={choice.payWith}
					disabled={saving}
					onChange={payWith => onSave({ ...choice, payWith })}
					options={(Object.keys(PAY_WITH_WORDS) as PayWith[]).map(id => ({ value: id, label: PAY_WITH_WORDS[id] }))}
				/>
			</div>
			<div className="conn-pay-field conn-pay-limited">
				<label className="label" htmlFor={ids.limited}>
					At the plan's limit
				</label>
				<Select<string>
					id={ids.limited}
					menuLabel="At the plan's limit"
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
				{limitMeaning(choices, harness, row, name)}
			</p>
		</div>
	);
}

export function LimitsSkeleton() {
	return (
		<Loading label="Loading what happens at a plan's limit" className="conn-pays">
			<div className="conn-pay" aria-hidden="true">
				<div className="conn-pay-who">
					<Skeleton width={120} />
				</div>
				<SkeletonField className="conn-pay-with" />
				<SkeletonField className="conn-pay-limited" />
			</div>
		</Loading>
	);
}
