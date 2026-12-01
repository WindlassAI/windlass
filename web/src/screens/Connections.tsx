/**
 * Connections: what the account connected and what each connection is used for (lib/connections.ts
 * `credentialRows`), then the agent and model that run work with nothing chosen, what each paired machine runs on,
 * and, for a provider with both a plan and a key, what happens at the plan's limit (Pay with, saved per agent in the
 * user's actor: server/src/pay-with.ts). One connection is enough: the agent follows from it (decideRun with nothing
 * saved), and Settings → Models overrides it; where a feature won't run with what is linked, the page says so. A link names a row as the fragment (`/connections#plan-openai`); an agent's Hosted
 * anchor (`#codex-hosted`) lands on the plan or key that pays or would pay for it.
 */
import { type HarnessId, type MachineSummary, type ModelList, PLAN_NAMES, type PlanProvider } from "@contract";
import { useEffect, useRef } from "react";
import {
	type Decision,
	type ResolvedRun,
	type RunAccount,
	type RunContext,
	type RunRole,
	asShown,
	decideRun,
	isRefused,
} from "../../../server/src/factory/decide-run";
import { runnable } from "../../../server/src/factory/agent-models.js";
import { PAY_WITH_HARNESSES, payWithCause, payWithChange } from "../../../server/src/pay-with.js";
import { capabilitiesOf, harnessName, planProviders } from "../../../server/src/sandbox/harnesses.js";
import { ChatgptPlan } from "../components/ChatgptPlan";
import { ClaudePlan } from "../components/ClaudePlan";
import { DefaultsProblem } from "../components/StartComposer";
import { KeyRow } from "../components/ModelProviders";
import { MachineCard } from "../components/ConnectionMachines";
import { LimitCards, LimitsSkeleton } from "../components/ConnectionLimits";
import { SettingsGroup, SettingsLayout } from "../components/SettingsGroups";
import { LoadError, Loading, Skeleton, SkeletonButton } from "../components/ui";
import { AgentGlyph } from "../components/ui/Pill";
import { HARNESS_NAMES } from "../lib/acp";
import { anyAgentConnected } from "../lib/connections";
import {
	type ConnectionInputs,
	type CredentialRowId,
	clause,
	refusedRunWords,
	runLine,
	pageInputsOf,
} from "../lib/connections-page";
import {
	type CredentialRow,
	connectionsTarget,
	credentialRows,
	setAsideWords,
	usedByWords,
} from "../lib/connection-rows";
import { type LimitRow, limitMeaning, limitRows } from "../lib/connection-limits";
import { machineLabel, settingsKeyUpgrade } from "../lib/machines";
import { linkProps, useHash } from "../lib/router";
import { andList } from "../lib/format";
import { payerWords, placeName, runAccountFrom, runContext, runModelName } from "../lib/run";
import { useApp, useAuth } from "../state/app";
import { useConnectionInputs, useDefaultReads, usePayWith } from "../state/connections";
import { useAccount, useCatalogs, useModels } from "../state/hooks";
import { useMachines } from "../state/machines";

// ---- your connections ---------------------------------------------------------------------------------------------

/**
 * What a connected row is used for: the agent that runs on it, and quietly the others it could run. Where a Pay with
 * choice sets it aside, the row says so with the way to change it: the plan's card under Pay with, or, where its plan
 * cannot pay and so has no card, the full sentence and a button that lets the credential pay again.
 */
function UsedBy({
	row,
	limits,
	onLetPay,
}: {
	row: CredentialRow;
	limits: readonly LimitRow[] | null;
	onLetPay(harness: HarnessId): void;
}) {
	const words = usedByWords(row);
	if (!words) return null;
	const aside = row.setAside;
	const harness = aside?.agents[0];
	const card = !!harness && !!limits?.some(one => one.choosable && one.harness === harness);
	const short = aside ? setAsideWords(aside) : null;
	/** A part as shown: the Pay with statement carries its action, so the two read together. */
	const shown = (part: string) => {
		if (!aside || !harness || part !== short) return part;
		return card ? (
			<>
				{part}{" "}
				<a className="link" href={`#pay-${harness}`}>
					Change it under Pay with
				</a>
			</>
		) : (
			<>
				{`${payWithCause(harness, aside.payWith)} ${payWithChange(aside.payWith, " here")}`}{" "}
				<button type="button" className="link" onClick={() => onLetPay(harness)}>
					Let your {aside.payWith === "plan" ? "key" : "plan"} pay for {HARNESS_NAMES[harness]} too
				</button>
			</>
		);
	};
	return (
		<p className="conn-uses">
			<span>{shown(words.used)}</span>
			{words.also.map(part => (
				<span key={part} className="conn-uses-also">
					{shown(part)}
				</span>
			))}
		</p>
	);
}

