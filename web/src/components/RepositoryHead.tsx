/**
 * A repository's head: its name with its onboarding stage, what is on it (what runs, what asks, how many agents and
 * work items, its default branch), what GitHub says of it, and the way to its open pull requests and saved settings.
 * The Factory filtered to the repository shows it over its lists; the repository's own pages over theirs.
 *
 * Under it, said once, why no new agent can be launched on it, or that GitHub could not be asked.
 */
import type { GithubId } from "@contract";
import { repoAddress } from "../../../server/src/codehost/ref.js";
import { offered } from "../../../server/src/factory/readiness-track";
import { agentCount, agentLanes } from "../lib/agent-lanes";
import { plural } from "../lib/format";
import { railCounts } from "../lib/items";
import { onboardingStage, STAGE_CHIP, type OnboardingStage } from "../lib/repo-onboarding";
import { feedCounts, openPulls } from "../lib/repositories";
import { linkProps, type ItemSource, type RepositoryPaneView, type Route } from "../lib/router";
import { useApp } from "../state/app";
import { useGithub, type Github } from "../state/github";
import type { ItemsState } from "../state/items";
import type { RepositoryPage } from "../state/repository";
import {
	BranchIcon,
	ExternalIcon,
	LockIcon,
	PullRequestIcon,
	RepoIcon,
	RingIcon,
	SlidersIcon,
	WarnIcon,
} from "./Icons";

/**
 * Where a repository stands in onboarding, beside its name: the same words the setup card uses. It leads to that card:
 * a jump on the Factory filtered to the repository (`onFactory`), the Factory filtered to it from anywhere else.
 */
export function StageChip({ stage, id, onFactory }: { stage: OnboardingStage; id: GithubId; onFactory: boolean }) {
	const { label, tone } = STAGE_CHIP[stage];
	const link = onFactory
		? { href: "#repo-setup" }
		: linkProps({ name: "factory", repository: id, section: "repo-setup" });
	return (
		<a className={`stage-chip stage-chip-${tone}`} {...link}>
			{label}
		</a>
	);
}

/**
 * A word for the default branch and the head's facts: how many agents and items, how many in progress, how many
 * ask. Counted as the Factory's header counts them (`railCounts`, the agents' lanes), under its "from" filter.
 */
function StatusLine({ page, items, from }: { page: RepositoryPage; items: ItemsState; from?: ItemSource }) {
	const lanes = page.sessions === null ? null : agentLanes(page.sessions, { repository: page.id, from });
	const here = (items.list ?? []).filter(
		item => String(repoAddress(item.repository)) === String(page.id) && (from === undefined || item.source === from),
	);
	// A feature's parts are counted in it, except a part that asks: the header and the rail count those too.
	const mine = here.filter(item => !item.parent);
	const total = Math.max(feedCounts(items.feed, { repository: page.id, from }).total, mine.length);
	const running = railCounts(mine).progress + (lanes?.running.length ?? 0);
	const needs = railCounts(here).needs + (lanes?.needs.length ?? 0);
	const branch = page.access.state === "usable" ? page.access.repository.defaultBranch : null;
	return (
		<p className="ws-status">
			{running > 0 ? (
				<span className="ws-status-running">
					<RingIcon size={12} className="ws-ring" />
					{running} in progress
				</span>
			) : null}
			{needs > 0 ? (
				<span className="ws-status-needs">
					<span className="ws-lamp" aria-hidden="true" />
					{needs} {needs === 1 ? "needs" : "need"} you
				</span>
			) : null}
			<span>
				{lanes === null ? "–" : plural(agentCount(lanes), "agent")}
				{items.feed !== null || mine.length > 0 ? ` · ${plural(total, "work item")}` : ""}
			</span>
			{branch ? (
				<span className="ws-status-branch" title="Its default branch">
					<BranchIcon size={12} />
					{branch}
				</span>
			) : null}
		</p>
	);
}

/** What GitHub says of the repository: where it is, and what can be done there. */
function AccessLine({ page, github }: { page: RepositoryPage; github: Github }) {
	const { access } = page;
	const address =
		page.sessions?.find(session => session.repository)?.repository?.url ??
		(page.name ? `${github.url}/${page.name}` : null);
	const repository = access.state === "usable" ? access.repository : null;
	const isPrivate =
		repository?.private ?? page.sessions?.find(session => session.repository)?.repository?.private ?? null;
	return (
		<p className="home-account repo-facts">
			{address ? (
				<a
					className="repo-link"
					href={repository ? `${github.url}/${repository.owner}/${repository.name}` : address}
					target="_blank"
					rel="noreferrer"
				>
					On GitHub
					<ExternalIcon size={11} />
				</a>
			) : null}
			{isPrivate === null ? null : (
				<span className="repo-fact">
					{isPrivate ? <LockIcon size={12} /> : null}
					{isPrivate ? "private" : "public"}
				</span>
			)}
			{access.state === "checking" ? <span className="tone-dim">checking it at GitHub…</span> : null}
			{repository && !repository.canPush ? (
				<span className="repo-fact tone-warn">read only for you: no pull request can be opened</span>
			) : null}
		</p>
	);
}

