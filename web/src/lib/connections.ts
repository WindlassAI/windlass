/**
 * What pays for each agent and where (screens/Connections.tsx, the run line, the composer, the first-run setup), and
 * the Connections page's rows: each plan and key the account connected and the agents it serves. One rule decides
 * (`paidBy`), the turn's start as the server applies it (`planPays`, `payWithFor`, `decidePayer`, `hostedPayer`) at
 * the place the turn runs: Hosted, or the user's machine, where the ChatGPT sign-in pays even with plans off for the
 * account (`planAllowedAt`). Windlass with no model named runs the model the server lists for it at that place. A
 * machine's agent with a login of its own there follows its runner's report. Pure: no React, no client.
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
	type TurnOrigin,
} from "@contract";
import {
	decidePayer,
	PAY_WITH_HARNESSES,
	type PayerDecision,
	payWithFor,
	planPays,
	planWithoutChoice,
} from "../../../server/src/pay-with.js";
import { standInModels, unpaidPlanModels } from "../../../server/src/account-models.js";
import { PLAN_OFF } from "../../../server/src/sandbox/availability.js";
import type { Connections } from "../../../server/src/sandbox/connected-default.js";
import {
	type HostedCredential,
	hostedCatalog,
	hostedPayer,
	hostedProviders,
	keyProviders,
	machineHarness,
	planAllowedAt,
	planProviders,
	selectedKey,
	usesAccountModels,
	windlassKeyModel,
	windlassModels,
	windlassProvider,
} from "../../../server/src/sandbox/harnesses.js";
import type { ReportedHarness } from "./acp";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "./acp";
import { windlassProblem } from "./availability";
import { andList, clockTime } from "./format";
import { SOURCE_NAMES } from "./models";

/** What the page reads once and every cell is decided from. */
export interface ConnectionInputs {
	keys: readonly ModelProviderStatus[];
	plans: ModelPlans;
	/** Whether the ChatGPT sign-in is connected: Windlass's own models run on it. */
	chatgpt: boolean;
	/** Whether this account may connect the ChatGPT sign-in (not the demo user). */
	canConnectChatgpt: boolean;
	/** Whether the deployment lets users pair machines (its info's `machines`): a refusal offers one only then. Absent: it does. */
	machinesOffered?: boolean;
	/** The saved Pay with choices: a cell shows what they make pay, not the default. */
	payWith?: readonly PayWithChoice[];
	/** Who the ChatGPT sign-in is, where its status says. */
	chatgptAccount?: string | null;
}

/**
 * How a cell stands: paid by a plan, a key, or the machine's own sign-in; "bad" a saved key whose check failed or a
 * plan that stopped working; "none" nothing pays; "absent" the agent is not on that machine; "unknown" its runner
 * could not check.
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
	/** Where nothing pays: why, in the words a run line ends on ("Right now …"). */
	why?: string;
	/**
	 * A machine's agent that can keep a login of its own there (`ownMachineLogin`): "offered" while the account's plan
	 * or key pays, "kept" while that login does. The cell offers the other way, on the machine `machineId`; `otherwise`
	 * is what pays there without that login.
	 */
	ownLogin?: { state: "offered" | "kept"; machineId: string; otherwise: ConnectionCell };
	/** A machine's agent that pays there as the account does (`paidBy`): Windlass, and an agent with no login of its own there. */
	account?: true;
	/** Such an agent whose answer there is the same as on Hosted. */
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
 * What the account connected, as the server's default agent and place read it (`connectedDefault`): what pays on
 * Hosted, the ChatGPT sign-in with whether this user may pay with plans there, the machines and the hosted profiles.
 */
export function connectionsOf(
	inputs: ConnectionInputs,
	machines: readonly MachineSummary[],
	hosted: Connections["hosted"],
): Connections {
	return {
		credentials: hostedCredentialsFrom(inputs),
		chatgpt: { connected: inputs.chatgpt, plansAllowed: inputs.plans.allowed },
		machines,
		hosted,
	};
}

/** Where a turn runs, as what pays reads it: Hosted, or one of the user's own machines. */
export type PayPlace = "hosted" | "machine";

/**
 * The plan of `provider` a turn at `where` may pay with, as the server's `usablePlan` reads it: connected, its check
 * passed, and allowed there (`planAllowedAt`). Its health is judged where it pays (`paidBy`).
 */
export function usablePlan(provider: PlanProvider, where: PayPlace, inputs: ConnectionInputs): ModelPlanStatus | null {
	if (!planAllowedAt(provider, inputs.plans.allowed, where === "machine")) return null;
	return inputs.plans.plans.find(plan => plan.provider === provider && plan.ok) ?? null;
}

