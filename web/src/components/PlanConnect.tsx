import type { ModelPlans, ModelPlanStatus, PlanProvider } from "@contract";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useApp, useAuth } from "../state/app";
import { planBadge } from "../lib/connections";
import { PROVIDERS_CHANGED, useNow } from "../state/hooks";
import { AnthropicLogo, OpenAILogo } from "./AgentLogos";
import { Command } from "./Command";
import { ConnectionRow } from "./ConnectionRow";
import { SkeletonBadge, SkeletonButton, SkeletonText } from "./ui/Skeleton";
import { StatusTag, Waiting } from "./ui/StatusTag";

/**
 * A line whose parts are split by " · " (an account and its plan, "ada@example.com · Plus") as the row's parts, which
 * the row separates itself (`ConnectionRow`), so a dot neither starts nor ends a wrapped line.
 */
const lineParts = (line: string) => line.split(" · ").map(part => <span key={part}>{part}</span>);

/** The command a terminal runs to connect each plan (the `cli/` package); the connect page names them too. */
export const CONNECT_COMMANDS: Record<PlanProvider, string> = {
	anthropic: "npx @windlassai/cli connect claude",
	openai: "npx @windlassai/cli connect codex",
};
const POLL_MS = 2_000;

/**
 * One plan as `modelPlans` has it, and whether the account may connect plans. `wait` starts watching for the plan to
 * arrive from the command: a new or replaced plan (its `addedAt` changed) ends the wait and lets the pickers know.
 * `plans`: the plans as the page read them, used instead of a read of its own except while waiting.
 */
export function usePlanConnect(provider: PlanProvider, plans?: ModelPlans) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [allowed, setAllowed] = useState(false);
	/** Why the plans could not be read the last time they were asked for. */
	const [error, setError] = useState<string | null>(null);
	const [plan, setPlan] = useState<ModelPlanStatus | null>(null);
	/** Whether the plans were read once: before that `plan` is null whether one is connected or not. */
	const [loaded, setLoaded] = useState(false);
	/** Set by `wait`: the plan's `addedAt` then. */
	const [waiting, setWaiting] = useState<{ since: number | null } | null>(null);

	/** The page's plans as they were when a poll last read past them: not taken again until the page reads anew. */
	const passed = useRef<ModelPlans | undefined>(undefined);
	/**
	 * The plan a read of this hook's own found: a read of the page's that began earlier and answers later has an older
	 * plan (or none), and does not replace it until the page's plans have it too.
	 */
	const newest = useRef<ModelPlanStatus | null>(null);

	useEffect(() => {
		let live = true;
		const take = (found: ModelPlans, own: boolean) => {
			let next = found.plans.find(p => p.provider === provider) ?? null;
			if (own) newest.current = next;
			else if (newest.current) {
				if (next && next.addedAt >= newest.current.addedAt) newest.current = null;
				else next = newest.current;
			}
			setAllowed(found.allowed);
			setPlan(next);
			setLoaded(true);
			setError(null);
		};
		const read = () =>
			client
				.user(auth)
				.modelPlans()
				.then(
					found => {
						if (!live) return;
						passed.current = plans;
						take(found, true);
					},
					(failure: unknown) => live && setError(explain(failure)),
				);
		// A wait that just ended has fresher plans than the page, which reads them again (`PROVIDERS_CHANGED`).
		if (plans && plans !== passed.current) take(plans, false);
		else if (!plans) void read();
		if (!waiting) return () => void (live = false);
		const timer = setInterval(read, POLL_MS);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, [client, auth, explain, provider, waiting, plans]);

	useEffect(() => {
		if (waiting && plan && plan.addedAt !== waiting.since) {
			setWaiting(null);
			window.dispatchEvent(new Event(PROVIDERS_CHANGED));
		}
	}, [waiting, plan]);

	return {
		allowed,
		loaded,
		error,
		plan,
		/** The plan as an action left it (checked again, disconnected): it is the newest. */
		setPlan: (next: ModelPlanStatus | null) => {
			newest.current = null;
			setPlan(next);
		},
		waiting: waiting !== null,
		wait: () => setWaiting({ since: plan?.addedAt ?? null }),
		cancel: () => setWaiting(null),
	};
}

/** What the command does, said under it. */
export const CONNECT_NOTES: Record<PlanProvider, ReactNode> = {
	anthropic: (
		<>
			Run it in a terminal on your computer. It opens a page here to approve, then runs <code>claude setup-token</code>.
		</>
	),
	openai:
		"Run it in a terminal on your computer. It opens a page here to approve, then signs in to ChatGPT in your browser.",
};

/**
 * A plan's connect on its own, outside its row (the first-run setup): the command,
 * waiting for the plan from the moment it is shown. `onConnected` is told once a new or replaced plan arrives.
 */
export function PlanWait({ provider, onConnected }: { provider: PlanProvider; onConnected?(): void }) {
	const { loaded, waiting, wait } = usePlanConnect(provider);
	const [started, setStarted] = useState(false);
	useEffect(() => {
		if (!loaded || started) return;
		setStarted(true);
		wait();
	}, [loaded, started, wait]);
	useEffect(() => {
		if (started && !waiting) onConnected?.();
	}, [started, waiting, onConnected]);
	if (started && !waiting) return null;
	return <PlanCommand provider={provider}>{CONNECT_NOTES[provider]}</PlanCommand>;
}

