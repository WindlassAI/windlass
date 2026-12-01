import { DEFAULT_AGENT, canonicalModelId, machineHarness } from "../../../server/src/sandbox/harnesses.js";
import { resolveStartPlace } from "../../../server/src/start-place";
import { checkRunPlace } from "../../../server/src/factory/default-place";
import { runnable } from "../../../server/src/factory/agent-models.js";
import {
	AGENT_ORDER,
	gaveWayWords,
	type RunAsk,
	type RunRole,
	type RunSettings,
} from "../../../server/src/factory/decide-run";
import {
	automaticWords,
	offeredModels,
	payerWords,
	planningLine,
	runContext,
	runEfforts,
	runModelName,
	runWords,
	shownRun,
} from "../lib/run";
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
	type ModelList,
	type RepositoryDefaults,
	type SandboxPlace,
	type SessionMode,
	type SessionSummary,
	type UsageNumbers,
} from "@contract";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { hasReason } from "../api/client";
import { isLimitRefusal, MACHINE_REFUSALS } from "../api/errors";
import { HARNESS_NAMES } from "../lib/acp";
import { clockTime, count, localTime, sandboxTime } from "../lib/format";
import { modelsNote } from "../lib/models";
import { safeStorage, type StartKind } from "../lib/workspace";
import { OPEN_MODES, launchModes } from "../lib/modes";
import { itemOf, lastRepository, repositoryName } from "../lib/repositories";
import { linkProps, navigate } from "../lib/router";
import { submissionOf, type Submission } from "../lib/submission";
import { perHour, sizeName, sizeSpec, startingSize } from "../lib/sizes";
import { useMachines } from "../state/machines";
import { useConnectionInputs, useDefaultReads } from "../state/connections";
import { useRunAccount } from "../state/run";
import { useApp, useAuth } from "../state/app";
import { takeLaunchDraft, useGithub } from "../state/github";
import { handOver } from "../state/handover";
import { allowanceState, useAccount, useAllowance, useNow } from "../state/hooks";
import { ArrowUpIcon, CheckIcon, CloudIcon, MachineIcon, PlusIcon, RepoIcon, SlidersIcon, WarnIcon } from "./Icons";
import { modeMenu } from "./Modes";
import { capabilitiesOf, subtaskHarnessProblem } from "../../../server/src/sandbox/harnesses.js";
import { machineUnusable, onPullRequest } from "./PlaceChoice";
import { repositoryMenu, useBranches, useRepositorySearch, type PickedRepository } from "./RepositoryMenu";
import { PublishUnaskedCheck } from "./PullRequest";
import { SecretsField } from "./Secrets";
import { SetupField, useSetupDraft } from "./SetupCommand";
import { HarnessStatus } from "./HarnessStatus";
import { KeyHints, Kbd } from "./ui/Kbd";
import { Menu, MenuList, PickerPanel, type MenuGroup, type MenuItem, type MenuSpec } from "./ui/Menu";
import { Popover } from "./ui/Popover";
import { AgentLogo } from "./ui/Pill";
import { RepoTile } from "./RepoTile";
import { offeredGroups } from "./ModelPicker";
import { AgentPill, EffortButton, OptionsButton, WherePill, effortGroup } from "./TrayControls";
import { SplitButton } from "./ui/Button";
import { Tooltip } from "./ui/Tooltip";
import { useSurface } from "./ui/useMediaQuery";
import { machineLabel } from "../lib/machines";

import { ITEM_MODE_WORDS, orchestrateProblem } from "../lib/feature";
import { GaveWayLine } from "./GaveWayLine";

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
	return {
		options: match?.options,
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
	/** A work item's run lines fold into one quiet line under the field, with the full lines a "Details" away. */
	compact?: boolean;
}

