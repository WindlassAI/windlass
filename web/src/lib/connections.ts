/**
 * What pays for each agent and where (screens/Connections.tsx, the run line, the composer, the first-run setup), and
 * the Connections page's rows: each plan and key the account connected and the agents it serves. Hosted follows the
 * turn's start (`hostedPaidBy`: the server's `planPays`, `payWithFor` and `hostedPayer`); a machine follows its runner's report:
 * an agent a plan can pay for with no login of its own there (`paysWith`) pays as hosted, Pay with deciding. Pure: no
 * React, no client.
 */
import {
	type HarnessId,
	type MachineSummary,
	type ModelPlanStatus,
	type ModelPlans,
	type ModelProvider,
	type ModelProviderStatus,
	type PayWithChoice,
	PLAN_NAMES,
	type PlanProvider,
} from "@contract";
import {
	type HostedCredential,
	hostedPayer,
	hostedProviders,
	keyProviders,
	machineHarness,
	planProviders,
	selectedKey,
	usesAccountModels,
} from "../../../server/src/sandbox/harnesses.js";
import { PAY_WITH_HARNESSES, payWithFor, planPays } from "../../../server/src/pay-with.js";
import type { Connections } from "../../../server/src/sandbox/connected-default.js";
import type { ReportedHarness } from "./acp";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "./acp";
import { clockTime } from "./format";
import { SOURCE_NAMES } from "./models";

/** What the page reads once and every cell is decided from. */
export interface ConnectionInputs {
	keys: readonly ModelProviderStatus[];
	plans: ModelPlans;
	/** Whether the ChatGPT sign-in is connected: Windlass's own models run on it. */
	chatgpt: boolean;
	/** Whether this account may connect the ChatGPT sign-in (not the demo user). */
	canConnectChatgpt: boolean;
	/** The saved Pay with choices: a hosted cell shows what they make pay, not the default. */
	payWith?: readonly PayWithChoice[];
	/** Who the ChatGPT sign-in is, where its status says. */
	chatgptAccount?: string | null;
}

/**
 * How a cell stands: paid by a plan, a key, or the machine's own sign-in; "bad" a saved key whose check failed;
 * "none" nothing connected; "absent" the agent is not on that machine; "unknown" its runner could not check.
 */
export type CellState = "plan" | "key" | "machine" | "bad" | "none" | "absent" | "unknown";

/** Where a machine cell's one action leads: the Machines page, to set the agent up or sign it in there. */
export type CellAction = { kind: "machines" };

export interface ConnectionCell {
	/** The cell's element id, which a link names as the page's fragment (`cellId`). */
	id: string;
	state: CellState;
	label: string;
	detail: string | null;
	action: CellAction | null;
	/** What the relays last saw of the plan that pays here, where it is not simply usable (`planBadge`). */
	badge?: CellBadge;
	/**
	 * A machine's agent that can keep a login of its own there (`ownMachineLogin`): "offered" while the account's plan
	 * or key pays, "kept" while that login does. The cell offers the other way, on the machine `machineId`.
	 */
	ownLogin?: { state: "offered" | "kept"; machineId: string };
	/** A machine's agent that pays there as it does on Hosted: Windlass, and an agent with no login of its own there. */
	followsHosted?: true;
}

/** A plan's health in a few words: at its limit (until when), or refused twice and to be connected again. */
export interface CellBadge {
	tone: "warn" | "bad";
	text: string;
}

/** The badge a plan's cell shows: none while it is usable, or once a limit's time has passed. */
export function planBadge(plan: ModelPlanStatus | undefined, now: number): CellBadge | null {
	if (!plan) return null;
	if (plan.health === "invalid") return { tone: "bad", text: "Stopped working" };
	if (plan.health !== "limited" || plan.limitedUntil === null || plan.limitedUntil <= now) return null;
	const at = clockTime(plan.limitedUntil, now);
	return { tone: "warn", text: plan.resetKnown ? `Limited until ${at}` : `Limited · trying again at ${at}` };
}

/** A plan cell with its badge, where the plan is not simply usable. */
function withHealth(cell: ConnectionCell, plan: ModelPlanStatus | undefined, now: number): ConnectionCell {
	const badge = planBadge(plan, now);
	return badge ? { ...cell, badge } : cell;
}

