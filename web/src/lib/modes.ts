/**
 * An agent's modes: how it asks before it acts. Each agent has its own list, and the session holds
 * the one chosen for its next prompt (`SessionSummary.mode`).
 *
 * - External agents use the machine's report before their first turn, then the open session's
 *   modes. Older runner reports can omit options. Each starts in its record's `sessionMode` where that is
 *   offered: Claude Code in Auto, OpenCode in Full, which an image from before it does not report.
 * - Windlass: Ask, and the approval the sandbox profile was built for (Auto with Windlass's command
 *   sandbox, Full without one), which is the default.
 *
 * A work item's agents keep their profile's mode, and the session lists none (server/src/actors/user.ts).
 */
import {
	CLAUDE_LAUNCH_MODES,
	CODEX_MODE,
	type HarnessId,
	WINDLASS_MODES,
	type SessionMode,
	type SessionSummary,
} from "@contract";
import { CLAUDE, CODEX, OPENCODE } from "../../../server/src/sandbox/harnesses.js";

/** What Claude Code is launched in unless chosen otherwise (server/src/sandbox/acp-harness.ts). */
export const CLAUDE_DEFAULT_MODE = CLAUDE.sessionMode;

/** The sandbox profile the agent would launch in; null while none is known, and Windlass then has no modes to offer yet. */
type LaunchProfile = object | null;
type LaunchModes = { modes: SessionMode[]; default: string };

const LAUNCH_MODES: Record<HarnessId, (profile: LaunchProfile) => LaunchModes | null> = {
	claude: () => ({ modes: [...CLAUDE_LAUNCH_MODES], default: CLAUDE_DEFAULT_MODE }),
	codex: () => ({ modes: [], default: CODEX.sessionMode }),
	opencode: () => ({ modes: [], default: OPENCODE.sessionMode }),
	windlass: profile => (profile === null ? null : { modes: WINDLASS_MODES, default: "full" }),
};

/** The modes a new agent is offered, and the one it starts on. */
export function launchModes(harness: HarnessId, profile: LaunchProfile): LaunchModes | null {
	// A harness this build does not know (a newer server) gets Windlass's modes, as before the table.
	return (Object.hasOwn(LAUNCH_MODES, harness) ? LAUNCH_MODES[harness] : LAUNCH_MODES.windlass)(profile);
}

/** The modes a session can be put in: the ones it reported, or before that the ones its agent is launched with. */
export function sessionModes(summary: Pick<SessionSummary, "harness" | "availableModes">): SessionMode[] {
	if (summary.availableModes.length > 0) return summary.availableModes;
	return launchModes(summary.harness ?? "windlass", {})?.modes ?? [];
}

/** The session's current mode, by its name; a mode its list does not have is shown by its id. */
export function currentMode(summary: Pick<SessionSummary, "harness" | "availableModes" | "mode">): SessionMode {
	return (
		sessionModes(summary).find(mode => mode.id === summary.mode) ?? {
			id: summary.mode,
			name: summary.mode,
			description: null,
		}
	);
}

/** Every mode an agent has; OpenCode's are its own report's. */
const KNOWN_MODES: Record<HarnessId, () => readonly SessionMode[]> = {
	codex: () => [CODEX_MODE],
	claude: () => CLAUDE_LAUNCH_MODES,
	windlass: () => WINDLASS_MODES,
	opencode: () => [],
};

/** A mode by its name, for a line that names one outside a session: "Plan", "Auto"; an id no list has is shown as it is. */
export function modeName(harness: HarnessId, id: string): string {
	const known = Object.hasOwn(KNOWN_MODES, harness) ? KNOWN_MODES[harness]() : [];
	return known.find(mode => mode.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** The modes that let the agent act without asking anything: said in the warning tone where the sandbox's facts are. */
export const OPEN_MODES: ReadonlySet<string> = new Set(["bypassPermissions", "full", CODEX_MODE.id]);
