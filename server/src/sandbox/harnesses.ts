import {
	HARNESS_IDS,
	MODEL_PROVIDERS,
	PLAN_NAMES,
	PROVIDER_NAMES,
	isModelProvider,
	type CredentialRef,
	type ModelProvider,
	type ModelProviderStatus,
	type PlanProvider,
} from "../contract.js";
import { POLICY_FILES, type PolicyFilePath } from "./policy-files.js";
import type {
	HarnessOptions,
	HarnessId,
	ModelChoice,
	ModelList,
	PlatformToolName,
	SessionCapabilities,
	SessionMode,
} from "../contract.js";
import { CODEX_MODE } from "../contract/profiles.js";

/**
 * What an agent can do: one record per agent (Windlass's below, each ACP agent's on its `AcpProfile`). The
 * platform and the screens decide by these flags, never by the agent's id or name, so one shared path serves
 * every agent and an agent added later is one record more.
 */
export interface HarnessCapabilities {
	/** What the timeline stores for its turns. */
	events: "windlass" | "acp";
	/** How the next turn continues the conversation: Windlass's resolve and resume, ACP's resume, ACP's load, or not at all. */
	resume: "windlass" | "resume" | "load" | "none";
	/** A message sent into a running turn. */
	steer: boolean;
	/** Stopping one tool call of a running turn. */
	cancelCall: boolean;
	/** Questions to whoever has the session open. */
	questions: boolean;
	/**
	 * Which of the platform's tools this harness can be given (platform-tools.ts), by whichever transport it
	 * takes them: Windlass's host tools, or MCP over ACP for those that may be served from the sandbox.
	 * Without `publish`, the person publishes from the side panel.
	 */
	platformTools: readonly PlatformToolName[];
	/**
	 * Screenshots with a builder's report (`RunTurnInput.reportScreenshots`, `wlp-shot`): the agent has an image
	 * built on the screenshots sandbox image.
	 */
	reportScreenshots: boolean;
	/**
	 * How it files a plan critic's verdict, which can start a plan's work unasked, so only by a channel no other process
	 * in the sandbox can write to (factory/autonomy.ts, `PlanVerdictChannel`): Windlass's restricted reviewer through its
	 * host tool; an ACP agent by its own last message, in a run held to starting no process (`AcpQuirks.criticRules`).
	 * Null: it cannot check a plan, and its plans wait for the person.
	 */
	planVerdict: "host-tool" | "final-message" | null;
	/**
	 * How the person's own MCP servers (Settings) reach it: written into its configuration file in the sandbox
	 * ("config-file", Windlass's, which asks before their tools as the person set); declared in its `session/new`
	 * (ACP's `mcpServers`, acp-servers.ts); or not at all (`withheld`, why in one clause). In `session/new`, an agent
	 * that cannot be held to asking gets only those set to run without asking (`unaskedOnly`, why in one clause); one
	 * that can asks before their tools as the person set, by rules the platform writes for the session
	 * (`AcpQuirks.sessionRules`). Where the agent's image allows a server only by naming it, the platform names the
	 * session's in a file only root can change (`AcpProfile.serverPolicy`). Settings and the launch form say each
	 * clause after the agent's name.
	 */
	userServers: "config-file" | { via: "session-new"; unaskedOnly?: string } | { withheld: string };
	/** Whether a project's own MCP servers wait for the person's approval before they start. */
	projectServerApproval: boolean;
	/** The user's saved checks, run before the turn is called done: by Windlass as required checks, or by the platform between the agent's prompts (platform-checks.ts). */
	checks: "required" | "platform";
	/**
	 * How a building turn's saved secrets reach its commands: in the engine's own environment, with their names for
	 * it to pass to the commands it sandboxes ("pass-list": `passEnv`), or in the agent's environment, which its
	 * commands inherit ("inherited").
	 */
	savedSecrets: "pass-list" | "inherited";
	/**
	 * The variables the agent reads as its own sign-in. A saved secret of such a name is not put in its environment
	 * (`withoutOwnSignIn`, repo-secrets.ts), and the timeline says so: with it the agent would stop paying through
	 * the platform's relay. None of
	 * these agents has a setting that gives a variable to its commands and not to itself without writing the value
	 * to a file or into its configuration, so its commands do not get it either.
	 */
	ownSignIn: readonly string[];
	/** A home of the session's own for its commands. */
	sessionHome: boolean;
	/**
	 * What a turn reports of its use: token counts per model call, with the cache's share ("tokens"); how full
	 * the context is, and the turn's tokens where the agent answers its prompt with them ("context"); or nothing.
	 */
	usage: "tokens" | "context" | "none";
	/** Where the models a prompt may name come from: the account's plan, or the harness's own list. */
	models: "account" | "harness";
	/** Which credential sources can supply this harness. */
	signIn: readonly ("chatgpt" | "machine" | "platform-key")[];
	/**
	 * Whether its session is copied out of a sandbox that may be lost (`SandboxLayer.backups`), as its
	 * description of its session files says (session-files.ts). A machine's sandboxes have no copies.
	 */
	backups: boolean;
	/**
	 * Who holds a turn to a step limit (`RunTurnInput.maxSteps`): the engine itself (Windlass's model steps), the
	 * platform counting the turn's tool calls (platform-steps.ts), or nobody.
	 */
	steps: "engine" | "platform" | "none";
	/** A plan mode of the agent's own, chosen per prompt (`RunTurnInput.planMode`): Codex's collaboration plan mode. */
	planMode: boolean;
	/** A scripted model for a demo session (`Windlass.demoScript`). */
	demo: boolean;
	/**
	 * Who decides the modes a session may be put in: the platform ("fixed": Windlass's `WINDLASS_MODES`, Codex's
	 * one mode in contract/profiles.ts), so a chosen mode is checked against that list before launch; a fixed list it is
	 * launched with until it reports its own ("launch", Claude's `CLAUDE_LAUNCH_MODES`); or only its own report ("agent").
	 */
	modes: "fixed" | "launch" | "agent";
}

/** The platform's tools by name (platform-tools.ts); literal here so that this file imports nothing of the server's. */
const tools = (...names: PlatformToolName[]): readonly PlatformToolName[] => Object.freeze(names);
/** What an ACP agent takes over MCP: every tool platform-tools.ts's `TOOL_REACH` does not keep to Windlass's host tools (harness-check holds them equal). */
const MCP_PLATFORM_TOOLS = tools(
	"report",
	"ask_person",
	"request_secret",
	"publish",
	"push",
	"fetch_base",
	"file_plan",
	"file_review",
	"file_repo_setup",
	"file_repo_setup_review",
);

export const WINDLASS_CAPABILITIES: HarnessCapabilities = Object.freeze({
	events: "windlass",
	resume: "windlass",
	steer: true,
	cancelCall: true,
	questions: true,
	platformTools: tools(
		"publish",
		"report",
		"ask_person",
		"request_secret",
		"push",
		"fetch_base",
		"file_review",
		"file_plan_review",
		"file_repo_setup",
		"file_repo_setup_review",
	),
	reportScreenshots: true,
	planVerdict: "host-tool",
	userServers: "config-file",
	projectServerApproval: true,
	checks: "required",
	savedSecrets: "pass-list",
	// Its key variable for each provider (hosted-keys.ts). It reads the one of the provider its turn names, so only
	// the one a key-paid turn sets is withheld (sandbox/turn.ts); on a plan it signs in with none of them.
	ownSignIn: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY"],
	sessionHome: true,
	usage: "tokens",
	models: "account",
	signIn: ["chatgpt", "platform-key"] as const,
	backups: true,
	steps: "engine",
	planMode: false,
	demo: true,
	modes: "fixed",
});

/**
 * What every ACP agent shares; each profile below names its own record from it. Over MCP: only the tools that
 * may be served from inside the sandbox (platform-tools.ts, `TOOL_REACH`). The ACP harness refuses a turn that
 * asks for what its record lacks (acp-harness.ts, `unsupported`).
 */
