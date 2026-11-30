import {
	HARNESS_IDS,
	MODEL_PROVIDERS,
	PLAN_NAMES,
	PROVIDER_NAMES,
	isModelProvider,
	isolationName,
	type CredentialRef,
	type ModelProvider,
	type ModelProviderStatus,
	type PlanProvider,
} from "../contract.js";
import type {
	HarnessOptions,
	HarnessId,
	ModelChoice,
	ModelList,
	PlatformToolName,
	SandboxProfileId,
	SessionCapabilities,
} from "../contract.js";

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
	 * built on the screenshots sandbox image. Never on a profile where its commands run in its own sandbox
	 * (`AcpProfile.sandboxedOn`), which has no network, so no loopback server for `wlp-shot`.
	 */
	reportScreenshots: boolean;
	/** The reviewer's restricted session: no subagents, an agent profile of the platform's, required checks, host tools. */
	restrictedReview: boolean;
	/** How the user's own MCP servers reach it. */
	userServers: "config-file" | "session-new" | "none";
	/** Whether a project's own MCP servers wait for the person's approval before they start. */
	projectServerApproval: boolean;
	/** The user's saved checks, run before the turn is called done: by Windlass as required checks, or by the platform between the agent's prompts (platform-checks.ts). */
	checks: "required" | "platform";
	/** Named variables withheld from commands, and credential-looking ones passed to them (`withholdEnv`, `passEnv`). */
	envLists: boolean;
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
	/**
	 * How the agent is told which text of a turn is not the person's (factory/untrusted.ts): "taint", Windlass's
	 * marker with the prompt (`_meta["windlass/untrusted"]`), after which the session asks again before what could
	 * send data out; "none", the labelled prompt only.
	 */
	untrustedMarker: "taint" | "none";
	/** A plan mode of the agent's own, chosen per prompt (`RunTurnInput.planMode`): Codex's collaboration plan mode. */
	planMode: boolean;
	/** A scripted model for a demo session (`Windlass.demoScript`). */
	demo: boolean;
	/**
	 * Who decides the modes a session may be put in: the sandbox profile ("profile": Windlass's approval, Codex's
	 * sandbox in codex-modes.ts), so a chosen mode is checked against that list before launch; a fixed list it is
	 * launched with until it reports its own ("launch", Claude's `CLAUDE_LAUNCH_MODES`); or only its own report ("agent").
	 */
	modes: "profile" | "launch" | "agent";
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
	restrictedReview: true,
	userServers: "config-file",
	projectServerApproval: true,
	checks: "required",
	envLists: true,
	sessionHome: true,
	usage: "tokens",
	models: "account",
	signIn: ["chatgpt", "platform-key"] as const,
	backups: true,
	steps: "engine",
	untrustedMarker: "taint",
	planMode: false,
	demo: true,
	modes: "profile",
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
	restrictedReview: false,
	userServers: "none",
	projectServerApproval: false,
	checks: "platform",
	envLists: false,
	sessionHome: false,
	usage: "context",
	models: "harness",
	signIn: ["machine", "platform-key"] as const,
	backups: false,
	steps: "platform",
	untrustedMarker: "none",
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
	profiles: SandboxProfileId[];
	steering: string;
	signedOutCodes: number[];
	/**
	 * The profiles a work item may run this agent in, each with the mode its session starts in, every turn:
	 * one that never asks, since nobody answers an item's questions. The first is the one an item takes when
	 * its filing names none (`itemProfileOf`).
	 */
	itemModes: Partial<Record<SandboxProfileId, string>>;
	/**
	 * The profiles where the agent's commands run in its own sandbox and every request to leave it is refused
	 * (Codex on the Windlass sandbox profile). An item there does not "work without asking": a request ends
	 * the step (acp-harness.ts). The platform runs its checks there in its own command sandbox (platform-checks.ts).
	 */
	sandboxedOn: SandboxProfileId[];
	/**
	 * What the agent's own command sandbox keeps read-only in the workspace on `sandboxedOn` (names at the
	 * workspace's top). The platform's command sandbox for its checks keeps them read-only too, so that a check
	 * can change no more than the agent's own commands can (platform-checks.ts, `isolatedCommand`).
	 */
	readOnlyInWorkspace: readonly string[];
	/** Where, under the agent user's home, the agent keeps its sign-in and session data: hidden from the platform's checks (platform-checks.ts `HOME_MASKS`). */
	homeData: readonly string[];
	/**
	 * How a work item counts the tokens this agent reports. "budget": against the item's token budget (an
	 * API key, billed by token). "subscription": shown, never counted, since a subscription is not billed by
	 * token; the item's turns and active time bound it instead. "sign-in": by the machine's sign-in method,
	 * kept on the item when it is filed (`itemTokensOf`).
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
	/** The providers whose Settings keys it can run on (`keyProviders`). */
	keyProviders: readonly ModelProvider[];
	/** The providers whose subscription plan it can run on, hosted, through the relay: Claude Code on a Claude plan, Codex on a ChatGPT plan. */
	planProviders: readonly PlanProvider[];
	/**
	 * Whether a machine's owner can keep a login of its own on that machine in place of the plan (Claude Code's
	 * `windlass-runner login claude`, made with `connect claude --this-machine`). Kept there, it wins on that machine.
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
	/** How it names a model (`ModelSpelling`). */
	modelSpelling: ModelSpelling;
}

