/**
 * Whether an agent can do a kind of work at a place: one pure function over the agents' records (harnesses.ts),
 * what the place says of itself (hosted profiles; a machine's `MachineSummary`) and what the account can pay
 * with. A refusal is one rule: a code, one sentence, and what to do about it where something can be done.
 * Browser-safe: it imports only what web/src already imports from the server.
 *
 * It answers what is true of the place's last report, at filing or launch. It does not answer "now": whether
 * the machine is online or has a free slot, or the plan is at its limit (pay-with.ts `decidePayer`), is a turn's
 * question.
 */
import {
	machineLabel,
	type EgressMode,
	type HarnessId,
	type MachineSummary,
	type ModelList,
	type ModelProvider,
	type PayWithChoice,
	PLAN_NAMES,
	type PlanProvider,
	type SandboxProfile,
	type SandboxProfileId,
} from "../contract.js";
import { isPlanProvider } from "../contract/connect.js";
import { isolationName } from "../contract/isolation.js";
import { ModelProblem, checkItemEffort, chosenModel } from "../account-models.js";
import { isRefusal } from "../actor-errors.js";
import {
	narrowingChoice,
	payerUnder,
	payWithCause,
	payWithChange,
	payWithFor,
	planStopped,
	reconnect,
} from "../pay-with.js";
import {
	ON_CONNECTIONS,
	type OnPage,
	payWithHint,
	DEFAULT_AGENT,
	type AcpProfile,
	type ChatgptSignIn,
	type HostedCredential,
	anyOf,
	capabilitiesOf,
	planProviders,
	chatgptPays,
	harnessName,
	hostedHarness,
	hostedKeyMessage,
	hostedPayer,
	itemModeOf,
	itemProfiles,
	itemSignInMethodProblem,
	keyProviders,
	machineHarness,
	machineHarnesses,
	machinePayerProblem,
	machineScreenshots,
	reportsScreenshots,
	signInWords,
	windlassProvider,
	worksWithoutAsking,
	windlassKeyModels,
} from "./harnesses.js";

export const ROLES = [
	"session",
	"quick",
	"planner",
	"part",
	"reviewer",
	"critic",
	"summary",
	"repair",
	"setup",
] as const;
/** The work a turn does: a person's session, a Quick item's build, or a step of a Plan-first item or of Repo setup. */
export type Role = (typeof ROLES)[number];

/** Nobody watches these: the agent must be paid for already, and must have a mode that never asks. */
const unattended = (role: Role) => role !== "session";

const acpRoles = (agent: AcpProfile): readonly Role[] => [
	"session",
	...(agent.items ? (["quick"] as const) : []),
	...(agent.items && agent.subtasks ? (["part", "repair"] as const) : []),
	// An agent that builds Plan-first parts and can file a plan plans the items it builds.
	...(agent.items && agent.subtasks && agent.capabilities.platformTools.includes("file_plan")
		? (["planner"] as const)
		: []),
	// An agent that can file a review reviews the work it built.
	...(agent.items && agent.capabilities.platformTools.includes("file_review") ? (["reviewer"] as const) : []),
];
/** The work each agent may do, from its record's `items` and `subtasks`. Windlass does every step. */
export const AGENT_ROLES: Readonly<Record<HarnessId, readonly Role[]>> = {
	windlass: ROLES,
	claude: acpRoles(machineHarnesses.claude),
	opencode: acpRoles(machineHarnesses.opencode),
	codex: acpRoles(machineHarnesses.codex),
};

/** A machine as the Machines page lists it: the runner's report with the account's keys and plans applied (`listedHarness`). */
export type ListedProfile = Pick<SandboxProfile, "id" | "available" | "platformKeys" | "unavailableReason">;
/** An agent as a machine's runner last reported it, with the account's keys and plans applied. */
export type ReportedAgent = Pick<
	NonNullable<MachineSummary["harnesses"]>[number],
	"id" | "signIn" | "method" | "modes" | "platformKeys" | "machineProviders" | "keyRelay" | "paysWith" | "screenshots"
>;
export type MachineFacts = Pick<
	MachineSummary,
	"name" | "os" | "arch" | "allowedProfiles" | "egress" | "warnings" | "screenshots"
> & {
	profiles: readonly ListedProfile[];
	harnesses?: readonly ReportedAgent[];
};
export type HostedProfile = ListedProfile;
export type Place =
	| {
			kind: "hosted";
			profiles: readonly HostedProfile[];
			egress?: EgressMode;
			/** The agents other than Windlass whose screenshots image the deployment has (`WLP_HOSTED_AGENT_SCREENSHOTS`). Absent: none. */
			agentScreenshots?: readonly HarnessId[];
	  }
	| { kind: "machine"; machine: MachineFacts };

