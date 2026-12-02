/**
 * What taking a picker's option also changes, in words, from `agentChoices` and `placeChoices`
 * (server/src/factory/decide-run.ts): no option is a dead end because of another; it says what it changes instead.
 */
import type { MachineSummary } from "@contract";
import type { AgentChoiceRun, PlaceChoiceRun } from "../../../server/src/factory/decide-run";
import { HARNESS_NAMES } from "./acp";
import { placeName } from "./run";

/** An agent refused as the choice stands, open to take where one change lets it run: what taking it changes. */
export function agentNote(choice: AgentChoiceRun, machines: readonly MachineSummary[] | null): string | null {
	if (!choice.refused) return null;
	if (choice.onDefault) return "switches to its default model";
	if (!choice.elsewhere) return null;
	const where = `moves to ${placeName(choice.elsewhere.place, machines)}`;
	return choice.elsewhere.onDefault ? `${where}, on its default model` : where;
}

/** A place refused as the choice stands, open to take where one change lets it run: what taking it changes. */
export function placeNote(choice: PlaceChoiceRun): string | null {
	const { fix } = choice;
	if (!choice.refused || !fix) return null;
	const name = HARNESS_NAMES[fix.runs];
	const onDefault = fix.model === null;
	if (fix.agent === undefined) return `runs ${name}'s default model there`;
	const change = fix.agent === null ? `runs ${name} there instead` : `sets the agent to ${name}`;
	return onDefault ? `${change}, on its default model` : change;
}
