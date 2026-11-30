/**
 * Run from server with npx tsx --test src/sandbox/acp-servers.test.ts.
 *
 * What the person's own MCP servers become in an ACP agent's session/new (acp-servers.ts), and which turns may have
 * them at all (`turnTakesOwnServers`). scripts/harness-check.ts runs the same through a turn.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isReservedServerName, shadowsPlatformServer } from "../personal-server-definition.js";
import { acpServerPlan, commandSecrets, shadowsOwnTool, withTransports, type AcpServerTerms } from "./acp-servers.js";
import { OPENCODE, turnTakesOwnServers } from "./harnesses.js";

const OWN = OPENCODE.ownTools!.names;
const OPEN: AcpServerTerms = { agent: "The agent", commands: true, values: {}, outsideText: false, ownTools: OWN };
const names = (plan: { servers: { name: string }[] }) => plan.servers.map(s => s.name);
const free = (name: string, definition: Record<string, unknown>) => ({ name, definition, unasked: true });

test("only the servers set to run without asking, and none once text from someone else is in the session", () => {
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
	const outside = acpServerPlan(saved, { ...OPEN, outsideText: true });
	assert.deepEqual(outside.servers, []);
	assert.match(outside.left[2]!.why, /^this session holds text from someone else, and The agent would run its tools/);
});

test("an agent held to asking gets the servers set to be asked about too, named for its rules", () => {
	const ASKS: AcpServerTerms = {
		...OPEN,
		asks: true,
		addressOnly: "its image names no command",
	};
	const saved = [
		{ name: "asked", definition: { url: "https://a.example/mcp" } },
		free("free", { url: "https://b.example/mcp" }),
		free("local", { command: "tracker-mcp" }),
		free("a.b", { url: "https://c.example/mcp" }),
		free("a__b", { url: "https://c.example/mcp" }),
	];
	const plan = acpServerPlan(saved, ASKS);
	assert.deepEqual(names(plan), ["asked", "free"]);
	assert.deepEqual([plan.ask, plan.unasked], [["asked"], ["free"]]);
	assert.deepEqual(
		plan.left.map(l => [l.name, l.why]),
		[
			[
				"local",
				"it is started by a command, and The agent takes only servers reached at an address: its image names no command",
			],
			["a.b", 'The agent reads its name as another could be read ("." or "__"): save it under another name'],
			["a__b", 'The agent reads its name as another could be read ("." or "__"): save it under another name'],
		],
	);
	// Text from someone else in the session: every server is asked about, as Windlass's are.
	const outside = acpServerPlan(saved, { ...ASKS, outsideText: true });
	assert.deepEqual([names(outside), outside.ask, outside.unasked], [["asked", "free"], ["asked", "free"], []]);
	// Nobody answers a work item's questions: none that would be asked about.
	const item = acpServerPlan(saved, { ...ASKS, unattended: true });
	assert.deepEqual([names(item), item.ask, item.unasked], [["free"], [], ["free"]]);
	assert.equal(item.left[0]!.why, "it is set to be asked about, and nobody answers a work item's questions");
	const itemOutside = acpServerPlan(saved, {
		...ASKS,
		unattended: true,
		outsideText: true,
	});
	assert.deepEqual(itemOutside.servers, []);
	assert.match(
		itemOutside.left[1]!.why,
		/^this session holds text from someone else, so its tools would be asked about/,
	);
	// A transport the agent does not take drops the server's rule with it.
	const dropped = withTransports(plan, { http: false });
	assert.deepEqual([names(dropped), dropped.ask, dropped.unasked], [[], [], []]);
	// An agent not held to asking is named in no rule.
	assert.deepEqual([acpServerPlan(saved, OPEN).ask, acpServerPlan(saved, OPEN).unasked], [[], []]);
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
	assert.match(plan.left[2]!.why, /reads MISSING, and this session's commands were not given a secret of that name/);
	// `${NAME}` where the platform reads none is never handed over as written, nor read.
	assert.match(plan.left[3]!.why, /reads a \$\{NAME\} in its command, arguments or address/);
	assert.ok(!JSON.stringify(plan).includes("token-value"));
	assert.ok(!JSON.stringify(plan.left).includes("a.example"), "the timeline's reason names no address");
	// Where the agent's commands are held in a sandbox of its own, a server it would start outside it is not given.
	const sandboxed = acpServerPlan(saved.slice(0, 2), { ...OPEN, commands: false });
	assert.deepEqual(names(sandboxed), ["remote"]);
	assert.match(sandboxed.left[0]!.why, /outside The agent's command sandbox/);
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

test("a server's ${NAME} reads only what the session's commands were given", () => {
	const saved = [
		{ name: "agent-granted", scope: "agent", value: "granted-value" },
		{ name: "agent-not-granted", scope: "agent", value: "other-value" },
		{ name: "setup-granted", scope: "setup", value: "setup-value" },
	];
	const values = commandSecrets(saved, ["agent-granted", "setup-granted"]);
	assert.deepEqual(values, { "agent-granted": "granted-value" });
	assert.deepEqual(commandSecrets(saved, undefined), {});
	const env = (name: string) =>
		free("s-" + name, { command: "x", env: { TOKEN: "${" + name.replace(/-/g, "_") + "}" } });
	const renamed = Object.fromEntries(Object.entries(values).map(([k, v]) => [k.replace(/-/g, "_"), v]));
	const plan = acpServerPlan([env("agent-granted"), env("agent-not-granted"), env("setup-granted")], {
		...OPEN,
		values: renamed,
	});
	assert.deepEqual(names(plan), ["s-agent-granted"]);
	assert.deepEqual(
		plan.left.map(l => l.why),
		[
			"it reads agent_not_granted, and this session's commands were not given a secret of that name",
			"it reads setup_granted, and this session's commands were not given a secret of that name",
		],
	);
	assert.ok(!JSON.stringify(plan).includes("other-value") && !JSON.stringify(plan).includes("setup-value"));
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