/** What the account can pay with. A machine's report already says what pays for its agents; these decide Hosted, and Windlass anywhere. */
export interface Credentials {
	/** Providers with a saved, checked key. */
	keys: readonly ModelProvider[];
	/** Connected plans the account may use. */
	plans?: readonly PlanProvider[];
	/** Whether the ChatGPT plan pays for Windlass's own models here (`chatgptPays`). Absent: what pays for Windlass is not judged. */
	chatgpt?: boolean;
	/** The ChatGPT plan is connected but may not pay here: `WLP_PLAN_USERS` leaves this user out of hosted plan runs. */
	chatgptOff?: boolean;
	/**
	 * Whether a ChatGPT plan, once connected, may pay for Windlass here (on Hosted, `WLP_PLAN_USERS`; on a machine,
	 * always): a sentence offers the plan only where it can help. `windlassCredentials` always says; absent, it may.
	 */
	chatgptMay?: boolean;
	/** Whether the deployment lets users pair machines of their own (`WLP_MACHINES`): a sentence offers one only then. Absent: it does. */
	machines?: boolean;
	/** Whether a key gives Windlass a model (`windlassKeyModels`), not merely is connected. Absent: every key does. */
	keyModels?: boolean;
	/** The other agents that take a connected key, by name: what a key that gives Windlass no model is good for. */
	keyAgents?: readonly string[];
	/** Connections → Pay with. Absent: the defaults. */
	payWith?: readonly PayWithChoice[];
	/** Connected plans that stopped working (health "invalid"): they pay for nothing, and a refusal says why. */
	stopped?: readonly PlanProvider[];
	/** The ChatGPT plan is connected and may pay here, but stopped working: a hosted turn refuses it. */
	chatgptStopped?: boolean;
}

export interface Ask {
	agent: HarnessId;
	role: Role;
	place: Place;
	/** Absent: any profile of the place it can run in. */
	profile?: SandboxProfileId;
	credentials: Credentials;
	model?: string;
	/** Whether the work clones a repository. Absent: a session has none, every other role has one. */
	repo?: boolean;
	/** The sentence is shown on the Connections page itself: it does not send the person there. */
	onConnections?: boolean;
}

export type Code =
	| "role_is_windlass_only"
	| "agent_quick_only"
	| "agent_sessions_only"
	| "agent_needs_isolation"
	| "profile_unknown"
	| "profile_unavailable"
	| "profile_not_allowed"
	| "no_relay"
	| "nothing_pays"
	| "windlass_not_connected"
	| "chatgpt_plan_off"
	| "plan_stopped"
	| "runner_outdated"
	| "runner_signing_disabled"
	| "machine_not_connected"
	| "machine_lacks_agent"
	| "sandbox_check_missing"
	| "not_signed_in"
	| "sign_in_unknown"
	| "sign_in_method"
	| "model_not_payable"
	| "no_network_for_repo";

/** What is allowed but differs from Windlass, and would otherwise go unsaid. */
export type NoteCode =
	| "works_without_asking"
	| "leaving_sandbox_ends_step"
	| "checks_sandboxed"
	| "no_screenshots"
	| "publish_asks_every_time"
	| "own_mcp_servers_not_passed"
	| "first_prompt_refused";

export interface Note {
	code: NoteCode;
	message: string;
	/** The person confirms it before the work starts (a part or repair the planner placed). */
	confirm?: true;
}
export interface Fix {
	text: string;
	/** Where it is done: a page of the app, a shell on the machine, or by whoever runs the deployment. */
	where: "here" | "connections" | "machines" | "machine-shell" | "deployment";
}
export type Availability =
	| { ok: true; profile: SandboxProfileId; notes: Note[] }
	| { ok: false; code: Code; message: string; fix?: Fix };

interface Words {
	agent: string;
	id: HarnessId;
	/** "on Hosted", "on “mac”". */
	place: string;
	hosted: boolean;
	isolation: string;
	profile: SandboxProfileId;
	role: Role;
	detail?: string;
	/** A second value some sentences name: the isolations or sign-ins that would do. */
	allowed?: string;
	/** What could pay for Windlass, for `windlass_not_connected`'s fix. */
	unpaid?: Unpaid;
	/** Why nothing pays where the account did connect something (`Cause`). */
	cause?: Cause;
	on: OnPage;
}

/**
 * Why nothing pays for a plan agent though something is connected: its saved Pay with choice ("key" only, "plan" only)
 * leaves nothing, or its plan stopped working (`stopped`, naming the plan).
 */
type Cause = { payWith: "plan" | "key" } | { stopped: string };

/**
 * What could pay for Windlass that does not now: whether a ChatGPT plan may pay here, whether there are keys, whether
 * the ChatGPT sign-in is connected (on a machine it pays), and whether the deployment offers machines at all.
 */
interface Unpaid {
	planMay: boolean;
	/** The account's keys, for Windlass: some give it models (`models`), all give it none (`others`), or there are none. */
	keys: "models" | "others" | "none";
	/** With `keys` "others": the agents that take those keys, by name. */
	keyAgents: readonly string[];
	signedIn: boolean;
	machines: boolean;
}
const UNPAID: Unpaid = { planMay: true, keys: "none", keyAgents: [], signedIn: false, machines: true };