const ACP_BASE: HarnessCapabilities = Object.freeze({
	events: "acp",
	resume: "resume",
	steer: true,
	cancelCall: false,
	questions: true,
	platformTools: tools(),
	reportScreenshots: false,
	planVerdict: null,
	// Each agent's record says whether it takes them, once it is known that it can do so safely.
	userServers: { withheld: "it has not been shown to take them safely" },
	projectServerApproval: false,
	checks: "platform",
	savedSecrets: "inherited",
	ownSignIn: [],
	sessionHome: false,
	usage: "context",
	models: "harness",
	signIn: ["machine", "platform-key"] as const,
	backups: false,
	steps: "platform",
	planMode: false,
	demo: false,
	modes: "agent",
});

const acpCapabilities = (own: Partial<HarnessCapabilities>): HarnessCapabilities =>
	Object.freeze({ ...ACP_BASE, ...own });

export interface AcpProfile {
	id: Exclude<HarnessId, "windlass">;
	name: string;
	command: string[];
	leftovers: string;
	steering: string;
	signedOutCodes: number[];
	/** The mode a work item's session starts in, every turn: one that never asks, since nobody answers an item's questions. */
	itemMode: string;
	/**
	 * The mode a person's session starts in where the agent offers it (`initialSessionModes`): for every agent, the
	 * one that runs commands in the sandbox without asking first, or decides that itself (Claude Code's Auto).
	 */
	sessionMode: string;
	/** Variables its sandbox container starts with beyond its image's (`docker run -e`), as `NAME=value`. */
	containerEnv?: readonly string[];
	/**
	 * How a work item counts the tokens this agent reports. "budget": against the item's token budget (an
	 * API key, billed by token). "subscription": shown, never counted, since a subscription is not billed by
	 * token; the item's turns and active time bound it instead. "sign-in": by the machine's sign-in method,
	 * kept on the item when it is filed. A turn whose payer is known counts by it instead (`paidPerToken`).
	 */
	itemTokens: "budget" | "subscription" | "sign-in";
	/** With `itemTokens` "sign-in": the methods a work item may be filed with. The machine reports which it has. */
	itemSignIns?: readonly SignInMethod[];
	/**
	 * Whether a work item may run this agent. When false, filing one is refused (`itemHarnessProblem`), and
	 * an unattended turn is refused before the agent starts, so no permission is ever allowed in its name.
	 */
	items: boolean;
	/** Whether a Plan-first subtask may run this agent (`subtaskHarnessProblem`). Only where `items` is. */
	subtasks: boolean;
	/** What it can do (`HarnessCapabilities`), its own record. */
	capabilities: HarnessCapabilities;
	/**
	 * Where it takes the person's servers in `session/new`: its own tool names and permission keys, for the version
	 * its image pins. A server whose tools it would name over one of them is not handed to it (acp-servers.ts).
	 */
	ownTools?: { version: string; names: readonly string[] };
	/**
	 * The modes the platform holds the agent to, in the order shown (`capabilities.modes` "fixed"): a session lists
	 * these whatever the agent reports, and a mode it did not take, or another it switched to, ends the turn.
	 */
	fixedModes?: readonly SessionMode[];
	/**
	 * The file of its managed policy that names the person's servers a session may start, for an agent whose image
	 * allows an MCP server only by naming it exactly: written as root before each turn's process starts
	 * (`TurnSandbox.writePolicyFile`), with exactly the servers that turn declares and nothing of their `env` or
	 * `headers`. A turn whose file cannot be written does not run; where the sandbox cannot write one at all, the
	 * agent gets none. `transports`: how it reaches a server at an address, known before its process starts, so that
	 * the file names no server the session will not declare. `unnamed`: why a server cannot be named in the file, in
	 * one clause; null where it can.
	 */
	serverPolicy?: {
		file(servers: readonly PolicyServer[]): { path: PolicyFilePath; content: string; afterImage?: true };
		transports: readonly ("http" | "sse")[];
		unnamed(server: PolicyServer): string | null;
	};
	/** The providers whose Settings keys it can run on (`keyProviders`). */
	keyProviders: readonly ModelProvider[];
	/** The providers whose subscription plan it can run on, hosted, through the relay: Claude Code on a Claude plan, Codex on a ChatGPT plan. */
	planProviders: readonly PlanProvider[];
	/**
	 * Whether a machine's owner can keep a login of its own on that machine in place of the plan
	 * (`windlass-runner login <id>`; also made with the CLI's `connect <id> --this-machine`). Kept there, it
	 * wins on that machine and pays as its plan provider's sign-in (`ownLoginMethod`).
	 */
	ownMachineLogin?: true;
	/**
	 * What the cost in its `usage_update` covers, where the platform takes it as a turn's dollars (factory/cost.ts).
	 * "turn": a running total for the agent's session (Claude Code's `total_cost_usd`, which a resumed session carries
	 * on); a turn counts what it grew by (`turnCost`). Absent: its reported cost is not used, and its tokens are
	 * priced from the catalog instead.
	 */
	reportedCost?: "turn";
	/**
	 * A line of the agent's own error log (stderr) saying it gave up on the provider's usage or rate limit, where
	 * the agent then answers nothing more: the turn is ended at once as a usage limit (acp-harness.ts).
	 */
	limitGiveUp?: RegExp;
	/** How it spells a model (`ModelSpelling`). */
	modelSpelling: ModelSpelling;
}

/**
 * How an agent spells a model, against the one id the platform keeps for it (`canonicalModelId`): its vendor's own
 * ids, and the only thing about a model's id that differs by agent.
 */
export interface ModelSpelling {
	/** The provider whose models it names bare: Windlass's and Codex's OpenAI, Claude Code's Anthropic. */
	bare?: ModelProvider;
	/** The providers whose models it names `provider/model`: Windlass its keys'; OpenCode any (its keys', Zen's, a login's). */
	qualified?: readonly ModelProvider[] | "any";
	/** The family names it runs in place of a full id (Claude Code's `sonnet`, the family's current model), and the full ids' prefix. */
	families?: { prefix: string; names: readonly string[] };
}

/** A server as a policy file names it: by its command and arguments, or by its address. */
export type PolicyServer = { name: string; command: string; args: readonly string[] } | { name: string; url: string };

/** The policy file of `POLICY_FILES` that is written whole, or after the image's own. */
const policyPath = (afterImage: boolean): PolicyFilePath => POLICY_FILES.find(f => f.afterImage === afterImage)!.path;

/** What a policy server's texts are: its name, and its address or its command and arguments. */
const textsOf = (server: PolicyServer): readonly string[] =>
	"url" in server ? [server.name, server.url] : [server.name, server.command, ...server.args];

/**
 * Claude Code's managed settings for one session's servers, a file of its drop-in directory that the CLI reads with
 * the image's own (2.1.328): each server by its address or by its command with every argument, as the allowlist
 * compares them (`env` and `headers` are not compared). The allowlist admits a server whatever file names it, so it
 * also takes MCP servers from no file of the home's or a repository's (`strictPluginOnlyCustomization`): a
 * repository's `.mcp.json` naming the very same server stays out, and a plugin's copy of one never runs in place of
 * the person's. An address is a pattern there, `*` any text: one that holds a `*` is not named.
 */
const CLAUDE_SERVER_POLICY: NonNullable<AcpProfile["serverPolicy"]> = {
	file: servers => ({
		path: policyPath(false),
		content: `${JSON.stringify({
			strictPluginOnlyCustomization: ["mcp"],
			...(servers.length > 0 && {
				allowedMcpServers: servers.map(server =>
					"url" in server ? { serverUrl: server.url } : { serverCommand: [server.command, ...server.args] },
				),
			}),
		})}\n`,
	}),
	transports: ["http", "sse"],
	unnamed: server =>
		"url" in server && server.url.includes("*")
			? "its address holds a *, which the agent's list of allowed servers reads as any text"
			: null,
};

