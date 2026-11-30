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
	payWithLeavesNothing,
	planCheckFailed,
	planWithoutChoice,
} from "../../../server/src/pay-with.js";
import { standInModels, unpaidPlanModels } from "../../../server/src/account-models.js";
import {
	type Paying,
	type PayingAccount,
	type UnpaidCause,
	turnContextOf,
	whatPays,
} from "../../../server/src/paying.js";
import { type ListedProfile, PLAN_OFF } from "../../../server/src/sandbox/availability.js";
import type { Connections } from "../../../server/src/sandbox/connected-default.js";
import {
	type HostedCredential,
	hostedCatalog,
	hostedKeyMessage,
	hostedProviders,
	keyProviders,
	machineHarness,
	planAllowedAt,
	planProviders,
	usesAccountModels,
	windlassKeyModel,
	windlassModels,
} from "../../../server/src/sandbox/harnesses.js";
import type { ReportedHarness } from "./acp";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "./acp";
import { andList, clockTime } from "./format";
import { SOURCE_NAMES } from "./models";

/** What the page reads once and every cell is decided from. */
export interface ConnectionInputs {
	keys: readonly ModelProviderStatus[];
	plans: ModelPlans;
	/** Whether the ChatGPT sign-in is connected (`chatgptPlanUsable`): Windlass's own models run on it. */
	chatgpt: boolean;
	/** Whether this account may connect the ChatGPT sign-in (not the demo user). */
	canConnectChatgpt: boolean;
	/** Whether the deployment lets users pair machines (its info's `machines`): a refusal offers one only then. Absent: it does. */
	machinesOffered?: boolean;
	/** The saved Pay with choices: a cell shows what they make pay, not the default. */
	payWith?: readonly PayWithChoice[];
	/** Who the ChatGPT sign-in is, where its status says. */
	chatgptAccount?: string | null;
	/** The deployment's hosted profiles (its info's `profiles`): with them, Hosted's launch check is said in its words. */
	hostedProfiles?: readonly ListedProfile[];
}

/**
 * How a cell stands: paid by a plan, a key, or the machine's own sign-in; "bad" a saved key whose check failed or a
 * plan that stopped working; "none" nothing pays; "absent" the agent is not on that machine; "unknown" its runner
 * could not check.
 */
export type CellState = "plan" | "key" | "machine" | "bad" | "none" | "absent" | "unknown";

/** Where a machine cell's one action leads: the Machines page, to set the agent up or sign it in there. */
type CellAction = { kind: "machines" };