const STEPS: Partial<Record<Role, string>> = {
	planner: "planning",
	reviewer: "review",
	critic: "plan review",
	summary: "summary",
	setup: "repository setup",
};

const here = (text: string): Fix => ({ text, where: "here" });
const connect = (on: OnPage): Fix => ({ text: payWithHint(on), where: "connections" });

/** The cause in words, the same the turn says (pay-with.ts `payWithCause`, `payWithChange`, `decidePayer`). */
const causeSays = (w: Words, cause: Cause) =>
	"payWith" in cause ? payWithCause(w.id, cause.payWith) : planStopped(cause.stopped);
const causeFix = (w: Words, cause: Cause): Fix => ({
	text: "payWith" in cause ? payWithChange(cause.payWith, w.on) : reconnect(w.on),
	where: "connections",
});

/** One sentence and one fix per rule. */
const RULES: Record<Code, { says: (w: Words) => string; fix?: (w: Words) => Fix }> = {
	role_is_windlass_only: {
		says: w => `Windlass does the ${STEPS[w.role] ?? "step"} for now, whatever agent builds.`,
	},
	agent_quick_only: {
		says: w => `${w.agent} runs Quick items only for now, not Plan-first parts.`,
		fix: () => here("Choose Quick, or another agent for the parts."),
	},
	agent_sessions_only: {
		says: w => `${w.agent} runs sessions only for now, not work items.`,
		fix: w => here(`Start a ${w.agent} session instead.`),
	},
	agent_needs_isolation: {
		says: w => `${w.agent} runs only in ${w.allowed} isolation ${w.place}.`,
		fix: w => here(`Choose ${w.allowed} isolation.`),
	},
	profile_unknown: {
		says: w => `${w.isolation} isolation is not offered ${w.place}.`,
		fix: () => here("Choose an isolation from the list."),
	},
	profile_unavailable: {
		says: w => `${w.isolation} isolation can't be used ${w.place} now.${w.detail ? " " + w.detail : ""}`,
	},
	profile_not_allowed: {
		says: w => `The owner of the machine has not allowed ${w.isolation} isolation ${w.place}.`,
		fix: w => ({
			text: `Restart the runner with --allow-profile ${w.profile}, or choose another isolation.`,
			where: "machine-shell",
		}),
	},
	no_relay: {
		says: w => `${w.isolation} isolation ${w.place} can't use your plans or keys, which ${w.agent} needs.`,
		fix: () => ({ text: "Ask whoever runs this deployment, or run it on one of your machines.", where: "deployment" }),
	},
	nothing_pays: {
		says: w => (w.cause ? causeSays(w, w.cause) : `Nothing connected can pay for ${w.agent} ${w.place}.`),
		fix: w => (w.cause ? causeFix(w, w.cause) : connect(w.on)),
	},
	windlass_not_connected: {
		says: w => windlassUnpaid(w.agent, w.detail, w.unpaid ?? UNPAID, w.on).says,
		fix: w => windlassUnpaid(w.agent, w.detail, w.unpaid ?? UNPAID, w.on).fix,
	},
	chatgpt_plan_off: {
		says: () => PLAN_OFF,
		fix: w => planOffFix(w.agent, w.unpaid ?? UNPAID, w.on),
	},
	plan_stopped: {
		says: () => planStopped(PLAN_NAMES.openai),
		fix: w => planStoppedFix(w.unpaid ?? UNPAID, w.on),
	},
	runner_outdated: {
		says: w => `The runner ${w.place} is too old for this platform.`,
		fix: () => ({ text: "Update it with the command on the Machines page.", where: "machines" }),
	},
	runner_signing_disabled: {
		says: w => `The runner ${w.place} needs signed connections, which this deployment has turned off.`,
		fix: () => ({ text: "Ask whoever runs this deployment to turn them on.", where: "deployment" }),
	},
	machine_not_connected: {
		says: w => `The runner ${w.place} has not connected yet.`,
		fix: () => ({ text: "Start it, and wait until the Machines page shows it online.", where: "machine-shell" }),
	},
	machine_lacks_agent: {
		says: w => `The runner ${w.place} was not started with ${w.agent}.`,
		fix: w => ({ text: `Restart it with --harness ${w.id} added.`, where: "machine-shell" }),
	},
	sandbox_check_missing: {
		says: w =>
			`${w.agent} can't use ${w.isolation} isolation ${w.place}: the runner's check of ${w.agent}'s own sandbox has not passed there.`,
		fix: () => ({ text: "Restart the runner to check again, or choose Open.", where: "machine-shell" }),
	},
	not_signed_in: {
		says: w => `${w.agent} is not signed in ${w.place}.`,
		fix: w => ({
			text: `On that machine, run: docker exec -it windlass-runner windlass-runner login ${w.id}`,
			where: "machine-shell",
		}),
	},
	sign_in_unknown: {
		says: w =>
			`The runner ${w.place} couldn't check whether ${w.agent} is signed in, and work nobody watches runs only where it is.`,
		fix: () => ({ text: "Check that Docker is running on the machine.", where: "machine-shell" }),
	},
	sign_in_method: {
		says: w => `${w.agent} ${w.place} pays with ${w.detail}, and its work items run only on ${w.allowed} for now.`,
		fix: w => connect(w.on),
	},
	model_not_payable: {
		says: w => `Nothing connected ${w.place} can pay for ${w.detail} with ${w.agent}.`,
		fix: w => ({ text: `Add a key for its provider${w.on}, or choose another model.`, where: "connections" }),
	},
	no_network_for_repo: {
		says: w => `Sandboxes ${w.place} have no network, so they can't clone a repository.`,
		fix: w =>
			w.hosted
				? { text: "Run it on one of your machines, or start without a repository.", where: "machines" }
				: {
						text: "Restart the runner with --egress restricted, or start without a repository.",
						where: "machine-shell",
					},
	},
};

