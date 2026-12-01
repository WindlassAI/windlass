/**
 * `whatPays` against the server's own launch and turn, account by account. Each account is a real user database (the
 * credential and Pay with tables, rows as the server writes them); the expected answer is composed from the functions
 * the call sites call, with the inputs they pass: the launch (user.ts `createSession`: `availability` with Windlass's
 * `windlassCredentials` from `readConnections`, a hosted agent's `hostedCredentials` with the saved Pay with, a machine
 * as the server lists it with `listedPaying`; then `windlassLaunchRefusal` for Windlass's model) and the turn
 * (agent-session.ts `turnCredential`: `payerContext` and `payerOf` from the user actor, for every hosted agent and
 * for Windlass on a machine; a machine agent by `machinePaysWith` on the runner's own report, then
 * `machinePayerProblem` and the relayed keys).
 *
 * What it proves: that `whatPays` reads real rows as the server's own readers do (statuses, usable plans, Pay with
 * choices, the machine as listed), that it takes the steps in the server's order (launch, model, turn) and labels the
 * step that refuses, and that it reads the listed machine entry where the server reads the runner's raw report. What
 * it does not prove: the inner decisions both sides share (`turnPayerDecision` inside `payerOf`, `machinePaysWith`,
 * `availability`); a bug inside one would pass here on both sides.
 * scripts/pay-with-check.ts and the behaviour differentials cover those. `cause` is checked against the account's rows
 * by the same reading the page relies on; `backup` against the key "use my key" would pay with at the plan's limit
 * (`payerOf` with `keyOnce`).
 */
