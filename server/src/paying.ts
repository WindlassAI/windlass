/**
 * What pays for a turn, as one pure answer: for an account's keys, plans and Pay with choices, an agent and a place,
 * what the launch check (`availability`, `windlassRefusal`) and then the turn's start (`turnPayerDecision`, the rule
 * `payerOf` applies; on a machine the ChatGPT plan's own rule and `machinePaysWith`) decide: what pays, that the turn
 * waits or asks, or why nothing pays. The user actor's turn payer (`payerOf`) and agent-session.ts's machine rule
 * (`machinePaysWith`) call the parts here, so the answer cannot drift from what runs; the Connections page and its
 * agreement test ask `whatPays` itself.
 *
 * What `whatPays` does not model, so that nobody takes it for the whole launch: the profile a launch is asked for (it
 * judges the place's profiles, the first that can run); Windlass with no model named (the caller names the model the
 * server lists at the place); hosted OpenCode's "default" model, which the turn swaps for its catalog's default; the
 * plan's parallel-turn cap (no turn is running) and the person's "use my key" this once (`keyOnce`); an item filed
 * from another surface (`filer`); a turn pinned to a credential, or paused and resumed; demo accounts and environment
 * builds, which pay for nothing; and which relayed key the runner picks for OpenCode's default model on a machine.
 *
 * Browser-safe: it imports only the contract, pay-with.ts and the sandbox's harness and availability rules.
 */
import type {
	CredentialRef,
	HarnessId,
	ItemFiler,
	MachineSummary,
	ModelPlanStatus,
	ModelProvider,
	ModelProviderStatus,
	PayWithChoice,
	PlanProvider,
	TurnOrigin,
} from "./contract.js";
import { decidePayer, PAY_WITH_HARNESSES, type PayerDecision, type PayRule, payWithFor, planPays } from "./pay-with.js";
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
	type CheckedProvider,
	type HostedCredential,
	chatgptPays,
	hostedKeyMessage,
	hostedPayer,
	harnessName,
	machineHarness,
	machinePayerProblem,
	planAllowedAt,
	planProviders,
	selectedKey,
	windlassKeyModel,
	windlassProvider,
} from "./sandbox/harnesses.js";

// ---- the turn's start: Pay with, from what the turn read ---------------------------------------------------------

/** A plan as the turn reads it (credentials/plans.ts `usablePlan`): usable, and allowed where the turn runs. */
export type TurnPlan = ModelPlanStatus & { generation: string };

/** What a turn's start reads once (user-payer.ts `payerContext`). */
export interface TurnPayerContext {
	choices: readonly PayWithChoice[];
	plans: ReadonlyMap<PlanProvider, TurnPlan | null>;
	keys: readonly CredentialRef[];
	/** The checked keys' models: whether a key offers Windlass's model in its `openai/` version. */
	offers: readonly CheckedProvider[];
	at: number;
}

/** One turn: its agent and model, where it runs, and what the actor knows about it that the context does not. */
export interface TurnPayerAsk {
	harness: HarnessId;
	model: string;
	origin: TurnOrigin;
	/** Whether this user may pay with plans (`WLP_PLAN_USERS`): the key sentence offers a plan only where it may pay. */
	plansAllowed: boolean;
	onMachine: boolean;
	/** The turns the agent's plan pays for now, and the most it runs together (a plan agent's; Windlass's never count). */
	running: number;
	cap: number;
	filer?: ItemFiler;
	/** The person chose the key for this one turn. */
	keyOnce: boolean;
}

export interface TurnPayerAnswer {
	decision: PayerDecision;
	/** What pays, pinned: the plan or the key, for `pay`; null otherwise. */
	ref: CredentialRef | null;
	/** The plan this agent's turns could pay with, also when it does not pay. */
	plan: PlanProvider | null;
	rule: PayRule;
	/** The key that would pay instead of the plan, where one can. */
	key: CredentialRef | null;
	/** When the key pays in place of Windlass's ChatGPT plan: the key's version of the same model. */
	keyModel?: string;
	/** Whether the turn holds a place under the plan's parallel-turn cap: a plan agent's does. */
	capped: boolean;
}