function ConnectionList({
	inputs,
	payWithRead,
	using,
	limits,
	machines,
	target,
	onLetPay,
}: {
	inputs: ConnectionInputs;
	/**
	 * Whether the saved Pay with choices are read: until they are, a row does not say what it runs (that depends on
	 * them), only what it is and how it stands; a plan's failed check, which does not, is still said.
	 */
	payWithRead: boolean;
	/** The row behind the run line and the agent that runs on it, once the run is known. */
	using: { agent: HarnessId; row: CredentialRowId } | null;
	limits: readonly LimitRow[] | null;
	machines: readonly MachineSummary[];
	target: string | null;
	/** Saves Pay with's default for an agent: plan first, then key. */
	onLetPay(harness: HarnessId): void;
}) {
	return (
		<ul className="settings-list conn-list" aria-label="Your plans and keys">
			{credentialRows(inputs, using, machines).map(row => {
				const marked = target === row.id;
				const said = payWithRead || row.state === "bad";
				if (row.kind === "plan") {
					const onPlan = payWithRead ? (limits ?? []).filter(one => one.provider === row.provider) : [];
					const limit = onPlan.find(one => !one.choosable);
					// Named where another agent on the same plan has a card of its own under Pay with.
					const who = limit && onPlan.some(one => one.choosable) ? HARNESS_NAMES[limit.harness] : undefined;
					const uses = (
						<>
							{said ? <UsedBy row={row} limits={limits} onLetPay={onLetPay} /> : null}
							{limit ? (
								<p className="field-note conn-limit-note">
									{limitMeaning(inputs.payWith ?? [], limit.harness, limit, who)}
								</p>
							) : null}
						</>
					);
					const Row = row.id === "plan-openai" ? ChatgptPlan : ClaudePlan;
					return <Row key={row.id} uses={uses} target={marked} plans={inputs.plans} idle={payWithRead && row.idle} />;
				}
				return (
					<KeyRow
						key={row.id}
						provider={row.provider}
						saved={inputs.keys.find(one => one.provider === row.provider)}
						uses={said ? <UsedBy row={row} limits={limits} onLetPay={onLetPay} /> : null}
						target={marked}
						idle={payWithRead && row.idle}
					/>
				);
			})}
		</ul>
	);
}

function ListSkeleton() {
	return (
		<Loading label="Loading your connections">
			<ul className="settings-list" aria-hidden="true">
				{[60, 48, 40, 52].map(width => (
					<li key={width} className="usage-kept-row provider-row">
						<div className="usage-kept-main">
							<Skeleton width={`${width}%`} />
						</div>
						<span />
						<div className="provider-actions">
							<SkeletonButton />
						</div>
					</li>
				))}
			</ul>
		</Loading>
	);
}

// ---- what runs your work ------------------------------------------------------------------------------------------

/** What runs work with nothing chosen, once it can be told: the run, its line, and the row that pays for it. */
type RunNow =
	| { state: "loading" }
	| { state: "problem"; problem: string; retry(): void }
	/** Nothing pays yet; `failed`: a connected plan whose last check failed, which is why. */
	| { state: "none"; failed: PlanProvider | null }
	| { state: "ready"; run: ResolvedRun; line: string; row: CredentialRowId | null; wont: Wont[] };

/** Features decideRun refuses with what is linked now, and why: one sentence for the roles it holds alike. */
interface Wont {
	roles: string[];
	why: string;
}

/** Each role decideRun knows besides the builder (the run line says that one), as the note names it. */
const ROLE_WORDS: Partial<Record<RunRole, string>> = {
	planner: "planning Plan-first items",
	part: "a plan's parts",
	reviewer: "reviewing the work",
	critic: "approving plans automatically",
	setup: "repository setup",
	session: "agents you start",
};

/**
 * Where something won't run with what is linked: each role decideRun refuses, with its sentence. The critic as the
 * server runs it (user.ts `criticRun`): where the builder runs, and only on an agent that can file a verdict the
 * platform can trust.
 */
