// @vitest-environment jsdom
/**
 * The start composer against the mock: what pressing Enter sends, what each picker changes, what it
 * starts on, and what it keeps across the visit to GitHub.
 */
import {
	promptTitle,
	type AuthResult,
	type CreateItemInput,
	type CreateSessionInput,
	type HarnessOptions,
	type MachineSummary,
	type PromptInput,
} from "@contract";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { PlatformError, type SessionApi, type UserApi } from "../api/client";
import { createMockClient, type MockClient, type MockOptions } from "../api/mock";
import { modelWords } from "../lib/models";
import { withChatgpt } from "../test/connected";
import { saveAuth } from "../lib/authStore";
import { PROVIDERS_CHANGED, useSessions } from "../state/hooks";
import { StartComposer } from "./StartComposer";
import { AppProvider } from "../state/app";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The composer as the Factory has it on "Agent", over the user's live sessions. */
function Composer() {
	const { sessions } = useSessions();
	return createElement(StartComposer, { sessions, autoFocus: true });
}

const ada: AuthResult = {
	token: "mock:user:u_ada:ada@example.com",
	profile: { uid: "u_ada", email: "ada@example.com", demo: false },
};
const demo: AuthResult = { token: "mock:demo:demo_1:", profile: { uid: "demo_1", email: null, demo: true } };

let host: HTMLElement;
let root: Root | null;
let client: MockClient;
/** What was sent: each agent created, and each prompt, in order. */
let created: CreateSessionInput[];
let prompted: PromptInput[];
/** The catalog the machines' runners report (`reporting`), served for its digest; null: the mock's own. */
let reported: HarnessOptions | null;
const REPORTED_DIGEST = "a".repeat(64);

beforeEach(() => {
	reported = null;
	host = document.createElement("div");
	document.body.append(host);
	root = null;
	created = [];
	prompted = [];
	history.replaceState(null, "", "/");
	sessionStorage.clear();
});

afterEach(() => {
	vi.useRealTimers();
	if (root) act(() => root?.unmount());
	host.remove();
	client?.dispose();
	saveAuth("mock", null);
});

/** Lets the mock answer, in steps: what one answer renders can ask the next. */
async function settle(steps = 12): Promise<void> {
	for (let step = 0; step < steps; step++)
		await act(async () => void (await new Promise(resolve => setTimeout(resolve, 2))));
}

/**
 * A mock whose user calls are recorded; `machines` changes the machines the user is told of. With
 * `machines`, the mock also launches Claude Code on a model those machines report, as the server does
 * once runners report their models: it leaves the model out of what it hands on.
 */
function mock(
	machines?: (list: MachineSummary[]) => MachineSummary[],
	chatgpt = true,
	options: MockOptions = {},
): MockClient {
	const plain = createMockClient({ pace: 0, origin: "http://localhost:5173", ...options });
	const made = chatgpt ? withChatgpt(plain) : plain;
	const user = made.user.bind(made);
	const session = made.session.bind(made);
	(made as { user: (auth: AuthResult) => UserApi }).user = who => {
		const api = user(who);
		return {
			...api,
			createSession: (input: CreateSessionInput) => (
				created.push(input),
				api.createSession(machines && input.harness === "claude" ? { ...input, model: undefined } : input)
			),
			...(machines
				? {
						machineCatalog: async (input: Parameters<UserApi["machineCatalog"]>[0]) =>
							reported && input.digest === REPORTED_DIGEST ? reported : api.machineCatalog(input),
						machines: async () => machines(await api.machines()),
						watch: (events: Parameters<UserApi["watch"]>[0]) =>
							api.watch({
								...events,
								onMachines: events.onMachines
									? (list: MachineSummary[]) => events.onMachines?.(machines(list))
									: undefined,
							}),
					}
				: {}),
		};
	};
	(made as { session: (auth: AuthResult, id: string) => SessionApi }).session = (who, id) => {
		const api = session(who, id);
		return { ...api, prompt: (input: PromptInput) => (prompted.push(input), api.prompt(input)) };
	};
	return made;
}

/** acme/harbor with no saved model, so that what runs follows from what is connected alone. */
const noSavedModel = async (made: MockClient) => {
	await made.user(ada).saveRepositoryDefaults(7101, { model: null, reviewModel: null });
};

/** Signs in and shows the start composer, as the Factory at `/` has it on "Agent". */
async function show(
	options: {
		who?: AuthResult;
		repositoryId?: number;
		machines?: (list: MachineSummary[]) => MachineSummary[];
		/** Signed in to ChatGPT, which pays for Windlass on Hosted (the default); false: nothing connected. */
		chatgpt?: boolean;
		before?(client: MockClient): Promise<void>;
		mock?: MockOptions;
	} = {},
): Promise<void> {
	client = mock(options.machines, options.chatgpt, options.mock);
	saveAuth("mock", options.who ?? ada);
	await options.before?.(client);
	root ??= createRoot(host);
	act(() =>
		root?.render(
			createElement(AppProvider, {
				client,
				children: createElement(Composer),
			}),
		),
	);
	await settle();
}

const field = () => host.querySelector(".start textarea") as HTMLTextAreaElement;

/** Types into a field as a browser does, so that React sees the change. */
function write(text: string, into: HTMLTextAreaElement | HTMLInputElement = field()): void {
	act(() => {
		const prototype = into instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
		Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(into, text);
		into.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

/** Enter in the task's field. */
async function enter(): Promise<void> {
	await act(
		async () =>
			void field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
	);
	await settle();
}

/**
 * The control of a picker, by the name the chip it replaced had: where it runs and the
 * repository are one pill ("on", "repo"), the effort is its own button beside the agent, and
 * the mode is in the options. Its value is what the control shows.
 */
const PICKERS: Record<string, string> = {
	repo: "where",
	on: "where",
	agent: "agent",
	effort: "effort",
	mode: "options",
	criteria: "criteria",
	setup: "setup",
};
const pill = (label: string) =>
	host.querySelector(`[data-picker="${PICKERS[label] ?? label}"]`) as HTMLButtonElement | null;
const value = (label: string) =>
	(label === "repo"
		? pill(label)?.dataset.repo
		: label === "effort"
			? pill(label)?.dataset.effort
			: pill(label)?.dataset.value) ?? null;
/** Opens the control's picker; one already open stays open (picking a model keeps the agent's menu open). */
const open = (label: string) => {
	if (pill(label)?.getAttribute("aria-expanded") !== "true") act(() => (pill(label) as HTMLButtonElement).click());
};
/** Shuts the control's picker, where it is open. */
const shut = (label: string) => {
	if (pill(label)?.getAttribute("aria-expanded") === "true") act(() => (pill(label) as HTMLButtonElement).click());
};
/** Opens the repository's picker: its row in the where menu. */
async function openRepo(): Promise<void> {
	open("where");
	act(() => (pop().querySelector('[data-value="repo"]') as HTMLElement).click());
	await act(async () => void (await new Promise(resolve => setTimeout(resolve, 5))));
}
/** The open picker, the newest one: a menu or a small form, drawn at the end of the page. */
const pop = () => [...document.querySelectorAll(".ui-pop")].at(-1) as HTMLElement;
/** Chooses the row of this value in the open menu. */
const pick = (value: string) => act(() => (pop().querySelector(`[data-value="${value}"]`) as HTMLElement).click());
/** Opens a row's submenu as the keyboard does (→ on the highlighted row), and chooses in it. */
function pickIn(row: string, value: string): void {
	act(
		() =>
			void pop()
				.querySelector(`[data-value="${row}"]`)
				?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true })),
	);
	act(
		() =>
			void document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
			),
	);
	act(() => (document.querySelector(`.ui-pop-sub [data-value="${value}"]`) as HTMLElement).click());
}
/** Chooses a model in the agent's menu, then an effort in the effort button's menu. */
function pickModelEffort(model: string, effort: string): void {
	pick(model);
	open("effort");
	pick(effort);
}
/** The open agent menu's logo button for an agent, or "Auto". */
const logo = (name: string) => pop().querySelector<HTMLButtonElement>(`[aria-label="Agent"] [aria-label="${name}"]`);
/** The line under the logos: who runs the work. */
const agentLine = () => pop().querySelector(".picker-agent-line")?.textContent ?? "";
/** Takes an agent with its logo button, which shuts the menu, and opens it again on that agent's models. */
function switchAgent(name: string): void {
	act(() => logo(name)!.click());
	open("agent");
}
/** A key pressed where the focus is: the open menu's list. */
const key = (name: string) =>
	act(
		() =>
			void document.activeElement?.dispatchEvent(
				new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
			),
	);