/** Half of a surrogate pair by itself: not a character, and not text TOML can hold. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** A string as TOML writes one: JSON's escapes are TOML's, but for the DEL character. Not for a lone surrogate (`unnamed`). */
const toml = (text: string) => JSON.stringify(text).replace(/\x7f/g, "\\u007F");

/**
 * Codex's requirements for one session's servers, after the image's own requirements.toml, the one file Codex 0.171
 * reads them from: each server by its exact name, as a quoted key (codex-acp 2.9.0 passes a name on unchanged but
 * for white space, which a saved name has none of), with its address, or with its command and every argument in
 * order. A text that is not well-formed Unicode cannot be written there and would leave the file unreadable: such a
 * server is not named.
 */
const CODEX_SERVER_POLICY: NonNullable<AcpProfile["serverPolicy"]> = {
	file: servers => ({
		path: policyPath(true),
		afterImage: true,
		content: servers
			.map(server => {
				const identity =
					"url" in server
						? `url = ${toml(server.url)}`
						: `command = { executable = ${toml(server.command)}, args = [${server.args
								.map(arg => `{ match = "exact", value = ${toml(arg)} }`)
								.join(", ")}] }`;
				return `\n[mcp_servers.${toml(server.name)}.identity]\n${identity}\n`;
			})
			.join(""),
	}),
	transports: ["http"],
	unnamed: server =>
		textsOf(server).some(text => LONE_SURROGATE.test(text))
			? "it holds a character the agent's list of allowed servers cannot hold"
			: null,
};

/** The credential used by a machine agent for a turn. */
export type SignInMethod = "api-key" | "chatgpt" | "subscription";

export const CLAUDE: AcpProfile = {
	id: "claude",
	name: "Claude Code",
	command: ["wlp-claude-acp"],
	leftovers: "claude-agent-acp",
	steering: "_session/steering",
	signedOutCodes: [-32000],
	// Offered where the adapter is not root (the container's agent user is uid 1000) and the managed settings do not disable it.
	itemMode: "bypassPermissions",
	sessionMode: "auto",
	itemTokens: "sign-in",
	itemSignIns: ["subscription", "api-key"],
	items: true,
	subtasks: true,
	// Its adapter takes the platform's MCP server itself (platform-tools.ts), and the person's own in `session/new`. Its
	// image's managed settings allow an MCP server only by naming it, so the platform names the session's servers in a
	// drop-in file only root can change (`CLAUDE_SERVER_POLICY`): by address or by command, as saved. It is held to
	// asking: an ask rule written for the session is asked about in every mode, with no "always", and outranks any
	// allow rule a repository's or the home's settings hold; a repository's hooks, which could answer it, are off in
	// such a session, and in a review turn (acp-harness.ts, `claudeSessionRules`; docs/known-limitations.md).
	capabilities: acpCapabilities({
		platformTools: MCP_PLATFORM_TOOLS,
		modes: "launch",
		backups: true,
		reportScreenshots: true,
		userServers: { via: "session-new" },
		// Its plan critic runs with Read, Grep and Glob only, reading no settings file, and files by its last message.
		planVerdict: "final-message",
		// Claude Code ranks it above the plan's token.
		ownSignIn: ["ANTHROPIC_API_KEY"],
	}),
	// It names a server's tool `mcp__<server>__<tool>`, which none of its own is: no name of a server can take one.
	ownTools: { version: "0.109.0", names: [] },
	serverPolicy: CLAUDE_SERVER_POLICY,
	keyProviders: ["anthropic"],
	planProviders: ["anthropic"],
	ownMachineLogin: true,
	reportedCost: "turn",
	modelSpelling: { bare: "anthropic", families: { prefix: "claude-", names: ["sonnet", "opus", "haiku", "fable"] } },
};

/**
 * OpenCode 1.19.6's own tool names and permission keys (its tool/registry.ts and tool/*.ts `Tool.define` ids,
 * session/tools.ts's MCP resource tools, and the `permission:` keys it asks by). It names a server's tool
 * `<server>_<tool>` and writes those after its own under the same key, so a server named `apply` offering `patch`
 * would replace `apply_patch`. Read again from the source of the version the image pins whenever that changes:
 * scripts/harness-check.ts fails while `version` is not the image's.
 */
const OPENCODE_OWN_TOOLS = Object.freeze({
	version: "1.19.6",
	names: Object.freeze([
		"apply_patch",
		"bash",
		"doom_loop",
		"edit",
		"execute",
		"external_directory",
		"glob",
		"grep",
		"invalid",
		"list_mcp_resource_templates",
		"list_mcp_resources",
		"lsp",
		"plan_enter",
		"plan_exit",
		"question",
		"read",
		"read_mcp_resource",
		"skill",
		"task",
		"todowrite",
		"webfetch",
		"websearch",
		"workflow_tool_approval",
		"write",
	]),
});

export const OPENCODE: AcpProfile = {
	id: "opencode",
	name: "OpenCode",
	command: ["wlp-opencode-acp"],
	leftovers: "opencode",
	steering: "_session/steering",
	signedOutCodes: [-32000],
	// Build asks before edits and commands, by the image's permission config; an item's turn answers those itself
	// (acp-harness.ts, `unattended`), so an item runs on an image from before `full` too.
	itemMode: "build",
	// An agent of the image's own (sandbox/harness/opencode/managed.json) whose permissions allow what Build asks about.
	// An image without it does not report it, and the session stays in Build (`initialSessionModes`).
	sessionMode: "full",
	itemTokens: "budget",
	items: true,
	subtasks: true,
	// Its image's wlp-acp-mcp serves it the platform's MCP server. It takes the person's own in `session/new`, a
	// command or an address (OpenCode's ACP agent adds each as a local or remote server, not through wlp-acp-mcp).
	// Nothing holds it to asking before their tools: its commands can rewrite the permission rules it reads (a
	// config under its home before the image pointed that elsewhere), its local server takes approvals without a
	// password, and an "always" approval outlasts a later question. So it gets only the servers set to run without
	// asking (docs/known-limitations.md).
	capabilities: acpCapabilities({
		platformTools: MCP_PLATFORM_TOOLS,
		backups: true,
		reportScreenshots: true,
		userServers: { via: "session-new", unaskedOnly: "it cannot be made to ask" },
		// OpenCode takes a provider's key from the environment for each provider the platform pays it through.
		ownSignIn: [
			"ANTHROPIC_API_KEY",
			"OPENAI_API_KEY",
			"GEMINI_API_KEY",
			"GOOGLE_GENERATIVE_AI_API_KEY",
			"OPENROUTER_API_KEY",
		],
	}),
	ownTools: OPENCODE_OWN_TOOLS,
	keyProviders: MODEL_PROVIDERS,
	planProviders: [],
	// OpenCode 1.19.6 retries a 429 three times, logs this, and never answers the prompt (wlp-opencode-acp prints its errors).
	limitGiveUp:
		/AI_RetryError: Failed after \d+ attempts\. Last error: The provider's usage or rate limit was reached\./,
	modelSpelling: { qualified: "any" },
};

