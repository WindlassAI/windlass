/**
 * Run from server with npx tsx --test src/sandbox/availability.test.ts.
 *
 * availability.golden.md is what `availability` decides for a hosted deployment and a set of machines, one table
 * per kind of work. A change to a rule shows there as a changed cell: rewrite it with UPDATE_GOLDEN=1 and read
 * the diff. The second test holds `availability` equal to the rules the server applies today, wherever those can
 * be called without an actor.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import {
	HARNESS_IDS,
	machineLabel,
	type HarnessId,
	type MachineSummary,
	type ModelProvider,
	type PlanProvider,
	type SandboxProfile,
	type SandboxProfileId,
} from "../contract.js";
import { ISOLATION_NAMES, PROFILE_ISOLATION, isolationName } from "../contract/isolation.js";
import { checkRunPlace, placeProblem } from "../factory/default-place.js";
import { agentProfileProblem } from "../factory/feature-plan.js";
import { choosePlacement, reviewPart } from "../factory/placement.js";
import { resolveRun } from "../factory/resolve-run.js";
import { plannerMachines } from "../machines/details.js";
import { machineProfiles } from "../machines/profiles.js";
import {
	type Ask,
	type Availability,
	type Credentials,
	type Place,
	type Role,
	availability,
	availableProfiles,
	refusalText,
	windlassCredentials,
	windlassLaunchRefusal,
	windlassRefusal,
} from "./availability.js";
import { reportedCodexModes } from "./codex-modes.js";
import {
	type HostedCredential,
	harnessName,
	hostedAgentProblem,
	itemHarnessProblem,
	itemProfileProblem,
	listedHarness,
	machineHarness,
	machinePayerProblem,
	subtaskHarnessProblem,
	worksWithoutAsking,
} from "./harnesses.js";

// Places and credentials

const profile = (id: SandboxProfileId, own: Partial<SandboxProfile> = {}): SandboxProfile => ({
	id,
	name: ISOLATION_NAMES[PROFILE_ISOLATION[id]],
	summary: "",
	layers: [],
	approval: PROFILE_ISOLATION[id] === "strict" ? "auto" : "full",
	commandNetwork: PROFILE_ISOLATION[id] === "open",
	commandsCanReadAccessToken: PROFILE_ISOLATION[id] === "open",
	available: true,
	...own,
});

type Hosted = Place & { kind: "hosted" };
/** A hosted deployment whose Open profiles can use the account's plans and keys; Strict takes Windlass only. */
const hosted: Hosted = {
	kind: "hosted",
	egress: "open",
	profiles: [profile("e2b"), profile("e2b-open", { platformKeys: true }), profile("daytona", { platformKeys: true })],
};
const hostedNoRelay: Hosted = { kind: "hosted", egress: "open", profiles: [profile("e2b"), profile("e2b-open")] };

const everything: Credentials = { chatgpt: true, keys: ["openai", "anthropic"], plans: ["openai", "anthropic"] };
const chatgptOnly: Credentials = { chatgpt: true, keys: [] };
const keysOnly: Credentials = { chatgpt: false, keys: ["openai", "anthropic"] };

interface MachineOptions {
	agents?: Exclude<HarnessId, "windlass">[];
	signedIn?: boolean;
	strictAllowed?: boolean;
	codexChecked?: boolean;
	codexMethod?: boolean;
	unknown?: boolean;
	commandSandbox?: boolean;
	egress?: MachineSummary["egress"];
	warnings?: MachineSummary["warnings"];
	keys?: ModelProvider[];
	plans?: PlanProvider[];
}

/** A machine as the Machines page lists it: a runner's report through the server's `machineProfiles` and `listedHarness`. */
function machineOf(name: string, options: MachineOptions = {}): MachineSummary {
	const {
		agents = ["claude", "opencode", "codex"],
		signedIn = true,
		strictAllowed = true,
		codexChecked = true,
		codexMethod = true,
		unknown = false,
		commandSandbox = true,
		egress = "open",
		warnings = [],
		keys = [],
		plans = [],
	} = options;
	const signIn = unknown ? ("unknown" as const) : signedIn ? ("token" as const) : ("none" as const);
	const base = { adapter: "a", image: "i", keyRelay: true as const, signIn };
	const raw = {
		claude: { ...base, id: "claude" as const },
		opencode: { ...base, id: "opencode" as const, machineProviders: signedIn ? ["anthropic"] : [] },
		codex: {
			...base,
			id: "codex" as const,
			...(signedIn && codexMethod && { method: "chatgpt" as const }),
			modes: reportedCodexModes(codexChecked),
		},
	};
	// The runner always allows Open, and the server refuses a report that does not (runner/control.ts).
	const allowedProfiles: MachineSummary["allowedProfiles"] = strictAllowed
		? ["docker-hardened", "docker-windlass-sandbox"]
		: ["docker-hardened"];
	const sandbox = commandSandbox
		? { ok: true as const }
		: { ok: false as const, reason: "Bubblewrap could not start." };
	return {
		machineId: name,
		name,
		os: "linux",
		arch: "x64",
		runnerVersion: "9.9.9",
		status: "online",
		since: 0,
		agents: 0,
		sandboxes: [],
		commandSandbox: sandbox,
		freeDiskBytes: 100 * 2 ** 30,
		slots: { max: 4, unit: { cpus: 2, memoryBytes: 4 * 2 ** 30, pids: 512 }, busy: 0, queued: 0 },
		sendSecrets: true,
		egress,
		allowedProfiles,
		warnings,
		profiles: machineProfiles(name, {
			docker: { ok: true },
			commandSandbox: sandbox,
			allowedProfiles,
			egress,
		} as never),
		harnesses: agents.map(id => listedHarness(raw[id], keys, plans)),
	};
}

const machines = {
	ready: machineOf("ready"),
	strictDenied: machineOf("strict-denied", { strictAllowed: false }),
	codexUnchecked: machineOf("codex-unchecked", { codexChecked: false }),
	noCommandSandbox: machineOf("no-command-sandbox", { commandSandbox: false, codexChecked: false }),
	noClaude: machineOf("no-claude", { agents: ["opencode", "codex"] }),
	signedOut: machineOf("signed-out", { signedIn: false }),
	signedOutKeys: machineOf("signed-out-keys", { signedIn: false, keys: ["openai", "anthropic"] }),
	signedOutPlans: machineOf("signed-out-plans", { signedIn: false, plans: ["openai", "anthropic"] }),
	signInUnknown: machineOf("sign-in-unknown", { unknown: true }),
	codexMethodUnknown: machineOf("codex-method-unknown", { codexMethod: false }),
	noNetwork: machineOf("no-network", { egress: "none" }),
	outdated: machineOf("outdated", { warnings: [{ kind: "outdated" }] }),
};
const on = (machine: MachineSummary): Place => ({ kind: "machine", machine });

// The matrix

const cell = (result: Availability) => (result.ok ? "yes" : result.code);

function table(role: Role, places: Place[], credentials: Credentials): string[] {
	const columns = places.flatMap(place =>
		(place.kind === "hosted" ? place.profiles : place.machine.profiles).map(p => ({
			place,
			profile: p.id,
			label:
				place.kind === "hosted"
					? `Hosted ${isolationName(p.id)} (${p.id})`
					: `${machineLabel(place.machine)} ${isolationName(p.id)}`,
		})),
	);
	return [
		`| ${role} | ${columns.map(c => c.label).join(" | ")} |`,
		`| --- | ${columns.map(() => "---").join(" | ")} |`,
		...HARNESS_IDS.map(
			agent =>
				`| ${agent} | ${columns
					.map(c => cell(availability({ agent, role, place: c.place, profile: c.profile, credentials })))
					.join(" | ")} |`,
		),
		"",
	];
}

