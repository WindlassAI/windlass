import type { ResolvedRun } from "../../../server/src/factory/decide-run";
import { refusedForModel } from "../lib/run";

/**
 * Why decideRun refuses the run, as a form shows it under its pickers; where the saved or chosen model is what can't
 * run (rule 5: no model is swapped in), "Pick another model" opens the model picker. Nothing where the run runs.
 */
export function RefusalNote({
	run,
	onPickModel,
	className = "field-note tone-warn",
}: {
	run: Pick<ResolvedRun, "refused" | "refusedCode">;
	/** Opens the form's model picker; absent where the form has none. */
	onPickModel?: () => void;
	className?: string;
}) {
	if (!run.refused) return null;
	const pick = !!onPickModel && refusedForModel(run);
	// The sentence ends with what to do; where that is picking a model, the button says it in its place.
	const said = pick ? run.refused.replace(/\s*Pick another model\.$/, "") : run.refused;
	return (
		<p className={className} role="status">
			{said}
			{pick ? (
				<>
					{" "}
					<button type="button" className="link" data-action="pick-model" onClick={onPickModel}>
						Pick another model
					</button>
				</>
			) : null}
		</p>
	);
}
