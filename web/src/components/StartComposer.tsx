import { ACCOUNT_AGENTS, DEFAULT_AGENT, availableCatalog } from "../../../server/src/sandbox/harnesses.js";
import { resolveStartPlace } from "../../../server/src/start-place";
import { connectedDefault } from "../../../server/src/sandbox/connected-default.js";
import { checkRunPlace } from "../../../server/src/factory/default-place";
import { isolationName } from "../../../server/src/contract/isolation";
import { agentDefaultWho, defaultAgentOf, planningLine, runModelName, runOf } from "../lib/run";
import { RunLine } from "./RunSettings";
import { monthReset, monthState } from "../lib/hosted";
import {
	isHarnessId,
	MACHINE_HARNESS_IDS,
	MAX_ACCEPTANCE_CRITERIA,
	MAX_ITEM_BODY_CHARS,
	MAX_NOTE_CHARS,
	MAX_PROMPT_CHARS,
	MAX_TITLE_CHARS,
	USAGE_LOW_SHARE,
	type CreateItemInput,
	type GithubId,
	type HostedSize,
	type ItemMode,
	type ItemSummary,
	type HarnessId,
	type HarnessOptions,
	type MachineSummary,
	type RepositoryDefaults,
	type SandboxPlace,
	type SandboxProfile,
	type SandboxProfileId,
	type SessionMode,
	type SessionSummary,
	type UsageNumbers,
} from "@contract";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { hasReason } from "../api/client";
import { isLimitRefusal, MACHINE_REFUSALS } from "../api/errors";
import { HARNESS_NAMES, MACHINE_HARNESS_ORDER } from "../lib/acp";
import { clockTime, count, localTime, sandboxTime } from "../lib/format";
import {
	MODEL_SOURCES,
	SOURCE_NAMES,
	cleanModelName,
	effortsOf,
	harnessOptions,
	modelLabel,
	modelName,
	modelsNote,
	modelsBySource,
	type ModelSource,
} from "../lib/models";
import { safeStorage } from "../lib/workspace";
import { OPEN_MODES, launchModes } from "../lib/modes";
import {
	itemOf,
	lastRepository,
	layerChoices,
	repositoryName,
	startingChoices,
	keptModel,
	startingModel,
	startingProfile,
} from "../lib/repositories";
import { linkProps, navigate } from "../lib/router";
import { cellId, hostedCredentialsFrom, paidByWords } from "../lib/connections";
import { submissionOf, type Submission } from "../lib/submission";
import { perHour, sizeName, sizeSpec, startingSize } from "../lib/sizes";
import { useMachines } from "../state/machines";
import {
	defaultNeeds,
	useConnectionInputs,
	useConnections,
	useDefaultReads,
	usePayerInputs,
} from "../state/connections";
import { useApp, useAuth } from "../state/app";
import { takeLaunchDraft, useGithub } from "../state/github";
import { handOver } from "../state/handover";
import { allowanceState, useAccount, useAllowance, useCatalogs, useModels, useNow } from "../state/hooks";
import { agentModelsOf } from "../lib/subtask-agents";
import { ArrowUpIcon, CheckIcon, CloudIcon, MachineIcon, PlusIcon, RepoIcon, SlidersIcon, WarnIcon } from "./Icons";
import { modeMenu } from "./Modes";
import { codexModes } from "../../../server/src/sandbox/codex-modes.js";
import {
	hostedPayer,
	capabilitiesOf,
	subtaskHarnessProblem,
	usesAccountModels,
	worksWithoutAsking,
} from "../../../server/src/sandbox/harnesses.js";
import { HARNESS_PROFILE, itemProfilesHere, machineUnusable, onPullRequest } from "./PlaceChoice";
import { repositoryMenu, useBranches, useRepositorySearch, type PickedRepository } from "./RepositoryMenu";
import { SecretsField } from "./Secrets";
import { SetupField, useSetupDraft } from "./SetupCommand";
import { HarnessStatus } from "./HarnessStatus";
import { KeyHints, Kbd } from "./ui/Kbd";
import { Menu, MenuList, PickerPanel, type MenuGroup, type MenuItem, type MenuSpec } from "./ui/Menu";
import { Popover } from "./ui/Popover";
import { AgentGlyph, AgentLogo } from "./ui/Pill";
import { RepoTile } from "./RepoTile";
import { modelGroups as sharedModelGroups } from "./ModelPicker";
import { AgentPill, EffortButton, IsolationChip, OptionsButton, WherePill, effortGroup } from "./TrayControls";
import { ProviderLogo } from "./AgentLogos";
import { SplitButton } from "./ui/Button";
import { Tooltip } from "./ui/Tooltip";
import { useSurface } from "./ui/useMediaQuery";
import {
	hostedPickerProblem,
	itemAgentProblem,
	sessionAgentProblem,
	windlassModelsAt,
	windlassProblem,
} from "../lib/availability";
import { machineLabel } from "../lib/machines";

import { ITEM_MODE_WORDS, orchestrateProblem } from "../lib/feature";
import { runsOnMachine } from "../../../server/src/factory/resolve-run";

function launchLimit(numbers: UsageNumbers | null, hostedNotice = false): { text: string; warn: boolean } | null {
	if (numbers === null) return null;
	const left = allowanceState(numbers, USAGE_LOW_SHARE);
	const resets = localTime(numbers.resetsAt);
	if (numbers.hosted && monthState(numbers) === "used")
		return hostedNotice
			? null
			: {
					warn: true,
					text: `Hosted minutes are used up until ${monthReset(numbers.hosted)}. A hosted agent launched now is created, and waits; one on your own machine starts at once.`,
				};
	if (left === "used")
		return {
			warn: true,
			text: `Today's hosted time is used up. An agent launched now is created, and cannot start working before ${resets}, when the allowance is whole again.`,
		};
	const { kept, limit } = numbers.sandboxes;
	if (limit !== null && kept >= limit)
		return {
			warn: true,
			text: `You keep ${limit} hosted sandboxes, the most an account may have. An agent launched here now is created, and cannot start working until you free one. One on your own machine is not counted.`,
		};
	if (left === "low" && numbers.leftSeconds !== null)
		return {
			warn: false,
			text: `${sandboxTime(numbers.leftSeconds)} of today's hosted time is left. A turn that runs longer is stopped, with its files kept; the allowance is whole again at ${resets}.`,
		};
	return null;
}

export function useDefaults(repositoryId: GithubId | null) {
	const { client, explain } = useApp();
	const auth = useAuth();
	const [attempt, setAttempt] = useState(0);
	const [state, setState] = useState<{
		repositoryId: GithubId | null;
		defaults: RepositoryDefaults | null;
		checks: number | null;
		error: string | null;
	}>({ repositoryId: null, defaults: null, checks: null, error: null });
	useEffect(() => {
		setState({ repositoryId, defaults: null, checks: null, error: null });
		if (repositoryId === null) return;
		let current = true;
		client
			.user(auth)
			.repository(repositoryId)
			.then(
				view => current && setState({ repositoryId, defaults: view.defaults, checks: view.saved.checks, error: null }),
				(failure: unknown) =>
					current && setState({ repositoryId, defaults: null, checks: null, error: explain(failure) }),
			);
		return () => {
			current = false;
		};
	}, [client, auth, explain, repositoryId, attempt]);
	const mine = state.repositoryId === repositoryId;
	return {
		defaults: mine ? state.defaults : null,
		checks: mine ? state.checks : null,
		reading: repositoryId !== null && (!mine || (state.defaults === null && state.error === null)),
		error: mine ? state.error : null,
		reload: () => setAttempt(n => n + 1),
	};
}

export function useFilingDefaults(repositoryId: GithubId | null) {
	const saved = useDefaults(repositoryId);
	const account = useAccount();
	const problem = saved.error
		? `Repository defaults could not be read. ${saved.error}`
		: account.error
			? `Account defaults could not be read. ${account.error}`
			: null;
	const retry = saved.error ? saved.reload : account.reload;
	return { saved, account, problem, retry };
}

/** A read that failed, with Retry; `quiet` where nothing waits on it (the last values read are shown). */
export function DefaultsProblem({ problem, retry, quiet }: { problem: string; retry(): void; quiet?: boolean }) {
	return (
		<p className={quiet ? "field-note" : "field-note tone-warn"} role={quiet ? "status" : "alert"}>
			{problem}{" "}
			<button type="button" className="link" onClick={retry}>
				Retry
			</button>
		</p>
	);
}

/** Fetch the chosen machine's catalog once per digest, even as its host samples change. */
export function useCatalog(machine: MachineSummary | null, id: "claude" | "opencode" | "codex") {
	const { client, explain } = useApp();
	const auth = useAuth();
	const machineId = machine?.machineId;
	const entry = machine?.harnesses?.find(h => h.id === id);
	const digest = entry?.optionsDigest;
	const [result, setResult] = useState<{
		machineId: string;
		digest: string;
		options?: HarnessOptions;
		error?: string;
	}>();
	const [retry, setRetry] = useState(0);
	useEffect(() => {
		if (!machineId || !digest) return;
		let current = true;
		client
			.user(auth)
			.machineCatalog({ machineId, id, digest })
			.then(
				options => current && setResult({ machineId, digest, options: options ?? undefined }),
				error => current && setResult({ machineId, digest, error: explain(error) }),
			);
		return () => {
			current = false;
		};
	}, [client, auth, machineId, id, digest, explain, retry]);
	const match = result?.machineId === machineId && result?.digest === digest ? result : undefined;
	const options = useMemo(() => availableCatalog(match?.options, entry), [match?.options, entry]);
	return {
		options,
		reading: !!digest && !match,
		error: match?.error,
		retry: () => {
			setResult(undefined);
			setRetry(n => n + 1);
		},
	};
}

type Picker = "repo" | "where" | "agent" | "effort" | "options" | "plus";

const ITEM_MODE_KEY = "wlp.factory.item-mode";

export function loadItemMode(storage: Pick<Storage, "getItem"> | null = safeStorage()): ItemMode {
	try {
		return storage?.getItem(ITEM_MODE_KEY) === "single" ? "single" : "orchestrate";
	} catch {
		return "orchestrate";
	}
}

function saveItemMode(mode: ItemMode, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
	try {
		storage?.setItem(ITEM_MODE_KEY, mode);
	} catch {
		// Kept for this visit only.
	}
}

export const ITEM_MODE_LINES: Record<ItemMode, string> = {
	orchestrate: "A planner splits it into subtasks you approve, then they run.",
	single: "One agent goes straight to a pull request.",
};