/** Where an agent runs: Hosted, or a paired machine by its id. */
export type ConnectionPlace = "hosted" | string;

/**
 * The id of an agent at a place: a machine's agent row on Connections (`/connections#claude-<machine>`), or, for
 * Hosted, what a disabled agent in the composer links to (`/connections#claude-hosted`), which the page shows as the
 * plan or key row that pays or would pay for it (`credentialRowFor`).
 */
export const cellId = (harness: HarnessId, place: ConnectionPlace) => `${harness}-${place}`;

/** The connected plans hosted turns can pay with, where the account may use plans. */
export function planCredentials(plans: ModelPlans): HostedCredential[] {
	if (!plans.allowed) return [];
	return plans.plans
		.filter(plan => plan.ok)
		.map(plan => ({ provider: plan.provider, plan: true as const, checkedAt: plan.checkedAt, models: plan.models }));
}

/** What hosted turns can pay with, as the server's `hostedCredentials` counts them: checked keys, and plans where allowed. */
export function hostedCredentialsFrom(inputs: ConnectionInputs): HostedCredential[] {
	return [...inputs.keys.filter(key => key.ok), ...planCredentials(inputs.plans)];
}

/**
 * Whether the account's plan of `provider` pays for `harness`: for an agent on the account's models (Windlass), the
 * ChatGPT sign-in, which its plan models run on whether or not plans are on; for a plan agent, a connected plan where
 * plans are on (`planCredentials`).
 */
function planPaysFor(harness: HarnessId, provider: PlanProvider, inputs: ConnectionInputs): boolean {
	if (!planProviders(harness).includes(provider)) return false;
	if (usesAccountModels(harness)) return inputs.chatgpt;
	return planCredentials(inputs.plans).some(plan => plan.provider === provider);
}

/** Whether the account may connect a plan `harness` runs on: the ChatGPT sign-in, or a plan where plans are on. */
const mayConnectPlan = (harness: HarnessId, inputs: ConnectionInputs) =>
	usesAccountModels(harness) ? inputs.canConnectChatgpt : inputs.plans.allowed;

/** What pays for a hosted turn: a plan (with the key that pays once it is limited, where Pay with lets it), or a key. */
export interface HostedPayer {
	provider: ModelProvider;
	plan?: true;
	backup?: ModelProvider;
}

/**
 * What pays for a hosted item turn of `harness` on `model`, as its start decides: a model a plan can pay for
 * (`planPays`) follows the saved Pay with choice (`payWithFor`) between the plan and the key `hostedPayer` picks;
 * any other model (Windlass's `anthropic/…`, OpenCode's) only its key. Null where nothing connected pays.
 */
export function hostedPaidBy(
	harness: HarnessId,
	model: string | undefined,
	inputs: ConnectionInputs,
): HostedPayer | null {
	const keys = inputs.keys.filter(one => one.ok);
	// An agent with no ACP profile (Windlass) takes the key its model names.
	const profile = machineHarness(harness);
	const keyed = selectedKey(harness, model, hostedProviders(harness, keys));
	const key = profile ? hostedPayer(profile.id, model, keys) : keyed ? { provider: keyed } : null;
	if (!planPays(harness, model)) return key;
	const plan = planProviders(harness).find(provider => planPaysFor(harness, provider, inputs));
	const rule = payWithFor(inputs.payWith ?? [], harness, "item", key !== null);
	if (plan && rule.payWith !== "key")
		return { provider: plan, plan: true, ...(rule.payWith === "plan-then-key" && key && { backup: key.provider }) };
	return rule.payWith === "plan" ? null : key;
}

/**
 * What the account connected, as the server's default agent and place read it (`connectedDefault`): what pays on
 * Hosted, the ChatGPT sign-in with whether this user may pay with plans there, and the machines.
 */
export function connectionsOf(inputs: ConnectionInputs, machines: readonly MachineSummary[]): Connections {
	return {
		credentials: hostedCredentialsFrom(inputs),
		chatgpt: { connected: inputs.chatgpt, plansAllowed: inputs.plans.allowed },
		machines,
	};
}

/** A payer in the words a run line uses: "Claude plan · key as backup", "Anthropic key". */
export function payerName(payer: HostedPayer): string {
	if (!payer.plan) return `${SOURCE_NAMES[payer.provider]} key`;
	const name = PLAN_NAMES[payer.provider as PlanProvider];
	return payer.backup ? `${name} · key as backup` : name;
}