/** The command to run for a plan, with a copy button, while its row waits for the plan. `children` says what it does. */
export function PlanCommand({ provider, children }: { provider: PlanProvider; children: ReactNode }) {
	return (
		<div className="plan-connect">
			<Command text={CONNECT_COMMANDS[provider]} label="The connect command" />
			<p className="field-note">{children}</p>
			<Waiting>Waiting for your plan…</Waiting>
		</div>
	);
}

/**
 * A connected plan's state in a tag: its check failed, its health where the relays saw a problem, else connected. A
 * plan not connected shows no tag: it is something the account may add, not something missing.
 */
export function PlanState({
	connected,
	plan,
	idle = false,
}: {
	connected: boolean;
	plan: ModelPlanStatus | null;
	/** Connected, but paying for nothing now (Connections' rows): said quietly, not as a working connection. */
	idle?: boolean;
}) {
	const now = useNow(60_000);
	if (!connected) return <span className="provider-state" />;
	if (plan && !plan.ok)
		return (
			<StatusTag tone="bad" pill className="provider-state">
				Check failed
			</StatusTag>
		);
	const badge = planBadge(plan ?? undefined, now);
	if (badge)
		return (
			<StatusTag tone={badge.tone} pill className="provider-state">
				{badge.text}
			</StatusTag>
		);
	if (idle)
		return (
			<StatusTag tone="quiet" className="provider-state">
				Not in use
			</StatusTag>
		);
	return (
		<StatusTag tone="good" className="provider-state">
			Connected
		</StatusTag>
	);
}

/**
 * A plan's row on Connections (ClaudePlan, ChatgptPlan), in the shape of a key's (`ConnectionRow`): its name and who
 * it is connected as, what it is used for, its state, and its actions (Check again where `onCheck` is given); while it
 * waits for the plan, the command to run.
 */
export function PlanRow({
	provider,
	className,
	dataProvider,
	title,
	line,
	uses,
	target = false,
	connected,
	plan,
	waiting,
	busy,
	error,
	loading = false,
	idle = false,
	checking = false,
	onCheck,
	onConnect,
	onCancel,
	onDisconnect,
}: {
	provider: PlanProvider;
	className: string;
	/** What the row is found by (`data-provider`). */
	dataProvider: string;
	title: string;
	line: string;
	/** What it is used for, once connected. */
	uses?: ReactNode;
	/** Whether a link names this row (`/connections#plan-openai`): it is marked. */
	target?: boolean;
	connected: boolean;
	plan: ModelPlanStatus | null;
	waiting: boolean;
	busy: boolean;
	error: string | null;
	/** Whether what the row shows is still being read: its line, state and action are shapes until it is. */
	loading?: boolean;
	/** Connected, but paying for nothing now: its state is said quietly. */
	idle?: boolean;
	checking?: boolean;
	/** Checks the connected plan again, as a key's Check does. */
	onCheck?(): void;
	onConnect(): void;
	onCancel(): void;
	onDisconnect(): void;
}) {
	// After Cancel or Disconnect the button pressed is gone: focus goes to the row's Connect or Reconnect, not the page.
	const primary = useRef<HTMLButtonElement>(null);
	/** What the focus waits for: the wait to end (Cancel), or the plan to be gone or the disconnect to fail. */
	const refocus = useRef<"cancel" | "disconnect" | null>(null);
	useEffect(() => {
		const after = refocus.current;
		if (!after || busy || waiting || !primary.current) return;
		if (after === "disconnect" && connected && !error) return;
		refocus.current = null;
		primary.current.focus();
	});
	const refocusThen = (after: "cancel" | "disconnect", act: () => void) => {
		refocus.current = after;
		act();
	};
	return (
		<ConnectionRow
			id={`plan-${provider}`}
			provider={dataProvider}
			className={`plan-row ${className}`}
			state={loading ? undefined : !connected ? "off" : plan?.ok === false ? "bad" : "on"}
			target={target}
			loading={loading}
			title={
				<>
					{provider === "anthropic" ? <AnthropicLogo /> : <OpenAILogo />}
					{title}
				</>
			}
			meta={loading ? <SkeletonText lines={1} width={45} /> : lineParts(line)}
			uses={loading || !connected ? null : uses}
			tag={loading ? <SkeletonBadge /> : <PlanState connected={connected} plan={plan} idle={idle} />}
			actions={
				loading ? (
					<SkeletonButton />
				) : waiting ? (
					<button
						type="button"
						className="button button-quiet button-small"
						onClick={() => refocusThen("cancel", onCancel)}
					>
						Cancel
					</button>
				) : connected ? (
					<>
						{onCheck ? (
							<button
								type="button"
								className="button button-outline button-small"
								disabled={checking}
								onClick={onCheck}
							>
								{checking ? "Checking…" : "Check"}
								<span className="visually-hidden"> {title}</span>
							</button>
						) : null}
						<button
							ref={primary}
							type="button"
							className="button button-outline button-small"
							disabled={busy}
							onClick={onConnect}
						>
							Reconnect
						</button>
						<button
							type="button"
							className="button button-quiet button-small"
							disabled={busy}
							onClick={() => refocusThen("disconnect", onDisconnect)}
						>
							Disconnect
						</button>
					</>
				) : (
					<button
						ref={primary}
						type="button"
						className="button button-outline button-small"
						disabled={busy}
						onClick={onConnect}
					>
						Connect
					</button>
				)
			}
		>
			{waiting ? <PlanCommand provider={provider}>{CONNECT_NOTES[provider]}</PlanCommand> : null}
			{error ? (
				<p className="field-note tone-bad" role="alert">
					{error}
				</p>
			) : null}
		</ConnectionRow>
	);
}