function wontWork(account: RunAccount, context: RunContext, builder: Decision): Wont[] {
	const wont: Wont[] = [];
	for (const [role, words] of Object.entries(ROLE_WORDS) as [RunRole, string][]) {
		const ask = role === "critic" ? { place: builder.place, agent: builder.agent } : {};
		const decided = decideRun(account, context, role, ask);
		const why = isRefused(decided)
			? decided.refused
			: role === "critic" && !capabilitiesOf(decided.agent).restrictedReview
				? `Nothing pays for Windlass where items run, and ${harnessName(decided.agent)} can't file a plan verdict the platform can trust, so plans need your approval.`
				: null;
		if (!why) continue;
		const same = wont.find(one => one.why === why);
		if (same) same.roles.push(words);
		else wont.push({ roles: [words], why });
	}
	return wont;
}

/**
 * The agent, model and payer that run work with nothing chosen: the account's defaults over what it connected. Told
 * only once everything it depends on has been read, as the composer holds it (`useDefaultReads`): the keys and plans,
 * the ChatGPT sign-in, the machines, the Pay with choices and the models. A read that failed is said, with Retry.
 */
function useRunNow(
	read: ReturnType<typeof useConnectionInputs>,
	inputs: ConnectionInputs | null,
	machines: { list: readonly MachineSummary[] | null; error: string | null; reload(): void } | null,
	payWith: ReturnType<typeof usePayWith>,
	models: ReturnType<typeof useModels>,
): RunNow {
	const { platform } = useApp();
	const account = useAccount();
	const reads = useDefaultReads(read, machines);
	const catalogs = useCatalogs(machines ? machines.list : []);
	if (!platform.info && platform.error) return { state: "problem", problem: platform.error, retry: platform.reload };
	if (reads.problem) return { state: "problem", problem: reads.problem, retry: reads.retry };
	if (payWith.error && !payWith.choices)
		return {
			state: "problem",
			problem: `Your Pay with choices could not be read: ${payWith.error}`,
			retry: payWith.reload,
		};
	if (account.error)
		return { state: "problem", problem: `Your defaults could not be read: ${account.error}`, retry: account.reload };
	const list = machines ? machines.list : [];
	if (reads.pending || !inputs || !list || !payWith.choices) return { state: "loading" };
	if (!anyAgentConnected(inputs, list)) {
		const failed = inputs.plans.allowed ? inputs.plans.plans.find(plan => !plan.ok) : undefined;
		return { state: "none", failed: failed?.provider ?? null };
	}
	const defaults = account.settings?.defaults ?? null;
	if (!defaults || !platform.info || (models.list === null && models.reading)) return { state: "loading" };
	if (models.list === null)
		return {
			state: "problem",
			problem: `Your models could not be read: ${models.error ?? "no answer"}`,
			retry: reads.retry,
		};
	const runAccount = runAccountFrom({
		list: models.list,
		inputs,
		machines: list,
		catalogs,
		hostedProfile: platform.info.profile,
	});
	const context = runContext({ account: defaults, sizes: platform.info.hostedSizes });
	const decided = decideRun(runAccount, context, "builder");
	const run = asShown(decided);
	// A refusal names the model it judged: an agent on the account's models, its list's default there.
	// The web's account lists whole `ModelList`s (`runAccountFrom`), with the names the line uses.
	const runList = runnable(runAccount.models(run.place)[run.agent]) as ModelList | null;
	const model = run.model ?? (capabilitiesOf(run.agent).models === "account" ? (runList?.defaultModel ?? null) : null);
	const place = run.place;
	const machine = typeof place === "object" ? list.find(one => one.machineId === place.machine) : undefined;
	// What pays as decideRun decided it; nothing said where it judges nothing (the demo). Why nothing pays, in this
	// page's words (`refusedRunWords`): its rows are above, and a Pay with choice is said in full on the one it sets aside.
	const words = isRefused(decided)
		? (refusedRunWords(
				run.agent,
				model ?? undefined,
				run.place === "hosted" ? "hosted" : (machine ?? "machine"),
				inputs,
			) ?? clause(decided.refused))
		: payerWords(run.payer);
	const paid = words === null ? null : { words, paying: !isRefused(decided) };
	const row = run.payer && run.payer !== "machine" ? (run.payer.replace(" ", "-") as CredentialRowId) : null;
	const said = {
		agent: run.agent,
		model: runModelName({ model }, runList),
		place: run.place === "hosted" ? null : placeName(run.place, list),
	};
	// A refusal that is not about what pays (a saved model or effort) is said as it is.
	const line = isRefused(decided) && decided.code !== "nothing_pays" ? decided.refused : runLine(said, paid);
	const wont = wontWork(runAccount, context, decided);
	return { state: "ready", run, line, row, wont };
}