/**
 * How an agent names a model, against the one id the platform saves for it (`canonicalModelId`).
 * `canonicalModelId`, `agentModelIds` and `runnableModelId` translate by these facts alone.
 */
export interface ModelSpelling {
	/** The provider whose models it names bare, without `provider/`: Windlass's and Codex's OpenAI, Claude Code's Anthropic. */
	bare?: ModelProvider;
	/**
	 * Its bare ids name a way to pay, not only a model, so they are saved bare: Windlass's bare `x` runs on the ChatGPT
	 * plan while its `openai/x` runs on the OpenAI key (availability.ts `windlassPayer`). A bare saved id is read as the
	 * `bare` provider's of these records, so they may name only one provider (model-providers-check holds it).
	 */
	barePlan?: boolean;
	/**
	 * The providers whose models it names as `provider/model`: Windlass its key providers; OpenCode any (`true`: its
	 * keys, Zen's `opencode`, a machine login's). Without it, it names only `bare`'s models.
	 */
	qualified?: readonly ModelProvider[] | true;
	/**
	 * The family aliases it takes for its `bare` provider's models beside full ids (Claude Code's `sonnet`, the family's
	 * current model), and with them a variant suffix on that provider's ids (`sonnet[1m]`, `claude-sonnet-4-5[1m]`).
	 */
	families?: readonly string[];
	/** The prefix of the full ids that belong to `families` (Claude Code's `claude-`). */
	familyPrefix?: string;
}

/** The credential used by a machine agent for a turn. */
export type SignInMethod = "api-key" | "chatgpt" | "subscription";

export const CLAUDE: AcpProfile = {
	id: "claude",
	name: "Claude Code",
	command: ["wlp-claude-acp"],
	leftovers: "claude-agent-acp",
	profiles: ["docker-hardened"],
	steering: "_session/steering",
	signedOutCodes: [-32000],
	// Offered where the adapter is not root (the container's agent user is uid 1000) and the managed settings do not disable it.
	itemModes: { "docker-hardened": "bypassPermissions" },
	sandboxedOn: [],
	readOnlyInWorkspace: [],
	homeData: [".claude", ".claude.json"],
	itemTokens: "sign-in",
	itemSignIns: ["subscription", "api-key"],
	items: true,
	subtasks: true,
	// Its adapter takes the platform's MCP server itself (platform-tools.ts).
	capabilities: acpCapabilities({
		platformTools: MCP_PLATFORM_TOOLS,
		modes: "launch",
		backups: true,
		reportScreenshots: true,
	}),
	keyProviders: ["anthropic"],
	planProviders: ["anthropic"],
	ownMachineLogin: true,
	reportedCost: "turn",
	modelSpelling: { bare: "anthropic", families: ["sonnet", "opus", "haiku", "fable"], familyPrefix: "claude-" },
};