const SECTIONS: [string, Place[], Credentials][] = [
	["Hosted, ChatGPT plan, OpenAI and Anthropic keys and plans", [hosted], everything],
	["Hosted, ChatGPT plan only", [hosted], chatgptOnly],
	["Hosted where no profile can use plans or keys, keys only", [hostedNoRelay], keysOnly],
	["Machines: ready; owner has not allowed Strict", [machines.ready, machines.strictDenied].map(on), everything],
	[
		`Machines: ${harnessName("codex")}'s sandbox not checked; no command sandbox; runner started without ${harnessName("claude")}`,
		[machines.codexUnchecked, machines.noCommandSandbox, machines.noClaude].map(on),
		everything,
	],
	[
		"Machines, agents signed out: nothing connected; keys; plans",
		[machines.signedOut, machines.signedOutKeys, machines.signedOutPlans].map(on),
		everything,
	],
	[
		`Machines: sign-in could not be checked; ${harnessName("codex")} signed in by a method the runner did not report`,
		[machines.signInUnknown, machines.codexMethodUnknown].map(on),
		everything,
	],
	["Machines: no network; runner too old", [machines.noNetwork, machines.outdated].map(on), everything],
];

/** The roles with a table of their own: the other steps of a Plan-first item answer as the planner does. */
const TABLE_ROLES: Role[] = ["session", "quick", "part", "planner"];

function rendered(): string {
	const lines = [
		"# What `availability` decides",
		"",
		"Written by availability.test.ts (UPDATE_GOLDEN=1). `yes`, or the code of the rule that refuses. A session here has",
		"no repository; every other kind of work has one.",
		"",
	];
	for (const [heading, places, credentials] of SECTIONS) {
		lines.push(`## ${heading}`, "");
		for (const role of TABLE_ROLES) lines.push(...table(role, places, credentials));
	}
	lines.push("## Notes on what is allowed", "", "| agent | work | place | notes |", "| --- | --- | --- | --- |");
	for (const agent of HARNESS_IDS)
		for (const role of ["session", "quick", "part"] as const)
			for (const [label, place, id] of [
				["Hosted Open", hosted, "e2b-open"],
				["machine Open", on(machines.ready), "docker-hardened"],
				["machine Strict", on(machines.ready), "docker-windlass-sandbox"],
			] as const) {
				const result = availability({ agent, role, place, profile: id, credentials: everything });
				if (result.ok)
					lines.push(
						`| ${agent} | ${role} | ${label} | ${result.notes.map(n => n.code + (n.confirm ? " (confirm)" : "")).join(", ") || "none"} |`,
					);
			}
	lines.push("", "## Profiles when none is named, the one taken first", "");
	lines.push(
		"| agent | work | Hosted | ready | strict-denied | codex-unchecked |",
		"| --- | --- | --- | --- | --- | --- |",
	);
	for (const agent of HARNESS_IDS)
		for (const role of ["session", "quick"] as const)
			lines.push(
				`| ${agent} | ${role} | ${[hosted, ...[machines.ready, machines.strictDenied, machines.codexUnchecked].map(on)]
					.map(place => availableProfiles({ agent, role, place, credentials: everything }).join(", ") || "none")
					.join(" | ")} |`,
			);
	return lines.join("\n") + "\n";
}

test("the matrix is the committed one", () => {
	const golden = new URL("./availability.golden.md", import.meta.url);
	const now = rendered();
	if (process.env.UPDATE_GOLDEN) writeFileSync(golden, now);
	assert.equal(now, readFileSync(golden, "utf8"));
});

// Today's rules

const ROLE_CODES = ["role_is_windlass_only", "agent_quick_only", "agent_sessions_only"];
/** Rules that answer before an agent's profile is looked at. */
const EARLIER = [
	...ROLE_CODES,
	"runner_outdated",
	"runner_signing_disabled",
	"machine_not_connected",
	"machine_lacks_agent",
];
const PAYER_CODES = ["nothing_pays", "not_signed_in", "sign_in_unknown", "model_not_payable"];
const MACHINE_PROFILES: SandboxProfileId[] = ["docker-hardened", "docker-windlass-sandbox"];

const part = (agent: HarnessId, id: SandboxProfileId) =>
	({
		key: "t",
		title: "t",
		brief: "",
		acceptance: [],
		dependsOn: [],
		owns: [],
		budget: { tokens: 1 },
		agent: { harness: agent },
		needs: { profile: id },
	}) as never;

const hostedList = (credentials: Credentials): HostedCredential[] => [
	...credentials.keys.map(provider => ({ provider, checkedAt: 0 })),
	...(credentials.plans ?? []).map(provider => ({ provider, checkedAt: 0, plan: true as const })),
];

const placed = (chosen: ReturnType<typeof choosePlacement>) => "decision" in chosen;

