/**
 * What pays for a turn, as one pure answer: for an account's keys, plans and Pay with choices, an agent and a place,
 * what the launch check (`availability`, `windlassRefusal`) and then the turn's start decide: what pays, that the turn
 * waits or asks, or why nothing pays. The rule itself is pay-with.ts (`turnPayerDecision`, `payerUnder`,
 * `machinePaysWith`), which the user actor's turn payer (`payerOf`) and agent-session.ts call too; this module reads
 * an account the way they do and calls it, so the answer cannot drift from what runs. The Connections page and its
 * agreement test ask `whatPays`.
 *
 * What `whatPays` does not model, so that nobody takes it for the whole launch: Windlass with no model named (the
 * caller names the model the server lists at the place); hosted OpenCode's "default" model, which the turn swaps for
 * its catalog's default; the plan's parallel-turn cap (no turn is running) and the person's "use my key" this once
 * (`keyOnce`); a turn pinned to a credential, or paused and resumed; demo accounts and environment builds, which pay
 * for nothing; and which relayed key the runner picks for OpenCode's default model on a machine.
 *
 * Browser-safe: it imports only the contract, pay-with.ts and the sandbox's harness and availability rules.
 */
import type {
	HarnessId,
	MachineSummary,
	ModelPlanStatus,
	ModelProvider,
	ModelProviderStatus,
	PayWithChoice,
	PlanProvider,
	TurnOrigin,
} from "./contract.js";
import {
	PAY_WITH_HARNESSES,
	type PayRule,
	payWithFor,
	type TurnPayerAnswer,
	type TurnPayerContext,
	type TurnPlan,
	type Via,
	planPays,
	turnPayerDecision,
} from "./pay-with.js";
import {
	type HostedProfile,
	type Role,
	availability,
	credentialsOf,
	refusalText,
	windlassCredentials,
	windlassRefusal,
} from "./sandbox/availability.js";
import {
	type ChatgptSignIn,
	type HostedCredential,
	harnessName,
	machineHarness,
	machinePayerProblem,
	planAllowedAt,
	planProviders,
	selectedKey,
} from "./sandbox/harnesses.js";

/** What the account connected, as the launch's checks read it (`readConnections`). */
export interface Connections {
	/** The plans and keys that pay on Hosted (`hostedCredentials`: plans only where the user may use them). */
	credentials: readonly HostedCredential[];
	chatgpt: ChatgptSignIn;
	machines: readonly MachineSummary[];
	/** The deployment's hosted profile, as listed (`sandboxes.profile()`); null where it runs no hosted sandboxes. */
	hosted: HostedProfile | null;
	/** Connections → Pay with. Absent: the defaults. */
	payWith?: readonly PayWithChoice[];
}

// ---- an account, as the server reads it (the rule itself is pay-with.ts `turnPayerDecision`) ---------------------

/** What the account connected, in the server's own shapes (`providerStatuses`, `planStatuses`, `readPayWith`). */
export interface PayingAccount {
	keys: readonly ModelProviderStatus[];
	plans: readonly ModelPlanStatus[];
	/** Whether this user may pay with plans on Hosted (`plansAllowed`, `WLP_PLAN_USERS`). */
	plansAllowed: boolean;
	payWith: readonly PayWithChoice[];
	/** Whether the deployment lets users pair machines: a refusal offers one only then. */
	machinesOffered: boolean;
	/**
	 * The deployment's hosted profile (`sandboxes.profiles()`), null where it has none. Absent (not read yet): a hosted
	 * agent's launch check is not judged, only what its turn would pay with.
	 */
	hostedProfile?: HostedProfile | null;
}

/**
 * The account as an item keeps it between inventories: only what `whatPays` reads. No key's last digits, no plan's
 * account name, usage windows or sighting times, and a check's time only as whether there was one, so a check or a
 * relay's sighting does not rewrite every item.
 */
export function payerView(account: PayingAccount): PayingAccount {
	const checked = (at: number | null) => (at === null ? null : 0);
	return {
		...account,
		keys: account.keys.map(({ provider, ok, checkedAt, models, windlassModels }) => ({
			provider,
			ok,
			last4: "",
			addedAt: 0,
			checkedAt: checked(checkedAt),
			...(models && { models }),
			...(windlassModels && { windlassModels }),
		})),
		plans: account.plans.map(plan => ({
			...plan,
			account: null,
			addedAt: 0,
			checkedAt: checked(plan.checkedAt),
			windows: [],
			healthAt: null,
		})),
	};
}