export const OPENCODE: AcpProfile = {
	id: "opencode",
	name: "OpenCode",
	command: ["wlp-opencode-acp"],
	leftovers: "opencode",
	profiles: ["docker-hardened"],
	steering: "_session/steering",
	signedOutCodes: [-32000],
	// Its permission config asks before edits and commands; an item's turn answers those itself (acp-harness.ts, `unattended`).
	itemModes: { "docker-hardened": "build" },
	sandboxedOn: [],
	readOnlyInWorkspace: [],
	homeData: [".local/share/opencode", ".config/opencode"],
	itemTokens: "budget",
	items: true,
	subtasks: true,
	// Its image's wlp-acp-mcp serves it the platform's MCP server.
	capabilities: acpCapabilities({ platformTools: MCP_PLATFORM_TOOLS, backups: true, reportScreenshots: true }),
	keyProviders: MODEL_PROVIDERS,
	planProviders: [],
	// OpenCode 1.19.6 retries a 429 three times, logs this, and never answers the prompt (wlp-opencode-acp prints its errors).
	limitGiveUp:
		/AI_RetryError: Failed after \d+ attempts\. Last error: The provider's usage or rate limit was reached\./,
	modelSpelling: { qualified: true },
};

export const CODEX: AcpProfile = {
	id: "codex",
	name: "Codex",
	command: ["wlp-codex-acp"],
	leftovers: "codex",
	profiles: ["docker-hardened", "docker-windlass-sandbox"],
	steering: "_session/steering",
	signedOutCodes: [-32000],
	// Workspace access asks before anything outside Codex's sandbox, and on this profile every such request is
	// refused (codex-modes.ts); Container access asks nothing, the container being the boundary.
	itemModes: { "docker-windlass-sandbox": "workspace-write", "docker-hardened": "agent-full-access" },
	sandboxedOn: ["docker-windlass-sandbox"],
	// Workspace access: Codex's commands can change the workspace but these (docs/codex.md).
	readOnlyInWorkspace: [".git", ".agents", ".codex", ".aws"],
	// CODEX_HOME is root's, outside the home (/opt/wlp-codex/home); a ~/.codex would be its default.
	homeData: [".codex"],
	itemTokens: "sign-in",
	itemSignIns: ["chatgpt", "api-key"],
	items: true,
	subtasks: true,
	// Its image's wlp-acp-mcp serves the platform's MCP server on the one URL its requirements.toml allows; an older
	// image without it says so, and the turn runs without the tools (acp-harness.ts). Its collaboration plan mode is
	// chosen per prompt. Its modes are the profile's (codex-modes.ts).
	capabilities: acpCapabilities({
		platformTools: MCP_PLATFORM_TOOLS,
		planMode: true,
		modes: "profile",
		backups: true,
		reportScreenshots: true,
	}),
	keyProviders: ["openai"],
	planProviders: ["openai"],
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

/** Windlass's counterpart of `AcpProfile.modelSpelling`: its ChatGPT plan's models bare, its keys' qualified. */
export const WINDLASS_MODEL_SPELLING: ModelSpelling = {
	bare: "openai",
	barePlan: true,
	qualified: WINDLASS_KEY_PROVIDERS,
};

/** How an agent names a model: Windlass's for none (an old row that records no agent); null for an id this build does not know. */
const modelSpelling = (harness: HarnessId | undefined): ModelSpelling | null =>
	harness === undefined || harness === "windlass"
		? WINDLASS_MODEL_SPELLING
		: (machineHarness(harness)?.modelSpelling ?? null);

/** A variant suffix of a model id: Claude Code's `[1m]` (1M context). */
const VARIANT = /\[[^\]]*\]$/;

/**
 * The family a full model id belongs to, by the agent's `families` and `familyPrefix`: `claude-sonnet-4-5` and
 * `claude-sonnet-4-5[1m]` are `sonnet`s. Undefined for an id of no family, an alias (`sonnet`) included.
 */
function familyOf(id: string, { families = [], familyPrefix }: ModelSpelling): string | undefined {
	const base = id.replace(VARIANT, "");
	if (!familyPrefix || !base.startsWith(familyPrefix)) return undefined;
	return families.find(name => base.split("-").includes(name));
}

/** Every agent's spelling: Windlass's and each machine agent's. */
const spellings = (): ModelSpelling[] => [
	WINDLASS_MODEL_SPELLING,
	...Object.values(machineHarnesses).map(h => h.modelSpelling),
];

/** The spelling that names a provider's models by families (Claude Code's, for Anthropic); none for most. */
const familyOwner = (provider: string | undefined) => spellings().find(s => s.families && s.bare === provider);