test("it decides as today's rules do", () => {
	const differences: string[] = [];
	let compared = 0;
	const same = (rule: string, where: string, ask: Ask, today: boolean, ours: boolean) => {
		compared++;
		if (today !== ours)
			differences.push(
				`${rule}: ${ask.agent} ${ask.role} ${where} ${ask.profile ?? ""}: today ${today ? "allows" : "refuses"}, availability ${ours ? "allows" : "refuses"}`,
			);
	};
	const not = (result: Availability, codes: string[]) => result.ok || !codes.includes(result.code);

	for (const [name, machine] of Object.entries(machines)) {
		const place = on(machine);
		for (const agent of HARNESS_IDS) {
			const entry = machineHarness(agent) && machine.harnesses?.find(h => h.id === agent);
			for (const id of MACHINE_PROFILES) {
				const ask = (role: Role): Ask => ({ agent, role, place, profile: id, credentials: everything });
				const quick = availability(ask("quick"));
				const built = availability(ask("part"));

				same("itemHarnessProblem", name, ask("quick"), itemHarnessProblem(agent) === null, not(quick, ROLE_CODES));
				same("subtaskHarnessProblem", name, ask("part"), subtaskHarnessProblem(agent) === null, not(built, ROLE_CODES));
				if (not(quick, EARLIER))
					same(
						"itemProfileProblem",
						name,
						ask("quick"),
						itemProfileProblem(agent, id) === null,
						not(quick, ["agent_needs_isolation"]),
					);
				if (entry && (quick.ok || PAYER_CODES.includes(quick.code)))
					same(
						"machinePayerProblem",
						name,
						ask("quick"),
						machinePayerProblem(entry, undefined, entry.platformKeys ?? [], machine.name) === null,
						quick.ok,
					);
				if (quick.ok)
					same(
						"worksWithoutAsking",
						name,
						ask("quick"),
						worksWithoutAsking(agent, id),
						quick.notes.some(n => n.code === "works_without_asking"),
					);
				const run = resolveRun(
					{ item: { place: { machine: machine.machineId }, harness: agent, machineProfile: id } },
					"builder",
				);
				same("checkRunPlace", name, ask("quick"), !checkRunPlace(run, [machine]).wait, quick.ok);
				same(
					"choosePlacement",
					name,
					ask("part"),
					placed(
						choosePlacement(
							part(agent, id),
							{ preferred: { kind: "machine", machineId: machine.machineId }, alternatives: [] },
							{ machines: plannerMachines([machine]), hostedProfiles: [], hostedCredentials: hostedList(everything) },
						),
					),
					built.ok,
				);
				if (built.ok || built.code === "agent_needs_isolation" || !EARLIER.includes(built.code))
					same(
						"agentProfileProblem",
						name,
						ask("part"),
						agentProfileProblem(part(agent, id)) === null,
						not(built, ["agent_needs_isolation"]),
					);
			}
		}
	}

	const hostedPlaces: [string, Hosted, Credentials][] = [
		["hosted, everything", hosted, everything],
		["hosted, ChatGPT only", hosted, chatgptOnly],
		["hosted, keys only", hosted, keysOnly],
		["hosted without a relay, keys only", hostedNoRelay, keysOnly],
	];
	for (const [name, place, credentials] of hostedPlaces) {
		const keyProfiles = place.profiles.filter(p => p.available && p.platformKeys).map(p => p.id);
		for (const agent of HARNESS_IDS) {
			const acp = machineHarness(agent);
			for (const { id } of place.profiles) {
				const ask = (role: Role): Ask => ({ agent, role, place, profile: id, credentials });
				const quick = availability(ask("quick"));
				const built = availability(ask("part"));
				if (not(quick, ROLE_CODES))
					same(
						"itemProfileProblem",
						name,
						ask("quick"),
						itemProfileProblem(agent, id) === null,
						not(quick, ["agent_needs_isolation"]),
					);
				if (quick.ok)
					same(
						"worksWithoutAsking",
						name,
						ask("quick"),
						worksWithoutAsking(agent, id),
						quick.notes.some(n => n.code === "works_without_asking"),
					);
				if (not(built, EARLIER))
					same(
						"agentProfileProblem",
						name,
						ask("part"),
						agentProfileProblem(part(agent, id)) === null,
						not(built, ["agent_needs_isolation"]),
					);
				same(
					"choosePlacement",
					name,
					ask("part"),
					placed(
						choosePlacement(
							part(agent, id),
							{ preferred: { kind: "hosted" }, alternatives: [] },
							{
								machines: [],
								hostedProfiles: place.profiles.filter(p => p.available).map(p => p.id),
								keyProfiles,
								hostedCredentials: hostedList(credentials),
								hostedEgress: place.egress,
							},
						),
					),
					built.ok,
				);
			}
			// The picker's rule is for the agent on Hosted, whichever profile.
			if (acp) {
				const ask: Ask = { agent, role: "session", place, credentials };
				same(
					"hostedAgentProblem",
					name,
					ask,
					hostedAgentProblem(acp.id, hostedList(credentials), keyProfiles.length > 0, true) === null,
					availability(ask).ok,
				);
			}
		}
	}

	assert.deepEqual(differences, []);
	assert.ok(compared > 600, `only ${compared} comparisons ran`);
});

// Sentences

test("a refusal is one sentence and what to do about it", () => {
	const strict = availability({
		agent: "claude",
		role: "quick",
		place: on(machines.ready),
		profile: "docker-windlass-sandbox",
		credentials: everything,
	});
	assert.deepEqual(strict, {
		ok: false,
		code: "agent_needs_isolation",
		message: `${harnessName("claude")} runs only in Open isolation on “ready”.`,
		fix: { text: "Choose Open isolation.", where: "here" },
	});

	const missing = availability({
		agent: "claude",
		role: "session",
		place: on(machines.noClaude),
		credentials: everything,
	});
	assert.deepEqual(missing, {
		ok: false,
		code: "machine_lacks_agent",
		message: `The runner on “no-claude” was not started with ${harnessName("claude")}.`,
		fix: { text: "Restart it with --harness claude added.", where: "machine-shell" },
	});

	const denied = availability({
		agent: "codex",
		role: "session",
		place: on(machines.strictDenied),
		profile: "docker-windlass-sandbox",
		credentials: everything,
	});
	assert.equal(denied.ok, false);
	assert.equal(
		!denied.ok && denied.fix?.text,
		"Restart the runner with --allow-profile docker-windlass-sandbox, or choose another isolation.",
	);

	// An agent a plan pays for is connected on Connections; OpenCode signs in on the machine.
	const unpaid = (agent: HarnessId) =>
		availability({
			agent,
			role: "quick",
			place: on(machines.signedOut),
			profile: "docker-hardened",
			credentials: everything,
		});
	assert.equal(cell(unpaid("claude")), "nothing_pays");
	assert.equal(cell(unpaid("opencode")), "not_signed_in");
	const opencode = unpaid("opencode");
	assert.equal(
		!opencode.ok && opencode.fix?.text,
		"On that machine, run: docker exec -it windlass-runner windlass-runner login opencode",
	);

	const setup = availability({ agent: "claude", role: "setup", place: hosted, credentials: everything });
	assert.equal(!setup.ok && setup.message, "Windlass does the repository setup for now, whatever agent builds.");
});

test("what pays for Windlass is judged against its model, wherever it runs, in one sentence that names a way to pay", () => {
	const name = harnessName("windlass");
	const ask = (credentials: Credentials, model?: string, place: Place = hosted): Ask => ({
		agent: "windlass",
		role: "quick",
		place,
		credentials,
		...(model && { model }),
	});
	const said = (verdict: Availability) => (verdict.ok ? "yes" : refusalText(verdict));
	// No model asked is the account's default, which anything connected pays for.
	assert.equal(said(availability(ask(keysOnly))), "yes");
	assert.equal(said(availability(ask(chatgptOnly))), "yes");
	// Its own models run on the ChatGPT plan; a `provider/…` model on that provider's key.
	assert.equal(said(availability(ask(chatgptOnly, "gpt-5.5"))), "yes");
	assert.equal(said(availability(ask(keysOnly, "anthropic/claude-sonnet-5"))), "yes");
	assert.equal(
		said(availability(ask(keysOnly, "gpt-5.5"))),
		`Nothing connected can pay for gpt-5.5 with ${name}. Connect your ChatGPT plan on Connections, or choose a model of one of your keys.`,
	);
	assert.equal(
		said(availability(ask(chatgptOnly, "google/gemini-3-pro"))),
		`Nothing connected can pay for google/gemini-3-pro with ${name}. Add a key for its provider on Connections, or choose another model.`,
	);
	// Nothing connected: the ChatGPT plan or any key would do, whatever the model (a Claude plan never pays for Windlass).
	const nothing: Credentials = { chatgpt: false, keys: [] };
	for (const model of [undefined, "gpt-5.5", "openai/gpt-5.5"]) {
		const verdict = availability(ask(nothing, model, on(machines.ready)));
		assert.equal(!verdict.ok && verdict.code, "windlass_not_connected");
		assert.equal(
			said(verdict),
			`Nothing connected can pay for ${name}. Connect your ChatGPT plan or add a key on Connections.`,
		);
		assert.equal(windlassRefusal(nothing, model), said(verdict));
	}
	// Not judged where the caller does not say what the account connected (a machine's report, a demo).
	assert.equal(said(availability(ask({ keys: [] }, "gpt-5.5", on(machines.ready)))), "yes");
	assert.equal(windlassRefusal({ keys: [] }, "anthropic/claude-sonnet-5"), null);
});

