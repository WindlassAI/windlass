/**
 * The one stream of what happened to an item that its work sources hear about. Each source renders it in its own
 * form (effects.ts); none computes its own milestones from the item.
 */

import { currentKey } from "../factory/change.js";
import { crossRepo } from "../factory/cross-repo.js";
import type { ChoiceId, QuestionKind } from "../contract.js";
import { CHOICES } from "../factory/answered.js";
import type { FactoryItem } from "../factory/types.js";
import type { SourceId } from "./types.js";

type Ended = "done" | "failed" | "cancelled";
const ENDED: ReadonlySet<FactoryItem["state"]> = new Set<Ended>(["done", "failed", "cancelled"]);
export const isEndedState = (state: FactoryItem["state"] | undefined): state is Ended =>
	state !== undefined && ENDED.has(state);

/** Who answered a question outside the web: the person as the source names them. */
export type ExternalActor = { source: SourceId; person: string };

/**
 * Who caused an ended or reopened item, as its fact names them ("person:<uid>" for the item's own person,
 * "github:<login>" for someone on GitHub; null for the platform), and why it was cancelled when a source said so
 * ("the issue was closed").
 */
export interface EndCause {
	by: string | null;
	why: string | null;
}

/**
 * How a question closed: answered by a person (on the web or in a source), or closed by anything else. `choice` is
 * the answer's label and `picked` its id, both left out when the plan was approved; `note` what the person asked to
 * change when they asked for a revised plan.
 */
export type Resolution =
	| "closed"
	| { approved: boolean; choice?: string; picked?: ChoiceId; note?: string; by: "web" | ExternalActor };
/** The questions that ask to approve the feature plan their turn proposed, as parts or as one implementer. */
const PLAN_KINDS: ReadonlySet<QuestionKind> = new Set<QuestionKind>([
	"plan_approval",
	"replan_approval",
	"single_suggested",
]);

export type ItemUpdate =
	/** The item exists. */
	| { kind: "filed" }
	/** A draft started. */
	| { kind: "started" }
	| { kind: "question_resolved"; question: string; how: Resolution }
	/**
	 * A new question; `plan` when it asks to approve the feature plan its turn proposed (`PLAN_KINDS`). `edited`: the
	 * plan question it replaces, when the person's edit of the plan (its answers, budgets or places) closed that one.
	 */
	| { kind: "question" | "plan"; question: string; edited?: string }
	/** The pull request changed; `first` when the item had none before. */
	| { kind: "pr"; pr: { number: number; url: string } | null; first: boolean }
	| { kind: "handed_over" }
	/**
	 * Where the item stands moved with nothing for anyone to do, so only its status says it: `merging` when it was handed
	 * over to merge itself (auto-merge), `reworking` when it went back to work after it was handed over for review
	 * (changes asked for, its base moved).
	 */
	| { kind: "merging" | "reworking" }
	| { kind: "done"; from: FactoryItem["state"] | null }
	/** `stop`: what the run was stopped on (`Run.stopReason`: a round cap, a budget, or the question given up). */
	| ({ kind: "failed"; from: FactoryItem["state"] | null; stop: string | null } & EndCause)
	| ({ kind: "cancelled"; from: FactoryItem["state"] | null } & EndCause)
	/** An ended item runs again (retried). */
	| ({ kind: "reopened"; from: Ended } & EndCause);

/** Whether the item's open question asks to approve the feature plan its current turn proposed. */
export const asksPlan = (item: FactoryItem): boolean =>
	!!item.question &&
	item.featurePlan?.status === "proposed" &&
	item.filedTurn === currentKey(item) &&
	PLAN_KINDS.has(item.question.kind as QuestionKind);

/** The cause a fact names: a person or a source's account, never the platform. */
export function causeOf(fact: { kind: string } | undefined, why: string | null = null): EndCause {
	const by = (fact as { by?: unknown } | undefined)?.by;
	return { by: typeof by === "string" && by !== "platform" ? by : null, why };
}