/** A model id as a family alias of its provider, in lower case (`Sonnet[1M]` is `sonnet[1m]`); undefined for none. */
function familyAlias(provider: string | undefined, model: string): string | undefined {
	const lower = model.toLowerCase();
	return familyOwner(provider)?.families?.includes(lower.replace(VARIANT, "")) ? lower : undefined;
}

/**
 * A model id's parts, the rule both `canonicalModelId` and `agentModelId` hold: `provider/model` or a bare id, trimmed,
 * no whitespace inside and no part empty (`/x`, `x/`, `openai//x` are not ids; OpenRouter's `openrouter/vendor/id`
 * keeps its inner `/`). A provider the platform knows is put in lower case (`OpenAI/x` is `openai/x`); any other is
 * kept as given, as OpenCode matches a machine's own providers. Null for none (`default`, nothing) and for what is not
 * an id.
 */
function modelIdParts(given: string | null | undefined): { provider?: string; model: string } | null {
	const id = given?.trim();
	if (!id || id === "default" || /\s/.test(id) || id.split("/").some(part => !part)) return null;
	const slash = id.indexOf("/");
	if (slash < 0) return { model: id };
	const provider = id.slice(0, slash);
	return { provider: MODEL_PROVIDERS.find(p => p === provider.toLowerCase()) ?? provider, model: id.slice(slash + 1) };
}

/**
 * The one id saved for a model, from an agent's own spelling of it (`ModelSpelling`): `provider/model`, which names a
 * model and no payer (Codex's `gpt-5.5` is `openai/gpt-5.5`, Claude Code's `sonnet` is `anthropic/sonnet`), but for a
 * plan's bare ids (`barePlan`): Windlass's bare `gpt-6-sol` is saved bare, and a bare saved id always means "this
 * model of that provider, on its plan", so the ChatGPT plan's `gpt-6-sol` and the OpenAI key's `openai/gpt-6-sol` stay
 * two choices, as at launch today (`windlassPayer`). An id already qualified is kept (`modelIdParts`); a family alias
 * is saved in lower case (`Sonnet` is `anthropic/sonnet`).
 *
 * Null for the agent's default (`default`, nothing), for what is not an id, and for a bare id from an agent that names
 * no provider bare and has no plan ids (OpenCode's): saved bare, it would read as the plan's. An agent this build does
 * not know keeps the id as given, trimmed. It needs no connections and never throws, so a stored row of any age reads through
 * it: Windlass's `model`, the other agents' `machineModel`, a row with no agent being Windlass's.
 */
export function canonicalModelId(harness: HarnessId | undefined, native: string | null | undefined): string | null {
	const parts = modelIdParts(native);
	if (!parts || !native) return null;
	const spelling = modelSpelling(harness);
	if (!spelling) return native.trim();
	const { model } = parts;
	if (!parts.provider && spelling.barePlan) return model;
	const provider = parts.provider ?? spelling.bare;
	return provider ? `${provider}/${familyAlias(provider, model) ?? model}` : null;
}

/**
 * How an agent can name a saved model (`canonicalModelId`), in the order to prefer; empty where it cannot, so its
 * default runs; `["default"]` for none. Never a different model, never a payer the saved id does not allow:
 * - A bare saved id (the plan's model): bare, by an agent that names that provider bare and runs on its plan
 *   (`planProviders`); no other agent can name it.
 * - `provider/model`: as it is where the agent takes that provider's qualified ids (`qualified`), and without the
 *   provider where it names that provider bare (`bare`), the full id unchanged. An agent whose bare ids are its plan's
 *   (`barePlan`) names it both ways: Windlass's `openai/x` is `["x", "openai/x"]`, the plan's id first, then the key's.
 * - A family alias (`anthropic/sonnet`, `anthropic/sonnet[1m]`) or a variant of a family provider's id
 *   (`anthropic/claude-sonnet-4-5[1m]`) only by the agent that names that provider's families; another provider's
 *   bracketed id (`MyProv/m[beta]`) is an ordinary id. A full id is never named by its family: it is that model.
 *
 * `provider/model` names no payer, and whether an id is listed depends on the account: `runnableModelId` picks one.
 * Windlass's own key choice `openai/x` is saved as that same `openai/x`, so it cannot be told from a model picked on
 * another agent (Codex's `x`): on an account with the ChatGPT plan and the OpenAI key whose plan lists `x`, it runs on
 * the plan; with the key alone, on the key.
 *
 * Round trip: for every id an agent offers, `agentModelIds(agent, canonicalModelId(agent, id))` holds that id, first
 * but for that one case (Windlass's `openai/x` comes back after its plan's `x`).
 */
