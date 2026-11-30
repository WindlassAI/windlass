/**
 * Connections: what the account connected and what each connection is used for (lib/connections.ts
 * `credentialRows`), then the agent and model that run work with nothing chosen, what each paired machine runs on,
 * and, for a provider with both a plan and a key, what happens at the plan's limit (Pay with, saved per agent in the
 * user's actor: server/src/pay-with.ts). One connection is enough: the agent follows from it (`connectedDefault`),
 * and Settings → Models overrides it. A link names a row as the fragment (`/connections#plan-openai`); an agent's Hosted
 * anchor (`#codex-hosted`) lands on the plan or key that pays or would pay for it.
 */
import {
	type HarnessId,
	type MachineSummary,
	PLAN_NAMES,
	type PayWith,
	type PayWithChoice,
	type PlanProvider,
	type WhenLimited,
} from "@contract";
import { useEffect, useRef, useState } from "react";
import { THIS_MACHINE_CLAUDE_COMMAND } from "../../../server/src/contract/machine-setup.js";
import type { ResolvedRun } from "../../../server/src/factory/resolve-run";
import { planCheckFailed } from "../../../server/src/pay-with.js";
import { usesAccountModels } from "../../../server/src/sandbox/harnesses.js";
import { ChatgptPlan } from "../components/ChatgptPlan";
import { ClaudePlan } from "../components/ClaudePlan";
import { DefaultsProblem } from "../components/StartComposer";
import { Command } from "../components/Command";
import { MachineIcon } from "../components/Icons";
import { KeyRow } from "../components/ModelProviders";
import { SettingsGroup, SettingsLayout } from "../components/SettingsGroups";
import { LoadError, Loading, Select, Skeleton, SkeletonButton, SkeletonField } from "../components/ui";
import { AgentGlyph } from "../components/ui/Pill";
import { StatusTag, type StatusTone, Waiting } from "../components/ui/StatusTag";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "../lib/acp";
import { windlassModelsAt } from "../lib/availability";
import {
	type ConnectionCell,
	type ConnectionInputs,
	type CredentialRow,
	type CredentialRowId,
	connectionsOf,
	connectionsTarget,
	credentialRows,
	hostedCredentialsFrom,
	type LimitRow,
	limitMeaning,
	limitRows,
	machineCell,
	anyAgentConnected,
	runLine,
	runPayer,
	usedByWords,
} from "../lib/connections";
import { machineLabel, settingsKeyUpgrade } from "../lib/machines";
import { harnessOptions, SOURCE_NAMES } from "../lib/models";
import { linkProps, useHash } from "../lib/router";
import { placeName, runModelName, runOf } from "../lib/run";
import { useApp, useAuth } from "../state/app";
import { useConnectionInputs, useDefaultReads, usePayWith } from "../state/connections";
import { useAccount, useModels } from "../state/hooks";
import { useMachines } from "../state/machines";

const PAY_WITH_WORDS: Record<PayWith, string> = {
	"plan-then-key": "Plan first, then key",
	plan: "Plan only",
	key: "Key only",
};
const WHEN_LIMITED_WORDS: Record<WhenLimited, string> = {
	wait: "Wait for the reset",
	key: "Use my key",
	ask: "Ask me",
};
/** The select's value for "no choice saved": the defaults by origin. */
const DEFAULT_LIMITED = "default";

// ---- your connections ---------------------------------------------------------------------------------------------