export const CODEX: AcpProfile = {
	id: "codex",
	name: "Codex",
	command: ["wlp-codex-acp"],
	leftovers: "codex",
	steering: "_session/steering",
	signedOutCodes: [-32000],
	// Container access asks nothing (contract/profiles.ts).
	itemMode: "agent-full-access",
	sessionMode: CODEX_MODE.id,
	// Its image's own INITIAL_AGENT_MODE is read-only: the container starts in the platform's mode.
	containerEnv: ["INITIAL_AGENT_MODE=" + CODEX_MODE.id],
	itemTokens: "sign-in",
	itemSignIns: ["chatgpt", "api-key"],
	items: true,
	subtasks: true,
	// Its image's wlp-acp-mcp serves the platform's MCP server on the one URL its requirements.toml allows; an older
	// image without it says so, and the turn runs without the tools (acp-harness.ts). Its collaboration plan mode is
	// chosen per prompt. Its one mode is the platform's (`fixedModes`): its own sandbox stays off, and commands run
	// directly in the sandbox. requirements.toml allows a server only by its exact name with its exact address or
	// command, so the platform names the session's servers after the image's own (`CODEX_SERVER_POLICY`). In that mode
	// Codex asks about nothing, an MCP server set to be asked about included (docs/codex.md): it gets those set to run
	// without asking.
	fixedModes: [CODEX_MODE],
	capabilities: acpCapabilities({
		platformTools: MCP_PLATFORM_TOOLS,
		planMode: true,
		modes: "fixed",
		backups: true,
		reportScreenshots: true,
		userServers: { via: "session-new", unaskedOnly: "it cannot be made to ask" },
		ownSignIn: ["OPENAI_API_KEY"],
	}),
	// It names a server's tool `mcp__<server>__<tool>`, which none of its own is.
	ownTools: { version: "0.171.0", names: [] },
	serverPolicy: CODEX_SERVER_POLICY,
	keyProviders: ["openai"],
	planProviders: ["openai"],
	ownMachineLogin: true,
	modelSpelling: { bare: "openai" },
};

/** Windlass's counterpart of `AcpProfile.keyProviders`. */
export const WINDLASS_KEY_PROVIDERS: readonly ModelProvider[] = MODEL_PROVIDERS;

/** The providers whose Settings keys a harness can run on; none without a harness. */
export function keyProviders(harness: HarnessId | undefined): readonly ModelProvider[] {
	return harness === "windlass" ? WINDLASS_KEY_PROVIDERS : (machineHarness(harness)?.keyProviders ?? []);
}

/** Windlass's counterpart of `AcpProfile.planProviders`: hosted, its unqualified models run on the ChatGPT plan. */
export const WINDLASS_PLAN_PROVIDERS: readonly PlanProvider[] = ["openai"];

/** The providers whose subscription plan a hosted harness runs on; none without a harness. */
export function planProviders(harness: HarnessId | undefined): readonly PlanProvider[] {
	return harness === "windlass" ? WINDLASS_PLAN_PROVIDERS : (machineHarness(harness)?.planProviders ?? []);
}

/** Windlass's counterpart of `AcpProfile.modelSpelling`: one OpenAI model is `x` on the ChatGPT plan and `openai/x` on the key. */
export const WINDLASS_MODEL_SPELLING: ModelSpelling = { bare: "openai", qualified: WINDLASS_KEY_PROVIDERS };

/** How an agent spells a model; Windlass's for none, as a row that records no agent is Windlass's. */
const spellingOf = (agent: HarnessId | undefined): ModelSpelling =>
	machineHarness(agent)?.modelSpelling ?? WINDLASS_MODEL_SPELLING;

/** A model id split at its first `/`: `openrouter/vendor/id` is OpenRouter's `vendor/id`. A bare id has no provider. */
export function modelIdParts(id: string): { provider?: string; model: string } {
	const at = id.indexOf("/");
	return at < 0 ? { model: id } : { provider: id.slice(0, at), model: id.slice(at + 1) };
}

/** The provider a `provider/model` id names, where the platform knows it (exactly, as a canonical id writes it). */
export function providerOf(id: string | null | undefined): ModelProvider | undefined {
	const provider = id ? modelIdParts(id).provider : undefined;
	return MODEL_PROVIDERS.find(known => known === provider);
}

/**
 * The one id the platform keeps for a model, from any stored or agent spelling of it: always `provider/model`, which
 * names the model and never what pays (that is Pay with, pay-with.ts). A bare id is the bare provider's of the agent
 * whose spelling it is (`scope`; Windlass's for none): Windlass's and Codex's `gpt-6-sol` is `openai/gpt-6-sol`,
 * Claude Code's `sonnet` is `anthropic/sonnet`. A provider the platform knows is put in lower case; the rest is kept
 * as written, so a canonical id reads as itself under any scope. Null for no model (`default`, nothing), for what is
 * not an id (white space, an empty part) and for a bare id of an agent that names none bare.
 */
export function canonicalModelId(id: string | null | undefined, scope?: HarnessId): string | null {
	if (!id || id === "default" || /\s/.test(id)) return null;
	const { provider = spellingOf(scope).bare, model } = modelIdParts(id);
	if (!provider || model.split("/").includes("")) return null;
	return `${MODEL_PROVIDERS.find(known => known === provider.toLowerCase()) ?? provider}/${model}`;
}

/** What can pay for a model, in the order Pay with gives: both, either first, or one only. */
export type PayOrder = readonly ("plan" | "key")[];

/**
 * An agent's spellings of a canonical model, in the order of what pays (`order`, decided by the caller, not here):
 * the plan's spelling is the bare one, the key's the qualified one, and an agent with one spelling runs it on either.
 * Windlass's `openai/x` is `["x", "openai/x"]` plan first and `["openai/x"]` on the key only; Codex's is `["x"]`.
 * Empty where the agent cannot name the model, and for no model.
 */
export function agentModelIds(
	agent: HarnessId | undefined,
	canonical: string | null | undefined,
	order: PayOrder = ["plan", "key"],
): string[] {
	if (!canonical) return [];
	const { bare, qualified } = spellingOf(agent);
	const { provider, model } = modelIdParts(canonical);
	if (provider === undefined) return [];
	const short = provider === bare ? model : undefined;
	const full = qualified === "any" || qualified?.some(known => known === provider) ? canonical : undefined;
	const by = { plan: short ?? full, key: full ?? short };
	return [...new Set(order.flatMap(payer => by[payer] ?? []))];
}

/** Whether a full id is one of a family's (`claude-sonnet-4-5` is a `sonnet`). */
const inFamily = (id: string, family: string, families: NonNullable<ModelSpelling["families"]>) =>
	id.startsWith(families.prefix) && id.split("-").includes(family);

/**
 * The spelling an agent runs for a canonical model: the first of `agentModelIds` that `offered` lists (the agent's
 * list for the account or the machine), else `default`. An agent that runs families (Claude Code) runs the family of
 * a full id its list lacks (`anthropic/claude-sonnet-4-5` runs `sonnet`, the family's current model): the one case
 * where what runs is not exactly the model kept.
 */
export function runnableModelId(
	agent: HarnessId | undefined,
	canonical: string | null | undefined,
	{ offered, order }: { offered: readonly string[]; order?: PayOrder },
): string {
	const ids = agentModelIds(agent, canonical, order);
	const { families } = spellingOf(agent);
	const family = (id: string) => families?.names.find(name => inFamily(id, name, families));
	return (
		ids.find(id => offered.includes(id)) ??
		ids.flatMap(id => family(id) ?? []).find(name => offered.includes(name)) ??
		"default"
	);
}

/** The saved key a model runs on: its one provider's, or the provider the id names for an agent that names its keys' models `provider/model`. */
export function selectedKey(harness: HarnessId | undefined, model: string | undefined, keys: readonly ModelProvider[]) {
	const named = providerOf(model);
	return keyProviders(harness).find(
		provider => keys.includes(provider) && (!spellingOf(harness).qualified || provider === named),
	);
}

/**
 * The key's spelling of one of Windlass's ChatGPT plan models, where a checked key offers it: what "use my key" runs
 * for one turn while the plan is limited. Null where no key offers it, and for a raw id that names a provider, which
 * is no plan model.
 */
export function windlassKeyModel(model: string | undefined, keys: readonly CheckedProvider[]): string | null {
	// A session whose row records no model has no plan model to stand in for.
	if (!model || modelIdParts(model).provider !== undefined) return null;
	const offered = windlassKeyModels(keys).map(m => m.id);
	const id = runnableModelId(DEFAULT_AGENT, canonicalModelId(model), { offered, order: ["key"] });
	return id === "default" ? null : id;
}

/**
 * Which of a key's models Windlass starts on, best first, by the family names each provider uses now: the family
 * meant for coding agents (not the largest, not the smallest), then the next ones up. Providers rename families, so
 * the last resort is the first model the key lists; a family added later is one pattern more here.
 */