export function agentModelIds(harness: HarnessId | undefined, canonical: string | null | undefined): string[] {
	if (!canonical || canonical === "default") return ["default"];
	const spelling = modelSpelling(harness);
	const parts = modelIdParts(canonical);
	if (!spelling || !parts) return [];
	const { provider } = parts;
	const { bare, barePlan, qualified, families } = spelling;
	const onPlan = !!bare && (planProviders(harness ?? "windlass") as readonly string[]).includes(bare);
	if (!provider) return onPlan && bare === spellings().find(s => s.barePlan)?.bare ? [parts.model] : [];
	const alias = familyAlias(provider, parts.model);
	const model = alias ?? parts.model;
	const familyOnly = alias !== undefined || (!!familyOwner(provider) && VARIANT.test(model));
	if (familyOnly && !(provider === bare && families)) return [];
	const key =
		qualified === true || (qualified as readonly string[] | undefined)?.includes(provider)
			? `${provider}/${model}`
			: [];
	const own = provider === bare && (!barePlan || onPlan) ? model : [];
	// Windlass names `openai/x` both ways: the plan's id first, then the key's. Swap these to prefer the key.
	return [own, key].flat();
}

/**
 * The first of `agentModelIds`: how an agent names a saved model, null where it cannot, `default` for none. For an id
 * an agent names two ways (Windlass's `openai/x`) it is the first, the plan's; a caller with the account's catalog
 * uses `runnableModelId`.
 */
export function agentModelId(harness: HarnessId | undefined, canonical: string | null | undefined): string | null {
	return agentModelIds(harness, canonical)[0] ?? null;
}

/**
 * The id an agent runs for a saved model on this account, or `default`: the first of `agentModelIds` that `offered`
 * (the agent's catalog for the account: `windlassModels`, `hostedCatalog`, a machine's list) lists, where `plan` says
 * whether the account has the agent's plan connected.
 * - A plan id (a bare saved id, Windlass's bare spelling) runs only with the plan: on a key the model would be paid by
 *   another payer than the one saved.
 * - Where the agent names families and the full id is not listed but its family is with the same variant, the family
 *   alias runs (`opus`, `sonnet[1m]`), the family's current model: a Claude key's catalog lists only families. This
 *   is the single case where the result is not the saved model itself, and it is the only case where the result is
 *   neither `default` nor an entry of `agentModelIds`, so a caller can tell the person by that test. Everything else
 *   not listed exactly falls to `default`. The result is always `default` or an entry of `offered`.
 */
export function runnableModelId(
	harness: HarnessId | undefined,
	saved: string | null | undefined,
	{ offered, plan }: { offered: readonly string[]; plan: boolean },
): string {
	const spelling = modelSpelling(harness);
	const savedOnPlan = modelIdParts(saved)?.provider === undefined;
	for (const id of agentModelIds(harness, saved)) {
		if (id === "default") break;
		if (!plan && (savedOnPlan || (spelling?.barePlan && !id.includes("/")))) continue;
		const family = spelling && familyOf(id, spelling);
		if (offered.includes(id)) return id;
		const alias = family && family + (VARIANT.exec(id)?.[0] ?? "");
		if (alias && offered.includes(alias)) return alias;
	}
	return "default";
}

/** The providers whose subscription plan a hosted harness runs on; none without a harness. */
export function planProviders(harness: HarnessId | undefined): readonly PlanProvider[] {
	return harness === "windlass" ? WINDLASS_PLAN_PROVIDERS : (machineHarness(harness)?.planProviders ?? []);
}

/** Whether its models come from the account (Windlass's), not from the agent itself. */
export const usesAccountModels = (harness: HarnessId | undefined): boolean =>
	capabilitiesOf(harness).models === "account";

