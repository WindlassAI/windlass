/**
 * The person's own MCP servers (Settings) for an ACP agent that takes them in `session/new` (`userServers`
 * `{ via: "session-new" }`, harnesses.ts): what each saved definition becomes there, and which are left out and why.
 *
 * What the agent is given is held to what Windlass is given of the same servers, or less:
 *
 *   asking     An agent that cannot be held to asking before a server's tools run (OpenCode: its commands can
 *              answer or rewrite its permission rules; docs/known-limitations.md) gets only the servers the
 *              person set to run without asking, and none in a turn that starts with text from someone else in the
 *              session. Text it reads later in the turn does not cut them off, as Windlass's taint does. An agent
 *              that can be held to it (`asks`: Claude Code, by rules written for the session) gets the others too,
 *              named in `ask`, and is asked about every server once the session holds such text, as Windlass is;
 *              in a work item's turn, where nobody answers, it gets none it would have to ask about.
 *   names      A name that could pass for the platform's server or one of its tools is left out
 *              (`shadowsPlatformServer`), and so is one under which a tool would take the name of one of the agent's
 *              own (`AcpProfile.ownTools`): `<server>_<tool>` replaces the agent's tool of that name. A remote server
 *              picks its own tools, so the name is what is checked.
 *   commands   A server started by a command runs as the agent's child, outside any command sandbox of the agent's
 *              own. Where the agent's commands are held in one (`AcpProfile.sandboxedOn`), it is left out; where they
 *              are not, it can do no more than the agent's commands can.
 *   policy     An agent whose image allows a server only by naming it (`AcpProfile.serverPolicy`) is named the
 *              session's in a file only root can change, by name, address, command and arguments: nothing of `env`
 *              or `headers`, so no secret's value. A server that file cannot name is left out (`unnamed`), and so
 *              is one reached by a transport the agent's record does not have: the file names exactly what the
 *              session declares.
 *   secrets    `${NAME}` in `env` and `headers` is read only from what the agent's commands get (`commandSecrets`),
 *              so a server holds no value its commands were not given. A server that reads another is left out. `${NAME}` anywhere else (`command`, `args`, `url`) is not read by
 *              the platform either (`definitionReads`): such a server is left out rather than handed the text as written.
 *   network    On a hosted sandbox whose network is limited to named hosts, a server reached at a host the sandbox
 *              cannot reach is left out with where to allow it: the agent would drop it without a word.
 *   the rest   What ACP cannot carry is not dropped silently: a server whose definition names a working directory
 *              (`cwd`) or limits its tools (`tools`) is left out. `timeoutSeconds`, `startupTimeoutSeconds` and
 *              `untrusted` are Windlass's and not passed.
 *
 * A person's servers are declared as ACP's `stdio` and `http`/`sse` entries: the agent reaches them itself, not
 * through the image's wlp-acp-mcp, which serves only the platform's `"type": "acp"` server.
 */
import { shadowsPlatformServer } from "../personal-server-definition.js";
import type { TurnPersonalServer } from "./api.js";

type Pair = { name: string; value: string };

/** A server as ACP's `session/new` declares it: started by a command, or reached at an address. */
export type AcpMcpServer =
	| { name: string; command: string; args: string[]; env: Pair[] }
	| { type: "http" | "sse"; name: string; url: string; headers: Pair[] };

export interface AcpServerPlan {
	servers: AcpMcpServer[];
	/** Of `servers`, by name: those the agent asks about before each of their tools, and those it runs without asking. Only for an agent that `asks`. */
	ask: string[];
	unasked: string[];
	/**
	 * The saved servers not given, each with why in one clause. Disabled ones are not listed. `repeats`: the same
	 * every turn whatever the turn holds (a server set to be asked about), so said once per session.
	 */
	left: LeftServer[];
}

export type LeftServer = { name: string; why: string; repeats?: true };

/** A hosted sandbox's network where it is limited: the hosts it reaches ("restricted"), or only the model API ("none"). */
export type ServerNetwork = { mode: "restricted" | "none"; hosts: readonly string[] };

export interface AcpServerTerms {
	/** The agent, by name, for the reasons. */
	agent: string;
	/** Whether a server started by a command may be given: not where the agent's commands are in a sandbox of its own. */
	commands: boolean;
	/** What `${NAME}` reads: the values that reach MCP servers in this sandbox. */
	values: Readonly<Record<string, string>>;
	/** Whether the session holds text from someone else as the turn starts: then no server runs without asking. */
	outsideText: boolean;
	/** Whether the agent is held to asking before a server's tools, by rules of the platform's naming each server. */
	asks?: boolean;
	/** Whether nobody answers the turn's questions (a work item's): then no server that would be asked about. */
	unattended?: boolean;
	/** Why the agent's policy file cannot name a server, in one clause; null where it can (`AcpProfile.serverPolicy`). */
	unnamed?: (
		server: { name: string; command: string; args: readonly string[] } | { name: string; url: string },
	) => string | null;
	/** The agent's own tool names and permission keys (`AcpProfile.ownTools`). */
	ownTools: readonly string[];
	/** A hosted sandbox's limited network; absent where the sandbox's network is not limited by host. */
	network?: ServerNetwork;
}

