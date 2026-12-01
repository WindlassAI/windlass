/**
 * The Connections page's rows (screens/Connections.tsx): each plan and key the account connected, connected ones
 * first, and what it runs on Hosted as the saved Pay with choices let it, which it backs up, and which agents a
 * choice sets it aside for; the row an agent's link lands on. What pays comes from lib/connections.ts (`paidBy`,
 * the server's `whatPays`). Pure: no React, no client.
 */
import { type HarnessId, type MachineSummary, type ModelProvider, type PlanProvider } from "@contract";
import { payWithFor, planCheckFailed } from "../../../server/src/pay-with.js";
import { PLAN_OFF } from "../../../server/src/sandbox/availability.js";
import {
	hostedCatalog,
	hostedProviders,
	keyProviders,
	planProviders,
	capabilitiesOf,
} from "../../../server/src/sandbox/harnesses.js";
import { HARNESS_DISPLAY_ORDER, HARNESS_NAMES } from "./acp";
import { andList } from "./format";

import {
	type ConnectionInputs,
	type CredentialRowId,
	cellId,
	clause,
	connectedPlan,
	machineCell,
	mayConnect,
	paidBy,
	rowOf,
	usablePlan,
	whyUnpaid,
} from "./connections-page";
import type { LimitRow } from "./connection-limits";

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
	/**
	 * Connected, but paying for nothing now: no agent runs on it, it backs nothing up, and it pays on no machine the
	 * account can pair. Its state is said quietly, not as a working connection.
	 */
	idle: boolean;
}

export const PLAN_ORDER: readonly PlanProvider[] = ["openai", "anthropic"];
const KEY_ORDER: readonly ModelProvider[] = ["openai", "anthropic", "google", "openrouter"];

/**
 * Whether the saved Pay with choice lets a plan or a key pay for `harness` (`payWithFor`): a plan unless "Key only",
 * a key unless "Plan only".
 */
function payWithLets(harness: HarnessId, kind: "plan" | "key", inputs: ConnectionInputs): boolean {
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
		const connected = connectedPlan(provider, inputs);
		// A plan connected before plans were switched off keeps its row: it holds its provider's key back.
		if (!mayConnect(provider, inputs) && !connected) continue;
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
			// Green only where it pays for something the account can run now: on Hosted, or on a machine it has.
			idle: checked && !runs.length && !onMachines.length,
		});
	}
	for (const provider of KEY_ORDER) {
		const key = inputs.keys.find(one => one.provider === provider);
		// The agent on the account's models runs on a key only where the key offers it a model (`hostedCatalog`).
		const offersModel = (harness: HarnessId) =>
			capabilitiesOf(harness).models !== "account" ||
			(key !== undefined && (hostedCatalog(harness, [key])?.models.some(model => model.id !== "default") ?? false));
		const could = key?.ok
			? HARNESS_DISPLAY_ORDER.filter(harness => keyProviders(harness).includes(provider) && offersModel(harness))
			: [];
		const serves = could.filter(harness => payWithLets(harness, "key", inputs));
		const aside = could.filter(harness => !serves.includes(harness));
		// Behind a plan that pays for the agent's default, the key is that plan's backup (`paidBy`'s `backup`) where Pay
		// with makes it one, and runs nothing for it otherwise. It runs the agent only where a key is what pays: a plan
		// that stopped working or failed its check holds the key back unless Pay with lets it pay (decideRun).
		const payers = new Map(serves.map(harness => [harness, paidBy(harness, undefined, "hosted", inputs)]));
		const backupFor = serves.filter(harness => payers.get(harness)?.plan && payers.get(harness)?.backup === provider);
		const runs = serves.filter(harness => {
			const payer = payers.get(harness);
			return !!payer && !payer.plan;
		});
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
			idle: key?.ok === true && !runs.length && !backupFor.length,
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

/** A credential a Pay with choice sets aside, plainly: "Claude Code is set to pay with your key only." */
export function setAsideWords(aside: { agents: HarnessId[]; payWith: "plan" | "key" }): string {
	const verb = aside.agents.length > 1 ? "are" : "is";
	return `${agentNames(aside.agents)} ${verb} set to pay with your ${aside.payWith === "key" ? "key" : "plan"} only.`;
}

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
	const aside = row.setAside ? setAsideWords(row.setAside) : null;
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