const keyNames = (providers: readonly ModelProvider[]) => providers.map(provider => SOURCE_NAMES[provider]).join(", ");

/** An agent on Hosted: the plan or key that pays for its default model (`hostedPaidBy`), or that nothing does. */
export function hostedCell(harness: HarnessId, inputs: ConnectionInputs, now = Date.now()): ConnectionCell {
	const id = cellId(harness, "hosted");
	const ownKeys = keyProviders(harness).filter(provider => inputs.keys.some(key => key.provider === provider));
	const okKeys = inputs.keys.filter(key => key.ok && ownKeys.includes(key.provider));
	// The agent on the account's models runs any of them: its plan's (the ChatGPT sign-in), or any key's.
	const signIn = planProviders(harness).find(provider => planPaysFor(harness, provider, inputs));
	const payer: HostedPayer | null = usesAccountModels(harness)
		? signIn
			? { provider: signIn, plan: true }
			: null
		: hostedPaidBy(harness, undefined, inputs);
	if (payer?.plan) {
		const plan = inputs.plans.plans.find(one => one.provider === payer.provider);
		const detail = usesAccountModels(harness)
			? okKeys.length
				? `Keys too: ${keyNames(okKeys.map(key => key.provider))}`
				: null
			: payer.backup
				? `Key …${okKeys.find(key => key.provider === payer.backup)?.last4 ?? ""} as backup`
				: (plan?.account ?? null);
		return withHealth(
			{ id, state: "plan", label: PLAN_NAMES[payer.provider as PlanProvider], detail, action: null },
			plan,
			now,
		);
	}
	if (payer) {
		const key = okKeys.find(one => one.provider === payer.provider);
		return { id, state: "key", label: payerName(payer), detail: key ? `…${key.last4}` : null, action: null };
	}
	if (usesAccountModels(harness) && okKeys.length)
		return { id, state: "key", label: "Your keys", detail: keyNames(okKeys.map(key => key.provider)), action: null };
	const failed = inputs.keys.find(key => !key.ok && ownKeys.includes(key.provider));
	if (failed)
		return {
			id,
			state: "bad",
			label: "Key check failed",
			detail: `${SOURCE_NAMES[failed.provider]} …${failed.last4}`,
			action: null,
		};
	return { id, state: "none", label: "Not connected", detail: null, action: null };
}

/** How a machine's agent signs in there, in a few words. */
function machineMethodWords(entry: ReportedHarness): string | null {
	if (entry.machineMethod === "chatgpt") return "ChatGPT";
	if (entry.machineMethod === "api-key") return "its own API key";
	if (entry.machineProviders?.length) return entry.machineProviders.join(", ");
	return entry.id === "claude" ? "Claude account" : null;
}

/** An agent on a machine, from its runner's report: its own sign-in, the owner's key, or what to do there. */
export function machineCell(harness: HarnessId, machine: MachineSummary, hosted: ConnectionCell): ConnectionCell {
	const id = cellId(harness, machine.machineId);
	// Windlass on a machine runs on the same models as hosted: the ChatGPT sign-in or the account's keys.
	// A cell that follows Hosted leaves its connect to the Hosted cell beside it: one action per agent.
	if (usesAccountModels(harness)) return { ...hosted, id, detail: "Same as Hosted", action: null, followsHosted: true };
	const entry = machine.harnesses?.find(one => one.id === harness);
	if (!entry) return { id, state: "absent", label: "Not on this machine", detail: null, action: { kind: "machines" } };
	const ownLogin = machineHarness(harness)?.ownMachineLogin === true;
	// No login of its own there: Pay with decides as hosted (agent-session.ts `machinePaysWith`). A login kept on the
	// machine wins for that machine.
	if (entry.paysWith)
		return {
			...hosted,
			id,
			detail: hosted.state === "none" ? null : "Same as Hosted",
			action: null,
			followsHosted: true as const,
			...(ownLogin && { ownLogin: { state: "offered" as const, machineId: machine.machineId } }),
		};
	if (ownLogin && entry.signIn === "token")
		return {
			id,
			state: "machine",
			label: "This machine's own login",
			detail: "Stays on this machine",
			action: null,
			ownLogin: { state: "kept", machineId: machine.machineId },
		};
	// Quiet: the agent is there, unused. The page asks for the sign-in only where that agent is the one that runs.
	if (entry.signIn === "none") return { id, state: "none", label: "Not signed in", detail: null, action: null };
	if (entry.signIn === "unknown")
		return {
			id,
			state: "unknown",
			label: "Couldn't check",
			detail: entry.signInReason ?? null,
			action: { kind: "machines" },
		};
	if (entry.platformKeys?.length && !entry.machineSignIns?.length)
		return { id, state: "key", label: "Your key", detail: keyNames(entry.platformKeys), action: null };
	return { id, state: "machine", label: "Own sign-in", detail: machineMethodWords(entry), action: null };
}

