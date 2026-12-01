/**
 * The Connections page's grid (screens/Connections.tsx): for each agent and each place it runs (Hosted, each paired
 * machine), what pays for it now and the one action that connects it. Hosted follows what pays as the server decides
 * it (`heldPaying`: a connected plan first, then a key where Pay with lets it); a machine follows its runner's report: an agent a plan can pay
 * for with no login of its own there (`paysWith`) pays as hosted, Pay with deciding. Pure: no React, no client.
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
	keyProviders,
	machineHarness,
	ownLoginPlan,
	WINDLASS_KEY_PROVIDERS,
	windlassKeyModels,
	windlassModels,
} from "../../../server/src/sandbox/harnesses.js";
import { narrowingChoice, payWithFor } from "../../../server/src/pay-with.js";
import {
	credentialsOf,
	hostedPayProblem,
	hostedPays,
	windlassCredentials,
	windlassRefusal,
} from "../../../server/src/sandbox/availability.js";
import { type Connections, type PayingAccount, hostedCredentialsOf } from "../../../server/src/paying.js";
import type { ListedProfile } from "../../../server/src/sandbox/availability.js";
import { standInModels } from "../../../server/src/account-models.js";
import { heldPaying } from "../../../server/src/factory/decide-run.js";
import type { ReportedHarness } from "./acp";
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
	/** Whether the deployment lets users pair machines (its info's `machines`): a refusal offers one only then. Absent: it does. */
	machinesOffered?: boolean;
	/** The saved Pay with choices: a hosted cell shows what they make pay, not the default. */
	payWith?: readonly PayWithChoice[];
}

