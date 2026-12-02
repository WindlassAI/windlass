/**
 * The model menu with the agents always in view: a row atop it of "Auto" and one logo per agent, a line under the row
 * saying who runs the work, then the model groups (`offeredGroups`). It decides nothing: which agent is chosen, which
 * one Auto picks and which are refused all come in as props.
 *
 * Keyboard: the focus stays on the menu's list. ←→ from any row move over the logos and ↵ (or Space) takes the one
 * reached; ↑↓ go back to the rows. The reached logo is the list's active descendant (`MenuSpec.owns`). In the filter
 * field ←→ move the text cursor while it holds text; once it is empty they reach the logos again.
 */
import type { HarnessId } from "@contract";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { HARNESS_NAMES } from "../lib/acp";
import { Menu, type MenuGroup, type MenuItem, type MenuProps, type MenuSpec } from "./ui/Menu";
import { AgentLogo } from "./ui/Pill";
import { Tooltip } from "./ui/Tooltip";

/** One agent as the row draws it: pressed, Auto's pick (dashed), open to choose, or refused (with why). */
export type AgentState = "chosen" | "auto-pick" | "available" | "refused";

export interface AgentChoice {
	id: HarnessId;
	state: AgentState;
	reason?: string;
	/** What taking it changes besides the agent ("switches to its default model", "moves to nas"): it is still open to take. */
	note?: string;
}

export interface AgentModelMenuOptions {
	label?: string;
	/** In display order. */
	agents: readonly AgentChoice[];
	/** Auto is pressed: no agent is chosen. */
	auto: boolean;
	/** A running session's agent: only it is pressed, and nothing else can be taken. */
	locked?: HarnessId;
	/** null is Auto. */
	onAgent(id: HarnessId | null): void;
	/** The models, from `offeredGroups`. */
	groups: MenuGroup[];
	/** Above the row: a catalog error, a refusal. */
	notes?: ReactNode;
	footer?: ReactNode;
	empty?: ReactNode;
	/** The stop ←→ reached: 0 is Auto, then the agents in order; null while the rows have the keys. */
	focus: number | null;
	onFocus(index: number | null): void;
	/** The row's DOM id; each stop's id is built from it. */
	rowId: string;
}

/** One stop of the row: Auto, or an agent. */
interface Stop {
	id: HarnessId | null;
	name: string;
	pressed: boolean;
	/** Auto's pick: drawn dashed. */
	pick: boolean;
	/** Why it can't be taken; null when it can. */
	blocked: string | null;
	/** What taking it changes besides the agent. */
	note: string | null;
}

function stopsOf({ agents, auto, locked }: Pick<AgentModelMenuOptions, "agents" | "auto" | "locked">): Stop[] {
	const running = locked ? `${HARNESS_NAMES[locked]} is running this session.` : null;
	const autoStop: Stop = {
		id: null,
		name: "Auto",
		pressed: !locked && auto,
		pick: false,
		blocked: running,
		note: null,
	};
	return [
		autoStop,
		...agents.map(agent => {
			const refused = agent.state === "refused" ? (agent.reason ?? "Not available here.") : null;
			return {
				id: agent.id,
				name: HARNESS_NAMES[agent.id],
				pressed: locked ? locked === agent.id : agent.state === "chosen",
				pick: !locked && auto && agent.state === "auto-pick",
				blocked: locked ? (locked === agent.id ? null : running) : refused,
				note: locked || refused ? null : (agent.note ?? null),
			};
		}),
	];
}

/** The line under the row: who runs the work, in a few words. */
export function agentLine({ agents, auto, locked }: Pick<AgentModelMenuOptions, "agents" | "auto" | "locked">): string {
	if (locked) return HARNESS_NAMES[locked];
	const chosen = agents.find(agent => agent.state === "chosen");
	if (!auto && chosen) return HARNESS_NAMES[chosen.id];
	const pick = agents.find(agent => agent.state === "auto-pick");
	return pick ? `Automatic · picks ${HARNESS_NAMES[pick.id]}` : "Automatic";
}

/** Whether a key went to the filter field while it holds text: there ←→ move the text cursor, not over the logos. */
const typing = (event: KeyboardEvent<HTMLElement>) => {
	const target = event.target as HTMLInputElement | null;
	return target?.tagName === "INPUT" && target.value !== "";
};

