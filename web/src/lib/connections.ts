/**
 * What pays for each agent and where (screens/Connections.tsx, the run line, the composer, the first-run setup), and
 * the Connections page's rows: each plan and key the account connected and the agents it serves. Hosted follows the
 * turn resolver as it is (`hostedPayer`: a connected plan first, then a key); a machine follows its runner's report:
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
	connectedDefault,
	type HostedCredential,
	hostedPayer,
	hostedProviders,
	keyProviders,
	machineHarness,
	planProviders,
	WINDLASS_KEY_PROVIDERS,
	windlassProvider,
} from "../../../server/src/sandbox/harnesses.js";
import { PAY_WITH_HARNESSES, payWithFor } from "../../../server/src/pay-with.js";
import type { Credentials } from "../../../server/src/sandbox/availability.js";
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
}

/**
 * How a cell stands: paid by a plan, a key, or the machine's own sign-in; "bad" a saved key whose check failed;
 * "none" nothing connected; "absent" the agent is not on that machine; "unknown" its runner could not check.
 */
export type CellState = "plan" | "key" | "machine" | "bad" | "none" | "absent" | "unknown";

/** Where a cell's one action leads: a plan's connect command, a key's entry, or the Machines page. */
export type CellAction =
	| { kind: "plan"; provider: PlanProvider; reconnect?: true }
	| { kind: "key"; provider: ModelProvider }
	| { kind: "machines" };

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

/** A plan cell's badge and, for a plan that stopped working, its reconnect. */
function withHealth(cell: ConnectionCell, plan: ModelPlanStatus | undefined, now: number): ConnectionCell {
	const badge = planBadge(plan, now);
	if (!badge || !plan) return cell;
	return {
		...cell,
		badge,
		...(plan.health === "invalid" && { action: { kind: "plan", provider: plan.provider, reconnect: true } }),
	};
}

/** A place in the grid: Hosted, or a paired machine by its id. */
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
 * What pays for Windlass as the server judges it at launch (availability.ts): the checked keys and whether the
 * ChatGPT plan is connected. Null for the demo, which calls no model and connects nothing.
 */
export function windlassCredentials(inputs: ConnectionInputs): Credentials | null {
	if (!inputs.canConnectChatgpt) return null;
	return { keys: inputs.keys.filter(key => key.ok).map(key => key.provider), chatgpt: inputs.chatgpt };
}

const planProvidersOf = (harness: HarnessId): readonly PlanProvider[] => machineHarness(harness)?.planProviders ?? [];

/** The connect a hosted agent needs: its plan where the account may connect one, else its first key. */
export function connectAction(harness: HarnessId, inputs: ConnectionInputs): CellAction {
	if (harness === "windlass")
		return inputs.canConnectChatgpt ? { kind: "plan", provider: "openai" } : { kind: "key", provider: "openai" };
	const plan = inputs.plans.allowed ? planProvidersOf(harness)[0] : undefined;
	if (plan) return { kind: "plan", provider: plan };
	return { kind: "key", provider: keyProviders(harness)[0] ?? "openai" };
}

const keyNames = (providers: readonly ModelProvider[]) => providers.map(provider => SOURCE_NAMES[provider]).join(", ");

