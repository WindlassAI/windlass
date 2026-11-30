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
import { choosePlacement } from "../factory/placement.js";
import { resolveRun } from "../factory/resolve-run.js";
import { plannerMachines } from "../machines/details.js";
import { machineProfiles } from "../machines/profiles.js";
import {
	type Ask,
	type Availability,
	type Credentials,
	type Place,
	AGENT_ROLES,
	type Role,
	availability,
	availableProfiles,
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
	claudeChecked?: boolean;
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
		claudeChecked = true,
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
		claude: { ...base, id: "claude" as const, ...(claudeChecked && { sandboxChecked: true as const }) },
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
	noCommandSandbox: machineOf("no-command-sandbox", {
		commandSandbox: false,
		codexChecked: false,
		claudeChecked: false,
	}),
	claudeUnchecked: machineOf("claude-unchecked", { claudeChecked: false }),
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
					hostedAgentProblem(acp.id, hostedList(credentials), keyProfiles.length > 0) === null,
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
		agent: "opencode",
		role: "quick",
		place: on(machines.ready),
		profile: "docker-windlass-sandbox",
		credentials: everything,
	});
	assert.deepEqual(strict, {
		ok: false,
		code: "agent_needs_isolation",
		message: `${harnessName("opencode")} runs only in Open isolation on “ready”.`,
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

	const critic = availability({ agent: "claude", role: "critic", place: hosted, credentials: everything });
	assert.equal(!critic.ok && critic.message, "Windlass does the plan review for now, whatever agent builds.");
});

test("without a profile it takes the agent's own default, else says why not", () => {
	const quick = (agent: HarnessId, machine: MachineSummary) =>
		availability({ agent, role: "quick", place: on(machine), credentials: everything });
	const codex = quick("codex", machines.ready);
	assert.equal(codex.ok && codex.profile, "docker-windlass-sandbox");
	const unchecked = quick("codex", machines.codexUnchecked);
	assert.equal(unchecked.ok && unchecked.profile, "docker-hardened");
	// Claude Code keeps Open as its default; Strict is chosen, and only where the runner checked its sandbox.
	const claude = quick("claude", machines.ready);
	assert.equal(claude.ok && claude.profile, "docker-hardened");
	const strictClaude = availability({
		agent: "claude",
		role: "quick",
		place: on(machines.ready),
		profile: "docker-windlass-sandbox",
		credentials: everything,
	});
	assert.ok(strictClaude.ok, JSON.stringify(strictClaude));
	assert.deepEqual(
		strictClaude.notes.map(n => n.code),
		["no_screenshots", "publish_asks_every_time", "checks_left_to_ci", "own_mcp_servers_not_passed"],
	);
	assert.equal(
		cell(
			availability({
				agent: "claude",
				role: "quick",
				place: on(machines.claudeUnchecked),
				profile: "docker-windlass-sandbox",
				credentials: everything,
			}),
		),
		"sandbox_check_missing",
	);
	// "It needs Open" says nothing when Open is what cannot be used.
	assert.equal(cell(quick("claude", machines.signedOut)), "nothing_pays");
});

