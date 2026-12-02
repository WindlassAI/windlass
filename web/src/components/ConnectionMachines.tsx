/**
 * Connections' machines block (screens/Connections.tsx): each paired machine's agents and what pays for each there
 * (lib/connections.ts `machineCell`): as on Hosted, a login of its own kept there (Claude Code's or Codex's, with the way back),
 * its own sign-in, or what to do on the Machines page.
 */
import { type HarnessId, type MachineHarnessId, type MachineSummary } from "@contract";
import { useEffect, useState } from "react";
import { OWN_LOGIN_COMMANDS } from "../../../server/src/contract/machine-setup.js";
import type { ResolvedRun } from "../../../server/src/factory/decide-run";
import { machineHarness } from "../../../server/src/sandbox/harnesses.js";
import { Command } from "./Command";
import { MachineIcon } from "./Icons";
import { AgentGlyph } from "./ui/Pill";
import { StatusTag, type StatusTone, Waiting } from "./ui/StatusTag";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "../lib/acp";
import { type ConnectionCell, type ConnectionInputs, machineCell } from "../lib/connections-page";
import { machineLabel } from "../lib/machines";
import { linkProps } from "../lib/router";
import { useApp, useAuth } from "../state/app";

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
 * A machine's agent that can keep a login of its own there (`ownMachineLogin`: Claude Code, Codex): the plan from
 * Windlass, or that login. Choosing the login shows the command to run on the machine (`OWN_LOGIN_COMMANDS`); its
 * runner's report turns the row over to "kept" by itself. A kept login offers the way back, which the runner carries
 * out (`removeMachineLogin`).
 */
function OwnLogin({
	harness,
	own,
	onMachines,
}: {
	harness: MachineHarnessId;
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
				.removeMachineLogin({ machineId: own.machineId, agent: harness })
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
	const login = OWN_LOGIN_COMMANDS[harness];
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
					{login ? (
						<>
							<Command text={login.command} label="The command for this machine" />
							<p className="field-note">Run it in a terminal on this machine. {login.note}</p>
						</>
					) : null}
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
	const agent = machineHarness(harness)?.id;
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
			{cell.ownLogin && agent ? <OwnLogin harness={agent} own={cell.ownLogin} onMachines={onMachines} /> : null}
		</li>
	);
}

export function MachineCard({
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