const placeWords = (place: Place) => (place.kind === "hosted" ? "on Hosted" : `on “${machineLabel(place.machine)}”`);

const isolationsOf = (profiles: readonly SandboxProfileId[]) => anyOf([...new Set(profiles.map(isolationName))]);

/**
 * What pays for a hosted turn of a plan or key agent with `model`, as its turn's start decides it (pay-with.ts
 * `turnPayerDecision`): whether a working plan and a key the agent can use are there (`hostedPayer` over each), then
 * Pay with (`payerUnder`). "plan" pays though the plan may make the turn wait. Null: nothing does.
 */
export function hostedPays(
	agent: AcpProfile["id"],
	model: string | undefined,
	credentials: Credentials,
): "plan" | "key" | null {
	const key = !!hostedPayer(
		agent,
		model,
		credentials.keys.map(provider => ({ provider, checkedAt: 0 })),
	);
	const plan = !!hostedPayer(
		agent,
		model,
		(credentials.plans ?? []).map(provider => ({ provider, checkedAt: 0, plan: true as const })),
	);
	return payerUnder(payWithFor(credentials.payWith ?? [], agent, "item", key), plan, key);
}

/**
 * Why nothing pays for a hosted turn of this agent and model, in the turn's own words (pay-with.ts
 * `turnPayerDecision`): a saved "Key only" or "Plan only" that leaves nothing, a plan that stopped working, else what
 * to connect (`hostedKeyMessage`). Null where something pays. The pickers say this of an agent they hold back.
 */
export function hostedPayProblem(
	agent: AcpProfile["id"],
	credentials: Credentials,
	plansAllowed: boolean,
	model?: string,
	{ onConnections = false }: { onConnections?: boolean } = {},
): string | null {
	if (hostedPays(agent, model, credentials)) return null;
	const on = onConnections ? "" : ON_CONNECTIONS;
	const cause = causeOf(agent, credentials);
	if (!cause) return hostedKeyMessage(agent, model, plansAllowed, on);
	const w = { id: agent, on } as Words;
	return `${causeSays(w, cause)} ${causeFix(w, cause).text}`;
}

/**
 * Why nothing pays for a plan agent though the account connected something (`Cause`): a saved "Key only" or "Plan
 * only" that leaves nothing, else a plan of its that stopped working. Undefined where neither is the cause.
 */
function causeOf(agent: HarnessId, credentials: Credentials): Cause | undefined {
	const narrowed = narrowingChoice(credentials.payWith, agent);
	if (narrowed === "key") return { payWith: narrowed };
	const stopped = planProviders(agent).find(provider => credentials.stopped?.includes(provider as PlanProvider));
	if (stopped) return { stopped: PLAN_NAMES[stopped as PlanProvider] };
	return narrowed ? { payWith: narrowed } : undefined;
}

/**
 * The machine profiles an agent does unattended work in, the one taken first when none is chosen first: the
 * agent's own default (`itemProfiles`) for a Quick item. A part of a Plan-first item, or a repair, takes first one
 * where the agent's commands are not in its own sandbox (Codex: Open), where its work and checks have the network;
 * Strict is its explicit choice.
 */
function unattendedProfiles(acp: AcpProfile, role: Role): SandboxProfileId[] {
	const profiles = itemProfiles(acp.id).filter(p => acp.profiles.includes(p));
	if (role !== "part" && role !== "repair") return profiles;
	return [...profiles.filter(p => !acp.sandboxedOn.includes(p)), ...profiles.filter(p => acp.sandboxedOn.includes(p))];
}

/**
 * Windlass, at any place: its own models run on the ChatGPT plan where it may pay there, a `provider/…` model on that
 * provider's key. No model named is the account's default (`windlassModels`), which anything that pays here pays for.
 */