test("the ChatGPT sign-in pays for Windlass where the user may pay with it: launch, turn and plan approval say the same", () => {
	const name = harnessName("windlass");
	const signIn = (connected: boolean, plansAllowed = true) => ({ connected, plansAllowed });
	const said = (verdict: Availability) => (verdict.ok ? "yes" : refusalText(verdict));
	const launch = (
		paying: Parameters<typeof windlassCredentials>[0],
		role: Role,
		model?: string,
		place: Place = hosted,
	) =>
		availability({
			agent: "windlass",
			role,
			place,
			credentials: windlassCredentials(paying, place.kind === "machine", true),
			...(model && { model }),
		});
	// `WLP_PLAN_USERS` leaves this user out: their sign-in pays on their machine, not on Hosted, and they hear why.
	const excluded = { credentials: [], chatgpt: signIn(true, false) };
	const off = launch(excluded, "session");
	assert.equal(!off.ok && off.code, "chatgpt_plan_off");
	assert.equal(
		said(off),
		`Your ChatGPT plan isn't enabled for hosted runs on this account. Run ${name} on your own machine, or add a key on Connections.`,
	);
	assert.equal(said(launch(excluded, "session", "gpt-5.5", on(machines.ready))), "yes");
	// With a key, its models would do on Hosted.
	const withKey = {
		credentials: [{ provider: "openai" as const, checkedAt: 1, models: ["gpt-5.5"] }],
		chatgpt: signIn(true, false),
	};
	assert.match(said(launch(withKey, "session", "gpt-5.5")), /or choose a model of one of your keys\.$/);
	assert.equal(said(launch(withKey, "session", "openai/gpt-5.5")), "yes");
	// The turn says what launch says, from the same credentials (agent-session.ts asks `windlassRefusal`).
	assert.equal(
		windlassRefusal(windlassCredentials(excluded, false, true), "gpt-5.5"),
		said(launch(excluded, "session", "gpt-5.5")),
	);

	// Windlass named on an account whose only connection is a Claude plan: Windlass is refused, never swapped.
	const claudeOnly = {
		credentials: [{ provider: "anthropic" as const, plan: true as const, checkedAt: 1 }],
		chatgpt: signIn(false),
	};
	assert.equal(
		said(launch(claudeOnly, "quick")),
		`Nothing connected can pay for ${name}. Connect your ChatGPT plan or add a key on Connections.`,
	);

	// Where plans may not pay (on Hosted, a user `WLP_PLAN_USERS` leaves out) and no ChatGPT plan is connected, the
	// plan is never offered for Hosted: a machine pays with it, so that is offered, the sign-in with it.
	const plansOff = (credentials: Parameters<typeof windlassCredentials>[0]["credentials"]) => ({
		credentials,
		chatgpt: signIn(false, false),
	});
	assert.equal(
		said(launch(plansOff([]), "quick")),
		`Nothing connected can pay for ${name}. Add a key on Connections, or connect your ChatGPT plan and run ${name} on your own machine.`,
	);
	const offWithKey = plansOff([{ provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] }]);
	assert.equal(
		said(launch(offWithKey, "quick", "gpt-5.5")),
		`Nothing connected can pay for gpt-5.5 with ${name}. Choose a model of one of your keys, or connect your ChatGPT plan and run ${name} on your own machine.`,
	);
	// Only a Claude plan connected: it pays for no Windlass model, so the sentence is the same.
	const claudePlanOff = plansOff([{ provider: "anthropic" as const, plan: true as const, checkedAt: 1 }]);
	assert.match(
		said(launch(claudePlanOff, "quick")),
		/or connect your ChatGPT plan and run Windlass on your own machine\.$/,
	);
	// A deployment without machines offers none.
	const noMachines = (paying: Parameters<typeof windlassCredentials>[0], model?: string) =>
		windlassRefusal(windlassCredentials(paying, false, false), model);
	assert.equal(noMachines(plansOff([])), `Nothing connected can pay for ${name}. Add a key on Connections.`);
	assert.equal(
		noMachines(offWithKey, "gpt-5.5"),
		`Nothing connected can pay for gpt-5.5 with ${name}. Choose a model of one of your keys.`,
	);
	assert.equal(
		noMachines(excluded),
		"Your ChatGPT plan isn't enabled for hosted runs on this account. Add a key on Connections.",
	);
	assert.equal(
		noMachines(withKey, "gpt-5.5"),
		"Your ChatGPT plan isn't enabled for hosted runs on this account. Choose a model of one of your keys.",
	);
	// On their machine the ChatGPT plan may pay for Windlass, so it is offered there.
	assert.match(said(launch(plansOff([]), "quick", undefined, on(machines.ready))), /Connect your ChatGPT plan/);

	// A Plan-first item's planner is the session made when it is filed: its model is judged then.
	const keyOnly = {
		credentials: [{ provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] }],
		chatgpt: signIn(false),
	};
	assert.equal(
		said(launch(keyOnly, "planner", "gpt-5.5")),
		`Nothing connected can pay for gpt-5.5 with ${name}. Connect your ChatGPT plan on Connections, or choose a model of one of your keys.`,
	);

	// A Windlass part on a machine with a model nothing pays for is refused when the plan is approved.
	const windlassPart = {
		...(part("windlass", "docker-hardened") as object),
		agent: { harness: "windlass", model: "google/gemini-3-pro" },
	};
	const approve = (chatgpt?: ReturnType<typeof signIn>) =>
		choosePlacement(
			windlassPart as never,
			{ preferred: { kind: "machine", machineId: machines.ready.machineId }, alternatives: [] },
			{
				machines: plannerMachines([machines.ready]),
				hostedProfiles: [],
				hostedCredentials: [],
				...(chatgpt && { connections: { credentials: [], chatgpt, machines: [], hosted: [] } }),
			},
		);
	const refused = approve(signIn(true));
	assert.equal(
		"refused" in refused && refused.refused,
		`Nothing connected can pay for google/gemini-3-pro with ${name}. Add a key for its provider on Connections, or choose another model.`,
	);
	// Not judged where the inventory does not say what the account connected (the web's plan view, the demo).
	assert.ok("decision" in approve());
});

test("without a profile it takes the agent's own default, else says why not", () => {
	const quick = (agent: HarnessId, machine: MachineSummary) =>
		availability({ agent, role: "quick", place: on(machine), credentials: everything });
	const codex = quick("codex", machines.ready);
	assert.equal(codex.ok && codex.profile, "docker-windlass-sandbox");
	const unchecked = quick("codex", machines.codexUnchecked);
	assert.equal(unchecked.ok && unchecked.profile, "docker-hardened");
	// "It needs Open" says nothing when Open is what cannot be used.
	assert.equal(cell(quick("claude", machines.signedOut)), "nothing_pays");
});

test("a work item's place says the rule and what to do, not a list of things to check", () => {
	const claude = harnessName("claude");
	const strict = `${claude} runs only in Open isolation on “ready”. Choose Open isolation.`;
	const run = resolveRun(
		{ item: { place: { machine: "ready" }, harness: "claude", machineProfile: "docker-windlass-sandbox" } },
		"builder",
	);
	const refusedStrict = checkRunPlace(run, [machines.ready]);
	assert.equal(refusedStrict.wait, strict);
	// No wait cures it, so a filing that chose it is refused with the same sentence.
	assert.deepEqual(refusedStrict.refusal, { code: "bad_input", message: strict });
	// What may change on its own is waited for: the owner allowing Strict, a machine that has no network.
	const denied = resolveRun(
		{ item: { place: { machine: "strict-denied" }, harness: "codex", machineProfile: "docker-windlass-sandbox" } },
		"builder",
	);
	assert.equal(checkRunPlace(denied, [machines.strictDenied]).refusal, undefined);
	assert.equal(
		placeProblem({ place: { machine: "ready" }, harness: "claude", machineProfile: "docker-windlass-sandbox" }, [
			machines.ready,
		]),
		strict,
	);
	// A machine whose runner was not started with the agent says so, with the flag to add.
	const missing = resolveRun({ item: { place: { machine: "no-claude" }, harness: "claude" } }, "builder");
	assert.equal(
		checkRunPlace(missing, [machines.noClaude]).wait,
		`The runner on “no-claude” was not started with ${claude}. Restart it with --harness claude added.`,
	);
	assert.equal(
		placeProblem({ place: "any-machine", harness: "claude" }, [machines.noClaude, machines.outdated]),
		`None of your machines can run this. The runner on “no-claude” was not started with ${claude}. Restart it with --harness claude added.`,
	);
	assert.equal(placeProblem({ place: "any-machine", harness: "claude" }, [machines.noClaude, machines.ready]), null);
});

