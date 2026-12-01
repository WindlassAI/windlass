/**
 * The account line under the Factory's heading: who is signed in, and whether what they connected runs anything,
 * with the way to Connections when it does not.
 */
import type { MachineSummary } from "@contract";
import { useIdentity } from "../lib/identity";
import { linkProps } from "../lib/router";
import { useAuth } from "../state/app";
import { useWhatRuns } from "../state/connections";

/** The link to Connections after what the account line says. */
const connectLink = (words: string) => (
	<>
		{" · "}
		<a className="link" {...linkProps({ name: "connections" })}>
			{words}
		</a>
	</>
);

/**
 * Who is signed in, and whether what they connected runs anything: as the server's default agent reads it, whichever
 * plan, key or machine that is, so no one of them is asked for by name. `machines` as read; null where there are none.
 */
export function AccountLine({
	machines,
}: {
	machines: { list: readonly MachineSummary[] | null; error: string | null } | null;
}) {
	const auth = useAuth();
	const runs = useWhatRuns(machines);
	const identity = useIdentity();
	if (auth.profile.demo) {
		return (
			<p className="home-account">
				<span className="chip chip-warn">demo</span>
				Signed in as a demo user. Its agents run a scripted model with real tool calls.
			</p>
		);
	}
	return (
		<p className="home-account">
			<span className="home-account-who">{identity.name}</span>
			{runs.state === "reading" ? (
				<span className="tone-faint">checking connections…</span>
			) : runs.state === "runs" ? (
				<span className="home-account-ok">Agent connected</span>
			) : runs.state === "none" ? (
				<span className="tone-faint">No plan or key connected{connectLink("Connect")}</span>
			) : runs.state === "refused" ? (
				<span className="tone-faint">
					{runs.why}
					{connectLink("Open Connections")}
				</span>
			) : (
				<span className="tone-faint">Your connections could not be checked{connectLink("Open Connections")}</span>
			)}
			{runs.stale ? (
				<span className="tone-faint" title={runs.stale}>
					not checked again
				</span>
			) : null}
		</p>
	);
}