export function selectedKey(harness: HarnessId | undefined, model: string | undefined, keys: readonly ModelProvider[]) {
	return keyProviders(harness).find(
		provider =>
			keys.includes(provider) &&
			((harness !== "opencode" && harness !== "windlass") || model?.startsWith(provider + "/")),
	);
}

/** A qualified picker id selects one Settings key. Unqualified Windlass ids use ChatGPT. */
export function windlassProvider(model?: string) {
	return typeof model === "string" ? selectedKey("windlass", model, MODEL_PROVIDERS) : undefined;
}

/**
 * The OpenAI key's version of one of Windlass's ChatGPT plan models (`openai/<model>`), where a checked OpenAI key
 * offers it: what "use my key" runs for one turn while the plan is limited. Null where no key offers it.
 */
export function windlassKeyModel(model: string, keys: readonly CheckedProvider[]): string | null {
	if (windlassProvider(model)) return null;
	const keyModel = `openai/${model}`;
	return hostedCatalog("windlass", keys)?.models.some(m => m.id === keyModel) ? keyModel : null;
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
	const first = windlassProvider(models[0]?.id);
	if (!first) return models[0]?.id;
	const own = models.map(m => m.id).filter(id => windlassProvider(id) === first);
	const bare = (id: string) => id.slice(first.length + 1);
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
	const withoutPlan = account.source === "signed-out" || account.source === "plans-off";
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
}

/**
 * Whether the ChatGPT sign-in pays for Windlass's own models at a place: on Hosted where plans are allowed, on the
 * user's own machine always (`planAllowed` with `onMachine`). The default, the launch check and the turn ask this.
 */
export function chatgptPays(signIn: ChatgptSignIn, onMachine: boolean): boolean {
	return signIn.connected && (signIn.plansAllowed || onMachine);
}

type KeyHarness = { id: AcpProfile["id"]; keyRelay?: true };

/** OpenCode probes its pinned catalog offline. Offer only the providers available to this owner. */
export function availableCatalog(
	options: HarnessOptions | undefined,
	entry?: { keyRelay?: true; machineProviders?: string[]; platformKeys?: ModelProvider[] },
) {
	if (!options || !entry?.keyRelay || !entry.machineProviders) return options;
	const providers = new Set([
		...entry.machineProviders.map(p => (p === "free" ? "opencode" : p === "chatgpt" ? "openai" : p)),
		...(entry.platformKeys ?? []),
	]);
	const models = options.models.filter(m => providers.has(m.id.split("/")[0]!));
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
		!keys.some(provider => model.startsWith(provider + "/")) &&
		!(entry.machineProviders ?? []).some(p =>
			model.startsWith((p === "free" ? "opencode" : p === "chatgpt" ? "openai" : p) + "/"),
		)
	)
		return `The machine sign-in cannot run ${model}. Sign in to its provider or add a key on Connections.`;
	return null;
}

/** Where a person makes a plan or a key pay for an agent that has no login of its own on the machine. */
export const PAY_WITH_HINT = "Connect a plan or add a key on Connections.";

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
			(entry.id !== "opencode" || !model || model === "default" || model.startsWith(provider + "/")),
	);
	if (keys.length) return { ...entry, signIn: "token" as const, method: "api-key" as const, platformKeys: keys };
	return entry.id === "claude" && entry.signIn === "token" ? { ...entry, method: "subscription" as const } : entry;
}

/**
 * A machine's agent as the Machines page lists it, with what pays for its turns there. Claude Code with its own login
 * kept on the machine (`windlass-runner login claude`) pays with that login. Any other agent a plan can pay for (Claude
 * Code, Codex) pays as hosted, through Connections → Pay with (`paysWith`): its `signIn` is "token" when one of the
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
				method: plan === "openai" ? "chatgpt" : "subscription",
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

export const hostedProfiles: SandboxProfileId[] = ["docker-hardened", "e2b-open", "daytona"];

export function hostedHarness(id: AcpProfile["id"]): AcpProfile {
	const agent = machineHarnesses[id];
	return {
		...agent,
		profiles: hostedProfiles,
		sandboxedOn: [],
		capabilities: { ...agent.capabilities, signIn: ["platform-key"] },
	};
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
export function hostedKeyMessage(id: HarnessId, model: string | undefined, plansAllowed: boolean): string {
	const provider = selectedKey(id, model, MODEL_PROVIDERS);
	const plan =
		!plansAllowed || (provider && usesAccountModels(id))
			? undefined
			: planProviders(id).find(p => !provider || p === provider);
	const key = provider ? keyWords(provider) : "a key";
	return `${plan ? `Connect your ${PLAN_NAMES[plan]} or add ${key}` : `Add ${key}`} on Connections to run ${harnessName(id)} here.`;
}

export type CheckedProvider = Pick<ModelProviderStatus, "provider" | "checkedAt" | "models" | "windlassModels">;

/** What a hosted turn can pay with, as pickers and the resolver see it: checked Settings keys and, with `plan`, connected plans. */
export type HostedCredential = CheckedProvider & { plan?: true };