/** The key that could pay for a turn of `model` instead of the plan, and the model it would run then. */
function keyFor(
	harness: HarnessId,
	model: string,
	context: TurnPayerContext,
): { key: CredentialRef; model?: string } | null {
	if (!machineHarness(harness)) {
		// Windlass: the OpenAI key runs the same model in its `openai/` version, where the key offers it.
		const keyModel = windlassKeyModel(model, context.offers);
		const key = keyModel ? context.keys.find(ref => ref.provider === "openai") : undefined;
		return key && keyModel ? { key, model: keyModel } : null;
	}
	const keyPayer = hostedPayer(
		harness as Exclude<HarnessId, "windlass">,
		model,
		context.keys.map(ref => ({ provider: ref.provider, checkedAt: null })),
	);
	const key = keyPayer ? context.keys.find(ref => ref.provider === keyPayer.provider) : undefined;
	return key ? { key } : null;
}

/** Pay with for one turn (user-payer.ts `payerOf` is this with what the actor holds). */
export function turnPayerDecision(context: TurnPayerContext, ask: TurnPayerAsk): TurnPayerAnswer {
	const { harness, model, origin, onMachine } = ask;
	const keyed = keyFor(harness, model, context);
	const key = keyed?.key ?? null;
	const capped = !!machineHarness(harness);
	const provider = planProviders(harness)[0] ?? null;
	const plan = provider ? (context.plans.get(provider) ?? null) : null;
	const rule = payWithFor(context.choices, harness, origin, key !== null);
	const decision = decidePayer({
		rule,
		origin,
		plan: plan && {
			provider: plan.provider,
			health: plan.health,
			limitedUntil: plan.limitedUntil,
			resetKnown: plan.resetKnown,
			running: capped ? ask.running : 0,
		},
		hasKey: key !== null,
		cap: capped ? ask.cap : Number.POSITIVE_INFINITY,
		filer: ask.filer,
		keyOnce: ask.keyOnce,
		// The agent's plan is offered only where it may pay at this place (a ChatGPT plan on a machine always may).
		keyMessage: hostedKeyMessage(
			harness,
			model,
			provider ? planAllowedAt(provider, ask.plansAllowed, onMachine) : ask.plansAllowed,
		),
		at: context.at,
	});
	let ref: CredentialRef | null = null;
	if ("pay" in decision && decision.pay === "plan" && plan)
		ref = { provider: plan.provider, generation: plan.generation, plan: true };
	if ("pay" in decision && decision.pay === "key") ref = key;
	return {
		decision,
		ref,
		plan: provider,
		rule,
		key,
		...(ref && !ref.plan && keyed?.model && { keyModel: keyed.model }),
		capped,
	};
}

/**
 * Whether Pay with decides a plan agent's turn on a machine, as it does hosted: a plan's token goes to the plan relay
 * there. Only a login of the agent's own kept on the machine wins (Claude Code's `windlass-runner login claude`).
 */
export function machinePaysWith(
	harness: HarnessId,
	offered: Pick<NonNullable<MachineSummary["harnesses"]>[number], "signIn"> | undefined,
): boolean {
	return PAY_WITH_HARNESSES.includes(harness) && offered?.signIn !== "token";
}

// ---- an account, as the server reads it -------------------------------------------------------------------------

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
	 * The deployment's hosted profiles (`sandboxes.profiles()`). Absent (not read yet): a hosted agent's launch check is
	 * not judged, only what its turn would pay with.
	 */
	hostedProfiles?: readonly HostedProfile[];
}

