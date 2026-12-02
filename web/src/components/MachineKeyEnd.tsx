import { useId } from "react";
import { typedKeyEnd } from "../lib/machines";

/**
 * The machine key with its end left to type. The page is given only the start; the end is read from the terminal
 * where the machine is being connected, so a code or link someone else sent cannot be approved with a click.
 */
export function MachineKeyEnd({
	start,
	value,
	onChange,
	readOnly,
	invalid,
	inputRef,
}: {
	/** The key's first half, as the platform worked it out from the key that asked to pair. */
	start: string;
	value: string;
	onChange(value: string): void;
	readOnly?: boolean;
	/** The platform refused these characters. */
	invalid?: boolean;
	inputRef?: (element: HTMLInputElement | null) => void;
}) {
	const ids = { input: useId(), note: useId() };
	return (
		<div>
			<label className="label" htmlFor={ids.input}>
				Machine key
			</label>
			<div className="machine-key-row">
				<span>{start}-</span>
				<input
					id={ids.input}
					className={`input input-mono machine-code${invalid ? " input-invalid" : ""}`}
					value={value}
					placeholder="•••••"
					inputMode="text"
					autoComplete="off"
					autoCapitalize="characters"
					spellCheck={false}
					// Room for a whole key pasted in: its second half is kept.
					maxLength={11}
					aria-describedby={ids.note}
					aria-invalid={invalid || undefined}
					readOnly={readOnly}
					onChange={event => onChange(typedKeyEnd(event.target.value))}
					ref={inputRef}
				/>
			</div>
			<p className="field-note" id={ids.note}>
				Type the five characters that follow <code>{start}-</code> in the terminal where you are connecting the machine.
				If someone else gave them to you, stop: the machine is theirs.
			</p>
		</div>
	);
}