/** Any agent runs on a key of its providers; only a plan agent runs on a plan. */
function canPayWith(harness: HarnessId, credential: HostedCredential): boolean {
	if (!credential.plan) return keyProviders(harness).includes(credential.provider);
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
		const spelling = modelSpelling(harness);
		if (spelling?.families) {
			// A key's full id of a family offers the family.
			for (const family of spelling.families)
				if (offered.some(id => familyOf(id, spelling) === family)) ids.add(family);
		} else if (harness === "codex") {
			for (const model of codexModels(offered)) ids.add(model);
		} else {
			let models = offered;
			if (harness === "windlass" && provider === "openai") models = codexModels(offered);
			if (harness === "windlass" && (provider === "google" || provider === "openrouter")) models = windlassModels ?? [];
			for (const model of models) ids.add(provider + "/" + model);
		}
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

/** Hosted has no isolation an agent with its own models can use here, whatever pays for it. */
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

/** The profiles a work item may run a machine harness in; the first is its default. */
export function itemProfiles(id: HarnessId): SandboxProfileId[] {
	return Object.keys(machineHarness(id)?.itemModes ?? {}) as SandboxProfileId[];
}

/** The mode an item's session of a machine harness runs in on a profile; undefined for Windlass or a profile it has none for. */
export function itemModeOf(id: HarnessId | undefined, profile: SandboxProfileId): string | undefined {
	return machineHarness(id)?.itemModes[profile === "e2b-open" || profile === "daytona" ? "docker-hardened" : profile];
}

/** Why a work item cannot run this agent in this profile, or null when it can. Windlass is the profile's to judge. */
export function itemProfileProblem(id: HarnessId, profile: SandboxProfileId): string | null {
	const machine = machineHarness(id);
	if (!machine || itemModeOf(id, profile) !== undefined) return null;
	const names: Record<string, string> = { "docker-hardened": "“Open”", "docker-windlass-sandbox": "“Strict”" };
	return `A work item runs ${machine.name} only on ${anyOf(itemProfiles(id).map(p => names[p] ?? p)).replace(/ or /, " or on ")}.`;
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

/** How an item counts its agent's tokens, by the sign-in method it was filed with where that decides. */
export function itemTokensOf(profile: AcpProfile, signIn: SignInMethod | undefined): "budget" | "subscription" {
	if (profile.itemTokens !== "sign-in") return profile.itemTokens;
	return signIn === "subscription" || signIn === "chatgpt" || (profile.id === "claude" && !signIn)
		? "subscription"
		: "budget";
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

/** Whether the agent files screenshots with its report on this profile (`HarnessCapabilities.reportScreenshots`). */
export function reportsScreenshots(id: HarnessId | undefined, profile: SandboxProfileId): boolean {
	return capabilitiesOf(id).reportScreenshots && !machineHarness(id)?.sandboxedOn.includes(profile);
}

/** The first of `profiles` (its preferred first) where the agent files screenshots: a part that needs them runs there. */
export function screenshotsProfile(
	id: HarnessId | undefined,
	profiles: readonly SandboxProfileId[],
): SandboxProfileId | undefined {
	return profiles.find(p => reportsScreenshots(id, p));
}

/**
 * Why the agent files no screenshots on this profile, with what to do, as a sentence without its full stop; null
 * when it files them. The isolations it does file them in come from its record.
 */
export function profileScreenshotsProblem(id: HarnessId | undefined, profile: SandboxProfileId): string | null {
	if (reportsScreenshots(id, profile)) return null;
	const name = harnessName(id);
	if (!capabilitiesOf(id).reportScreenshots) return `${name} cannot file screenshots. Choose another agent`;
	const isolations = [
		...new Set((machineHarness(id)?.profiles ?? []).filter(p => reportsScreenshots(id, p)).map(isolationName)),
	];
	return `${name} takes no screenshots in ${isolationName(profile)} isolation. Choose ${isolations.length ? `${anyOf(isolations)} isolation for this part, or ` : ""}another agent`;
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

/**
 * Which agents are handed the person's own MCP servers and which are not, by name (`userServers`), for the
 * settings that save them: "every agent" would promise what an agent without them never gets.
 */
export function userServerAgents(): { given: string[]; withheld: string[] } {
	const ids: HarnessId[] = ["windlass", ...Object.values(machineHarnesses).map(h => h.id)];
	const given = ids.filter(id => capabilitiesOf(id).userServers !== "none");
	return { given: given.map(harnessName), withheld: ids.filter(id => !given.includes(id)).map(harnessName) };
}

/** The part of an agent's record the screens read (`SessionSummary.capabilities`). */
export function sessionCapabilities(id: HarnessId | undefined): SessionCapabilities {
	const caps = capabilitiesOf(id);
	return {
		cancelCall: caps.cancelCall,
		usage: caps.usage,
		checks: caps.checks,
		envLists: caps.envLists,
		platformTools: caps.platformTools,
		reportScreenshots: caps.reportScreenshots,
		models: caps.models,
		planMode: caps.planMode,
		projectServerApproval: caps.projectServerApproval,
	};
}

/**
 * Whether the agent takes Windlass's marker for outside text (`_meta["windlass/untrusted"]`, factory/untrusted.ts),
 * by its record (`HarnessCapabilities.untrustedMarker`). An agent without one gets the labelled prompt only.
 */
export function takesUntrustedMarker(id: HarnessId | undefined): boolean {
	return capabilitiesOf(id).untrustedMarker === "taint";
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

/** Why an agent cannot run a turn on the machine: nothing pays for it. A plan's agent pays through Pay with; OpenCode signs in there. */
export function machineLoginMessage(profile: AcpProfile, machine: string): string {
	if (profile.planProviders.length) return `Nothing can pay for ${profile.name} on “${machine}” yet. ${PAY_WITH_HINT}`;
	return `${profile.name} on “${machine}” is not signed in. Run windlass-runner login ${profile.id} there.`;
}

/** Why a work item cannot run this agent, by the machine's reported sign-in: only "token" is known to be signed in. */
export function itemSignInMessage(
	profile: AcpProfile,
	machine: string,
	signIn: "token" | "none" | "unknown",
): string | null {
	if (signIn === "token") return null;
	if (signIn === "none") return machineLoginMessage(profile, machine);
	if (profile.planProviders.length)
		return `“${machine}” could not say whether ${profile.name} has a login of its own there, and nothing else can pay for it. ${PAY_WITH_HINT}`;
	return `“${machine}” could not say whether ${profile.name} is signed in there, and a work item runs only where it is. Check that Docker runs there, or run windlass-runner login ${profile.id} there.`;
}

/**
 * Whether a work item's agent works without asking: every machine harness a work item may run does, since
 * nobody answers an item's questions (`itemModes`), except where its commands run in its own sandbox and
 * a request to leave it ends the step (`sandboxedOn`). Windlass asks before what its sandbox cannot contain.
 * A subtask runs on "Docker, hardened", the default here.
 */
export function worksWithoutAsking(id: HarnessId | undefined, profile: SandboxProfileId = "docker-hardened"): boolean {
	const machine = machineHarness(id);
	return machine?.items === true && itemModeOf(id, profile) !== undefined && !machine.sandboxedOn.includes(profile);
}

/**
 * What the platform does with the repository's saved checks for this agent, in one sentence after a line about
 * it (`HarnessCapabilities.checks`); "" where its engine runs them.
 */
export function checksSentence(id: HarnessId): string {
	return capabilitiesOf(id).checks === "platform"
		? "The platform runs your repository's saved checks when it ends a turn, and sends it back with what fails."
		: "";
}

/** The agents the account's own plans and keys pay for, wherever they run (`usesAccountModels`): Windlass. */
export const ACCOUNT_AGENTS: readonly HarnessId[] = HARNESS_IDS.filter(usesAccountModels);