/** How `question` closed by `fact`, a person's action or anything else. `by`: the person acted in a source. */
export function resolution(
	question: { id: string; choices: ReadonlyArray<{ id: string; label: string }> },
	fact: { kind: string },
	by?: ExternalActor,
): Resolution {
	const f = fact as { kind: string; by?: unknown; choice?: unknown; question?: unknown; note?: unknown };
	const approved = f.kind === "approve_plan" || (f.kind === "answer" && f.choice === "approve");
	// "Use the current session as one implementer" pressed as its own action (not as an answer) is that choice too.
	const picked =
		f.kind === "run_single"
			? "run_single"
			: f.kind === "answer" && f.question === question.id
				? (f.choice as ChoiceId)
				: undefined;
	// One implementer is also accepted where the question did not list it (`singlePlanAlternative`).
	const choice =
		picked &&
		(question.choices.find(c => c.id === picked)?.label ?? (picked === "run_single" ? CHOICES[picked] : undefined));
	if (!(approved || choice) || typeof f.by !== "string" || !f.by.startsWith("person:")) return "closed";
	const note = picked === "revise" && typeof f.note === "string" && f.note.trim() ? { note: f.note.trim() } : {};
	return { approved, ...(!approved && { choice, picked, ...note }), by: by ?? "web" };
}

/**
 * What changed from `before` to `next`, in order. `before` null: the item was just made. `fact` is what changed it,
 * `handoff` whether the change handed the item over (for review, or to merge itself when auto-merge is set), `by` the
 * person who acted in a source, `why` what a source said made it end ("the issue was closed").
 */
export function itemUpdates(
	before: FactoryItem | null,
	next: FactoryItem,
	fact?: { kind: string },
	{ handoff = false, by, why = null }: { handoff?: boolean; by?: ExternalActor; why?: string | null } = {},
): ItemUpdate[] {
	const updates: ItemUpdate[] = [];
	if (!before) updates.push({ kind: "filed" });
	if (before?.state === "draft" && next.state !== "draft" && !isEndedState(next.state))
		updates.push({ kind: "started" });
	const closed = before?.question;
	if (closed && closed.id !== next.question?.id)
		updates.push({
			kind: "question_resolved",
			question: closed.id,
			how: fact ? resolution(closed, fact, by) : "closed",
		});
	if (next.question && next.question.id !== before?.question?.id) {
		const plan = asksPlan(next);
		const edited = plan && fact?.kind === "edit_plan" && closed && PLAN_KINDS.has(closed.kind as QuestionKind);
		updates.push({
			kind: plan ? "plan" : "question",
			question: next.question.id,
			...(edited && { edited: closed.id }),
		});
	}
	if (before?.pr?.number !== next.pr?.number) updates.push({ kind: "pr", pr: next.pr, first: !before?.pr });
	if (
		(handoff && !next.run?.ci?.autoMergeKey) ||
		(crossRepo(next) && next.run?.step.kind === "merged" && before?.run?.step.kind !== "merged")
	)
		updates.push({ kind: "handed_over" });
	else if (handoff) updates.push({ kind: "merging" });
	if (before?.state === "review" && next.state !== "review" && !isEndedState(next.state))
		updates.push({ kind: "reworking" });
	if (before?.state !== next.state && isEndedState(next.state)) {
		const from = before?.state ?? null;
		if (next.state === "done") updates.push({ kind: "done", from });
		else if (next.state === "failed")
			updates.push({ kind: "failed", from, stop: next.run?.stopReason ?? null, ...causeOf(fact, why) });
		else updates.push({ kind: "cancelled", from, ...causeOf(fact, why) });
	}
	if (before && isEndedState(before.state) && !isEndedState(next.state))
		updates.push({ kind: "reopened", from: before.state, ...causeOf(fact) });
	return updates;
}