import assert from "node:assert/strict";
import { type SQLInputValue, DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type {
	HarnessId,
	MachineSummary,
	ModelList,
	ModelProvider,
	PayWith,
	PayWithChoice,
	PlanHealth,
	PlanProvider,
} from "./contract.js";

// Plans are on for one user and off for the other (`WLP_PLAN_USERS`), read when the config is first imported.
// Every module that reads the config is imported after this line, never statically above it.
process.env.WLP_PLAN_USERS = "u_plans";
const { machineProfile } = await import("./machines/profiles.js");
const { CODEX_MODE } = await import("./contract/profiles.js");
const { CREDENTIAL_TABLES, hostedCredentials, readConnections } = await import("./credentials/index.js");
const { providerStatuses } = await import("./credentials/keys.js");
const { planStatuses, plansAllowed, usablePlan } = await import("./credentials/plans.js");
const { PAY_WITH_TABLE, listedPaying, machinePaysWith, narrowingChoice, planPays, readPayWith, savePayWith } =
	await import("./pay-with.js");
const { PAY_ONCE_TABLE, payerContext, payerOf } = await import("./actors/user-payer.js");
const { availability, credentialsOf, refusalText, windlassCredentials, windlassLaunchRefusal } = await import(
	"./sandbox/availability.js"
);
const {
	listedHarness,
	machineHarness,
	machinePayerProblem,
	planAllowedAt,
	planProviders,
	selectedKey,
	windlassModels,
} = await import("./sandbox/harnesses.js");
const { standInModels, unpaidPlanModels } = await import("./account-models.js");
const { whatPays } = await import("./paying.js");

const HOUR = 60 * 60 * 1000;
const NOW = Date.now();
const HOSTED = { id: "e2b-open" as const, available: true, platformKeys: true as const };
const AGENTS: HarnessId[] = ["windlass", "claude", "codex", "opencode"];

type KeySpec = { provider: ModelProvider; ok?: boolean; windlass?: string[] };
type PlanSpec = { provider: PlanProvider; ok?: boolean; health?: PlanHealth };
type Spec = {
	keys: KeySpec[];
	plans: PlanSpec[];
	plansOn: boolean;
	payWith?: { harness: "windlass" | "claude" | "codex"; payWith: PayWith; keyIfStopped?: true };
};

const MODELS: Record<ModelProvider, string[]> = {
	openai: ["gpt-6.1-sol"],
	anthropic: ["claude-sonnet-5-5"],
	google: ["gemini-3-pro"],
	openrouter: ["qwen/qwen3-coder"],
};

/** A user database with the rows the server writes for these keys, plans and choice. */
async function database(spec: Spec) {
	const sql = new DatabaseSync(":memory:");
	for (const table of [...CREDENTIAL_TABLES, PAY_WITH_TABLE, PAY_ONCE_TABLE]) sql.exec(table);
	const db = {
		async execute<Row>(query: string, ...args: unknown[]) {
			return sql.prepare(query).all(...(args as SQLInputValue[])) as Row[];
		},
	};
	for (const key of spec.keys)
		sql
			.prepare(
				"INSERT INTO model_provider (provider, sealed, generation, last4, added_at, checked_at, check_ok, models, windlass_models) VALUES (?, 'x', ?, 'abcd', 1, 1, ?, ?, ?)",
			)
			.run(
				key.provider,
				`k-${key.provider}`,
				key.ok === false ? 0 : 1,
				JSON.stringify(MODELS[key.provider]),
				key.windlass ? JSON.stringify(key.windlass) : null,
			);
	for (const plan of spec.plans) {
		const health =
			plan.health === "limited"
				? { health: "limited", limitedUntil: NOW + HOUR, resetKnown: true }
				: plan.health === "invalid"
					? { health: "invalid" }
					: null;
		sql
			.prepare(
				"INSERT INTO model_plan (provider, sealed, generation, account, added_at, checked_at, check_ok, models, health) VALUES (?, 'x', ?, NULL, 1, 1, ?, ?, ?)",
			)
			.run(
				plan.provider,
				`p-${plan.provider}`,
				plan.ok === false ? 0 : 1,
				plan.provider === "openai" ? JSON.stringify(["gpt-5.5-codex"]) : null,
				health ? JSON.stringify(health) : null,
			);
	}
	if (spec.payWith) await savePayWith(db, { ...spec.payWith, whenLimited: null }, 1);
	return db;
}

type Raw = Omit<NonNullable<MachineSummary["harnesses"]>[number], "paysWith" | "platformKeys" | "machineSignIns">;
const raw = (id: "claude" | "codex" | "opencode", signIn: Raw["signIn"], extra: Partial<Raw> = {}): Raw => ({
	id,
	adapter: "",
	image: "",
	signIn,
	...(id === "codex" && { modes: [CODEX_MODE.id] }),
	...extra,
});

/** Machines as the runner reports them; each is listed for the account by the server (`listedPaying`). */
const MACHINES: Record<string, { report: Raw[]; warnings?: MachineSummary["warnings"] }> = {
	"one agent signed in there, the other not": {
		report: [raw("codex", "token", { method: "chatgpt" }), raw("claude", "none")],
	},
	"no agent signed in there": { report: [raw("codex", "none"), raw("claude", "none")] },
	"each agent signed in there": {
		report: [raw("codex", "token", { method: "chatgpt" }), raw("claude", "token"), raw("opencode", "token")],
	},
	"an outdated runner": { report: [raw("codex", "none"), raw("claude", "none")], warnings: [{ kind: "outdated" }] },
	"an agent missing there": { report: [raw("claude", "none")] },
	"an agent with no sign-in there, keys relayed": { report: [raw("opencode", "none", { keyRelay: true })] },
	"an agent whose sign-in could not be checked, keys relayed": {
		report: [raw("opencode", "unknown", { keyRelay: true })],
	},
};

function listedMachine(
	name: string,
	saved: ModelProvider[],
	plans: PlanProvider[],
	choices: readonly PayWithChoice[] = [],
	// Every plan the account connected (user-machines.ts `connectedPlans`); absent, those usable there.
	connected: readonly PlanProvider[] = plans,
): MachineSummary {
	const { report, warnings = [] } = MACHINES[name]!;
	return {
		machineId: "m_box",
		name: "box",
		os: "linux",
		arch: "x64",
		runnerVersion: "9.9.9",
		status: "online",
		since: 0,
		agents: 0,
		sandboxes: [],
		freeDiskBytes: null,
		sendSecrets: true,
		egress: "open",
		warnings,
		profile: machineProfile("box", { docker: { ok: true }, egress: "open" } as never),
		harnesses: report.map(entry => listedPaying(entry, saved, plans, choices, connected)),
	};
}

type Said = string;

/** An answer in the terms both sides share: what pays (and its backup), waits, asks, or the step that refuses and why. */
function said(
	answer:
		| { pays: string; backup?: string }
		| { waits: string; backup?: string }
		| { asks: true }
		| { refused: "launch" | "turn"; cause: string },
): Said {
	const backup = "backup" in answer && answer.backup ? `, backed by ${answer.backup}` : "";
	if ("pays" in answer) return `pays ${answer.pays}${backup}`;
	if ("waits" in answer) return `waits on ${answer.waits}${backup}`;
	if ("asks" in answer) return "asks";
	return `refused at the ${answer.refused} (${answer.cause})`;
}

/** Why nothing pays, read from the account's rows: a plan that failed its check, stopped working or pays only on machines here, or a Pay with choice. */
function causeOf(
	spec: Spec,
	agent: HarnessId,
	model: string,
	onMachine: boolean,
	step: "launch" | "turn",
	unpaidAtLaunch = false,
): string {
	const choiceCounts = (at: "launch" | "turn") => at === "turn" || unpaidAtLaunch;
	const [provider] = planProviders(agent);
	if (!provider || !planPays(agent)) return "other";
	const row = spec.plans.find(p => p.provider === provider);
	const here = planAllowedAt(provider, spec.plansOn, onMachine);
	if (row && here && row.ok === false) return "check-failed";
	if (row && here && row.health === "invalid") return "invalid";
	if (row && row.ok !== false && !onMachine && !here && planAllowedAt(provider, spec.plansOn, true))
		return "machines-only";
	// A saved "Key only" or "Plan only" is the cause at the turn, and at launch where nothing pays (`nothing_pays`).
	if (choiceCounts(step) && spec.payWith?.harness === agent && spec.payWith.payWith !== "plan-then-key")
		return "choice";
	return "other";
}

/** Windlass's model with none chosen at a place, as `modelsOf` lists it there. */
function windlassModel(
	statuses: Awaited<ReturnType<typeof providerStatuses>>,
	signedIn: boolean,
	plansOn: boolean,
	onMachine: boolean,
	/** The ChatGPT plan stopped working: no turn pays with it, and its list gives way to the keys'. */
	stopped = false,
	/** Windlass's saved "Key only" or "Plan only": the keys' models alone, or none of them. */
	narrowed: "plan" | "key" | null = null,
) {
	const account: ModelList = signedIn
		? {
				source: "account",
				models: [{ id: "gpt-5.5-codex", name: null, efforts: [] }],
				defaultModel: "gpt-5.5-codex",
				fetchedAt: 1,
			}
		: standInModels("signed-out");
	return (
		unpaidPlanModels(plansOn, onMachine, statuses, stopped, signedIn, narrowed) ??
		windlassModels(account, narrowed === "plan" ? [] : statuses)
	).defaultModel;
}

/** What the server does for `agent` at a place, composed from its call sites' own functions. */
async function serverDoes(
	db: Awaited<ReturnType<typeof database>>,
	spec: Spec,
	uid: string,
	agent: HarnessId,
	machine: MachineSummary | null,
	report: Raw[] | null,
	model: string,
	role: "quick" | "session",
): Promise<Said> {
	const onMachine = machine !== null;
	const refused = (step: "launch" | "turn", unpaid = false) =>
		// `model` is Windlass's; the other agents run their own default.
		said({
			refused: step,
			cause: causeOf(spec, agent, machineHarness(agent) ? "default" : model, onMachine, step, unpaid),
		});
	const connections = await readConnections(db, uid, { machines: [], hosted: HOSTED });
	const windlass = !machineHarness(agent);
	const credentials = windlass
		? windlassCredentials(connections, onMachine, true)
		: credentialsOf(
				(await hostedCredentials(db, uid)).filter(one => !onMachine || (one.plan && one.stopped)),
				connections.payWith,
			);
	const verdict = availability({
		agent,
		role,
		place: machine ? { kind: "machine", machine } : { kind: "hosted", profile: HOSTED },
		credentials,
		repo: false,
	});
	if (!verdict.ok) return refused("launch", verdict.code === "nothing_pays");
	if (windlass) {
		const list: ModelList = { source: "account", models: [], defaultModel: model, fetchedAt: 1 };
		if (windlassLaunchRefusal(credentials, list, model)) return refused("launch", true);
		// Hosted and on a machine alike, Pay with decides (no entry on the machine: `machinePaysWith`).
		assert.ok(machinePaysWith(agent, undefined));
		return fromAnswer(
			await turn(db, uid, agent, model, onMachine, role),
			await backupOf(db, uid, spec, agent, onMachine, role, model),
			refused,
		);
	}
	if (onMachine) {
		const entry = report?.find(one => one.id === agent);
		if (!machinePaysWith(agent, entry)) {
			// Its own login, as `turnCredential` reads it: the runner's report with the relayed keys, its sign-in's problem.
			const keys = entry?.keyRelay ? (await providerStatuses(db)).filter(k => k.ok).map(k => k.provider) : [];
			const listed = entry && listedHarness(entry, keys);
			const providers = listed?.platformKeys ?? [];
			const item = role === "quick" ? machine.name : undefined;
			if (!listed || machinePayerProblem(listed, "default", providers, item)) return refused("turn");
			// OpenCode on its default model with no login of its own: the runner picks one of the relayed keys.
			if (agent === "opencode" && providers.length && !listed.machineSignIns?.length)
				return said({ pays: "a relayed key" });
			const provider = selectedKey(agent, "default", providers);
			return said({ pays: provider ? `key ${provider}` : "machine" });
		}
		return fromAnswer(
			await turn(db, uid, agent, "default", true, role),
			await backupOf(db, uid, spec, agent, true, role),
			refused,
		);
	}
	return fromAnswer(
		await turn(db, uid, agent, "default", false, role),
		await backupOf(db, uid, spec, agent, false, role),
		refused,
	);
}

async function turn(
	db: Awaited<ReturnType<typeof database>>,
	uid: string,
	agent: HarnessId,
	model: string,
	onMachine: boolean,
	role: "quick" | "session",
	keyOnce = false,
) {
	// An item's turn (role "quick") or a person's session (no item: Pay with's interactive rule).
	const session = {
		id: "s1",
		harness: agent,
		model,
		place: { kind: onMachine ? "machine" : "hosted" },
		status: "idle",
		...(role === "quick" && { item: { id: "i1" } }),
	};
	const c = {
		key: [uid],
		db,
		vars: {
			sessions: new Map([["s1", session]]),
			items: { items: new Map([["i1", { origin: null, sessionId: "s1" }]]) },
		},
	} as unknown as Parameters<typeof payerOf>[0];
	const context = await payerContext(c, onMachine);
	if (!keyOnce) return payerOf(c, context, session as never, model);
	// "Use my key" pays only at the plan's limit: asked with the agent's plans limited.
	const limited = { health: "limited" as const, limitedUntil: NOW + 3_600_000, resetKnown: true };
	const plans = new Map([...context.plans].map(([p, plan]) => [p, plan && { ...plan, ...limited }]));
	return payerOf(c, { ...context, plans }, session as never, model, true);
}

/**
 * The key that backs a plan up: what "use my key" would pay with, where the person ticked "If the plan stops, let my
 * key pay". Under the default, saved or not, unticked, the key pays only at the plan's limit, never by itself, for every agent
 * (owner's decision A).
 */
async function backupOf(
	db: Awaited<ReturnType<typeof database>>,
	uid: string,
	spec: Spec,
	agent: HarnessId,
	onMachine: boolean,
	role: "quick" | "session",
	model = "default",
): Promise<string | null> {
	if (spec.payWith?.harness !== agent || !spec.payWith.keyIfStopped) return null;
	const once = await turn(db, uid, agent, model, onMachine, role, true);
	return once.ref && !once.ref.plan ? once.ref.provider : null;
}

function fromAnswer(answer: ReturnType<typeof payerOf>, backup: string | null, refused: (step: "turn") => Said): Said {
	const { decision, ref, plan } = answer;
	const backed = ref?.plan || "wait" in decision ? (backup ?? undefined) : undefined;
	if ("pay" in decision && ref)
		return said({ pays: `${ref.plan ? "plan" : "key"} ${ref.provider}`, ...(backed && { backup: backed }) });
	if ("wait" in decision) return said({ waits: plan ?? "?", ...(backed && { backup: backed }) });
	if ("ask" in decision) return said({ asks: true });
	return refused("turn");
}

const KEYS: KeySpec[][] = [
	[],
	[{ provider: "anthropic" }],
	[{ provider: "openai" }],
	[{ provider: "google" }],
	[{ provider: "google", windlass: ["gemini-3-pro"] }],
	[{ provider: "anthropic", ok: false }],
	[{ provider: "openai" }, { provider: "anthropic" }],
];
const PLANS: PlanSpec[][] = [
	[],
	[{ provider: "anthropic" }],
	[{ provider: "anthropic", health: "limited" }],
	[{ provider: "anthropic", health: "invalid" }],
	[{ provider: "anthropic", ok: false }],
	[{ provider: "openai" }],
	[{ provider: "openai", health: "limited" }],
	[{ provider: "openai", health: "invalid" }],
];
const CHOICES: Spec["payWith"][] = [
	undefined,
	{ harness: "claude", payWith: "key" },
	{ harness: "claude", payWith: "plan" },
	// The default saved is as nothing saved; only "If the plan stops, let my key pay" ticked lets the key stand in where
	// the plan cannot pay (owner's decision A).
	{ harness: "claude", payWith: "plan-then-key" },
	{ harness: "claude", payWith: "plan-then-key", keyIfStopped: true },
	{ harness: "codex", payWith: "key" },
	{ harness: "windlass", payWith: "key" },
	{ harness: "windlass", payWith: "plan" },
];

test("plans are on for one user and off for the other, as the accounts below need", () => {
	assert.equal(plansAllowed("u_plans"), true);
	assert.equal(plansAllowed("u_noplans"), false);
});

test("whatPays says what the launch and the turn decide, for every agent, hosted and on machines as the server lists them", async () => {
	let cases = 0;
	const differences: string[] = [];
	for (const keys of KEYS)
		for (const plans of PLANS)
			for (const plansOn of [true, false])
				for (const payWith of CHOICES) {
					const spec: Spec = { keys, plans, plansOn, ...(payWith && { payWith }) };
					const uid = plansOn ? "u_plans" : "u_noplans";
					const db = await database(spec);
					const [keyStatuses, planRows, choices] = await Promise.all([
						providerStatuses(db),
						planStatuses(db),
						readPayWith(db),
					]);
					const account = {
						keys: keyStatuses,
						plans: planRows,
						plansAllowed: plansAllowed(uid),
						payWith: choices,
						machinesOffered: true,
						hostedProfile: HOSTED,
					};
					const signedIn = planRows.some(p => p.provider === "openai");
					const saved = keyStatuses.filter(k => k.ok).map(k => k.provider);
					const usableOnMachine = (
						await Promise.all(
							// As user-machines.ts `machinePlans`: usable on a machine, and not one that stopped working.
							(["anthropic", "openai"] as const).map(async p => {
								const plan = await usablePlan(db, uid, p, true);
								return plan && plan.health !== "invalid" ? p : null;
							}),
						)
					).filter((p): p is PlanProvider => p !== null);
					const places: [string, MachineSummary | null, Raw[] | null][] = [
						["hosted", null, null],
						...Object.keys(MACHINES).map(
							name =>
								[
									name,
									listedMachine(
										name,
										saved,
										usableOnMachine,
										choices,
										planRows.map(p => p.provider),
									),
									MACHINES[name]!.report,
								] as [string, MachineSummary, Raw[]],
						),
					];
					for (const role of ["quick", "session"] as const)
						for (const agent of AGENTS)
							for (const [where, machine, report] of places) {
								const stoppedPlan = planRows.some(p => p.provider === "openai" && p.ok && p.health === "invalid");
								const narrowed = narrowingChoice(choices, "windlass");
								const model = windlassModel(keyStatuses, signedIn, plansOn, machine !== null, stoppedPlan, narrowed);
								const expected = await serverDoes(db, spec, uid, agent, machine, report, model, role);
								const answer = whatPays(account, {
									agent,
									place: machine ? { kind: "machine", machine } : { kind: "hosted" },
									...(agent === "windlass" && { model }),
									role,
									origin: role === "quick" ? "item" : "interactive",
									at: NOW,
								});
								// The runner picks which relayed key pays for OpenCode's default model; either side says one.
								const relayed =
									machine !== null &&
									agent === "opencode" &&
									"pays" in answer &&
									answer.pays !== "machine" &&
									!answer.pays.plan;
								const backup = "backup" in answer && answer.backup ? { backup: answer.backup } : {};
								const got = said(
									"pays" in answer
										? {
												pays: relayed
													? "a relayed key"
													: answer.pays === "machine"
														? "machine"
														: `${answer.pays.plan ? "plan" : "key"} ${answer.pays.provider}`,
												...backup,
											}
										: "waits" in answer
											? { waits: answer.plan, ...backup }
											: "asks" in answer
												? { asks: true }
												: { refused: answer.at, cause: answer.cause },
								);
								cases++;
								if (got !== expected)
									differences.push(
										`${JSON.stringify(spec)} ${role} ${agent} ${where}: whatPays ${got}, server ${expected}`,
									);
							}
				}
	assert.deepEqual(differences.slice(0, 20), []);
	assert.ok(cases > 15_000, `${cases} cases`);
});

test("on a machine as the server lists it, a plan agent with no login of its own follows Pay with: the plan pays, waits, or nothing does", async () => {
	for (const [health, expected] of [
		["ok", "pays"],
		["limited", "waits"],
		["invalid", "refused"],
	] as const) {
		const db = await database({ keys: [], plans: [{ provider: "anthropic", health }], plansOn: true });
		const plans = await planStatuses(db);
		const machine = listedMachine("no agent signed in there", [], ["anthropic"]);
		// The server lists Claude Code as signed in through the plan, and paying through Pay with.
		assert.deepEqual(
			machine.harnesses?.find(h => h.id === "claude"),
			{ ...raw("claude", "none"), signIn: "token", method: "subscription", paysWith: true },
		);
		const answer = whatPays(
			{ keys: [], plans, plansAllowed: true, payWith: [], machinesOffered: true, hostedProfile: HOSTED },
			{ agent: "claude", place: { kind: "machine", machine }, at: NOW },
		);
		assert.ok(expected in answer, `${health}: ${JSON.stringify(answer)}`);
	}
});

test("an outdated runner, or an agent missing from the machine, is refused at the launch, as `availability` says it", async () => {
	const db = await database({ keys: [], plans: [{ provider: "anthropic" }, { provider: "openai" }], plansOn: true });
	const account = {
		keys: [],
		plans: await planStatuses(db),
		plansAllowed: true,
		payWith: [],
		machinesOffered: true,
		hostedProfile: HOSTED,
	};
	const outdated = listedMachine("an outdated runner", [], ["anthropic", "openai"]);
	const old = whatPays(account, { agent: "claude", place: { kind: "machine", machine: outdated }, at: NOW });
	assert.ok("refused" in old && old.at === "launch");
	const verdict = availability({
		agent: "claude",
		role: "quick",
		place: { kind: "machine", machine: outdated },
		credentials: { keys: [] },
		repo: false,
	});
	assert.ok(!verdict.ok && "refused" in old && old.refused === refusalText(verdict));
	const missing = listedMachine("an agent missing there", [], ["anthropic", "openai"]);
	const absent = whatPays(account, { agent: "codex", place: { kind: "machine", machine: missing }, at: NOW });
	assert.ok("refused" in absent && absent.at === "launch", JSON.stringify(absent));
});

test("Key only with a plan and no key, and Plan only with a key and no plan, are refused at launch, saying the choice is why", async () => {
	for (const spec of [
		{
			keys: [],
			plans: [{ provider: "anthropic" as const }],
			plansOn: true,
			payWith: { harness: "claude" as const, payWith: "key" as const },
		},
		{
			keys: [{ provider: "anthropic" as const }],
			plans: [],
			plansOn: true,
			payWith: { harness: "claude" as const, payWith: "plan" as const },
		},
	]) {
		const db = await database(spec);
		const account = {
			keys: await providerStatuses(db),
			plans: await planStatuses(db),
			plansAllowed: true,
			payWith: await readPayWith(db),
			machinesOffered: true,
			hostedProfile: HOSTED,
		};
		const answer = whatPays(account, { agent: "claude", place: { kind: "hosted" }, at: NOW });
		assert.ok("refused" in answer && answer.at === "launch" && answer.cause === "choice", JSON.stringify(answer));
		assert.match(answer.refused, /^Claude Code is set to pay with your (key|plan) only/);
		// The turn would say the same, were it reached: one rule, one sentence.
		const atTurn = whatPays(
			{ ...account, hostedProfile: undefined },
			{ agent: "claude", place: { kind: "hosted" }, at: NOW },
		);
		assert.ok("refused" in atTurn && atTurn.at === "turn" && atTurn.refused === answer.refused, JSON.stringify(atTurn));
	}
});

test("a stopped plan with no Pay with saved refuses for every agent; the key pays only where Pay with says so (decision A)", async () => {
	for (const [agent, provider] of [
		["windlass", "openai"],
		["claude", "anthropic"],
		["codex", "openai"],
	] as const) {
		const plans = [{ provider, health: "invalid" as const }];
		const unsaved = await database({ keys: [{ provider }], plans, plansOn: true });
		const account = {
			keys: await providerStatuses(unsaved),
			plans: await planStatuses(unsaved),
			plansAllowed: true,
			payWith: await readPayWith(unsaved),
			machinesOffered: true,
			hostedProfile: HOSTED,
		};
		const refused = whatPays(account, { agent, place: { kind: "hosted" }, at: NOW });
		assert.ok("refused" in refused && refused.cause === "invalid", `${agent}: ${JSON.stringify(refused)}`);
		// The default saved: the same as nothing saved, refused.
		const savedDefault = await database({
			keys: [{ provider }],
			plans,
			plansOn: true,
			payWith: { harness: agent, payWith: "plan-then-key" },
		});
		const still = whatPays(
			{ ...account, payWith: await readPayWith(savedDefault) },
			{
				agent,
				place: { kind: "hosted" },
				at: NOW,
			},
		);
		assert.ok("refused" in still && still.cause === "invalid", `${agent}: ${JSON.stringify(still)}`);
		// "If the plan stops, let my key pay" ticked: the key stands in for the stopped plan.
		const saved = await database({
			keys: [{ provider }],
			plans,
			plansOn: true,
			payWith: { harness: agent, payWith: "plan-then-key", keyIfStopped: true },
		});
		// Windlass's model is named, as its caller names it (a model both the plan and the key offer).
		const paid = whatPays(
			{ ...account, payWith: await readPayWith(saved) },
			{ agent, place: { kind: "hosted" }, at: NOW, ...(agent === "windlass" && { model: "gpt-6.1-sol" }) },
		);
		assert.ok("pays" in paid && paid.pays !== "machine" && !paid.pays.plan, `${agent}: ${JSON.stringify(paid)}`);
	}
});