const capitalize = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

function RunsYourWork({ now }: { now: RunNow }) {
	const settingsLink = (
		<a className="link" {...linkProps({ name: "settings", section: "settings-models" })}>
			Settings → Models
		</a>
	);
	// A connected plan whose check failed is why nothing pays: the server's sentence for it says what to do.
	// A connected plan whose check failed is why nothing pays: a run line like any other, for that plan's agent, which
	// refers to the plan's row, where the full sentence is.
	if (now.state === "none" && now.failed) {
		const agent = PAY_WITH_HARNESSES.find(one => planProviders(one).includes(now.failed!)) ?? "windlass";
		const line = runLine(
			{ agent, model: "its default model", place: null },
			{ words: `Your ${PLAN_NAMES[now.failed]} failed its last check: see its row above`, paying: false },
		);
		return (
			<div className="conn-runs" data-agent={agent}>
				<p className="conn-runs-line">
					<AgentGlyph harness={agent} size={14} />
					<span>{line}</span>
				</p>
				<p className="conn-runs-note">
					Picked from what you connected. Change it in {settingsLink}, or for one item when you start it.
				</p>
			</div>
		);
	}
	if (now.state === "none")
		return (
			<p className="conn-runs" data-state="none">
				Connect a plan or add a key above, and your work runs on it. To pick an agent yourself, use {settingsLink}.
			</p>
		);
	if (now.state === "problem") return <DefaultsProblem problem={now.problem} retry={now.retry} />;
	if (now.state === "loading")
		return (
			<Loading label="Loading what runs your work" className="conn-runs">
				<Skeleton width="55%" />
			</Loading>
		);
	const chosen = now.run.sources.agent !== "deployment";
	return (
		<div className="conn-runs" data-agent={now.run.agent}>
			<p className="conn-runs-line">
				<AgentGlyph harness={now.run.agent} size={14} />
				<span>{now.line}</span>
			</p>
			<p className="conn-runs-note">
				{chosen ? "You chose this agent." : "Picked from what you connected."} Change it in {settingsLink}, or for one
				item when you start it.
			</p>
			{now.wont.length ? (
				<div className="conn-wont" role="note" aria-label="Where something won't work">
					<p className="conn-runs-note">Where something won't work:</p>
					<ul className="field-note">
						{now.wont.map(one => (
							<li key={one.why}>
								<strong>{capitalize(andList(one.roles))}</strong>: {one.why}
							</li>
						))}
					</ul>
				</div>
			) : null}
		</div>
	);
}

// ---- the page -----------------------------------------------------------------------------------------------------

/** Brings the element a link names into view once, when it is first there; later changes to the page leave it be. */
function useScrollTo(fragment: string, target: string | null) {
	const done = useRef<string | null>(null);
	useEffect(() => {
		if (!target || done.current === fragment) return;
		const element = document.getElementById(target);
		if (!element) return;
		done.current = fragment;
		element.scrollIntoView({ block: "center" });
	});
}