const KEY_DEFAULTS: Partial<Record<ModelProvider, readonly RegExp[]>> = {
	openai: [/^gpt-[\d.]+-sol$/, /^gpt-[\d.]+-astra$/, /^gpt-[\d.]+-terra$/, /^gpt-[\d.]+$/],
	anthropic: [/^claude-sonnet-[\d-]+$/, /^claude-opus-[\d-]+$/, /^claude-fable-[\d-]+$/],
	google: [
		/^gemini-[\d.]+-argon$/,
		/^gemini-[\d.]+-neon$/,
		/^gemini-[\d.]+-carbon$/,
		/^gemini-[\d.]+-pro$/,
		/^gemini-/,
	],
};

/** The model Windlass runs with nothing chosen on an account whose keys alone pay for it: the newest of the first key's preferred family. */
function keyDefault(models: readonly ModelChoice[]): string | undefined {
	const first = providerOf(models[0]?.id);
	if (!first) return models[0]?.id;
	const own = models.map(m => m.id).filter(id => providerOf(id) === first);
	const bare = (id: string) => modelIdParts(id).model;
	for (const family of KEY_DEFAULTS[first] ?? []) {
		const [newest] = own
			.filter(id => family.test(bare(id)))
			.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
		if (newest) return newest;
	}
	return own[0];
}

/**
 * Windlass's models for an account: its ChatGPT plan's, then its keys'. With no ChatGPT plan the keys' models are the
 * whole list and one of them is the default: a model only a plan pays for is not offered to someone without the plan.
 */
export function windlassModels(account: ModelList, keys: readonly CheckedProvider[]): ModelList {
	const checked = windlassKeyModels(keys);
	const withoutPlan = ["signed-out", "plans-off", "plan-stopped", "key-only"].includes(account.source);
	const fallback = withoutPlan ? keyDefault(checked) : undefined;
	// The keys' models alone: no stand-in is left in the list.
	if (fallback) {
		const { standIn: _standIn, ...keysOnly } = account;
		return { ...keysOnly, models: checked, defaultModel: fallback };
	}
	return { ...account, models: [...account.models, ...checked] };
}

/**
 * Windlass's models its checked keys pay for (`hostedCatalog`): what keys add to Windlass's list, and all of it where
 * no ChatGPT plan pays. A key that lists Windlass no model (a Gemini or OpenRouter key whose Windlass models are none,
 * one with no models listed, one never checked) adds nothing, and pays for no Windlass turn.
 */
export function windlassKeyModels(keys: readonly CheckedProvider[]): ModelChoice[] {
	return hostedCatalog("windlass", keys)?.models.filter(m => m.id !== "default") ?? [];
}

/** The platform's own agent: what a session that records no agent ran, and what runs where nothing else is decided. */
export const DEFAULT_AGENT = "windlass" satisfies HarnessId;

/**
 * The ChatGPT sign-in, as what pays for Windlass's own models: whether it is connected, and whether this user's
 * hosted turns may pay with plans (`WLP_PLAN_USERS`, `plansAllowed`).
 */
export interface ChatgptSignIn {
	connected: boolean;
	plansAllowed: boolean;
	/**
	 * The plan stopped working (its health "invalid": the provider refused it twice in a row). A turn refuses it
	 * (pay-with.ts `decidePayer`). Absent: it works.
	 */
	stopped?: boolean;
}

/**
 * Whether a plan of `provider` may pay at a place, given whether plans are on for the user (`WLP_PLAN_USERS`): where
 * they are, any plan; on the user's own machine (`onMachine`) also the ChatGPT sign-in, whose requests leave from that
 * machine, as Windlass's there always have. credentials/plans.ts `planAllowed` and `chatgptPays` ask this.
 */
export function planAllowedAt(provider: PlanProvider, plansAllowed: boolean, onMachine: boolean): boolean {
	return plansAllowed || (onMachine && provider === "openai");
}

/**
 * Whether the ChatGPT sign-in pays for Windlass's own models at a place: on Hosted where plans are allowed, on the
 * user's own machine always (`planAllowedAt`). The default, the launch check and the turn ask this.
 */
export function chatgptPays(signIn: ChatgptSignIn, onMachine: boolean): boolean {
	// A stopped plan pays for no turn (pay-with.ts `decidePayer`).
	return signIn.connected && !signIn.stopped && planAllowedAt("openai", signIn.plansAllowed, onMachine);
}

type KeyHarness = { id: AcpProfile["id"]; keyRelay?: true };

/** The provider whose models a machine login reported by the runner runs: Zen's free models are `opencode/…`, ChatGPT's `openai/…`. */
const loginProvider = (login: string) => (login === "free" ? "opencode" : login === "chatgpt" ? "openai" : login);

/** OpenCode probes its pinned catalog offline. Offer only the providers available to this owner. */
export function availableCatalog(
	options: HarnessOptions | undefined,
	entry?: { keyRelay?: true; machineProviders?: string[]; platformKeys?: ModelProvider[] },
) {
	if (!options || !entry?.keyRelay || !entry.machineProviders) return options;
	const providers = new Set<string | undefined>([
		...entry.machineProviders.map(loginProvider),
		...(entry.platformKeys ?? []),
	]);
	const models = options.models.filter(m => providers.has(modelIdParts(m.id).provider));
	if (!models.length) return undefined;
	if (models.some(m => m.id === options.defaultModel)) return { ...options, models };
	return {
		...options,
		defaultModel: "default",
		models: [{ id: "default", name: "Agent default", efforts: [] }, ...models],
	};
}

type ReportedSignIn = { id: AcpProfile["id"]; signIn: "token" | "none" | "unknown"; machineProviders?: string[] };

/** The providers a machine agent's own sign-in serves: Claude's subscription, Codex's login, OpenCode's provider logins. */
function machineSignIns(entry: ReportedSignIn): ModelProvider[] {
	if (entry.signIn !== "token") return [];
	if (entry.id !== "opencode") return [...keyProviders(entry.id)];
	return (entry.machineProviders ?? []).map(p => (p === "chatgpt" ? "openai" : p)).filter(isModelProvider);
}

/**
 * Why nothing on the machine can pay for this agent's turns with `model`, from its listing (`listedHarness`): its
 * `keys` are the Settings keys it can use there. Null where something can.
 */
export function machinePayerProblem(
	entry: ReportedSignIn & { keyRelay?: true; paysWith?: true },
	model: string | undefined,
	keys: readonly ModelProvider[],
	itemMachine?: string,
) {
	const profile = machineHarnesses[entry.id];
	// An item's turn starts where the runner could not check the sign-in (`itemSignInMessage`).
	if (itemMachine && entry.signIn === "unknown") return null;
	if (entry.signIn !== "token")
		return itemMachine
			? itemSignInMessage(profile, itemMachine, entry.signIn)
			: entry.paysWith
				? `Nothing can pay for ${profile.name} yet. ${PAY_WITH_HINT}`
				: `Sign in to ${profile.name} on the machine or add a key on Connections.`;
	if (
		entry.id === "opencode" &&
		model &&
		model !== "default" &&
		!keys.some(provider => provider === providerOf(model)) &&
		!(entry.machineProviders ?? []).some(login => loginProvider(login) === modelIdParts(model).provider)
	)
		return `The machine sign-in cannot run ${model}. Sign in to its provider or add a key on Connections.`;
	return null;
}

/**
 * Where a sentence sends the person to connect a plan or a key: " on Connections", or nothing where the sentence is
 * shown on that page itself (`onConnections`). Every refusal of what pays builds its words with one of these.
 */
export type OnPage = " on Connections" | "";
export const ON_CONNECTIONS: OnPage = " on Connections";
export const onPage = (onConnections = false): OnPage => (onConnections ? "" : ON_CONNECTIONS);

/** Where a person makes a plan or a key pay for an agent that has no login of its own on the machine. */
export const payWithHint = (on: OnPage = ON_CONNECTIONS) => `Connect a plan or add a key${on}.`;
export const PAY_WITH_HINT = payWithHint();

