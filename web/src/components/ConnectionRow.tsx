import type { ReactNode } from "react";

/**
 * One plan or key on Connections, the same shape for both (PlanRow, KeyRow): its name, a line about it (who it is
 * connected as; a key's last characters and when it was added and checked), what it is used for, notes, its state
 * tag and its actions.
 */
export function ConnectionRow({
	id,
	provider,
	className = "",
	state,
	target = false,
	loading = false,
	title,
	meta,
	uses,
	children,
	tag,
	actions,
}: {
	id: string;
	/** What the row is found by (`data-provider`). */
	provider: string;
	className?: string;
	/** "on", "bad" or "off"; absent while it is read. */
	state?: "on" | "bad" | "off";
	/** Whether a link names this row (`/connections#key-openai`): it is marked. */
	target?: boolean;
	loading?: boolean;
	title: ReactNode;
	meta?: ReactNode;
	uses?: ReactNode;
	/** Notes under it: a command to run, a check that failed. */
	children?: ReactNode;
	tag: ReactNode;
	actions: ReactNode;
}) {
	return (
		<li
			id={id}
			className={`usage-kept-row provider-row conn-row ${className}${target ? " conn-target" : ""}`}
			data-provider={provider}
			data-state={state}
			aria-current={target || undefined}
			aria-busy={loading || undefined}
		>
			<div className="usage-kept-main">
				<span className="usage-kept-title provider-name">{title}</span>
				{meta ? <p className="conn-row-meta">{meta}</p> : null}
				{uses}
				{children}
			</div>
			{tag}
			<div className="provider-actions">{actions}</div>
		</li>
	);
}