function windlassPayer(credentials: Credentials, model: string | undefined): Refusal | null {
	const { chatgpt, chatgptOff, keys } = credentials;
	if (chatgpt === undefined) return null;
	const provider = windlassProvider(model);
	// A key pays for the default only where it gives Windlass a model (`windlassKeyModels`).
	const keyModels = credentials.keyModels ?? keys.length > 0;
	if (provider ? keys.includes(provider) : chatgpt || (!model && keyModels)) return null;
	const unpaid: Unpaid = {
		planMay: credentials.chatgptMay ?? true,
		keys: keys.length === 0 ? "none" : keyModels ? "models" : "others",
		keyAgents: credentials.keyAgents ?? [],
		signedIn: chatgpt || !!chatgptOff || !!credentials.chatgptStopped,
		machines: credentials.machines ?? true,
	};
	if (!provider && credentials.chatgptStopped) return { code: "plan_stopped", unpaid };
	if (!provider && chatgptOff) return { code: "chatgpt_plan_off", unpaid };
	if (!chatgpt && !chatgptOff && keys.length === 0) return { code: "windlass_not_connected", unpaid };
	return { code: "windlass_not_connected", detail: model, unpaid };
}

/** `WLP_PLAN_USERS` leaves this user out: the ChatGPT plan pays for no hosted turn of theirs. */
export const PLAN_OFF = "Your ChatGPT plan isn't enabled for hosted runs on this account.";

/**
 * What the account's keys can do instead, as a fix says it: a model of one of them where they give Windlass one;
 * where none does, an agent that takes them, else a key that gives Windlass models. Null without keys.
 */