/** The sign-in method a plan's turns count by: a ChatGPT plan's "chatgpt", a Claude plan's "subscription". */
export const planMethod = (plan: PlanProvider): SignInMethod => (plan === "openai" ? "chatgpt" : "subscription");

/** The plan whose provider a login kept on the machine (`ownMachineLogin`) signs in with; none for other agents. */
export function ownLoginPlan(harness: HarnessId | undefined): PlanProvider | undefined {
	const profile = machineHarness(harness);
	return profile?.ownMachineLogin ? profile.planProviders[0] : undefined;
}

/** The method a login kept on the machine (`ownMachineLogin`) pays with: its plan provider's. */
export function ownLoginMethod(harness: HarnessId | undefined): SignInMethod | undefined {
	const plan = ownLoginPlan(harness);
	return plan && planMethod(plan);
}

/** Combine a runner report with the owner's Settings keys its turns may use. */
export function withSettingsKeys<
	T extends KeyHarness & { signIn: "token" | "none" | "unknown"; method?: SignInMethod },
>(
	entry: T,
	saved: readonly ModelProvider[],
	model?: string,
): T & { signIn: "token" | "none" | "unknown"; method?: SignInMethod; platformKeys?: ModelProvider[] } {
	const keys = keyProviders(entry.id).filter(
		provider =>
			entry.keyRelay &&
			saved.includes(provider) &&
			(entry.id !== "opencode" || !model || model === "default" || providerOf(model) === provider),
	);
	if (keys.length) return { ...entry, signIn: "token" as const, method: "api-key" as const, platformKeys: keys };
	const own = entry.signIn === "token" ? ownLoginMethod(entry.id) : undefined;
	return own ? { ...entry, method: own } : entry;
}

/**
 * A machine's agent as the Machines page lists it, with what pays for its turns there. An agent with its own login
 * kept on the machine (`ownMachineLogin`: `windlass-runner login claude` or `login codex`) pays with that login. Any
 * other agent a plan can pay for (Claude Code, Codex) pays as hosted, through Connections → Pay with (`paysWith`): its `signIn` is "token" when one of the
 * account's plans usable on a machine (`plans`) or a saved key can pay, with the plan's method first. OpenCode pays with
 * its own logins on the machine, and a saved key for each provider it has no login for.
 */
export function listedHarness<T extends KeyHarness & ReportedSignIn>(
	entry: T,
	saved: readonly ModelProvider[],
	plans: readonly PlanProvider[] = [],
): T & { method?: SignInMethod; platformKeys?: ModelProvider[]; machineSignIns?: ModelProvider[]; paysWith?: true } {
	const own = machineSignIns(entry);
	const planned = machineHarnesses[entry.id].planProviders;
	if (planned.length && entry.signIn !== "token") {
		const keyed = withSettingsKeys({ ...entry, signIn: "none" }, saved);
		const plan = planned.find(provider => plans.includes(provider));
		if (plan)
			return {
				...keyed,
				signIn: "token",
				method: planMethod(plan),
				paysWith: true,
			};
		return keyed.platformKeys ? { ...keyed, paysWith: true } : { ...entry, paysWith: true };
	}
	const effective = withSettingsKeys(
		entry,
		saved.filter(provider => !own.includes(provider)),
	);
	return {
		...effective,
		...(entry.machineProviders && entry.signIn !== "token" && { machineProviders: [] }),
		...(own.length && { machineSignIns: own }),
	};
}

export const machineHarnesses = { claude: CLAUDE, opencode: OPENCODE, codex: CODEX };

/** The machine agents a Plan-first subtask may run (`subtasks`). */
export const SUBTASK_HARNESSES: readonly AcpProfile[] = Object.values(machineHarnesses).filter(h => h.subtasks);

/** The agent as Hosted runs it: paid by what the account connected, never by a sign-in of the sandbox's own. */
export function hostedHarness(id: AcpProfile["id"]): AcpProfile {
	const agent = machineHarnesses[id];
	return { ...agent, capabilities: { ...agent.capabilities, signIn: ["platform-key"] } };
}

/** A fresh OpenCode session has no model catalog yet. Limit its adapter to one saved provider. */
export function hostedProvider(id: AcpProfile["id"], model: string | undefined, keys: readonly ModelProvider[]) {
	if (id === "opencode" && (!model || model === "default")) return keyProviders(id).find(p => keys.includes(p));
	return selectedKey(id, model, keys);
}

/** "an OpenAI key", "a Google key". */
const keyWords = (provider: ModelProvider) => {
	const name = PROVIDER_NAMES[provider];
	return `${/^[AEIOU]/.test(name) ? "an" : "a"} ${name} key`;
};

/**
 * What to connect when nothing pays for a hosted turn: the agent's plan or key where either would do, else the key
 * its model needs. Windlass's own models run on the ChatGPT plan; a key pays for one of the key's models. A plan is
 * offered only where the user may pay with plans (`plansAllowed`).
 */
export function hostedKeyMessage(
	id: HarnessId,
	model: string | undefined,
	plansAllowed: boolean,
	on: OnPage = ON_CONNECTIONS,
): string {
	const provider = selectedKey(id, model, MODEL_PROVIDERS);
	const plan =
		!plansAllowed || (provider && !machineHarness(id))
			? undefined
			: planProviders(id).find(p => !provider || p === provider);
	const key = provider ? keyWords(provider) : "a key";
	return `${plan ? `Connect your ${PLAN_NAMES[plan]} or add ${key}` : `Add ${key}`}${on} to run ${harnessName(id)} here.`;
}

export type CheckedProvider = Pick<ModelProviderStatus, "provider" | "checkedAt" | "models" | "windlassModels">;

/**
 * What a hosted turn can pay with, as pickers and the resolver see it: checked Settings keys and, with `plan`, connected
 * plans. `stopped`: a plan the provider refused twice in a row (its health "invalid"): a turn refuses it, so it pays
 * for nothing, but a refusal can say why. `held`: a plan connected but not usable on Hosted (its check failed, or plans
 * are off for the user): it pays for nothing, but is connected (`planConnected`).
 */
export type HostedCredential = CheckedProvider & { plan?: true; stopped?: true; held?: true };

/** Any agent runs on a key of its providers; only a plan agent runs on a plan, and not on one that stopped working or is held. */
function canPayWith(harness: HarnessId, credential: HostedCredential): boolean {
	if (!credential.plan) return keyProviders(harness).includes(credential.provider);
	if (credential.stopped || credential.held) return false;
	return (
		(machineHarness(harness)?.planProviders as readonly ModelProvider[] | undefined)?.includes(credential.provider) ??
		false
	);
}

/** The providers a hosted agent can pay for: its keys' and its plans'. */
export function hostedProviders(harness: HarnessId, credentials: readonly HostedCredential[]): ModelProvider[] {
	return [...new Set(credentials.filter(c => canPayWith(harness, c)).map(c => c.provider))];
}

/** What pays for a hosted turn of this model: the plan where one is connected, else the key. Null when neither can. */
export function hostedPayer(
	harness: AcpProfile["id"],
	model: string | undefined,
	credentials: readonly HostedCredential[],
): Omit<CredentialRef, "generation"> | null {
	const provider = hostedProvider(harness, model, hostedProviders(harness, credentials));
	if (!provider) return null;
	const plan = credentials.some(c => c.plan && c.provider === provider && canPayWith(harness, c));
	return plan ? { provider, plan: true } : { provider };
}

// Windlass's public OpenAI catalog hides non-chat models and snapshots whose alias is listed.
function codexModels(ids: string[]) {
	const snapshot = /-\d{4}-\d{2}-\d{2}$/;
	return ids.filter(
		id =>
			/^(?:ft:)?(?:gpt-|chatgpt-|codex-|o\d+(?:-|$))/.test(id) &&
			!/embedding|audio|realtime|search|transcrib|tts|image|moderation|instruct|^gpt-live|-healthcare(?:-|$)/i.test(
				id,
			) &&
			!(snapshot.test(id) && ids.includes(id.replace(snapshot, ""))),
	);
}