export interface ConnectionCell {
	/** The cell's element id, which a link names as the page's fragment (`cellId`). */
	id: string;
	state: CellState;
	label: string;
	detail: string | null;
	action: CellAction | null;
	/** What the relays last saw of the plan that pays here, where it is not simply usable (`planBadge`). */
	badge?: CellBadge;
	/** Where nothing pays: why, in the server's words without the closing period (`whyUnpaid`). */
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
type ConnectionPlace = "hosted" | string;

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
 * Whether the ChatGPT plan pays, as the server judges it (credentials/plans.ts `chatgptPlanUsable`): signed in, and the
 * plan's last check passed (`ok`). A plan not listed yet (a server that lists none) is taken as its sign-in says.
 */
export const chatgptPlanUsable = (signedIn: boolean, plans: ModelPlans): boolean =>
	signedIn && plans.plans.find(plan => plan.provider === "openai")?.ok !== false;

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

/** The page's inputs as the server's account (`PayingAccount`), which `whatPays` decides from. */
export function payingAccount(inputs: ConnectionInputs): PayingAccount {
	return {
		keys: inputs.keys,
		// The ChatGPT plan's row is the sign-in's: listed only while it is connected.
		plans: inputs.plans.plans.filter(plan => plan.provider !== "openai" || inputs.chatgpt),
		plansAllowed: inputs.plans.allowed,
		payWith: inputs.payWith ?? [],
		machinesOffered: inputs.machinesOffered ?? true,
		...(inputs.hostedProfiles && { hostedProfiles: inputs.hostedProfiles }),
	};
}

/**
 * The plan of `provider` a turn at `where` may pay with, as the turn reads it (paying.ts `turnContextOf`, the server's
 * `usablePlan`): connected, its check passed, and allowed there. Its health is judged where it pays (`whatPays`).
 */
export function usablePlan(provider: PlanProvider, where: PayPlace, inputs: ConnectionInputs): ModelPlanStatus | null {
	return turnContextOf(payingAccount(inputs), where === "machine", 0).plans.get(provider) ?? null;
}

/** The plan of `provider` as connected, whether or not its check passed (the ChatGPT plan only with the sign-in). */
function connectedPlan(provider: PlanProvider, inputs: ConnectionInputs): ModelPlanStatus | null {
	return payingAccount(inputs).plans.find(plan => plan.provider === provider) ?? null;
}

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
 * What the server decides for an item turn of `harness` on `model` at a place (`whatPays`: the launch check, then the
 * turn's start). `model` absent: the agent's default; Windlass's is the one the server lists for it there. A place
 * "machine" without a machine judges what pays through the platform there.
 */
function decided(
	harness: HarnessId,
	model: string | undefined,
	place: PayPlace | MachineSummary,
	inputs: ConnectionInputs,
	now: number,
): Paying {
	const where: PayPlace = place === "hosted" ? "hosted" : "machine";
	const asked = model ?? (usesAccountModels(harness) ? accountDefault(where, inputs) : undefined);
	const at =
		place === "hosted"
			? { kind: "hosted" as const }
			: { kind: "machine" as const, ...(place !== "machine" && { machine: place }) };
	return whatPays(payingAccount(inputs), {
		agent: harness,
		place: at,
		...(asked !== undefined && { model: asked }),
		at: now,
		onConnections: true,
	});
}

/**
 * What pays for an item turn of `harness` on `model` at `where`, as the server decides it (`whatPays`): the plan or key
 * that pays, with the key that backs a plan up under "Plan first, then key"; a limited plan the item waits for is still
 * what pays. Null where nothing pays: it is refused. An agent's own sign-in on a machine is not the account's payer.
 */
export function paidBy(
	harness: HarnessId,
	model: string | undefined,
	where: PayPlace,
	inputs: ConnectionInputs,
	now = Date.now(),
): Payer | null {
	return payerOf(decided(harness, model, where, inputs, now));
}

/** A server answer as the account's payer: what pays, or the plan an item waits for. */
function payerOf(paying: Paying): Payer | null {
	const backup = "backup" in paying && paying.backup ? { backup: paying.backup } : {};
	if ("waits" in paying) return { provider: paying.plan, plan: true, ...backup };
	if (!("pays" in paying) || paying.pays === "machine") return null;
	return { ...paying.pays, ...backup };
}

/** A payer in the words a run line uses: "Claude plan · key as backup", "Anthropic key". */
export function payerName(payer: Payer): string {
	if (!payer.plan) return `${SOURCE_NAMES[payer.provider]} key`;
	const name = PLAN_NAMES[payer.provider as PlanProvider];
	return payer.backup ? `${name} · key as backup` : name;
}

const keyNames = (providers: readonly ModelProvider[]) => providers.map(provider => SOURCE_NAMES[provider]).join(", ");

/** A sentence without its closing period, so that the words can end a line of the caller's. */
const clause = (sentence: string) => sentence.replace(/\.\s*$/, "");

/** Where this page changes a Pay with choice, and checks or reconnects a plan, as its sentences name them. */
const CHANGE_PAY_WITH = " under “When a plan hits its limit”";
const ON_THE_PLAN_ROW = " above";

/**
 * Why nothing pays for `harness` on `model` at `place`, in the server's words (without the closing period): what the
 * launch check or the turn's start refuses with (`whatPays`). Where a plan's failed check or a saved Pay with choice is
 * the cause, the server's sentence for that cause (`planCheckFailed`, `payWithLeavesNothing`), which says what to do.
 * `cause` also picks the row a link lands on. Null where something pays.
 */
export function whyUnpaid(
	harness: HarnessId,
	model: string | undefined,
	place: "hosted" | MachineSummary,
	inputs: ConnectionInputs,
	now = Date.now(),
): { cause: UnpaidCause; words: string } | null {
	const paying = decided(harness, model, place, inputs, now);
	if (!("refused" in paying)) return null;
	const { cause } = paying;
	const [provider] = planProviders(harness);
	if (cause === "check-failed" && provider) return { cause, words: clause(planCheckFailed(provider, ON_THE_PLAN_ROW)) };
	if (cause === "choice") {
		const { payWith } = payWithFor(inputs.payWith ?? [], harness, "item", true);
		if (payWith !== "plan-then-key")
			return { cause, words: clause(payWithLeavesNothing(harness, payWith, CHANGE_PAY_WITH)) };
	}
	return { cause, words: clause(paying.refused) };
}

/** Why an agent on a machine is refused there, as the launch check says it (`whatPays`); null where it pays. */
function machineWhy(harness: HarnessId, machine: MachineSummary, inputs: ConnectionInputs): string | null {
	const paying = decided(harness, undefined, machine, inputs, Date.now());
	return "refused" in paying ? clause(paying.refused) : null;
}

/**
 * An agent at a place (Hosted, or a machine where it pays as the account does): the plan or key that pays for its
 * default model (`paidBy`), or why nothing does.
 */
export function accountCell(
	harness: HarnessId,
	place: "hosted" | MachineSummary,
	inputs: ConnectionInputs,
	now = Date.now(),
): ConnectionCell {
	const where: PayPlace = place === "hosted" ? "hosted" : "machine";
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
	const unpaid = whyUnpaid(harness, undefined, place, inputs, now);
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
			...(why && { why }),
		};
	// Something is connected, but the saved Pay with choice leaves nothing: the choice is named, not a missing connection.
	const choice = unpaid?.cause === "choice" ? payWithFor(inputs.payWith ?? [], harness, "item", true).payWith : null;
	return {
		id,
		state: "none",
		label: choice === "key" ? "Set to Key only" : choice === "plan" ? "Set to Plan only" : "Not connected",
		detail: null,
		action: null,
		...(why && { why }),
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
	// A subscription sign-in is the agent's own plan's provider (its record's `planProviders`), kept on the machine.
	const [plan] = entry.method === "subscription" ? planProviders(entry.id) : [];
	return plan ? PLAN_NAMES[plan] : null;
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
		const here = accountCell(harness, machine, inputs, now);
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
	// Not signed in, or not checked: why, as the launch check says it there.
	const why = () => {
		const said = machineWhy(harness, machine, inputs);
		return said ? { why: said } : {};
	};
	if (entry.signIn === "none")
		return { id, state: "none", label: "Not signed in", detail: null, action: null, ...why() };
	if (entry.signIn === "unknown")
		return {
			id,
			state: "unknown",
			label: "Couldn't check",
			detail: entry.signInReason ?? null,
			action: { kind: "machines" },
			...why(),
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
		case "unknown":
			return { words: cell.why ?? clause(hostedKeyMessage(harness, undefined, inputs.plans.allowed)), paying: false };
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
	/** Whether the deployment lets users pair machines: a plan that pays only on them is said so only then. */
	machinesOffered: boolean;
	/**
	 * A key: the agents it stands behind a plan for on Hosted (Pay with "Plan first, then key", the plan usable), which
	 * it pays for only once the plan cannot. Not in `runs`.
	 */
	backupFor: HarnessId[];
	/** How many models it offers, where its check read them. */
	models: number | null;
	/**
	 * The agents this credential would pay for but whose saved Pay with choice sets it aside ("Key only" on a plan,
	 * "Plan only" on a key), with that choice. Empty where none.
	 */
	setAside: { agents: HarnessId[]; payWith: "plan" | "key" } | null;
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
		const could = HARNESS_DISPLAY_ORDER.filter(harness => planProviders(harness).includes(provider));
		const serves = could.filter(harness => payWithLets(harness, "plan", inputs));
		const aside = checked ? could.filter(harness => !serves.includes(harness)) : [];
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
			machinesOffered: inputs.machinesOffered ?? true,
			backupFor: [],
			models: checked && connected?.models?.length ? connected.models.length : null,
			setAside: aside.length ? { agents: aside, payWith: "key" } : null,
		});
	}
	for (const provider of KEY_ORDER) {
		const key = inputs.keys.find(one => one.provider === provider);
		// The agent on the account's models runs on a key only where the key offers it a model (`hostedCatalog`).
		const offersModel = (harness: HarnessId) =>
			!usesAccountModels(harness) ||
			(key !== undefined && (hostedCatalog(harness, [key])?.models.some(model => model.id !== "default") ?? false));
		const could = key?.ok
			? HARNESS_DISPLAY_ORDER.filter(harness => keyProviders(harness).includes(provider) && offersModel(harness))
			: [];
		const serves = could.filter(harness => payWithLets(harness, "key", inputs));
		const aside = could.filter(harness => !serves.includes(harness));
		// Behind a plan that pays for the agent's default, the key is that plan's backup (`paidBy`'s `backup`).
		const backsUp = (harness: HarnessId) => {
			const payer = paidBy(harness, undefined, "hosted", inputs);
			return payer?.plan === true && payer.backup === provider;
		};
		const backupFor = serves.filter(backsUp);
		const runs = serves.filter(harness => !backupFor.includes(harness));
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
			machinesOffered: inputs.machinesOffered ?? true,
			backupFor,
			models: key?.ok && key.models?.length ? key.models.length : null,
			setAside: aside.length ? { agents: aside, payWith: "plan" } : null,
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
 * What a connected row says it is for: "Used by Windlass" and quietly "Also runs Codex · 2 models on this key" on the
 * row behind the run line; "Runs Claude Code and OpenCode" on any other, which claims no use; "Backup for Claude Code
 * when the plan can't pay" on a key behind a plan; "Runs Windlass on your own machines only" where a plan pays nowhere
 * else, or "Pays only on your own machines" where none of them has an agent it pays for. Where the deployment pairs no
 * machines, such a plan says the server's plan-off sentence (`PLAN_OFF`) instead.
 */
export function usedByWords(row: CredentialRow): { used: string; also: string[] } | null {
	// A plan whose last check failed: the server's sentence for it, said where it is checked or reconnected.
	if (row.state === "bad" && row.kind === "plan")
		return { used: planCheckFailed(row.provider as PlanProvider, ""), also: [] };
	if (row.state !== "on") return null;
	const models =
		row.models === null
			? null
			: `${row.models === 1 ? "1 model" : `${row.models} models`} on this ${row.kind === "plan" ? "plan" : "key"}`;
	const backup = row.backupFor.length ? `Backup for ${agentNames(row.backupFor)} when the plan can't pay` : null;
	const aside = row.setAside
		? `Not used for ${agentNames(row.setAside.agents)}: Pay with is “${row.setAside.payWith === "key" ? "Key only" : "Plan only"}”, which you can change${CHANGE_PAY_WITH}`
		: null;
	/** The quiet parts after the lead, in one order: the other agents, the backup, the choice that sets it aside, and the model count last. */
	const quiet = (...parts: (string | null)[]) => [...parts, models].filter((part): part is string => !!part);
	if (row.machineOnly && !row.machinesOffered) return { used: clause(PLAN_OFF), also: quiet(aside) };
	const runs = row.runs.length ? row.runs : row.onMachines;
	const where = row.runs.length ? "" : " on your own machines only";
	if (!runs.length) {
		if (backup) return { used: backup, also: quiet(aside) };
		if (row.machineOnly) return { used: "Pays only on your own machines", also: quiet(aside) };
		return aside ? { used: aside, also: quiet() } : null;
	}
	if (!row.usedBy) return { used: `Runs ${agentNames(runs)}${where}`, also: quiet(backup, aside) };
	const others = runs.filter(harness => harness !== row.usedBy);
	return {
		used: `Used by ${HARNESS_NAMES[row.usedBy]}${where}`,
		also: quiet(others.length ? `Also runs ${agentNames(others)}` : null, backup, aside),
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
	if (plan && unpaid && ["invalid", "check-failed", "machines-only"].includes(unpaid.cause)) return `plan-${plan}`;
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
	/** Paying: what pays ("Anthropic key"); else the server's refusal, without its closing period (`whyUnpaid`). */
	paid: { words: string; paying: boolean } | null;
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
	// Why, for this model, in the server's words: a cell judges the agent's default, which can differ.
	const why = whyUnpaid(agent, model ?? undefined, place, inputs, now)?.words ?? cell.why;
	return {
		paid: { words: why ?? clause(hostedKeyMessage(agent, model ?? undefined, inputs.plans.allowed)), paying: false },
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
	if (paid?.paying) said = `, paid by ${/^(your|this|its) /.test(paid.words) ? paid.words : `your ${paid.words}`}`;
	else if (paid) said = `. ${paid.words}`;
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
	/** Whether the plan may pay where the choice applies (`planAllowedAt`): the turn's sentence offers it only then. */
	planMay: boolean;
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
				planMay: planAllowedAt(provider, inputs.plans.allowed, !hosted && plan !== null),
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
	// Where nothing pays, what the turn's start refuses with (`decidePayer`, the turn's key sentence) says what to do.
	const refusal = () => {
		const decision = decidePayer({
			rule: item,
			origin: "item",
			plan: row.plan && { ...row.plan, health: "ok", running: 0 },
			hasKey,
			cap: Number.POSITIVE_INFINITY,
			keyMessage: hostedKeyMessage(harness, undefined, row.planMay),
			at: now,
		});
		return "refuse" in decision ? decision.refuse : "";
	};
	if (item.payWith === "key") {
		if (hasKey) return said(`only your ${keyName} key pays. The plan is not used.`);
		return said(`it is set to key only, and no ${keyName} key is saved. ${refusal()}`);
	}
	if (!row.plan) {
		if (item.payWith === "plan") return said(`it is set to plan only, and no ${planName} can pay. ${refusal()}`);
		return hasKey
			? said(`no ${planName} can pay, so your ${keyName} key does.`)
			: said(`no ${planName} can pay. ${refusal()}`);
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
