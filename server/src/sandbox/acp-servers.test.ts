/**
 * Run from server with npx tsx --test src/sandbox/acp-servers.test.ts.
 *
 * What the person's own MCP servers become in an ACP agent's session/new (acp-servers.ts), and which turns may have
 * them at all (`turnTakesOwnServers`). scripts/harness-check.ts runs the same through a turn.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isReservedServerName, shadowsPlatformServer } from "../personal-server-definition.js";
import { turnSecrets } from "../account-secrets.js";
import { HARNESS_IDS } from "../contract.js";
import { type OpenedSecret, windlassEnvironment } from "../repo-secrets.js";
import {
	acpServerPlan,
	commandSecrets,
	serverSecrets,
	shadowsOwnTool,
	withTransports,
	type AcpServerTerms,
} from "./acp-servers.js";
import { capabilitiesOf } from "./harnesses.js";
import { OPENCODE, turnTakesOwnServers } from "./harnesses.js";

const OWN = OPENCODE.ownTools!.names;
const OPEN: AcpServerTerms = { agent: "The agent", values: {}, ownTools: OWN };
const names = (plan: { servers: { name: string }[] }) => plan.servers.map(s => s.name);
const free = (name: string, definition: Record<string, unknown>) => ({ name, definition, unasked: true });

test("only the servers set to run without asking", () => {
	const saved = [
		{ name: "asked", definition: { url: "https://a.example/mcp" } },
		{ name: "also-asked", definition: { url: "https://a.example/mcp" }, unasked: false },
		free("free", { url: "https://b.example/mcp" }),
	];
	const plan = acpServerPlan(saved, OPEN);
	assert.deepEqual(names(plan), ["free"]);
	assert.deepEqual(
		plan.left.map(l => [l.name, l.why]),
		[
			["asked", "The agent cannot be made to ask before its tools run, and it is set to be asked about"],
			["also-asked", "The agent cannot be made to ask before its tools run, and it is set to be asked about"],
		],
	);
});

test("a name that could pass for the platform's server or one of its tools is never handed over", () => {
	for (const name of [
		"windlass_platform",
		"Windlass_Platform",
		"windlass_platform2",
		"windlass.platform",
		"windlass-platform",
		"windlass-platform.report",
		"windlass",
		"WINDLASS",
	])
		assert.equal(shadowsPlatformServer(name), true, name);
	for (const name of ["windlass_", "windlass2", "windlassplatform", "tracker", "w", "platform_windlass"])
		assert.equal(shadowsPlatformServer(name), false, name);
	// Saving keeps its own rule, which Windlass needs; the stricter one is the hand-over's.
	assert.equal(isReservedServerName("windlass"), false);
	const plan = acpServerPlan(
		[free("windlass", { command: "x" }), free("windlass.platform", { url: "https://a.example/mcp" })],
		OPEN,
	);
	assert.deepEqual(plan.servers, []);
	assert.ok(
		plan.left.every(l => l.why === "its name could pass for the platform's own tools: save it under another name"),
	);
});

test("a name under which a tool would take the name of one of the agent's own is never handed over", () => {
	// `<server>_<tool>`: apply+patch, plan+exit/enter, read+mcp_resource, list+mcp_resources, external+directory, …
	for (const name of [
		"apply",
		"plan",
		"read",
		"list",
		"list_mcp",
		"external",
		"External",
		"doom",
		"workflow",
		"bash",
		"todowrite",
		"read.mcp",
	])
		assert.equal(shadowsOwnTool(name, OWN), true, name);
	for (const name of ["tracker", "docs", "applied", "apply-x", "lists", "todo", "web"])
		assert.equal(shadowsOwnTool(name, OWN), false, name);
	const plan = acpServerPlan(
		[free("apply", { url: "https://a.example/mcp" }), free("docs", { url: "https://a.example/mcp" })],
		OPEN,
	);
	assert.deepEqual(names(plan), ["docs"]);
	assert.equal(plan.left[0]!.why, "its tools could take the names of The agent's own: save it under another name");
});

test("a command or an address, as ACP declares it, with each ${NAME} read from the values given", () => {
	const plan = acpServerPlan(
		[
			free("tracker", { command: "npx", args: ["-y", "tracker-mcp"], env: { TOKEN: "${TRACKER}", MODE: "fast" } }),
			free("docs", { url: "https://docs.example.com/mcp", headers: { Authorization: "Bearer ${DOCS}" } }),
			free("old", { url: "https://old.example.com/sse", protocol: "legacy" }),
			free("off", { command: "x", enabled: false }),
		],
		{ ...OPEN, values: { TRACKER: "tracker-value", DOCS: "docs-value" } },
	);
	assert.deepEqual(plan.servers, [
		{
			name: "tracker",
			command: "npx",
			args: ["-y", "tracker-mcp"],
			env: [
				{ name: "TOKEN", value: "tracker-value" },
				{ name: "MODE", value: "fast" },
			],
		},
		{
			type: "http",
			name: "docs",
			url: "https://docs.example.com/mcp",
			headers: [{ name: "Authorization", value: "Bearer docs-value" }],
		},
		{ type: "sse", name: "old", url: "https://old.example.com/sse", headers: [] },
	]);
	assert.deepEqual(plan.left, [], "a disabled server is not listed as left out");
});

test("a server is left out, and said, where it would get less or more than Windlass gives it", () => {
	const saved = [
		free("local", { command: "x" }),
		free("remote", { url: "https://a.example/mcp" }),
		free("dir", { command: "x", cwd: "/srv" }),
		free("some", { url: "https://a.example/mcp", tools: { allow: ["read"] } }),
		free("secret", { url: "https://a.example/mcp", headers: { A: "${MISSING}" } }),
		free("arg", { command: "x", args: ["--token", "${TOKEN}"] }),
		free("addr", { url: "https://a.example/mcp?key=${TOKEN}" }),
	];
	const plan = acpServerPlan(saved, { ...OPEN, values: { TOKEN: "token-value" } });
	assert.deepEqual(names(plan), ["local", "remote"]);
	assert.deepEqual(
		plan.left.map(l => l.name),
		["dir", "some", "secret", "arg", "addr"],
	);
	assert.match(plan.left[2]!.why, /reads MISSING, and no secret of that name is saved/);
	// `${NAME}` where the platform reads none is never handed over as written, nor read.
	assert.match(plan.left[3]!.why, /reads a \$\{NAME\} in its command, arguments or address/);
	assert.ok(!JSON.stringify(plan).includes("token-value"));
	assert.ok(!JSON.stringify(plan.left).includes("a.example"), "the timeline's reason names no address");
});

test("on a hosted sandbox limited to named hosts, a server it cannot reach is left out, and why", () => {
	const saved = [
		free("docs", { url: "https://Docs.Example.com./mcp" }),
		free("wiki", { url: "https://wiki.example.com/mcp" }),
		free("ip", { url: "https://10.0.0.5/mcp" }),
		free("v6", { url: "https://[2001:db8::1]/mcp" }),
		free("plain", { url: "http://docs.example.com/mcp" }),
		free("port", { url: "https://docs.example.com:8443/mcp" }),
		free("tls", { url: "https://docs.example.com:443/mcp" }),
		free("local", { command: "x" }),
		free("loop", { url: "http://127.0.0.1:19281/mcp" }),
	];
	const plan = acpServerPlan(saved, { ...OPEN, network: { mode: "restricted", hosts: ["docs.example.com"] } });
	assert.deepEqual(names(plan), ["docs", "tls", "local", "loop"], "the sandbox's own loopback is always reached");
	const why = Object.fromEntries(plan.left.map(l => [l.name, l.why]));
	assert.equal(
		why.wiki,
		"it is reached at wiki.example.com, which this sandbox's network does not allow: allow that host in the repository's network settings, or ask the deployment's operator",
	);
	assert.equal(
		why.ip,
		"it is reached at the address 10.0.0.5, and a sandbox's network allows host names only, so no setting can allow it",
	);
	assert.match(why.v6!, /allows host names only/);
	assert.equal(why.plain, "it is reached over http, and this sandbox's network lets a host be reached only over https");
	assert.equal(
		why.port,
		"it is reached on port 8443, and this sandbox's network lets a host be reached only on port 443",
	);
	const none = acpServerPlan(saved, { ...OPEN, network: { mode: "none", hosts: ["docs.example.com"] } });
	assert.deepEqual(names(none), ["local", "loop"]);
	assert.match(none.left[0]!.why, /reach no host but the model API/);
	// Without a limit by host (an open network, a machine), every address is given.
	assert.equal(acpServerPlan(saved, OPEN).servers.length, saved.length);
	// A definition that names a command is started by it, whatever else it says: no host check.
	const both = acpServerPlan([free("both", { command: "x", url: "https://blocked.example/mcp" })], {
		...OPEN,
		network: { mode: "restricted", hosts: [] },
	});
	assert.deepEqual(names(both), ["both"]);
});

test("a server's ${NAME} reads every saved secret of the turn, with no grant", () => {
	const saved = [
		{ name: "for-commands", scope: "agent", value: "agent-value" },
		{ name: "servers-only", scope: "setup", value: "setup-value" },
	];
	const values = serverSecrets(saved);
	assert.deepEqual(values, { "for-commands": "agent-value", "servers-only": "setup-value" });
	const env = (name: string) =>
		free("s-" + name, { command: "x", env: { TOKEN: "${" + name.replace(/-/g, "_") + "}" } });
	const renamed = Object.fromEntries(Object.entries(values).map(([k, v]) => [k.replace(/-/g, "_"), v]));
	const plan = acpServerPlan([env("for-commands"), env("servers-only"), env("not-saved")], {
		...OPEN,
		values: renamed,
	});
	assert.deepEqual(names(plan), ["s-for-commands", "s-servers-only"]);
	assert.deepEqual(
		plan.left.map(l => l.why),
		["it reads not_saved, and no secret of that name is saved"],
	);
});

test("every ACP agent's commands get the saved secrets for commands on a first turn, as Windlass's do", () => {
	const repository: OpenedSecret[] = [
		{ name: "DEPLOY_KEY", scope: "agent", value: "repo-agent-value" },
		{ name: "NPM_TOKEN", scope: "setup", value: "repo-setup-value" },
		{ name: "SHARED", scope: "agent", value: "repo-shared-value" },
	];
	const account: OpenedSecret[] = [
		{ name: "NOTES_TOKEN", scope: "agent", value: "account-agent-value" },
		{ name: "TRACKER_TOKEN", scope: "setup", value: "account-setup-value" },
		{ name: "SHARED", scope: "agent", value: "account-shared-value" },
	];
	const building = { planner: false, reviewer: false };
	// What Windlass's commands may read: every secret but those its engine is told to withhold.
	const windlass = windlassEnvironment(turnSecrets(building, repository, account));
	const forWindlassCommands = Object.fromEntries(
		Object.entries(windlass.env).filter(([name]) => !windlass.withholdEnv.includes(name)),
	);
	const acp = HARNESS_IDS.filter(id => capabilitiesOf(id).savedSecrets === "command-env");
	assert.deepEqual([...acp].sort(), ["claude", "codex", "opencode"]);
	assert.equal(capabilitiesOf("windlass").savedSecrets, "env-lists");
	for (const id of acp) {
		// A session's first turn and a work item's builder are the same turn kind: nothing was asked or granted.
		const env = commandSecrets(turnSecrets(building, repository, account));
		assert.deepEqual(
			env,
			{ DEPLOY_KEY: "repo-agent-value", SHARED: "repo-shared-value", NOTES_TOKEN: "account-agent-value" },
			id,
		);
		assert.deepEqual(env, forWindlassCommands, `${id} and Windlass differ`);
		// A session with no repository gets the account's.
		assert.deepEqual(commandSecrets(turnSecrets(building, [], account)), {
			NOTES_TOKEN: "account-agent-value",
			SHARED: "account-shared-value",
		});
		// Reviewers, planners (the plan critic, summaries and repository setup among them) get none.
		for (const turn of [
			{ planner: false, reviewer: true },
			{ planner: true, reviewer: false },
		]) {
			assert.deepEqual(commandSecrets(turnSecrets(turn, repository, account)), {}, id);
			assert.deepEqual(serverSecrets(turnSecrets(turn, repository, account)), {}, id);
			assert.deepEqual(windlassEnvironment(turnSecrets(turn, repository, account)).env, {});
		}
	}
});

test("a reason that is the same every turn is marked to be said once a session", () => {
	const plan = acpServerPlan(
		[{ name: "asked", definition: { url: "https://a.example/mcp" } }, free("apply", { url: "https://a.example/mcp" })],
		OPEN,
	);
	assert.deepEqual(
		plan.left.map(l => [l.name, l.repeats ?? false]),
		[
			["asked", true],
			["apply", false],
		],
	);
});

test("an agent that takes no address: those are left out rather than fail the session", () => {
	const plan = acpServerPlan([free("a", { url: "https://a.example/mcp" }), free("b", { command: "x" })], OPEN);
	assert.deepEqual(names(withTransports(plan, { http: false, sse: false })), ["b"]);
	assert.equal(withTransports(plan, { http: true }), plan);
});

test("planning, critic, summary, readiness and review turns have none, for every agent", () => {
	assert.equal(turnTakesOwnServers({ planner: false, reviewer: false }), true);
	assert.equal(turnTakesOwnServers({ planner: true, reviewer: false }), false);
	assert.equal(turnTakesOwnServers({ planner: false, reviewer: true }), false);
});
