import { canonicalModelId, machineHarness } from "../../../server/src/sandbox/harnesses.js";
import { checkRunPlace } from "../../../server/src/factory/default-place";
import { runnable } from "../../../server/src/factory/agent-models.js";
import {
	AGENT_ORDER,
	agentChoices,
	automaticRun,
	chosenEfforts,
	chosenRun,
	defaultModelRun,
	offeredAt,
	offeredElsewhere,
	placeChoices,
	runOptions,
	unpaidAt,
	type AgentChoiceRun,
	type PlaceChoiceRun,
	type RunAsk,
	type RunRole,
	type RunSettings,
} from "../../../server/src/factory/decide-run";
import {
	payerWords,
	placeName as runPlaceName,
	refusedForModel,
	planningLine,
	runContext,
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
	type DefaultPlace,
	type ItemMode,
	type ItemSummary,
	type HarnessId,
	type MachineSummary,
	type ModelList,
	type RepositoryDefaults,
	type SessionMode,
	type SessionSummary,
	type UsageNumbers,
} from "@contract";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { hasReason } from "../api/client";
import { isLimitRefusal, MACHINE_REFUSALS } from "../api/errors";
import { HARNESS_NAMES } from "../lib/acp";
import { clockTime, count, localTime, sandboxTime } from "../lib/format";
import { modelsNote, modelWords } from "../lib/models";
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
import { allowanceState, useAccount, useAllowance, useCatalogReads, useNow } from "../state/hooks";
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
import { RepoTile } from "./RepoTile";
import { AgentModelMenu, type AgentChoice } from "./AgentModelMenu";
import { offeredGroups, unpaidGroup } from "./ModelPicker";
import { agentNote, placeNote } from "../lib/choices";
import { AgentPill, EffortButton, OptionsButton, WherePill, effortGroup } from "./TrayControls";
import { SplitButton } from "./ui/Button";
import { Tooltip } from "./ui/Tooltip";
import { useSurface } from "./ui/useMediaQuery";
import { machineLabel } from "../lib/machines";

import { ITEM_MODE_WORDS, orchestrateProblem } from "../lib/feature";
import { RefusalNote } from "./RefusalNote";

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