/**
 * What pays for `harness` at `place`, in the words Connections uses for it. The run line, a plan's parts and the
 * composer say this, never a payer saved on an item: the turn's start decides as this cell does (pay-with.ts, or a
 * login kept on the machine). `paying`: something does pay; else `words` say why nothing can. Null where the agent
 * is not on that machine.
 */
export function paidByWords(
	harness: HarnessId,
	place: "hosted" | MachineSummary,
	inputs: ConnectionInputs,
	now = Date.now(),
): { words: string; paying: boolean } | null {
	const hosted = hostedCell(harness, inputs, now);
	const cell = place === "hosted" ? hosted : machineCell(harness, place, hosted);
	// A machine's cell that pays as Hosted says "Same as Hosted" where Hosted names its backup key.
	const detail = cell.detail === "Same as Hosted" ? hosted.detail : cell.detail;
	switch (cell.state) {
		case "plan":
			return { words: detail?.startsWith("Key ") ? `${cell.label} · key as backup` : cell.label, paying: true };
		case "key":
			return {
				words: cell.label === "Your key" || cell.label === "Your keys" ? cell.label.toLowerCase() : cell.label,
				paying: true,
			};
		case "machine":
			return {
				words: cell.ownLogin?.state === "kept" ? "this machine's own login" : "its own sign-in there",
				paying: true,
			};
		case "bad":
			return { words: "its key failed its check", paying: false };
		case "none":
			return { words: "nothing connected pays for it", paying: false };
		case "unknown":
			return { words: "its sign-in there is not checked", paying: false };
		default:
			return null;
	}
}

/** Whether any agent can run anywhere yet: a plan, a checked key, the ChatGPT sign-in, or a machine's signed-in agent. */
export function anyAgentConnected(inputs: ConnectionInputs, machines: readonly MachineSummary[]): boolean {
	return (
		inputs.chatgpt ||
		hostedCredentialsFrom(inputs).length > 0 ||
		machines.some(machine => machine.harnesses?.some(entry => entry.signIn === "token"))
	);
}

// ---- the Connections page: what the account connected, and what each connection is used for ------------------------

/** A plan or key row on Connections, by its element id: `plan-openai`, `key-anthropic`. */
export type CredentialRowId = `plan-${PlanProvider}` | `key-${ModelProvider}`;

/** The row of what pays. */
const rowOf = (payer: HostedPayer): CredentialRowId =>
	payer.plan ? `plan-${payer.provider as PlanProvider}` : `key-${payer.provider}`;

/** One plan or key on Connections and what it is used for, all derived from the harness records. */
export interface CredentialRow {
	id: CredentialRowId;
	kind: "plan" | "key";
	provider: ModelProvider;
	/** "on": connected and usable; "bad": a saved key whose check failed; "off": not connected. */
	state: "on" | "bad" | "off";
	/** The agent that runs work on it now: only the connection behind the run line (`runPayer`). */
	usedBy: HarnessId | null;
	/** The agents it can pay for, in display order. Empty while it is off. */
	runs: HarnessId[];
	/** How many models it offers, where its check read them. */
	models: number | null;
}

const PLAN_ORDER: readonly PlanProvider[] = ["openai", "anthropic"];
const KEY_ORDER: readonly ModelProvider[] = ["openai", "anthropic", "google", "openrouter"];

/**
 * The plans and keys on Connections, connected ones first: the ChatGPT plan (where the account may connect it), the
 * Claude plan (where plans are on), and a key per provider. Each connected row names what it can run; `using`, the
 * row behind the run line, names the agent that runs on it.
 */