/**
 * What an ACP agent's commands get of the saved secrets, and so all its servers' `${NAME}` may read: those for the
 * agent's commands (scope "agent") that this session was granted (`request_secret`). The caller passes the
 * repository's in a repository's session, the account's otherwise, and none to a reviewer.
 */
export function commandSecrets(
	secrets: readonly { name: string; scope: string; value: string }[],
	granted: readonly string[] | undefined,
): Record<string, string> {
	return Object.fromEntries(
		secrets.filter(s => s.scope === "agent" && granted?.includes(s.name)).map(s => [s.name, s.value]),
	);
}

/** `${NAME}`, as Windlass reads it in a definition (personal-server-definition.ts, `definitionReads`). */
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const HAS_VARIABLE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether a server of this name could take the name of one of the agent's own tools or permission keys: the agent
 * names its tools `<name>_<tool>` with every character but a letter, a digit, `_` or `-` read as `_` (read here in
 * lower case as well), so a name that is one of them, or that with `_` begins one, could.
 */
export function shadowsOwnTool(name: string, ownTools: readonly string[]): boolean {
	const read = name.toLowerCase().replace(/[^a-z0-9_-]/g, "_");
	return ownTools.some(tool => tool === read || tool.startsWith(`${read}_`));
}

/**
 * A name a permission rule can hold for one server alone, for an agent that names a tool `mcp__<server>__<tool>` and
 * reads every character but a letter, a digit, `_` or `-` as `_`: none of those characters, and no `__`, so that no
 * two names read the same and none reads as another server with a tool.
 */
const RULE_NAME = /^[A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*$/;

/** The pairs of `env` or `headers` with each `${NAME}` read; the first name with no value instead, where one has none. */
function pairs(raw: unknown, values: Readonly<Record<string, string>>): Pair[] | { missing: string } {
	const out: Pair[] = [];
	for (const [name, value] of Object.entries(isObject(raw) ? raw : {})) {
		if (typeof value !== "string") continue;
		let missing: string | null = null;
		const read = value.replace(VARIABLE, (whole, variable: string) => {
			if (Object.hasOwn(values, variable)) return values[variable]!;
			missing ??= variable;
			return whole;
		});
		if (missing !== null) return { missing };
		out.push({ name, value: read });
	}
	return out;
}

/** A server's address as the network check reads it: host in lower case without a trailing dot, scheme and port. */
function addressOf(url: string): { host: string; https: boolean; port: string } | null {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
		return host ? { host, https: parsed.protocol === "https:", port: parsed.port } : null;
	} catch {
		return null;
	}
}

/** The sandbox's own loopback: reached inside it whatever its network allows. */
const LOOPBACK = (host: string) => host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
/** An IP address rather than a host name: a sandbox's network list takes names only (hosted-network.ts, `isHostName`). */
const ADDRESS = (host: string) => host.startsWith("[") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);

/**
 * Why a server reached at `url` is not reachable on `network`; null where it is. A hosted sandbox limited to named
 * hosts reaches each only over HTTPS on port 443, by its name; anything else is refused without a word to the agent.
 */
function unreachable(url: string, network: ServerNetwork | undefined): string | null {
	if (!network) return null;
	const address = addressOf(url);
	if (address === null) return "its address cannot be read";
	const { host, https, port } = address;
	if (LOOPBACK(host)) return null;
	if (network.mode === "none")
		return `it is reached at ${host}, and this deployment's hosted sandboxes reach no host but the model API`;
	if (ADDRESS(host))
		return `it is reached at the address ${host}, and a sandbox's network allows host names only, so no setting can allow it`;
	if (!https) return `it is reached over http, and this sandbox's network lets a host be reached only over https`;
	if (port !== "" && port !== "443")
		return `it is reached on port ${port}, and this sandbox's network lets a host be reached only on port 443`;
	if (network.hosts.includes(host)) return null;
	return `it is reached at ${host}, which this sandbox's network does not allow: allow that host in the repository's network settings, or ask the deployment's operator`;
}