export function StartComposer({
	sessions,
	repositoryId,
	autoFocus = false,
	kind: kindChoice = "agent",
	items,
	hostedNotice = false,
	compact = false,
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
	// The model chosen, canonical (`provider/model`): decideRun says which agent runs it and what pays.
	const [modelChoice, setModel] = useState(
		canonicalModelId(draft?.model, isHarnessId(draft?.harness) ? draft.harness : undefined) ?? "",
	);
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
	const [publishUnasked, setPublishUnasked] = useState(false);
	const [open, setOpen] = useState<Picker | null>(null);
	// The agent ←→ reached is forgotten when the menu shuts: it opens again on the row, not on an agent.
	useEffect(() => {
		if (open !== "agent") setAgentFocus(null);
	}, [open]);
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

	const machinesInfo = info?.machines ?? null;
	const machines = useMachines(machinesInfo !== null);
	const now = useNow(30_000);
	const mine = machinesInfo === null ? [] : (machines.list ?? []);
	const why = (machine: MachineSummary) =>
		machineUnusable(machine, machinesInfo?.minRunnerVersion ?? "", item ? "item" : "agent");
	const machinesReading = machinesInfo !== null && machines.list === null && machines.error === null;
	const connectionRead = useConnectionInputs();
	// Until what the run is decided from is known, nothing is sent.
	// The machines are not needed where Hosted is chosen.
	const defaultReads = useDefaultReads(connectionRead, machinesInfo !== null ? machines : null, {
		connections: true,
		machines: placeChoice !== null,
	});
	// The account as decideRun reads it: the agent, model, payer and place below are all its answer.
	const runAccount = useRunAccount(
		machinesInfo === null ? [] : (machines.list ?? (machines.error || placeChoice === null ? [] : null)),
		connectionRead,
	);
	const launchPlace: SandboxPlace | undefined =
		placeChoice === undefined
			? undefined
			: placeChoice === null
				? { kind: "hosted" }
				: { kind: "machine", machineId: placeChoice };
	const partProblem = harnessChoice && subtaskHarnessProblem(harnessChoice);
	const itemRole = info?.items?.orchestrate && !partProblem && itemMode === "orchestrate" ? "part" : "builder";
	const role: RunRole = item ? itemRole : "session";
	const layers = { account: account.settings?.defaults, repository: saved.defaults, sizes: info?.hostedSizes };
	const decide = (choice: RunSettings, ask: RunAsk, as: RunRole = role) =>
		runAccount ? shownRun(runAccount, runContext({ ...layers, item: choice }), as, ask) : null;
	// A session starts where it is launched, else where its repository or you last started one, else where decideRun
	// runs it.
	const sessionStart = launchPlace ?? saved.defaults?.startPlace ?? account.settings?.defaults.startPlace;
	const freeRun = !item && !sessionStart ? decide({ harness: harnessChoice }, {}) : null;
	const startPlace = !item
		? resolveStartPlace({
				launch: launchPlace,
				repository: saved.defaults?.startPlace,
				account: account.settings?.defaults.startPlace,
				connected: typeof freeRun?.place === "object" ? freeRun.place : undefined,
				machines: machinesReading ? null : mine,
			})
		: null;
	const ask: RunAsk = startPlace
		? { place: startPlace.machine ? { machine: startPlace.machine.machineId } : "hosted" }
		: {};
	const chosenLayer: RunSettings = {
		...(item && placeChoice !== undefined && { place: placeChoice === null ? "hosted" : { machine: placeChoice } }),
		harness: harnessChoice,
		...(item && sizeChoice && { hostedSize: sizeChoice }),
		model: modelChoice || null,
	};
	const baseRun = decide(chosenLayer, ask);
	// An effort belongs to the model it was picked with: one the model here does not take is not sent.
	const efforts = runAccount && baseRun ? runEfforts(runAccount, baseRun) : [];
	const usedEffort = efforts.includes(effortChoice) ? effortChoice : "";
	const run = usedEffort && usedEffort !== "default" ? decide({ ...chosenLayer, effort: usedEffort }, ask) : baseRun;
	const effort = usedEffort || (run?.effort && efforts.includes(run.effort) ? run.effort : "");
	const harness: HarnessId = run?.agent ?? harnessChoice ?? DEFAULT_AGENT;
	const context = runContext({ ...layers, item: chosenLayer });
	// Model first: the models decideRun runs here as a choice, each with its agent and payer; the agent after it.
	const offered = runAccount ? offeredModels(runAccount, context, role, ask) : null;
	const automatic = decide({ ...chosenLayer, harness: null }, ask);
	const agentRefusal = (id: HarnessId) => decide({ ...chosenLayer, harness: id }, ask)?.refused ?? null;
	const planning = item && itemRole === "part" ? decide(chosenLayer, {}, "planner") : null;

	const destination = item && run ? checkRunPlace(run, mine) : undefined;
	// An item's machine is the one it is decided for: one that cannot take it now is still where it goes, and it waits
	// there, as the server's check of the place says (`destination.wait`).
	const itemMachineId = destination?.place.kind === "machine" ? destination.place.machineId : null;
	const chosenMachine = startPlace
		? startPlace.machine
		: (mine.find(machine => machine.machineId === itemMachineId) ?? null);
	const placeProblem = startPlace
		? startPlace.notes.join(" ") || null
		: (destination?.wait ?? (chosenMachine && why(chosenMachine)) ?? null);
	// The place's one profile: the machine's, or Hosted's.
	const placeProfile = (chosenMachine ? chosenMachine.profile : info?.profile) ?? null;
	const hostedKeys = info?.profile.available === true && info.profile.platformKeys === true;
	const other = capabilitiesOf(harness).models === "account" ? null : HARNESS_NAMES[harness];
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
	const catalogs = {
		codex: useCatalog(chosenMachine, "codex"),
		claude: useCatalog(chosenMachine, "claude"),
		opencode: useCatalog(chosenMachine, "opencode"),
	};
	const machineAgent = machineHarness(harness)?.id;
	const catalog = machineAgent ? catalogs[machineAgent].options : undefined;
	// The agent's own list where it runs: its names for its models, and why the account's list is short. The web's
	// account lists whole `ModelList`s (`runAccountFrom`).
	const list = runAccount && run ? (runnable(runAccount.models(run.place)[run.agent]) as ModelList | null) : null;

	// Whether a sandbox can be made at the place now (for another agent on Hosted: one plans and keys reach).
	const chosenProfile = placeProfile?.available && (chosenMachine || !other || hostedKeys) ? placeProfile : null;
	// Plan first was chosen, and the agent chosen cannot build its parts: the item is filed as Quick, and says so.
	const quickNote =
		item && partProblem && info?.items?.orchestrate && itemMode === "orchestrate"
			? `${partProblem} This one is filed as Quick.`
			: null;
	const refused = run?.refused ?? null;
	const launch = launchModes(harness, chosenProfile);
	const fixedModes = machineHarness(harness)?.fixedModes;
	const catalogModes = chosenMachine && catalog?.modes.length ? catalog.modes : null;
	const reportedModes = fixedModes && chosenProfile ? [...fixedModes] : catalogModes;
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

	const defaultsErrors = [
		chosen && saved.error
			? `The defaults saved for ${repositoryName(chosen.repository)} could not be read: ${saved.error}`
			: null,
		account.settings === null && account.error ? `Your account's defaults could not be read: ${account.error}` : null,
	].filter(line => line !== null);

	const accountReading = account.reading && account.settings === null;
	// Wait for the selected repository and its inherited place before filing.
	const reading =
		// The run is decided from what the account connected and the machines it has: wait for the first read of both.
		runAccount === null ||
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
				(!!machineAgent && catalogs[machineAgent].reading) ||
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
		!item && !reading && defaultReads.problem === null && chosenProfile !== null && !repoInvalid && busy === null;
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
		if (!canCreate || chosenProfile === null || tooLong) return;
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
				mode: mode?.id,
				model: run?.model ?? undefined,
				repoUrl: repo.kind === "address" && repo.url !== "" ? repo.url : undefined,
				repository,
				setupCommand: repository ? setup.toSave : undefined,
				...(publishUnasked && chosen?.repository.canPush ? { publishUnasked: true } : {}),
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
			// The model canonical and the agent only where overridden: the server decides the rest as the run line shows.
			...(harnessChoice && { harness: harnessChoice }),
			...(modelChoice && { model: modelChoice }),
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
				model: modelChoice,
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
	/** Whether the place has a sandbox the agent chosen can use: hosted, for another agent, where plans and keys reach. */
	const hasAvailableProfile = chosenProfile !== null;
	// Amber only where something needs doing now.
	const sandboxWarn = defaultsErrors.length > 0 || !hasAvailableProfile;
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
	const hostedWords = hostedSizeShown ? sizeName(hostedSizeShown) : "Uses your daily hosted time";
	const sandboxFooter = (
		<a className="ui-menu-action start-security-link" {...linkProps({ name: "docs", slug: "security" })}>
			How sandboxes are isolated →
		</a>
	);
	/** Hosted's sizes, where there is more than one to choose. */
	const sizeMenu: MenuSpec | undefined =
		!item && sizeGroup
			? { label: "Hosted: size", width: 330, hints: false, groups: [sizeGroup], footer: sandboxFooter }
			: undefined;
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
								submenu: sizeMenu,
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
								description: unusable ?? machineState(machine),
								title: unusable ?? undefined,
								trailing: (
									<span className={`ui-dot ui-dot-${machine.status === "online" ? "ok" : "off"}`} aria-hidden="true" />
								),
								disabled: unusable !== null,
								tone: unusable === null && machine.status !== "online" ? ("warn" as const) : undefined,
								checked: isChosen,
								onSelect: () => setPlace(machine.machineId),
							};
						}),
					},
				]
			: sizeGroup && !item
				? [sizeGroup]
				: [];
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
		// What commands do at the chosen place, said once: the profile's own line (`SandboxProfile.summary`).
		footer: placeProfile ? (
			<p className="ui-menu-note" data-note="sandbox">
				{placeProfile.summary}{" "}
				<a className="link" {...linkProps({ name: "docs", slug: "security" })}>
					How sandboxes are isolated
				</a>
			</p>
		) : undefined,
	};
	let placeName = "Hosted";
	if (chosenMachine) placeName = machineLabel(chosenMachine);
	else if (destination?.wait) placeName = run?.place === "any-machine" ? "Any of my machines" : "Saved machine";

	const whereWarn = placeProblem !== null || chosenMachine?.status === "offline" || (!item && sandboxWarn);

	const machineEntry = chosenMachine?.harnesses?.find(entry => entry.id === harness) ?? null;
	// Every agent, in decideRun's order: one it refuses here for this model says why.
	const agentButtons = AGENT_ORDER.map(id => ({ id, reason: id === harness ? null : agentRefusal(id) }));
	const chooseAgent = (id: HarnessId) => {
		if (id !== harness) setHarness(id);
	};
	// The agent follows from the model (decideRun), so choosing one is the exception: one row below the models, shut,
	// open by itself only when the agent in use is one the person chose or the run is refused. The row is a row of the
	// menu: ↑↓ reach it, ↵ opens and closes it, and while it is open ←→ move over the agents and ↵ takes one.
	const agentOpen = agentOpenChoice ?? (harnessChoice !== null || refused !== null);
	const toggleAgents = () => {
		setAgentFocus(null);
		setAgentOpen(!agentOpen);
	};
	const takeAgent = (index: number) => {
		const button = agentButtons[index];
		setAgentFocus(null);
		if (button && !button.reason) chooseAgent(button.id);
	};
	const payer = payerWords(run?.payer);
	const agentWhere = [payer && `Paid with ${payer}`, chosenMachine ? `on ${machineLabel(chosenMachine)}` : "hosted"]
		.filter(Boolean)
		.join(" · ");
	const agentButtonId = (id: HarnessId) => `${ids.agents}-${id}`;
	const agentLabel = harnessChoice === null ? automaticWords(automatic?.agent ?? null) : HARNESS_NAMES[harness];
	const agentRows: MenuItem[] = [
		{
			id: "agent-row",
			label: (
				<>
					Agent: <strong>{agentLabel}</strong>
				</>
			),
			textValue: `Agent: ${agentLabel}`,
			description: run ? agentWhere : "checking…",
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
						<Tooltip key={id} content={reason ? `${HARNESS_NAMES[id]}: ${reason}` : HARNESS_NAMES[id]}>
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
		</div>
	);
	// With no model named, the agent's own default runs: named as its list names it.
	const agentModel = run ? runModelName({ model: run.model ?? list?.defaultModel ?? null }, list) : "default model";
	const catalogErrors = MACHINE_HARNESS_IDS.some(id => catalogs[id].error);
	const gaveWay = run && gaveWayWords(run);
	const notes = [refused, quickNote, gaveWay].filter(note => note !== null);
	// The model decideRun runs with none chosen here, as the first row says it.
	const byDefault = decide({ ...chosenLayer, model: null }, ask);
	// Nothing to say above the models: no header, so no empty band.
	const agentHeader =
		catalogErrors || notes.length ? (
			<>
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
				{notes.map(note => (
					<p key={note} className="tone-warn" role="status">
						{note}
					</p>
				))}
				{refused ? (
					<p className="picker-connect" role="note">
						<a className="link" {...linkProps({ name: "connections" })}>
							Open Connections
						</a>
					</p>
				) : null}
			</>
		) : undefined;
	const agentSpec: MenuSpec = {
		label: "Model and agent",
		width: 360,
		maxHeight: 540,
		filter: (offered?.length ?? 0) > 7 ? { placeholder: "Filter models…" } : undefined,
		header: agentHeader,
		owns: agentOpen ? ids.agents : undefined,
		groups: [
			...offeredGroups({
				offered,
				chosen: modelChoice,
				onChoose: setModel,
				inherit: {
					label: "Default model",
					description: byDefault
						? [runModelName(byDefault), HARNESS_NAMES[byDefault.agent], payerWords(byDefault.payer)]
								.filter(Boolean)
								.join(" · ")
						: "checking…",
				},
			}),
			{ id: "agent", items: agentRows },
		],
		empty: offered === null ? "Reading the models…" : "No model runs here with what you connected.",
		footer: (
			<>
				{agentSwitch}
				{item && other ? (
					<p className="ui-menu-note">
						{subtaskHarnessProblem(harness) ?? `Windlass plans the work. ${other} can build approved parts.`}
						{capabilitiesOf(harness).checks === "platform"
							? " The platform runs this repository's saved checks when it ends a turn."
							: ""}
					</p>
				) : null}
				{other && chosenMachine ? <p className="ui-menu-note">{onPullRequest(harness)}</p> : null}
				{!other && list && list.source !== "account" && modelsNote(list) ? (
					<p className="ui-menu-note">{modelsNote(list)}</p>
				) : null}
				{other && chosenMachine && machineEntry && machineEntry.signIn !== "token" ? (
					<details className="agent-commands">
						<summary>{machineEntry.paysWith ? "What pays" : "Sign-in command"}</summary>
						<HarnessStatus harness={machineEntry} />
					</details>
				) : null}
			</>
		),
	};
	const effortSpec: MenuSpec | null =
		efforts.length > 0
			? { label: "Effort", width: 220, groups: [effortGroup(efforts, effort, agentModel, setEffort)], hints: false }
			: null;
	const agentValue = `${HARNESS_NAMES[harness]} · ${agentModel}`;
	const agentWarn = refused !== null || quickNote !== null;
	const agentChanged = modelChoice !== "" || harnessChoice !== null;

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
	// Who pays, for the compact fold's one line: the full run line says it as RunLine does.
	const foldPayer = run ? payerWords(run.payer) : null;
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
					disabled={busy !== null}
				/>
			) : null}
			{chosen.repository.canPush ? (
				<PublishUnaskedCheck checked={publishUnasked} disabled={busy !== null} onChange={setPublishUnasked} />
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
								shown={other && !run?.model ? "default model" : agentModel}
								dot={agentWarn ? "warn" : agentChanged ? "changed" : null}
								dotLabel={
									refused ? "this can't run as chosen: see its menu" : agentWarn ? "it is filed as Quick" : undefined
								}
								changed={agentChanged}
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
									data-value={placeName}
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
			{item && run && compact && !defaultsProblem ? (
				<details className="start-run start-run-fold">
					<summary className="start-run-summary">
						<span>
							{itemRole === "part" ? "Parts on " : "On "}
							{runWords(run, machinesReading ? null : mine)}
						</span>
						{foldPayer ? <span>{foldPayer}</span> : null}
						{planning ? <span>plans with {HARNESS_NAMES[planning.agent]}</span> : null}
						{destination?.wait ? <span className="tone-warn">waits for a place</span> : null}
						<span className="start-run-more">Details</span>
					</summary>
					<RunLine
						run={run}
						machines={machinesReading ? null : mine}
						lead={itemRole === "part" ? "Parts run on" : "Runs on"}
						onChange={() => setOpen("agent")}
						changeLabel="Change for this item"
					/>
					{planning && !planning.refused && (
						<p className="field-note">{planningLine(planning.agent, runModelName(planning))}</p>
					)}
					{destination?.wait ? (
						<p className="field-note tone-warn">
							{destination.wait} The item waits and asks before it runs anywhere else.
						</p>
					) : null}
				</details>
			) : item && run ? (
				<div className="start-run">
					{defaultsProblem ? (
						<DefaultsProblem problem={defaultsProblem} retry={retry} />
					) : (
						<>
							<RunLine
								run={run}
								machines={machinesReading ? null : mine}
								lead={itemRole === "part" ? "Parts run on" : "Runs on"}
								onChange={() => setOpen("agent")}
								changeLabel="Change for this item"
							/>
							{planning && !planning.refused && (
								<p className="field-note">{planningLine(planning.agent, runModelName(planning))}</p>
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
			{refused ? (
				<p className="field-note tone-warn start-line-note" role="status">
					{refused}
				</p>
			) : null}
			{run ? <GaveWayLine run={run} className="field-note tone-warn start-line-note" /> : null}
			{/* Outside the compact fold too: a warning is announced and seen without opening anything. */}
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