export function credentialRows(
	inputs: ConnectionInputs,
	using: { agent: HarnessId; row: CredentialRowId } | null = null,
): CredentialRow[] {
	const rows: CredentialRow[] = [];
	const usedBy = (id: CredentialRowId, runs: HarnessId[]) =>
		using?.row === id && runs.includes(using.agent) ? using.agent : null;
	for (const provider of PLAN_ORDER) {
		const chatgpt = provider === "openai";
		if (chatgpt ? !inputs.canConnectChatgpt : !inputs.plans.allowed) continue;
		const plan = inputs.plans.plans.find(one => one.provider === provider && one.ok);
		const on = chatgpt ? inputs.chatgpt : plan !== undefined;
		const runs = on ? HARNESS_DISPLAY_ORDER.filter(harness => planPaysFor(harness, provider, inputs)) : [];
		const id = `plan-${provider}` as const;
		rows.push({
			id,
			kind: "plan",
			provider,
			state: on ? "on" : "off",
			usedBy: usedBy(id, runs),
			runs,
			models: on && plan?.models?.length ? plan.models.length : null,
		});
	}
	for (const provider of KEY_ORDER) {
		const key = inputs.keys.find(one => one.provider === provider);
		const runs = key?.ok ? HARNESS_DISPLAY_ORDER.filter(harness => keyProviders(harness).includes(provider)) : [];
		const id = `key-${provider}` as const;
		rows.push({
			id,
			kind: "key",
			provider,
			state: key ? (key.ok ? "on" : "bad") : "off",
			usedBy: usedBy(id, runs),
			runs,
			models: key?.ok && key.models?.length ? key.models.length : null,
		});
	}
	// Connected first, a failed key next, then what could be connected; the order within each stays.
	const rank = { on: 0, bad: 1, off: 2 } as const;
	return rows
		.map((row, index) => ({ row, index }))
		.sort((a, b) => rank[a.row.state] - rank[b.row.state] || a.index - b.index)
		.map(({ row }) => row);
}

const agentNames = (agents: readonly HarnessId[]) => agents.map(harness => HARNESS_NAMES[harness]).join(", ");

/**
 * What a connected row says it is for: "Used by Windlass · 2 models" and quietly "Also runs Codex" on the row behind
 * the run line; "Runs Claude Code, OpenCode" on any other, which claims no use.
 */
export function usedByWords(row: CredentialRow): { used: string; also: string | null } | null {
	if (row.state !== "on" || !row.runs.length) return null;
	const models = row.models === null ? "" : ` · ${row.models === 1 ? "1 model" : `${row.models} models`}`;
	if (!row.usedBy) return { used: `Runs ${agentNames(row.runs)}${models}`, also: null };
	const others = row.runs.filter(harness => harness !== row.usedBy);
	return {
		used: `Used by ${HARNESS_NAMES[row.usedBy]}${models}`,
		also: others.length ? `Also runs ${agentNames(others)}` : null,
	};
}

/**
 * The plan or key row an agent's Hosted link (`/connections#codex-hosted`) lands on: the one that pays for it now,
 * else a failed key it would use, else the one to connect for it: its plan where the account may connect one, else
 * its first key.
 */
export function credentialRowFor(harness: HarnessId, inputs: ConnectionInputs): CredentialRowId {
	const payer = hostedPaidBy(harness, undefined, inputs);
	if (payer) return rowOf(payer);
	const [key] = hostedProviders(
		harness,
		inputs.keys.filter(one => one.ok),
	);
	if (key) return `key-${key}`;
	const failed = inputs.keys.find(one => !one.ok && keyProviders(harness).includes(one.provider));
	if (failed) return `key-${failed.provider}`;
	const plan = mayConnectPlan(harness, inputs) ? planProviders(harness)[0] : undefined;
	return plan ? `plan-${plan}` : `key-${keyProviders(harness)[0] ?? "openai"}`;
}

/**
 * The element a fragment names on Connections: an agent's Hosted anchor resolves to its plan or key row, and a plan's
 * limit card (`#pay-claude`) to the plan's own row where the page shows no card for it (`limits`).
 */
