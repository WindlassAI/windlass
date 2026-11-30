/**
 * The person's own MCP servers (Settings) for an ACP agent that takes them in `session/new` (`userServers`
 * "session-new", harnesses.ts): what each saved definition becomes there, and which are left out and why.
 *
 * What the agent is given is held to what Windlass is given of the same servers, or less:
 *
 *   names      A name that could pass for the platform's server or one of its tools is left out
 *              (`shadowsPlatformServer`). The platform's server is declared first and keeps its name.
 *   commands   A server started by a command runs as the agent's child, outside any command sandbox of the agent's
 *              own. Where the agent's commands are held in one (`AcpProfile.sandboxedOn`), it is left out; where they
 *              are not, it can do no more than the agent's commands can.
 *   secrets    `${NAME}` in `env` and `headers` is read from the secrets that reach MCP servers in this sandbox, as
 *              Windlass's are (`windlassEnvironment`, repo-secrets.ts). A server that reads one that does not is left
 *              out, as Windlass does not start it.
 *   asking     A server's tools are asked about before each call unless its setting lets them run without asking,
 *              and every one is once text from someone else is in the session (the caller clears `unasked`). An
 *              agent that cannot be made to ask gets only servers that run without asking. In a work item nobody
 *              answers, and the platform allows what the agent asks (acp-harness.ts, `permission`): only servers that
 *              run without asking are given there.
 *   the rest   What ACP cannot carry is not dropped silently: a server whose definition names a working directory
 *              (`cwd`) or limits its tools (`tools`) is left out, since the agent would start it elsewhere or offer
 *              every tool. `timeoutSeconds`, `startupTimeoutSeconds` and `untrusted` are Windlass's and not passed.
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
	/** The given servers whose tools the agent is to ask about before each call. */
	asked: string[];
	/** The saved servers not given, each with why in one clause. Disabled ones are not listed. */
	left: { name: string; why: string }[];
}

export interface AcpServerTerms {
	/** Whether a server started by a command may be given: not where the agent's commands are in a sandbox of its own. */
	commands: boolean;
	/** What `${NAME}` reads: the values that reach MCP servers in this sandbox. */
	values: Readonly<Record<string, string>>;
	/** A work item's turn, where nobody answers the agent's questions. */
	unattended: boolean;
	/** Whether the agent can be made to ask before a server's tools run (acp-harness.ts, `serverPermissions`). */
	canAsk: boolean;
}

/** `${NAME}`, as Windlass reads it in a definition (personal-server-definition.ts, `definitionReads`). */
const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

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

/** What the saved servers become in `session/new` for one turn of an agent, by `terms`. */
export function acpServerPlan(saved: readonly TurnPersonalServer[], terms: AcpServerTerms): AcpServerPlan {
	const plan: AcpServerPlan = { servers: [], asked: [], left: [] };
	const leave = (name: string, why: string) => plan.left.push({ name, why });
	for (const { name, definition, unasked } of saved) {
		if (definition.enabled === false) continue;
		if (shadowsPlatformServer(name)) {
			leave(name, "its name could pass for the platform's own tools");
			continue;
		}
		const command = typeof definition.command === "string" ? definition.command : null;
		const url = typeof definition.url === "string" ? definition.url : null;
		if (command === null && url === null) continue;
		if (command !== null && !terms.commands) {
			leave(name, "it is started by a command, which would run outside the agent's command sandbox");
			continue;
		}
		if (definition.cwd !== undefined) {
			leave(name, "the agent cannot be told its working directory (cwd)");
			continue;
		}
		if (definition.tools !== undefined) {
			leave(name, "the agent cannot be kept to the tools it allows (tools)");
			continue;
		}
		if (unasked !== true && terms.unattended) {
			leave(name, "nobody answers a work item's questions, and its tools are set to be asked about");
			continue;
		}
		if (unasked !== true && !terms.canAsk) {
			leave(name, "the agent cannot be made to ask before its tools run");
			continue;
		}
		const read = pairs(command !== null ? definition.env : definition.headers, terms.values);
		if ("missing" in read) {
			leave(name, `it reads ${read.missing}, and no saved secret of that name reaches MCP servers in this sandbox`);
			continue;
		}
		if (command !== null) {
			const args = Array.isArray(definition.args) ? definition.args.map(String) : [];
			plan.servers.push({ name, command, args, env: read });
		} else
			plan.servers.push({
				type: definition.protocol === "legacy" ? "sse" : "http",
				name,
				url: url!,
				headers: read,
			});
		if (unasked !== true) plan.asked.push(name);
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
		servers: plan.servers.filter(takes),
		asked: plan.asked.filter(name => !dropped.includes(name)),
		left: [
			...plan.left,
			...dropped.map(name => ({ name, why: "the agent takes no MCP server reached at an address" })),
		],
	};
}

/** The timeline's line for a server left out. */
export const leftNote = (agent: string, left: { name: string; why: string }) =>
	`Your MCP server "${left.name}" was not given to ${agent} for this turn: ${left.why}.`;