/** The inputs as the server's account (`PayingAccount`), which `whatPays` and decideRun decide from. */
export function payingAccount(inputs: ConnectionInputs & { hostedProfile?: ListedProfile }): PayingAccount {
	return {
		keys: inputs.keys,
		// The ChatGPT plan's row is the sign-in's: listed while it is connected, and while its check failed (`ok` false,
		// which `chatgpt` leaves out), so that a run is refused under decision A as the server refuses it.
		plans: inputs.plans.plans.filter(plan => plan.provider !== "openai" || inputs.chatgpt || !plan.ok),
		plansAllowed: inputs.plans.allowed,
		payWith: inputs.payWith ?? [],
		machinesOffered: inputs.machinesOffered ?? true,
		...(inputs.hostedProfile && { hostedProfile: inputs.hostedProfile }),
	};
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
	 * Where nothing pays though something is connected: why, in the few words a run line says (`paidByWords`), and the
	 * sentence launch and the turn refuse with, as this page says it (`why`).
	 */
	unpaid?: { words: string; why: string };
	/**
	 * A machine's agent that can keep a login of its own there (`ownMachineLogin`): "offered" while the account's plan
	 * or key pays, "kept" while that login does. The cell offers the other way, on the machine `machineId`.
	 */
	ownLogin?: { state: "offered" | "kept"; machineId: string };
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

/** The id of an agent's cell at a place: what a disabled agent in the composer links to (`/connections#claude-hosted`). */
export const cellId = (harness: HarnessId, place: ConnectionPlace) => `${harness}-${place}`;

/**
 * The connected plans as hosted turns read them (the server's `hostedCredentialsOf`): usable ones where the account may
 * use plans; one stopped, failing its check or left out by plans being off pays for nothing, but is connected.
 */
export function planCredentials(plans: ModelPlans): HostedCredential[] {
	return hostedCredentialsOf([], plans.plans, plans.allowed);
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
 * What the account connected, as the server's checks read it (`readConnections`): what pays on
 * Hosted, the ChatGPT sign-in with whether this user may pay with plans there, the machines and the hosted profiles.
 */
export function connectionsOf(
	inputs: ConnectionInputs,
	machines: readonly MachineSummary[],
	hosted: Connections["hosted"],
): Connections {
	const stopped = inputs.plans.plans.some(plan => plan.provider === "openai" && plan.ok && plan.health === "invalid");
	return {
		credentials: hostedCredentialsFrom(inputs),
		chatgpt: { connected: inputs.chatgpt, plansAllowed: inputs.plans.allowed, ...(stopped && { stopped: true }) },
		machines,
		hosted,
		...(inputs.payWith && { payWith: inputs.payWith }),
	};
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

/**
 * An agent on Hosted: what pays for its default model there, as launch and the turn decide it (availability.ts
 * `windlassRefusal` for Windlass; `hostedPays`, Pay with applied, for the others), or why nothing does, or what to
 * connect.
 */
export function hostedCell(
	harness: HarnessId,
	inputs: ConnectionInputs,
	now = Date.now(),
	/** Windlass on a machine: the ChatGPT sign-in pays there whatever Hosted allows (`chatgptPays`). */
	onMachine = false,
): ConnectionCell {
	const id = cellId(harness, "hosted");
	const ownKeys = (harness === "windlass" ? WINDLASS_KEY_PROVIDERS : keyProviders(harness)).filter(provider =>
		inputs.keys.some(key => key.provider === provider),
	);
	const okKeys = inputs.keys.filter(key => key.ok && ownKeys.includes(key.provider));
	if (harness === "windlass") {
		const paying = windlassCredentials(connectionsOf(inputs, [], null), onMachine, inputs.machinesOffered ?? true);
		// Pay with: "Key only" sets the plan aside, "Plan only" the keys.
		const narrowed = narrowingChoice(inputs.payWith, harness);
		if (paying.chatgpt && narrowed !== "key")
			return withHealth(
				{
					id,
					state: "plan",
					label: PLAN_NAMES.openai,
					detail:
						okKeys.length && narrowed !== "plan" ? `Keys too: ${keyNames(okKeys.map(key => key.provider))}` : null,
					action: null,
				},
				inputs.plans.plans.find(one => one.provider === "openai"),
				now,
			);
		// Only a key that gives Windlass a model pays for it (`windlassKeyModels`), for the model the keys' list starts on
		// (`windlassModels`), as decideRun holds Pay with (`heldPaying`): with nothing saved, a ChatGPT plan that is
		// connected but cannot pay holds back the OpenAI key's models.
		const modelKeys = narrowed === "plan" ? [] : okKeys.filter(key => windlassKeyModels([key]).length > 0);
		const keyModel = modelKeys.length ? windlassModels(standInModels("signed-out"), modelKeys).defaultModel : null;
		const keysPay =
			keyModel !== null &&
			!(
				"refused" in
				heldPaying(payingAccount(inputs), {
					agent: harness,
					place: onMachine ? { kind: "machine" } : { kind: "hosted" },
					model: keyModel,
				})
			);
		if (keysPay)
			return {
				id,
				state: "key",
				label: "Your keys",
				detail: keyNames(modelKeys.map(key => key.provider)),
				action: null,
			};
		const why = windlassRefusal(paying, undefined, { onConnections: true }) ?? "";
		if (paying.chatgptStopped)
			return withHealth(
				{
					id,
					state: "bad",
					label: PLAN_NAMES.openai,
					detail: null,
					action: null,
					unpaid: { words: "its plan stopped working", why },
				},
				inputs.plans.plans.find(one => one.provider === "openai"),
				now,
			);
		if (paying.chatgptOff)
			return {
				id,
				state: "none",
				label: "Plan not enabled here",
				detail: null,
				action: { kind: "key", provider: "openai" },
				unpaid: { words: "your ChatGPT plan is not enabled here", why },
			};
		if (okKeys.length)
			return {
				id,
				state: "none",
				label: "No model on your keys",
				detail: keyNames(okKeys.map(key => key.provider)),
				action: { kind: "key", provider: "openai" },
				unpaid: { words: "your keys give it no model", why },
			};
	} else {
		const credentials = credentialsOf(hostedCredentialsFrom(inputs), inputs.payWith);
		const pays = hostedPays(harness, undefined, credentials);
		const rule = payWithFor(inputs.payWith ?? [], harness, "item", okKeys.length > 0);
		const provider = planProvidersOf(harness).find(one => credentials.plans?.includes(one));
		if (pays === "plan" && provider) {
			const plan = inputs.plans.plans.find(one => one.provider === provider);
			const backup = rule.payWith === "plan-then-key" ? okKeys[0] : undefined;
			return withHealth(
				{
					id,
					state: "plan",
					label: PLAN_NAMES[provider],
					detail: backup ? `Key …${backup.last4} as backup` : (plan?.account ?? null),
					action: null,
				},
				plan,
				now,
			);
		}
		// The key `hostedPayer` would pick for the default model, as the turn's `keyFor` does.
		const keyPayer = hostedPayer(
			harness,
			undefined,
			hostedCredentialsFrom(inputs).filter(one => !one.plan),
		);
		if (pays === "key" && keyPayer) {
			const key = okKeys.find(one => one.provider === keyPayer.provider);
			return {
				id,
				state: "key",
				label: `${SOURCE_NAMES[keyPayer.provider]} key`,
				detail: key ? `…${key.last4}` : null,
				action: null,
			};
		}
		// Nothing pays though something is connected: the sentence launch and the turn refuse with.
		const why = hostedPayProblem(harness, credentials, inputs.plans.allowed, undefined, { onConnections: true });
		const stopped = planProvidersOf(harness).find(one => credentials.stopped?.includes(one));
		// The saved choice, not the rule: an agent no plan pays for always pays with a key, and chose nothing.
		const narrowed = narrowingChoice(inputs.payWith, harness);
		if (why && narrowed === "key")
			return {
				id,
				state: "none",
				label: "Set to key only",
				detail: null,
				action: { kind: "key", provider: keyProviders(harness)[0] ?? "openai" },
				unpaid: { words: "it is set to pay with a key only, and none is saved", why },
			};
		if (why && stopped)
			return withHealth(
				{
					id,
					state: "bad",
					label: PLAN_NAMES[stopped],
					detail: null,
					action: null,
					unpaid: { words: "its plan stopped working", why },
				},
				inputs.plans.plans.find(one => one.provider === stopped),
				now,
			);
		if (why && narrowed === "plan" && okKeys.length)
			return {
				id,
				state: "none",
				label: "Set to plan only",
				detail: null,
				action: connectAction(harness, inputs),
				unpaid: { words: "it is set to pay with its plan only, and none can pay", why },
			};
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

/** The account a login kept on the machine (`ownLoginPlan`) is of. */
const OWN_LOGIN_ACCOUNTS: Record<PlanProvider, string> = { anthropic: "Claude account", openai: "ChatGPT account" };

/** How a machine's agent signs in there, in a few words. */
function machineMethodWords(entry: ReportedHarness): string | null {
	if (entry.machineMethod === "chatgpt") return "ChatGPT";
	if (entry.machineMethod === "api-key") return "its own API key";
	if (entry.machineProviders?.length) return entry.machineProviders.join(", ");
	const plan = ownLoginPlan(entry.id);
	return plan ? OWN_LOGIN_ACCOUNTS[plan] : null;
}

/** An agent on a machine, from its runner's report: its own sign-in, the owner's key, or what to do there. */
export function machineCell(
	harness: HarnessId,
	machine: MachineSummary,
	hosted: ConnectionCell,
	inputs?: ConnectionInputs,
	now = Date.now(),
): ConnectionCell {
	const id = cellId(harness, machine.machineId);
	// Windlass on a machine runs on the same models as hosted: the ChatGPT sign-in or the account's keys, though the
	// sign-in pays there where Hosted does not let it (`chatgptPays`). A cell that follows Hosted leaves its connect to
	// the Hosted cell beside it: one action per agent.
	if (harness === "windlass") {
		const here = inputs ? hostedCell(harness, inputs, now, true) : hosted;
		return here.state === hosted.state && here.label === hosted.label
			? { ...hosted, id, detail: "Same as Hosted", action: null }
			: { ...here, id };
	}
	const entry = machine.harnesses?.find(one => one.id === harness);
	if (!entry) return { id, state: "absent", label: "Not on this machine", detail: null, action: { kind: "machines" } };
	const ownLogin = machineHarness(harness)?.ownMachineLogin === true;
	// No login of its own there: Pay with decides as hosted (agent-session.ts `machinePaysWith`). A login kept on the
	// machine wins for that machine.
	// The listing says what pays there, Pay with applied (`listedPaying`), and the launch judges it: where it differs
	// from Hosted (the ChatGPT plan pays on a machine where Hosted plans are off), it says so rather than follow Hosted.
	const offered = ownLogin && { ownLogin: { state: "offered" as const, machineId: machine.machineId } };
	const hostedPays = hosted.state === "plan" || hosted.state === "key";
	if (entry.paysWith && entry.signIn === "token" && !hostedPays) {
		const plan = entry.method === "chatgpt" ? "openai" : entry.method === "subscription" ? "anthropic" : null;
		return plan
			? { id, state: "plan", label: PLAN_NAMES[plan], detail: null, action: null, ...offered }
			: { id, state: "key", label: "Your key", detail: keyNames(entry.platformKeys ?? []), action: null, ...offered };
	}
	// The listing says nothing pays there though Hosted does (a runner that relays no keys): the launch refuses it there.
	if (entry.paysWith && entry.signIn !== "token" && hostedPays)
		return { id, state: "none", label: "Not connected", detail: null, action: null, ...offered };
	if (entry.paysWith)
		return { ...hosted, id, detail: hosted.state === "none" ? null : "Same as Hosted", action: null, ...offered };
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
 * What pays for `harness` at `place`, in the words its Connections cell uses. The run line, a plan's parts and the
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
	const cell = place === "hosted" ? hosted : machineCell(harness, place, hosted, inputs, now);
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
			return { words: cell.unpaid?.words ?? "its key failed its check", paying: false };
		case "none":
			return { words: cell.unpaid?.words ?? "nothing connected pays for it", paying: false };
		case "unknown":
			return { words: "its sign-in there is not checked", paying: false };
		default:
			return null;
	}
}

/** What the Hosted cell says when nothing on Windlass pays for the agent but a login is kept on one of the machines. */
export const HOSTED_NEEDS_WINDLASS = (harness: HarnessId) =>
	`Hosted ${machineHarness(harness)?.name ?? harness} needs your plan or a key on Windlass.`;

/**
 * The Hosted cell beside machines: where nothing on Windlass pays for an agent (no plan, no key) while a login of its
 * own is kept on one of the machines, it says plainly that the machine's login does not serve Hosted.
 */
export function withMachineLoginNote(
	cell: ConnectionCell,
	harness: HarnessId,
	machines: readonly MachineSummary[],
): ConnectionCell {
	if (cell.state !== "none" || !machineHarness(harness)?.ownMachineLogin) return cell;
	const kept = machines.some(machine => machineCell(harness, machine, cell).ownLogin?.state === "kept");
	return kept ? { ...cell, detail: HOSTED_NEEDS_WINDLASS(harness) } : cell;
}

/**
 * Whether any agent can run anywhere yet: a plan, a checked key, the ChatGPT sign-in, or a machine's signed-in agent.
 * A plan that is connected but held (its check failed, or plans are off here) runs nothing.
 */
export function anyAgentConnected(inputs: ConnectionInputs, machines: readonly MachineSummary[]): boolean {
	return (
		inputs.chatgpt ||
		hostedCredentialsFrom(inputs).some(one => !one.held) ||
		machines.some(machine => machine.harnesses?.some(entry => entry.signIn === "token"))
	);
}