/** An agent on Hosted: the plan or key `hostedPayer` would pick for its default model, or what to connect. */
export function hostedCell(harness: HarnessId, inputs: ConnectionInputs, now = Date.now()): ConnectionCell {
	const id = cellId(harness, "hosted");
	const ownKeys = (harness === "windlass" ? WINDLASS_KEY_PROVIDERS : keyProviders(harness)).filter(provider =>
		inputs.keys.some(key => key.provider === provider),
	);
	const okKeys = inputs.keys.filter(key => key.ok && ownKeys.includes(key.provider));
	if (harness === "windlass") {
		if (inputs.chatgpt)
			return withHealth(
				{
					id,
					state: "plan",
					label: PLAN_NAMES.openai,
					detail: okKeys.length ? `Keys too: ${keyNames(okKeys.map(key => key.provider))}` : null,
					action: null,
				},
				inputs.plans.plans.find(one => one.provider === "openai"),
				now,
			);
		if (okKeys.length)
			return { id, state: "key", label: "Your keys", detail: keyNames(okKeys.map(key => key.provider)), action: null };
	} else {
		// What the saved Pay with choice lets pay an item's turn: "Key only" never uses the plan, "Plan only" never the key.
		const rule = payWithFor(inputs.payWith ?? [], harness, "item", okKeys.length > 0);
		const usable = hostedCredentialsFrom(inputs).filter(one =>
			rule.payWith === "key" ? !one.plan : rule.payWith === "plan" ? one.plan : true,
		);
		const payer = hostedPayer(harness, undefined, usable);
		if (payer?.plan) {
			const plan = inputs.plans.plans.find(one => one.provider === payer.provider);
			const backup = rule.payWith === "plan-then-key" ? okKeys[0] : undefined;
			return withHealth(
				{
					id,
					state: "plan",
					label: PLAN_NAMES[payer.provider as PlanProvider],
					detail: backup ? `Key …${backup.last4} as backup` : (plan?.account ?? null),
					action: null,
				},
				plan,
				now,
			);
		}
		if (payer) {
			const key = okKeys.find(one => one.provider === payer.provider);
			return {
				id,
				state: "key",
				label: `${SOURCE_NAMES[payer.provider]} key`,
				detail: key ? `…${key.last4}` : null,
				action: null,
			};
		}
	}
	const failed = inputs.keys.find(key => !key.ok && ownKeys.includes(key.provider));
	if (failed)
		return {
			id,
			state: "bad",
			label: "Key check failed",
			detail: `${SOURCE_NAMES[failed.provider]} …${failed.last4}`,
			action: { kind: "key", provider: failed.provider },
		};
	return { id, state: "none", label: "Not connected", detail: null, action: connectAction(harness, inputs) };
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
	if (harness === "windlass") return { ...hosted, id, detail: "Same as Hosted", action: null, followsHosted: true };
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
	if (entry.signIn === "none")
		return { id, state: "none", label: "Sign in needed", detail: null, action: { kind: "machines" } };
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

/** One plan or key on Connections and what it is used for, all derived from the harness records. */
export interface CredentialRow {
	id: CredentialRowId;
	kind: "plan" | "key";
	provider: ModelProvider;
	/** "on": connected and usable; "bad": a saved key whose check failed; "off": not connected. */
	state: "on" | "bad" | "off";
	/** The agent that runs on it with nothing chosen (`connectedDefault` of this connection alone). Null while it is off. */
	usedBy: HarnessId | null;
	/** The other agents it could pay for, in display order. */
	alsoRuns: HarnessId[];
	/** How many models it offers, where its check read them. */
	models: number | null;
}

const PLAN_ORDER: readonly PlanProvider[] = ["openai", "anthropic"];
const KEY_ORDER: readonly ModelProvider[] = ["openai", "anthropic", "google", "openrouter"];

/** The agents one connection pays for: the one `connectedDefault` picks first, then the rest in display order. */
function agentsOf(
	credentials: readonly HostedCredential[],
	chatgpt: boolean,
): { usedBy: HarnessId; alsoRuns: HarnessId[] } {
	const usedBy = connectedDefault(credentials, chatgpt, []).harness;
	const alsoRuns = HARNESS_DISPLAY_ORDER.filter(
		harness => harness !== usedBy && hostedProviders(harness, credentials).length > 0,
	);
	return { usedBy, alsoRuns };
}

/**
 * The plans and keys on Connections, connected ones first: the ChatGPT plan (where the account may connect it), the
 * Claude plan (where plans are on), and a key per provider. Each connected row names what it is used for.
 */
export function credentialRows(inputs: ConnectionInputs): CredentialRow[] {
	const rows: CredentialRow[] = [];
	for (const provider of PLAN_ORDER) {
		const chatgpt = provider === "openai";
		if (chatgpt ? !inputs.canConnectChatgpt : !inputs.plans.allowed) continue;
		const plan = inputs.plans.plans.find(one => one.provider === provider && one.ok);
		const on = chatgpt ? inputs.chatgpt : plan !== undefined;
		// The ChatGPT sign-in pays for Windlass whether or not plans are on; as a plan it pays for Codex where they are.
		const credentials: HostedCredential[] =
			inputs.plans.allowed && plan
				? [{ provider, plan: true, checkedAt: plan.checkedAt, models: plan.models }]
				: inputs.plans.allowed && chatgpt
					? [{ provider, plan: true, checkedAt: null }]
					: [];
		const agents = on ? agentsOf(credentials, chatgpt) : null;
		rows.push({
			id: `plan-${provider}`,
			kind: "plan",
			provider,
			state: on ? "on" : "off",
			usedBy: agents?.usedBy ?? null,
			alsoRuns: agents?.alsoRuns ?? [],
			models: on && plan?.models?.length ? plan.models.length : null,
		});
	}
	for (const provider of KEY_ORDER) {
		const key = inputs.keys.find(one => one.provider === provider);
		const agents = key?.ok ? agentsOf([key], false) : null;
		rows.push({
			id: `key-${provider}`,
			kind: "key",
			provider,
			state: key ? (key.ok ? "on" : "bad") : "off",
			usedBy: agents?.usedBy ?? null,
			alsoRuns: agents?.alsoRuns ?? [],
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

/** "Used by Windlass · 3 models", and quietly the other agents it could run: what a connected row says it is for. */
export function usedByWords(row: CredentialRow): { used: string; also: string | null } | null {
	if (row.state !== "on" || !row.usedBy) return null;
	const models = row.models === null ? "" : ` · ${row.models === 1 ? "1 model" : `${row.models} models`}`;
	return {
		used: `Used by ${HARNESS_NAMES[row.usedBy]}${models}`,
		also: row.alsoRuns.length ? `Also runs ${row.alsoRuns.map(harness => HARNESS_NAMES[harness]).join(", ")}` : null,
	};
}

/**
 * The plan or key row an agent's Hosted link (`/connections#codex-hosted`) lands on: the one that pays for it now,
 * else a failed key it would use, else the one to connect for it (`connectAction`).
 */
export function credentialRowFor(harness: HarnessId, inputs: ConnectionInputs): CredentialRowId {
	const credentials = hostedCredentialsFrom(inputs);
	if (harness === "windlass") {
		if (inputs.chatgpt) return "plan-openai";
		const [provider] = hostedProviders("windlass", credentials);
		if (provider) return `key-${provider}`;
	} else {
		const payer = hostedPayer(harness, undefined, credentials);
		if (payer) return payer.plan ? `plan-${payer.provider as PlanProvider}` : `key-${payer.provider}`;
	}
	const failed = inputs.keys.find(key => !key.ok && keyProviders(harness).includes(key.provider));
	if (failed) return `key-${failed.provider}`;
	const action = connectAction(harness, inputs);
	return action.kind === "plan"
		? `plan-${action.provider}`
		: `key-${action.kind === "key" ? action.provider : "openai"}`;
}

/** The element a fragment names on Connections: an agent's Hosted anchor resolves to its plan or key row. */
export function connectionsTarget(fragment: string, inputs: ConnectionInputs): string {
	const harness = HARNESS_DISPLAY_ORDER.find(one => fragment === cellId(one, "hosted"));
	return harness ? credentialRowFor(harness, inputs) : fragment;
}

/**
 * The line saying what runs work with nothing chosen: "Windlass on GPT-6.2 Sol, paid by your ChatGPT plan." `model`
 * is the model's display name; `payer` what pays as the run line says it (`payerWords`), or null to derive Windlass's.
 */
export function runLine(
	run: { agent: HarnessId; modelId: string | null; model: string; place: string | null },
	inputs: ConnectionInputs,
	payer: string | null,
): string {
	let paid = payer;
	if (run.agent === "windlass") {
		const key = windlassProvider(run.modelId ?? undefined);
		const keys = hostedProviders("windlass", hostedCredentialsFrom(inputs));
		paid = key
			? `your ${SOURCE_NAMES[key]} key`
			: inputs.chatgpt
				? `your ${PLAN_NAMES.openai}`
				: keys.length
					? paid
					: "nothing connected pays for it";
	} else if (paid && !/^(your|this|its|nothing) /.test(paid)) paid = `your ${paid}`;
	const where = run.place ? `, on ${run.place}` : "";
	const said =
		paid?.startsWith("nothing") || paid?.startsWith("its ") ? `. Right now ${paid}` : paid ? `, paid by ${paid}` : "";
	return `${HARNESS_NAMES[run.agent]} on ${run.model}${where}${said}.`;
}

/** A plan's limit on Connections: one provider's plan, the key beside it, and the Pay with choice that governs it. */
export interface LimitRow {
	provider: PlanProvider;
	/** The plan agent whose stored Pay with choice this is (server/src/pay-with.ts keys it by agent). */
	harness: HarnessId;
	plan: ModelPlanStatus | null;
	key: ModelProviderStatus | null;
	/** Whether there is anything to choose: a plan and a key, or a choice saved earlier that is not the default. */
	choosable: boolean;
}

/** A row per connected plan, in plan order, with the Pay with choice of the agent it pays for. */
export function limitRows(inputs: ConnectionInputs, choices: readonly PayWithChoice[]): LimitRow[] {
	return PLAN_ORDER.flatMap(provider => {
		const harness = PAY_WITH_HARNESSES.find(one => planProviders(one).includes(provider));
		const connected =
			provider === "openai" ? inputs.chatgpt : inputs.plans.plans.some(one => one.provider === provider && one.ok);
		if (!harness || !connected || (!inputs.plans.allowed && provider !== "openai")) return [];
		const plan = inputs.plans.plans.find(one => one.provider === provider) ?? null;
		const key = inputs.keys.find(one => one.ok && one.provider === provider) ?? null;
		const choice = choices.find(one => one.harness === harness);
		const changed = choice !== undefined && (choice.payWith !== "plan-then-key" || choice.whenLimited !== null);
		return [{ provider, harness, plan, key, choosable: (key !== null && inputs.plans.allowed) || changed }];
	});
}
