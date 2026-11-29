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
	type WhenLimited,
} from "@contract";
import { useEffect, useRef, useState } from "react";
import { THIS_MACHINE_CLAUDE_COMMAND } from "../../../server/src/contract/machine-setup.js";
import type { ResolvedRun } from "../../../server/src/factory/resolve-run";
import { payWithFor } from "../../../server/src/pay-with.js";
import { connectedDefault, usesAccountModels } from "../../../server/src/sandbox/harnesses.js";
import { ChatgptPlan } from "../components/ChatgptPlan";
import { ClaudePlan } from "../components/ClaudePlan";
import { Command } from "../components/Command";
import { MachineIcon } from "../components/Icons";
import { KeyRow } from "../components/ModelProviders";
import { SettingsGroup, SettingsLayout } from "../components/SettingsGroups";
import { LoadError, Loading, Select, Skeleton, SkeletonButton, SkeletonField } from "../components/ui";
import { AgentGlyph } from "../components/ui/Pill";
import { StatusTag, type StatusTone, Waiting } from "../components/ui/StatusTag";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "../lib/acp";
import {
	type ConnectionCell,
	type ConnectionInputs,
	type CredentialRow,
	type CredentialRowId,
	connectionsTarget,
	credentialRows,
	hostedCell,
	hostedCredentialsFrom,
	type LimitRow,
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
import { useConnectionInputs, usePayWith } from "../state/connections";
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
			{words.also ? <span className="conn-uses-also">{words.also}</span> : null}
		</p>
	);
}