/** Chooses a mode in the options, by its name. */
function mode(name: string): void {
	open("options");
	const option = [...pop().querySelectorAll('[role="menuitemradio"]')].find(
		candidate => candidate.querySelector(".ui-item-label")?.textContent === name,
	) as HTMLElement;
	act(() => option.click());
}
/** A button in the open picker, by its words. */
const press = (words: string) =>
	act(() =>
		([...pop().querySelectorAll("button")].find(button => button.textContent === words) as HTMLButtonElement).click(),
	);
/** Chooses in the launch button's menu, by its words. */
async function launchMenu(words: string): Promise<void> {
	act(() => (host.querySelector(".ui-split-more") as HTMLButtonElement).click());
	await act(async () =>
		(
			[...pop().querySelectorAll('[role="menuitem"]')].find(
				row => row.querySelector(".ui-item-label")?.textContent === words,
			) as HTMLElement
		).click(),
	);
}

it("names a personal agent with its complete opening request", () => {
	const task = "Run the whole test suite and fix the missing CSV writer";
	expect(promptTitle(task + ". Report what changed.")).toBe(task + ".");
	expect(
		promptTitle("Add the CSV writer so that the export command can save one record for every reading in the archive"),
	).toBe("Add the CSV writer");
});

describe("the start composer", () => {
	it("starts an agent with the defaults when a task is typed and Enter pressed, and opens it", async () => {
		await show();
		// The newest agent was launched on acme/harbor, whose saved default is the second model.
		expect(value("repo")).toBe("acme/harbor @ main");
		write("Run the tests and fix what fails");
		await enter();
		expect(created).toHaveLength(1);
		expect(created[0]).toMatchObject({
			repository: { id: 7101, branch: "main" },
			model: "gpt-6-luna",
			mode: "full",
		});
		expect(created[0]?.place).toEqual({ kind: "hosted" });
		expect(created[0]?.harness).toBe("windlass");
		expect(prompted).toEqual([expect.objectContaining({ text: "Run the tests and fix what fails" })]);
		expect(prompted[0]?.effort).toBeUndefined();
		expect(location.pathname).toMatch(/^\/agents\/[0-9a-f]+$/);
	});

	it("sends the hosted size chosen with Hosted, and the default for agents otherwise", async () => {
		await show();
		write("Run the typecheck");
		open("where");
		pickIn("platform", "large");
		await enter();
		expect(created[0]?.hostedSize).toBe("large");
	});

	it("does nothing on Enter with an empty task, and creates without a prompt from the line under it", async () => {
		await show();
		await enter();
		expect(created).toHaveLength(0);
		await launchMenu("Create without a prompt");
		await settle();
		expect(created).toHaveLength(1);
		expect(created[0]?.title).toBeUndefined();
		expect(prompted).toHaveLength(0);
	});

	it("sends no title: the server names the agent from its first prompt, without the secrets saved", async () => {
		await show();
		write("\n  Add the tests command to the README  \nThen run them, and say what passed.");
		await enter();
		expect(created).toHaveLength(1);
		expect(created[0]).not.toHaveProperty("title");
		expect(prompted[0]?.text).toBe("Add the tests command to the README  \nThen run them, and say what passed.");
	});
});

describe("the start composer where it offers no switch", () => {
	it("starts an agent even when a work item was being filed elsewhere before the visit to GitHub", async () => {
		sessionStorage.setItem(
			"wlp.new-agent.draft",
			JSON.stringify({ prompt: "Add a health check", kind: "item", criteria: "It answers 200." }),
		);
		await show();
		expect(field().value).toBe("Add a health check");
		expect(pill("agent")).not.toBeNull();
		expect(pill("criteria")).toBeNull();
	});
});