export function Connections() {
	const { platform } = useApp();
	const auth = useAuth();
	const connectionRead = useConnectionInputs();
	const { inputs: read, error, reload } = connectionRead;
	const machinesOffered = Boolean(platform.info?.machines);
	const machines = useMachines(machinesOffered);
	const list = machinesOffered ? (machines.list ?? []) : [];
	const machinesKnown =
		platform.info !== null && (!machinesOffered || machines.list !== null || machines.error !== null);
	const payWith = usePayWith();
	// The page's own inputs (lib/connections-page.ts): the shared read, with the hosted profile and the Pay with choices.
	const inputs = pageInputsOf(read, {
		demo: auth.profile.demo,
		hostedProfile: platform.info?.profile ?? null,
		payWith: payWith.choices,
	});
	const models = useModels();
	const now = useRunNow(connectionRead, inputs, machinesOffered ? machines : null, payWith, models);
	const using = now.state === "ready" && now.row ? { agent: now.run.agent, row: now.row } : null;
	const limitContext = { machines: list, model: models.list?.defaultModel ?? null };
	const limits = inputs && payWith.choices ? limitRows(inputs, payWith.choices, limitContext) : null;
	const cards = limits?.filter(row => row.choosable) ?? null;
	const fragment = decodeURIComponent(useHash().slice(1));
	const ready = inputs !== null && (payWith.choices !== null || payWith.error !== null) && machinesKnown;
	const target = inputs && ready ? connectionsTarget(fragment, inputs, limits ?? []) : null;
	useScrollTo(fragment, target);
	const upgrades = list.flatMap(machine => {
		const note = settingsKeyUpgrade(machine);
		return note ? [{ machine, note }] : [];
	});

	return (
		<main className="home usage repo settings connections">
			<header className="home-head">
				<div className="repo-head">
					<h1 className="display display-small">Connections</h1>
					<p className="home-account">
						The plans and keys your agents run on. Connect one and every item and session you start uses it.
					</p>
				</div>
			</header>

			<SettingsLayout label="Connections sections">
				<SettingsGroup
					id="connections-yours"
					title="Your connections"
					lede={
						<>
							One plan or key is enough: Windlass picks the agent that can use it. More are optional.{" "}
							<a className="link" href="/docs/settings#model-providers">
								How keys are used →
							</a>
						</>
					}
				>
					{inputs === null ? (
						error ? (
							<LoadError subject="Your connections" error={error} reload={reload} />
						) : (
							<ListSkeleton />
						)
					) : (
						<>
							{/* Read before, and shown as it was: a key just saved may not be in it yet. */}
							{error ? <LoadError inline stale error={error} reload={reload} /> : null}
							{payWith.error && !payWith.choices ? (
								<DefaultsProblem
									problem={`Your Pay with choices could not be read, so what each plan and key runs is not shown: ${payWith.error}`}
									retry={payWith.reload}
								/>
							) : null}
							<ConnectionList
								inputs={inputs}
								payWithRead={payWith.choices !== null}
								using={using}
								limits={limits}
								machines={list}
								target={target}
								onLetPay={harness => void payWith.save({ harness, payWith: "plan-then-key", whenLimited: null })}
							/>
							{upgrades.length > 0 ? (
								<div className="settings-row settings-row-notes">
									{upgrades.map(({ machine, note }) => (
										<p className="field-note" key={machine.machineId}>
											{machineLabel(machine)}: {note}
										</p>
									))}
								</div>
							) : null}
						</>
					)}
				</SettingsGroup>

				<SettingsGroup id="connections-runs" title="What runs your work">
					<RunsYourWork now={now} />
				</SettingsGroup>

				{list.length > 0 || (machinesOffered && machines.list === null && machines.error) ? (
					<SettingsGroup
						id="connections-machines"
						title="Machines"
						lede="On your own machines an agent can also use a login of its own, kept on that machine."
					>
						{machines.list === null && machines.error ? (
							<LoadError subject="Your machines" error={machines.error} reload={machines.reload} />
						) : inputs === null && error ? (
							<LoadError inline error={error} reload={reload} />
						) : inputs === null ? (
							<Loading label="Loading your machines" className="conn-runs">
								<Skeleton width="40%" />
							</Loading>
						) : (
							<div className="conn-machines">
								{list.map(machine => (
									<MachineCard
										key={machine.machineId}
										machine={machine}
										inputs={inputs}
										run={now.state === "ready" ? now.run : null}
										target={target}
										onMachines={machines.replace}
									/>
								))}
							</div>
						)}
					</SettingsGroup>
				) : null}

				{payWith.error && payWith.choices === null ? (
					<SettingsGroup id="connections-pay" title="Pay with">
						<LoadError subject="What pays at a plan's limit" error={payWith.error} reload={payWith.reload} />
					</SettingsGroup>
				) : cards === null && inputs !== null && limitRows(inputs, [], limitContext).some(row => row.choosable) ? (
					<SettingsGroup id="connections-pay" title="Pay with">
						<LimitsSkeleton />
					</SettingsGroup>
				) : cards?.length ? (
					<SettingsGroup
						id="connections-pay"
						title="Pay with"
						lede="For an agent that can use both a plan and a key: which pays first, and what happens when the plan reaches its limit."
					>
						<div className="conn-pays">
							<LimitCards
								rows={cards}
								choices={payWith.choices ?? []}
								target={target}
								saving={payWith.saving}
								onSave={patch => void payWith.save(patch)}
							/>
							{payWith.error ? (
								<p className="field-note tone-bad" role="alert">
									{payWith.error}
								</p>
							) : null}
						</div>
					</SettingsGroup>
				) : null}
			</SettingsLayout>
		</main>
	);
}