/** The plan of `provider` as connected, whether or not its check passed (the ChatGPT plan only with the sign-in). */
function connectedPlan(provider: PlanProvider, inputs: ConnectionInputs): ModelPlanStatus | null {
	if (provider === "openai" && !inputs.chatgpt) return null;
	return inputs.plans.plans.find(plan => plan.provider === provider) ?? null;
}

/**
 * Whether a turn of `harness` at `where` minds its plan's health. Windlass on a machine does not: its ChatGPT models
 * run on the plan whose check passed, limited or stopped working (agent-session.ts `machineChatgptPlan`).
 */
const mindsHealth = (harness: HarnessId, where: PayPlace) => where === "hosted" || !planWithoutChoice(harness);

/** Whether the account may connect `provider`'s plan: the ChatGPT sign-in (not for the demo user), a Claude plan where plans are on. */
const mayConnect = (provider: PlanProvider, inputs: ConnectionInputs) =>
	provider === "openai" ? inputs.canConnectChatgpt : inputs.plans.allowed;

/** What pays for a turn: a plan (with the key that pays once it is limited, where Pay with lets it), or a key. */
export interface Payer {
	provider: ModelProvider;
	plan?: true;
	backup?: ModelProvider;
}

/**
 * The model the agent on the account's models (Windlass) runs at `where` with none chosen, as the server lists them
 * there (`modelsOf`): the ChatGPT plan's (undefined) where the sign-in pays; else a key's, as for an account signed
 * out (`unpaidPlanModels`). The demo's list is the deployment's.
 */
function accountDefault(where: PayPlace, inputs: ConnectionInputs): string | undefined {
	if (!inputs.canConnectChatgpt) return undefined;
	const keys = inputs.keys.filter(one => one.ok);
	const list =
		unpaidPlanModels(inputs.plans.allowed, where === "machine", keys) ??
		(inputs.chatgpt ? null : windlassModels(standInModels("signed-out"), keys));
	return list?.defaultModel;
}

/**
 * What a turn's start decides for `harness` on `asked` at `where` (absent: the model it runs there with none chosen),
 * with the key and plan it chose between.
 */
function decide(harness: HarnessId, asked: string | undefined, where: PayPlace, inputs: ConnectionInputs, now: number) {
	const model = asked ?? (usesAccountModels(harness) ? accountDefault(where, inputs) : undefined);
	const keys = inputs.keys.filter(one => one.ok);
	// An agent with no ACP profile (Windlass) takes the key its model names; on a plan's model, the OpenAI key where
	// it offers that model (user-payer.ts `keyFor`).
	const profile = machineHarness(harness);
	const keyed =
		model && planPays(harness, model)
			? windlassProvider(windlassKeyModel(model, keys) ?? undefined)
			: selectedKey(harness, model, hostedProviders(harness, keys));
	const key: Payer | null = profile ? hostedPayer(profile.id, model, keys) : keyed ? { provider: keyed } : null;
	const [provider] = planProviders(harness);
	const usable = provider && planPays(harness, model) ? usablePlan(provider, where, inputs) : null;
	const plan = usable && !mindsHealth(harness, where) ? { ...usable, health: "ok" as const } : usable;
	const origin: TurnOrigin = "item";
	const rule = payWithFor(inputs.payWith ?? [], harness, origin, key !== null);
	const decision: PayerDecision = planPays(harness, model)
		? decidePayer({
				rule,
				origin,
				plan: plan && { ...plan, running: 0 },
				hasKey: key !== null,
				cap: Number.POSITIVE_INFINITY,
				keyMessage: "",
				at: now,
			})
		: key
			? { pay: "key" }
			: { refuse: "" };
	return { key, plan, rule, decision, model };
}

/**
 * What pays for an item turn of `harness` on `model` at `where`, as its start decides (`payerOf`): a model a plan can
 * pay for (`planPays`) follows the saved Pay with choice (`payWithFor`) between the plan usable there (`usablePlan`)
 * and the key `hostedPayer` picks, and the plan's health (`decidePayer`): one that stopped working leaves the key where
 * Pay with lets it; a limited one the key where the choice switches to it then, else the plan, which the item waits
 * for. Any other model (Windlass's `anthropic/…`, OpenCode's) only its key. Null where nothing pays: it is refused.
 */
