import type { ModelPlans } from "@contract";
import { type ReactNode, useState } from "react";
import { useApp, useAuth } from "../state/app";
import { PROVIDERS_CHANGED, useChatgpt } from "../state/hooks";
import { PlanRow, usePlanConnect } from "./PlanConnect";

/**
 * The ChatGPT plan row, for any signed-in user: the command that, on the user's own computer, asks them to approve its
 * code here and then signs in with ChatGPT through Windlass, handing the sign-in to the platform. Where plans are on
 * (`allowed`, WLP_PLAN_USERS) the sign-in also pays for hosted Codex. `uses` says what it is used for once connected
 * (lib/connections.ts `usedByWords`); `plans` are the page's, read again whenever the sign-in or a plan changes.
 */
export function ChatgptPlan({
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
	const { status, error: statusError } = useChatgpt();
	const { loaded, error: plansError, plan, setPlan, waiting, wait, cancel } = usePlanConnect("openai", plans);
	const [busy, setBusy] = useState(false);
	const [checking, setChecking] = useState(false);
	const [error, setError] = useState<string | null>(null);

	function connect() {
		setError(null);
		wait();
	}

	async function checkAgain() {
		setChecking(true);
		setError(null);
		try {
			setPlan(await client.user(auth).recheckModelPlan("openai"));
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
			await client.user(auth).forgetChatgpt();
			setPlan(null);
			window.dispatchEvent(new Event(PROVIDERS_CHANGED));
		} catch (failure) {
			setError(explain(failure));
		} finally {
			setBusy(false);
		}
	}

	const connected = Boolean(status?.connected);
	const account = plan?.account ?? status?.email;
	return (
		<PlanRow
			provider="openai"
			className="chatgpt-plan"
			dataProvider="chatgpt"
			title="ChatGPT plan"
			line={
				connected ? (account ? `Connected as ${account}` : "Connected") : "Use your ChatGPT Plus, Pro or Business plan"
			}
			uses={uses}
			target={target}
			idle={idle ?? false}
			connected={connected}
			plan={plan}
			waiting={waiting}
			busy={busy}
			error={error || statusError || plansError || null}
			loading={(status === null && !statusError) || (!loaded && !plansError)}
			checking={checking}
			// Wherever the sign-in pays (Windlass, hosted and on the user's machines): the check reads the account again and,
			// where plans are on, the models it offers; it never fails the plan (signin.ts `checkChatgptPlan`).
			onCheck={() => void checkAgain()}
			onConnect={connect}
			onCancel={cancel}
			onDisconnect={() => void disconnect()}
		/>
	);
}