/** What pays on Hosted (credentials/index.ts `hostedCredentials`): checked keys, and usable plans where plans are on. */
export function hostedCredentialsOf(
	keys: readonly ModelProviderStatus[],
	plans: readonly ModelPlanStatus[],
	plansAllowed: boolean,
): HostedCredential[] {
	return [
		...keys.filter(k => k.ok),
		...(plansAllowed
			? plans
					.filter(p => p.ok)
					.map(p => ({ provider: p.provider, plan: true as const, checkedAt: p.checkedAt, models: p.models }))
			: []),
	];
}

/** Whether the ChatGPT plan is connected and usable (credentials/plans.ts `chatgptPlanUsable`, `USABLE_PLAN`). */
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
	| { asks: string }
	/** The sentence the person is shown, from the step that refuses (the launch check, or the turn's start). */
	| { refused: string; at: "launch" | "turn"; cause: UnpaidCause };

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
}

/** Why nothing pays for `agent`, in terms of what the account connected. */
function causeOf(
	account: PayingAccount,
	agent: HarnessId,
	model: string,
	onMachine: boolean,
	rule?: PayRule,
): UnpaidCause {
	const [provider] = planProviders(agent);
	if (!provider || !planPays(agent, model)) return "other";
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
	model: string,
	onMachine: boolean,
	answer: TurnPayerAnswer,
): Paying {
	const { decision, ref, rule, key, plan } = answer;
	if ("pay" in decision && ref) {
		const pays = { provider: ref.provider, ...(ref.plan && { plan: true as const }) };
		const backup = ref.plan && rule.payWith === "plan-then-key" && key ? { backup: key.provider } : {};
		return { pays, ...backup };
	}
	if ("wait" in decision) {
		const backup = rule.payWith === "plan-then-key" && key ? { backup: key.provider } : {};
		return { waits: decision.wait.sentence, plan: plan ?? "openai", ...backup };
	}
	if ("ask" in decision) return { asks: decision.ask.sentence };
	const refused = "refuse" in decision ? decision.refuse : "Nothing can pay for this turn.";
	return { refused, at: "turn", cause: causeOf(account, agent, model, onMachine, rule) };
}

/**
 * Hosted Windlass's ChatGPT models at the turn's start (agent-session.ts `chatgptPlanCredential`): Pay with's answer
 * where a key it chose pays ("answer"); else nothing where the sign-in has no usable generation or may not pay on
 * Hosted ("unpaid"); else Pay with's answer, or, with none, the plan itself ("plan").
 */
export function hostedChatgptStep(
	answer: Pick<TurnPayerAnswer, "decision" | "ref"> | null,
	generation: string | null,
	plansAllowed: boolean,
): "answer" | "unpaid" | "plan" {
	if (answer && payWithChoseKey(answer)) return "answer";
	if (!generation || !chatgptPays({ connected: true, plansAllowed }, false)) return "unpaid";
	return answer ? "answer" : "plan";
}

/** Whether Pay with's answer is a key it chose to pay ("use my key" this once, or the rule), whatever the plan could do. */
export const payWithChoseKey = (answer: Pick<TurnPayerAnswer, "decision" | "ref">): boolean =>
	"pay" in answer.decision && !!answer.ref && !answer.ref.plan;

/**
 * Whether the ChatGPT sign-in pays for Windlass's ChatGPT models on a machine (agent-session.ts `machineChatgptPlan`):
 * where it has a usable generation, whatever its health.
 */
export const machineChatgptPays = (generation: string | null): generation is string => !!generation;

/**
 * Whether Pay with decides a machine agent's turns, read from the machine as the server lists it (`listedHarness`):
 * it marks `paysWith` exactly where the runner's own report leaves Pay with to decide (`machinePaysWith`: a plan agent
 * with no login of its own there).
 */
export const listedPaysWith = (entry: { paysWith?: true } | undefined): boolean => entry?.paysWith === true;

