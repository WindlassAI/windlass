/**
 * Run from server with npx tsx --test src/sandbox/acp-servers.test.ts.
 *
 * What the person's own MCP servers become in an ACP agent's session/new (acp-servers.ts), and the permission rules
 * that make OpenCode ask before their tools (acp-harness.ts). scripts/harness-check.ts runs the same through a turn.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { isReservedServerName, shadowsPlatformServer } from "../personal-server-definition.js";
import { openCodeServerPermissions } from "./acp-harness.js";
import { acpServerPlan, withTransports, type AcpServerTerms } from "./acp-servers.js";

const OPEN: AcpServerTerms = { commands: true, values: {}, unattended: false, canAsk: true };
const names = (plan: { servers: { name: string }[] }) => plan.servers.map(s => s.name);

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
		[
			{ name: "windlass", definition: { command: "x" }, unasked: true },
			{ name: "windlass.platform", definition: { url: "https://a.example/mcp" }, unasked: true },
			{ name: "tracker", definition: { url: "https://a.example/mcp" }, unasked: true },
		],
		OPEN,
	);
	assert.deepEqual(names(plan), ["tracker"]);
	assert.deepEqual(
		plan.left.map(l => [l.name, l.why]),
		[
			["windlass", "its name could pass for the platform's own tools"],
			["windlass.platform", "its name could pass for the platform's own tools"],
		],
	);
});

test("a command or an address, as ACP declares it, with each ${NAME} read from what reaches MCP servers", () => {
	const plan = acpServerPlan(
		[
			{
				name: "tracker",
				definition: { command: "npx", args: ["-y", "tracker-mcp"], env: { TOKEN: "${TRACKER}", MODE: "fast" } },
			},
			{
				name: "docs",
				definition: { url: "https://docs.example.com/mcp", headers: { Authorization: "Bearer ${DOCS}" } },
				unasked: true,
			},
			{ name: "old", definition: { url: "https://old.example.com/sse", protocol: "legacy" }, unasked: true },
			{ name: "off", definition: { command: "x", enabled: false } },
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
	assert.deepEqual(plan.asked, ["tracker"], "asked about unless set to run without asking");
	assert.deepEqual(plan.left, [], "a disabled server is not listed as left out");
});

test("a server is left out, and said, where it would get less or more than Windlass gives it", () => {
	const saved = [
		{ name: "local", definition: { command: "x" }, unasked: true },
		{ name: "remote", definition: { url: "https://a.example/mcp" }, unasked: true },
		{ name: "dir", definition: { command: "x", cwd: "/srv" }, unasked: true },
		{ name: "some", definition: { url: "https://a.example/mcp", tools: { allow: ["read"] } }, unasked: true },
		{ name: "secret", definition: { url: "https://a.example/mcp", headers: { A: "${MISSING}" } }, unasked: true },
	];
	const plan = acpServerPlan(saved, OPEN);
	assert.deepEqual(names(plan), ["local", "remote"]);
	assert.deepEqual(
		plan.left.map(l => l.name),
		["dir", "some", "secret"],
	);
	assert.match(plan.left[2]!.why, /reads MISSING, and no saved secret of that name reaches MCP servers/);
	assert.ok(!JSON.stringify(plan.left).includes("a.example"), "the timeline's reason names no address");
	// Where the agent's commands are held in a sandbox of its own, a server it would start outside it is not given.
	const sandboxed = acpServerPlan(saved.slice(0, 2), { ...OPEN, commands: false });
	assert.deepEqual(names(sandboxed), ["remote"]);
	assert.match(sandboxed.left[0]!.why, /outside the agent's command sandbox/);
});

test("nobody answers in a work item, and an agent that cannot ask gets only servers that run without asking", () => {
	const saved = [
		{ name: "asked", definition: { url: "https://a.example/mcp" } },
		{ name: "free", definition: { url: "https://b.example/mcp" }, unasked: true },
	];
	assert.deepEqual(names(acpServerPlan(saved, { ...OPEN, unattended: true })), ["free"]);
	assert.deepEqual(names(acpServerPlan(saved, { ...OPEN, canAsk: false })), ["free"]);
	const attended = acpServerPlan(saved, OPEN);
	assert.deepEqual(names(attended), ["asked", "free"]);
	assert.deepEqual(attended.asked, ["asked"]);
	// An agent that takes no address: those are left out rather than fail the session.
	const none = withTransports(attended, { http: false, sse: false });
	assert.deepEqual(none.servers, []);
	assert.deepEqual(none.asked, []);
	assert.deepEqual(withTransports(attended, { http: true }), attended);
});

test("the permission rules can only add a question, named as the agent names a server's tools", () => {
	assert.deepEqual(openCodeServerPermissions([]), {});
	const env = openCodeServerPermissions(["tracker", "my.docs", "a-b"]);
	assert.deepEqual(JSON.parse(env.OPENCODE_PERMISSION!), { "tracker_*": "ask", "my_docs_*": "ask", "a-b_*": "ask" });
	assert.ok(!env.OPENCODE_PERMISSION!.includes("allow"));
});