export function paidBy(
	harness: HarnessId,
	model: string | undefined,
	where: PayPlace,
	inputs: ConnectionInputs,
	now = Date.now(),
): Payer | null {
	const { key, plan, rule, decision } = decide(harness, model, where, inputs, now);
	if ("pay" in decision && decision.pay === "key") return key;
	if (!plan || "refuse" in decision) return null;
	const backup = rule.payWith === "plan-then-key" && key ? { backup: key.provider } : {};
	return { provider: plan.provider, plan: true, ...backup };
}

/** A payer in the words a run line uses: "Claude plan · key as backup", "Anthropic key". */
export function payerName(payer: Payer): string {
	if (!payer.plan) return `${SOURCE_NAMES[payer.provider]} key`;
	const name = PLAN_NAMES[payer.provider as PlanProvider];
	return payer.backup ? `${name} · key as backup` : name;
}

const keyNames = (providers: readonly ModelProvider[]) => providers.map(provider => SOURCE_NAMES[provider]).join(", ");

/**
 * Why nothing pays: the plan stopped working, its check failed, it pays only on the user's own machines here (the
 * ChatGPT plan with plans off), or the saved Pay with choice leaves nothing.
 */
export type UnpaidCause = "invalid" | "check-failed" | "machines-only" | "choice";

/**
 * Why nothing pays for `harness` on `model` at `where`, in the words a run line ends on ("Right now …"), with what
 * would work; null where something pays, or where no plan is why. The agent on the account's models runs any key's
 * models, but not a plan's: where a key is connected the words say the model needs the plan and offer the key's.
 */
export function whyUnpaid(
	harness: HarnessId,
	model: string | undefined,
	where: PayPlace,
	inputs: ConnectionInputs,
	now = Date.now(),
): { cause: UnpaidCause; words: string } | null {
	const { plan, rule, decision, model: ran } = decide(harness, model, where, inputs, now);
	if (!("refuse" in decision)) return null;
	const [provider] = planProviders(harness);
	if (!provider || !planPays(harness, ran)) return null;
	const planName = PLAN_NAMES[provider];
	const okKeys = inputs.keys.filter(key => key.ok && keyProviders(harness).includes(key.provider));
	const keyModels = usesAccountModels(harness) && okKeys.length ? okKeys.map(key => key.provider) : [];
	const instead = keyModels.length
		? `choose one of your ${andList(keyModels.map(one => SOURCE_NAMES[one]))} ${keyModels.length > 1 ? "keys'" : "key's"} models`
		: null;
	/** "your ChatGPT plan stopped working", or with a key's models to choose: "this model needs your ChatGPT plan, which stopped working". */
	const said = (alone: string, needs: string, todo: string) =>
		instead
			? `this model needs your ${planName}, ${needs}: ${todo}, or ${instead}`
			: `your ${planName} ${alone}: ${todo}`;
	if (plan?.health === "invalid")
		return { cause: "invalid", words: said("stopped working", "which stopped working", "reconnect it above") };
	const connected = connectedPlan(provider, inputs);
	if (!plan && connected && !connected.ok)
		return { cause: "check-failed", words: said("failed its check", "whose check failed", "check it again above") };
	// The server's sentence for a ChatGPT plan that pays only on the user's machines (`PLAN_OFF`), as a clause.
	if (!plan && connected && where === "hosted" && usablePlan(provider, "machine", inputs))
		return {
			cause: "machines-only",
			words: `${PLAN_OFF[0]!.toLowerCase()}${PLAN_OFF.slice(1, -1)}: ${instead ? `run it on a machine, or ${instead}` : "add a key, or connect a machine"}`,
		};
	if (!PAY_WITH_HARNESSES.includes(harness)) return null;
	if (rule.payWith === "plan") return { cause: "choice", words: `it is set to plan only, and no ${planName} can pay` };
	if (rule.payWith === "key")
		return { cause: "choice", words: `it is set to key only, and no ${SOURCE_NAMES[provider]} key is saved` };
	return null;
}

/**
 * An agent at a place (Hosted, or a machine where it pays as the account does): the plan or key that pays for its
 * default model (`paidBy`), or why nothing does.
 */