/** What the saved servers become in `session/new` for one turn of an agent, by `terms`. */
export function acpServerPlan(saved: readonly TurnPersonalServer[], terms: AcpServerTerms): AcpServerPlan {
	const plan: AcpServerPlan = { servers: [], ask: [], unasked: [], left: [] };
	const leave = (name: string, why: string, repeats?: true) =>
		plan.left.push({ name, why, ...(repeats && { repeats }) });
	const agent = terms.agent;
	for (const { name, definition, unasked } of saved) {
		if (definition.enabled === false) continue;
		const command = typeof definition.command === "string" ? definition.command : null;
		const url = typeof definition.url === "string" ? definition.url : null;
		if (command === null && url === null) continue;
		const args = Array.isArray(definition.args) ? definition.args.map(String) : [];
		if (unasked !== true && !terms.asks) {
			leave(name, `${agent} cannot be made to ask before its tools run, and it is set to be asked about`, true);
			continue;
		}
		if (terms.outsideText && !terms.asks) {
			leave(name, `this session holds text from someone else, and ${agent} would run its tools without asking`);
			continue;
		}
		// Asked about as the person set, and whatever they set once text from someone else is in the session.
		const asked = unasked !== true || terms.outsideText;
		if (asked && terms.unattended) {
			leave(
				name,
				unasked !== true
					? "it is set to be asked about, and nobody answers a work item's questions"
					: "this session holds text from someone else, so its tools would be asked about, and nobody answers a work item's questions",
				...(unasked !== true ? [true as const] : []),
			);
			continue;
		}
		if (shadowsPlatformServer(name)) {
			leave(name, "its name could pass for the platform's own tools: save it under another name");
			continue;
		}
		if (shadowsOwnTool(name, terms.ownTools)) {
			leave(name, `its tools could take the names of ${agent}'s own: save it under another name`);
			continue;
		}
		if (terms.asks && !RULE_NAME.test(name)) {
			leave(name, `${agent} reads its name as another could be read ("." or "__"): save it under another name`);
			continue;
		}
		if (command !== null && !terms.commands) {
			leave(name, `it is started by a command, which would run outside ${agent}'s command sandbox`);
			continue;
		}
		if (definition.cwd !== undefined) {
			leave(name, `${agent} cannot be told its working directory (cwd)`);
			continue;
		}
		if (definition.tools !== undefined) {
			leave(name, `${agent} cannot be kept to the tools it allows (tools)`);
			continue;
		}
		if ([command ?? "", ...args, url ?? ""].some(text => HAS_VARIABLE.test(text))) {
			leave(
				name,
				"it reads a ${NAME} in its command, arguments or address, where none is read: only env and headers are",
			);
			continue;
		}
		const read = pairs(command !== null ? definition.env : definition.headers, terms.values);
		if ("missing" in read) {
			leave(name, `it reads ${read.missing}, and this session's commands were not given a secret of that name`);
			continue;
		}
		// Started by its command if it names one (a saved definition never names both): only an address is reached.
		if (command === null && url !== null) {
			const why = unreachable(url, terms.network);
			if (why !== null) {
				leave(name, why);
				continue;
			}
		}
		const unnamed = terms.unnamed?.(command !== null ? { name, command, args } : { name, url: url! }) ?? null;
		if (unnamed !== null) {
			leave(name, unnamed, true);
			continue;
		}
		if (terms.asks) (asked ? plan.ask : plan.unasked).push(name);
		if (command !== null) plan.servers.push({ name, command, args, env: read });
		else
			plan.servers.push({
				type: definition.protocol === "legacy" ? "sse" : "http",
				name,
				url: url!,
				headers: read,
			});
	}
	return plan;
}

/**
 * The plan with the servers reached at an address left out where the agent's `initialize` says it takes neither
 * transport (`mcpCapabilities`): the agent would refuse the whole `session/new`.
 */
export function withTransports(plan: AcpServerPlan, mcp: { http?: unknown; sse?: unknown }): AcpServerPlan {
	const takes = (server: AcpMcpServer) => !("type" in server) || mcp[server.type] === true;
	const dropped = plan.servers.filter(server => !takes(server)).map(server => server.name);
	if (dropped.length === 0) return plan;
	return {
		...plan,
		servers: plan.servers.filter(takes),
		ask: plan.ask.filter(name => !dropped.includes(name)),
		unasked: plan.unasked.filter(name => !dropped.includes(name)),
		left: [
			...plan.left,
			...dropped.map(name => ({ name, why: "the agent takes no MCP server reached at an address" })),
		],
	};
}

/** The timeline's line for a server left out. */
export const leftNote = (agent: string, left: { name: string; why: string }) =>
	`Your MCP server "${left.name}" was not given to ${agent} for this turn: ${left.why}.`;
