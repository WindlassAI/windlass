/**
 * Connections: what the account connected and what each connection is used for (lib/connections.ts
 * `credentialRows`), then the agent and model that run work with nothing chosen, what each paired machine runs on,
 * and, for a provider with both a plan and a key, what happens at the plan's limit (Pay with, saved per agent in the
 * user's actor: server/src/pay-with.ts). One connection is enough: the agent follows from it (`connectedDefault`), and
 * Settings → Models overrides it. A link names a row as the fragment (`/connections#plan-openai`); an agent's Hosted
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
import { useEffect, useState } from "react";
import { THIS_MACHINE_CLAUDE_COMMAND } from "../../../server/src/contract/machine-setup.js";
import { payWithFor } from "../../../server/src/pay-with.js";
import { connectedDefault, machineHarness, usesAccountModels } from "../../../server/src/sandbox/harnesses.js";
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
	connectionsTarget,
	credentialRows,
	hostedCell,
	hostedCredentialsFrom,
	type LimitRow,
	limitRows,
	machineCell,
	anyAgentConnected,
	runLine,
	usedByWords,
} from "../lib/connections";
import { machineLabel, settingsKeyUpgrade } from "../lib/machines";
import { harnessOptions, SOURCE_NAMES } from "../lib/models";
import { linkProps, useHash } from "../lib/router";
import { payerWords, placeName, runModelName, runOf } from "../lib/run";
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

function ConnectionList({ inputs, target }: { inputs: ConnectionInputs; target: string | null }) {
	return (
		<ul className="settings-list conn-list" aria-label="Your plans and keys">
			{credentialRows(inputs).map(row => {
				const uses = <UsedBy row={row} />;
				const marked = target === row.id;
				if (row.id === "plan-openai")
					return <ChatgptPlan key={row.id} uses={uses} target={marked} refresh={inputs.plans} />;
				if (row.id === "plan-anthropic")
					return <ClaudePlan key={row.id} uses={uses} target={marked} refresh={inputs.plans} />;
				return (
					<KeyRow
						key={row.id}
						provider={row.provider}
						saved={inputs.keys.find(one => one.provider === row.provider)}
						uses={uses}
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

/** The agent, model and payer that run work with nothing chosen: the account's defaults over what it connected. */
function RunsYourWork({ inputs, machines }: { inputs: ConnectionInputs; machines: readonly MachineSummary[] }) {
	const { platform } = useApp();
	const account = useAccount();
	const models = useModels();
	const defaults = account.settings?.defaults ?? null;
	const settingsLink = (
		<a className="link" {...linkProps({ name: "settings", section: "settings-models" })}>
			Settings → Models
		</a>
	);
	if (!anyAgentConnected(inputs, machines))
		return (
			<p className="conn-runs" data-state="none">
				Connect a plan or add a key above, and your work runs on it. To pick an agent yourself, use {settingsLink}.
			</p>
		);
	if (!defaults || !platform.info || (models.list === null && models.reading))
		return account.error ? (
			<LoadError inline error={account.error} reload={account.reload} />
		) : (
			<Loading label="Loading what runs your work" className="conn-runs">
				<Skeleton width="55%" />
			</Loading>
		);
	const credentials = hostedCredentialsFrom(inputs);
	const run = runOf({
		account: defaults,
		sizes: platform.info.hostedSizes,
		connected: connectedDefault(credentials, inputs.chatgpt, machines),
	});
	const list = usesAccountModels(run.agent)
		? models.list
		: harnessOptions(null, run.agent, undefined, credentials).models;
	const modelId = run.model ?? (usesAccountModels(run.agent) ? (list?.defaultModel ?? null) : null);
	const line = runLine(
		{
			agent: run.agent,
			modelId,
			model: runModelName(run, list),
			place: run.place === "hosted" ? null : placeName(run.place, machines),
		},
		inputs,
		payerWords(run, machines, inputs),
	);
	const chosen = run.sources.agent !== "deployment";
	return (
		<div className="conn-runs" data-agent={run.agent}>
			<p className="conn-runs-line">
				<AgentGlyph harness={run.agent} size={14} />
				<span>{line}</span>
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
	none: "off",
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
	const plan = machineHarness(harness)?.planProviders[0];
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
					{busy ? "Switching back…" : "Switch back to your plan"}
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
				Your {plan ? PLAN_NAMES[plan] : "plan"}, from Windlass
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
	target,
	onMachines,
}: {
	cell: ConnectionCell;
	hosted: ConnectionCell;
	harness: HarnessId;
	target: boolean;
	onMachines(list: MachineSummary[]): void;
}) {
	// An agent that pays there as on Hosted says so, with what pays on Hosted where something does.
	const paying = hosted.state === "plan" || hosted.state === "key";
	const tag = cell.followsHosted ? "Same as Hosted" : cell.label;
	const tone = cell.followsHosted ? (paying ? "good" : "quiet") : TONES[cell.state];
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
				{cell.action?.kind === "machines" ? (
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
	target,
	onMachines,
}: {
	machine: MachineSummary;
	inputs: ConnectionInputs;
	target: string | null;
	onMachines(list: MachineSummary[]): void;
}) {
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
							target={target === cell.id}
							onMachines={onMachines}
						/>
					))}
			</ul>
			{absent.length ? (
				<p className="conn-machine-absent">
					{absent.map(({ harness, cell }) => (
						<span key={harness} id={cell.id} className="conn-machine-absent-agent">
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

/** What the choice means for each kind of turn, in a short sentence (`payWithFor`, the rule the resolver will apply). */
function payWithMeaning(choices: readonly PayWithChoice[], harness: HarnessId, keyName: string, hasKey: boolean) {
	const item = payWithFor(choices, harness, "item", hasKey);
	const session = payWithFor(choices, harness, "interactive", hasKey);
	if (item.payWith === "key")
		return hasKey
			? `Only your ${keyName} key pays. The plan is not used.`
			: `Set to key only, but no ${keyName} key is saved, so nothing pays. Choose the plan again.`;
	if (!hasKey) return `No ${keyName} key saved, so a limited plan waits for its reset.`;
	if (item.payWith === "plan") return "Only the plan pays. At its limit, work waits for the reset.";
	const words: Record<WhenLimited, string> = {
		wait: "wait for the reset",
		key: `switch to your ${keyName} key`,
		ask: "ask you first",
	};
	if (item.whenLimited === session.whenLimited)
		return `At the plan's limit, items and sessions ${words[item.whenLimited]}.`;
	return `At the plan's limit, items ${words[item.whenLimited]} and sessions ${words[session.whenLimited]}.`;
}

/** Windlass on the ChatGPT plan has no choice of its own (pay-with.ts): what it does at the limit, in a sentence. */
function windlassLimitWords(choices: readonly PayWithChoice[], hasKey: boolean): string {
	if (!hasKey) return "No OpenAI key saved, so a limited plan waits for its reset.";
	const item = payWithFor(choices, "windlass", "item", true);
	const session = payWithFor(choices, "windlass", "interactive", true);
	const words = (limited: WhenLimited) =>
		limited === "ask" ? "ask you first" : limited === "key" ? "switch to your OpenAI key" : "wait and offer your key";
	return item.whenLimited === session.whenLimited
		? `At the plan's limit, Windlass's items and sessions ${words(item.whenLimited)}.`
		: `At the plan's limit, Windlass's items ${words(item.whenLimited)} and its sessions ${words(session.whenLimited)}.`;
}

function LimitCard({
	row,
	choices,
	saving,
	onSave,
}: {
	row: LimitRow;
	choices: readonly PayWithChoice[];
	saving: boolean;
	onSave(patch: Pick<PayWithChoice, "harness" | "payWith" | "whenLimited">): void;
}) {
	const { harness, provider, plan, key } = row;
	const keyName = SOURCE_NAMES[provider];
	const choice = choices.find(one => one.harness === harness) ?? {
		harness,
		payWith: "plan-then-key" as const,
		whenLimited: null,
		updatedAt: null,
	};
	const limitedApplies = choice.payWith === "plan-then-key" && key !== null;
	const ids = { pay: `pay-${harness}-with`, limited: `pay-${harness}-limited` };
	// The ChatGPT plan runs Windlass first; its stored choice is Codex's, which Windlass does not follow.
	const windlass = provider === "openai";
	const who = (
		<div className="conn-pay-who">
			<h3 className="conn-limit-name">{PLAN_NAMES[provider]}</h3>
			<p className="conn-pay-what">
				<span>{plan?.account ?? "Connected"}</span>
				{key ? <span>{`${keyName} key …${key.last4}`}</span> : null}
			</p>
		</div>
	);
	if (!row.choosable)
		return (
			<div className="conn-pay conn-pay-plain" id={`pay-${harness}`}>
				{who}
				<p className="conn-pay-meaning" role="status">
					{windlass ? windlassLimitWords(choices, key !== null) : payWithMeaning(choices, harness, keyName, false)}
				</p>
			</div>
		);
	return (
		<div className={`conn-pay${windlass ? " conn-pay-windlass-first" : ""}`} id={`pay-${harness}`}>
			{who}
			{windlass ? <p className="conn-pay-windlass">{windlassLimitWords(choices, key !== null)}</p> : null}
			<div className="conn-pay-field conn-pay-with">
				<label className="label" htmlFor={ids.pay}>
					{windlass ? "When Codex runs: pay with" : "Pay with"}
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
				{payWithMeaning(choices, harness, keyName, key !== null)}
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

export function Connections() {
	const { platform } = useApp();
	const auth = useAuth();
	const { inputs, error, reload } = useConnectionInputs();
	const machinesOffered = Boolean(platform.info?.machines);
	const machines = useMachines(machinesOffered);
	const list = machinesOffered ? (machines.list ?? []) : [];
	const payWith = usePayWith();
	const fragment = decodeURIComponent(useHash().slice(1));
	const target = inputs ? connectionsTarget(fragment, inputs) : null;
	const ready = inputs !== null && (!machinesOffered || machines.list !== null);
	// The row a link names may arrive after the page: once it is there, it is brought into view.
	useEffect(() => {
		if (!ready || !target) return;
		document.getElementById(target)?.scrollIntoView({ block: "center" });
	}, [ready, target]);
	const limits = inputs && payWith.choices ? limitRows(inputs, payWith.choices) : null;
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
							<ConnectionList
								// The demo user connects no plans: only keys.
								inputs={auth.profile.demo ? { ...inputs, plans: { allowed: false, plans: [] } } : inputs}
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
					{inputs === null || (machinesOffered && machines.list === null && !machines.error) ? (
						<Loading label="Loading what runs your work" className="conn-runs">
							<Skeleton width="55%" />
						</Loading>
					) : (
						<RunsYourWork inputs={inputs} machines={list} />
					)}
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
										target={target}
										onMachines={machines.replace}
									/>
								))}
							</div>
						)}
					</SettingsGroup>
				) : null}

				{limits === null || limits.length > 0 ? (
					<SettingsGroup
						id="connections-pay"
						title="When a plan hits its limit"
						lede="With a plan and a key from the same provider, choose what pays and what happens at the plan's limit."
					>
						{limits === null || payWith.choices === null ? (
							payWith.error || error ? (
								<LoadError
									subject="Who pays"
									error={payWith.error ?? error}
									reload={payWith.error ? payWith.reload : reload}
								/>
							) : (
								<LimitsSkeleton />
							)
						) : (
							<div className="conn-pays">
								{limits.map(row => (
									<LimitCard
										key={row.provider}
										row={row}
										choices={payWith.choices ?? []}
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
						)}
					</SettingsGroup>
				) : null}
			</SettingsLayout>
		</main>
	);
}