/** What a connected row is used for: the agent that runs on it, and quietly the others it could run. */
function UsedBy({ row }: { row: CredentialRow }) {
	const words = usedByWords(row);
	if (!words) return null;
	return (
		<p className="conn-uses">
			<span>{words.used}</span>
			{words.also.map(part => (
				<span key={part} className="conn-uses-also">
					{part}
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
}) {
	return (
		<ul className="settings-list conn-list" aria-label="Your plans and keys">
			{credentialRows(inputs, using, machines).map(row => {
				const marked = target === row.id;
				const said = payWithRead || row.state === "bad";
				if (row.kind === "plan") {
					const limit = payWithRead ? limits?.find(one => one.provider === row.provider && !one.choosable) : undefined;
					const uses = (
						<>
							{said ? <UsedBy row={row} /> : null}
							{limit ? (
								<p className="field-note conn-limit-note">
									{limitMeaning(inputs.payWith ?? [], limit.fixed[0] ?? limit.harness, limit)}
								</p>
							) : null}
						</>
					);
					const Row = row.id === "plan-openai" ? ChatgptPlan : ClaudePlan;
					return <Row key={row.id} uses={uses} target={marked} plans={inputs.plans} />;
				}
				return (
					<KeyRow
						key={row.id}
						provider={row.provider}
						saved={inputs.keys.find(one => one.provider === row.provider)}
						uses={said ? <UsedBy row={row} /> : null}
						target={marked}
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
	| { state: "ready"; run: ResolvedRun; line: string; row: CredentialRowId | null };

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
	const auth = useAuth();
	const account = useAccount();
	const reads = useDefaultReads(read, machines);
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
	const credentials = hostedCredentialsFrom(inputs);
	const layers = {
		account: defaults,
		sizes: platform.info.hostedSizes,
		// As everywhere else (`useConnections`): the demo user starts on the deployment's agent.
		connections: auth.profile.demo ? undefined : connectionsOf(inputs, list, platform.info.profiles),
	};
	const placed = runOf(layers);
	// Windlass's models as the server lists them at the run's place (`windlassModelsAt`), and the run held to them.
	const offered = windlassModelsAt(models.list, inputs, placed.place !== "hosted");
	const run = runOf({ ...layers, offered });
	const runList = usesAccountModels(run.agent)
		? offered
		: harnessOptions(null, run.agent, undefined, credentials).models;
	const modelId = run.model ?? (usesAccountModels(run.agent) ? (runList?.defaultModel ?? null) : null);
	const machine =
		run.place === "hosted" || run.place === "any-machine"
			? null
			: (list.find(one => one.machineId === (run.place as { machine: string }).machine) ?? null);
	const payer = runPayer(run.agent, modelId, run.place === "hosted" ? "hosted" : machine, inputs);
	const line = runLine(
		{
			agent: run.agent,
			model: runModelName(run, runList),
			place: run.place === "hosted" ? null : placeName(run.place, list),
		},
		payer.paid,
	);
	return { state: "ready", run, line, row: payer.row };
}

function RunsYourWork({ now }: { now: RunNow }) {
	const settingsLink = (
		<a className="link" {...linkProps({ name: "settings", section: "settings-models" })}>
			Settings → Models
		</a>
	);
	// A connected plan whose check failed is why nothing pays: the server's sentence for it says what to do.
	if (now.state === "none" && now.failed)
		return (
			<p className="conn-runs" data-state="none">
				{planCheckFailed(now.failed, " above")} To pick an agent yourself, use {settingsLink}.
			</p>
		);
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
		</div>
	);
}

// ---- machines -----------------------------------------------------------------------------------------------------

const TONES: Record<ConnectionCell["state"], StatusTone> = {
	plan: "good",
	key: "good",
	machine: "good",
	bad: "bad",
	none: "quiet",
	unknown: "warn",
	absent: "quiet",
};

/**
 * A machine's agent that can keep a login of its own there (Claude Code): the plan from Windlass, or that login.
 * Choosing the login shows the command to run on the machine; its runner's report turns the row over to "kept" by
 * itself. A kept login offers the way back, which the runner carries out (`removeMachineClaudeLogin`).
 */
function OwnLogin({
	harness,
	own,
	onMachines,
}: {
	harness: HarnessId;
	own: NonNullable<ConnectionCell["ownLogin"]>;
	onMachines(list: MachineSummary[]): void;
}) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [choosing, setChoosing] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		setChoosing(false);
		setError(null);
	}, [own.state]);
	// What pays there without the login, which the machine goes back to: named only where it is a plan or a key.
	const otherwise = own.otherwise;
	const paying = otherwise.state === "plan" || otherwise.state === "key";
	if (own.state === "kept") {
		const switchBack = () => {
			setBusy(true);
			setError(null);
			client
				.user(auth)
				.removeMachineClaudeLogin({ machineId: own.machineId })
				.then(onMachines, failure => setError(explain(failure)))
				.finally(() => setBusy(false));
		};
		return (
			<div className="conn-own">
				<button
					type="button"
					className="button button-outline button-small conn-action"
					disabled={busy}
					onClick={switchBack}
				>
					{busy
						? "Switching back…"
						: otherwise.state === "plan"
							? "Switch back to your plan"
							: otherwise.state === "key"
								? "Switch back to your key"
								: "Stop using this machine's login"}
				</button>
				{paying ? null : (
					<p className="field-note">Stopping it leaves nothing to pay for {HARNESS_NAMES[harness]} there.</p>
				)}
				{error ? (
					<p className="field-note tone-bad" role="alert">
						{error}
					</p>
				) : null}
			</div>
		);
	}
	const name = `own-login-${harness}-${own.machineId}`;
	return (
		<fieldset className="conn-own">
			<legend className="visually-hidden">How {HARNESS_NAMES[harness]} pays on this machine</legend>
			<label className="conn-own-option">
				<input type="radio" name={name} checked={!choosing} onChange={() => setChoosing(false)} />
				{paying ? `Your ${otherwise.label}, from Windlass` : "What pays on Hosted"}
			</label>
			<label className="conn-own-option">
				<input type="radio" name={name} checked={choosing} onChange={() => setChoosing(true)} />
				This machine's own login — it never leaves this machine
			</label>
			{choosing ? (
				<div className="conn-own-command">
					<Command text={THIS_MACHINE_CLAUDE_COMMAND} label="The command for this machine" />
					<p className="field-note">
						Run it in a terminal on this machine. It runs <code>claude setup-token</code> there and hands the token to
						the machine's runner, not to Windlass.
					</p>
					<Waiting>Waiting for the machine to report the login…</Waiting>
				</div>
			) : null}
		</fieldset>
	);
}

/** One agent on one machine: how it pays there, and what to do there where something is needed. */
function MachineAgent({
	cell,
	harness,
	selected,
	target,
	onMachines,
}: {
	cell: ConnectionCell;
	harness: HarnessId;
	/** Whether this agent on this machine is what runs work with nothing chosen. */
	selected: boolean;
	target: boolean;
	onMachines(list: MachineSummary[]): void;
}) {
	// An agent that pays there as on Hosted says so, with what pays; where nothing pays for it anywhere, quietly that.
	const paying = cell.state === "plan" || cell.state === "key";
	const same = cell.followsHosted && paying;
	const unpaid = cell.account && cell.state === "none";
	// An agent not signed in there is only a quiet fact, unless it is the one that runs work.
	const needed = selected && cell.state === "none" && !cell.account;
	const tag = same ? "Same as Hosted" : unpaid ? "Nothing pays yet" : needed ? "Sign in needed" : cell.label;
	const tone = same ? "good" : unpaid ? "quiet" : needed ? "warn" : TONES[cell.state];
	const detail = same ? cell.label : unpaid ? null : cell.detail;
	return (
		<li
			id={cell.id}
			className={`conn-machine-agent${target ? " conn-target" : ""}`}
			data-state={cell.state}
			aria-current={target || undefined}
		>
			<span className="conn-agent">
				<AgentGlyph harness={harness} size={14} />
				{HARNESS_NAMES[harness]}
			</span>
			<span className="conn-machine-state">
				<StatusTag tone={tone} className="conn-state">
					{tag}
				</StatusTag>
				{cell.badge ? (
					<StatusTag tone={cell.badge.tone} pill className="conn-badge">
						{cell.badge.text}
					</StatusTag>
				) : null}
				{detail ? <span className="conn-detail">{detail}</span> : null}
				{cell.action?.kind === "machines" || needed ? (
					<a className="link conn-link" {...linkProps({ name: "machines" })}>
						Open Machines
					</a>
				) : null}
			</span>
			{cell.ownLogin ? <OwnLogin harness={harness} own={cell.ownLogin} onMachines={onMachines} /> : null}
		</li>
	);
}

function MachineCard({
	machine,
	inputs,
	run,
	target,
	onMachines,
}: {
	machine: MachineSummary;
	inputs: ConnectionInputs;
	/** What runs work with nothing chosen, once known. */
	run: ResolvedRun | null;
	target: string | null;
	onMachines(list: MachineSummary[]): void;
}) {
	const here =
		run !== null &&
		(run.place === "any-machine" || (run.place !== "hosted" && run.place.machine === machine.machineId));
	const cells = HARNESS_DISPLAY_ORDER.map(harness => ({ harness, cell: machineCell(harness, machine, inputs) }));
	const absent = cells.filter(one => one.cell.state === "absent");
	return (
		<div className="conn-machine" data-machine={machine.machineId}>
			<h3 className="conn-machine-name">
				<MachineIcon size={14} />
				{machineLabel(machine)}
			</h3>
			<ul className="conn-machine-agents">
				{cells
					.filter(one => one.cell.state !== "absent")
					.map(({ harness, cell }) => (
						<MachineAgent
							key={harness}
							cell={cell}
							harness={harness}
							selected={here && run?.agent === harness}
							target={target === cell.id}
							onMachines={onMachines}
						/>
					))}
			</ul>
			{absent.length ? (
				<p className="conn-machine-absent">
					{absent.map(({ harness, cell }) => (
						<span
							key={harness}
							id={cell.id}
							className={`conn-machine-absent-agent${target === cell.id ? " conn-target" : ""}`}
							aria-current={target === cell.id || undefined}
						>
							{HARNESS_NAMES[harness]}
						</span>
					))}
					<span className="conn-machine-absent-what">not on this machine</span>
					<a className="link" {...linkProps({ name: "machines" })}>
						Set up on Machines
					</a>
				</p>
			) : null}
		</div>
	);
}

// ---- when a plan hits its limit ------------------------------------------------------------------------------------

function LimitCard({
	row,
	choices,
	account,
	target,
	saving,
	onSave,
}: {
	row: LimitRow;
	choices: readonly PayWithChoice[];
	/** Who the plan is connected as; null where no plan can pay (a choice saved earlier outlived it). */
	account: string | null;
	target: boolean;
	saving: boolean;
	onSave(patch: Pick<PayWithChoice, "harness" | "payWith" | "whenLimited">): void;
}) {
	const { harness, provider, key, fixed } = row;
	const choice = choices.find(one => one.harness === harness) ?? {
		harness,
		payWith: "plan-then-key" as const,
		whenLimited: null,
		updatedAt: null,
	};
	const limitedApplies = choice.payWith === "plan-then-key" && key !== null;
	// Where it no longer applies, a choice saved earlier can still go back to the default (and the card with it), and
	// nothing else is offered.
	const limitedFixed = !limitedApplies && choice.whenLimited === null;
	const ids = { pay: `pay-${harness}-with`, limited: `pay-${harness}-limited` };
	// Agents that run on the plan with no choice of their own (Windlass on the ChatGPT plan) follow their own rule,
	// said first; the choice below is the plan agent's, named on every card so that both read the same.
	const name = HARNESS_NAMES[harness];
	return (
		<div className={`conn-pay${target ? " conn-target" : ""}`} id={`pay-${harness}`} aria-current={target || undefined}>
			<div className="conn-pay-who">
				<h3 className="conn-limit-name">{PLAN_NAMES[provider]}</h3>
				<p className="conn-pay-what">
					<span>{row.plan ? (account ?? "Connected") : "Not connected"}</span>
					{key ? <span>{`${SOURCE_NAMES[provider]} key …${key.last4}`}</span> : null}
					{row.where === "machine" ? <span>On your own machines only</span> : null}
				</p>
			</div>
			{fixed.map(agent => (
				<p key={agent} className="conn-pay-windlass">
					{limitMeaning(choices, agent, row, HARNESS_NAMES[agent])}
				</p>
			))}
			<div className="conn-pay-field conn-pay-with">
				<label className="label" htmlFor={ids.pay}>
					{`When ${name} runs: pay with`}
				</label>
				<Select<PayWith>
					id={ids.pay}
					menuLabel="Pay with"
					value={choice.payWith}
					disabled={saving}
					onChange={payWith => onSave({ ...choice, payWith })}
					options={(Object.keys(PAY_WITH_WORDS) as PayWith[]).map(id => ({ value: id, label: PAY_WITH_WORDS[id] }))}
				/>
			</div>
			<div className="conn-pay-field conn-pay-limited">
				<label className="label" htmlFor={ids.limited}>
					At the plan's limit
				</label>
				<Select<string>
					id={ids.limited}
					menuLabel="At the plan's limit"
					value={choice.whenLimited ?? DEFAULT_LIMITED}
					disabled={saving || limitedFixed}
					onChange={next => onSave({ ...choice, whenLimited: next === DEFAULT_LIMITED ? null : (next as WhenLimited) })}
					options={[
						{ value: DEFAULT_LIMITED, label: "Items wait, sessions ask" },
						...(Object.keys(WHEN_LIMITED_WORDS) as WhenLimited[])
							.filter(id => limitedApplies || id === choice.whenLimited)
							.map(id => ({ value: id, label: WHEN_LIMITED_WORDS[id] })),
					]}
				/>
			</div>
			<p className="conn-pay-meaning" role="status">
				{limitMeaning(choices, harness, row, name)}
			</p>
		</div>
	);
}

function LimitsSkeleton() {
	return (
		<Loading label="Loading what happens at a plan's limit" className="conn-pays">
			<div className="conn-pay" aria-hidden="true">
				<div className="conn-pay-who">
					<Skeleton width={120} />
				</div>
				<SkeletonField className="conn-pay-with" />
				<SkeletonField className="conn-pay-limited" />
			</div>
		</Loading>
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
	// The demo user connects no plans: only keys. What pays follows the saved Pay with choices once they are read.
	const unpriced = read && auth.profile.demo ? { ...read, plans: { allowed: false, plans: [] } } : read;
	const inputs = unpriced && payWith.choices ? { ...unpriced, payWith: payWith.choices } : unpriced;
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
					<SettingsGroup id="connections-pay" title="When a plan hits its limit">
						<LoadError subject="What pays at a plan's limit" error={payWith.error} reload={payWith.reload} />
					</SettingsGroup>
				) : cards === null && inputs !== null && limitRows(inputs, [], limitContext).some(row => row.choosable) ? (
					<SettingsGroup id="connections-pay" title="When a plan hits its limit">
						<LimitsSkeleton />
					</SettingsGroup>
				) : cards?.length ? (
					<SettingsGroup
						id="connections-pay"
						title="When a plan hits its limit"
						lede="With a plan and a key from the same provider, choose what pays and what happens at the plan's limit."
					>
						<div className="conn-pays">
							{cards.map(row => (
								<LimitCard
									key={row.provider}
									row={row}
									choices={payWith.choices ?? []}
									account={row.plan?.account ?? (row.provider === "openai" ? (inputs?.chatgptAccount ?? null) : null)}
									target={target === `pay-${row.harness}`}
									saving={payWith.saving === row.harness}
									onSave={patch => void payWith.save(patch)}
								/>
							))}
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