/**
 * What pays on Hosted (credentials/index.ts `hostedCredentials`): checked keys, and usable plans where plans are on.
 * Every other connected plan is listed too, paying for nothing (`canPayWith`): one that stopped working (`stopped`,
 * which a refusal names), and one whose check failed or that plans being off leave out (`held`). A connected plan holds
 * its agent's key back where nothing is saved under Pay with (`planConnected`).
 */
export function hostedCredentialsOf(
	keys: readonly ModelProviderStatus[],
	plans: readonly ModelPlanStatus[],
	plansAllowed: boolean,
): HostedCredential[] {
	return [
		...keys.filter(k => k.ok),
		...plans.map(p => ({
			provider: p.provider,
			plan: true as const,
			checkedAt: p.checkedAt,
			models: p.models,
			...(!plansAllowed || !p.ok ? { held: true as const } : p.health === "invalid" && { stopped: true as const }),
		})),
	];
}

/** Whether the ChatGPT plan is connected and usable (credentials/plans.ts `chatgptPlanUsable`, `USABLE_PLAN`). */
/** The launch codes that say nothing pays for Windlass by its plan's own state (availability.ts `windlassPayer`). */
const WINDLASS_UNPAID: readonly string[] = ["windlass_not_connected", "chatgpt_plan_off", "plan_stopped"];

const chatgptUsable = (account: PayingAccount) => account.plans.some(p => p.provider === "openai" && p.ok);

/** What a turn's start would read for this account at a place (user-payer.ts `payerContext`; no key chosen once). */
export function turnContextOf(account: PayingAccount, onMachine: boolean, at: number): TurnPayerContext {
	const okKeys = account.keys.filter(k => k.ok);
	const usable = (provider: PlanProvider): TurnPlan | null => {
		if (!planAllowedAt(provider, account.plansAllowed, onMachine)) return null;
		const plan = account.plans.find(p => p.provider === provider && p.ok);
		return plan ? { ...plan, generation: "" } : null;
	};
	return {
		choices: account.payWith,
		keys: okKeys.map(k => ({ provider: k.provider, generation: "" })),
		offers: okKeys,
		plans: new Map([
			["anthropic", usable("anthropic")],
			["openai", usable("openai")],
		]),
		at,
	};
}

// ---- what pays: the launch, then the turn -------------------------------------------------------------------------

/** Where nothing pays for a reason the account can act on: a plan that stopped working, failed its check, pays only on the user's machines here, or a Pay with choice that leaves nothing. */
export type UnpaidCause = "invalid" | "check-failed" | "machines-only" | "choice" | "other";

export type Paying =
	/** `machine`: the agent's own sign-in on that machine. `backup`: the key Pay with turns to once the plan cannot. */
	| { pays: { provider: ModelProvider; plan?: true } | "machine"; backup?: ModelProvider }
	/** A limited plan (or one at its cap) the item waits for: its sentence. */
	| { waits: string; plan: PlanProvider; backup?: ModelProvider }
	/** `plan`: the plan the question is about, whose limit or stop makes it ask. */
	| { asks: string; plan?: PlanProvider }
	/** The sentence the person is shown, from the step that refuses (the launch check, or the turn's start). */
	| {
			refused: string;
			at: "launch" | "turn";
			cause: UnpaidCause;
			/** The launch check's rule where it refused (`availability`): what the place itself cannot do, or what pays. */
			code?: string;
	  };

export interface PayingAsk {
	agent: HarnessId;
	/** On a machine, without the machine: what pays through the platform there (no launch check, no own login). */
	place: { kind: "hosted" } | { kind: "machine"; machine?: MachineSummary };
	/** The model as the turn would run it; absent, the agent's default (`default`). Windlass's comes from its list there. */
	model?: string;
	origin?: TurnOrigin;
	role?: Role;
	at?: number;
	/** Windlass's launch sentence as the Connections page says it, which does not send the person to that page. */
	onConnections?: boolean;
	/** Pay with held to one payer, as decideRun asks: only the plan, or only the key. Absent: Pay with as saved. */
	via?: Via;
}