/**
 * What pays for `agent` at a place for this account, as the server decides it today: the launch check with the inputs
 * the launch passes (user.ts `createSession`: Windlass's `windlassCredentials`; a hosted agent the plans and keys that
 * pay on Hosted, with no Pay with; a machine agent the machine as the server lists it), then Windlass's model's payer
 * (`windlassRefusal`), then the turn's start: Pay with (`turnPayerDecision`), Windlass's ChatGPT models by
 * `hostedChatgptStep` / `machineChatgptPays`, a machine agent with a login of its own by that login. A place "machine"
 * with no machine judges what pays through the platform there: the turn only.
 */
export function whatPays(account: PayingAccount, ask: PayingAsk): Paying {
	const { agent, place } = ask;
	const onMachine = place.kind === "machine";
	const machine = place.kind === "machine" ? place.machine : undefined;
	const model = ask.model ?? "default";
	const origin = ask.origin ?? "item";
	const role = ask.role ?? "quick";
	const at = ask.at ?? Date.now();
	const credentials = hostedCredentialsOf(account.keys, account.plans, account.plansAllowed);
	const signIn = { connected: chatgptUsable(account), plansAllowed: account.plansAllowed };
	const windlass = !machineHarness(agent);
	const windlassPaying = windlassCredentials({ credentials, chatgpt: signIn }, onMachine, account.machinesOffered);
	/** Windlass's refusal, in the Connections page's form where asked (it does not send the person to that page). */
	const windlassSays = (asked?: string) =>
		windlassRefusal(windlassPaying, asked, { onConnections: !!ask.onConnections });
	const refused = (sentence: string, step: "launch" | "turn", rule?: PayRule): Paying => ({
		refused: sentence,
		at: step,
		cause: causeOf(account, agent, model, onMachine, rule),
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
		});

	// The launch check, as the launch passes it (no Pay with: a choice that leaves nothing is refused at the turn).
	const judgedHosted = place.kind === "hosted" && !!account.hostedProfiles;
	if (machine || judgedHosted) {
		const verdict = availability({
			agent,
			role,
			place: machine ? { kind: "machine", machine } : { kind: "hosted", profiles: account.hostedProfiles ?? [] },
			credentials: windlass ? windlassPaying : credentialsOf(machine ? [] : credentials),
			repo: false,
		});
		if (!verdict.ok) {
			// Windlass's own payment rule, said in the form asked for; every other rule as the launch says it.
			const own = verdict.code === "windlass_not_connected" || verdict.code === "chatgpt_plan_off";
			return refused((own && windlassSays()) || refusalText(verdict), "launch");
		}
	}

	if (windlass) {
		// The model's payer, judged once the model is known (`windlassLaunchRefusal`).
		const asked = ask.model;
		const launch = windlassSays(asked);
		if (launch) return refused(launch, "launch");
		// Where the turn refuses what the launch let through: the launch's sentence for the model, else its own
		// (agent-session.ts `windlassUnpaid`).
		const unpaid = () =>
			refused(
				windlassSays(asked) ??
					`Nothing connected could be found to pay for ${model} with Windlass here. Check Connections, then try again.`,
				"turn",
			);
		const provider = windlassProvider(asked);
		if (provider) return account.keys.some(k => k.ok && k.provider === provider) ? { pays: { provider } } : unpaid();
		// The sign-in's usable generation (credentials/plans.ts `planGeneration` on a machine: the usable row).
		const generation = signIn.connected ? "usable" : null;
		if (onMachine) return machineChatgptPays(generation) ? { pays: { provider: "openai", plan: true } } : unpaid();
		const answer = turn();
		const step = hostedChatgptStep(answer, generation, account.plansAllowed);
		if (step === "unpaid") return unpaid();
		return fromTurn(account, agent, model, false, answer);
	}

	if (place.kind === "hosted") return fromTurn(account, agent, model, false, turn());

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
	return fromTurn(account, agent, model, true, turn());
}
