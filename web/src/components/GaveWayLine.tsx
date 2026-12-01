import { type ResolvedRun, gaveWayWords } from "../../../server/src/factory/resolve-run";

/** The one line for a saved model that does not run (`gaveWayWords`); nothing where none gave way. */
export function GaveWayLine({
	run,
	className,
}: {
	run: Pick<ResolvedRun, "agent" | "model" | "gaveWay">;
	className?: string;
}) {
	const words = gaveWayWords(run);
	return words ? (
		<p className={className ?? "usage-note"} role="status">
			{words}
		</p>
	) : null;
}
