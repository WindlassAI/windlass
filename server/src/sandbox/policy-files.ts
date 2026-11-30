/**
 * The files of an agent's managed policy the platform writes for a session, as root (`TurnSandbox.writePolicyFile`):
 * these exact paths and no other, on the server's side and on a runner's. `afterImage`: the content goes after the
 * image's own file of that path, a copy of which is `<path>.image`; a file without it is the platform's whole.
 * Nothing is imported here: the agents' records, the sandbox providers and the runner's protocol all read it.
 */
export const POLICY_FILES = [
	/** Claude Code's managed settings read every file of this directory with the image's own. */
	{ path: "/etc/claude-code/managed-settings.d/50-wlp-servers.json", afterImage: false },
	/** Codex reads its requirements from this one file. */
	{ path: "/etc/codex/requirements.toml", afterImage: true },
] as const;

export type PolicyFilePath = (typeof POLICY_FILES)[number]["path"];

/** Whether a file is one of `POLICY_FILES`, written the way that file is. */
export const isPolicyFile = (file: { path: string; afterImage?: boolean }): boolean =>
	POLICY_FILES.some(known => known.path === file.path && known.afterImage === (file.afterImage === true));