function keyChoice({ keys, keyAgents }: Unpaid, on: OnPage): string | null {
	if (keys === "models") return "choose a model of one of your keys";
	if (keys === "none") return null;
	if (!keyAgents.length) return `add a key${on} that Windlass has models for`;
	return `run ${keyAgents.join(" or ")}, which ${keyAgents.length === 1 ? "takes" : "take"} your keys`;
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The ChatGPT plan stopped working: connect it again, or what the keys can do instead. */
const planStoppedFix = (unpaid: Unpaid, on: OnPage): Fix => {
	const choice = keyChoice(unpaid, on);
	return { text: choice ? `Reconnect it${on}, or ${choice}.` : reconnect(on), where: "connections" };
};

const planOffFix = (agent: string, unpaid: Unpaid, on: OnPage = ON_CONNECTIONS): Fix => {
	const choice = keyChoice(unpaid, on) ?? `add a key${on}`;
	return {
		text: unpaid.machines ? `Run ${agent} on your own machine, or ${choice}.` : `${sentence(choice)}.`,
		where: "connections",
	};
};

/**
 * The rule `windlass_not_connected` in words, the same wherever Windlass runs: a fix for a way to pay that exists
 * here. A Claude plan never pays for Windlass, so only the ChatGPT plan is offered, and only where it may pay.
 */
function windlassUnpaid(
	agent: string,
	model: string | undefined,
	unpaid: Unpaid,
	on: OnPage = ON_CONNECTIONS,
): { says: string; fix: Fix } {
	const { planMay, signedIn, machines } = unpaid;
	const choice = keyChoice(unpaid, on);
	// Where the plan may not pay here, a machine is offered only where the deployment has them, and on one the
	// ChatGPT sign-in is what pays: without it, connecting it is part of the fix.
	const machine = signedIn
		? `run ${agent} on your own machine`
		: `connect your ChatGPT plan and run ${agent} on your own machine`;
	const elsewhere = machines ? `, or ${machine}.` : ".";
	if (!model) {
		const text = planMay ? `Connect your ChatGPT plan or add a key${on}.` : `Add a key${on}${elsewhere}`;
		return { says: `Nothing connected can pay for ${agent}.`, fix: { text, where: "connections" } };
	}
	const text = windlassProvider(model)
		? `Add a key for its provider${on}, or choose another model.`
		: planMay
			? choice
				? `Connect your ChatGPT plan${on}, or ${choice}.`
				: `Connect your ChatGPT plan${on}, or add a key and choose one of its models.`
			: choice
				? `${sentence(choice)}${elsewhere}`
				: `Add a key${on} and choose one of its models${elsewhere}`;
	return { says: `Nothing connected can pay for ${model} with ${agent}.`, fix: { text, where: "connections" } };
}

/**
 * Why what the account connected cannot pay for Windlass with `model` (absent: the account's default), in the launch
 * check's one line; null when it can. A turn that finds the same says this (agent-session.ts). `onConnections`: the
 * same sentence as the Connections page says it, which does not send the person to the page they are on.
 * (Its caller is the Connections run line, on PR #126: keep it though nothing here passes it yet.)
 */
export function windlassRefusal(
	credentials: Credentials,
	model?: string,
	{ onConnections = false }: { onConnections?: boolean } = {},
): string | null {
	const found = windlassPayer(credentials, model);
	if (!found) return null;
	const agent = harnessName(DEFAULT_AGENT);
	const on: OnPage = onConnections ? "" : ON_CONNECTIONS;
	const unpaid = found.unpaid ?? UNPAID;
	const { says, fix } =
		found.code === "chatgpt_plan_off"
			? { says: PLAN_OFF, fix: planOffFix(agent, unpaid, on) }
			: found.code === "plan_stopped"
				? { says: planStopped(PLAN_NAMES.openai), fix: planStoppedFix(unpaid, on) }
				: windlassUnpaid(agent, found.detail, unpaid, on);
	return `${says} ${fix.text}`;
}

/**
 * Why Windlass cannot launch on `asked` (absent: `models`' default, this place's list), judged before the model is
 * chosen from the list: what pays first, so a model nothing here pays for is refused for that, not as one this place's
 * list leaves out. Null when it can, and where payment is not judged (null credentials).
 */
export function windlassLaunchRefusal(
	credentials: Credentials | null,
	models: ModelList,
	asked: unknown,
): string | null {
	if (!credentials) return null;
	return windlassRefusal(credentials, typeof asked === "string" && asked !== "" ? asked : models.defaultModel);
}

/**
 * Why Windlass's run cannot launch at its place, in words and code, as the launch refuses it (user.ts `makeSession`):
 * what pays first (`windlassLaunchRefusal`), then the model and the effort against the place's list (`chosenModel`,
 * `checkItemEffort`). Null where it launches. Filing a Plan-first item asks it of the planner's run, which its own
 * session meets only later (user.ts `internalPlanner`), so the filing refuses what that launch would.
 */
export function windlassLaunchProblem(
	credentials: Credentials | null,
	models: ModelList,
	run: { model: string | null; effort: string | null },
	setting?: string,
): { message: string; code: LaunchRefusalCode } | null {
	const unpaid = windlassLaunchRefusal(credentials, models, run.model);
	if (unpaid) return { message: unpaid, code: "harness_signed_out" };
	let model: string | undefined;
	try {
		model = chosenModel(models, run.model ?? undefined);
		if (run.effort !== null) checkItemEffort(models, model, run.effort, false);
		return null;
	} catch (error) {
		if (!(error instanceof ModelProblem)) throw error;
		// The effort may be another setting's (a planner's falls back to the build effort): say whose model refuses it.
		const effortless = models.models.find(candidate => candidate.id === model)?.efforts.length === 0;
		if (setting && error.code === "bad_effort" && effortless)
			return {
				message: `Your ${setting} model, ${model}, takes no reasoning effort. Leave the effort at its default.`,
				code: "bad_effort",
			};
		return { message: error.message, code: error.code };
	}
}

/** The codes `windlassLaunchProblem` refuses with: nothing pays for the run, or its place does not take its model or effort. */
const LAUNCH_REFUSALS = ["harness_signed_out", "bad_model", "bad_effort"] as const satisfies readonly (
	| "harness_signed_out"
	| ModelProblem["code"]
)[];
type LaunchRefusalCode = (typeof LAUNCH_REFUSALS)[number];

/**
 * Whether a launch was refused for a reason trying again cannot cure (one of `windlassLaunchProblem`'s codes, which the
 * session launch also refuses with): its owner must change something. Any other refusal in words (GitHub unreachable,
 * a machine away or outdated, a sandbox limit) may pass on its own.
 */
export function isLaunchRefusal(error: unknown): boolean {
	return isRefusal(error) && (LAUNCH_REFUSALS as readonly unknown[]).includes((error as { code?: unknown }).code);
}

/**
 * Whether the agent files screenshots with its report here: its record allows it on this profile and, for an agent
 * other than Windlass, the place has its screenshots image (the deployment's list, the runner's report).
 */
function screenshotsHere({ agent, place }: Ask, profile: SandboxProfileId): boolean {
	if (!reportsScreenshots(agent, profile)) return false;
	if (!machineHarness(agent)) return true;
	return place.kind === "hosted" ? !!place.agentScreenshots?.includes(agent) : machineScreenshots(place.machine, agent);
}

function notesFor(ask: Ask, profile: SandboxProfileId): Note[] {
	const { agent, role, place } = ask;
	const acp = machineHarness(agent);
	const caps = capabilitiesOf(agent);
	const name = harnessName(agent);
	const notes: Note[] = [];
	const sandboxed = place.kind === "machine" && !!acp?.sandboxedOn.includes(profile);
	if (unattended(role) && worksWithoutAsking(agent, profile))
		notes.push({
			code: "works_without_asking",
			message: `${name} runs every command and edit without asking you.`,
			...((role === "part" || role === "repair") && { confirm: true as const }),
		});
	if (unattended(role) && sandboxed)
		notes.push({ code: "leaving_sandbox_ends_step", message: `If ${name} asks to leave its sandbox, the step ends.` });
	if (sandboxed && caps.checks === "platform")
		notes.push({
			code: "checks_sandboxed",
			message: `The platform runs your repository's saved checks in a sandbox like ${name}'s: without network or environment variables, and with the home's caches read-only.`,
		});
	if (unattended(role) && !screenshotsHere(ask, profile))
		notes.push({ code: "no_screenshots", message: `${name} files no screenshots with its report.` });
	if (acp && caps.platformTools.includes("publish"))
		notes.push({ code: "publish_asks_every_time", message: `${name} asks you every time it wants to publish.` });
	if (caps.userServers === "none")
		notes.push({ code: "own_mcp_servers_not_passed", message: `Your own MCP servers are not passed to ${name}.` });
	const entry = place.kind === "machine" ? place.machine.harnesses?.find(h => h.id === agent) : undefined;
	if (entry?.signIn === "none") {
		// A saved "Key only" or "Plan only" that leaves nothing is named as the cause, as the turn will name it.
		const narrowed = acp?.planProviders.length ? narrowingChoice(ask.credentials.payWith, agent) : null;
		notes.push({
			code: "first_prompt_refused",
			message: narrowed
				? `${payWithCause(agent, narrowed)} Its first prompt will be refused. ${payWithChange(narrowed, ask.onConnections ? "" : ON_CONNECTIONS)}`
				: `Nothing can pay for ${name} ${placeWords(place)} yet, so its first prompt will be refused.`,
		});
	}
	return notes;
}

/** The plans and keys that can pay on Hosted (`hostedCredentials`), as `Credentials`. */
export const credentialsOf = (
	hosted: readonly HostedCredential[],
	payWith?: readonly PayWithChoice[],
): Credentials => ({
	keys: hosted.filter(c => !c.plan).map(c => c.provider),
	plans: hosted.flatMap(c => (c.plan && !c.stopped && isPlanProvider(c.provider) ? [c.provider] : [])),
	...(hosted.some(c => c.plan && c.stopped) && {
		stopped: hosted.flatMap(c => (c.plan && c.stopped && isPlanProvider(c.provider) ? [c.provider] : [])),
	}),
	...(payWith && { payWith }),
});

/**
 * What pays for Windlass at a place, as `Credentials`: the checked keys, and the ChatGPT sign-in where it may pay there
 * (`chatgptPays`: on Hosted only where plans are allowed). The launch check, the plan check and the web judge this.
 */
export function windlassCredentials(
	given: { credentials: readonly HostedCredential[]; chatgpt: ChatgptSignIn; payWith?: readonly PayWithChoice[] },
	onMachine: boolean,
	machinesOffered: boolean,
): Credentials {
	const chatgpt = chatgptPays(given.chatgpt, onMachine);
	const keys = credentialsOf(given.credentials).keys;
	// The other agents a connected key pays for, in the records' order (`keyProviders`).
	const keyAgents = Object.values(machineHarnesses)
		.filter(agent => keyProviders(agent.id).some(provider => keys.includes(provider)))
		.map(agent => harnessName(agent.id));
	return {
		keys,
		keyModels: windlassKeyModels(given.credentials).length > 0,
		keyAgents,
		chatgpt,
		// A stopped plan says so; one `WLP_PLAN_USERS` leaves out says that.
		chatgptOff: given.chatgpt.connected && !chatgpt && !(given.chatgpt.plansAllowed && given.chatgpt.stopped),
		chatgptStopped: given.chatgpt.connected && !chatgpt && given.chatgpt.plansAllowed && !!given.chatgpt.stopped,
		chatgptMay: chatgptPays({ connected: true, plansAllowed: given.chatgpt.plansAllowed }, onMachine),
		machines: machinesOffered,
	};
}

/** A refusal as one line: the rule, then what to do about it. */
export const refusalText = (refused: Extract<Availability, { ok: false }>) =>
	refused.fix ? `${refused.message} ${refused.fix.text}` : refused.message;

type Refusal = { code: Code; detail?: string; allowed?: string; unpaid?: Unpaid; cause?: Cause };

/** The first rule that refuses this agent, role, place and profile; null when none does. */
function refusal(ask: Ask, profile: SandboxProfileId): Refusal | null {
	const { agent, role, place, credentials, model } = ask;
	const acp = machineHarness(agent);
	const repo = ask.repo ?? unattended(role);

	if (!AGENT_ROLES[agent].includes(role)) {
		if (role === "quick") return { code: "agent_sessions_only" };
		return { code: role === "part" || role === "repair" ? "agent_quick_only" : "role_is_windlass_only" };
	}

	if (place.kind === "hosted") {
		const hosted = acp && hostedHarness(acp.id);
		if (hosted && !hosted.profiles.includes(profile))
			return { code: "agent_needs_isolation", allowed: isolationsOf(hosted.profiles) };
		const offered = place.profiles.find(p => p.id === profile);
		if (!offered) return { code: "profile_unknown" };
		if (!offered.available) return { code: "profile_unavailable", detail: offered.unavailableReason };
		// A hosted ACP agent is paid for through the deployment's model relay only (`hostedHarness`).
		if (acp && !offered.platformKeys) return { code: "no_relay" };
		if (acp && !hostedPays(acp.id, model, credentials))
			return { code: "nothing_pays", cause: causeOf(acp.id, credentials) };
		const payer = acp ? null : windlassPayer(credentials, model);
		if (payer) return payer;
		return repo && place.egress === "none" ? { code: "no_network_for_repo" } : null;
	}

	const machine = place.machine;
	if (machine.warnings.some(w => w.kind === "signing-disabled")) return { code: "runner_signing_disabled" };
	if (machine.warnings.some(w => w.kind === "outdated")) return { code: "runner_outdated" };
	if (machine.profiles.length === 0) return { code: "machine_not_connected" };
	const entry = acp ? machine.harnesses?.find(h => h.id === acp.id) : undefined;
	if (acp && !entry) return { code: "machine_lacks_agent" };
	if (acp) {
		const profiles = unattended(role) ? unattendedProfiles(acp, role) : acp.profiles;
		if (!profiles.includes(profile)) return { code: "agent_needs_isolation", allowed: isolationsOf(profiles) };
	}
	if (machine.allowedProfiles && !machine.allowedProfiles.some(id => id === profile))
		return { code: "profile_not_allowed" };
	const offered = machine.profiles.find(p => p.id === profile);
	if (!offered) return { code: "profile_unknown" };
	if (!offered.available) return { code: "profile_unavailable", detail: offered.unavailableReason };
	if (acp && entry) {
		// Where its commands run in its own sandbox, the runner must have checked the mode it starts in.
		const mode = itemModeOf(agent, profile);
		if (acp.sandboxedOn.includes(profile) && !(mode && entry.modes?.includes(mode)))
			return { code: "sandbox_check_missing" };
		if (unattended(role)) {
			// An agent a plan pays for is connected on Connections; the others sign in on the machine.
			if (entry.signIn === "none")
				return acp.planProviders.length
					? { code: "nothing_pays", cause: causeOf(acp.id, credentials) }
					: { code: "not_signed_in" };
			if (entry.signIn === "unknown") return { code: "sign_in_unknown" };
			if (itemSignInMethodProblem(acp, machine.name, entry.method))
				return {
					code: "sign_in_method",
					detail: signInWords(entry.method),
					allowed: anyOf((acp.itemSignIns ?? []).map(signInWords)),
				};
			if (machinePayerProblem(entry, model, entry.platformKeys ?? []))
				return { code: "model_not_payable", detail: model };
		}
	} else {
		const payer = windlassPayer(credentials, model);
		if (payer) return payer;
	}
	return repo && machine.egress === "none" ? { code: "no_network_for_repo" } : null;
}

function judge(ask: Ask, profile: SandboxProfileId): Availability {
	const found = refusal(ask, profile);
	if (!found) return { ok: true, profile, notes: notesFor(ask, profile) };
	const words: Words = {
		agent: harnessName(ask.agent),
		id: ask.agent,
		place: placeWords(ask.place),
		hosted: ask.place.kind === "hosted",
		isolation: isolationName(profile),
		profile,
		role: ask.role,
		detail: found.detail,
		allowed: found.allowed,
		unpaid: found.unpaid,
		cause: found.cause,
		on: ask.onConnections ? "" : ON_CONNECTIONS,
	};
	const rule = RULES[found.code];
	const fix = rule.fix?.(words);
	return { ok: false, code: found.code, message: rule.says(words), ...(fix && { fix }) };
}

/** The profiles the place lists, the one for unattended work first (`unattendedProfiles`: Codex's is Strict for a Quick item, Open for a part). */
function candidates(ask: Omit<Ask, "profile">): SandboxProfileId[] {
	const listed = (ask.place.kind === "hosted" ? ask.place.profiles : ask.place.machine.profiles).map(p => p.id);
	const acp = machineHarness(ask.agent);
	const first = acp && unattended(ask.role) && ask.place.kind === "machine" ? unattendedProfiles(acp, ask.role) : [];
	return [...first.filter(id => listed.includes(id)), ...listed.filter(id => !first.includes(id))];
}

/** The rules about one isolation; another isolation of the place may pass them. */
const ABOUT_THE_PROFILE: readonly Code[] = [
	"agent_needs_isolation",
	"sandbox_check_missing",
	"profile_not_allowed",
	"profile_unavailable",
	"profile_unknown",
	"no_relay",
];

/** Every profile of the place this agent can do this work in, its default first. */
export function availableProfiles(ask: Omit<Ask, "profile">): SandboxProfileId[] {
	return candidates(ask).filter(profile => judge(ask, profile).ok);
}

/**
 * Whether the agent can do this work at this place. With a profile: in that one. Without: in the first it can
 * (the result names it), else why not.
 */
export function availability(ask: Ask): Availability {
	if (ask.profile) return judge(ask, ask.profile);
	const tried = candidates(ask).map(profile => judge(ask, profile));
	return (
		tried.find(result => result.ok) ??
		// A reason that holds whatever the isolation says more than one about an isolation that was not asked for.
		tried.find(result => !result.ok && !ABOUT_THE_PROFILE.includes(result.code)) ??
		// "It needs Open" says nothing when Open is what failed: prefer the reason of a profile the agent could use.
		tried.find(result => !result.ok && result.code !== "agent_needs_isolation") ??
		tried[0] ??
		judge(ask, ask.place.kind === "hosted" ? "e2b-open" : "docker-hardened")
	);
}
