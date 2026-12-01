/**
 * Home's card for a repository the user works in that is not onboarded yet: nothing has run, its setup failed, or
 * its guide pull request was closed without merging (`NEEDS_SETUP`). It says what onboarding gives, with the way to
 * the repository's setup card and "Not now". The repositories come from the user's agents and from what is saved
 * for them; the first not onboarded and not put off in this browser gets the card, and the rest are counted.
 *
 * Setup is refused where nothing pays for its agent, so an account with no plan, key or signed-in machine agent is
 * sent to Connections first instead of to a refusal.
 */
import type { GithubId, MachineSummary, SavedRepository, SessionSummary } from "@contract";
import { useEffect, useState } from "react";
import {
	dismissRepository,
	dismissedRepositories,
	NEEDS_SETUP,
	onboardingStage,
	type OnboardingStage,
} from "../lib/repo-onboarding";
import { anyAgentConnected } from "../lib/connections";
import { linkProps } from "../lib/router";
import { useApp, useAuth } from "../state/app";
import { useConnectionInputs } from "../state/connections";
import { FileIcon } from "./Icons";

/** How many repositories Home asks about: the ones the user's latest agents worked in come first. */
const ASKED = 6;

type Waiting = { id: GithubId; name: string; stage: OnboardingStage };

/** The line above the card's heading: why this repository is still not onboarded. */
const KICKER: Partial<Record<OnboardingStage, string>> = {
	new: "One step left for this repository",
	failed: "The last setup of this repository failed",
	closed: "Its last guide pull request was closed without merging",
};

export function RepoOnboardingCard({
	sessions,
	saved,
	machines,
}: {
	sessions: readonly SessionSummary[] | null;
	saved: readonly SavedRepository[];
	machines: readonly MachineSummary[];
}) {
	const { client } = useApp();
	const auth = useAuth();
	const { inputs } = useConnectionInputs();
	// The demo account needs no connection; while the connections are still read, the card does not guess.
	const connected = auth.profile.demo || inputs === null || anyAgentConnected(inputs, machines);
	const [waiting, setWaiting] = useState<Waiting[]>([]);
	const [dismissed, setDismissed] = useState(dismissedRepositories);

	const candidates: { id: GithubId; name: string }[] = [];
	for (const s of sessions ?? []) {
		const r = s.repository;
		if (r && !candidates.some(c => String(c.id) === String(r.id)))
			candidates.push({ id: r.id, name: `${r.owner}/${r.name}` });
	}
	for (const r of saved)
		if (r.name && !candidates.some(c => String(c.id) === String(r.id))) candidates.push({ id: r.id, name: r.name });
	const key = candidates
		.slice(0, ASKED)
		.map(c => c.id)
		.join(",");

	// biome-ignore lint/correctness/useExhaustiveDependencies: `key` names the candidates; asking again only when they change
	useEffect(() => {
		let current = true;
		const asked = candidates.slice(0, ASKED);
		Promise.all(
			asked.map(c =>
				client
					.user(auth)
					.repository(c.id)
					.then(
						view => {
							const stage = onboardingStage(view);
							return NEEDS_SETUP.includes(stage) ? { ...c, stage } : null;
						},
						() => null,
					),
			),
		).then(found => current && setWaiting(found.filter((c): c is Waiting => c !== null)));
		return () => {
			current = false;
		};
	}, [client, auth, key]);

	const shown = waiting.filter(c => !dismissed.includes(String(c.id)));
	const first = shown[0];
	if (!first) return null;
	const short = first.name.split("/").pop();
	return (
		<section className="home-onboard" aria-labelledby="home-onboard-title">
			<div className="home-onboard-top">
				<span className="home-onboard-mark" aria-hidden="true">
					<FileIcon size={18} />
				</span>
				<div>
					<p className={`rob-kicker${first.stage === "new" ? "" : " rob-kicker-warn"}`}>{KICKER[first.stage]}</p>
					<h2 id="home-onboard-title">
						Onboard <code>{first.name}</code> so agents can work in it
					</h2>
					<p>
						Windlass checks that the repository installs and its tests pass, then reads how the code fits together and
						writes a short guide for agents. You review it as a pull request before anything lands.
					</p>
				</div>
			</div>
			<ul className="home-onboard-points">
				<li>
					<strong>Installs and tests</strong>
					<span>Your setup command runs on a fresh checkout and the checks pass.</span>
				</li>
				<li>
					<strong>A guide for agents</strong>
					<span>Where common changes go, what breaks quietly, which tests to run.</span>
				</li>
				<li>
					<strong>You approve it</strong>
					<span>A second reviewer checks every line, then you merge the pull request.</span>
				</li>
			</ul>
			<div className="home-onboard-actions">
				{connected ? (
					<a className="button button-primary" {...linkProps({ name: "repository", id: first.id })}>
						Set up {short}
					</a>
				) : (
					<a className="button button-primary" {...linkProps({ name: "connections" })}>
						Connect an agent first
					</a>
				)}
				<button
					className="button button-outline"
					type="button"
					onClick={() => {
						dismissRepository(first.id);
						setDismissed(dismissedRepositories());
					}}
				>
					Not now
				</button>
				<span>
					{connected
						? "About 10 minutes · runs in the background"
						: "Setup runs an agent, and no plan, key or signed-in machine is connected to run one."}
				</span>
			</div>
			{shown.length > 1 ? (
				<p className="home-onboard-more">
					{shown.length - 1} more {shown.length === 2 ? "repository needs" : "repositories need"} onboarding.
				</p>
			) : null}
		</section>
	);
}