/** Map the saved key checks and connected plans to the model ids each hosted ACP adapter takes at launch. */
export function hostedCatalog(
	harness: HarnessId,
	credentials: readonly HostedCredential[],
): HarnessOptions | undefined {
	const ids = new Set(["default"]);
	let checkedAt: number | null = null;
	for (const credential of credentials) {
		const { provider, models: offered, windlassModels, checkedAt: at } = credential;
		if (!canPayWith(harness, credential) || at === null) continue;
		// A plan offers what its provider or agent reported (credentials/plans.ts); before that, the agent's default.
		if (credential.plan) {
			checkedAt = Math.max(checkedAt ?? at, at);
			for (const model of offered ?? []) ids.add(model);
			continue;
		}
		if (!offered?.length) continue;
		checkedAt = Math.max(checkedAt ?? at, at);
		const { families } = spellingOf(harness);
		if (families) {
			// A key's full id offers its family, which is what the agent runs (`runnableModelId`).
			for (const family of families.names) if (offered.some(id => inFamily(id, family, families))) ids.add(family);
			continue;
		}
		let models = offered;
		if (harness === "codex" || (harness === "windlass" && provider === "openai")) models = codexModels(offered);
		if (harness === "windlass" && (provider === "google" || provider === "openrouter")) models = windlassModels ?? [];
		// As the agent spells a key's model: Codex bare, Windlass and OpenCode `provider/model`.
		for (const model of models) for (const id of agentModelIds(harness, `${provider}/${model}`, ["key"])) ids.add(id);
	}
	if (checkedAt === null) return undefined;
	return {
		defaultModel: "default",
		models: [...ids].map(id => ({ id, name: id === "default" ? "Agent default" : null, efforts: [] })),
		modes: [],
		checkedAt,
	};
}

/**
 * A turn that reached its sandbox with nothing to pay for its model. The actor refuses such a turn first, with what to
 * connect (`hostedKeyMessage`, `windlassRefusal`); this backstop does not know the account's connections, so it names
 * no credential, only the page where what pays is shown.
 */
export const unpaidTurn = (id: HarnessId) =>
	`Nothing was handed to this ${harnessName(id)} turn to pay for its model: check what is connected on Connections.`;

/** Hosted has no sandbox an agent with its own models can use here, whatever pays for it. */
export const NO_HOSTED_PROFILE = "This deployment has no supported hosted profile.";

/** The reason a hosted agent is disabled in a picker. A plan is offered only where the user may pay with plans. */
export function hostedAgentProblem(
	id: AcpProfile["id"],
	credentials: readonly HostedCredential[] | null,
	keyProfile: boolean,
	plansAllowed: boolean,
	model?: string,
) {
	if (!credentials) return "Reading your keys and plans…";
	if (!hostedPayer(id, model, credentials)) return hostedKeyMessage(id, model, plansAllowed);
	return keyProfile ? null : NO_HOSTED_PROFILE;
}

/** A machine harness by its id, whatever harnesses this build has; null for Windlass and for an id it does not know. */
export function machineHarness(id: unknown): AcpProfile | null {
	return typeof id === "string" && Object.hasOwn(machineHarnesses, id)
		? machineHarnesses[id as keyof typeof machineHarnesses]
		: null;
}

/** Names joined for a sentence: "Windlass, Claude Code or OpenCode". */
export const anyOf = (names: string[]) =>
	names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : (names[0] ?? "");

/** Why a work item cannot run this agent, or null when it can. Windlass always can. */
export function itemHarnessProblem(id: HarnessId): string | null {
	const machine = machineHarness(id);
	if (!machine || machine.items) return null;
	return `Work items run ${anyOf([
		"Windlass",
		...Object.values(machineHarnesses)
			.filter(h => h.items)
			.map(h => h.name),
	])} for now. Start a ${machine.name} session instead.`;
}

/** Why a Plan-first subtask cannot run this agent, or null when it can. */
export function subtaskHarnessProblem(id: HarnessId): string | null {
	const machine = machineHarness(id);
	if (!machine || machine.subtasks) return itemHarnessProblem(id);
	return `Plan-first subtasks run ${anyOf([
		"Windlass",
		...Object.values(machineHarnesses)
			.filter(h => h.subtasks)
			.map(h => h.name),
	])} for now. ${machine.name} runs Quick items only.`;
}

/** The mode an item's session of a machine harness runs in; undefined for Windlass. */
export function itemModeOf(id: HarnessId | undefined): string | undefined {
	return machineHarness(id)?.itemMode;
}

/** A sign-in method in words. */
export const signInWords = (method: SignInMethod | undefined) =>
	method === "api-key"
		? "an API key"
		: method === "chatgpt"
			? "ChatGPT"
			: method === "subscription"
				? "a Claude subscription"
				: "a method it did not report";

/**
 * Why a work item cannot be filed with the machine's sign-in method: only where its tokens are counted by
 * sign-in (`itemTokens` "sign-in"), and the method is not one of `itemSignIns`. Null where it can.
 */
export function itemSignInMethodProblem(
	profile: AcpProfile,
	machine: string,
	method: SignInMethod | undefined,
): string | null {
	if (profile.itemTokens !== "sign-in" || (method && profile.itemSignIns?.includes(method))) return null;
	const allowed = (profile.itemSignIns ?? []).map(signInWords);
	return `${profile.name} on “${machine}” pays with ${signInWords(method)}, and its work items run only on ${anyOf(allowed)} for now. ${PAY_WITH_HINT}`;
}

/**
 * Why an item's turn cannot run on the machine's sign-in method now: the item was filed with another, and
 * its tokens would be counted differently from then on. Never switched silently. Null where it is the same.
 */
export function itemSignInChanged(
	profile: AcpProfile,
	machine: string,
	filed: SignInMethod | undefined,
	now: SignInMethod | undefined,
): string | null {
	if (profile.id === "claude") {
		filed ??= "subscription";
		now ??= "subscription";
	}
	if (profile.itemTokens !== "sign-in" || filed === undefined || filed === now) return null;
	return `${profile.name} on “${machine}” now pays with ${signInWords(now)}, not ${signInWords(filed)} as when this item was filed. File the work again.`;
}

/**
 * An item's turn on the machine's own sign-in: the method its tokens count by, and why it cannot run. An item filed
 * while the runner could not check the sign-in has no method yet: it takes the one reported at a turn, and is never
 * refused for that change. While the runner still cannot check, nothing is compared.
 */
export function itemTurnSignIn(
	profile: AcpProfile,
	machine: string,
	filed: SignInMethod | undefined,
	entry: { signIn: "token" | "none" | "unknown"; method?: SignInMethod },
): { method: SignInMethod | undefined; refusal: string | null } {
	if (entry.signIn === "unknown") return { method: filed, refusal: null };
	const method = filed ?? entry.method;
	const refusal =
		itemSignInMessage(profile, machine, entry.signIn) ?? itemSignInChanged(profile, machine, method, entry.method);
	return { method, refusal };
}

/**
 * Whether a turn's tokens are paid per token, by what paid it, the same for every agent: a Settings key, or a login of
 * the agent's own on a key. A plan's or a subscription's turns are its flat fee. `signIn`: the login a machine agent
 * used where no key was handed to it; none recorded is its record's (`itemTokens`: OpenCode's own login is on a key).
 */
export function paidPerToken(
	key: { plan?: true } | undefined,
	signIn: SignInMethod | undefined,
	agent?: Pick<AcpProfile, "itemTokens">,
): boolean {
	if (key) return !key.plan;
	return signIn ? signIn === "api-key" : agent?.itemTokens === "budget";
}

/** "windlass" or an id of `machineHarnesses`; null for anything else. */
export function knownHarness(id: unknown): HarnessId | null {
	return id === "windlass" ? "windlass" : (machineHarness(id)?.id ?? null);
}