/** The menu's spec: the agent row as its header, and ←→ / ↵ over the row taken from every model row. */
export function agentModelMenu(options: AgentModelMenuOptions): MenuSpec {
	const { groups, focus, onFocus, onAgent, rowId, notes } = options;
	const stops = stopsOf(options);
	const stopId = (stop: Stop) => `${rowId}-${stop.id ?? "auto"}`;
	const take = (index: number) => {
		const stop = stops[index];
		onFocus(null);
		if (stop && stop.blocked === null && !stop.pressed) onAgent(stop.id);
	};
	const reached = focus === null ? undefined : stops[focus];

	const onKey: MenuItem["onKey"] = event => {
		if (focus !== null && (event.key === "Enter" || event.key === " ")) {
			take(focus);
			return true;
		}
		if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && !typing(event)) {
			const count = stops.length;
			const from =
				focus ??
				Math.max(
					0,
					stops.findIndex(stop => stop.pressed),
				);
			onFocus((from + (event.key === "ArrowRight" ? 1 : count - 1)) % count);
			return true;
		}
		// ↑↓ and the rest: the rows have the keys again.
		if (focus !== null) onFocus(null);
		return false;
	};
	const withKeys = (item: MenuItem): MenuItem => ({
		...item,
		keyHint: "agent",
		activeDescendant: reached ? stopId(reached) : item.activeDescendant,
		onKey: event => onKey(event) || (item.onKey?.(event) ?? false),
	});

	const row = (
		<div className="picker-agents picker-agent-row">
			<div className="agent-switch" role="group" aria-label="Agent" id={rowId}>
				{stops.map((stop, index) => {
					const classes = [
						"agent-switch-button",
						stop.id === null && "agent-switch-auto",
						stop.pressed && "agent-switch-chosen",
						stop.pick && "agent-switch-pick",
						focus === index && "agent-switch-focus",
						stop.note && "agent-switch-moves",
					]
						.filter(Boolean)
						.join(" ");
					const tip = stop.blocked
						? `${stop.name}: ${stop.blocked}`
						: stop.note
							? `${stop.name} · ${stop.note}`
							: stop.pick
								? `${stop.name} · Auto's pick`
								: stop.name;
					return (
						<Tooltip key={stop.id ?? "auto"} content={tip}>
							<button
								type="button"
								tabIndex={-1}
								id={stopId(stop)}
								className={classes}
								data-agent={stop.id ?? "auto"}
								data-state={stop.pick ? "auto-pick" : undefined}
								aria-pressed={stop.pressed}
								aria-label={stop.name}
								aria-description={stop.note ?? undefined}
								aria-disabled={stop.blocked !== null || undefined}
								onPointerDown={event => event.preventDefault()}
								onClick={() => take(index)}
							>
								{stop.id === null ? "Auto" : <AgentLogo id={stop.id} size={17} />}
							</button>
						</Tooltip>
					);
				})}
			</div>
			<p className="picker-agent-line" aria-live="polite">
				{agentLine(options)}
			</p>
		</div>
	);
	const offered = groups.reduce((sum, group) => sum + group.items.length, 0);
	return {
		label: options.label ?? "Model and agent",
		width: 360,
		maxHeight: 540,
		filter: offered > 7 ? { placeholder: "Filter models…" } : undefined,
		header: (
			<>
				{notes}
				{row}
			</>
		),
		owns: rowId,
		groups: groups.map(group => ({
			...group,
			items: group.items.map(item => (item.disabled ? item : withKeys(item))),
		})),
		empty: options.empty,
		footer: options.footer,
	};
}

/** The menu and its trigger; it keeps only which logo ←→ reached. `open` is controlled where the caller passes it. */
export function AgentModelMenu({
	trigger,
	open,
	onOpenChange,
	surface,
	side,
	...options
}: Omit<AgentModelMenuOptions, "focus" | "onFocus" | "rowId"> &
	Pick<MenuProps, "trigger" | "open" | "onOpenChange" | "surface" | "side">) {
	const rowId = useId();
	const [focus, setFocus] = useState<number | null>(null);
	return (
		<Menu
			spec={agentModelMenu({ ...options, focus, onFocus: setFocus, rowId })}
			trigger={trigger}
			open={open}
			surface={surface}
			side={side}
			onOpenChange={next => {
				setFocus(null);
				onOpenChange?.(next);
			}}
		/>
	);
}