test("a part of an agent with a sandbox of its own runs wherever its Quick item may: in Open unless its sandbox is chosen", () => {
	const place = (id?: SandboxProfileId) =>
		choosePlacement(
			{
				...(part("codex", "docker-hardened") as object),
				...(id ? { needs: { profile: id } } : { needs: {} }),
			} as never,
			{ preferred: { kind: "machine", machineId: machines.ready.machineId }, alternatives: [] },
			{ machines: plannerMachines([machines.ready]), hostedProfiles: [], hostedCredentials: [] },
		);
	// Open first, where its work and its checks have the network, as before. The platform runs its checks in its own
	// command sandbox in Strict (platform-checks.ts), so Strict, chosen, is no reason to refuse.
	const first = place();
	assert.equal("decision" in first && first.decision?.profile, "docker-hardened");
	const open = place("docker-hardened");
	assert.equal("decision" in open && open.decision?.profile, "docker-hardened");
	const strict = place("docker-windlass-sandbox");
	assert.equal("decision" in strict && strict.decision?.profile, "docker-windlass-sandbox");
	const quick = availability({ agent: "codex", role: "quick", place: on(machines.ready), credentials: everything });
	assert.equal(quick.ok && quick.profile, "docker-windlass-sandbox");
	const repair = availability({ agent: "codex", role: "repair", place: on(machines.ready), credentials: everything });
	assert.equal(repair.ok && repair.profile, "docker-hardened");
	const chosen = availability({
		agent: "codex",
		role: "repair",
		place: on(machines.ready),
		credentials: everything,
		profile: "docker-windlass-sandbox",
	});
	assert.ok(chosen.ok && chosen.notes.some(note => note.code === "checks_sandboxed"));
});

test("an agent that can file a review reviews, where it can build", () => {
	const review = (agent: HarnessId, machine: MachineSummary) =>
		cell(availability({ agent, role: "reviewer", place: on(machine), credentials: everything }));
	assert.deepEqual(
		HARNESS_IDS.map(agent => review(agent, machines.ready)),
		HARNESS_IDS.map(() => "yes"),
	);
	// Nobody watches a review either: the agent must be paid for there already.
	assert.equal(review("claude", machines.signedOut), "nothing_pays");
});

test("an agent that can file a plan review checks plans, and one that builds parts writes the summary, where it can run", () => {
	for (const role of ["critic", "summary"] as const) {
		const step = (agent: HarnessId, machine: MachineSummary) =>
			cell(availability({ agent, role, place: on(machine), credentials: everything }));
		assert.deepEqual(
			HARNESS_IDS.map(agent => step(agent, machines.ready)),
			HARNESS_IDS.map(() => "yes"),
			role,
		);
		// Nobody watches either step: the agent must be paid for there already.
		assert.equal(step("claude", machines.signedOut), "nothing_pays", role);
		assert.equal(step("opencode", machines.signedOut), "not_signed_in", role);
	}
	// On Hosted, a Claude plan pays for Claude Code's critic where nothing pays for Windlass.
	const claudePlan: Credentials = { keys: [], plans: ["anthropic"], chatgpt: false };
	assert.equal(cell(availability({ agent: "claude", role: "critic", place: hosted, credentials: claudePlan })), "yes");
	assert.equal(
		cell(availability({ agent: "windlass", role: "critic", place: hosted, credentials: claudePlan })),
		"windlass_not_connected",
	);
});

test("an agent that builds Plan-first parts plans the items it builds, where it can build", () => {
	const plan = (agent: HarnessId, machine: MachineSummary) =>
		cell(availability({ agent, role: "planner", place: on(machine), credentials: everything }));
	assert.deepEqual(
		HARNESS_IDS.map(agent => plan(agent, machines.ready)),
		HARNESS_IDS.map(() => "yes"),
	);
	// Nobody watches planning: the agent must be paid for there already.
	assert.equal(plan("claude", machines.signedOut), "nothing_pays");
});

test("a session judges what pays for Windlass's model before the model: a ChatGPT model with plans off is refused for that", async () => {
	const { ModelProblem, chosenModel, unpaidPlanModels } = await import("../account-models.js");
	// The ordinary account: a ChatGPT sign-in, plans off on Hosted, an Anthropic key.
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	const credentials = windlassCredentials(
		{ credentials: [key], chatgpt: { connected: true, plansAllowed: false } },
		false,
		true,
	);
	const listed = unpaidPlanModels(false, false, [key])!;
	assert.equal(listed.defaultModel, "anthropic/claude-sonnet-5");
	// Not signed out: the sign-in is there, and cannot pay here.
	assert.equal(listed.source, "plans-off");
	assert.ok(!listed.models.some(m => m.id === "gpt-6.1-sol"));
	// The list alone would say the ChatGPT model is not offered; payment is judged first and says why.
	assert.throws(() => chosenModel(listed, "gpt-6.1-sol"), ModelProblem);
	assert.equal(
		windlassLaunchRefusal(credentials, listed, "gpt-6.1-sol"),
		"Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or choose a model of one of your keys.",
	);
	// Nothing asked: this place's default, the key's model, runs.
	assert.equal(windlassLaunchRefusal(credentials, listed, undefined), null);
	assert.equal(windlassLaunchRefusal(credentials, listed, "anthropic/claude-sonnet-5"), null);
	// On a machine the sign-in pays: the account's own list stands.
	assert.equal(unpaidPlanModels(false, true, [key]), null);
	// Where payment is not judged (the demo, a build), nothing is refused here.
	assert.equal(windlassLaunchRefusal(null, listed, "gpt-6.1-sol"), null);
});

