import type { ModelPlans } from "@contract";
import { type ReactNode, useState } from "react";
import { useApp, useAuth } from "../state/app";
import { PROVIDERS_CHANGED } from "../state/hooks";
import { day } from "../lib/format";
import { PlanRow, usePlanConnect } from "./PlanConnect";

/**
 * The Claude plan row: the command that, on the user's own computer, asks them to approve its code here and then
 * hands the token `claude setup-token` prints to the platform. After Connect the row watches for the plan to arrive.
 * `uses` says what it is used for once connected; `plans` are the page's, read again whenever a plan changes.
 */
export function ClaudePlan({
	uses,
	target,
	plans,
	idle,
}: {
	uses?: ReactNode;
	target?: boolean;
	plans?: ModelPlans;
	idle?: boolean;
} = {}) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const {
		allowed,
		loaded,
		error: plansError,
		plan,
		setPlan,
		waiting,
		wait,
		cancel,
	} = usePlanConnect("anthropic", plans);
	const [busy, setBusy] = useState(false);
	const [checking, setChecking] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Hidden only once the plans say this account may not connect one and none is connected: one connected before plans
	// were switched off still shows, with what it does now (it holds a key of Anthropic's back: decision A).
	if (loaded && !allowed && !plan) return null;

	function connect() {
		setError(null);
		wait();
	}

	async function checkAgain() {
		setChecking(true);
		setError(null);
		try {
			setPlan(await client.user(auth).recheckModelPlan("anthropic"));
			window.dispatchEvent(new Event(PROVIDERS_CHANGED));
		} catch (failure) {
			setError(explain(failure));
		} finally {
			setChecking(false);
		}
	}

	async function disconnect() {
		setBusy(true);
		setError(null);
		try {
			await client.user(auth).removeModelPlan("anthropic");
			setPlan(null);
			window.dispatchEvent(new Event(PROVIDERS_CHANGED));
		} catch (failure) {
			setError(explain(failure));
		} finally {
			setBusy(false);
		}
	}

	// A plan whose last check Anthropic refused is still connected: its row says so, with Check and Reconnect.
	const connected = plan !== null;
	return (
		<PlanRow
			provider="anthropic"
			className="claude-plan"
			dataProvider="claude-plan"
			title="Claude plan"
			line={
				!plan
					? "Use your Claude Pro or Max plan"
					: !allowed
						? "Plans are off for your account, so it pays for nothing on Hosted"
						: plan.ok
							? `Connected as ${plan.account ?? "your Claude account"}`
							: // Not working: its row says why; the line says only when it was added.
								`Added ${day(plan.addedAt)}`
			}
			uses={uses}
			target={target}
			idle={idle ?? false}
			connected={connected}
			plan={plan}
			waiting={waiting}
			busy={busy}
			error={error || plansError}
			loading={!loaded && !plansError}
			checking={checking}
			onCheck={() => void checkAgain()}
			onConnect={connect}
			onCancel={cancel}
			onDisconnect={() => void disconnect()}
		/>
	);
}