/** Why no agent can be launched on it, or that GitHub could not be asked: said once, under the head. */
function AccessNotice({ page, github }: { page: RepositoryPage; github: Github }) {
	const { access } = page;
	if (access.state === "unusable") {
		return (
			<div className="callout callout-warn" role="status">
				<WarnIcon />
				<div>
					<p className="callout-title">This repository cannot be used for new agents.</p>
					<p className="callout-text">
						{access.why} What you saved for it is still here, and you can change it or delete it under Saved settings.
						{access.reason === "github_not_connected" ? (
							<>
								{" "}
								<button
									type="button"
									className="link"
									onClick={() => github.connect({ where: "account" })}
									disabled={github.busy !== null && github.busy !== "popup"}
								>
									{github.busy === "leaving"
										? "Opening GitHub…"
										: github.busy === "popup"
											? "In the GitHub window…"
											: "Connect GitHub"}
								</button>
							</>
						) : null}
					</p>
				</div>
			</div>
		);
	}
	if (access.state === "unknown") {
		return (
			<p className="callout callout-info" role="status">
				<WarnIcon />
				<span>
					Whether new agents can be launched on it is not known: {access.why}{" "}
					<button type="button" className="link" onClick={page.recheck}>
						Ask GitHub again
					</button>
				</span>
			</p>
		);
	}
	return null;
}

/**
 * `here`: the page it heads, so its own button says so; "factory" is the Factory filtered to the repository, and
 * `from` its "from" filter.
 */
export function RepositoryHead({
	page,
	items,
	here,
	from,
}: {
	page: RepositoryPage;
	items: ItemsState;
	here: "factory" | RepositoryPaneView;
	from?: ItemSource;
}) {
	const github = useGithub();
	const { platform } = useApp();
	/** The deployment offers Repo setup (WLP_REPO_SETUP): its chip and the earned settings' link show only then. */
	const repoSetup = Boolean(platform.info?.repoSetup);
	const name = page.name ?? `Repository ${page.id}`;
	const slash = page.name?.indexOf("/") ?? -1;
	const owner = page.name !== null && slash > 0 ? page.name.slice(0, slash) : null;
	const short = page.name !== null && slash > 0 ? page.name.slice(slash + 1) : name;
	const pulls = page.sessions === null ? null : openPulls(page.sessions, page.id);
	const record = page.view?.readiness.latest?.record;
	const offers = record && page.view ? offered(record, page.view.defaults).length : 0;
	const note = record ? [record.note, page.view?.readiness.switchNote].filter(Boolean).join(" ") : "";
	// The setup card, where earned settings are offered, is the Factory's, filtered to the repository.
	const setup: Route = { name: "factory", repository: page.id };
	const button = (view: RepositoryPaneView) =>
		`button button-outline button-small${here === view ? " ws-head-current" : ""}`;
	return (
		<>
			<header className="ws-head repo-head">
				<div className="ws-head-main">
					<div className="ws-title-row">
						<h2 className="repo-head-title">
							<RepoIcon size={15} />
							{owner ? <span className="repo-head-owner">{owner}/</span> : null}
							{here === "factory" ? (
								short
							) : (
								<a className="repo-head-link" {...linkProps(setup)}>
									{short}
								</a>
							)}
						</h2>
						{repoSetup && page.view ? (
							<StageChip stage={onboardingStage(page.view)} id={page.id} onFactory={here === "factory"} />
						) : null}
					</div>
					{page.name === null && page.view !== null ? (
						<p className="home-account">
							Nothing here says what it is called: no agent of yours is on it, and GitHub was not heard on it. {page.id}{" "}
							is GitHub's number for it.
						</p>
					) : null}
					<StatusLine page={page} items={items} from={from} />
					<AccessLine page={page} github={github} />
					{note || (repoSetup && offers > 0) ? (
						<p className="usage-note">
							{note}{" "}
							{repoSetup && offers > 0 ? (
								<a
									className="link"
									{...(here === "factory" ? { href: "#repo-setup" } : linkProps({ ...setup, section: "repo-setup" }))}
								>
									Review earned settings
								</a>
							) : null}
						</p>
					) : null}
				</div>
				<div className="ws-head-actions">
					<a
						className={button("pulls")}
						aria-current={here === "pulls" ? "page" : undefined}
						{...linkProps({ name: "repository", id: page.id, view: "pulls" })}
					>
						<PullRequestIcon size={13} />
						Pull requests
						{pulls && pulls.length > 0 ? <span className="ws-head-count">{pulls.length}</span> : null}
					</a>
					<a
						className={button("settings")}
						aria-current={here === "settings" ? "page" : undefined}
						{...linkProps({ name: "repository", id: page.id, view: "settings" })}
					>
						<SlidersIcon size={13} />
						Saved settings
					</a>
				</div>
			</header>
			<AccessNotice page={page} github={github} />
		</>
	);
}
