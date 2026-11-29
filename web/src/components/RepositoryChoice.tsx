/**
 * The repository and base branch a schedule or webhook files on, for their dialogs: the GitHub repositories the
 * account can push to (a run pushes its work there) and, where a webhook may take one, the GitLab project chosen in
 * GitLab's card. The branch list is read from GitHub when a repository is chosen; "Default branch" leaves the branch
 * out, so each item takes the repository's default branch when it is filed.
 */
import type { GithubId, GithubRepository, HostId, SessionRepository } from "@contract";
import { useEffect, useId, useState } from "react";
import { useApp, useAuth } from "../state/app";
import { ProviderIcon } from "./ProviderIcon";
import { Select } from "./ui/Select";

export interface RepositoryValue {
	provider: HostId;
	id: GithubId;
	/** Empty: the repository's default branch. */
	branch: string;
}

const keyOf = (provider: HostId, id: GithubId) => `${provider}:${id}`;

interface Choice {
	provider: HostId;
	id: GithubId;
	owner: string;
	name: string;
	defaultBranch: string;
}

/** The GitHub repositories the account can push to, read once. */
function usePushable(enabled: boolean) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [found, setFound] = useState<{ list: GithubRepository[] | null; error: string | null }>({
		list: null,
		error: null,
	});
	useEffect(() => {
		if (!enabled) return;
		let live = true;
		client
			.user(auth)
			.githubRepositories("")
			.then(
				list => live && setFound({ list: list.repositories.filter(repo => repo.canPush), error: null }),
				(failure: unknown) => live && setFound({ list: [], error: explain(failure) }),
			);
		return () => {
			live = false;
		};
	}, [client, auth, explain, enabled]);
	return found;
}

/** The chosen GitHub repository's branches, the default first. */
function useBranches(choice: Choice | undefined) {
	const { client } = useApp();
	const auth = useAuth();
	const [branches, setBranches] = useState<string[]>([]);
	const id = choice?.provider === "github" ? choice.id : null;
	useEffect(() => {
		setBranches([]);
		if (id === null) return;
		let live = true;
		client
			.user(auth)
			.githubBranches(id)
			.then(
				list => live && setBranches(list.branches),
				// The default branch is still offered: the list is a convenience.
				() => undefined,
			);
		return () => {
			live = false;
		};
	}, [client, auth, id]);
	return branches;
}

export function RepositoryChoice({
	value,
	onChange,
	disabled,
	gitlabProject = null,
	github = true,
	kept,
	/** Shown as the field's first line, when the account has nothing to choose. */
	emptyNote,
}: {
	value: RepositoryValue | null;
	onChange(value: RepositoryValue): void;
	disabled: boolean;
	gitlabProject?: SessionRepository | null;
	github?: boolean;
	/** The repository a schedule being changed has now: listed even where the account can no longer push to it. */
	kept?: { provider: HostId; id: GithubId; owner: string; name: string };
	emptyNote: string;
}) {
	const ids = { repository: useId(), branch: useId() };
	const pushable = usePushable(github);
	const choices: Choice[] = [
		...(pushable.list ?? []).map(repo => ({
			provider: "github" as const,
			id: repo.id,
			owner: repo.owner,
			name: repo.name,
			defaultBranch: repo.defaultBranch,
		})),
		...(gitlabProject
			? [
					{
						provider: gitlabProject.provider,
						id: gitlabProject.id,
						owner: gitlabProject.owner,
						name: gitlabProject.name,
						defaultBranch: gitlabProject.branch,
					},
				]
			: []),
	];
	if (kept && !choices.some(one => keyOf(one.provider, one.id) === keyOf(kept.provider, kept.id)))
		choices.push({ ...kept, defaultBranch: "" });
	const chosen = value
		? choices.find(one => keyOf(one.provider, one.id) === keyOf(value.provider, value.id))
		: undefined;
	const branches = useBranches(chosen);
	const loading = github && pushable.list === null;
	const several = new Set(choices.map(one => one.provider)).size > 1;
	const branchOptions = [
		{ value: "", label: chosen?.defaultBranch ? `Default branch (${chosen.defaultBranch})` : "Default branch" },
		...branches.filter(branch => branch !== chosen?.defaultBranch).map(branch => ({ value: branch, label: branch })),
		// A saved branch the list does not have (yet) stays shown.
		...(value?.branch && !branches.includes(value.branch) && value.branch !== chosen?.defaultBranch
			? [{ value: value.branch, label: value.branch }]
			: []),
	];

	return (
		<div className="automation-repository">
			<div>
				<label className="label" htmlFor={ids.repository}>
					Repository
				</label>
				<Select
					id={ids.repository}
					menuLabel="Repository"
					value={value ? keyOf(value.provider, value.id) : ""}
					placeholder={loading ? "Loading repositories…" : "Choose a repository"}
					disabled={disabled || loading || choices.length === 0}
					filter={choices.length > 8 ? "Search repositories" : undefined}
					options={choices.map(one => ({
						value: keyOf(one.provider, one.id),
						label: `${one.owner}/${one.name}`,
						icon: <ProviderIcon id={one.provider} size={12} />,
						...(several && { group: one.provider === "github" ? "GitHub" : "GitLab" }),
					}))}
					onChange={key => {
						const next = choices.find(one => keyOf(one.provider, one.id) === key);
						if (next) onChange({ provider: next.provider, id: next.id, branch: "" });
					}}
				/>
				{pushable.error ? (
					<p className="field-note tone-warn">{pushable.error}</p>
				) : !loading && choices.length === 0 ? (
					<p className="field-note tone-warn">{emptyNote}</p>
				) : null}
			</div>
			<div>
				<label className="label" htmlFor={ids.branch}>
					Base branch
				</label>
				<Select
					id={ids.branch}
					menuLabel="Base branch"
					value={value?.branch ?? ""}
					disabled={disabled || !chosen}
					filter={branchOptions.length > 8 ? "Search branches" : undefined}
					options={branchOptions}
					onChange={branch => value && onChange({ ...value, branch })}
				/>
			</div>
		</div>
	);
}