/** A place as the tray's place choice holds it: a machine's id, or null for Hosted ("any-machine" is no one place). */
const machineIdOf = (place: DefaultPlace) => (typeof place === "object" ? place.machine : null);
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
	const [modeChoice, setMode] = useState<string | null>(draft?.mode ?? null);
	const [sizeChoice, setSizeChoice] = useState<HostedSize | null>(null);
	const [publishUnasked, setPublishUnasked] = useState(false);
	const [open, setOpen] = useState<Picker | null>(null);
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
	const runMachines =
		machinesInfo === null ? [] : (machines.list ?? (machines.error || placeChoice === null ? [] : null));
	// One read of the machines' catalogs: decideRun's account and the chosen agent's models and modes below.
	const catalogReads = useCatalogReads(runMachines);
	const runAccount = useRunAccount(runMachines, connectionRead, catalogReads.catalogs);
	const partProblem = harnessChoice && subtaskHarnessProblem(harnessChoice);
	const itemRole = info?.items?.orchestrate && !partProblem && itemMode === "orchestrate" ? "part" : "builder";
	const role: RunRole = item ? itemRole : "session";
	const layers = { account: account.settings?.defaults, repository: saved.defaults, sizes: info?.hostedSizes };
	const decide = (choice: RunSettings, ask: RunAsk, as: RunRole = role) =>
		runAccount ? shownRun(runAccount, runContext({ ...layers, item: choice }), as, ask) : null;
	const chosenLayer: RunSettings = {
		...(placeChoice !== undefined && { place: placeChoice === null ? "hosted" : { machine: placeChoice } }),
		harness: harnessChoice,
		...(item && sizeChoice && { hostedSize: sizeChoice }),
		model: modelChoice || null,
	};
	const context = runContext({ ...layers, item: chosenLayer });
	// Every run the tray shows comes from one `runOptions`, which decides each place × agent × model at most once.
	const unplaced = runAccount ? runOptions(runAccount, context, role) : null;
	// A session runs where decideRun puts it, as the server decides it (`makeSession`): saved "any of my machines" with
	// none online runs on Hosted where the saved fallback offers it. Its agents and models are those of that place.
	const free = !item && unplaced ? chosenRun(unplaced) : null;
	const sessionPlace =
		!free || free.refused
			? undefined
			: free.place !== "any-machine"
				? free.place
				: free.fallback === "hosted"
					? "hosted"
					: undefined;
	const ask: RunAsk = sessionPlace ? { place: sessionPlace } : {};
	const options = runAccount && sessionPlace ? runOptions(runAccount, context, role, ask) : unplaced;
	const baseRun = options && chosenRun(options);
	// An effort belongs to the model it was picked with: one the model here does not take is not sent.
	const efforts = options ? chosenEfforts(options) : [];
	const usedEffort = efforts.includes(effortChoice) ? effortChoice : "";
	const run = usedEffort && usedEffort !== "default" ? decide({ ...chosenLayer, effort: usedEffort }, ask) : baseRun;
	const effort = usedEffort || (run?.effort && efforts.includes(run.effort) ? run.effort : "");
	// The agent decideRun runs, else the one chosen: none until the run is known (the account is read).
	const harness: HarnessId | null = run?.agent ?? harnessChoice ?? null;
	// Model first: the models decideRun runs here as a choice, each with its agent and payer; the agent after it.
	const offered = options ? offeredAt(options) : null;
	const automatic = options && automaticRun(options);
	const planning = item && itemRole === "part" ? decide(chosenLayer, {}, "planner") : null;

	const destination = item && run ? checkRunPlace(run, mine) : undefined;
	// An item's machine is the one it is decided for: one that cannot take it now is still where it goes, and it waits
	// there, as the server's check of the place says (`destination.wait`).
	const itemMachineId = destination?.place.kind === "machine" ? destination.place.machineId : null;
	const sessionMachineId = !item && run && typeof run.place === "object" ? run.place.machine : null;
	const chosenMachine = mine.find(machine => machine.machineId === (itemMachineId ?? sessionMachineId)) ?? null;
	const placeProblem =
		!item && run?.place === "any-machine"
			? "None of your machines is online. Choose a place for this agent."
			: (destination?.wait ?? (chosenMachine && why(chosenMachine)) ?? null);
	// The place's one profile: the machine's, or Hosted's.
	const placeProfile = (chosenMachine ? chosenMachine.profile : info?.profile) ?? null;
	const hostedKeys = info?.profile.available === true && info.profile.platformKeys === true;
	// An agent other than the one on the account's models (Windlass), and its name.
	const otherAgent = harness && capabilitiesOf(harness).models !== "account" ? harness : null;
	const other = otherAgent && HARNESS_NAMES[otherAgent];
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
		codex: catalogReads.read(chosenMachine, "codex"),
		claude: catalogReads.read(chosenMachine, "claude"),
		opencode: catalogReads.read(chosenMachine, "opencode"),
	};
	const machineAgent = harness ? machineHarness(harness)?.id : undefined;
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
	const launch = harness ? launchModes(harness, chosenProfile) : null;
	const fixedModes = harness ? machineHarness(harness)?.fixedModes : undefined;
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
				(!!sessionMachineId && machinesReading));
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
				// The run shown, named: decideRun's answer over your defaults, as the server's own decision gives it. With no
				// machine online for a saved "any machine", no place is named and the server says why.
				...(chosenMachine
					? { place: { kind: "machine" as const, machineId: chosenMachine.machineId } }
					: run?.place === "hosted" && { place: { kind: "hosted" as const } }),
				...(harness && { harness }),
				mode: mode?.id,
				model: run?.model ?? undefined,
				...(effort && { effort }),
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
				await client.session(auth, sessionId).prompt({ text: task, idempotencyKey });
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
	// Each place judged with the choice as it stands, only while the menu is open, since each costs decisions: one that
	// can't run it says the one change taking it makes, and makes it; one no single change makes run is disabled.
	const places = options && open === "where" ? placeChoices(options) : [];
	const placeAt = (machineId: string | null) => places.find(one => machineIdOf(one.place) === machineId) ?? null;
	const takePlace = (machineId: string | null, choice: PlaceChoiceRun | null) => {
		setPlace(machineId);
		const fix = choice?.refused ? choice.fix : null;
		if (!fix) return;
		if (fix.model === null) {
			setModel("");
			setEffort("");
		}
		if (fix.agent !== undefined) setHarness(fix.agent);
	};
	const placeRow = (choice: PlaceChoiceRun | null) => {
		if (!choice?.refused) return null;
		const note = placeNote(choice);
		return note ? { note, blocked: null } : { note: null, blocked: choice.refused };
	};
	const hostedChoice = placeAt(null);
	const hostedRow = placeRow(hostedChoice);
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
								description:
									hostedRow?.blocked ?? (hostedRow?.note ? `${hostedWords} · ${hostedRow.note}` : hostedWords),
								title: hostedRow?.blocked ?? undefined,
								disabled: hostedRow?.blocked != null,
								checked: chosenMachine === null,
								onSelect: () => takePlace(null, hostedChoice),
								submenu: sizeMenu,
							},
						],
					},
					{
						id: "machines",
						label: "My machines",
						note: "free",
						items: mine.map(machine => {
							const choice = placeAt(machine.machineId);
							// The runner's own reasons come first: no change of agent or model fixes those.
							const unusable = why(machine) ?? placeRow(choice)?.blocked ?? null;
							const note = unusable === null ? (placeRow(choice)?.note ?? null) : null;
							const isChosen = chosenMachine?.machineId === machine.machineId;
							return {
								id: machine.machineId,
								label: machineLabel(machine),
								icon: <MachineIcon size={15} />,
								description: unusable ?? (note ? `${machineState(machine)} · ${note}` : machineState(machine)),
								title: unusable ?? undefined,
								trailing: (
									<span className={`ui-dot ui-dot-${machine.status === "online" ? "ok" : "off"}`} aria-hidden="true" />
								),
								disabled: unusable !== null,
								tone: unusable === null && machine.status !== "online" ? ("warn" as const) : undefined,
								checked: isChosen,
								onSelect: () => takePlace(machine.machineId, choice),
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
	// Every agent, in decideRun's order: Auto's pick, the one chosen, and one it refuses here for this model with why.
	// One refused here but run by one more change (its own default model, another place) stays open, saying that change.
	const choices: AgentChoiceRun[] = options
		? agentChoices(options)
		: AGENT_ORDER.map(agent => ({ agent, refused: null, onDefault: false, elsewhere: null }));
	const agents: AgentChoice[] = choices.map(choice => {
		const { agent, refused } = choice;
		if (agent === harnessChoice) return { id: agent, state: "chosen" as const };
		const note = agentNote(choice, runMachines);
		if (refused && note) return { id: agent, state: "available" as const, note };
		if (refused) return { id: agent, state: "refused" as const, reason: refused };
		const pick = automatic && !automatic.refused && automatic.agent === agent;
		return { id: agent, state: pick ? ("auto-pick" as const) : ("available" as const) };
	});
	// Models offered only at another place, where one is fixed: picking one moves the run there with it. Decided only
	// while the menu is open, since each costs a decision per model at every other place.
	const elsewhere = options && open === "agent" ? offeredElsewhere(options) : [];
	const elsewhereGroup: MenuGroup | null =
		elsewhere.length > 0
			? {
					id: "elsewhere",
					label: elsewhere.every(one => one.places[0]?.place === "hosted")
						? "Only on Hosted"
						: options?.fixed === "hosted"
							? "Only on your machines"
							: "Only at another place",
					items: elsewhere.flatMap(({ model, places }) => {
						const first = places[0];
						if (!first) return [];
						const where = runPlaceName(first.place, runMachines);
						const more = places.length > 1 ? `first of ${places.length} places` : null;
						return [
							{
								id: `elsewhere:${model}`,
								value: `elsewhere:${model}`,
								label: modelWords(model),
								description: [`runs on ${where}`, HARNESS_NAMES[first.run.agent], more].filter(Boolean).join(" · "),
								textValue: `${modelWords(model)} ${model} ${where}`,
								icon: first.place === "hosted" ? <CloudIcon size={15} /> : <MachineIcon size={15} />,
								onSelect: () => {
									setModel(model);
									setPlace(
										first.place === "hosted" ? null : first.place === "any-machine" ? undefined : first.place.machine,
									);
								},
							},
						];
					}),
				}
			: null;
	// Models nothing pays for as things stand, listed disabled with why; decided only while the menu is open.
	const unpaidModels = options && open === "agent" ? unpaidAt(options) : [];
	const unpaid = unpaidGroup(unpaidModels, modelChoice);
	// With no model named, the agent's own default runs: named as its list names it.
	const agentModel = run ? runModelName({ model: run.model ?? list?.defaultModel ?? null }, list) : "default model";
	const catalogErrors = MACHINE_HARNESS_IDS.some(id => catalogs[id].error);
	const notes = [refused, quickNote].filter(note => note !== null);
	// The model decideRun runs with none chosen here, as the first row says it.
	const byDefault = options && defaultModelRun(options);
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
				{refused && run && !refusedForModel(run) ? (
					<p className="picker-connect" role="note">
						<a className="link" {...linkProps({ name: "connections" })}>
							Open Connections
						</a>
					</p>
				) : null}
			</>
		) : undefined;
	// Picking a model keeps the menu open, so the agent can be picked after it; picking an agent closes it.
	const modelGroups = [
		...offeredGroups({
			offered,
			chosen: modelChoice,
			onChoose: setModel,
			unpaid: unpaidModels,
			inherit: {
				label: "Default model",
				description: byDefault
					? [runModelName(byDefault), HARNESS_NAMES[byDefault.agent], payerWords(byDefault.payer)]
							.filter(Boolean)
							.join(" · ")
					: "checking…",
			},
		}),
		...(elsewhereGroup ? [elsewhereGroup] : []),
		...(unpaid ? [unpaid] : []),
	].map(group => ({ ...group, items: group.items.map(row => ({ ...row, keepOpen: true })) }));
	const agentMenu = {
		agents,
		auto: harnessChoice === null,
		onAgent: (id: HarnessId | null) => {
			setHarness(id);
			// Taking an agent applies the change its note names in the same step.
			const choice = id ? choices.find(one => one.agent === id) : null;
			if (choice?.refused) {
				const { onDefault, elsewhere } = choice;
				if (elsewhere) setPlace(machineIdOf(elsewhere.place));
				if (onDefault || elsewhere?.onDefault) {
					setModel("");
					setEffort("");
				}
			}
			setOpen(null);
		},
		groups: modelGroups,
		notes: agentHeader,
		empty: offered === null ? "Reading the models…" : "No model runs here with what you connected.",
		footer: (
			<>
				{item && otherAgent ? (
					<p className="ui-menu-note">
						{subtaskHarnessProblem(otherAgent) ?? `Windlass plans the work. ${other} can build approved parts.`}
						{capabilitiesOf(otherAgent).checks === "platform"
							? " The platform runs this repository's saved checks when it ends a turn."
							: ""}
					</p>
				) : null}
				{otherAgent && chosenMachine ? <p className="ui-menu-note">{onPullRequest(otherAgent)}</p> : null}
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
	const agentValue = harness ? `${HARNESS_NAMES[harness]} · ${agentModel}` : agentModel;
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
					<AgentModelMenu
						{...agentMenu}
						open={open === "agent"}
						onOpenChange={openOnly("agent")}
						surface={phone ? undefined : "popover"}
						trigger={props => (
							<AgentPill
								trigger={props}
								harness={harness ?? ""}
								name={harness ? HARNESS_NAMES[harness] : ""}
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
						lead={itemRole === "part" ? "Subtasks run on" : "Runs on"}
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
								lead={itemRole === "part" ? "Subtasks run on" : "Runs on"}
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
			{run ? (
				<RefusalNote run={run} className="field-note tone-warn start-line-note" onPickModel={() => setOpen("agent")} />
			) : null}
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