test("a Windlass part with no model of its own is judged on the default of the place it lands on", async () => {
	const { standInModels, unpaidPlanModels } = await import("../account-models.js");
	const { windlassModels } = await import("./harnesses.js");
	// The ordinary account: a ChatGPT sign-in, plans off on Hosted, one Anthropic key; a Plan-first part naming no model.
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	const account = windlassModels(
		{ ...standInModels("unavailable"), source: "account", fetchedAt: 1, standIn: undefined },
		[key],
	);
	assert.equal(account.defaultModel, "gpt-6.1-sol");
	const task = {
		...(part("windlass", "docker-hardened") as object),
		needs: {},
		resolved: resolveRun({ item: { harness: "windlass", place: "hosted" } }, "part"),
	} as never;
	const place = (models: Parameters<typeof choosePlacement>[2]["models"]) =>
		choosePlacement(
			task,
			{ preferred: { kind: "hosted" }, alternatives: [] },
			{
				machines: [],
				hostedProfiles: ["docker-hardened"],
				hostedCredentials: [key],
				connections: {
					credentials: [key],
					chatgpt: { connected: true, plansAllowed: false },
					machines: [],
					hosted: [],
				},
				models,
			},
		);
	// On Hosted the part runs the key's model, the default `makeSession` gives there, and is placed.
	const hosted = unpaidPlanModels(false, false, [key])!;
	assert.equal(hosted.defaultModel, "anthropic/claude-sonnet-5");
	const placed = place({ windlass: account, windlassHosted: hosted });
	assert.ok("decision" in placed && placed.decision, JSON.stringify(placed));
	// Judged on the account's default instead (the ChatGPT model, which nothing pays for here), it would be refused.
	const unplaced = place({ windlass: account });
	assert.ok("refused" in unplaced && /isn't enabled for hosted runs/.test(String(unplaced.refused)));
});

test("a part refused for good at review waits for nothing, whether or not its agent can run", () => {
	const review = (needs: object, credentials: HostedCredential[]) => {
		const task = { ...(part("windlass", "docker-hardened") as object), needs } as never as Parameters<
			typeof reviewPart
		>[0];
		reviewPart(task, undefined, { kind: "hosted" }, false, {
			machines: [],
			hostedProfiles: ["docker-hardened"],
			hostedCredentials: credentials,
			hostedEgress: "restricted",
			connections: { credentials, chatgpt: { connected: false, plansAllowed: true }, machines: [], hosted: [] },
		});
		return task;
	};
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	// Open network asked where Hosted is restricted: a problem the owner decides, and no wait beside it.
	const egress = review({ egress: "open" }, [key]);
	assert.match(String(egress.placementProblem), /restricted network access/);
	assert.equal(egress.placementCannotRun, undefined);
	assert.equal(egress.placementWait, undefined);
	// Nothing pays for Windlass here: it cannot run, and still waits for nothing.
	const unpaid = review({}, []);
	assert.match(String(unpaid.placementProblem), /Nothing connected can pay for Windlass/);
	assert.equal(unpaid.placementCannotRun, true);
	assert.equal(unpaid.placementWait, undefined);
});

test("a saved model and effort that a place's list does not take give way there; one chosen for the item is judged", async () => {
	const { standInModels, unpaidPlanModels, checkItemEffort } = await import("../account-models.js");
	const { windlassModels } = await import("./harnesses.js");
	const { partRun, runAtPlace, runFor } = await import("../factory/resolve-run.js");
	// The ordinary account: a ChatGPT sign-in, plans off on Hosted, one Anthropic key. Its saved default is a ChatGPT
	// model with an effort, natural for someone who runs Windlass on their machine.
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	const account = windlassModels(
		{ ...standInModels("unavailable"), source: "account", fetchedAt: 1, standIn: undefined },
		[key],
	);
	const hosted = unpaidPlanModels(false, false, [key])!;
	const saved = { model: "gpt-6.1-sol", effort: "high" };
	for (const layer of ["account", "repository"] as const) {
		const context = { [layer]: saved, item: { place: "hosted" as const } };
		// The run at the place (`runFor`): the saved model goes, and the effort saved with it.
		const run = runFor(context, "builder", hosted, "hosted");
		assert.deepEqual([run.model, run.effort], [null, null], layer);
		// The same rule on a run whose layers are gone (`runAtPlace`) agrees.
		const stored = runAtPlace(resolveRun(context, "builder"), hosted);
		assert.deepEqual([stored.model, stored.effort], [null, null], layer);
		// On a machine the sign-in pays: the saved model and effort run as saved.
		const there = runFor({ [layer]: saved, item: { place: { machine: "m" } } }, "builder", account, "machine");
		assert.deepEqual([there.model, there.effort], ["gpt-6.1-sol", "high"], layer);
	}
	// A saved effort alone, which the key's model does not take, is dropped, not refused.
	const effortOnly = runFor({ account: { effort: "high" } }, "builder", hosted, "hosted");
	assert.equal(effortOnly.effort, null);
	// An effort the person chose for this item stays, and launch refuses it in words.
	const chosen = runAtPlace(resolveRun({ account: saved, item: { effort: "high" } }, "builder"), hosted);
	assert.equal(chosen.effort, "high");
	assert.throws(() => checkItemEffort(hosted, hosted.defaultModel, chosen.effort, false), /takes no reasoning effort/);

	// A feature on the machine whose part the plan puts on Hosted: the saved model gives way to Hosted's default, and
	// the part is placed; the same model named for the part is judged, and refused.
	const connections = {
		credentials: [key],
		chatgpt: { connected: true, plansAllowed: false },
		machines: [],
		hosted: [],
	};
	const feature = { account: saved, item: { place: { machine: "m_mac" } } };
	const place = (agent?: object) => {
		const task = {
			...(part("windlass", "docker-hardened") as object),
			needs: {},
			place: { prefer: "hosted", reason: "" },
			...(agent && { agent: { harness: "windlass", ...agent } }),
		} as never as Parameters<typeof partRun>[1];
		return choosePlacement(
			{ ...(task as object), resolved: partRun(feature, task) } as never,
			{ preferred: { kind: "hosted" }, alternatives: [] },
			{
				machines: [],
				hostedProfiles: ["docker-hardened"],
				hostedCredentials: [key],
				connections,
				defaults: feature,
				models: { windlass: account, windlassHosted: hosted },
			},
		);
	};
	const inherited = place();
	assert.ok("decision" in inherited && inherited.decision, JSON.stringify(inherited));
	const named = place({ model: "gpt-6.1-sol" });
	assert.ok("refused" in named && /isn't enabled for hosted runs/.test(String(named.refused)), JSON.stringify(named));
});

test("every role's run at a place is held to that place's list: reviewer, critic, setup and the build after planning", async () => {
	const { standInModels, unpaidPlanModels } = await import("../account-models.js");
	const { windlassModels } = await import("./harnesses.js");
	const { partRun, runFor } = await import("../factory/resolve-run.js");
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	const hosted = unpaidPlanModels(false, false, [key])!;
	// Plans off on Hosted, an Anthropic key, and a saved effort with no model, or with a ChatGPT model.
	const accounts = { effortOnly: { effort: "high" }, chatgptModel: { model: "gpt-6.1-sol", effort: "high" } };
	for (const [name, saved] of Object.entries(accounts))
		for (const role of ["reviewer", "critic", "setup", "builder"] as const) {
			const run = runFor({ account: saved, item: { place: "hosted" } }, role, hosted, "hosted");
			assert.deepEqual([run.model, run.effort], [null, null], `${name} ${role}`);
			// Its session runs Hosted's default, the key's model, with no effort to refuse (`makeSession` checks one given).
			assert.ok(hosted.models.some(m => m.id === (run.model ?? hosted.defaultModel)));
		}

	// (a) An unoffered repository model gives way to the account's offered one, not to the place's default.
	const account = windlassModels(
		{ ...standInModels("unavailable"), source: "account", fetchedAt: 1, standIn: undefined },
		[key],
	);
	const keyModel = "anthropic/claude-sonnet-5";
	const a = runFor({ account: { model: keyModel }, repository: { model: "gpt-6.1-sol" } }, "builder", hosted, "hosted");
	assert.equal(a.model, keyModel);
	// (b) A saved effort goes with its unoffered saved model, though the model chosen on the item would take it; an
	// effort set on the item stays.
	const reasoning = { ...account, models: account.models.map(m => ({ ...m, efforts: ["high"] })) };
	const b = runFor(
		{ account: { model: "gone", effort: "high" }, item: { model: keyModel } },
		"builder",
		reasoning,
		"hosted",
	);
	assert.deepEqual([b.model, b.effort], [keyModel, null]);
	const own = runFor(
		{ account: { model: "gone" }, item: { model: keyModel, effort: "high" } },
		"builder",
		reasoning,
		"hosted",
	);
	assert.deepEqual([own.model, own.effort], [keyModel, "high"]);

	// With no list at approval, a part inheriting a saved ChatGPT model sent to Hosted is not refused for good: launch
	// decides at its place.
	const connections = {
		credentials: [key],
		chatgpt: { connected: true, plansAllowed: false },
		machines: [],
		hosted: [],
	};
	const feature = { account: { model: "gpt-6.1-sol" }, item: { place: { machine: "m_mac" } } };
	const task = {
		...(part("windlass", "docker-hardened") as object),
		needs: {},
		place: { prefer: "hosted", reason: "" },
	} as never as Parameters<typeof partRun>[1];
	const unread = choosePlacement(
		{ ...(task as object), resolved: partRun(feature, task) } as never,
		{ preferred: { kind: "hosted" }, alternatives: [] },
		{ machines: [], hostedProfiles: ["docker-hardened"], hostedCredentials: [key], connections, defaults: feature },
	);
	assert.ok(!("permanent" in unread && unread.permanent), JSON.stringify(unread));
});

test("a review role's saved effort is held beside its saved review model, and a part keeps its saved model elsewhere", async () => {
	const { standInModels, unpaidPlanModels } = await import("../account-models.js");
	const { windlassModels } = await import("./harnesses.js");
	const { runFor } = await import("../factory/resolve-run.js");
	const { shownPartRun } = await import("../factory/placement.js");
	// Two key models that take "high", one for building and one for reviewing, saved in either layer.
	const list = {
		source: "account" as const,
		defaultModel: "k",
		fetchedAt: 1,
		models: ["k", "k2"].map(id => ({ id, name: null, efforts: ["low", "high"] })),
	};
	for (const layer of ["account", "repository"] as const) {
		const saved = { model: "k", effort: "low", reviewModel: "k2", reviewEffort: "high" };
		for (const role of ["planner", "reviewer", "critic"] as const) {
			const run = runFor({ [layer]: saved }, role, list, "hosted");
			assert.deepEqual([run.model, run.effort], ["k2", "high"], `${layer} ${role}`);
		}
		const build = runFor({ [layer]: saved }, "builder", list, "hosted");
		assert.deepEqual([build.model, build.effort], ["k", "low"], `${layer} builder`);
	}

	// A part whose feature saves a ChatGPT model and effort, with plans off on Hosted: shown on Hosted, the saved
	// model gives way; placed again for a machine alternative, the saved model and effort run there as saved.
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	const account = windlassModels(
		{ ...standInModels("unavailable"), source: "account", fetchedAt: 1, standIn: undefined },
		[key],
	);
	const models = { windlass: account, windlassHosted: unpaidPlanModels(false, false, [key])! };
	const context = { account: { model: "gpt-6.1-sol", effort: "high" }, item: { place: "hosted" as const } };
	const task = { key: "t", agent: { harness: "windlass" as const } } as never;
	const hosted = shownPartRun(context, task, models);
	assert.deepEqual([hosted.model, hosted.effort], [null, null]);
	const machine = shownPartRun(
		context,
		{ ...(task as object), place: { prefer: "m_mac", reason: "" } } as never,
		models,
	);
	assert.deepEqual([machine.model, machine.effort], ["gpt-6.1-sol", "high"]);
});

test("a stand-in model list judges nothing saved, and a run is launched only at the place it was placed for", async () => {
	const { standInModels } = await import("../account-models.js");
	const { windlassModels } = await import("./harnesses.js");
	const { checkPlacedFor, runFor, shownRun } = await import("../factory/resolve-run.js");
	// The ChatGPT catalog could not be read and nothing was kept: the list is the platform's stand-in.
	const standIn = standInModels("unavailable");
	assert.equal(standIn.standIn, true);
	const saved = { account: { model: "gpt-real-7", effort: "max" } };
	const run = runFor(saved, "builder", standIn, "machine");
	assert.deepEqual([run.model, run.effort], ["gpt-real-7", "max"]);
	assert.deepEqual([shownRun(saved, "builder", standIn).model], ["gpt-real-7"]);
	// A list of a key's models alone is the account's own: it still holds a saved model.
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	const keysOnly = windlassModels(standInModels("signed-out"), [key]);
	assert.equal(keysOnly.standIn, undefined);
	assert.equal(runFor(saved, "builder", keysOnly, "hosted").model, null);

	// The launch's place check (`makeSession`).
	assert.doesNotThrow(() => checkPlacedFor(run, "machine"));
	assert.throws(() => checkPlacedFor(run, "hosted"), /placed for machine was given for hosted/);
	assert.throws(() => checkPlacedFor(run, undefined), /given for no place/);
});

test("Windlass's refusal as the Connections page says it: the same sentence, without sending the person to that page", () => {
	const off = windlassCredentials({ credentials: [], chatgpt: { connected: true, plansAllowed: false } }, false, false);
	assert.equal(
		windlassRefusal(off),
		"Your ChatGPT plan isn't enabled for hosted runs on this account. Add a key on Connections.",
	);
	assert.equal(
		windlassRefusal(off, undefined, { onConnections: true }),
		"Your ChatGPT plan isn't enabled for hosted runs on this account. Add a key.",
	);
	const nothing = windlassCredentials(
		{ credentials: [], chatgpt: { connected: false, plansAllowed: true } },
		false,
		true,
	);
	assert.equal(
		windlassRefusal(nothing, undefined, { onConnections: true }),
		"Nothing connected can pay for Windlass. Connect your ChatGPT plan or add a key.",
	);
	const keyed = windlassCredentials(
		{
			credentials: [{ provider: "anthropic", checkedAt: 1, models: ["claude-sonnet-5"] }],
			chatgpt: { connected: false, plansAllowed: true },
		},
		false,
		true,
	);
	assert.equal(
		windlassRefusal(keyed, "google/gemini-3-pro", { onConnections: true }),
		"Nothing connected can pay for google/gemini-3-pro with Windlass. Add a key for its provider, or choose another model.",
	);
});

test("a key that gives Windlass no model is not offered as one to choose from: what takes it is named instead", () => {
	const gemini = { provider: "google" as const, checkedAt: 1, models: ["g"], windlassModels: [] };
	const off = windlassCredentials(
		{ credentials: [gemini], chatgpt: { connected: true, plansAllowed: false } },
		false,
		true,
	);
	assert.equal(
		windlassRefusal(off, "gpt-5.5"),
		`Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or run ${harnessName("opencode")}, which takes your keys.`,
	);
	const signedOut = windlassCredentials(
		{ credentials: [gemini], chatgpt: { connected: false, plansAllowed: true } },
		false,
		true,
	);
	assert.equal(
		windlassRefusal(signedOut, "gpt-5.5"),
		`Nothing connected can pay for gpt-5.5 with Windlass. Connect your ChatGPT plan on Connections, or run ${harnessName("opencode")}, which takes your keys.`,
	);
	// The default, with no model named, is not paid by such a key either.
	assert.match(String(windlassRefusal(signedOut)), /Nothing connected can pay for Windlass/);
	// A key that gives Windlass a model is still the one to choose from.
	const withModels = windlassCredentials(
		{ credentials: [{ ...gemini, windlassModels: ["g"] }], chatgpt: { connected: true, plansAllowed: false } },
		false,
		true,
	);
	assert.match(String(windlassRefusal(withModels, "gpt-5.5")), /or choose a model of one of your keys\.$/);
});

test("a stand-in list refuses no model and no effort at launch; a real list refuses as before", async () => {
	const { standInModels, chosenModel, checkItemEffort, turnEffort } = await import("../account-models.js");
	const { runFor } = await import("../factory/resolve-run.js");
	// ChatGPT connected, its catalog unreadable and nothing kept: the launch's list is the stand-in.
	const standIn = standInModels("unavailable");
	// A saved default outside it runs as saved, with its saved effort.
	const run = runFor({ account: { model: "gpt-real-7", effort: "max" } }, "builder", standIn, "hosted");
	assert.equal(chosenModel(standIn, run.model), "gpt-real-7");
	assert.doesNotThrow(() => checkItemEffort(standIn, "gpt-real-7", "max", false));
	assert.equal(turnEffort(undefined, "max", "gpt-real-7", standIn), "max");
	// A model chosen for the item, the same.
	assert.equal(chosenModel(standIn, "gpt-chosen-2"), "gpt-chosen-2");
	// With a real list, the refusal is unchanged.
	const real = { ...standIn, standIn: undefined, source: "account" as const };
	assert.throws(() => chosenModel(real, "gpt-real-7"), /not among the ones your ChatGPT plan offers/);
});

test("a Plan-first item's planner session launches on the key's model with no effort for the plans-off account", async () => {
	const { standInModels, unpaidPlanModels, chosenModel } = await import("../account-models.js");
	const { windlassModels } = await import("./harnesses.js");
	const { runFor, startedOn } = await import("../factory/resolve-run.js");
	const { windlassLaunchRefusal } = await import("./availability.js");
	// A ChatGPT sign-in, plans off on Hosted, one Anthropic key, and a saved ChatGPT model and effort.
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	const hosted = unpaidPlanModels(false, false, [key])!;
	assert.equal(
		windlassModels({ ...standInModels("unavailable"), source: "account", fetchedAt: 1, standIn: undefined }, [key])
			.defaultModel,
		"gpt-6.1-sol",
	);
	const context = {
		account: { model: "gpt-6.1-sol", effort: "high", reviewModel: "gpt-6.1-sol", reviewEffort: "high" },
	};
	// The planner's run as user.ts `internalPlanner` makes it: at the item session's place and on its agent.
	const builder = { place: { kind: "hosted" as const }, harness: "windlass" as const };
	const run = runFor(startedOn(context, builder), "planner", hosted, "hosted");
	assert.deepEqual([run.model, run.effort, run.placedFor], [null, null, "hosted"]);
	// Launch runs Hosted's default, the key's model, and nothing refuses it.
	assert.equal(chosenModel(hosted, run.model), "anthropic/claude-sonnet-5");
	const paying = windlassCredentials(
		{ credentials: [key], chatgpt: { connected: true, plansAllowed: false } },
		false,
		true,
	);
	assert.equal(windlassLaunchRefusal(paying, hosted, run.model), null);
});

test("filing a Plan-first item judges its planner's run as the planner session's launch will: a chosen model, not a saved one", async () => {
	const { unpaidPlanModels } = await import("../account-models.js");
	const { runFor } = await import("../factory/resolve-run.js");
	const { windlassLaunchProblem } = await import("./availability.js");
	// Plans off on Hosted, an Anthropic key (user-items.ts `defaultBuilder`, for a planner's run).
	const key = { provider: "anthropic" as const, checkedAt: 1, models: ["claude-sonnet-5"] };
	const hosted = unpaidPlanModels(false, false, [key])!;
	const paying = windlassCredentials(
		{ credentials: [key], chatgpt: { connected: true, plansAllowed: false } },
		false,
		true,
	);
	// A planning model chosen on this item, which nothing here pays for: refused in words, as the launch would.
	const chosen = runFor({ item: { place: "hosted", reviewModel: "gpt-6.1-sol" } }, "planner", hosted, "hosted");
	assert.deepEqual(windlassLaunchProblem(paying, hosted, chosen), {
		message:
			"Your ChatGPT plan isn't enabled for hosted runs on this account. Run Windlass on your own machine, or choose a model of one of your keys.",
		code: "harness_signed_out",
	});
	// The same model saved as the account's planning default gives way to Hosted's default: nothing to refuse.
	const saved = runFor(
		{ account: { reviewModel: "gpt-6.1-sol", reviewEffort: "high" }, item: { place: "hosted" } },
		"planner",
		hosted,
		"hosted",
	);
	assert.deepEqual([saved.model, saved.effort], [null, null]);
	assert.equal(windlassLaunchProblem(paying, hosted, saved), null);
	// A build effort chosen on the item falls to the planner, whose saved model takes none: the sentence says whose
	// model refuses it, not only its name the person never picked here.
	const list = {
		source: "account" as const,
		models: [
			{ id: "deep", name: null, efforts: ["high"] },
			{ id: "plain", name: null, efforts: [] },
		],
		defaultModel: "deep",
		fetchedAt: 1,
	};
	assert.deepEqual(windlassLaunchProblem(null, list, { model: "plain", effort: "high" }, "planning"), {
		message: "Your planning model, plain, takes no reasoning effort. Leave the effort at its default.",
		code: "bad_effort",
	});
	assert.equal(windlassLaunchProblem(null, list, { model: "deep", effort: "high" }, "planning"), null);
});

test("an agent's report says it files no screenshots unless the place has its screenshots image", () => {
	const screenshotNote = (agent: HarnessId, place: Place, profile?: SandboxProfileId) => {
		const result = availability({ agent, role: "quick", place, credentials: everything, ...(profile && { profile }) });
		assert.ok(result.ok, `${agent} runs a Quick item here`);
		return result.notes.some(n => n.code === "no_screenshots");
	};
	// Hosted, by the deployment's list (WLP_HOSTED_AGENT_SCREENSHOTS): unset, as on a deployment without the images, none.
	assert.equal(screenshotNote("claude", hosted, "e2b-open"), true);
	assert.equal(screenshotNote("claude", { ...hosted, agentScreenshots: ["claude"] }, "e2b-open"), false);
	assert.equal(screenshotNote("codex", { ...hosted, agentScreenshots: ["claude"] }, "e2b-open"), true);
	assert.equal(screenshotNote("windlass", hosted, "e2b"), false);
	// On a machine, by its runner's report: started with --screenshots, and holding that agent's screenshots image.
	const shots = (machine: MachineSummary, agents: boolean): MachineSummary => ({
		...machine,
		screenshots: true,
		harnesses: machine.harnesses?.map(h => ({ ...h, ...(agents && { screenshots: true as const }) })),
	});
	assert.equal(screenshotNote("claude", on(machines.ready)), true);
	assert.equal(screenshotNote("claude", on(shots(machines.ready, false))), true);
	assert.equal(screenshotNote("claude", on(shots(machines.ready, true))), false);
	// Never where the agent's commands run in its own sandbox: Codex in Strict.
	assert.equal(screenshotNote("codex", on(shots(machines.ready, true)), "docker-windlass-sandbox"), true);
	assert.equal(screenshotNote("codex", on(shots(machines.ready, true)), "docker-hardened"), false);
});
