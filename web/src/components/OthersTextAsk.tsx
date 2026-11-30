/**
 * A person's own session asks before it runs text from someone else (GitHub feedback from another account), as an
 * item does (`SessionSnapshot.othersText`): run it anyway, which covers the rest of the session, or leave it. The
 * question is the platform's own text; the sources name who wrote the text, as plain text.
 */
import type { OthersTextChoice, OthersTextQuestion } from "@contract";
import { useId, useState } from "react";
import { WarnIcon } from "./Icons";

export interface OthersTextAskProps {
	question: OthersTextQuestion;
	/** Sends the choice. Throws an Error whose message is fit to show. */
	onChoose(choice: OthersTextChoice): Promise<void>;
	/** Nothing can be sent now (the connection is down). */
	offline?: boolean;
}

export function OthersTextAsk({ question, onChoose, offline = false }: OthersTextAskProps) {
	const title = useId();
	const [busy, setBusy] = useState<OthersTextChoice | null>(null);
	const [error, setError] = useState<string | null>(null);
	const disabled = busy !== null || offline;
	const choose = async (choice: OthersTextChoice) => {
		setBusy(choice);
		setError(null);
		try {
			await onChoose(choice);
		} catch (failure) {
			setError(failure instanceof Error && failure.message ? failure.message : "That did not go through. Try again.");
		} finally {
			setBusy(null);
		}
	};
	return (
		<section className="others-text-ask" aria-labelledby={title}>
			<p className="secret-ask-title" id={title}>
				<WarnIcon size={13} className="secret-ask-lock" />
				<span>Run text from someone else?</span>
			</p>
			<p className="others-text-ask-text">{question.text}</p>
			<div className="item-choices">
				<button
					type="button"
					className="button button-outline"
					disabled={disabled}
					onClick={() => void choose("run_anyway")}
				>
					{busy === "run_anyway" ? "Sending…" : "Run it anyway"}
				</button>
				<button type="button" className="button button-quiet" disabled={disabled} onClick={() => void choose("leave")}>
					{busy === "leave" ? "Sending…" : "Leave it"}
				</button>
			</div>
			{error ? (
				<p className="callout callout-bad" role="alert">
					<WarnIcon />
					<span>{error}</span>
				</p>
			) : null}
		</section>
	);
}