function ConnectionList({
	inputs,
	using,
	limits,
	target,
}: {
	inputs: ConnectionInputs;
	/** The row behind the run line and the agent that runs on it, once the run is known. */
	using: { agent: HarnessId; row: CredentialRowId } | null;
	limits: readonly LimitRow[] | null;
	target: string | null;
}) {
	return (
		<ul className="settings-list conn-list" aria-label="Your plans and keys">
			{credentialRows(inputs, using).map(row => {
				const marked = target === row.id;
				if (row.kind === "plan") {
					const limit = limits?.find(one => one.provider === row.provider && !one.choosable);
					const uses = (
						<>
							<UsedBy row={row} />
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
						uses={<UsedBy row={row} />}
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
	| { state: "error"; error: string; reload(): void }
	| { state: "none" }
	| { state: "ready"; run: ResolvedRun; line: string; row: CredentialRowId | null };

/** The agent, model and payer that run work with nothing chosen: the account's defaults over what it connected. */
function useRunNow(inputs: ConnectionInputs | null, machines: readonly MachineSummary[] | null): RunNow {
	const { platform } = useApp();
	const auth = useAuth();
	const account = useAccount();
	const models = useModels();
	if (!platform.info && platform.error) return { state: "error", error: platform.error, reload: platform.reload };
	if (!inputs || !machines) return { state: "loading" };
	if (!anyAgentConnected(inputs, machines)) return { state: "none" };
	if (account.error) return { state: "error", error: account.error, reload: account.reload };
	const defaults = account.settings?.defaults ?? null;
	if (!defaults || !platform.info || (models.list === null && models.reading)) return { state: "loading" };
	const credentials = hostedCredentialsFrom(inputs);
	const run = runOf({
		account: defaults,
		sizes: platform.info.hostedSizes,
		// As everywhere else (`useConnectedDefault`): the demo user starts on the deployment's agent.
		connected: auth.profile.demo ? undefined : connectedDefault(credentials, inputs.chatgpt, machines),
	});
	const list = usesAccountModels(run.agent)
		? models.list
		: harnessOptions(null, run.agent, undefined, credentials).models;
	const modelId = run.model ?? (usesAccountModels(run.agent) ? (list?.defaultModel ?? null) : null);
	const machine =
		run.place === "hosted" || run.place === "any-machine"
			? null
			: (machines.find(one => one.machineId === (run.place as { machine: string }).machine) ?? null);
	const payer = runPayer(run.agent, modelId, run.place === "hosted" ? "hosted" : machine, inputs);
	const line = runLine(
		{
			agent: run.agent,
			model: runModelName(run, list),
			place: run.place === "hosted" ? null : placeName(run.place, machines),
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
	if (now.state === "none")
		return (
			<p className="conn-runs" data-state="none">
				Connect a plan or add a key above, and your work runs on it. To pick an agent yourself, use {settingsLink}.
			</p>
		);
	if (now.state === "error") return <LoadError inline error={now.error} reload={now.reload} />;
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
	hosted,
	onMachines,
}: {
	harness: HarnessId;
	own: NonNullable<ConnectionCell["ownLogin"]>;
	/** What pays on Hosted, which the machine goes back to: named only where it is a plan or a key. */
	hosted: ConnectionCell;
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
	const paying = hosted.state === "plan" || hosted.state === "key";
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
						: hosted.state === "plan"
							? "Switch back to your plan"
							: hosted.state === "key"
								? "Switch back to your key"
								: "Stop using this machine's login"}
				</button>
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
				{paying ? `Your ${hosted.label}, from Windlass` : "What pays on Hosted"}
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
	hosted,
	harness,
	selected,
	target,
	onMachines,
}: {
	cell: ConnectionCell;
	hosted: ConnectionCell;
	harness: HarnessId;
	/** Whether this agent on this machine is what runs work with nothing chosen. */
	selected: boolean;
	target: boolean;
	onMachines(list: MachineSummary[]): void;
}) {
	// An agent that pays there as on Hosted says so, with what pays on Hosted where something does.
	const paying = hosted.state === "plan" || hosted.state === "key";
	// An agent not signed in there is only a quiet fact, unless it is the one that runs work.
	const needed = selected && cell.state === "none" && !cell.followsHosted;
	const tag = cell.followsHosted ? "Same as Hosted" : needed ? "Sign in needed" : cell.label;
	const tone = cell.followsHosted ? (paying ? "good" : "quiet") : needed ? "warn" : TONES[cell.state];
	const detail = cell.followsHosted ? (paying ? hosted.label : null) : cell.detail;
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
				{cell.badge && cell.followsHosted ? (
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
			{cell.ownLogin ? (
				<OwnLogin harness={harness} own={cell.ownLogin} hosted={hosted} onMachines={onMachines} />
			) : null}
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
	const cells = HARNESS_DISPLAY_ORDER.map(harness => {
		const hosted = hostedCell(harness, inputs);
		return { harness, hosted, cell: machineCell(harness, machine, hosted) };
	});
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
					.map(({ harness, hosted, cell }) => (
						<MachineAgent
							key={harness}
							cell={cell}
							hosted={hosted}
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

/**
 * What a plan's limit does for `harness`'s turns, as the resolver will apply it (`payWithFor`), in a short sentence.
 * `who` names the agent where the card covers more than one.
 */
function limitMeaning(choices: readonly PayWithChoice[], harness: HarnessId, row: LimitRow, who?: string): string {
	const keyName = SOURCE_NAMES[row.provider];
	const hasKey = row.key !== null;
	const item = payWithFor(choices, harness, "item", hasKey);
	const session = payWithFor(choices, harness, "interactive", hasKey);
	const lead = who ? `When ${who} runs, ` : "";
	const said = (sentence: string) => (lead ? lead + sentence : sentence[0]!.toUpperCase() + sentence.slice(1));
	if (item.payWith === "key")
		return hasKey
			? said(`only your ${keyName} key pays. The plan is not used.`)
			: said(`it is set to key only, but no ${keyName} key is saved, so nothing pays. Choose the plan again.`);
	if (!hasKey) return said("at its limit, work waits for the reset.");
	if (item.payWith === "plan" && !item.keyWhenLimited)
		return said("only the plan pays. At its limit, work waits for the reset.");
	const words = (rule: typeof item) =>
		rule.whenLimited === "key"
			? `switch to your ${keyName} key`
			: rule.whenLimited === "ask"
				? "ask you first"
				: rule.keyWhenLimited
					? "wait and offer your key"
					: "wait for the reset";
	if (words(item) === words(session)) return said(`at the plan's limit, items and sessions ${words(item)}.`);
	return said(`at the plan's limit, items ${words(item)} and sessions ${words(session)}.`);
}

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
	/** Who the plan is connected as. */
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
	const ids = { pay: `pay-${harness}-with`, limited: `pay-${harness}-limited` };
	// Agents that run on the plan with no choice of their own (Windlass on the ChatGPT plan) follow their own rule:
	// the choice below is the plan agent's, named where the card covers more than one.
	const name = fixed.length ? HARNESS_NAMES[harness] : undefined;
	return (
		<div
			className={`conn-pay${fixed.length ? " conn-pay-windlass-first" : ""}${target ? " conn-target" : ""}`}
			id={`pay-${harness}`}
			aria-current={target || undefined}
		>
			<div className="conn-pay-who">
				<h3 className="conn-limit-name">{PLAN_NAMES[provider]}</h3>
				<p className="conn-pay-what">
					<span>{account ?? "Connected"}</span>
					{key ? <span>{`${SOURCE_NAMES[provider]} key …${key.last4}`}</span> : null}
				</p>
			</div>
			{fixed.map(agent => (
				<p key={agent} className="conn-pay-windlass">
					{limitMeaning(choices, agent, row, HARNESS_NAMES[agent])}
				</p>
			))}
			<div className="conn-pay-field conn-pay-with">
				<label className="label" htmlFor={ids.pay}>
					{name ? `When ${name} runs: pay with` : "Pay with"}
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
					disabled={saving || !limitedApplies}
					onChange={next => onSave({ ...choice, whenLimited: next === DEFAULT_LIMITED ? null : (next as WhenLimited) })}
					options={[
						{ value: DEFAULT_LIMITED, label: "Items wait, sessions ask" },
						...(Object.keys(WHEN_LIMITED_WORDS) as WhenLimited[]).map(id => ({
							value: id,
							label: WHEN_LIMITED_WORDS[id],
						})),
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
	const { inputs: read, error, reload } = useConnectionInputs();
	const machinesOffered = Boolean(platform.info?.machines);
	const machines = useMachines(machinesOffered);
	const list = machinesOffered ? (machines.list ?? []) : [];
	const machinesKnown =
		platform.info !== null && (!machinesOffered || machines.list !== null || machines.error !== null);
	const payWith = usePayWith();
	// The demo user connects no plans: only keys. What pays follows the saved Pay with choices once they are read.
	const unpriced = read && auth.profile.demo ? { ...read, plans: { allowed: false, plans: [] } } : read;
	const inputs = unpriced && payWith.choices ? { ...unpriced, payWith: payWith.choices } : unpriced;
	const now = useRunNow(inputs, machinesKnown ? list : null);
	const using = now.state === "ready" && now.row ? { agent: now.run.agent, row: now.row } : null;
	const limits = inputs && payWith.choices ? limitRows(inputs, payWith.choices) : null;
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
							<ConnectionList inputs={inputs} using={using} limits={limits} target={target} />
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
				) : cards === null && inputs !== null && limitRows(inputs, []).some(row => row.choosable) ? (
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