const shortAddress = (url: string) => url.replace(/^https:\/\//, "").replace(/\.git$/, "");

export interface StartComposerProps {
	sessions: readonly SessionSummary[] | null;
	repositoryId?: GithubId;
	autoFocus?: boolean;
	kind?: StartKind;
	items?: readonly ItemSummary[] | null;
	/** The page already shows its own hosted-minutes notice. */
	hostedNotice?: boolean;
}

export type StartKind = "agent" | "item";

export function StartComposer({
	sessions,
	repositoryId,
	autoFocus = false,
	kind: kindChoice = "agent",
	items,
	hostedNotice = false,
}: StartComposerProps) {
	const { client, platform, explain } = useApp();
	const auth = useAuth();
	const info = platform.info;
	const github = useGithub();
	const allowance = useAllowance();
	const limit = launchLimit(allowance, hostedNotice);
	const planSizes = allowance?.hosted?.plan
		? (info?.billing?.plans.find(plan => plan.id === allowance.hosted!.plan)?.sizes ?? null)
		: null;
	const surface = useSurface();
	const phone = surface === "sheet";
	const ids = {
		text: useId(),
		hint: useId(),
		keys: useId(),
		repo: useId(),
		repoLabel: useId(),
		repoNote: useId(),
		criteria: useId(),
		criteriaNote: useId(),
		agents: useId(),
	};
	const [draft] = useState(takeLaunchDraft);

	const [prompt, setPrompt] = useState(draft?.prompt ?? "");
	const item = kindChoice === "item" && Boolean(info?.items);
	const [itemMode, setItemModeState] = useState<ItemMode>(() => draft?.itemMode ?? loadItemMode());
	const setItemMode = (mode: ItemMode) => {
		setItemModeState(mode);
		saveItemMode(mode);
	};
	const [editedTitle, setEditedTitle] = useState<string | null>(draft?.title ?? null);
	const [criteria, setCriteria] = useState(draft?.criteria ?? "");
	const [criteriaOpen, setCriteriaOpen] = useState(false);
	const [filed, setFiled] = useState<{ id: string; title: string; started: boolean; feature: boolean } | null>(null);
	const [repoChoice, setRepoChoice] = useState<
		{ kind: "github"; picked: PickedRepository } | { kind: "address" } | { kind: "none" } | null
	>(draft?.repoUrl ? { kind: "address" } : null);
	const [repoUrl, setRepoUrl] = useState(draft?.repoUrl ?? "");
	const [chosenSource, setChosenSource] = useState<"github" | "address" | null>(draft?.repoUrl ? "address" : null);
	const [profileChoice, setProfile] = useState<SandboxProfileId | null>(
		(draft?.profile as SandboxProfileId | null | undefined) ?? null,
	);
	const [modelChoice, setModelChoice] = useState(draft?.model ?? "");
	// The agent the model was picked under, and its name there: the model is kept whatever agent runs (`keptModel`).
	const [modelFor, setModelFor] = useState<{ agent: HarnessId | null; name: string | null }>({
		agent: isHarnessId(draft?.modelFor) ? draft.modelFor : null,
		name: draft?.modelName ?? null,
	});
	const setModel = (id: string, agent: HarnessId | null = null, name: string | null = null) => {
		setModelChoice(id);
		setModelFor({ agent: id ? agent : null, name: id ? name : null });
	};
	const [effortChoice, setEffort] = useState(draft?.effort ?? "");
	// Where it runs: undefined until chosen; null is this platform.
	const [placeChoice, setPlace] = useState<string | null | undefined>(
		draft?.place === "platform" ? null : (draft?.place ?? undefined),
	);
	const [harnessChoice, setHarness] = useState<HarnessId | null>(isHarnessId(draft?.harness) ? draft.harness : null);
	// The agent row in the agent menu: opened or shut by the person (null: as the agent in use says), and the agent
	// ←→ has reached in it.
	const [agentOpenChoice, setAgentOpen] = useState<boolean | null>(null);
	const [agentFocus, setAgentFocus] = useState<number | null>(null);
	const [modeChoice, setMode] = useState<string | null>(draft?.mode ?? null);
	const [sizeChoice, setSizeChoice] = useState<HostedSize | null>(null);
	const [open, setOpen] = useState<Picker | null>(null);
	// The agent ←→ reached is forgotten when the menu shuts: it opens again on the row, not on an agent.
	useEffect(() => {
		if (open !== "agent") setAgentFocus(null);
	}, [open]);
	const [providerTab, setProviderTab] = useState<ModelSource | null>(null);
	const [busy, setBusy] = useState<"creating" | "prompting" | "filing" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const area = useRef<HTMLTextAreaElement>(null);
	const anchors = { where: useRef<HTMLSpanElement>(null), plus: useRef<HTMLButtonElement>(null) };
	const search = useRepositorySearch(
		open === "repo" || open === "where",
		github.status?.connection?.connectedAt ?? null,
	);
	const branches = useBranches();

	const returned = github.notice?.where === "launch" || github.busy === "finishing";
	const nowConnected = github.status?.connection != null;
	useEffect(() => {
		if (!returned) return;
		// Restore after focus returns to the pill, or the menu immediately closes.
		const timer = setTimeout(() => setOpen(phone ? "where" : "repo"), 0);
		return () => clearTimeout(timer);
	}, [returned, nowConnected, phone]);

	useEffect(() => {
		if (autoFocus) area.current?.focus();
	}, [autoFocus]);

	useLayoutEffect(() => {
		const element = area.current;
		if (!element) return;
		element.style.height = "auto";
		element.style.height = `${Math.min(element.scrollHeight, 220)}px`;
	}, [prompt]);

	const connection = github.enabled ? (github.status?.connection ?? null) : null;
	const connected = connection !== null;
	const knowsConnection = !github.enabled || github.status !== null || github.error !== null;
	const newest = lastRepository(sessions);
	const newestItem =
		items?.reduce<ItemSummary | null>(
			(found, candidate) => (found === null || candidate.createdAt > found.createdAt ? candidate : found),
			null,
		) ?? null;
	const startRepoId =
		repositoryId ??
		(item && newestItem ? newestItem.repository.id : newest?.kind === "github" ? newest.repository.id : null);
	const [opening, setOpening] = useState<{
		id: GithubId | null;
		picked: PickedRepository | null;
		reading: boolean;
		error: string | null;
	}>({ id: null, picked: null, reading: false, error: null });
	useEffect(() => {
		if (startRepoId === null || !knowsConnection) {
			setOpening({ id: startRepoId, picked: null, reading: startRepoId !== null, error: null });
			return;
		}
		if (!connected) {
			setOpening({
				id: startRepoId,
				picked: null,
				reading: false,
				error:
					repositoryId !== undefined && github.enabled
						? "GitHub is not connected, so the repository this was opened for cannot be chosen."
						: null,
			});
			return;
		}
		let current = true;
		setOpening({ id: startRepoId, picked: null, reading: true, error: null });
		client
			.user(auth)
			.githubRepository(startRepoId)
			.then(
				repository =>
					current &&
					setOpening({
						id: startRepoId,
						picked: { repository, branch: repository.defaultBranch },
						reading: false,
						error: null,
					}),
				(failure: unknown) =>
					current && setOpening({ id: startRepoId, picked: null, reading: false, error: explain(failure) }),
			);
		return () => {
			current = false;
		};
	}, [client, auth, explain, startRepoId, repositoryId, connected, knowsConnection, github.enabled]);
	const startPicked = opening.id === startRepoId ? opening.picked : null;
	// Work items require a connected repository. Personal sessions can also use a URL or no repository.
	let repo: { kind: "github"; picked: PickedRepository } | { kind: "address"; url: string } | { kind: "none" };
	if (repoChoice?.kind === "github") repo = repoChoice;
	else if (!item && repoChoice?.kind === "address") repo = { kind: "address", url: repoUrl.trim() };
	else if (!item && repoChoice?.kind === "none") repo = repoChoice;
	else if (startPicked) repo = { kind: "github", picked: startPicked };
	else if (!item && repositoryId === undefined && newest?.kind === "address") repo = newest;
	else repo = { kind: "none" };
	// Wait for the initial GitHub lookup to avoid launching without its repository.
	const repoReading =
		(repoChoice === null || (item && repoChoice.kind !== "github")) &&
		startRepoId !== null &&
		(opening.id !== startRepoId || opening.reading);
	const repoInvalid = repo.kind === "address" && repo.url !== "" && !/^https:\/\/[^\s/]+\/\S+$/.test(repo.url);
	const chosen = repo.kind === "github" ? repo.picked : null;
	const source = connection
		? item
			? "github"
			: (chosenSource ?? (repo.kind === "address" ? "address" : "github"))
		: "address";
	const notice = github.notice?.where === "launch" ? github.notice : null;

	const { saved, account, problem: defaultsProblem, retry } = useFilingDefaults(chosen?.repository.id ?? null);
	const models = useModels();
	const repositoryDefaults = startingChoices(saved.defaults, info, models.list);
	const accountDefaults = startingChoices(account.settings?.defaults ?? null, info, models.list, "account");
	const defaults = layerChoices(repositoryDefaults, accountDefaults);
	const whose = (from: "repository" | "account" | null) =>
		from === "repository" && chosen ? `${repositoryName(chosen.repository)}'s` : "your account's";

	const machinesInfo = info?.machines ?? null;
	const machines = useMachines(machinesInfo !== null);
	const now = useNow(30_000);
	const mine = machinesInfo === null ? [] : (machines.list ?? []);
	const why = (machine: MachineSummary) =>
		machineUnusable(machine, machinesInfo?.minRunnerVersion ?? "", item ? "item" : "agent");
	const machinesReading = machinesInfo !== null && machines.list === null && machines.error === null;
	// One read of the connections for the default, what pays for each agent, the payer words and the notes.
	const connectionRead = useConnectionInputs();
	const keys = connectionRead.inputs && hostedCredentialsFrom(connectionRead.inputs);
	// Until what the choice depends on is known, the default is not, and nothing is sent.
	const defaultReads = useDefaultReads(
		connectionRead,
		machinesInfo !== null ? machines : null,
		defaultNeeds({
			agent: harnessChoice,
			place: placeChoice === undefined ? null : placeChoice === null ? "hosted" : "machine",
			model: modelChoice !== "",
		}),
	);
	const connections = useConnections(machinesReading ? null : mine, connectionRead);
	const launchPlace: SandboxPlace | undefined =
		placeChoice === undefined
			? undefined
			: placeChoice === null
				? { kind: "hosted" }
				: { kind: "machine", machineId: placeChoice };
	// A work item runs what the server's resolver gives: its own choices, then the repository's, then yours.
	const itemLayers = {
		account: account.settings?.defaults,
		repository: saved.defaults,
		sizes: info?.hostedSizes,
		connections,
		offered: models.list,
	};
	// A session's agent and place, each chosen or saved, fix their half of the default; the other half is what runs
	// with it (`connectedDefault`), and with neither, what the account's connections pay for.
	const savedRun = runOf({ ...itemLayers, connections: undefined });
	const sessionStart = launchPlace ?? saved.defaults?.startPlace ?? account.settings?.defaults.startPlace;
	const sessionDefault =
		!item && connections
			? connectedDefault(
					connections,
					{
						harness: harnessChoice ?? (savedRun.sources.agent === "deployment" ? null : savedRun.agent),
						place: sessionStart && (sessionStart.kind === "hosted" ? "hosted" : { machine: sessionStart.machineId }),
					},
					"session",
				)
			: undefined;
	const startPlace = !item
		? resolveStartPlace({
				launch: launchPlace,
				repository: saved.defaults?.startPlace,
				account: account.settings?.defaults.startPlace,
				connected: sessionDefault?.place,
				machines: machinesReading ? null : mine,
			})
		: null;
	const itemPlace =
		placeChoice === undefined ? {} : { place: placeChoice === null ? ("hosted" as const) : { machine: placeChoice } };
	const partProblem = harnessChoice && subtaskHarnessProblem(harnessChoice);
	const itemRole = info?.items?.orchestrate && !partProblem && itemMode === "orchestrate" ? "part" : "builder";
	const defaultRun = runOf(itemLayers);
	const selectedLayers = {
		...itemLayers,
		item: {
			...itemPlace,
			harness: harnessChoice,
			hostedSize: sizeChoice,
			profile: profileChoice,
			machineProfile: profileChoice,
		},
	};
	// Where the item runs does not depend on its model: the place is worked out first, then the model from the list
	// of that place (`windlassList`).
	const placeRun = item ? runOf(selectedLayers, itemRole) : null;
	const machineCatalogs = useCatalogs(item && !machinesReading ? mine : null);
	const destination = placeRun ? checkRunPlace(placeRun, mine, agentModelsOf(mine, machineCatalogs, null)) : undefined;
	// An item's machine is the one it resolves to, as filing reads it (`runsOnMachine`): one that cannot take it now
	// is still where it goes, and it waits there, as the server's check of the place says (`destination.wait`).
	const itemMachineId = destination?.place.kind === "machine" ? destination.place.machineId : null;
	const chosenMachine = startPlace
		? startPlace.machine
		: (mine.find(machine => machine.machineId === itemMachineId) ?? null);
	const placeProblem = startPlace
		? startPlace.notes.join(" ") || null
		: (destination?.wait ?? (chosenMachine && why(chosenMachine)) ?? null);
	const placeProfiles = chosenMachine ? chosenMachine.profiles : (info?.profiles ?? []);
	const wantedHarness =
		harnessChoice ?? (item ? (destination?.harness ?? DEFAULT_AGENT) : (sessionDefault?.harness ?? defaultRun.agent));
	const hostedProfile = placeProfiles.find(p => p.available && p.platformKeys);
	const plansAllowed = connectionRead.inputs?.plans.allowed ?? false;
	const hostedProblem = (id: Exclude<HarnessId, "windlass">) =>
		hostedPickerProblem(id, keys, !!hostedProfile, plansAllowed, connectionRead.reading);
	/** Why an agent cannot do this work on a machine, in the isolation named or in any, as the server would say it. */
	const machineProblemOf = item ? itemAgentProblem : sessionAgentProblem;
	/** Why an agent cannot be used at the chosen place; null when it can. */
	const agentProblemHere = (id: Exclude<HarnessId, "windlass">): string | null =>
		chosenMachine ? machineProblemOf(chosenMachine, id) : hostedProblem(id);
	const harness: HarnessId =
		wantedHarness !== "windlass" && agentProblemHere(wantedHarness) === null ? wantedHarness : "windlass";
	const other = harness === "windlass" ? null : HARNESS_NAMES[harness];
	// What pays for the agent here, as Connections says it: Pay with's answer, or a login kept on the machine.
	const payerInputs = usePayerInputs(connectionRead);
	// Windlass's models as the server lists them where this runs: a ChatGPT model only where the sign-in pays there.
	const windlassList = windlassModelsAt(
		models.list,
		connectionRead.inputs,
		placeRun ? runsOnMachine(placeRun) : chosenMachine !== null,
	);
	const placedRepository = startingChoices(saved.defaults, info, windlassList);
	const placedAccount = startingChoices(account.settings?.defaults ?? null, info, windlassList, "account");
	const placedDefaults = layerChoices(placedRepository, placedAccount);
	const paidBy = other && payerInputs ? paidByWords(harness, chosenMachine ?? "hosted", payerInputs) : null;
	const sizes =
		chosenMachine === null
			? (info?.hostedSizes ?? []).filter(size => planSizes === null || planSizes.includes(size.id))
			: [];
	const savedSize = saved.defaults?.hostedSize ?? account.settings?.defaults.hostedSize ?? null;
	const defaultSize = sizes.length > 1 ? startingSize(sizes, savedSize, item) : null;
	const hostedSize =
		defaultSize === null
			? null
			: sizeChoice !== null && sizes.some(size => size.id === sizeChoice)
				? sizeChoice
				: defaultSize;
	const hostedOption = sizes.find(size => size.id === hostedSize) ?? null;
	// The agent wanted is not the one that will run: said whenever it happens, whoever chose it.
	const harnessProblem =
		wantedHarness === "windlass" || wantedHarness === harness || machinesReading
			? null
			: !item && harnessChoice === null
				? `Your default agent is ${HARNESS_NAMES[wantedHarness]}, which ${chosenMachine ? `“${machineLabel(chosenMachine)}” does not offer now` : "is unavailable here"}, so this one is ${HARNESS_NAMES[harness]}.`
				: `${HARNESS_NAMES[wantedHarness]} can't be used ${chosenMachine ? `on “${machineLabel(chosenMachine)}”` : "on Hosted"}, so this one is ${HARNESS_NAMES[harness]}.${agentProblemHere(wantedHarness) ? " " + agentProblemHere(wantedHarness) : ""}`;
	const catalogs = {
		codex: useCatalog(chosenMachine, "codex"),
		claude: useCatalog(chosenMachine, "claude"),
		opencode: useCatalog(chosenMachine, "opencode"),
	};
	const options = harnessOptions(
		chosenMachine,
		harness,
		harness === "windlass" ? undefined : catalogs[harness].options,
		keys,
	);

	// The model picked, judged against the list of the agent that runs here (`keptModel`): used where offered; otherwise
	// kept, said, and not sent. An effort belongs to the model it was picked with.
	const kept = keptModel(
		modelChoice,
		harness,
		usesAccountModels(harness) ? windlassList : options.models,
		modelFor.agent,
		modelFor.name,
	);
	const usedModel = kept.model;
	const usedEffort = modelChoice !== "" && usedModel === "" ? "" : effortChoice;
	const modelLayers = {
		...selectedLayers,
		item: {
			...selectedLayers.item,
			...(usedModel && (usesAccountModels(harness) ? { model: usedModel } : { machineModel: usedModel })),
			...(usedEffort &&
				usedEffort !== "default" &&
				(usesAccountModels(harness) ? { effort: usedEffort } : { machineEffort: usedEffort })),
		},
		offered: windlassList,
	};
	const itemRun = item ? runOf(modelLayers, itemRole) : null;
	const planning = item && itemRole === "part" ? runOf(modelLayers, "planner") : null;

	const launchProfile =
		startPlace && placeChoice !== undefined && startPlace.source !== "launch" ? null : profileChoice;
	const askedProfile =
		launchProfile ??
		startPlace?.profile ??
		(destination?.place.kind === "machine" ? (destination.profile ?? null) : null);
	/** Why the agent chosen cannot use an isolation of a machine; null when it can, and for Windlass, which the profile itself judges. */
	const isolationProblem = (machine: MachineSummary, id: SandboxProfileId): string | null =>
		harness === "windlass" ? null : machineProblemOf(machine, harness, id);
	/**
	 * The isolation another agent runs in on a machine: the one asked for where it can use it; else, for a work item,
	 * the agent's own (Codex's is its sandbox, in Strict), and for a session Open, or whichever it can use there.
	 */
	const agentProfile = (machine: MachineSummary): SandboxProfileId => {
		if (askedProfile && isolationProblem(machine, askedProfile) === null) return askedProfile;
		if (item) return itemProfilesHere(machine, harness)[0] ?? HARNESS_PROFILE;
		if (isolationProblem(machine, HARNESS_PROFILE) === null) return HARNESS_PROFILE;
		return machine.profiles.find(candidate => isolationProblem(machine, candidate.id) === null)?.id ?? HARNESS_PROFILE;
	};
	const profile = other
		? chosenMachine
			? agentProfile(chosenMachine)
			: (hostedProfile?.id ?? null)
		: startingProfile(askedProfile, defaults, info ? { profiles: placeProfiles } : null);
	// Plan first was chosen, and the agent chosen cannot build its parts: the item is filed as Quick, and says so.
	const quickNote =
		item && partProblem && info?.items?.orchestrate && itemMode === "orchestrate"
			? `${partProblem} This one is filed as Quick.`
			: null;
	// An isolation chosen at launch that the agent cannot use: it runs in another, and says so.
	const isolationNote =
		other && chosenMachine && launchProfile && profile && launchProfile !== profile
			? `This one runs in ${isolationName(profile)} isolation. ${isolationProblem(chosenMachine, launchProfile) ?? ""}`.trim()
			: null;
	const modelList = other ? options.models : windlassList;
	const offers = (id: string) => modelList?.models.some(candidate => candidate.id === id) === true;
	// An empty model lets the harness select its reported default.
	const reportedDefault = other && modelList !== null && modelList.models.length > 0 ? modelList.defaultModel : null;
	const harnessModel = (id: string) => (offers(id) ? (id === reportedDefault ? "" : id) : null);
	const resolvedAgent = itemRun ?? runOf({ ...itemLayers, offered: windlassList });
	const wantedModel = usedModel || (resolvedAgent.agent === harness ? (resolvedAgent.model ?? "") : "");
	const model = other ? (harnessModel(wantedModel) ?? "") : startingModel(wantedModel, placedDefaults, windlassList);
	const efforts = effortsOf(modelList, model === "" && reportedDefault !== null ? reportedDefault : model);
	// Nothing connected pays for Windlass's model here: the session is refused when started, the item when filed. A
	// session sends the model shown; an item the one its defaults resolve to, unless one is chosen, and its planner's.
	const onMachine = chosenMachine !== null;
	const windlassNote =
		(other ? null : windlassProblem(payerInputs, item ? wantedModel : model, onMachine)) ??
		(planning && usesAccountModels(planning.agent) ? windlassProblem(payerInputs, planning.model, onMachine) : null);
	const wantedEffort = usedEffort || (resolvedAgent.agent === harness ? (resolvedAgent.effort ?? "") : "");
	const effort = efforts.includes(wantedEffort) ? wantedEffort : "";
	const chosenProfile = placeProfiles.find(candidate => candidate.id === profile) ?? null;
	const launch = launchModes(harness, chosenProfile);
	const reportedModes =
		harness === "codex" && chosenProfile
			? codexModes(
					chosenProfile.id,
					chosenMachine ? (chosenMachine.harnesses?.find(h => h.id === "codex")?.modes ?? []) : undefined,
				)
			: options.modes;
	const modes =
		launch && other && reportedModes?.length
			? {
					modes: reportedModes,
					default: reportedModes.some(mode => mode.id === launch.default)
						? launch.default
						: (reportedModes[0] as SessionMode).id,
				}
			: launch;
	const mode = modes
		? (modes.modes.find(candidate => candidate.id === modeChoice) ??
			modes.modes.find(candidate => candidate.id === modes.default) ??
			null)
		: null;
	const setup = useSetupDraft(chosen?.repository.id ?? null);

	const defaultProfile = startPlace?.profile ?? defaults.profile;
	const profileChanged = !other && defaultProfile !== null && profile !== defaultProfile;
	const modelChanged = !other && placedDefaults.model !== null && model !== placedDefaults.model;
	const ignored = {
		profile: startPlace?.profile
			? null
			: (repositoryDefaults.ignored.profile ??
				(repositoryDefaults.profile === null ? accountDefaults.ignored.profile : null)),
		model: placedRepository.ignored.model ?? (placedRepository.model === null ? placedAccount.ignored.model : null),
	};
	const defaultsErrors = [
		chosen && saved.error
			? `The defaults saved for ${repositoryName(chosen.repository)} could not be read: ${saved.error}`
			: null,
		account.settings === null && account.error ? `Your account's defaults could not be read: ${account.error}` : null,
	].filter(line => line !== null);

	const accountReading = account.reading && account.settings === null;
	// Wait for the selected repository and its inherited place before filing.
	const checkingKeys = !chosenMachine && wantedHarness !== "windlass" && keys === null && connectionRead.reading;
	const reading =
		checkingKeys ||
		// The default follows what the account connected and the machines it has: wait for the first read of both.
		defaultReads.pending ||
		(item
			? info === null ||
				(items === null && repositoryId === undefined) ||
				(sessions === null && repositoryId === undefined && newestItem === null) ||
				repoReading ||
				saved.reading ||
				accountReading
			: info === null ||
				sessions === null ||
				repoReading ||
				saved.reading ||
				accountReading ||
				models.reading ||
				(harness !== "windlass" && catalogs[harness].reading) ||
				!!startPlace?.pending);
	// The tray's choices come from several reads (settings, machines, catalogs, the repository); until they have
	// all come in once, it holds still rather than flicking from one default to the next. Once only: a later
	// change (another repository) reads in place. A read that never ends lets go after a few seconds.
	const [settled, setSettled] = useState(false);
	if (!reading && !settled) setSettled(true);
	useEffect(() => {
		if (settled) return;
		const timer = setTimeout(() => setSettled(true), 3000);
		return () => clearTimeout(timer);
	}, [settled]);
	const canCreate =
		!item && !reading && defaultReads.problem === null && profile !== null && !repoInvalid && busy === null;
	const task = prompt.trim();
	const maxChars = item ? MAX_ITEM_BODY_CHARS : MAX_PROMPT_CHARS;
	const tooLong = prompt.length > maxChars;
	const canLaunch = canCreate && task !== "" && !tooLong;

	const filing = item ? itemOf(prompt) : null;
	const title = editedTitle ?? filing?.title ?? "";
	const acceptance = criteria
		.split("\n")
		.map(line => line.trim())
		.filter(line => line !== "");
	const criteriaWrong =
		acceptance.length > MAX_ACCEPTANCE_CRITERIA
			? `At most ${MAX_ACCEPTANCE_CRITERIA}; there are ${acceptance.length}.`
			: acceptance.some(line => line.length > MAX_NOTE_CHARS)
				? `Each is at most ${count(MAX_NOTE_CHARS)} characters.`
				: null;
	const canFile =
		item &&
		!defaultsProblem &&
		defaultReads.problem === null &&
		!reading &&
		chosen !== null &&
		filing !== null &&
		title.trim() !== "" &&
		!tooLong &&
		criteriaWrong === null &&
		busy === null;

	// Reuse the key if a launch or filing succeeded but its response was lost.
	const asked = useRef<Submission | null>(null);

	const start = async (send: boolean) => {
		if (!canCreate || profile === null || tooLong) return;
		setOpen(null);
		setError(null);
		setBusy("creating");
		let sessionId: string;
		try {
			const repository = chosen ? { id: chosen.repository.id, branch: chosen.branch } : undefined;
			const input = {
				// Hosted is named too: with no place named, the server starts where the account's connections pay.
				place: chosenMachine
					? { kind: "machine" as const, machineId: chosenMachine.machineId }
					: { kind: "hosted" as const },
				// The agent shown, by name: with none named the server runs the account's default, which may be another.
				harness,
				profile,
				mode: mode?.id,
				model: model || undefined,
				repoUrl: repo.kind === "address" && repo.url !== "" ? repo.url : undefined,
				repository,
				setupCommand: repository ? setup.toSave : undefined,
				...(hostedSize ? { hostedSize } : {}),
			};
			asked.current = submissionOf(JSON.stringify(input), asked.current);
			const session = await client.user(auth).createSession({ ...input, idempotencyKey: asked.current.idempotencyKey });
			sessionId = session.id;
		} catch (failure) {
			setError(explain(failure));
			setBusy(null);
			return;
		}
		if (task !== "" && !send)
			handOver(sessionId, { text: task, idempotencyKey: submissionOf(task, null).idempotencyKey });
		else if (task !== "") {
			setBusy("prompting");
			const { idempotencyKey } = submissionOf(task, null);
			try {
				await client.session(auth, sessionId).prompt({ text: task, idempotencyKey, effort: effort || undefined });
			} catch (failure) {
				// The agent exists; its screen shows why the prompt was not accepted, with the text kept.
				handOver(sessionId, { text: task, error: explain(failure), limit: isLimitRefusal(failure), idempotencyKey });
			}
		}
		navigate({ name: "session", id: sessionId });
	};

	const file = async (now: boolean) => {
		if (!canFile || !chosen || !filing) return;
		setOpen(null);
		setError(null);
		const mode = info?.items?.orchestrate && !partProblem ? itemMode : "single";
		const input: Omit<CreateItemInput, "idempotencyKey"> = {
			repository: { id: chosen.repository.id, branch: chosen.branch },
			title,
			mode,
			body: title === filing.title && filing.body ? filing.body : task,
			acceptance,
			start: now,
			...(placeChoice !== undefined && {
				place: placeChoice === null ? { kind: "hosted" } : { kind: "machine", machineId: placeChoice },
			}),
			// The agent chosen, Windlass included; and the agent shown with a model or an effort chosen, which belong to
			// it. Otherwise none: the server resolves the agent the run line shows, from the item's defaults when it is
			// placed, and refuses a saved one that cannot run rather than replace it.
			...(harnessChoice
				? { harness: harnessChoice }
				: (usedModel || usedEffort) && itemRun && { harness: itemRun.agent }),
			...(profileChoice && { profile: profileChoice }),
			...(usedModel && { model: usedModel }),
			...(usedEffort && usedEffort !== "default" && { effort: usedEffort }),
			...(sizeChoice && { hostedSize: sizeChoice }),
		};
		asked.current = submissionOf(JSON.stringify(input), asked.current);
		setBusy("filing");
		try {
			const made = await client.user(auth).createItem({ ...input, idempotencyKey: asked.current.idempotencyKey });
			asked.current = null;
			setPrompt("");
			setEditedTitle(null);
			setCriteria("");
			setCriteriaOpen(false);
			setFiled({ id: made.id, title: made.title, started: now, feature: input.mode === "orchestrate" });
		} catch (failure) {
			setError(explain(failure));
			if (MACHINE_REFUSALS.some(reason => hasReason(failure, reason))) machines.reload();
		}
		setBusy(null);
		area.current?.focus();
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
		event.preventDefault();
		if (item) void file(!event.altKey);
		else if (event.altKey) void start(false);
		else if (canLaunch) void start(true);
	};

	const close = () => setOpen(null);
	const openOnly = (picker: Picker) => (next: boolean) => setOpen(now => (next ? picker : now === picker ? null : now));

	if (!info && !platform.loading) {
		return (
			<div className="callout callout-bad start-failed" role="alert">
				<WarnIcon />
				<span>
					The sandboxes could not be loaded, so no agent can be launched:{" "}
					{platform.error ?? "the server did not answer."}{" "}
					<button type="button" className="link" onClick={platform.reload}>
						Try again
					</button>
				</span>
			</div>
		);
	}

	const repoValue = repoReading
		? "…"
		: repo.kind === "github"
			? `${repositoryName(repo.picked.repository)} @ ${repo.picked.branch}`
			: repo.kind === "address" && repo.url !== ""
				? shortAddress(repo.url)
				: item
					? "choose one"
					: "none";
	const repoMissing = item && !repoReading && chosen === null;
	const repoWarn =
		repoMissing ||
		repoInvalid ||
		(opening.error !== null && repositoryId !== undefined && repoChoice === null) ||
		notice?.tone === "bad";
	const chooseRepo = (next: PickedRepository | null) => {
		setRepoChoice(next ? { kind: "github", picked: next } : { kind: "none" });
		github.dismiss();
	};
	const noRepository = () => {
		setRepoChoice({ kind: "none" });
		setRepoUrl("");
	};
	const repoNote = item
		? !github.enabled
			? "A work item is a pull request on a repository at GitHub, and this deployment has no GitHub App."
			: !connection
				? "A work item is a pull request on one of your repositories at GitHub."
				: chosen
					? chosen.repository.canPush
						? `The work comes back as a pull request into ${chosen.branch}.`
						: `You can read ${repositoryName(chosen.repository)} on GitHub but not push to it, so no pull request can be opened for the work.`
					: "A work item is a pull request on one of your repositories, private ones included."
		: source === "github" && connection
			? chosen
				? chosen.repository.canPush
					? `Cloned at ${chosen.branch} when the sandbox is created. The work can come back as a pull request.`
					: `You can read ${repositoryName(chosen.repository)} on GitHub but not push to it: the agent can work on it, and no pull request can be opened.`
				: notice?.tone === "good"
					? `${notice.text} Choose a repository, or leave this empty to start in an empty one.`
					: "One of your repositories at GitHub, private ones included. Without one the agent starts in an empty repository."
			: repoInvalid
				? "Use the repository's https address, for example https://github.com/you/project.git."
				: "Cloned into the workspace when the sandbox is created. Without one the agent starts in an empty repository.";
	const repoNoteWarn = repoInvalid || (chosen !== null && !chosen.repository.canPush);
	const openingNote =
		opening.error !== null && repoChoice === null ? (
			<p className="ui-menu-note tone-warn" role="status">
				{repositoryId !== undefined
					? opening.error
					: `The repository your newest ${item && newestItem ? "work item is on" : "agent was launched on"} could not be read: ${opening.error}`}{" "}
				{item ? "Choose another repository." : "Choose another repository, or launch without one."}
			</p>
		) : null;
	const shots =
		chosen && item && platform.info?.items?.screenshots === false ? (
			<p className="ui-menu-note start-shots">Screenshots are turned off for this deployment.</p>
		) : chosen && item && saved.defaults ? (
			<p className="ui-menu-note start-shots">
				{saved.defaults.screenshots
					? "Its agents can take screenshots of the app for their reports"
					: "Screenshots are off for this repository"}
				:{" "}
				<a
					className="link"
					{...linkProps({ name: "repository", id: chosen.repository.id, view: "settings", section: "screenshots" })}
				>
					{saved.defaults.screenshots ? "change it" : "turn them on"}
				</a>
				.
			</p>
		) : null;
	const connectGithub = () =>
		github.connect({
			where: "launch",
			draft: {
				prompt,
				repoUrl,
				profile: profileChoice,
				model: modelChoice,
				modelFor: modelFor.agent,
				modelName: modelFor.name,
				effort: effortChoice,
				place: placeChoice === undefined ? null : (placeChoice ?? "platform"),
				harness: harnessChoice,
				mode: modeChoice,
				kind: kindChoice,
				itemMode,
				criteria,
				title: editedTitle,
			},
		});
	const connectLine =
		github.enabled && !connection ? (
			<p
				className={`ui-menu-note gh-connect-line${notice?.tone === "bad" || github.error ? " tone-bad" : ""}`}
				role={notice?.tone === "bad" ? "alert" : undefined}
			>
				{github.busy === "finishing" ? (
					"Finishing the GitHub connection…"
				) : github.busy === "leaving" ? (
					"Opening GitHub…"
				) : github.busy === "popup" ? (
					<>
						Finish connecting in the GitHub window.{" "}
						<button type="button" className="link" onClick={() => github.connect({ where: "launch" })}>
							Show it
						</button>
					</>
				) : github.status === null && !github.error ? (
					"Checking the GitHub connection…"
				) : (
					<>
						{notice?.tone === "bad" ? `${notice.text} ` : github.error ? `${github.error} ` : null}
						<button type="button" className="link" onClick={connectGithub} disabled={busy !== null}>
							Connect GitHub
						</button>{" "}
						to choose one of your own repositories, private ones included, and get the work back as a pull request. It
						opens in a new window; what you wrote here stays.
					</>
				)}
			</p>
		) : null;
	const repoActions = (
		<div className="ui-menu-actions">
			{connection && !item ? (
				<button
					type="button"
					className="ui-menu-action"
					onClick={() => setChosenSource(source === "github" ? "address" : "github")}
					disabled={busy !== null}
				>
					{source === "github" ? "Paste an address" : "Choose from GitHub"}
				</button>
			) : null}
			{repo.kind !== "none" && !item ? (
				<button type="button" className="ui-menu-action" onClick={noRepository} disabled={busy !== null}>
					No repository
				</button>
			) : null}
		</div>
	);
	const repoSpec: MenuSpec | null =
		source === "github" && connection
			? repositoryMenu({
					search,
					branches,
					chosen,
					accounts: connection.accounts,
					onChoose: chooseRepo,
					header: openingNote,
					footer: (
						<>
							{repoActions}
							<p className="ui-menu-note">
								Installed by someone else?{" "}
								<button type="button" className="link" onClick={connectGithub} disabled={busy !== null}>
									Reconnect GitHub
								</button>{" "}
								to pick it up.
							</p>
							{repoNoteWarn || item ? (
								<p className={`ui-menu-note${repoNoteWarn ? " tone-warn" : ""}`}>{repoNote}</p>
							) : null}
							{shots}
						</>
					),
				})
			: null;
	const addressForm = (
		<div className="start-address">
			{source !== "github" || !connection ? (
				<>
					<label className="label" htmlFor={ids.repo}>
						{github.enabled ? "Repository address" : "Git repository to clone"}
					</label>
					<input
						id={ids.repo}
						className={`input input-mono${repoInvalid ? " input-invalid" : ""}`}
						type="url"
						inputMode="url"
						spellCheck={false}
						autoComplete="off"
						placeholder="https://github.com/you/project.git"
						value={repo.kind === "address" ? repo.url : ""}
						data-autofocus
						onChange={event => {
							setRepoUrl(event.target.value);
							setRepoChoice({ kind: "address" });
						}}
						onKeyDown={event => {
							// Enter in the address takes it; it does not launch.
							if (event.key === "Enter") {
								event.preventDefault();
								close();
							}
						}}
						aria-invalid={repoInvalid}
						aria-describedby={ids.repoNote}
					/>
					<p className={`field-note${repoNoteWarn ? " tone-warn" : ""}`} id={ids.repoNote}>
						{repoNote}
					</p>
				</>
			) : null}
			{openingNote}
			{connectLine}
			{shots}
			{repoActions}
		</div>
	);
	/** Whether the agent chosen can use this isolation: on a machine by its rules there, hosted where plans and keys reach. */
	const supportsHarness = (candidate: SandboxProfile, machine: MachineSummary | null) =>
		!other || (machine ? isolationProblem(machine, candidate.id) === null : !!candidate.platformKeys);
	const hasAvailableProfile = placeProfiles.some(
		candidate => candidate.available && supportsHarness(candidate, chosenMachine),
	);
	// Amber only where something needs doing now: Open is the user's own choice, and a saved choice that is not offered falls back without a word.
	const sandboxWarn = defaultsErrors.length > 0 || !hasAvailableProfile;
	const profileRows = (machine: MachineSummary | null): MenuItem[] => {
		const here = machine === null ? chosenMachine === null : chosenMachine?.machineId === machine.machineId;
		const list = machine ? machine.profiles : (info?.profiles ?? []);
		return list
			.filter(candidate => machine !== null || supportsHarness(candidate, machine))
			.map(candidate => {
				// A machine lists both its isolations. One the agent chosen cannot use says why, with what to do.
				const problem = machine && candidate.available ? isolationProblem(machine, candidate.id) : null;
				return {
					id: candidate.id,
					label: candidate.name,
					// A machine's profile can be out of use for a reason its owner can fix (Docker stopped); the deployment's are never listed then.
					description:
						problem ??
						(candidate.available ? candidate.summary : (candidate.unavailableReason ?? "Can't be used right now.")),
					wrap: true,
					disabled: !candidate.available || problem !== null,
					checked: here && profile === candidate.id,
					onSelect: () => {
						setPlace(machine?.machineId ?? null);
						setProfile(candidate.id);
					},
				};
			});
	};
	// The hosted sizes, also while a machine is chosen: picking one moves the agent to hosted.
	const hostedSizes = (info?.hostedSizes ?? []).filter(size => planSizes === null || planSizes.includes(size.id));
	const hostedSizeShown = hostedSizes.length > 1 ? (hostedSize ?? startingSize(hostedSizes, savedSize, item)) : null;
	const sizeGroup: MenuGroup | null = hostedSizeShown
		? {
				id: "size",
				label: "Size",
				items: hostedSizes.map(size => ({
					id: `size:${size.id}`,
					value: size.id,
					label: sizeName(size.id),
					description: [
						sizeSpec(size.id),
						perHour(size.usdPerHour),
						size.id === savedSize && chosen ? `saved for ${chosen.repository.name}` : null,
					]
						.filter(Boolean)
						.join(" · "),
					checked: chosenMachine === null && hostedSizeShown === size.id,
					disabled: busy !== null,
					onSelect: () => {
						setPlace(null);
						setSizeChoice(size.id);
					},
				})),
			}
		: null;
	const hostedChoice =
		chosenMachine === null && chosenProfile
			? chosenProfile
			: (info?.profiles.find(candidate => candidate.available && candidate.id === defaultProfile) ??
				info?.profiles.find(candidate => candidate.available));
	const hostedWords =
		[hostedChoice?.name, hostedSizeShown ? sizeName(hostedSizeShown) : null].filter(Boolean).join(" · ") ||
		"Uses your daily hosted time";
	const isolationFooter = (
		<a className="ui-menu-action start-isolation-link" {...linkProps({ name: "docs", slug: "security" })}>
			How sandboxes are isolated →
		</a>
	);
	const profileMenu = (machine: MachineSummary | null): MenuSpec | undefined =>
		item
			? undefined
			: {
					label: machine ? `Isolation on ${machineLabel(machine)}` : "Hosted: isolation and size",
					width: 330,
					hints: false,
					groups: [
						{ id: "profiles", label: "Isolation", items: profileRows(machine) },
						...(machine === null && sizeGroup ? [sizeGroup] : []),
					],
					footer: isolationFooter,
				};
	const machineState = (machine: MachineSummary) =>
		machine.status === "online"
			? "online"
			: machine.status === "offline"
				? `offline since ${clockTime(machine.since, now)}`
				: "waiting for its runner";
	const whereNotes = [
		placeProblem ? { text: placeProblem, warn: true } : null,
		!hasAvailableProfile
			? {
					text: chosenMachine
						? `“${machineLabel(chosenMachine)}” has no sandbox that can be used right now.`
						: "This deployment has no sandbox that can be used right now.",
					warn: true,
				}
			: null,
		...defaultsErrors.map(line => ({ text: line, warn: true })),
		item && chosenMachine
			? {
					text: `Runs on “${machineLabel(chosenMachine)}” without asking. ${chosenMachine.status === "online" ? "If the machine is away, the item waits." : `It is offline since ${clockTime(chosenMachine.since, now)}, so the item waits until it is back.`}`,
					warn: false,
				}
			: null,
	].filter(note => note !== null);
	const whereGroups: MenuGroup[] =
		mine.length > 0
			? [
					{
						id: "hosted",
						label: "Hosted",
						note: "uses your daily hosted time",
						items: [
							{
								id: "platform",
								label: "Hosted",
								icon: <CloudIcon size={15} />,
								description: hostedWords,
								checked: chosenMachine === null,
								onSelect: () => setPlace(null),
								submenu: profileMenu(null),
							},
						],
					},
					{
						id: "machines",
						label: "My machines",
						note: "free",
						items: mine.map(machine => {
							const unusable = why(machine);
							const isChosen = chosenMachine?.machineId === machine.machineId;
							return {
								id: machine.machineId,
								label: machineLabel(machine),
								icon: <MachineIcon size={15} />,
								description:
									unusable ?? `${machineState(machine)}${isChosen && chosenProfile ? ` · ${chosenProfile.name}` : ""}`,
								title: unusable ?? undefined,
								trailing: (
									<span className={`ui-dot ui-dot-${machine.status === "online" ? "ok" : "off"}`} aria-hidden="true" />
								),
								disabled: unusable !== null,
								tone: unusable === null && machine.status !== "online" ? ("warn" as const) : undefined,
								checked: isChosen,
								onSelect: () => setPlace(machine.machineId),
								submenu: unusable === null ? profileMenu(machine) : undefined,
							};
						}),
					},
				]
			: [
					{ id: "profiles", label: "Isolation", note: "hosted", items: profileRows(null) },
					...(sizeGroup && !item ? [sizeGroup] : []),
				];
	const repoRow: MenuItem = {
		id: "repo",
		value: "repo",
		label: repoReading
			? "Repository"
			: repo.kind === "github"
				? repositoryName(repo.picked.repository)
				: repo.kind === "address" && repo.url !== ""
					? shortAddress(repo.url)
					: item
						? "Choose a repository"
						: "No repository",
		textValue: "repository",
		description: repoReading
			? "being read"
			: repo.kind === "github"
				? `at ${repo.picked.branch}`
				: repo.kind === "address" && repo.url !== ""
					? "cloned from its address"
					: item
						? "a repository of your GitHub connection"
						: "starts in an empty repository",
		icon: repo.kind === "github" ? <RepoTile name={repo.picked.repository.name} size="sm" /> : <RepoIcon size={15} />,
		tone: repoWarn ? ("warn" as const) : undefined,
		...(phone
			? repoSpec
				? { submenu: repoSpec }
				: { panel: addressForm }
			: { onSelect: () => setTimeout(() => setOpen("repo"), 0) }),
	};
	// A work item on no machine of the user's runs hosted: only the repository is chosen.
	const whereChoices: MenuGroup[] = item && mine.length === 0 ? [] : whereGroups;
	const whereSpec: MenuSpec = {
		label: "Where it runs",
		width: 320,
		submenuWidth: 340,
		hints: { right: "open" },
		header:
			whereNotes.length > 0 ? (
				<>
					{whereNotes.map(note => (
						<p key={note.text} className={note.warn ? "tone-warn" : undefined}>
							{note.text}
						</p>
					))}
				</>
			) : undefined,
		groups: [...whereChoices, { id: "repository", label: "Repository", items: [repoRow] }],
		footer: profileChanged ? (
			<button type="button" className="ui-menu-action start-back" onClick={() => setProfile(null)}>
				Back to the default (
				{startPlace?.profile && chosenMachine ? machineLabel(chosenMachine) : whose(defaults.from.profile)}:{" "}
				{placeProfiles.find(candidate => candidate.id === defaultProfile)?.name ?? defaultProfile})
			</button>
		) : undefined,
	};
	let placeName = "Hosted";
	if (chosenMachine) placeName = machineLabel(chosenMachine);
	else if (destination?.wait) placeName = itemRun?.place === "any-machine" ? "Any of my machines" : "Saved machine";

	const whereWarn = placeProblem !== null || chosenMachine?.status === "offline" || (!item && sandboxWarn);

	const machineEntry = chosenMachine?.harnesses?.find(entry => entry.id === harness) ?? null;
	const machineName = chosenMachine ? machineLabel(chosenMachine) : null;
	// The agent that runs is one the place can run, so it has no problem there (`harness`).
	const machineProblem: string | null = null;
	// The agents the account's own plans and keys pay for (Windlass) say so where nothing connected pays for them here.
	const windlassReason = windlassProblem(payerInputs, undefined, chosenMachine !== null);
	const agentButtons: { id: HarnessId; reason?: string | null }[] = ACCOUNT_AGENTS.map(id => ({
		id,
		reason: windlassReason,
	}));
	if (chosenMachine) {
		// Every agent is listed, in the screens' order. One this machine cannot run says where it can, or why not here.
		for (const id of MACHINE_HARNESS_ORDER) {
			const problem = machineProblemOf(chosenMachine, id);
			const hosts = problem
				? mine.filter(m => m !== chosenMachine && why(m) === null && machineProblemOf(m, id) === null)
				: [];
			agentButtons.push({
				id,
				reason: hosts.length ? `On ${hosts.map(machineLabel).join(", ")}: choose that machine first` : problem,
			});
		}
	} else {
		for (const id of MACHINE_HARNESS_ORDER) agentButtons.push({ id, reason: hostedProblem(id) });
	}
	// Hosted agents that nothing pays for: each says so and leads to its cell on the Connections page.
	const unconnected: HarnessId[] =
		chosenMachine || keys === null
			? []
			: [
					...(windlassReason ? ACCOUNT_AGENTS : []),
					...MACHINE_HARNESS_ORDER.filter(id => !hostedPayer(id, undefined, keys)),
				];
	const connectRoute = (id: HarnessId) => ({ name: "connections" as const, section: cellId(id, "hosted") });

	const shownList = other && machineProblem ? null : modelList;
	const bySource = modelsBySource(harness, shownList);
	// A model picks only the model: the menu lists the models of the agent in use, so it is that agent's, and an
	// automatic agent stays automatic. Should the automatic agent change (another place), a model its list does not
	// offer is not used: that agent's own default runs, as for any model a list leaves out.
	const pickModel = (id: string) => setModel(id, harness, modelList?.models.find(one => one.id === id)?.name ?? null);
	const checkedModel = other && !model ? (modelList?.defaultModel ?? "") : model;
	const defaultRows: MenuItem[] = [];
	if (!bySource.size) {
		const name = HARNESS_NAMES[harness];
		let label: string = name;
		let description: string;
		if (harness === "windlass") {
			label = model || "Your default model";
			description = models.reading
				? "Reading your models…"
				: `${models.error ?? "Your models could not be read."} The agent starts on your default model.`;
		} else if (chosenMachine && !machineProblem) {
			label = `${name}'s default model`;
			description = catalogs[harness].reading
				? "Reading models…"
				: `“${machineName}”'s runner reports ${name}'s models once it has checked.`;
		} else
			description =
				machineProblem ??
				(paidBy
					? paidBy.paying
						? `Paid with ${paidBy.words}`
						: paidBy.words
					: "Paid with your plan or key, as Connections sets");
		const blocked = !!(other && machineProblem);
		defaultRows.push({
			id: `${harness}:${blocked ? "none" : "default"}`,
			label,
			description,
			icon: <AgentGlyph harness={name} accent={!other} />,
			...(chosenMachine && other && !blocked && { value: harness }),
			disabled: blocked,
			checked: !blocked,
			onSelect: () => setHarness(harness),
		});
	}
	const sources = MODEL_SOURCES.filter(source => bySource.has(source));
	// One tab per provider: a ChatGPT plan's models and an OpenAI key's are both OpenAI's.
	const tabOf = (source: ModelSource): ModelSource => (source === "chatgpt" ? "openai" : source);
	const tabs = [...new Set(sources.map(tabOf))];
	const shownTab = providerTab !== null && tabs.includes(providerTab) ? providerTab : null;
	const modelGroups: MenuGroup[] = [
		...(defaultRows.length && shownTab === null ? [{ id: "agent-default", items: defaultRows }] : []),
		...sharedModelGroups({
			harness,
			list: shownList,
			chosen: checkedModel,
			onChoose: pickModel,
			entry: machineEntry,
			machine: machineName,
			rowValue: id => `${harness}:${id}`,
			only: shownTab === null ? undefined : source => tabOf(source) === shownTab,
		}),
	];
	const chooseAgent = (id: HarnessId) => {
		if (id === harness) return;
		setHarness(id);
		setModel("");
		setProviderTab(null);
	};
	// The agent follows from what is connected (`connectedDefault`), so choosing one is the exception: one row below the
	// models, shut, open by itself only when the agent in use is one the person chose or one with a problem. Until what
	// the default is worked out from is read, no agent is named for it (`useDefaultReads`). The row is a row of the menu:
	// ↑↓ reach it, ↵ opens and closes it, and while it is open ←→ move over the agents and ↵ takes one, the focus staying
	// on the list.
	const agentUnknown = harnessChoice === null && (defaultReads.pending || defaultReads.problem !== null);
	// Whose default the agent is: the one saved or the connections', where it is the one wanted (`harnessProblem` says
	// when it is not).
	const automaticRun = item ? runOf({ ...itemLayers, item: itemPlace }, itemRole) : savedRun;
	const automatic = defaultAgentOf(
		{
			agent: harness,
			sources: wantedHarness === harness ? automaticRun.sources : { ...automaticRun.sources, agent: "deployment" },
		},
		!agentUnknown,
	);
	const agentOpen = agentOpenChoice ?? (harnessChoice !== null || harnessProblem !== null);
	const toggleAgents = () => {
		setAgentFocus(null);
		setAgentOpen(!agentOpen);
	};
	const takeAgent = (index: number) => {
		const button = agentButtons[index];
		setAgentFocus(null);
		if (!button) return;
		if (!button.reason) chooseAgent(button.id);
		else if (unconnected.includes(button.id)) navigate(connectRoute(button.id));
	};
	// Whose default it is, then the place this runs: the agent is named once, in the heading.
	const agentWhere = `${harnessChoice === null ? agentDefaultWho(automatic.from) : "Chosen for this run"} · ${chosenMachine ? `on ${machineName}` : "hosted"}`;
	const agentButtonId = (id: HarnessId) => `${ids.agents}-${id}`;
	const agentRows: MenuItem[] = [
		{
			id: "agent-row",
			label: agentUnknown ? (
				"Runs with the agent your connections pay for"
			) : (
				<>
					Runs with <strong>{HARNESS_NAMES[harness]}</strong>
				</>
			),
			textValue: `Runs with ${HARNESS_NAMES[harness]}`,
			description: agentUnknown ? "checking…" : agentWhere,
			wrap: true,
			trailing: <span className="picker-agent-action">{agentOpen ? "Close" : "Change"}</span>,
			keepOpen: true,
			// A click, or ↵ with no agent reached, opens or closes the row; ↵ on an agent reached takes it (`onKey`).
			onSelect: toggleAgents,
			expanded: agentOpen,
			activeDescendant:
				agentOpen && agentFocus !== null && agentButtons[agentFocus]
					? agentButtonId(agentButtons[agentFocus].id)
					: null,
			keyHint: agentOpen ? "agent" : undefined,
			onKey: event => {
				if (agentOpen && agentFocus !== null && (event.key === "Enter" || event.key === " ")) {
					takeAgent(agentFocus);
					return true;
				}
				if (!agentOpen || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return false;
				const count = agentButtons.length;
				const at = agentFocus ?? agentButtons.findIndex(button => button.id === harness);
				setAgentFocus((at + (event.key === "ArrowRight" ? 1 : count - 1) + count) % count);
				return true;
			},
		},
		...(harnessChoice !== null
			? [
					{
						id: "agent-back",
						label: "Back to automatic",
						keepOpen: true,
						onSelect: () => {
							setHarness(null);
							setModel("");
							setProviderTab(null);
							setAgentFocus(null);
							setAgentOpen(null);
						},
					},
				]
			: []),
	];
	const agentSwitch = (
		<div className="picker-agents" hidden={!agentOpen}>
			<div className="agent-switch" role="group" aria-label="Switch agent" id={ids.agents}>
				{agentButtons.map(({ id, reason }, index) => {
					const chosen = harness === id;
					return (
						<Tooltip
							key={id}
							content={
								reason
									? `${HARNESS_NAMES[id]}: ${reason}${unconnected.some(one => one === id) ? " Select it to open Connections." : ""}`
									: HARNESS_NAMES[id]
							}
						>
							<button
								type="button"
								tabIndex={-1}
								id={agentButtonId(id)}
								className={`agent-switch-button${chosen ? " agent-switch-chosen" : ""}${agentFocus === index ? " agent-switch-focus" : ""}`}
								aria-pressed={chosen}
								aria-label={HARNESS_NAMES[id]}
								aria-disabled={!!reason || undefined}
								onPointerDown={event => event.preventDefault()}
								onClick={() => takeAgent(index)}
							>
								<AgentLogo id={id} size={17} />
							</button>
						</Tooltip>
					);
				})}
			</div>
			{unconnected.some(id => id !== harness) ? (
				<p className="picker-connect" role="note">
					Optional: another agent runs on its own plan or key, added on{" "}
					<a className="link" {...linkProps({ name: "connections" })} onPointerDown={event => event.preventDefault()}>
						Connections
					</a>
					.
				</p>
			) : null}
		</div>
	);
	const providerTabs =
		tabs.length > 1 ? (
			<div className="picker-providers" role="toolbar" aria-label="Show one provider's models">
				<span className="picker-providers-label" aria-hidden="true">
					{shownTab ? SOURCE_NAMES[shownTab] : "All providers"}
				</span>
				{tabs.map(tab => (
					<Tooltip key={tab} content={shownTab === tab ? "Show every provider" : `Only ${SOURCE_NAMES[tab]}`}>
						<button
							type="button"
							className="picker-provider"
							data-source={tab}
							aria-label={SOURCE_NAMES[tab]}
							aria-pressed={shownTab === tab}
							onPointerDown={event => event.preventDefault()}
							onClick={() => setProviderTab(shownTab === tab ? null : tab)}
						>
							<ProviderLogo provider={tab === "other" ? "opencode" : tab} size={13} />
						</button>
					</Tooltip>
				))}
			</div>
		) : null;
	const displayModel = model || reportedDefault;
	const reportedName =
		other && displayModel ? (model ? modelName(modelList, model) : modelLabel(modelList, displayModel)) : null;
	const agentModel = displayModel ? cleanModelName(displayModel, reportedName) : "default model";
	const catalogErrors = MACHINE_HARNESS_IDS.some(id => catalogs[id].error);
	// The agent in use is one nothing connected pays for here: the one connect line that asks for attention.
	const connectInUse = unconnected.includes(harness) ? (
		<p className="picker-connect" role="note">
			<a className="link" {...linkProps(connectRoute(harness))}>
				Open Connections
			</a>
		</p>
	) : null;
	const headerNotes =
		[harnessProblem, windlassNote, isolationNote, quickNote, kept.note].some(Boolean) ||
		connectInUse !== null ||
		(!other && !!ignored.model);
	// Nothing to say above the models: no header, so no empty band.
	const agentHeader =
		providerTabs || catalogErrors || headerNotes ? (
			<>
				{providerTabs}
				{MACHINE_HARNESS_IDS.map(
					id =>
						catalogs[id].error && (
							<p key={id} role="status">
								{HARNESS_NAMES[id]} models: {catalogs[id].error}{" "}
								<button type="button" className="link" onClick={catalogs[id].retry}>
									Retry
								</button>
							</p>
						),
				)}
				{[harnessProblem, kept.note, windlassNote, isolationNote, quickNote].map(
					note =>
						note && (
							<p key={note} className="tone-warn" role="status">
								{note}
							</p>
						),
				)}
				{connectInUse}
				{!other && ignored.model ? <p className="tone-warn">{ignored.model}</p> : null}
			</>
		) : undefined;
	const agentSpec: MenuSpec = {
		label: "Agent and model",
		width: 340,
		maxHeight: 540,
		filter: bySource.size && (modelList?.models.length ?? 0) > 7 ? { placeholder: "Filter models…" } : undefined,
		header: agentHeader,
		owns: agentOpen ? ids.agents : undefined,
		groups: [...modelGroups, { id: "agent", items: agentRows }],
		footer: (
			<>
				{agentSwitch}
				{item && other ? (
					<p className="ui-menu-note">
						{subtaskHarnessProblem(harness) ??
							// A part takes Open unless an isolation is chosen; where the agent sandboxes its own commands (Strict for Codex), a request to leave that sandbox ends the part.
							(worksWithoutAsking(harness, askedProfile ?? undefined)
								? `Windlass plans the work. ${other} can build approved parts without asking.`
								: `Windlass plans the work. ${other} builds approved parts in its own sandbox, and a part stops if it asks to leave it.`)}
						{capabilitiesOf(harness).checks === "platform"
							? " The platform runs this repository's saved checks when it ends a turn."
							: ""}
					</p>
				) : null}
				{other && !chosenMachine ? (
					<p className="ui-menu-note">
						Hosted agents use the plans and keys on{" "}
						<a className="link" {...linkProps(connectRoute(harness))}>
							Connections
						</a>
						.
					</p>
				) : null}
				{other && chosenMachine ? (
					<p className="ui-menu-note">
						{machineEntry?.paysWith ? (
							<>
								It pays with your plan or key, as{" "}
								<a className="link" {...linkProps({ name: "connections" })}>
									Connections
								</a>{" "}
								sets.
							</>
						) : (
							"It uses its own sign-in on this machine."
						)}
						{onPullRequest(harness)}
					</p>
				) : null}
				{!other && modelList && modelList.source !== "account" ? (
					<p className="ui-menu-note">{modelsNote(modelList)}</p>
				) : null}
				{other && chosenMachine && machineEntry && machineEntry.signIn !== "token" ? (
					<details className="agent-commands">
						<summary>{machineEntry.paysWith ? "What pays" : "Sign-in command"}</summary>
						<HarnessStatus harness={machineEntry} />
					</details>
				) : null}
				{modelChanged ? (
					<button type="button" className="ui-menu-action start-back" onClick={() => setModel("")}>
						Back to the default ({whose(placedDefaults.from.model)}: {cleanModelName(placedDefaults.model ?? "")})
					</button>
				) : null}
			</>
		),
	};
	const effortSpec: MenuSpec | null =
		efforts.length > 0
			? { label: "Effort", width: 220, groups: [effortGroup(efforts, effort, agentModel, setEffort)], hints: false }
			: null;
	const agentValue = `${HARNESS_NAMES[harness]} · ${agentModel}`;
	const agentWarn =
		harnessProblem !== null ||
		windlassNote !== null ||
		isolationNote !== null ||
		quickNote !== null ||
		(!other && ignored.model !== null);

	const criteriaValue = acceptance.length === 0 ? "none" : count(acceptance.length);
	const criteriaField = (
		<div className="start-criteria">
			<label className="label" htmlFor={ids.criteria}>
				Done when<span className="label-optional">optional</span>
			</label>
			<textarea
				id={ids.criteria}
				className={`input textarea item-criteria${criteriaWrong ? " input-invalid" : ""}`}
				value={criteria}
				onChange={event => setCriteria(event.target.value)}
				readOnly={busy !== null}
				aria-describedby={ids.criteriaNote}
				aria-invalid={criteriaWrong !== null || undefined}
				data-autofocus
			/>
			<p className={`field-note${criteriaWrong ? " tone-bad" : ""}`} id={ids.criteriaNote}>
				{criteriaWrong ??
					"One per line. The agent is given them, and the verdict lists them for you to check: no machine checks them."}
			</p>
		</div>
	);

	const orchestrateOffered = item && Boolean(info?.items?.orchestrate);
	const quickOnly = !!partProblem;
	const orchestrating = orchestrateOffered && itemMode === "orchestrate" && !quickOnly;
	const orchestrateWarn = orchestrating ? orchestrateProblem(saved.checks) : null;
	const shownItemMode: ItemMode = quickOnly ? "single" : itemMode;

	const hasSetup = chosen !== null && !item;
	const setupForm = hasSetup ? (
		<div className="start-setup">
			<SetupField
				egress={chosenMachine?.egress ?? (chosenMachine ? undefined : info?.hostedEgress)}
				hosted={!chosenMachine}
				domains={chosenMachine?.egressDomains}
				setup={setup}
				repository={repositoryName(chosen.repository)}
				disabled={busy !== null}
			/>
			{!other ? (
				<SecretsField
					repositoryId={chosen.repository.id}
					repository={repositoryName(chosen.repository)}
					profile={profile}
					disabled={busy !== null}
				/>
			) : null}
		</div>
	) : null;
	const setupSummary = hasSetup
		? setup.draft.text.trim() === ""
			? "no setup command"
			: setup.draft.text.trim().split("\n")[0]
		: null;

	const reason = item
		? info === null
			? "Asking the server what it offers…"
			: busy === "filing"
				? "Filing the work item…"
				: defaultReads.pending
					? "Reading your connections and machines…"
					: reading
						? "Reading your repositories…"
						: repoMissing
							? "A work item needs a repository: choose one under “where”."
							: null
		: info === null
			? "Asking the server which sandboxes it has…"
			: sessions === null
				? "Reading your agents…"
				: defaultReads.pending
					? "Reading your connections and machines…"
					: reading
						? "Reading your defaults…"
						: busy === "creating"
							? "Creating the agent…"
							: busy === "prompting"
								? "Sending the task…"
								: null;
	const secondary = item ? "File as a draft" : task === "" ? "Create without a prompt" : "Create without sending it";
	const secondaryDisabled = item ? !canFile : !canCreate || tooLong;
	const runSecondary = () => void (item ? file(false) : start(false));
	const launchMenu: MenuSpec = {
		label: item ? "Filing options" : "Launch options",
		width: item ? 300 : 260,
		hints: false,
		groups: [
			...(item && orchestrateOffered
				? [
						{
							id: "how",
							label: "How it runs",
							items: (["orchestrate", "single"] as const).map(one => ({
								id: one,
								value: one,
								label: ITEM_MODE_WORDS[one].name,
								description: one === "orchestrate" && quickOnly ? partProblem! : ITEM_MODE_LINES[one],
								wrap: true,
								checked: shownItemMode === one,
								disabled: busy !== null || (one === "orchestrate" && quickOnly),
								onSelect: () => setItemMode(one),
							})),
						},
					]
				: []),
			{
				id: "launch",
				items: [
					{
						id: "secondary",
						label: secondary,
						description: item
							? "Filed, not started"
							: task === ""
								? "An agent with an empty composer"
								: "The task waits in its composer",
						trailing: <Kbd>⌥↵</Kbd>,
						disabled: secondaryDisabled,
						onSelect: runSecondary,
					},
				],
			},
		],
	};
	const launchWord =
		busy === "creating"
			? "Creating"
			: busy === "prompting"
				? "Sending"
				: busy === "filing"
					? "Filing"
					: item
						? "File"
						: "Launch";
	const launchLabel =
		item && orchestrateOffered && busy === null ? `${launchWord} · ${ITEM_MODE_WORDS[shownItemMode].name}` : launchWord;

	// The isolation chip at rest: the word, in plain ink, and one outcome line with where it runs.
	const where = chosenMachine
		? `Runs on ${machineLabel(chosenMachine)}.`
		: hostedOption
			? `Runs hosted, ${sizeName(hostedOption.id)} (${sizeSpec(hostedOption.id)}${perHour(hostedOption.usdPerHour) ? ` · ${perHour(hostedOption.usdPerHour)}` : ""}).`
			: "Runs hosted.";
	const signIn =
		!other || !paidBy
			? ""
			: paidBy.paying
				? ` Paid with ${paidBy.words}.`
				: ` ${paidBy.words[0]!.toUpperCase()}${paidBy.words.slice(1)}.`;
	const isolation =
		!item && chosenProfile
			? { name: chosenProfile.name, sentence: `${chosenProfile.name}: ${chosenProfile.summary} ${where}${signIn}` }
			: null;

	const modeOpen = mode !== null && OPEN_MODES.has(mode.id);
	const modeRows: MenuItem[] =
		modes && mode
			? (modeMenu(modes.modes, mode.id, setMode, modeOpen).groups[0]?.items ?? []).map(row => ({ ...row, wrap: true }))
			: [];
	const optionsGroups: MenuGroup[] = item
		? [
				{
					id: "repository",
					label: "Repository",
					items: [
						chosen
							? {
									id: "saved",
									label: "Saved settings",
									description:
										platform.info?.items?.screenshots === false
											? "Screenshots are off for this deployment"
											: saved.defaults
												? saved.defaults.screenshots
													? "Its agents can take screenshots for their reports"
													: "Screenshots are off for this repository"
												: `What is saved for ${chosen.repository.name}`,
									icon: <SlidersIcon size={15} />,
									onSelect: () =>
										navigate({
											name: "repository",
											id: chosen.repository.id,
											view: "settings",
											section: saved.defaults ? "screenshots" : undefined,
										}),
								}
							: {
									id: "saved",
									label: "Saved settings",
									description: "Choose a repository first",
									icon: <SlidersIcon size={15} />,
									disabled: true,
								},
					],
				},
			]
		: [
				{
					id: "modes",
					label: "Mode",
					items:
						modeRows.length > 0
							? modeRows
							: [
									{
										id: "mode:none",
										label: "No modes",
										description: "This agent has no modes to choose",
										disabled: true,
									},
								],
				},
			];
	// An agent's size is chosen with Hosted (Where); a work item's, whose Where may list no hosted row, here.
	const sizeGroups: MenuGroup[] =
		hostedSize && item
			? [
					{
						id: "size",
						label: "Hosted size",
						items: sizes.map(size => ({
							id: `size:${size.id}`,
							value: size.id,
							label: sizeName(size.id),
							wrap: true,
							description: [
								sizeSpec(size.id),
								size.id === savedSize && chosen
									? `saved for ${chosen.repository.name}`
									: size.id === defaultSize
										? "the default for work items"
										: null,
							]
								.filter(Boolean)
								.join(" · "),
							trailing: perHour(size.usdPerHour) ?? undefined,
							checked: hostedSize === size.id,
							disabled: busy !== null,
							onSelect: () => setSizeChoice(size.id),
						})),
					},
				]
			: [];
	const optionsSpec: MenuSpec = {
		label: item ? "Filing options" : "Options",
		width: 320,
		hints: false,
		groups: [...sizeGroups, ...optionsGroups],
		footer:
			item && chosenMachine ? <p className="ui-menu-note">{whereNotes.find(note => !note.warn)?.text}</p> : undefined,
	};
	const optionsLabel = item
		? "Filing options"
		: `Options${mode ? `: mode ${mode.name}` : ""}${hostedSize ? `, ${sizeName(hostedSize)} sandbox` : ""}`;

	const criteriaLine = item ? (
		criteriaOpen ? (
			<div className="start-criteria-inline">
				{criteriaField}
				<button
					type="button"
					className="button button-quiet button-small start-criteria-done"
					onClick={() => {
						setCriteriaOpen(false);
						area.current?.focus();
					}}
				>
					Done
				</button>
			</div>
		) : acceptance.length > 0 ? (
			<div className="start-criteria-list" data-picker="criteria-list">
				<ul aria-label="Done when">
					{acceptance.slice(0, 4).map((line, index) => (
						<li key={index}>
							<CheckIcon size={12} />
							<span>{line}</span>
						</li>
					))}
					{acceptance.length > 4 ? (
						<li className="start-criteria-more">and {count(acceptance.length - 4)} more</li>
					) : null}
				</ul>
				<button
					type="button"
					className="link start-criteria-edit"
					data-picker="criteria"
					data-value={criteriaValue}
					onClick={() => setCriteriaOpen(true)}
					aria-label={`Done-when criteria: ${criteriaValue}. Edit`}
				>
					Edit
				</button>
				{criteriaWrong ? <p className="field-note tone-bad">{criteriaWrong}</p> : null}
			</div>
		) : (
			<button
				type="button"
				className="start-criteria-add"
				data-picker="criteria"
				data-value={criteriaValue}
				onClick={() => setCriteriaOpen(true)}
				disabled={busy !== null}
			>
				<PlusIcon size={13} />
				Add done-when criteria
			</button>
		)
	) : null;

	return (
		<form
			className={`composer start start-line${item ? " start-item" : ""}${busy ? " composer-busy" : ""}${phone ? " start-phone" : ""}`}
			onSubmit={event => {
				event.preventDefault();
				if (item) void file(true);
				else if (canLaunch) void start(true);
			}}
		>
			{error ? (
				<p className="composer-error" role="alert">
					<WarnIcon size={14} />
					<span>{error}</span>
				</p>
			) : limit && settled && chosenMachine === null && !item ? (
				<p className={`composer-error composer-allowance${limit.warn ? "" : " start-allowance-low"}`} role="status">
					<WarnIcon size={14} />
					<span>
						{limit.text}{" "}
						<a className="link" {...linkProps({ name: "usage" })}>
							Usage
						</a>
					</span>
				</p>
			) : null}
			<div className="start-box">
				<label className="visually-hidden" htmlFor={ids.text}>
					{item ? "What the work item asks for" : "What the agent should do"}
				</label>
				<textarea
					ref={area}
					id={ids.text}
					className="start-text"
					rows={phone ? 1 : 2}
					value={prompt}
					placeholder={
						item
							? phone
								? "What should be done?"
								: "What should be done? The first line suggests a title."
							: "What should an agent do?"
					}
					onChange={event => setPrompt(event.target.value)}
					onKeyDown={onKeyDown}
					disabled={busy !== null}
					aria-describedby={`${ids.hint} ${ids.keys}`}
					enterKeyHint="send"
				/>
				<KeyHints
					id={ids.keys}
					className="start-keys"
					hints={
						item
							? [
									["↵", "file and start"],
									["⇧↵", "new line"],
								]
							: [
									["↵", "launch"],
									["⇧↵", "new line"],
								]
					}
				/>
				{criteriaLine}
				<div className={`start-tools tray${settled ? "" : " tray-settling"}`} aria-busy={!settled || undefined}>
					{hasSetup ? (
						<Tooltip content="Setup command and secrets">
							<button
								type="button"
								ref={anchors.plus}
								className="tray-icon start-plus"
								data-picker="setup"
								aria-haspopup="dialog"
								aria-expanded={open === "plus"}
								aria-label={`Setup command and secrets${setupSummary ? `: ${setupSummary}` : ""}`}
								onClick={() => setOpen(open === "plus" ? null : "plus")}
							>
								<PlusIcon size={15} />
							</button>
						</Tooltip>
					) : null}
					<Menu
						spec={agentSpec}
						open={open === "agent"}
						onOpenChange={openOnly("agent")}
						surface={phone ? undefined : "popover"}
						trigger={props => (
							<AgentPill
								trigger={props}
								harness={harness}
								name={HARNESS_NAMES[harness]}
								model={agentModel}
								shown={other && !model ? "default model" : agentModel}
								dot={agentWarn ? "warn" : modelChanged ? "changed" : null}
								dotLabel={
									harnessProblem
										? "the agent wanted cannot be used here"
										: windlassNote
											? "nothing connected pays for this model"
											: agentWarn
												? "the saved default cannot be used"
												: undefined
								}
								changed={modelChanged}
								data-value={agentValue}
							/>
						)}
					/>
					{effortSpec ? (
						<Menu
							spec={effortSpec}
							open={open === "effort"}
							onOpenChange={openOnly("effort")}
							surface={phone ? undefined : "popover"}
							trigger={props => <EffortButton trigger={props} effort={effort} efforts={efforts} />}
						/>
					) : phone ? null : (
						// A model that takes no effort keeps the pill's place, so the tray does not move when the agent changes.
						<EffortButton effort="" efforts={[]} />
					)}
					<span className="tray-where-anchor" ref={anchors.where}>
						<Menu
							spec={whereSpec}
							open={open === "where"}
							onOpenChange={openOnly("where")}
							surface={phone ? undefined : "popover"}
							trigger={props => (
								<WherePill
									trigger={props}
									machine={chosenMachine !== null}
									place={placeName}
									repository={
										repo.kind === "github"
											? repositoryName(repo.picked.repository)
											: repo.kind === "address" && repo.url !== ""
												? shortAddress(repo.url)
												: null
									}
									branch={repo.kind === "github" ? repo.picked.branch : null}
									empty={item ? "Choose a repository" : "No repository"}
									emptyShort={item ? "Repo?" : "No repo"}
									required={item}
									reading={repoReading}
									dot={
										whereWarn || repoWarn
											? "warn"
											: profileChanged
												? "changed"
												: chosenMachine
													? chosenMachine.status === "online"
														? "ok"
														: "off"
													: null
									}
									dotLabel={
										whereWarn || repoWarn
											? "something is open, or cannot be used: see its menu"
											: chosenMachine
												? chosenMachine.status
												: undefined
									}
									changed={profileChanged}
									data-value={placeName}
									data-sandbox={chosenProfile?.name ?? "none"}
									data-repo={repoValue}
								/>
							)}
						/>
					</span>
					<span className="start-tools-end tray-end">
						<Menu
							spec={optionsSpec}
							open={open === "options"}
							onOpenChange={openOnly("options")}
							align="end"
							surface={phone ? undefined : "popover"}
							trigger={props => (
								<OptionsButton
									trigger={props}
									label={optionsLabel}
									value={mode?.name}
									dot={orchestrateWarn !== null ? "warn" : null}
								/>
							)}
						/>
						{isolation && !phone ? (
							<IsolationChip name={isolation.name} sentence={isolation.sentence} onOpen={() => setOpen("where")} />
						) : !settled && !item && !phone ? (
							<span className="tray-isolation tray-isolation-pending" aria-hidden="true" />
						) : null}
						<SplitButton
							type="submit"
							className="start-launch"
							icon={<ArrowUpIcon size={14} />}
							disabled={item ? !canFile : !canLaunch}
							menu={launchMenu}
							menuLabel={item ? "Filing options" : "Launch options"}
							aria-label={launchLabel}
							data-mode={item && orchestrateOffered ? shownItemMode : undefined}
						>
							<span className="tray-hide-phone">{launchLabel}</span>
						</SplitButton>
					</span>
					{repoSpec && !phone ? (
						<Popover
							open={open === "repo"}
							anchor={anchors.where}
							onClose={close}
							width={repoSpec.width ?? 340}
							maxHeight={repoSpec.maxHeight ?? 420}
							role="group"
							label={repoSpec.label}
							initialFocus="none"
							className="ui-pop-menu"
						>
							<MenuList spec={repoSpec} surface="popover" onClose={close} />
						</Popover>
					) : (
						<PickerPanel
							open={open === "repo"}
							onClose={close}
							anchor={anchors.where}
							title="Repository"
							surface="popover"
						>
							{addressForm}
						</PickerPanel>
					)}
					<PickerPanel
						open={open === "plus"}
						onClose={close}
						anchor={anchors.plus}
						title={`Before the agent starts${chosen ? ` · ${chosen.repository.name}` : ""}`}
						width={380}
					>
						{setupForm}
					</PickerPanel>
				</div>
			</div>
			{itemRun ? (
				<div className="start-run">
					{defaultsProblem ? (
						<DefaultsProblem problem={defaultsProblem} retry={retry} />
					) : (
						<>
							<RunLine
								run={itemRun}
								machines={machinesReading ? null : mine}
								list={other ? options.models : windlassList}
								lead={itemRole === "part" ? "Parts run on" : "Runs on"}
								onChange={() => setOpen("agent")}
								changeLabel="Change for this item"
							/>
							{planning && (
								<p className="field-note">{planningLine(planning.agent, runModelName(planning, windlassList))}</p>
							)}
							{destination?.wait ? (
								<p className="field-note tone-warn">
									{destination.wait} The item waits and asks before it runs anywhere else.
								</p>
							) : null}
						</>
					)}
				</div>
			) : null}
			{item && (filing || editedTitle !== null) ? (
				<label className="start-title">
					Title
					<input
						className="input"
						value={title}
						maxLength={MAX_TITLE_CHARS}
						disabled={busy !== null}
						onChange={event => setEditedTitle(event.target.value)}
					/>
				</label>
			) : null}
			{defaultReads.problem ? (
				<DefaultsProblem problem={defaultReads.problem} retry={defaultReads.retry} />
			) : defaultReads.stale ? (
				<DefaultsProblem problem={defaultReads.stale} retry={defaultReads.retry} quiet />
			) : null}
			{kept.note ? (
				<p className="field-note tone-warn start-line-note" role="status">
					{kept.note}
				</p>
			) : null}
			{orchestrateWarn ? (
				<p className="field-note tone-warn start-line-note" role="status">
					{orchestrateWarn}
				</p>
			) : null}
			{filed && !filing ? (
				<p className="field-note start-line-note start-filed" role="status">
					Filed “{filed.title}”
					{filed.started ? (filed.feature ? ": its plan comes to you for approval" : "") : " as a draft"}.{" "}
					<a className="link" {...linkProps({ name: "item", id: filed.id })}>
						Open
					</a>
				</p>
			) : null}
			{chosenMachine?.status === "offline" && !item ? (
				<p className="field-note tone-warn start-line-note" role="status">
					“{machineLabel(chosenMachine)}” is offline since {clockTime(chosenMachine.since, now)}. The agent is created
					now, and a prompt sent before the machine is back fails.{" "}
					{task === ""
						? "Write to it once the machine is online."
						: "Create it without sending the task, and the task waits in its composer."}
				</p>
			) : null}
			{/* A reason that only says what is loading (it ends in "…") is announced, not drawn: the pills and Launch show it, and nothing moves when it goes. */}
			<p
				className={`start-status${tooLong ? " tone-bad" : ""}${!tooLong && reason?.endsWith("…") ? " visually-hidden" : ""}`}
				id={ids.hint}
				role={reason || tooLong ? "status" : undefined}
			>
				{tooLong ? `${count(prompt.length - maxChars)} characters over the limit of ${count(maxChars)}` : reason}
			</p>
		</form>
	);
}