export function connectionsTarget(
	fragment: string,
	inputs: ConnectionInputs,
	limits: readonly LimitRow[] = [],
): string {
	const harness = HARNESS_DISPLAY_ORDER.find(one => fragment === cellId(one, "hosted"));
	if (harness) return credentialRowFor(harness, inputs);
	const lone = limits.find(row => !row.choosable && fragment === `pay-${row.harness}`);
	return lone ? `plan-${lone.provider}` : fragment;
}

/** What pays for a run, in words, and the row behind it where that is one of the account's plans or keys. */
export interface RunPayer {
	paid: { words: string; paying: boolean } | null;
	row: CredentialRowId | null;
}

/**
 * What pays for the run with nothing chosen, as its turn's start decides: on Hosted, or on a machine where the agent
 * pays as Hosted (`followsHosted`), `hostedPaidBy` for its model; on a machine, its sign-in there (`paidByWords`).
 * `place` null: any of the account's machines, where it depends on the machine.
 */
export function runPayer(
	agent: HarnessId,
	model: string | null,
	place: "hosted" | MachineSummary | null,
	inputs: ConnectionInputs,
): RunPayer {
	if (place === null) return { paid: null, row: null };
	const hosted = hostedCell(agent, inputs);
	if (place !== "hosted" && !machineCell(agent, place, hosted).followsHosted)
		return { paid: paidByWords(agent, place, inputs), row: null };
	const payer = hostedPaidBy(agent, model ?? undefined, inputs);
	if (payer) return { paid: { words: payerName(payer), paying: true }, row: rowOf(payer) };
	const words = hosted.state === "bad" ? "its key failed its check" : "nothing connected pays for it";
	return { paid: { words, paying: false }, row: null };
}

/**
 * The line saying what runs work with nothing chosen: "Windlass on GPT-6.2 Sol, paid by your ChatGPT plan." `model`
 * is the model's display name, `place` the machine's where it is not Hosted, `paid` what pays (`runPayer`).
 */
export function runLine(
	run: { agent: HarnessId; model: string; place: string | null },
	paid: RunPayer["paid"],
): string {
	const where = run.place ? `, on ${run.place}` : "";
	let said = "";
	if (paid?.paying) said = `, paid by ${/^(your|this|its) /.test(paid.words) ? paid.words : `your ${paid.words}`}`;
	else if (paid) said = `. Right now ${paid.words}`;
	return `${HARNESS_NAMES[run.agent]} on ${run.model}${where}${said}.`;
}

/** A plan's limit on Connections: one provider's plan, the key beside it, and the Pay with choice that governs it. */
export interface LimitRow {
	provider: PlanProvider;
	/** The plan agent whose stored Pay with choice this is (server/src/pay-with.ts keys it by agent). */
	harness: HarnessId;
	/** The agents that run on this plan with no choice of their own (`payWithFor` decides for them). */
	fixed: HarnessId[];
	plan: ModelPlanStatus | null;
	key: ModelProviderStatus | null;
	/** Whether there is anything to choose: a plan and a key, or a choice saved earlier that is not the default. */
	choosable: boolean;
}

/**
 * A row per connected plan, in plan order, with the Pay with choice of the agent it pays for. The page shows a card
 * only for a choosable one; a lone plan's own row says what its limit does.
 */
export function limitRows(inputs: ConnectionInputs, choices: readonly PayWithChoice[]): LimitRow[] {
	return PLAN_ORDER.flatMap(provider => {
		const harness = PAY_WITH_HARNESSES.find(one => planProviders(one).includes(provider));
		const fixed = HARNESS_DISPLAY_ORDER.filter(
			one => !PAY_WITH_HARNESSES.includes(one) && planPaysFor(one, provider, inputs),
		);
		const connected = (harness !== undefined && planPaysFor(harness, provider, inputs)) || fixed.length > 0;
		if (!harness || !connected) return [];
		const plan = inputs.plans.plans.find(one => one.provider === provider) ?? null;
		const key = inputs.keys.find(one => one.ok && one.provider === provider) ?? null;
		const choice = choices.find(one => one.harness === harness);
		const changed = choice !== undefined && (choice.payWith !== "plan-then-key" || choice.whenLimited !== null);
		return [{ provider, harness, fixed, plan, key, choosable: (key !== null && inputs.plans.allowed) || changed }];
	});
}