/** Why nothing pays for `agent`, in terms of what the account connected. */
function causeOf(
	account: PayingAccount,
	agent: HarnessId,
	via: Via | undefined,
	onMachine: boolean,
	rule?: PayRule,
): UnpaidCause {
	const [provider] = planProviders(agent);
	if (!provider || !planPays(agent, via)) return "other";
	const connected = account.plans.find(p => p.provider === provider);
	if (connected && planAllowedAt(provider, account.plansAllowed, onMachine)) {
		if (!connected.ok) return "check-failed";
		if (connected.health === "invalid") return "invalid";
	}
	if (
		connected?.ok &&
		!onMachine &&
		!planAllowedAt(provider, account.plansAllowed, false) &&
		planAllowedAt(provider, account.plansAllowed, true)
	)
		return "machines-only";
	if (rule && PAY_WITH_HARNESSES.includes(agent) && rule.payWith !== "plan-then-key") return "choice";
	return "other";
}

/** A turn's answer as `Paying`, with the backup key where Pay with turns to it once the plan cannot. */
function fromTurn(
	account: PayingAccount,
	agent: HarnessId,
	via: Via | undefined,
	onMachine: boolean,
	answer: TurnPayerAnswer,
): Paying {
	const { decision, ref, rule, key, plan } = answer;
	// A backup pays by itself once the plan cannot; a key offered only at the limit is not one.
	const backs = rule.payWith === "plan-then-key" && !rule.keyAtLimitOnly && key;
	if ("pay" in decision && ref) {
		const pays = { provider: ref.provider, ...(ref.plan && { plan: true as const }) };
		return { pays, ...(ref.plan && backs && { backup: key.provider }) };
	}
	if ("wait" in decision)
		return { waits: decision.wait.sentence, plan: plan ?? "openai", ...(backs && { backup: key.provider }) };
	if ("ask" in decision) return { asks: decision.ask.sentence, ...(plan && { plan }) };
	const refused = "refuse" in decision ? decision.refuse : "Nothing can pay for this turn.";
	return { refused, at: "turn", cause: causeOf(account, agent, via, onMachine, rule) };
}

/**
 * Whether Pay with decides a machine agent's turns, read from the machine as the server lists it (`listedPaying`):
 * it marks `paysWith` exactly where the runner's own report leaves Pay with to decide (`machinePaysWith`: a plan agent
 * with no login of its own there).
 */
export const listedPaysWith = (entry: { paysWith?: true } | undefined): boolean => entry?.paysWith === true;

/**
 * What pays for `agent` at a place for this account, as the server decides it today: the launch check with the inputs
 * the launch passes (user.ts `createSession`: Windlass's `windlassCredentials`; a hosted agent the plans and keys that
 * pay on Hosted; a machine agent the machine as the server lists it), then Windlass's model's payer
 * (`windlassRefusal`), then the turn's start: Pay with (`turnPayerDecision`), a machine agent with a login of its own
 * by that login. A place "machine" with no machine judges what pays through the platform there: the turn only.
 */