describe("the start composer's one-line tray", () => {
	it("is +, the agent, where, options and Launch, in that order", async () => {
		await show();
		const tray = host.querySelector(".start-tools") as HTMLElement;
		expect([...tray.querySelectorAll("[data-picker]")].map(control => (control as HTMLElement).dataset.picker)).toEqual(
			["setup", "agent", "effort", "where", "options"],
		);
		expect(tray.querySelector(".tray-end .start-launch")).not.toBeNull();
		// No mode pill and no line of facts under the box: they are in the menus.
		expect(host.querySelector('[data-picker="mode"], [data-picker="repo"]')).toBeNull();
		expect(host.querySelector("p.start-sandbox")).toBeNull();
	});

	it("has one where control: the place and the repository at its branch, chosen in one menu", async () => {
		await show();
		const where = pill("where") as HTMLButtonElement;
		expect(where.dataset.value).toBe("Hosted");
		expect(where.dataset.repo).toBe("acme/harbor @ main");
		expect(where.textContent).toContain("Hosted");
		expect(where.textContent).toContain("harbor");
		expect(where.textContent).toContain("main");
		expect(where.querySelector(".repo-tile")).not.toBeNull();
		open("where");
		const labels = [...pop().querySelectorAll(".ui-menu-group-label b")].map(label => label.textContent);
		expect(labels).toEqual(["Hosted", "My machines", "Repository"]);
		const repoRow = pop().querySelector('[data-value="repo"]') as HTMLElement;
		expect(repoRow.textContent).toContain("acme/harbor");
		expect(repoRow.textContent).toContain("at main");
		// Its row opens the repository's picker in the menu's place.
		act(() => repoRow.click());
		await act(async () => void (await new Promise(resolve => setTimeout(resolve, 5))));
		expect(pop().textContent).toContain("Paste an address");
		expect(document.querySelectorAll(".ui-pop")).toHaveLength(1);
	});

	it("chooses the effort with its own button beside the agent, and lists models only in the agent's menu", async () => {
		await show();
		open("agent");
		expect([...pop().querySelectorAll(".ui-menu-group-label b")].map(label => label.textContent)).not.toContain(
			"Effort",
		);
		pick("openai/gpt-6.1-sol");
		open("effort");
		pick("high");
		expect(value("effort")).toBe("high");
		expect(pill("effort")?.querySelectorAll(".effort-bars .effort-bar-on").length).toBeGreaterThan(0);
		expect(pill("effort")?.getAttribute("aria-label")).toBe("Effort: high");
	});

	it("hides the effort button for a model that takes none", async () => {
		await show();
		open("on");
		pick("m_nas");
		await settle();
		open("agent");
		switchAgent("Claude Code");
		pick("anthropic/haiku");
		expect(pill("effort")).toBeNull();
	});

	it("lists the models first, by vendor, each with the agent and what pays for it there", async () => {
		await show();
		open("on");
		pick("m_nas");
		await settle();
		open("agent");
		const sol = pop().querySelector('[data-value="openai/gpt-6.1-sol"]') as HTMLElement;
		expect(sol.querySelector(".ui-item-label")?.textContent).toBe("GPT-6.1 Sol");
		expect(sol.textContent).toContain("Windlass");
		const labels = [...pop().querySelectorAll(".ui-menu-group-label b")].map(label => label.textContent);
		expect(labels).toEqual(expect.arrayContaining(["OpenAI", "Anthropic"]));
		expect(pop().querySelector('[data-value="anthropic/opus"]')?.textContent).toContain("Claude Code");
		expect(pop().textContent).not.toContain("provider-prefixed");
	});

	it("has no isolation to choose, and puts the size with Hosted", async () => {
		localStorage.setItem("wlp.mock.plan.u_ada", "1");
		onTestFinished(() => localStorage.removeItem("wlp.mock.plan.u_ada"));
		await show();
		expect(pill("isolation")).toBeNull();
		expect(pill("where")?.className).not.toContain("warn");
		open("options");
		expect([...pop().querySelectorAll(".ui-menu-group-label b")].map(label => label.textContent)).toEqual(["Mode"]);
		act(() => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
		open("where");
		// What commands do at the chosen place is said once, as the menu's note: the profile's own line.
		expect(pop().querySelector('[data-note="sandbox"]')?.textContent).toContain(
			"Commands run freely and can reach the internet.",
		);
		expect(pop().querySelector('[data-value="platform"]')?.textContent).toContain("Small");
		expect(pop().querySelector('[data-value="platform"]')?.textContent).not.toMatch(/Open|Strict/);
		act(
			() =>
				void pop()
					.querySelector('[data-value="platform"]')
					?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true })),
		);
		act(
			() =>
				void document.activeElement?.dispatchEvent(
					new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
				),
		);
		const sub = document.querySelector(".ui-pop-sub") as HTMLElement;
		expect([...sub.querySelectorAll(".ui-menu-group-label b")].map(label => label.textContent)).toEqual(["Size"]);
		expect([...sub.querySelectorAll(".ui-item-label")].map(label => label.textContent)).toEqual([
			"Small",
			"Medium",
			"Large",
		]);
		expect(sub.querySelector("[class*=warn]")).toBeNull();
		expect(sub.textContent).not.toMatch(/E2B|Docker|microVM|Daytona|agentOS|Firecracker/);
	});
});