test("a work item's place says the rule and what to do, not a list of things to check", () => {
	const claude = harnessName("claude");
	const strict = `${harnessName("opencode")} runs only in Open isolation on “ready”. Choose Open isolation.`;
	const run = resolveRun(
		{ item: { place: { machine: "ready" }, harness: "opencode", machineProfile: "docker-windlass-sandbox" } },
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
		placeProblem({ place: { machine: "ready" }, harness: "opencode", machineProfile: "docker-windlass-sandbox" }, [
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

test("a part of an agent with a sandbox of its own is placed in Open, and refused in Strict, where its Quick item may run", () => {
	const place = (id?: SandboxProfileId) =>
		choosePlacement(
			{
				...(part("codex", "docker-hardened") as object),
				...(id ? { needs: { profile: id } } : { needs: {} }),
			} as never,
			{ preferred: { kind: "machine", machineId: machines.ready.machineId }, alternatives: [] },
			{ machines: plannerMachines([machines.ready]), hostedProfiles: [], hostedCredentials: [] },
		);
	const open = place();
	assert.equal("decision" in open && open.decision?.profile, "docker-hardened");
	const strict = place("docker-windlass-sandbox");
	assert.equal(
		"refused" in strict && strict.refused,
		`${harnessName("codex")} runs only in Open isolation on “ready”. Choose Open isolation.`,
	);
	// A Quick item of Codex's still takes its sandbox, in Strict, first.
	const quick = availability({ agent: "codex", role: "quick", place: on(machines.ready), credentials: everything });
	assert.equal(quick.ok && quick.profile, "docker-windlass-sandbox");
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
	// The plan's critic stays Windlass's.
	assert.equal(
		cell(availability({ agent: "claude", role: "critic", place: hosted, credentials: everything })),
		"role_is_windlass_only",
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

test("a runner reports an agent's own sandbox check only to a server that reads it", async () => {
	const { parseRunnerFrame, reportFor } = await import("../runner/control.js");
	const report = {
		kind: "report" as const,
		commandSandbox: { ok: true as const },
		docker: { ok: true as const },
		freeDiskBytes: null,
		sandboxes: [],
		harnesses: [
			{ id: "claude" as const, signIn: "token" as const, adapter: "a", image: "i", sandboxChecked: true as const },
		],
	};
	assert.deepEqual(parseRunnerFrame(JSON.stringify(reportFor(report, ["sandbox-checked"]))), report);
	const older = reportFor(report, []);
	assert.ok(!("sandboxChecked" in older.harnesses[0]!));
	assert.deepEqual(parseRunnerFrame(JSON.stringify(older)), older);
});

test("a runner's sandbox check is read only in the form the agent's record reports it", async () => {
	const { parseRunnerFrame } = await import("../runner/control.js");
	const report = (id: "claude" | "codex") => ({
		kind: "report" as const,
		commandSandbox: { ok: true as const },
		docker: { ok: true as const },
		freeDiskBytes: null,
		sandboxes: [],
		harnesses: [{ id, signIn: "token" as const, adapter: "a", image: "i", sandboxChecked: true as const }],
	});
	assert.ok(parseRunnerFrame(JSON.stringify(report("claude"))));
	// Codex's check is by mode: a flag for the whole sandbox would skip it.
	assert.equal(parseRunnerFrame(JSON.stringify(report("codex"))), null);
	assert.equal(
		cell(
			availability({
				agent: "codex",
				role: "quick",
				place: on({
					...machines.codexUnchecked,
					harnesses: machines.codexUnchecked.harnesses?.map(h => ({ ...h, sandboxChecked: true as const })),
				}),
				profile: "docker-windlass-sandbox",
				credentials: everything,
			}),
		),
		"sandbox_check_missing",
	);
});

test("an agent whose check is of its whole sandbox runs in Strict on a machine only where its runner reported that check", async () => {
	const unchecked = new RegExp(`the runner's check of ${harnessName("claude")}'s own sandbox has not passed`);
	const { parseRunnerFrame, reportFor } = await import("../runner/control.js");
	const strict = "docker-windlass-sandbox" as const;
	const claudeOf = (machine: MachineSummary) => machine.harnesses!.find(h => h.id === "claude")!;
	const others = (machine: MachineSummary) => machine.harnesses!.filter(h => h.id !== "claude");
	const withClaude = (entry: object): MachineSummary => ({
		...machines.claudeUnchecked,
		harnesses: [...others(machines.claudeUnchecked), { ...claudeOf(machines.claudeUnchecked), ...entry }],
	});
	// A report that came through an older server's filter: the runner leaves the field out for it (runner/control.ts).
	const wire = {
		kind: "report" as const,
		commandSandbox: { ok: true as const },
		docker: { ok: true as const },
		freeDiskBytes: null,
		sandboxes: [],
		harnesses: [
			{ id: "claude" as const, signIn: "token" as const, adapter: "a", image: "i", sandboxChecked: true as const },
		],
	};
	const older = parseRunnerFrame(JSON.stringify(reportFor(wire, [])));
	assert.ok(older && older.kind === "report");
	const notChecked: Record<string, MachineSummary> = {
		"no field": machines.claudeUnchecked,
		"an older runner or server": {
			...machines.claudeUnchecked,
			harnesses: [...others(machines.claudeUnchecked), ...older.harnesses!.map(h => listedHarness(h, []))],
		},
		"the check reported for another agent": {
			...machines.claudeUnchecked,
			harnesses: machines.claudeUnchecked.harnesses!.map(h =>
				h.id === "claude" ? h : { ...h, sandboxChecked: true as const },
			),
		},
		"the form of a check by mode": withClaude({ modes: reportedCodexModes(true) }),
		"a value other than true": withClaude({ sandboxChecked: "true" }),
	};
	// The roles the agent may take in Strict where its check passed: a part is refused there for its own reason.
	const strictAsk = (role: Role, machine: MachineSummary) =>
		availability({ agent: "claude", role, place: on(machine), profile: strict, credentials: everything });
	const roles = AGENT_ROLES.claude.filter(role => strictAsk(role, machines.ready).ok);
	assert.ok(roles.includes("session") && roles.includes("quick"), roles.join());
	for (const [why, machine] of Object.entries(notChecked)) {
		for (const role of AGENT_ROLES.claude) assert.ok(!strictAsk(role, machine).ok, `${why}, ${role}`);
		for (const role of roles) {
			const asked = availability({
				agent: "claude",
				role,
				place: on(machine),
				profile: strict,
				credentials: everything,
			});
			assert.equal(cell(asked), "sandbox_check_missing", `${why}, ${role}`);
			assert.match(asked.ok ? "" : asked.message, unchecked, `${why}, ${role}`);
			// Without a profile named, Strict is never the one chosen, nor listed as one the agent can use.
			const any = availability({ agent: "claude", role, place: on(machine), credentials: everything });
			assert.notEqual(any.ok && any.profile, strict, `${why}, ${role}`);
			assert.ok(
				!availableProfiles({ agent: "claude", role, place: on(machine), credentials: everything }).includes(strict),
			);
		}
		// A filing that names Strict is refused with the rule's sentence; a saved default waits on it, saying the same.
		for (const source of ["item", "account"] as const) {
			const run = resolveRun(
				{ [source]: { place: { machine: machine.machineId }, harness: "claude", machineProfile: strict } },
				"builder",
			);
			const placed = checkRunPlace(run, [machine]);
			assert.match(placed.wait ?? "", unchecked, `${why}, ${source}`);
			assert.equal(placed.refusal?.code, "bad_input", `${why}, ${source}`);
			assert.equal(placed.refusal?.message, placed.wait, `${why}, ${source}`);
		}
	}
	// Checked, a filing that names Strict is placed there.
	const checked = resolveRun(
		{ item: { place: { machine: machines.ready.machineId }, harness: "claude", machineProfile: strict } },
		"builder",
	);
	assert.deepEqual(checkRunPlace(checked, [machines.ready]), {
		place: { kind: "machine", machineId: machines.ready.machineId },
		harness: "claude",
		profile: strict,
	});
});

test("a secret named like an agent's own variables is not handed to it, nor requested", async () => {
	const { withoutReserved } = await import("./acp-harness.js");
	const { validRequestedSecretName } = await import("../repo-secrets.js");
	const { CLAUDE, CODEX, OPENCODE } = await import("./harnesses.js");
	const env = {
		CLAUDE_CODE_SHELL_PREFIX: "/x",
		Anthropic_Base_Url: "http://x",
		OPENAI_BASE_URL: "http://y",
		STORE: "v",
	};
	assert.deepEqual(withoutReserved(env, CLAUDE.reservedEnvPrefixes), {
		kept: { OPENAI_BASE_URL: "http://y", STORE: "v" },
		withheld: ["CLAUDE_CODE_SHELL_PREFIX", "Anthropic_Base_Url"],
	});
	assert.deepEqual(Object.keys(withoutReserved(env, CODEX.reservedEnvPrefixes).kept), [
		"CLAUDE_CODE_SHELL_PREFIX",
		"Anthropic_Base_Url",
		"STORE",
	]);
	assert.deepEqual(withoutReserved({ OPENCODE_CONFIG_CONTENT: "{}" }, OPENCODE.reservedEnvPrefixes).withheld, [
		"OPENCODE_CONFIG_CONTENT",
	]);
	for (const name of ["CLAUDE_CONFIG_DIR", "ANTHROPIC_MODEL", "OPENAI_ORG_ID", "CODEX_HOME", "OPENCODE_CONFIG"])
		assert.equal(validRequestedSecretName(name), false, name);
	assert.equal(validRequestedSecretName("STRIPE_KEY"), true);
});
