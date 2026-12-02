/**
 * The sandbox profile of each place. There is one per place, so a profile is never a choice: Hosted runs
 * the deployment's (`e2b-open`, `daytona`, or `docker-hardened` on a server that makes local containers),
 * a person's machine runs `docker-hardened`.
 */
export type SandboxProfileId = "docker-hardened" | "e2b-open" | "daytona";

/** Windlass asks, or runs commands without asking. */
export const WINDLASS_MODES = [
	{ id: "ask", name: "Ask", description: "Ask before writes, commands, network access and MCP calls." },
	{ id: "full", name: "Full", description: "Runs commands without asking." },
];

/** Codex's one mode: its own sandbox is off, and the sandbox machine holds its commands. */
export const CODEX_MODE = {
	id: "agent-full-access",
	name: "Container access",
	description: "Commands run as agent in this machine’s container, with this machine’s egress setting.",
};

/**
 * Profiles that records were saved with before every sandbox ran its commands directly, the profile of the
 * same place each is read as, and the session modes that existed only in them, with the mode each is read as.
 * This is the one place a former id is known: `readStored` applies it to every record the server reads back,
 * and `currentProfile` to an id read from anywhere else (a container's label, a microVM's metadata).
 */
const FORMER_PROFILES: Readonly<Record<string, SandboxProfileId>> = {
	"docker-windlass-sandbox": "docker-hardened",
	e2b: "e2b-open",
};
const FORMER_MODES: Readonly<Record<string, { read: Readonly<Record<string, string>>; modes: typeof WINDLASS_MODES }>> =
	{
		windlass: { read: { auto: "full" }, modes: WINDLASS_MODES },
		codex: { read: { "read-only": CODEX_MODE.id, "workspace-write": CODEX_MODE.id }, modes: [CODEX_MODE] },
	};

export const currentProfile = (id: string): string => FORMER_PROFILES[id] ?? id;

/** A session's record (its meta or its summary) that names a former profile: its mode and the modes it lists, as its place has them now. */
function currentModes(record: Record<string, unknown>): void {
	// A meta names its agent `harness`, a summary `agent`.
	const named = record.agent ?? record.harness;
	const former = FORMER_MODES[typeof named === "string" ? named : "windlass"];
	if (!former) return;
	if (typeof record.mode === "string") record.mode = former.read[record.mode] ?? record.mode;
	if (Array.isArray(record.availableModes)) record.availableModes = former.modes;
}

function current(value: unknown): void {
	if (typeof value !== "object" || value === null) return;
	if (!Array.isArray(value)) {
		const record = value as Record<string, unknown>;
		for (const key of ["profile", "machineProfile", "hostedProfile"] as const) {
			const id = record[key];
			if (typeof id !== "string" || !(id in FORMER_PROFILES)) continue;
			record[key] = FORMER_PROFILES[id];
			if (key === "profile") currentModes(record);
		}
	}
	for (const inner of Object.values(value)) current(inner);
}

/**
 * `JSON.parse` for a record the server saved: session meta and summaries, items with their parts and plans,
 * placements, saved defaults. Every `profile`, `machineProfile` and `hostedProfile` in it that names a
 * former profile comes back as the current one, so nothing that reads the record meets an id it does not know.
 */
export function readStored<T>(json: string): T {
	const value: unknown = JSON.parse(json);
	current(value);
	return value as T;
}

/** What a profile's commands reach, by its network policy: the one line a place says about its sandbox. */
export function openLine(network: "open" | "restricted" | "none"): string {
	return network === "open"
		? "Commands run freely and can reach the internet."
		: network === "restricted"
			? "Commands run freely and reach only allowed hosts."
			: "Commands run freely, with no internet.";
}