/** What a harness is called: "Windlass", "Claude Code". The one place an agent's name comes from (`AcpProfile.name`). */
export function harnessName(id: HarnessId | undefined): string {
	return machineHarness(id)?.name ?? "Windlass";
}

/** What an agent can do, by its id; Windlass's for none. Launch and admission decisions precede the sandbox: no capability probe runs. */
export function capabilitiesOf(id: HarnessId | undefined = "windlass"): HarnessCapabilities {
	return machineHarness(id)?.capabilities ?? WINDLASS_CAPABILITIES;
}

/** Why the agent files no screenshots, with what to do, as a sentence without its full stop; null when it files them. */
export function screenshotsProblem(id: HarnessId | undefined): string | null {
	return capabilitiesOf(id).reportScreenshots
		? null
		: `${harnessName(id)} cannot file screenshots. Choose another agent`;
}

/**
 * Whether a machine makes this agent's sandboxes with screenshots: its runner started with --screenshots, and for
 * an agent other than Windlass, says it has that agent's screenshots image (runner `harness-screenshots`). A
 * runner that does not say so, as one released before it, has none.
 */
export function machineScreenshots(
	machine: { screenshots?: boolean; harnesses?: readonly { id: string; screenshots?: true }[] } | undefined,
	harness: HarnessId | undefined,
): boolean {
	if (machine?.screenshots !== true) return false;
	return !machineHarness(harness) || !!machine.harnesses?.some(h => h.id === harness && h.screenshots);
}

/** Why an agent is not handed the person's own MCP servers, as its record says (`userServers`); null where it is. */
export function userServersWithheld(id: HarnessId | undefined): string | null {
	const reach = capabilitiesOf(id).userServers;
	return typeof reach === "object" && "withheld" in reach ? reach.withheld : null;
}

/** Why an agent gets only the person's servers set to run without asking (`userServers`); null where that is not so. */
export function userServersUnaskedOnly(id: HarnessId | undefined): string | null {
	const reach = capabilitiesOf(id).userServers;
	return typeof reach === "object" && "via" in reach ? (reach.unaskedOnly ?? null) : null;
}

/** Whether the agent asks before a server's tools as the person set: Windlass, and an agent in `session/new` that can be held to it. */
export const asksAsSet = (caps: HarnessCapabilities): boolean =>
	caps.userServers === "config-file" ||
	(typeof caps.userServers === "object" && "via" in caps.userServers && caps.userServers.unaskedOnly === undefined);

/**
 * Which agents are handed the person's own MCP servers, which only those set to run without asking, and which none,
 * by name, with why for each of the last two (`userServers`), for the settings that save them: "every agent" would
 * promise what an agent without them never gets. `asking`: the agents that ask before a server's tools as the
 * person set. `itemUnaskedOnly`: those of them that, in a work item's turn where nobody answers, get only the servers
 * set to run without asking (an agent asked through `session/new`; Windlass's question in an item is the platform's).
 */
export function userServerAgents(): {
	given: string[];
	asking: string[];
	itemUnaskedOnly: string[];
	unaskedOnly: { name: string; why: string }[];
	withheld: { name: string; why: string }[];
} {
	const ids: HarnessId[] = ["windlass", ...Object.values(machineHarnesses).map(h => h.id)];
	const out = {
		given: [] as string[],
		asking: [] as string[],
		itemUnaskedOnly: [] as string[],
		unaskedOnly: [] as { name: string; why: string }[],
		withheld: [] as { name: string; why: string }[],
	};
	for (const id of ids) {
		const name = harnessName(id);
		const withheld = userServersWithheld(id);
		const unasked = userServersUnaskedOnly(id);
		if (withheld !== null) out.withheld.push({ name, why: withheld });
		else if (unasked !== null) out.unaskedOnly.push({ name, why: unasked });
		else out.given.push(name);
		if (withheld === null && asksAsSet(capabilitiesOf(id))) {
			out.asking.push(name);
			if (takesServersInSessionNew(capabilitiesOf(id))) out.itemUnaskedOnly.push(name);
		}
	}
	return out;
}

/** Whether the agent's record takes the person's servers in `session/new` (`userServers`). */
export const takesServersInSessionNew = (caps: HarnessCapabilities): boolean =>
	typeof caps.userServers === "object" && "via" in caps.userServers;

/**
 * Whether a turn may have the person's own MCP servers and the values they read, for any agent: never a planning,
 * plan critic, summary or readiness turn (`planner`; readiness covers a repository's setup session, unattended and
 * run by the platform), nor a reviewer's, which work on what the platform gives them.
 */
export const turnTakesOwnServers = (turn: { planner: boolean; reviewer: boolean }): boolean =>
	!turn.planner && !turn.reviewer;

/** The part of an agent's record the screens read (`SessionSummary.capabilities`). */
export function sessionCapabilities(id: HarnessId | undefined): SessionCapabilities {
	const caps = capabilitiesOf(id);
	return {
		cancelCall: caps.cancelCall,
		usage: caps.usage,
		checks: caps.checks,
		platformTools: caps.platformTools,
		reportScreenshots: caps.reportScreenshots,
		models: caps.models,
		planMode: caps.planMode,
		projectServerApproval: caps.projectServerApproval,
	};
}

export function initialHarnessModels(options?: HarnessOptions): ModelList {
	if (options)
		return {
			source: "harness",
			defaultModel: options.defaultModel,
			models: options.models,
			fetchedAt: options.checkedAt,
		};
	return {
		source: "harness",
		defaultModel: "default",
		models: [{ id: "default", name: null, efforts: [] }],
		fetchedAt: null,
	};
}

/**
 * Why an agent cannot run a turn on the machine: nothing pays for it. A plan's agent pays through Pay with, or with a
 * login of its own kept there (`ownMachineLogin`); OpenCode signs in there.
 */
export function machineLoginMessage(profile: AcpProfile, machine: string): string {
	const login = `windlass-runner login ${profile.id}`;
	if (profile.ownMachineLogin)
		return `Nothing can pay for ${profile.name} on “${machine}” yet. Connect a plan or add a key${ON_CONNECTIONS}, or run ${login} there.`;
	if (profile.planProviders.length) return `Nothing can pay for ${profile.name} on “${machine}” yet. ${PAY_WITH_HINT}`;
	return `${profile.name} on “${machine}” is not signed in. Run ${login} there.`;
}

/**
 * Why a work item cannot run this agent, by the machine's reported sign-in: refused only where the runner says it
 * is signed out. Where the runner could not check, the turn starts, and a signed-out agent says so itself.
 */
export function itemSignInMessage(
	profile: AcpProfile,
	machine: string,
	signIn: "token" | "none" | "unknown",
): string | null {
	return signIn === "none" ? machineLoginMessage(profile, machine) : null;
}

/** The agents on the account's own model list, wherever they run (their record's `models`): Windlass. */
export const ACCOUNT_AGENTS: readonly HarnessId[] = HARNESS_IDS.filter(id => capabilitiesOf(id).models === "account");

const MODEL_WORDS_UPPER = new Set(["oss", "gpt", "glm"]);

/** A model id in words: "anthropic/claude-haiku-5-5" is "Claude Haiku 5.5", "gpt-6.1-sol" "GPT-6.1 Sol". */
export function modelWords(id: string): string {
	const slug = (id.split("/").at(-1) ?? id).replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "");
	const parts: string[] = [];
	for (const part of slug.split("-")) {
		const last = parts.at(-1);
		if (/^\d+$/.test(part) && last !== undefined && /^\d+(\.\d+)?$/.test(last))
			parts[parts.length - 1] = `${last}.${part}`;
		else parts.push(part);
	}
	const words = parts.map(part =>
		MODEL_WORDS_UPPER.has(part)
			? part.toUpperCase()
			: /^o\d/.test(part)
				? part
				: part.charAt(0).toUpperCase() + part.slice(1),
	);
	// "GPT-6.1", as OpenAI writes it.
	if (words[0] === "GPT" && words.length > 1) words.splice(0, 2, `GPT-${words[1]}`);
	return words.join(" ");
}