describe("each picker of the start composer", () => {
	it("sends no repository, chosen in the repository's picker", async () => {
		await show();
		await openRepo();
		press("No repository");
		expect(value("repo")).toBe("none");
		write("Look around");
		await enter();
		expect(created).toHaveLength(1);
		expect(created[0]?.repository).toBeUndefined();
		expect(created[0]?.repoUrl).toBeUndefined();
	});

	it("sends a pasted address", async () => {
		await show();
		await openRepo();
		press("Paste an address");
		write("https://example.com/acme/pier.git", pop().querySelector('input[type="url"]') as HTMLInputElement);
		expect(value("repo")).toBe("example.com/acme/pier");
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({ repoUrl: "https://example.com/acme/pier.git" });
		expect(created[0]?.repository).toBeUndefined();
	});

	it("sends the setup command changed beside the repository's picker, and offers its secrets there", async () => {
		await show();
		open("setup");
		await settle();
		const setup = pop().querySelector("textarea.setup-input") as HTMLTextAreaElement;
		expect(setup.value).toBe("npm ci");
		expect([...pop().querySelectorAll("button")].some(button => button.textContent === "Manage…")).toBe(true);
		write("pnpm install", setup);
		write("Look around");
		await enter();
		expect(created[0]?.setupCommand).toBe("pnpm install");
	});

	it("sends the place chosen, and no sandbox: a place has one", async () => {
		await show();
		expect(value("on")).toBe("Hosted");
		open("on");
		pick("m_nas");
		expect(value("on")).toContain("nas");
		write("Run the tests on my machine");
		await enter();
		expect(created[0]).toMatchObject({ place: { kind: "machine", machineId: "m_nas" } });
		expect(created[0]).not.toHaveProperty("profile");
	});

	it("offers a hosted agent's models once a key pays for it, and runs the agent decideRun gives the model", async () => {
		// No saved model: the mock's ChatGPT sign-in lists no plan models of its own, so once a key's models are listed
		// a saved plan model would no longer be on Windlass's Hosted list, and the agent would start on a machine.
		await show({ before: noSavedModel });
		open("agent");
		// The agents are always in view, a row of logos above the models.
		expect(agentLine()).toBe("Automatic · picks Windlass");
		expect(
			pop()
				.querySelector('[aria-label="Agent"]')!
				.compareDocumentPosition(pop().querySelector('[role="menuitemradio"]')!) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		const sonnet = '[data-value="anthropic/claude-sonnet-4"]';
		expect(pop().querySelector(sonnet)).toBeNull();
		const user = client.user(ada);
		await user.saveModelProvider({ provider: "anthropic", key: "sk-ant-api03-" + "x".repeat(32) });
		await act(async () => void window.dispatchEvent(new Event(PROVIDERS_CHANGED)));
		await settle();
		// One model once, run by the agent decideRun picks for it (Windlass first).
		expect(pop().querySelector(sonnet)?.textContent).toContain("Windlass · your Anthropic key");
		// Claude Code's own id is its own row: picked, decideRun gives Claude Code (Windlass can't run it).
		expect(pop().querySelector('[data-value="anthropic/sonnet"]')?.textContent).toContain(
			"Claude Code · your Anthropic key",
		);
		pick("anthropic/sonnet");
		expect(agentLine()).toBe("Automatic · picks Claude Code");
		write("Run the hosted task");
		await enter();
		expect(created[0]).toMatchObject({ harness: "claude" });
		expect(created[0]?.model).toContain("sonnet");
		expect(created[0]?.place).toEqual({ kind: "hosted" });
		expect(prompted).toHaveLength(1);
	});

	it("names the agent it runs as automatic, and goes back to it in one click from an agent chosen", async () => {
		await show({ before: noSavedModel });
		open("on");
		pick("m_nas");
		await settle();
		open("agent");
		expect(agentLine()).toBe("Automatic · picks Windlass");
		expect(logo("Auto")?.getAttribute("aria-pressed")).toBe("true");
		switchAgent("Claude Code");
		expect(agentLine()).toBe("Claude Code");
		expect(logo("Auto")?.getAttribute("aria-pressed")).toBe("false");
		act(() => logo("Auto")!.click());
		open("agent");
		expect(agentLine()).toBe("Automatic · picks Windlass");
		shut("agent");
		// What is shown is what is sent: the automatic agent, by name.
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({ harness: "windlass", place: { kind: "machine", machineId: "m_nas" } });
	});

	it("draws Auto pressed and its pick dashed, for an automatic agent other than Windlass", async () => {
		await show({ chatgpt: false, before: noSavedModel });
		open("agent");
		expect(agentLine()).toBe("Automatic · picks Claude Code");
		expect(logo("Auto")?.getAttribute("aria-pressed")).toBe("true");
		expect(logo("Claude Code")?.className).toContain("agent-switch-pick");
		expect(logo("Claude Code")?.getAttribute("aria-pressed")).toBe("false");
	});

	it("keeps the agent automatic when a model is picked, and sends that agent with the model", async () => {
		await show();
		open("agent");
		pick("openai/gpt-6-sol");
		// A model picked keeps the menu open, on the agent Auto picks for it.
		expect(pill("agent")?.getAttribute("aria-expanded")).toBe("true");
		expect(agentLine()).toBe("Automatic · picks Windlass");
		shut("agent");
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({ harness: "windlass", model: "gpt-6-sol" });
	});

	it("runs the agent decideRun gives a model picked, there", async () => {
		await show({ chatgpt: false, before: noSavedModel });
		open("agent");
		pick("anthropic/opus");
		expect(agentLine()).toBe("Automatic · picks Claude Code");
		shut("agent");
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({
			harness: "claude",
			model: "opus",
			place: { kind: "machine", machineId: "m_nas" },
		});
	});

	it("disables a place nothing runs at with why, and runs a model picked where it does", async () => {
		await show({ chatgpt: false, before: noSavedModel });
		open("agent");
		pick("anthropic/opus");
		expect(value("agent")).toBe("Claude Code · Opus");
		// Hosted: nothing pays for any agent there, so no one change makes it run.
		open("on");
		const hosted = pop().querySelector('[data-value="platform"]') as HTMLElement;
		expect(hosted.getAttribute("aria-disabled")).toBe("true");
		expect(hosted.textContent).toContain("Nothing connected can pay");
		pick("platform");
		await settle();
		// Still on "nas", where Claude Code runs Opus.
		expect(value("on")).toBe("nas");
		expect(value("agent")).toBe("Claude Code · Opus");
		expect(host.querySelector(".start-line-note.tone-warn")).toBeNull();
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({ harness: "claude", model: "opus" });
	});

	it("lists a model only a machine runs under Hosted, and picking it moves the run there in one step", async () => {
		// Hosted as chosen before (the where menu disables it here: nothing runs there).
		sessionStorage.setItem("wlp.new-agent.draft", JSON.stringify({ prompt: "Look around", place: "platform" }));
		await show({ chatgpt: false, before: noSavedModel });
		expect(value("on")).toBe("Hosted");
		open("agent");
		const labels = [...pop().querySelectorAll(".ui-menu-group-label b")].map(label => label.textContent);
		expect(labels).toContain("Only on your machines");
		const opus = pop().querySelector('[data-value="elsewhere:anthropic/opus"]') as HTMLElement;
		expect(opus.querySelector(".ui-item-description")?.textContent).toContain("runs on nas");
		act(() => opus.click());
		await settle();
		expect(value("on")).toBe("nas");
		expect(value("agent")).toBe("Claude Code · Opus");
		expect(host.querySelector(".start-line-note.tone-warn")).toBeNull();
	});

	it("keeps a picked model across a change of repository", async () => {
		await show({ chatgpt: false, before: noSavedModel });
		open("agent");
		pick("anthropic/opus");
		await openRepo();
		press("No repository");
		await settle();
		expect(value("agent")).toBe("Claude Code · Opus");
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({ harness: "claude", model: "opus" });
	});

	it("brings a picked model back from the visit to GitHub", async () => {
		sessionStorage.setItem(
			"wlp.new-agent.draft",
			JSON.stringify({ prompt: "Look around", model: "anthropic/opus", place: "m_nas" }),
		);
		await show({ chatgpt: false, before: noSavedModel });
		expect(value("agent")).toBe("Claude Code · Opus");
	});

	it("reaches the logos with ←→ from the model rows, the focus staying on the list, and ↵ takes one", async () => {
		await show({ before: noSavedModel });
		open("on");
		pick("m_nas");
		await settle();
		open("agent");
		const list = document.activeElement;
		expect(list?.getAttribute("role")).toBe("menu");
		expect(pop().querySelector(".ui-menu-hints")?.textContent).toContain("←→agent");
		// From Auto, pressed, → reaches Windlass and then Claude Code.
		key("ArrowRight");
		expect(pop().querySelector(".agent-switch-focus")?.getAttribute("aria-label")).toBe("Windlass");
		key("ArrowRight");
		expect(pop().querySelector(".agent-switch-focus")?.getAttribute("aria-label")).toBe("Claude Code");
		expect(list?.getAttribute("aria-activedescendant")).toBe(logo("Claude Code")?.id);
		// ↓ gives the keys back to the rows.
		key("ArrowDown");
		expect(pop().querySelector(".agent-switch-focus")).toBeNull();
		// ← from Auto wraps to the last logo; → wraps back to Auto and on.
		const logos = [...pop().querySelectorAll('[aria-label="Agent"] button')].map(b => b.getAttribute("aria-label"));
		key("ArrowLeft");
		expect(pop().querySelector(".agent-switch-focus")?.getAttribute("aria-label")).toBe(logos.at(-1));
		for (let step = 0; step < logos.indexOf("Claude Code") + 1; step++) key("ArrowRight");
		expect(pop().querySelector(".agent-switch-focus")?.getAttribute("aria-label")).toBe("Claude Code");
		// ↵ takes it, and an agent taken shuts the menu.
		key("Enter");
		expect(pill("agent")?.getAttribute("aria-expanded")).toBe("false");
		expect(value("agent")?.startsWith("Claude Code · ")).toBe(true);
	});

	it("sends Claude Code chosen on a machine that offers it, in the hardened container on its own default model", async () => {
		await show({ before: noSavedModel });
		open("on");
		pick("m_nas");
		await settle();
		open("agent");
		switchAgent("Claude Code");
		// nas's runner reported Claude Code's models: its default runs, by the name the adapter gives it.
		expect(value("agent")).toBe("Claude Code · Default (recommended)");
		expect(value("mode")).toBe("Auto");
		write("Add the test command to the README");
		await enter();
		expect(created[0]).toMatchObject({
			harness: "claude",
			place: { kind: "machine", machineId: "m_nas" },
			mode: "auto",
		});
	});

	/** The modes the options offer, by name. */
	const offeredModes = () => {
		open("options");
		const names = [...pop().querySelectorAll('[role="menuitemradio"] .ui-item-label')].map(label => label.textContent);
		act(() => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
		return names;
	};
	/** OpenCode chosen on a machine that offers it; `old`: the machine's image is from before Full, and reports Build and Plan. */
	const chooseOpenCode = async (old = false) => {
		await show({
			mock: { machine: "fresh" },
			before: async client => {
				if (!old) return;
				const user = client.user.bind(client);
				(client as { user: (auth: AuthResult) => UserApi }).user = who => {
					const api = user(who);
					return {
						...api,
						machineCatalog: async input => {
							const options = await api.machineCatalog(input);
							return options && { ...options, modes: options.modes.filter(mode => mode.id !== "full") };
						},
					};
				};
			},
		});
		open("on");
		pick("m_workshop");
		await settle();
		open("agent");
		switchAgent("OpenCode");
		pick("openai/gpt-5.4");
	};

	it("starts OpenCode on a machine in Full, which runs commands without asking", async () => {
		await chooseOpenCode();
		expect(value("mode")).toBe("full");
		expect(offeredModes()).toEqual(["build", "full", "plan"]);
		write("Add the test command to the README");
		await enter();
		expect(created[0]).toMatchObject({ harness: "opencode", mode: "full" });
	});

	it("sends Build for OpenCode on a machine when that is chosen, so that it asks first", async () => {
		await chooseOpenCode();
		mode("build");
		expect(value("mode")).toBe("build");
		write("Add the test command to the README");
		await enter();
		expect(created[0]).toMatchObject({ harness: "opencode", mode: "build" });
	});

	it("does not offer Full for OpenCode on a machine whose image is from before it, and starts in Build", async () => {
		await chooseOpenCode(true);
		expect(value("mode")).toBe("build");
		expect(offeredModes()).toEqual(["build", "plan"]);
		write("Add the test command to the README");
		await enter();
		expect(created[0]).toMatchObject({ harness: "opencode", mode: "build" });
	});

	it("switches agent in one press from the logo row above the models in the agent's menu", async () => {
		await show({ before: noSavedModel });
		open("on");
		pick("m_nas");
		await settle();
		open("agent");
		const row = pop().querySelector('[aria-label="Agent"]') as HTMLElement;
		expect([...row.querySelectorAll("button")].map(button => button.getAttribute("aria-label"))).toContain(
			"Claude Code",
		);
		expect(row.querySelector('[aria-pressed="true"]')?.getAttribute("aria-label")).toBe("Auto");
		expect(logo("Windlass")?.className).toContain("agent-switch-pick");
		act(() => (row.querySelector('[aria-label="Claude Code"]') as HTMLButtonElement).click());
		expect(value("agent")?.startsWith("Claude Code · ")).toBe(true);
		// An agent taken shuts the menu.
		expect(pill("agent")?.getAttribute("aria-expanded")).toBe("false");
	});

	it("sends the model chosen with the agent, and the effort with the new agent", async () => {
		await show();
		open("agent");
		pickModelEffort("openai/gpt-6.1-sol", "low");
		expect(value("agent")).toBe("Windlass · GPT-6.1 Sol");
		expect(value("effort")).toBe("low");
		// The agent's menu lists models only: the efforts are the effort picker's.
		open("agent");
		expect(pop().querySelector(".ui-pop-sub, [aria-haspopup]")).toBeNull();
		open("agent");
		write("Fix the flaky test");
		await enter();
		expect(created[0]?.model).toBe("gpt-6.1-sol");
		expect(created[0]?.effort).toBe("low");
		expect(prompted[0]?.effort).toBeUndefined();
	});

	/** The machines, each of whose Claude Code reports these options. */
	const reporting = (options: {
		models: Array<{ id: string; name: string | null; efforts: string[] }>;
		defaultModel: string;
	}) => {
		reported = { ...options, modes: [], checkedAt: 1 };
		return (list: MachineSummary[]) =>
			list.map(machine => ({
				...machine,
				harnesses: machine.harnesses?.map(harness => ({ ...harness, optionsDigest: REPORTED_DIGEST })),
			}));
	};
	/** The agent picker's rows of Claude Code's models: each as shown, and whether it is chosen. */
	const modelRows = () =>
		[...pop().querySelectorAll('[data-value^="anthropic/"]')].map(row => [
			row.querySelector(".ui-item-label")?.textContent,
			row.getAttribute("aria-checked") === "true",
		]);

	it("offers Claude Code's models and efforts as its machine's runner reported them, and sends the ones chosen", async () => {
		const models = [
			{ id: "opus", name: "Opus", efforts: ["low", "high"] },
			{ id: "sonnet", name: "Sonnet", efforts: ["low", "high"] },
			{ id: "haiku", name: null, efforts: [] },
		];
		await show({ machines: reporting({ models, defaultModel: "opus" }), before: noSavedModel });
		open("on");
		pick("m_nas");
		// The catalog its digest names is read once the machine is chosen.
		await settle();
		open("agent");
		switchAgent("Claude Code");
		pick("anthropic/opus");
		open("agent");
		// By the names the adapter gave them, its id in words where it gave none.
		expect(modelRows()).toEqual([
			["Opus", true],
			["Sonnet", false],
			["Haiku", false],
		]);
		pickModelEffort("anthropic/sonnet", "high");
		expect(value("agent")).toBe("Claude Code · Sonnet");
		expect(value("effort")).toBe("high");
		write("Add the test command to the README");
		await enter();
		expect(created[0]).toMatchObject({ harness: "claude", model: "sonnet" });
		expect(created[0]?.effort).toBe("high");
		expect(prompted[0]?.effort).toBeUndefined();
	});

	it("starts Claude Code on the default its runner reported, not the first model listed", async () => {
		const models = [
			{ id: "haiku", name: "Haiku", efforts: [] },
			{ id: "opus", name: "Opus", efforts: ["low", "high"] },
		];
		await show({ machines: reporting({ models, defaultModel: "opus" }), before: noSavedModel });
		open("on");
		pick("m_nas");
		// The catalog its digest names is read once the machine is chosen.
		await settle();
		open("agent");
		switchAgent("Claude Code");
		expect(value("agent")).toBe("Claude Code · Opus");
		pick("anthropic/opus");
		open("agent");
		expect(modelRows()).toEqual([
			["Haiku", false],
			["Opus", true],
		]);
		// Away and back: the default chosen again is still the adapter's own, and its efforts are offered.
		pick("anthropic/haiku");
		expect(value("agent")).toBe("Claude Code · Haiku");
		open("agent");
		pickModelEffort("anthropic/opus", "high");
		expect(value("agent")).toBe("Claude Code · Opus");
		expect(value("effort")).toBe("high");
		write("Add the test command to the README");
		await enter();
		// Opus chosen is sent by name, as decideRun spells it.
		expect(created[0]).toMatchObject({ harness: "claude", model: "opus" });
		expect(created[0]?.effort).toBe("high");
		expect(prompted[0]?.effort).toBeUndefined();
	});

	it("sends the mode chosen", async () => {
		await show();
		expect(value("mode")).toBe("Full");
		mode("Ask");
		expect(value("mode")).toBe("Ask");
		write("Fix the flaky test");
		await enter();
		expect(created[0]?.mode).toBe("ask");
	});
});

describe("what the start composer starts on", () => {
	/** An agent of the user's launched on no repository, on "nas", on the second model and in Ask: the newest of all. */
	const lastOnNas = async (mock: MockClient) => {
		await mock.user(ada).createSession({
			place: { kind: "machine", machineId: "m_nas" },
			model: "gpt-6-sol",
			mode: "ask",
		});
	};

	it("with nothing connected says on Hosted why nothing runs there, and leads to Connections", async () => {
		sessionStorage.setItem("wlp.new-agent.draft", JSON.stringify({ prompt: "Look around", place: "platform" }));
		await show({ chatgpt: false, before: noSavedModel });
		expect(value("on")).toBe("Hosted");
		expect(pill("agent")?.querySelector('[aria-label="this can\'t run as chosen: see its menu"]')).toBeTruthy();
		const refused = host.querySelector(".start-line-note.tone-warn")?.textContent ?? "";
		expect(refused).not.toBe("");
		open("agent");
		expect(pop().textContent).toContain(refused);
		const connect = pop().querySelector(".picker-connect") as HTMLElement;
		const link = [...connect.querySelectorAll("a")].find(a => a.textContent === "Open Connections");
		expect(link?.getAttribute("href")).toMatch(/^\/connections/);
	});

	it("with nothing connected starts on the machine an agent is signed in on, and sends that agent by name", async () => {
		await show({ chatgpt: false, before: noSavedModel });
		// Nothing pays on Hosted; "nas" has Claude Code signed in, so that is where and what a new agent runs.
		expect(value("on")).toBe("nas");
		expect(value("agent")).toContain("Claude Code");
		// Windlass is listed, and says why it cannot be chosen: nothing connected pays for it, here or on Hosted.
		open("agent");
		const windlass = logo("Windlass");
		expect(windlass?.getAttribute("aria-disabled")).toBe("true");
		open("agent");
		write("Look around");
		await enter();
		// The agent and place shown, named: never left for the server to choose again.
		expect(created[0]).toMatchObject({ harness: "claude", place: { kind: "machine", machineId: "m_nas" } });
	});

	it("launches with the repository's machine over the account place", async () => {
		await show({
			repositoryId: 7101,
			before: async mock => {
				const user = mock.user(ada);
				await user.saveAccountDefaults({ place: "hosted" });
				await user.saveRepositoryDefaults(7101, { place: { machine: "m_nas" } });
			},
		});
		expect(value("on")).toBe("nas");
		write("Run the tests");
		await enter();
		expect(created[0]).toMatchObject({ place: { kind: "machine", machineId: "m_nas" } });
	});

	it("starts from deployment defaults after a launch on another machine", async () => {
		await show({ before: lastOnNas });
		created = [];
		expect(value("repo")).toBe("none");
		write("Look around");
		await enter();
		expect(created[0]?.place).toEqual({ kind: "hosted" });
		expect(created[0]).toMatchObject({ model: "gpt-6.1-sol", mode: "full" });
	});

	it("puts the account's saved default before the newest agent's, and the repository's before the account's", async () => {
		await show({
			before: async mock => (
				await lastOnNas(mock), void (await mock.user(ada).saveAccountDefaults({ model: "openai/gpt-6.1-sol" }))
			),
		});
		created = [];
		write("Look around");
		await enter();
		expect(created[0]?.place).toEqual({ kind: "hosted" });
		expect(created[0]).toMatchObject({ model: "gpt-6.1-sol" });
		act(() => root?.unmount());
		root = null;
		client.dispose();
		created = [];
		// Opened from acme/harbor's page: its saved defaults come first.
		await show({
			repositoryId: 7101,
			before: async mock => void (await mock.user(ada).saveAccountDefaults({ model: "openai/gpt-6.1-sol" })),
		});
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({ repository: { id: 7101 }, model: "gpt-6-luna" });
	});

	it("puts a choice made here before every default", async () => {
		await show({ repositoryId: 7101 });
		open("agent");
		pick("openai/gpt-6-sol");
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({ model: "gpt-6-sol" });
	});
});

describe("the start composer and the visit to GitHub", () => {
	it("keeps the task and every choice, the mode included, across connecting GitHub", async () => {
		await show({ who: demo });
		write("Add a health check");
		open("on");
		pick("m_nas");
		mode("Ask");
		await openRepo();
		expect(value("repo")).toBe("none");
		// The browser leaves for GitHub here; jsdom stays, with what was kept for the way back.
		press("Connect GitHub");
		await settle();
		expect(JSON.parse(sessionStorage.getItem("wlp.new-agent.draft") ?? "null")).toMatchObject({
			prompt: "Add a health check",
			place: "m_nas",
			mode: "ask",
		});
		// Back from GitHub: the page loads again.
		act(() => root?.unmount());
		root = null;
		client.dispose();
		await show({ who: demo });
		expect(field().value).toBe("Add a health check");
		expect(value("on")).toContain("nas");
		expect(value("mode")).toBe("Ask");
		await enter();
		expect(created[0]).toMatchObject({ place: { kind: "machine", machineId: "m_nas" }, mode: "ask" });
	});
});

describe("connecting GitHub from the start composer in a popup", () => {
	/** A window `window.open` hands back: where it was sent, and whether it was closed. */
	let opened: { location: { href: string }; closed: boolean; close(): void; focus(): void; document: Document } | null;
	let realOpen: typeof window.open;
	/** A demo user of each test's own: the GitHub connection's state is one per user, for the page's life. */
	let who: AuthResult;
	let made = 0;
	beforeEach(() => {
		realOpen = window.open;
		opened = null;
		made += 1;
		who = { token: `mock:demo:demo_popup${made}:`, profile: { uid: `demo_popup${made}`, email: null, demo: true } };
	});
	afterEach(() => {
		window.open = realOpen;
	});
	const popupOpens = () => {
		window.open = (() => {
			opened = {
				location: { href: "about:blank" },
				closed: false,
				close() {
					this.closed = true;
				},
				focus() {},
				document: document.implementation.createHTMLDocument(""),
			};
			return opened as unknown as Window;
		}) as typeof window.open;
	};
	/** The popup back from GitHub: its message, from a window this page opened. */
	const popupAnswers = async (hash: string) => {
		const frame = document.createElement("iframe");
		document.body.append(frame);
		const from = frame.contentWindow as Window;
		Object.defineProperty(from, "opener", { value: window });
		await act(
			async () =>
				void window.dispatchEvent(
					new MessageEvent("message", {
						origin: location.origin,
						source: from,
						data: { type: "wlp.github.return", hash },
					}),
				),
		);
		if (opened) opened.closed = true;
		frame.remove();
		// The picker lists again after its search's pause.
		await act(async () => void (await new Promise(resolve => setTimeout(resolve, 400))));
		await settle(20);
	};

	it("keeps the page and the task, and lists the repositories once GitHub answers", async () => {
		popupOpens();
		await show({ who });
		write("Add a health check");
		await openRepo();
		press("Connect GitHub");
		await settle(40);
		// The window went to GitHub; this page stayed, and kept nothing for a way back.
		expect(opened?.location.href).toContain(`#github=mock.${who.profile.uid}`);
		expect(sessionStorage.getItem("wlp.new-agent.draft")).toBeNull();
		expect(pop()?.textContent).toContain("Finish connecting in the GitHub window.");
		await popupAnswers(`#github=mock.${who.profile.uid}`);
		expect(field().value).toBe("Add a health check");
		// Connected: the repository's picker lists them, without going anywhere.
		expect(pop()?.textContent).toContain("Your repositories");
		expect(pop()?.textContent).toContain("acme/harbor");
		expect(await client.user(who).github()).toMatchObject({ connection: { login: expect.any(String) } });
	});

	it("offers reconnect in the picker and opens GitHub for the connected user", async () => {
		popupOpens();
		await show();
		await openRepo();
		expect(pop().textContent).toContain("Installed by someone else? Reconnect GitHub to pick it up.");
		press("Reconnect GitHub");
		await settle();
		expect(opened?.location.href).toContain(`#github=mock.${ada.profile.uid}`);
		await popupAnswers(`#github=mock.${ada.profile.uid}`);
	});

	it("says so when the window is closed before GitHub answered, and connects nothing", async () => {
		popupOpens();
		await show({ who });
		write("Add a health check");
		await openRepo();
		press("Connect GitHub");
		await settle(40);
		act(() => opened?.close());
		// It looks every half second, and waits a moment for a message that may be on its way.
		await act(async () => void (await new Promise(resolve => setTimeout(resolve, 1500))));
		await settle();
		expect(host.textContent + (pop()?.textContent ?? "")).toContain(
			"GitHub was not connected: its window was closed before it finished.",
		);
		expect(field().value).toBe("Add a health check");
		expect(await client.user(who).github()).toEqual({ connection: null });
	});

	it("leaves the page for GitHub when the browser blocks the popup, keeping the task for the way back", async () => {
		let asked = 0;
		window.open = (() => (asked++, null)) as typeof window.open;
		await show({ who });
		write("Add a health check");
		await openRepo();
		press("Connect GitHub");
		await settle();
		expect(asked).toBe(1);
		expect(JSON.parse(sessionStorage.getItem("wlp.new-agent.draft") ?? "null")).toMatchObject({
			prompt: "Add a health check",
		});
	});
});

it("opens an item's repository placement in the composer and honors an explicit hosted choice", async () => {
	client = mock();
	saveAuth("mock", ada);
	const user = client.user(ada);
	await user.saveAccountDefaults({ place: "hosted" });
	await user.saveRepositoryDefaults(7101, {
		place: { machine: "m_nas" },
		harness: "claude",
		model: null,
		reviewModel: null,
	});
	root = createRoot(host);
	act(() =>
		root!.render(
			createElement(AppProvider, {
				client,
				children: createElement(StartComposer, { kind: "item", sessions: [], items: [], repositoryId: 7101 }),
			}),
		),
	);
	await settle();
	expect(value("on")).toContain("nas");
	// Plan first: the parts start from the repository's agent, and the line says where that comes from.
	expect(value("agent")).toContain("Claude Code");
	const line = host.querySelector(".run-line")!.textContent!;
	expect(line).toContain("Subtasks run on");
	expect(host.querySelector(".start-run")?.textContent).toContain("Claude Code plans and reviews the work too.");
	expect(line).toContain("nas · Claude Code");
	expect(line).toContain("set for this repository");
	// Claude Code plans the item it builds: on Hosted nothing pays for it, so Hosted says the one change that runs it
	// there (the repository's agent is no one Automatic can put aside: it names one), and stays open to take.
	open("where");
	const hosted = () => pop().querySelector('[data-value="platform"]') as HTMLElement;
	expect(hosted().getAttribute("aria-disabled")).toBeNull();
	expect(hosted().textContent).toContain("sets the agent to Windlass");
	shut("where");
	await user.saveModelProvider({ provider: "anthropic", key: `sk-ant-api03-${"x".repeat(32)}` });
	await act(async () => void window.dispatchEvent(new Event(PROVIDERS_CHANGED)));
	await settle();
	open("where");
	expect(hosted().getAttribute("aria-disabled")).not.toBe("true");
	pick("platform");
	expect(value("on")).toBe("Hosted");
	write("Run this one on the platform");
	const title = host.querySelector<HTMLInputElement>(".start-item input[maxlength]")!;
	expect(title.value).toBe("Run this one on the platform");
	write("Check  hosted placement", title);
	await launchMenu("File as a draft");
	await settle();
	const filed = (await user.listItems()).find(i => i.title === "Check  hosted placement");
	expect(filed?.place).toEqual({ kind: "hosted" });
});

/** The item composer on 7101 for an account with nothing saved; `filed` collects what it sends. */
async function showItems(
	options: {
		chatgpt?: boolean;
		change?(api: UserApi): Partial<UserApi>;
		mock?: MockOptions;
		before?(client: MockClient): Promise<void>;
	} = {},
): Promise<CreateItemInput[]> {
	const filed: CreateItemInput[] = [];
	client = mock(undefined, options.chatgpt, options.mock);
	await options.before?.(client);
	const user = client.user.bind(client);
	(client as { user: (auth: AuthResult) => UserApi }).user = who => {
		const api = user(who);
		return {
			...api,
			createItem: (input: CreateItemInput) => (filed.push(input), api.createItem(input)),
			...options.change?.(api),
		};
	};
	saveAuth("mock", ada);
	root = createRoot(host);
	act(() =>
		root!.render(
			createElement(AppProvider, {
				client,
				children: createElement(StartComposer, { kind: "item", sessions: [], items: [], repositoryId: 7101 }),
			}),
		),
	);
	await settle();
	return filed;
}

describe("what the item composer shows is what is filed", () => {
	it("with nothing connected, files on the machine's signed-in agent the line shows, and a model chosen canonical", async () => {
		const filed = await showItems({ chatgpt: false, before: noSavedModel });
		const line = host.querySelector(".run-line")!.textContent!;
		expect(line).toContain("nas · Claude Code");
		write("Log the build's duration");
		await launchMenu("File as a draft");
		await settle();
		// Nothing chosen: nothing named, and the mock files what the server's default gives, which is what was shown.
		expect(filed[0]).not.toHaveProperty("harness");
		const first = (await client.user(ada).listItems()).find(i => i.title === "Log the build's duration");
		expect([first?.agent?.harness, first?.place]).toEqual(["claude", { kind: "machine", machineId: "m_nas" }]);
		// A model chosen is sent canonical, and no agent: the server decides the one the line shows.
		open("agent");
		pick("anthropic/opus");
		write("Log the test count");
		await launchMenu("File as a draft");
		await settle();
		expect(filed[1]).toMatchObject({ model: "anthropic/opus" });
		expect(filed[1]).not.toHaveProperty("harness");
		const second = (await client.user(ada).listItems()).find(i => i.title === "Log the test count");
		expect(second?.agent).toMatchObject({ harness: "claude", model: "opus" });
	});

	const fileButton = () => host.querySelector(".ui-split-main") as HTMLButtonElement;

	it("files nothing while a read the default needs failed, says which, and files once it is read again", async () => {
		let failing = true;
		const filed = await showItems({
			change: api => ({
				modelPlans: () =>
					failing ? Promise.reject(new PlatformError("network", "The server did not answer.")) : api.modelPlans(),
			}),
		});
		write("Log the build's duration");
		await settle();
		const problem = host.querySelector('.start [role="alert"]');
		expect(problem?.textContent).toContain("Your keys and plans could not be read");
		expect(fileButton().disabled).toBe(true);
		failing = false;
		act(() => (problem!.querySelector("button") as HTMLButtonElement).click());
		await settle();
		expect(host.querySelector('.start [role="alert"]')).toBeNull();
		await launchMenu("File as a draft");
		await settle();
		expect(filed).toHaveLength(1);
	});

	it("says when the machines or the ChatGPT sign-in could not be read, and files nothing", async () => {
		// The machines are read twice, two seconds apart, before the read counts as failed: those seconds are faked.
		vi.useFakeTimers({ shouldAdvanceTime: true });
		await showItems({
			change: api => ({
				machines: () => Promise.reject(new PlatformError("network", "No answer.")),
				watch: (events: Parameters<UserApi["watch"]>[0]) => api.watch({ ...events, onMachines: undefined }),
			}),
		});
		write("Log the build's duration");
		await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
		await settle();
		expect(host.querySelector('.start [role="alert"]')?.textContent).toContain("Your machines could not be read");
		expect(fileButton().disabled).toBe(true);
		act(() => root?.unmount());
		root = null;
		client.dispose();
		await showItems({
			chatgpt: false,
			change: () => ({ chatgpt: () => Promise.reject(new PlatformError("network", "No answer.")) }),
		});
		write("Log the build's duration");
		await settle();
		expect(host.querySelector('.start [role="alert"]')?.textContent).toContain(
			"Your ChatGPT sign-in could not be checked",
		);
		expect(fileButton().disabled).toBe(true);
	});

	it("holds nothing on machines that cannot be read once Hosted is chosen", async () => {
		// The machines are read twice, two seconds apart, before the read counts as failed: those seconds are faked.
		vi.useFakeTimers({ shouldAdvanceTime: true });
		// Hosted chosen before a visit to GitHub, and brought back in the draft.
		sessionStorage.setItem(
			"wlp.new-agent.draft",
			JSON.stringify({ prompt: "Log the build's duration", kind: "item", place: "platform" }),
		);
		const filed = await showItems({
			change: api => ({
				machines: () => Promise.reject(new PlatformError("network", "No answer.")),
				watch: (events: Parameters<UserApi["watch"]>[0]) => api.watch({ ...events, onMachines: undefined }),
			}),
		});
		await act(async () => void (await vi.advanceTimersByTimeAsync(2_100)));
		await settle();
		expect(host.querySelector('.start [role="alert"]')).toBeNull();
		await launchMenu("File as a draft");
		await settle();
		expect(filed).toHaveLength(1);
		expect(filed[0]).toMatchObject({ place: { kind: "hosted" } });
	});

	it("keeps the last connections read when reading them again fails, says so quietly, and files", async () => {
		let failing = false;
		const filed = await showItems({
			change: api => ({
				modelPlans: () =>
					failing ? Promise.reject(new PlatformError("network", "The server did not answer.")) : api.modelPlans(),
			}),
		});
		const before = host.querySelector(".run-line")!.textContent;
		failing = true;
		await act(async () => void window.dispatchEvent(new Event(PROVIDERS_CHANGED)));
		await settle();
		expect(host.querySelector('.start [role="alert"]')).toBeNull();
		expect(host.querySelector(".start")?.textContent).toContain("Your keys and plans could not be refreshed");
		expect(host.querySelector(".run-line")!.textContent).toBe(before);
		write("Log the build's duration");
		await launchMenu("File as a draft");
		await settle();
		expect(filed).toHaveLength(1);
	});

	it("takes a server that lists no plans for one without plans", async () => {
		const filed = await showItems({
			change: () => ({ modelPlans: () => Promise.reject(new PlatformError("not_found", "No such action.")) }),
		});
		write("Log the build's duration");
		await settle();
		expect(host.querySelector('.start [role="alert"]')).toBeNull();
		await launchMenu("File as a draft");
		await settle();
		expect(filed).toHaveLength(1);
	});
});

describe("an item whose machine cannot take it now", () => {
	it("stays on that machine and says it waits there, as the server files it", async () => {
		// "nas" chosen before a visit to GitHub; it cannot run sandboxes now.
		sessionStorage.setItem(
			"wlp.new-agent.draft",
			JSON.stringify({ prompt: "Log the build's duration", kind: "item", place: "m_nas" }),
		);
		const filed = await showItems({ mock: { machine: "docker" } });
		expect(value("on")).toContain("nas");
		expect(host.querySelector(".run-line")?.textContent).toContain("nas · Windlass");
		const text = host.querySelector(".start")?.textContent ?? "";
		expect(text).not.toContain("runs hosted");
		expect(text).toContain("The item waits and asks before it runs anywhere else.");
		await launchMenu("File as a draft");
		await settle();
		expect(filed[0]?.place).toEqual({ kind: "machine", machineId: "m_nas" });
	});
});

describe("for an account plans are off for on Hosted, with a ChatGPT sign-in and an Anthropic key", () => {
	// Built, not written out: the key's shape without a literal key in the source.
	const anthropicKey = ["sk", "ant", "api03", "x".repeat(32)].join("-");
	const withKey = async (made: MockClient) => {
		await made.user(ada).saveModelProvider({ provider: "anthropic", key: anthropicKey });
	};
	const plansOff = { plansOff: true, machine: "off" } as const;

	it("refuses the saved ChatGPT model, which nothing pays for here, and runs a model picked that the key pays for", async () => {
		await show({ mock: plansOff, before: withKey });
		// acme/harbor saves gpt-6-luna, which only the sign-in pays for and plans are off here: no other vendor's key
		// takes its place unasked.
		const refused = host.querySelector(".start-line-note.tone-warn")?.textContent ?? "";
		expect(refused).not.toBe("");
		open("agent");
		const sonnet = pop().querySelector('[data-value^="anthropic/claude-sonnet"]') as HTMLElement;
		expect(sonnet.textContent).toContain("your Anthropic key");
		act(() => sonnet.click());
		write("Run the tests and fix what fails");
		await enter();
		expect(created).toHaveLength(1);
		expect(created[0]?.model).toMatch(/^anthropic\//);
		expect(value("agent")).toContain(modelWords(created[0]!.model!));
	});
});

describe("no option of the tray is a dead end", () => {
	/** The open agent menu's logo, with what taking it also changes. */
	const note = (name: string) => logo(name)?.getAttribute("aria-description") ?? null;

	it("takes Claude Code while a GPT model is chosen in one click, on Claude Code's own default", async () => {
		await show();
		open("on");
		pick("m_nas");
		await settle();
		open("agent");
		pick("openai/gpt-6-sol");
		expect(note("Claude Code")).toBe("switches to its default model");
		expect(logo("Claude Code")?.getAttribute("aria-disabled")).toBeNull();
		act(() => logo("Claude Code")!.click());
		await settle();
		expect(value("agent")?.startsWith("Claude Code · ")).toBe(true);
		expect(value("agent")).not.toContain("GPT");
		expect(host.querySelector(".start-line-note.tone-warn")).toBeNull();
		write("Look around");
		await enter();
		expect(created[0]).toMatchObject({ harness: "claude", place: { kind: "machine", machineId: "m_nas" } });
		expect(created[0]?.model ?? "").not.toContain("gpt");
	});

	it("takes an agent only another machine has by moving the run there", async () => {
		await show();
		expect(value("on")).toBe("Hosted");
		open("agent");
		expect(note("Claude Code")).toBe("moves to nas");
		act(() => logo("Claude Code")!.click());
		await settle();
		expect(value("on")).toBe("nas");
		expect(value("agent")?.startsWith("Claude Code · ")).toBe(true);
	});

	it("says what a machine without the chosen agent changes, and taking it makes that change", async () => {
		await show();
		open("agent");
		act(() => logo("Codex")!.click());
		await settle();
		expect(value("agent")?.startsWith("Codex · ")).toBe(true);
		open("on");
		const nas = pop().querySelector('[data-value="m_nas"]') as HTMLElement;
		expect(nas.textContent).toContain("runs Windlass there instead");
		expect(nas.getAttribute("aria-disabled")).not.toBe("true");
		act(() => nas.click());
		await settle();
		expect(value("on")).toBe("nas");
		expect(value("agent")?.startsWith("Windlass · ")).toBe(true);
		open("agent");
		expect(logo("Auto")?.getAttribute("aria-pressed")).toBe("true");
	});

	it("lists a model nothing pays for disabled, with why", async () => {
		await show({ chatgpt: false, before: noSavedModel });
		open("agent");
		const labels = [...pop().querySelectorAll(".ui-menu-group-label b")].map(label => label.textContent);
		expect(labels).toContain("Nothing pays for these");
		const sol = pop().querySelector('[data-value="unpaid:openai/gpt-6-sol"]') as HTMLElement;
		expect(sol.getAttribute("aria-disabled")).toBe("true");
		expect(sol.querySelector(".ui-item-description")?.textContent).toContain("Nothing connected can pay for Windlass");
	});
});