export function accountCell(
	harness: HarnessId,
	where: PayPlace,
	inputs: ConnectionInputs,
	now = Date.now(),
): ConnectionCell {
	const id = cellId(harness, "hosted");
	const ownKeys = keyProviders(harness).filter(provider => inputs.keys.some(key => key.provider === provider));
	const okKeys = inputs.keys.filter(key => key.ok && ownKeys.includes(key.provider));
	const payer = paidBy(harness, undefined, where, inputs, now);
	if (payer?.plan) {
		const plan = inputs.plans.plans.find(one => one.provider === payer.provider);
		// The agent on the account's models runs any of them: its plan's, or any key's.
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
	// The agent on the account's models runs any key's models, its default among them.
	if (payer && usesAccountModels(harness))
		return { id, state: "key", label: "Your keys", detail: keyNames(okKeys.map(key => key.provider)), action: null };
	if (payer) {
		const key = okKeys.find(one => one.provider === payer.provider);
		return { id, state: "key", label: payerName(payer), detail: key ? `…${key.last4}` : null, action: null };
	}
	const unpaid = whyUnpaid(harness, undefined, where, inputs, now);
	const why = unpaid?.words;
	const [provider] = planProviders(harness);
	if (provider && unpaid?.cause === "invalid")
		return withHealth(
			{ id, state: "bad", label: PLAN_NAMES[provider], detail: null, action: null, why: unpaid.words },
			usablePlan(provider, where, inputs) ?? undefined,
			now,
		);
	if (provider && unpaid?.cause === "check-failed")
		return {
			id,
			state: "bad",
			label: PLAN_NAMES[provider],
			detail: null,
			action: null,
			badge: { tone: "bad", text: "Check failed" },
			why: unpaid.words,
		};
	const failed = inputs.keys.find(key => !key.ok && ownKeys.includes(key.provider));
	if (failed)
		return {
			id,
			state: "bad",
			label: "Key check failed",
			detail: `${SOURCE_NAMES[failed.provider]} …${failed.last4}`,
			action: null,
			why: "its key failed its check",
		};
	return {
		id,
		state: "none",
		label: "Not connected",
		detail: null,
		action: null,
		why: why ?? "nothing connected pays for it",
	};
}

/** An agent on Hosted (`accountCell`). */
export const hostedCell = (harness: HarnessId, inputs: ConnectionInputs, now = Date.now()) =>
	accountCell(harness, "hosted", inputs, now);

/** How a machine's agent signs in there, in a few words. */
function machineMethodWords(entry: ReportedHarness): string | null {
	if (entry.machineMethod === "chatgpt") return "ChatGPT";
	if (entry.machineMethod === "api-key") return "its own API key";
	if (entry.machineProviders?.length) return entry.machineProviders.join(", ");
	return entry.id === "claude" ? "Claude account" : null;
}

/** Whether two cells say the same: what pays, and how it stands. */
const sameCell = (a: ConnectionCell, b: ConnectionCell) =>
	a.state === b.state && a.label === b.label && a.detail === b.detail && a.badge?.text === b.badge?.text;

/**
 * An agent on a machine. Windlass, and an agent with no login of its own there (`paysWith`), pay as the account does
 * on a machine (`accountCell`), which can differ from Hosted (the ChatGPT sign-in pays there with plans off); a login
 * kept on the machine wins there; any other agent follows its runner's report: its own sign-in, the owner's key, or
 * what to do there.
 */
export function machineCell(
	harness: HarnessId,
	machine: MachineSummary,
	inputs: ConnectionInputs,
	now = Date.now(),
): ConnectionCell {
	const id = cellId(harness, machine.machineId);
	const asAccount = (): ConnectionCell => {
		const here = accountCell(harness, "machine", inputs, now);
		const same = sameCell(here, accountCell(harness, "hosted", inputs, now));
		// One action per agent: a connect is on the page's plan and key rows.
		return { ...here, id, action: null, account: true, ...(same && { followsHosted: true as const }) };
	};
	// Windlass pays as the account does: the ChatGPT sign-in where it pays there, else its keys.
	if (planWithoutChoice(harness)) return asAccount();
	const entry = machine.harnesses?.find(one => one.id === harness);
	if (!entry) return { id, state: "absent", label: "Not on this machine", detail: null, action: { kind: "machines" } };
	const ownLogin = machineHarness(harness)?.ownMachineLogin === true;
	// No login of its own there: Pay with decides as for the account (agent-session.ts `machinePaysWith`). A login kept
	// on the machine wins for that machine.
	if (entry.paysWith) {
		const cell = asAccount();
		return ownLogin ? { ...cell, ownLogin: { state: "offered", machineId: machine.machineId, otherwise: cell } } : cell;
	}
	if (ownLogin && entry.signIn === "token")
		return {
			id,
			state: "machine",
			label: "This machine's own login",
			detail: "Stays on this machine",
			action: null,
			ownLogin: { state: "kept", machineId: machine.machineId, otherwise: asAccount() },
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
	const cell = place === "hosted" ? hostedCell(harness, inputs, now) : machineCell(harness, place, inputs, now);
	switch (cell.state) {
		case "plan":
			return { words: cell.detail?.startsWith("Key ") ? `${cell.label} · key as backup` : cell.label, paying: true };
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
		case "none":
			return { words: cell.why ?? "nothing connected pays for it", paying: false };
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
const rowOf = (payer: Payer): CredentialRowId =>
	payer.plan ? `plan-${payer.provider as PlanProvider}` : `key-${payer.provider}`;

/** One plan or key on Connections and what it is used for, all derived from the harness records. */
export interface CredentialRow {
	id: CredentialRowId;
	kind: "plan" | "key";
	provider: ModelProvider;
	/** "on": connected and usable; "bad": connected, but its check failed; "off": not connected. */
	state: "on" | "bad" | "off";
	/** The agent that runs work on it now: only the connection behind the run line (`runPayer`). */
	usedBy: HarnessId | null;
	/** The agents it can pay for on Hosted, Pay with letting it, in display order. Empty while it is off or stopped working. */
	runs: HarnessId[];
	/**
	 * Where it pays only on the user's own machines (the ChatGPT plan with plans off): the agents on those machines it
	 * pays for there (`machineOnly`). Empty while it pays on Hosted.
	 */
	onMachines: HarnessId[];
	/** Whether it pays only on the user's own machines, whether or not one of them has an agent it pays for. */
	machineOnly: boolean;
	/** How many models it offers, where its check read them. */
	models: number | null;
}

const PLAN_ORDER: readonly PlanProvider[] = ["openai", "anthropic"];
const KEY_ORDER: readonly ModelProvider[] = ["openai", "anthropic", "google", "openrouter"];

/**
 * Whether the saved Pay with choice lets a plan or a key pay for `harness` (`payWithFor`): a plan unless "Key only",
 * a key unless "Plan only". Windlass's keys pay for the models they offer, which its picker chose, so both do.
 */
function payWithLets(harness: HarnessId, kind: "plan" | "key", inputs: ConnectionInputs): boolean {
	if (planWithoutChoice(harness)) return true;
	const { payWith } = payWithFor(inputs.payWith ?? [], harness, "item", true);
	return kind === "plan" ? payWith !== "key" : payWith !== "plan";
}

/** Whether `provider`'s plan pays for `harness` on the user's machines as the account does there (`paidBy`). */
const planPaysOnMachines = (harness: HarnessId, provider: PlanProvider, inputs: ConnectionInputs) => {
	const payer = paidBy(harness, undefined, "machine", inputs);
	return payer?.plan === true && payer.provider === provider;
};

/**
 * The plans and keys on Connections, connected ones first: the ChatGPT plan (where the account may connect it), the
 * Claude plan (where plans are on), and a key per provider. Each connected row names what it can run, as Pay with
 * lets it: a plan that stopped working runs nothing; one that pays only on the user's machines, the agents it pays for
 * on `machines`. `using`, the row behind the run line, names the agent that runs on it.
 */
export function credentialRows(
	inputs: ConnectionInputs,
	using: { agent: HarnessId; row: CredentialRowId } | null = null,
	machines: readonly MachineSummary[] = [],
): CredentialRow[] {
	const rows: CredentialRow[] = [];
	const usedBy = (id: CredentialRowId, runs: HarnessId[]) =>
		using?.row === id && runs.includes(using.agent) ? using.agent : null;
	for (const provider of PLAN_ORDER) {
		if (!mayConnect(provider, inputs)) continue;
		const connected = connectedPlan(provider, inputs);
		const on = provider === "openai" ? inputs.chatgpt : connected !== null;
		const checked = on && connected?.ok === true;
		const serves = HARNESS_DISPLAY_ORDER.filter(
			harness => planProviders(harness).includes(provider) && payWithLets(harness, "plan", inputs),
		);
		const hosted = checked ? usablePlan(provider, "hosted", inputs) : null;
		const runs = hosted && hosted.health !== "invalid" ? serves : [];
		const paidThere = checked && !runs.length ? serves.filter(one => planPaysOnMachines(one, provider, inputs)) : [];
		// Stated as a capability only while the plan works: one that stopped working is said to run nothing.
		const machineOnly = paidThere.length > 0 && connected?.health !== "invalid";
		const onMachines = paidThere.filter(harness =>
			machines.some(machine => machineCell(harness, machine, inputs).account),
		);
		const id = `plan-${provider}` as const;
		rows.push({
			id,
			kind: "plan",
			provider,
			state: !on ? "off" : connected && !connected.ok ? "bad" : "on",
			usedBy: usedBy(id, [...runs, ...onMachines]),
			runs,
			onMachines,
			machineOnly: machineOnly || onMachines.length > 0,
			models: checked && connected?.models?.length ? connected.models.length : null,
		});
	}
	for (const provider of KEY_ORDER) {
		const key = inputs.keys.find(one => one.provider === provider);
		// The agent on the account's models runs on a key only where the key offers it a model (`hostedCatalog`).
		const offersModel = (harness: HarnessId) =>
			!usesAccountModels(harness) ||
			(key !== undefined && (hostedCatalog(harness, [key])?.models.some(model => model.id !== "default") ?? false));
		const runs = key?.ok
			? HARNESS_DISPLAY_ORDER.filter(
					harness =>
						keyProviders(harness).includes(provider) && payWithLets(harness, "key", inputs) && offersModel(harness),
				)
			: [];
		const id = `key-${provider}` as const;
		rows.push({
			id,
			kind: "key",
			provider,
			state: key ? (key.ok ? "on" : "bad") : "off",
			usedBy: usedBy(id, runs),
			runs,
			onMachines: [],
			machineOnly: false,
			models: key?.ok && key.models?.length ? key.models.length : null,
		});
	}
	// Connected first, a failed check next, then what could be connected; the order within each stays.
	const rank = { on: 0, bad: 1, off: 2 } as const;
	return rows
		.map((row, index) => ({ row, index }))
		.sort((a, b) => rank[a.row.state] - rank[b.row.state] || a.index - b.index)
		.map(({ row }) => row);
}

const agentNames = (agents: readonly HarnessId[]) => andList(agents.map(harness => HARNESS_NAMES[harness]));

/**
 * What a connected row says it is for: "Used by Windlass · 2 models" and quietly "Also runs Codex" on the row behind
 * the run line; "Runs Claude Code and OpenCode" on any other, which claims no use; "Runs Windlass on your own machines
 * only" where it pays nowhere else, or "Pays only on your own machines" where none of them has an agent it pays for.
 */
export function usedByWords(row: CredentialRow): { used: string; also: string | null } | null {
	if (row.state !== "on") return null;
	const models = row.models === null ? "" : ` · ${row.models === 1 ? "1 model" : `${row.models} models`}`;
	const runs = row.runs.length ? row.runs : row.onMachines;
	const where = row.runs.length ? "" : " on your own machines only";
	if (!runs.length) return row.machineOnly ? { used: "Pays only on your own machines", also: null } : null;
	if (!row.usedBy) return { used: `Runs ${agentNames(runs)}${where}${models}`, also: null };
	const others = runs.filter(harness => harness !== row.usedBy);
	return {
		used: `Used by ${HARNESS_NAMES[row.usedBy]}${where}${models}`,
		also: others.length ? `Also runs ${agentNames(others)}` : null,
	};
}

/**
 * The plan or key row an agent's Hosted link (`/connections#codex-hosted`) lands on: the one that pays for it now,
 * else its plan where that is why nothing does (stopped working, check failed, only on machines), else a key it would use, else a failed key, else the one to connect for it:
 * its plan where the account may connect one, else its first key.
 */
export function credentialRowFor(harness: HarnessId, inputs: ConnectionInputs): CredentialRowId {
	const payer = paidBy(harness, undefined, "hosted", inputs);
	if (payer) return rowOf(payer);
	const [plan] = planProviders(harness);
	// Its plan that stopped working, failed its check, or pays only on a machine here: the row that says so.
	const unpaid = whyUnpaid(harness, undefined, "hosted", inputs);
	if (plan && unpaid && unpaid.cause !== "choice") return `plan-${plan}`;
	const [key] = hostedProviders(
		harness,
		inputs.keys.filter(one => one.ok),
	);
	if (key) return `key-${key}`;
	const failed = inputs.keys.find(one => !one.ok && keyProviders(harness).includes(one.provider));
	if (failed) return `key-${failed.provider}`;
	return plan && mayConnect(plan, inputs) ? `plan-${plan}` : `key-${keyProviders(harness)[0] ?? "openai"}`;
}

/**
 * The element a fragment names on Connections: an agent's Hosted anchor resolves to its plan or key row, or to its
 * limit card where a saved Pay with choice is why nothing pays for it; a plan's limit card (`#pay-claude`) to the
 * plan's own row where the page shows no card for it (`limits`).
 */
export function connectionsTarget(
	fragment: string,
	inputs: ConnectionInputs,
	limits: readonly LimitRow[] = [],
): string {
	const harness = HARNESS_DISPLAY_ORDER.find(one => fragment === cellId(one, "hosted"));
	if (harness) {
		const card = limits.find(row => row.choosable && row.harness === harness);
		if (card && whyUnpaid(harness, undefined, "hosted", inputs)?.cause === "choice") return `pay-${harness}`;
		return credentialRowFor(harness, inputs);
	}
	const lone = limits.find(row => !row.choosable && fragment === `pay-${row.harness}`);
	return lone ? `plan-${lone.provider}` : fragment;
}

/** What pays for a run, in words, and the row behind it where that is one of the account's plans or keys. */
export interface RunPayer {
	/** `sentence`: the words are the server's own refusal, whole sentences (`windlassProblem`), not a clause. */
	paid: { words: string; paying: boolean; sentence?: true } | null;
	row: CredentialRowId | null;
}

/**
 * What pays for the run with nothing chosen, as its turn's start decides: on Hosted, or on a machine where the agent
 * pays as the account does (`account`), `paidBy` for its model there; on a machine, its sign-in there
 * (`paidByWords`). `place` null: any of the account's machines, where it depends on the machine.
 */
export function runPayer(
	agent: HarnessId,
	model: string | null,
	place: "hosted" | MachineSummary | null,
	inputs: ConnectionInputs,
	now = Date.now(),
): RunPayer {
	if (place === null) return { paid: null, row: null };
	const cell = place === "hosted" ? hostedCell(agent, inputs, now) : machineCell(agent, place, inputs, now);
	if (place !== "hosted" && !cell.account) return { paid: paidByWords(agent, place, inputs, now), row: null };
	const where = place === "hosted" ? "hosted" : "machine";
	const payer = paidBy(agent, model ?? undefined, where, inputs, now);
	if (payer) return { paid: { words: payerName(payer), paying: true }, row: rowOf(payer) };
	// Windlass unpaid: the launch check's own words for it at this place.
	const refused = usesAccountModels(agent) ? windlassProblem(inputs, model, where === "machine") : null;
	if (refused) return { paid: { words: refused, paying: false, sentence: true }, row: null };
	// Why, for this model: a cell judges the agent's default, which can differ (a key's model pays, the plan's does not).
	const why = whyUnpaid(agent, model ?? undefined, where, inputs, now)?.words;
	const paying = cell.state === "plan" || cell.state === "key";
	return {
		paid: { words: why ?? ((!paying && cell.why) || "nothing connected pays for it"), paying: false },
		row: null,
	};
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
	if (paid?.sentence) return `${HARNESS_NAMES[run.agent]} on ${run.model}${where}. ${paid.words}`;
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
	/**
	 * The plan, where turns can pay with it (`usablePlan`): on Hosted, or else on the user's machines, where the plan
	 * agent pays through the platform there (`where`); null where a choice saved earlier outlived it.
	 */
	plan: ModelPlanStatus | null;
	/** Where the choice applies: Hosted, or only the user's own machines (the ChatGPT plan with plans off). */
	where: PayPlace;
	key: ModelProviderStatus | null;
	/** Whether the key can stand in for the fixed agents' model at the plan's limit (`windlassKeyModel`). */
	fixedKey: boolean;
	/** Whether the account could connect the plan and have it pay on Hosted. */
	canConnect: boolean;
	/** Whether there is anything to choose: a plan and a key, or a choice saved earlier that is not the default. */
	choosable: boolean;
}

/**
 * A row per plan turns can pay with, in plan order, with the Pay with choice of the agent it pays for: the plan on
 * Hosted, or, where it pays only on the user's own machines, the plan agent on one of `machines` that pays through the
 * platform there (agent-session.ts `machinePaysWith`); and one per choice saved earlier that is not the default, plan
 * or not, so that it can be seen and undone. The page shows a card only for a choosable one; a lone plan's own row
 * says what its limit does. `model`: the model the fixed agents run with nothing chosen.
 */
export function limitRows(
	inputs: ConnectionInputs,
	choices: readonly PayWithChoice[],
	context: { machines?: readonly MachineSummary[]; model?: string | null } = {},
): LimitRow[] {
	const keys = inputs.keys.filter(one => one.ok);
	return PLAN_ORDER.flatMap(provider => {
		const harness = PAY_WITH_HARNESSES.find(one => planProviders(one).includes(provider));
		if (!harness) return [];
		const hosted = usablePlan(provider, "hosted", inputs);
		const throughPlatform = (context.machines ?? []).some(
			machine => machineCell(harness, machine, inputs).account === true,
		);
		const plan = hosted ?? (throughPlatform ? usablePlan(provider, "machine", inputs) : null);
		const choice = choices.find(one => one.harness === harness);
		const changed = choice !== undefined && (choice.payWith !== "plan-then-key" || choice.whenLimited !== null);
		if (!plan && !changed) return [];
		// Windlass on a machine follows no Pay with there (agent-session.ts `machineChatgptPlan`).
		const fixed = hosted
			? HARNESS_DISPLAY_ORDER.filter(one => planWithoutChoice(one) && planProviders(one).includes(provider))
			: [];
		const key = keys.find(one => one.provider === provider) ?? null;
		return [
			{
				provider,
				harness,
				fixed,
				plan,
				where: hosted || !plan ? ("hosted" as const) : ("machine" as const),
				key,
				fixedKey: !!context.model && windlassKeyModel(context.model, keys) !== null,
				canConnect: mayConnect(provider, inputs) && inputs.plans.allowed,
				choosable: (plan !== null && key !== null) || changed,
			},
		];
	});
}

/** What a limited plan does to a turn of each origin, as `decidePayer` decides it. */
function atLimit(
	rule: ReturnType<typeof payWithFor>,
	origin: TurnOrigin,
	row: LimitRow,
	hasKey: boolean,
	now: number,
): PayerDecision {
	return decidePayer({
		rule,
		origin,
		plan: { provider: row.provider, health: "limited", limitedUntil: now + 1, resetKnown: true, running: 0 },
		hasKey,
		cap: Number.POSITIVE_INFINITY,
		keyMessage: "",
		at: now,
	});
}

/**
 * What a plan's limit does for `harness`'s turns, as their start decides it (`payWithFor`, `decidePayer`), in a short
 * sentence: an item waits (its banner offering the key where one can pay) and a session's prompt is turned away until
 * the reset, or the person is asked, or the key pays. `who` names the agent where the card covers more than one. Where
 * nothing pays, it says only what the account can do.
 */
export function limitMeaning(
	choices: readonly PayWithChoice[],
	harness: HarnessId,
	row: LimitRow,
	who?: string,
	now = Date.now(),
): string {
	const keyName = SOURCE_NAMES[row.provider];
	const planName = PLAN_NAMES[row.provider];
	// An agent with no choice of its own (Windlass) has the key stand in only for a model the key offers.
	const hasKey = planWithoutChoice(harness) ? row.key !== null && row.fixedKey : row.key !== null;
	const item = payWithFor(choices, harness, "item", hasKey);
	const lead = who
		? `When ${who} runs, `
		: row.where === "machine"
			? `When ${HARNESS_NAMES[harness]} runs on your own machines, `
			: "";
	const said = (sentence: string) => (lead ? lead + sentence : sentence[0]!.toUpperCase() + sentence.slice(1));
	if (item.payWith === "key") {
		if (hasKey) return said(`only your ${keyName} key pays. The plan is not used.`);
		const todo = row.plan
			? "Choose the plan again, or add a key."
			: row.canConnect
				? "Add a key, or connect the plan and choose it."
				: `Add your ${keyName} key.`;
		return said(`it is set to key only, but no ${keyName} key is saved, so nothing pays. ${todo}`);
	}
	if (!row.plan) {
		if (item.payWith === "plan") {
			const todo = hasKey
				? "Choose your key."
				: row.canConnect
					? "Connect the plan, or add a key and choose it."
					: `Add your ${keyName} key and choose it.`;
			return said(`it is set to plan only, but no ${planName} can pay, so nothing does. ${todo}`);
		}
		return hasKey ? said(`no ${planName} can pay, so your ${keyName} key does.`) : said("nothing pays.");
	}
	const itemWords = (decision: PayerDecision) =>
		"pay" in decision
			? `switch to your ${keyName} key`
			: "wait" in decision && decision.wait.keyNow
				? "wait and offer your key"
				: "wait for the reset";
	const sessionWords = (decision: PayerDecision) =>
		"pay" in decision
			? `sessions switch to your ${keyName} key`
			: "ask" in decision
				? "sessions ask you first"
				: "a session's prompt is turned away until then";
	const items = atLimit(item, "item", row, hasKey, now);
	const sessions = atLimit(payWithFor(choices, harness, "interactive", hasKey), "interactive", row, hasKey, now);
	const what =
		"pay" in items && "pay" in sessions
			? `items and sessions ${itemWords(items)}`
			: `items ${itemWords(items)} and ${sessionWords(sessions)}`;
	if (!hasKey) return said(`at its limit, ${what}.`);
	if (item.payWith === "plan" && !item.keyWhenLimited) return said(`only the plan pays. At its limit, ${what}.`);
	return said(`at the plan's limit, ${what}.`);
}