export function whatPays(account: PayingAccount, ask: PayingAsk): Paying {
	const { agent, place, via } = ask;
	// Held to one payer: Pay with for this agent says only that one, for the launch check and the turn alike.
	if (via)
		account = {
			...account,
			payWith: account.payWith.map(one =>
				one.harness === agent ? { ...one, payWith: via, updatedAt: one.updatedAt ?? 0 } : one,
			),
		};
	const onMachine = place.kind === "machine";
	const machine = place.kind === "machine" ? place.machine : undefined;
	const model = ask.model ?? "default";
	const origin = ask.origin ?? "item";
	const role = ask.role ?? "quick";
	const at = ask.at ?? Date.now();
	const credentials = hostedCredentialsOf(account.keys, account.plans, account.plansAllowed);
	const stopped = account.plans.some(p => p.provider === "openai" && p.ok && p.health === "invalid");
	const signIn = { connected: chatgptUsable(account), plansAllowed: account.plansAllowed, ...(stopped && { stopped }) };
	const windlass = !machineHarness(agent);
	const windlassPaying = windlassCredentials(
		{ credentials, chatgpt: signIn, payWith: account.payWith },
		onMachine,
		account.machinesOffered,
		via,
	);
	/** Windlass's refusal, in the Connections page's form where asked (it does not send the person to that page). */
	const windlassSays = (asked?: string) =>
		windlassRefusal(windlassPaying, asked, { onConnections: !!ask.onConnections });
	const refused = (sentence: string, step: "launch" | "turn", rule?: PayRule, code?: string): Paying => ({
		refused: sentence,
		at: step,
		cause: causeOf(account, agent, via, onMachine, rule),
		...(code && { code }),
	});
	const turn = () =>
		turnPayerDecision(turnContextOf(account, onMachine, at), {
			harness: agent,
			model,
			origin,
			plansAllowed: account.plansAllowed,
			onMachine,
			running: 0,
			cap: Number.POSITIVE_INFINITY,
			keyOnce: false,
			...(via && { via }),
			planConnected: account.plans.some(p => planProviders(agent).includes(p.provider)),
		});

	// The launch check, as the launch passes it.
	const judgedHosted = place.kind === "hosted" && account.hostedProfile !== undefined;
	if (machine || judgedHosted) {
		const verdict = availability({
			agent,
			role,
			place: machine ? { kind: "machine", machine } : { kind: "hosted", profile: account.hostedProfile ?? null },
			// As user.ts `makeSession` passes them: the person's Pay with applied on Hosted, and named on a machine.
			// On a machine the listing says what pays; a plan that stopped working is still named as the cause.
			credentials: windlass
				? windlassPaying
				: credentialsOf(machine ? credentials.filter(one => one.plan && one.stopped) : credentials, account.payWith),
			repo: false,
		});
		if (!verdict.ok) {
			// A saved "Key only" or "Plan only" that leaves nothing is the cause at launch as at the turn.
			const rule = verdict.code === "nothing_pays" ? payWithFor(account.payWith, agent, origin, true) : undefined;
			// Windlass's payment rules, said in the form asked for; every other rule as the launch says it.
			const own = windlass && (rule || WINDLASS_UNPAID.includes(verdict.code));
			return refused((own && windlassSays(ask.model)) || refusalText(verdict), "launch", rule, verdict.code);
		}
	}

	// Windlass's model's payer, judged once the model is known (`windlassLaunchRefusal`).
	const unpaid = windlass && windlassSays(ask.model);
	if (unpaid) return refused(unpaid, "launch", payWithFor(account.payWith, agent, origin, true));

	if (place.kind === "hosted") return fromTurn(account, agent, via, false, turn());

	// Pay with decides for a plan agent with no login of its own there (`listedPaysWith`).
	const entry = machine?.harnesses?.find(h => h.id === agent);
	if (machine && entry && !listedPaysWith(entry)) {
		// Any other agent, as the turn decides it (agent-session.ts `turnCredential`): its sign-in there must be able to
		// run the model (`machinePayerProblem`, which a person's session reaches where the launch does not judge the
		// sign-in); a Settings key relayed there pays for the provider the model names; else its own sign-in.
		const keys = entry.platformKeys ?? [];
		const problem = machinePayerProblem(entry, model, keys, origin === "item" ? machine.name : undefined);
		if (problem) return refused(problem, "turn");
		const provider =
			selectedKey(agent, model, keys) ??
			// An agent no plan pays for (its models name their key's provider: OpenCode), on its default model with no
			// login of its own there: the runner picks one of the relayed keys' providers (`openCodeDefault`); which one
			// is the runner's, so the first is said.
			(!planProviders(agent).length && model === "default" && !entry.machineSignIns?.length ? keys[0] : undefined);
		return provider ? { pays: { provider } } : { pays: "machine" };
	}
	// No machine named, or the agent not on it: what pays through the platform on a machine, the turn's rule alone.
	if (!PAY_WITH_HARNESSES.includes(agent))
		return refused(`${harnessName(agent)} pays with its own sign-in on a machine, which none here has.`, "turn");
	return fromTurn(account, agent, via, true, turn());
}
