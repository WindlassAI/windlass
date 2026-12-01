/**
 * A repository's own pages, at `/repositories/<GitHub's id>/pulls` and `/settings`: its open pull requests, and what
 * is kept for it (RepositorySettings.tsx), set once and seldom visited. Both stand under the repository's head
 * (components/RepositoryHead.tsx), whose name leads back to the Factory filtered to it, where its work is.
 *
 * It is addressed by GitHub's id for the repository, which a rename does not change. What is saved is the user's
 * actor's own and is there at once; whether new agents can be launched on it is GitHub's to say and can take a
 * moment or fail: the page does not wait for it, and a repository GitHub no longer shows to this user keeps its
 * pages, with what is saved for it and the way to delete that.
 */
import type { GithubId } from "@contract";
import { useEffect } from "react";
import { BranchName } from "../components/BranchName";
import { ArrowLeftIcon, ExternalIcon, WarnIcon } from "../components/Icons";
import { PullState } from "../components/PullRequest";
import { RepositoryHead } from "../components/RepositoryHead";
import { absoluteTime, relativeTime } from "../lib/format";
import { repositoryLabel } from "../lib/nav";
import { openPulls } from "../lib/repositories";
import { linkProps, usePageLabel, type RepositoryPaneView } from "../lib/router";
import { useNow } from "../state/hooks";
import type { ItemsState } from "../state/items";
import { useRepository, type RepositoryPage } from "../state/repository";
import { RepositorySettings } from "./RepositorySettings";

/** The pull requests its agents opened that are still open, as the platform last saw them. */
function Pulls({ page, now }: { page: RepositoryPage; now: number }) {
	const pulls = page.sessions === null ? null : openPulls(page.sessions, page.id);
	return (
		<section className="usage-section" aria-labelledby="repo-pulls">
			<h2 className="usage-title" id="repo-pulls">
				Open pull requests
				{pulls && pulls.length > 0 ? <span className="usage-count">{pulls.length}</span> : null}
			</h2>
			{pulls === null ? null : pulls.length === 0 ? (
				<p className="usage-empty">None of its agents has a pull request that is open.</p>
			) : (
				<>
					<ul className="repo-pulls">
						{pulls.map(({ pull, session }) => (
							<li key={session.id} className="repo-pull">
								<PullState state={pull.state} />
								<div className="repo-pull-main">
									<a className="repo-pull-title" href={pull.url} target="_blank" rel="noreferrer">
										<span className="repo-pull-number">#{pull.number}</span> {pull.title}
										<ExternalIcon size={11} />
									</a>
									<p className="agent-meta">
										<span>
											<BranchName branch={pull.branch} /> into <BranchName branch={pull.base} />
										</span>
										<span>
											by{" "}
											{session.item ? (
												<a className="repo-pull-agent" {...linkProps({ name: "item", id: session.item.id })}>
													work item {session.title}
												</a>
											) : (
												<a className="repo-pull-agent" {...linkProps({ name: "session", id: session.id })}>
													{session.title}
												</a>
											)}
										</span>
										<span title={absoluteTime(pull.pushedAt)}>pushed {relativeTime(pull.pushedAt, now)}</span>
										<span title="What its description said was verified when the platform last wrote it">
											{pull.verified}
										</span>
									</p>
								</div>
							</li>
						))}
					</ul>
					<p className="usage-note">
						As the platform last saw each at GitHub. An agent's panel asks GitHub again, and a pull request merged or
						closed since then leaves this list.
					</p>
				</>
			)}
		</section>
	);
}

export function RepositoryScreen({ id, view, items }: { id: GithubId; view: RepositoryPaneView; items: ItemsState }) {
	const page = useRepository(id);
	const now = useNow(15_000);
	usePageLabel(page.name ? repositoryLabel(page.name, view) : null);
	useEffect(() => {
		document.title = `${page.name ?? "Repository"} · ${view === "settings" ? "Saved settings" : "Pull requests"} · Windlass`;
	}, [page.name, view]);
	return (
		<main className="home usage repo">
			<p className="ws-back">
				<a className="link" {...linkProps({ name: "factory", repository: id })}>
					<ArrowLeftIcon size={12} />
					Back to the Factory
				</a>
			</p>
			<RepositoryHead page={page} items={items} here={view} />
			{page.connection === "reconnecting" ? (
				<p className="callout callout-warn" role="status">
					<WarnIcon />
					<span>The connection dropped. Reconnecting; the list below may be behind.</span>
				</p>
			) : null}
			{view === "settings" ? <RepositorySettings page={page} /> : <Pulls page={page} now={now} />}
		</main>
	);
}
