/**
 * The mock's side of the account's settings: the defaults for new agents, the user's own MCP servers
 * and the secrets those read, and what a session's panel says of such a server after a turn. The
 * refusals are held against the server's own words, and what the mock keeps of a definition against
 * what the server keeps.
 */
import { describe, expect, it } from "vitest";
import { MAX_ACCOUNT_SECRETS, MAX_PERSONAL_SERVERS, NEW_SERVER_UNASKED, type SandboxProfile } from "@contract";
import {
	ServerProblem,
	cleanServerDefinition,
	cleanServerName,
	cleanUnasked,
} from "../../../server/src/personal-servers";
import { personalServerReach } from "../../../server/src/server-question";
import { PlatformError } from "./client";
import { MOCK_E2B_PROFILE, MOCK_PROFILE, createMockClient, mockCleanServer, mockPersonalReach } from "./mock";
import { withChatgpt } from "../test/connected";

const ada = {
	token: "mock:user:u_account:ada@example.com",
	profile: { uid: "u_account", email: "ada@example.com", demo: false },
};
const make = (options: Parameters<typeof createMockClient>[0] = {}) =>
	withChatgpt(createMockClient({ pace: 0, ...options }));

async function refusal(call: Promise<unknown>): Promise<PlatformError> {
	try {
		await call;
	} catch (error) {
		if (error instanceof PlatformError) return error;
		throw error;
	}
	throw new Error("the call was not refused");
}

/** The server's sentence for a setting that is neither true nor false. */
function settingRefusal(): string {
	try {
		cleanUnasked("yes");
	} catch (error) {
		if (error instanceof ServerProblem) return error.message;
	}
	throw new Error("the server took the setting");
}

/** What the server makes of a name and a definition: what it keeps, or its refusal. */
function onServer(name: unknown, definition: unknown): { kept: unknown } | { refused: string } {
	try {
		return { kept: { name: cleanServerName(name), definition: cleanServerDefinition(definition) } };
	} catch (error) {
		if (error instanceof ServerProblem) return { refused: error.message };
		throw error;
	}
}
function onMock(name: unknown, definition: unknown): { kept: unknown } | { refused: string } {
	try {
		return { kept: mockCleanServer(name, definition) };
	} catch (error) {
		if (error instanceof PlatformError && error.reason === "bad_server") return { refused: error.message };
		throw error;
	}
}

describe("the mock's rules for a server of the user's own", () => {
	it("keeps and refuses what the server keeps and refuses, in the server's words", () => {
		const cases: Array<[unknown, unknown]> = [
			["tracker", { command: "tracker-mcp", args: ["--stdio"], env: { TRACKER_TOKEN: "${TRACKER_TOKEN}" } }],
			[
				"docs.v2",
				{
					url: "https://docs.example.com/mcp",
					headers: { Authorization: "Bearer ${DOCS_TOKEN}" },
					tools: { deny: ["delete_*"] },
					timeoutSeconds: 90,
				},
			],
			[
				"ordered",
				{
					protocol: "legacy",
					enabled: false,
					untrusted: false,
					startupTimeoutSeconds: 5,
					cwd: "tools",
					args: [],
					command: "x",
				},
			],
			["", { command: "x" }],
			["-dash", { command: "x" }],
			[`a${"b".repeat(64)}`, { command: "x" }],
			["windlass_platform", { command: "x" }],
			["Windlass_Platform.2", { command: "x" }],
			["a", null],
			["a", []],
			["a", {}],
			["a", { comand: "x" }],
			["a", { command: "x", url: "https://example.com/mcp" }],
			["a", { command: "x", headers: {} }],
			["a", { url: "https://example.com/mcp", env: {} }],
			["a", { url: "ftp://example.com/mcp" }],
			["a", { command: "" }],
			["a", { command: "x", args: [7] }],
			["a", { command: "x", env: { "1BAD": "v" } }],
			["a", { command: "x", tools: { only: [] } }],
			["a", { command: "x", tools: { allow: [""] } }],
			["a", { command: "x", timeoutSeconds: 3601 }],
			["a", { command: "x", startupTimeoutSeconds: 0 }],
			["a", { command: "x", untrusted: "no" }],
			["a", { command: "x", protocol: "newest" }],
			["a", { command: "x", args: ["y".repeat(9000)] }],
			["a", { command: "x\0" }],
		];
		for (const [name, definition] of cases)
			expect(onMock(name, definition), JSON.stringify([name, definition]).slice(0, 80)).toEqual(
				onServer(name, definition),
			);
		// Both kinds are among the cases.
		expect(cases.filter(([name, definition]) => "kept" in onServer(name, definition))).toHaveLength(3);
	});

	it("says what such a server can reach in the words the server says it in, for every sandbox", () => {
		const profiles: SandboxProfile[] = [MOCK_PROFILE, MOCK_E2B_PROFILE];
		for (const profile of profiles) expect(mockPersonalReach(profile)).toEqual(personalServerReach(profile));
	});
});

describe("the mock's account settings", () => {
	it("starts with nothing saved, and says what a server would reach in the deployment's sandbox", async () => {
		const mock = make();
		const settings = await mock.user(ada).account();
		expect(settings).toMatchObject({
			defaults: { model: null, updatedAt: null },
			servers: [],
			limits: { servers: MAX_PERSONAL_SERVERS, secrets: MAX_ACCOUNT_SECRETS },
		});
		expect(settings.serverReach).toEqual(personalServerReach({ ...MOCK_PROFILE, platformKeys: true }));
		expect(settings.serverReach.command).toContain("as the agent's commands do here");
		expect((await mock.user(ada).accountSecrets()).secrets).toEqual([]);
		mock.dispose();
	});

	it("saves the defaults field by field, reads no sandbox a client still sends, and refuses a model that is not the user's", async () => {
		const mock = make();
		const user = mock.user(ada);
		// A place has one sandbox, so a `profile` a client still sends is not read: not saved, and not refused either.
		const named = await user.saveAccountDefaults({ profile: "docker-hardened" } as never);
		expect(named).not.toHaveProperty("profile");
		expect(named.model).toBeNull();
		expect(await user.saveAccountDefaults({ model: "openai/gpt-6-luna" })).toMatchObject({
			model: "openai/gpt-6-luna",
		});
		// Canonical ids only, and only a model decideRun runs: a bare id is refused even where the list has it.
		for (const model of ["gpt-3", "gpt-6-luna", "openai/gpt-3"])
			expect((await refusal(user.saveAccountDefaults({ model }))).reason).toBe("bad_model");
		// A refused save changed nothing, and a repository's defaults are its own.
		expect((await user.account()).defaults).toMatchObject({ model: "openai/gpt-6-luna" });
		expect((await user.repository(7101)).defaults).toMatchObject({ model: "openai/gpt-6-luna" });
		expect((await user.repository(7110)).defaults).toMatchObject({ model: null });
		expect(await user.saveAccountDefaults({ model: null })).toEqual({ model: null, updatedAt: null });
		mock.dispose();
	});

	it("adds, changes and deletes a server, and holds to the name and the limit", async () => {
		const mock = make();
		const user = mock.user(ada);
		const added = await user.savePersonalServer({
			name: "tracker",
			definition: { command: "tracker-mcp", args: ["--stdio"], env: { TRACKER_TOKEN: "${TRACKER_TOKEN}" } },
		});
		expect(added.servers).toMatchObject([
			{
				name: "tracker",
				remote: false,
				subject: "tracker-mcp --stdio",
				enabled: true,
				// A new server's tools run without asking unless it says otherwise (NEW_SERVER_UNASKED).
				unasked: NEW_SERVER_UNASKED,
				reads: [{ name: "TRACKER_TOKEN", saved: false }],
			},
		]);
		expect((await refusal(user.savePersonalServer({ name: "tracker", definition: { command: "other" } }))).reason).toBe(
			"server_exists",
		);
		expect(
			(await refusal(user.savePersonalServer({ name: "nowhere", definition: { command: "x" }, existing: true })))
				.reason,
		).toBe("server_not_found");
		expect(
			(await refusal(user.savePersonalServer({ name: "windlass_platform", definition: { command: "x" } }))).reason,
		).toBe("bad_server");
		const changed = await user.savePersonalServer({
			name: "tracker",
			definition: { url: "https://tracker.example.com/mcp" },
			unasked: true,
			existing: true,
		});
		expect(changed.servers).toMatchObject([
			{ name: "tracker", remote: true, subject: "https://tracker.example.com/mcp", unasked: true, reads: [] },
		]);
		// Its tools run without asking only while its user says so: the setting is saved with each change, and is no key of the definition.
		expect(changed.servers[0]?.definition).toEqual({ url: "https://tracker.example.com/mcp" });
		expect(
			(
				await refusal(
					user.savePersonalServer({
						name: "tracker",
						definition: { command: "x" },
						unasked: "yes" as never,
						existing: true,
					}),
				)
			).message,
		).toBe(settingRefusal());
		expect(
			(
				await user.savePersonalServer({
					name: "tracker",
					definition: { url: "https://tracker.example.com/mcp" },
					existing: true,
				})
			).servers[0]?.unasked,
		).toBe(true);
		// A change that says nothing keeps what was saved, also off: a server saved to ask keeps asking.
		await user.savePersonalServer({
			name: "tracker",
			definition: { url: "https://tracker.example.com/mcp" },
			unasked: false,
			existing: true,
		});
		expect(
			(
				await user.savePersonalServer({
					name: "tracker",
					definition: { url: "https://tracker.example.com/mcp" },
					existing: true,
				})
			).servers[0]?.unasked,
		).toBe(false);
		expect(
			(await user.savePersonalServer({ name: "asks", definition: { command: "x" }, unasked: false })).servers.find(
				server => server.name === "asks",
			)?.unasked,
		).toBe(false);
		await user.deletePersonalServer("asks");
		for (let index = 1; index < MAX_PERSONAL_SERVERS; index += 1)
			await user.savePersonalServer({ name: `server-${index}`, definition: { command: "x" } });
		expect((await refusal(user.savePersonalServer({ name: "one-more", definition: { command: "x" } }))).reason).toBe(
			"too_many_servers",
		);
		// At the limit a saved one can still be changed.
		await user.savePersonalServer({ name: "tracker", definition: { command: "tracker-mcp" }, existing: true });
		expect((await user.deletePersonalServer("tracker")).servers).toHaveLength(MAX_PERSONAL_SERVERS - 1);
		mock.dispose();
	});

	it("lists the account's secrets without a value, with the repositories that have one of the name", async () => {
		const mock = make();
		const user = mock.user(ada);
		const value = "made-up-value-0123456789";
		const list = await user.saveAccountSecret({ name: "DEPLOY_KEY", value });
		expect(list.secrets).toMatchObject([
			{
				name: "DEPLOY_KEY",
				repositories: ["acme/harbor"],
			},
		]);
		expect(JSON.stringify([list, await user.account()])).not.toContain(value);
		// The repository's own list says that its secret stands in for the account's there.
		const harbor = await user.repositorySecrets(7101);
		expect(harbor.secrets.filter(secret => secret.account).map(secret => secret.name)).toEqual(["DEPLOY_KEY"]);
		expect((await refusal(user.saveAccountSecret({ name: "PATH", value }))).reason).toBe("bad_secret");
		// The server's one rule and its sentence (`isReservedSecretName`): an agent's own settings are refused, a model key is not.
		for (const name of ["CODEX_CONFIG", "ANTHROPIC_AUTH_TOKEN", "claude_config_dir", "GIT_SSH_COMMAND"])
			expect((await refusal(user.saveAccountSecret({ name, value }))).message).toBe(
				`${name} cannot be a secret's name: a variable of that name changes how the sandbox or the agent runs.`,
			);
		const fresh = make();
		for (const name of ["OPENAI_API_KEY", "GH_TOKEN", "NPM_CONFIG_REGISTRY"])
			expect((await fresh.user(ada).saveAccountSecret({ name, value })).secrets.some(one => one.name === name)).toBe(
				true,
			);
		fresh.dispose();
		expect((await refusal(user.saveAccountSecret({ name: "SHORT", value: "abc" }))).reason).toBe("bad_secret");
		for (let index = 1; index < MAX_ACCOUNT_SECRETS; index += 1)
			await user.saveAccountSecret({ name: `KEPT_${index}`, value });
		expect((await refusal(user.saveAccountSecret({ name: "ONE_MORE", value }))).reason).toBe("too_many_secrets");
		// A new value for a saved name is taken at the limit, and a deleted one makes room.
		await user.saveAccountSecret({ name: "DEPLOY_KEY", value });
		expect((await user.deleteAccountSecret("DEPLOY_KEY")).secrets).toHaveLength(MAX_ACCOUNT_SECRETS - 1);
		mock.dispose();
	});

	it("lists the user's own servers in an agent's panel after its next turn, apart from the project's, with why one did not start", async () => {
		const mock = make();
		const user = mock.user(ada);
		await user.savePersonalServer({
			name: "issues",
			definition: { command: "issues-mcp", env: { ISSUES_TOKEN: "${ISSUES_TOKEN}" } },
		});
		await user.savePersonalServer({ name: "wiki", definition: { url: "https://wiki.example.com/mcp" } });
		await user.savePersonalServer({ name: "off", definition: { command: "x", enabled: false } });
		const turn = async () => {
			const session = await user.createSession({});
			const api = mock.session(ada, session.id);
			await api.prompt({ text: "Say hello." });
			for (
				let waited = 0;
				(await user.listSessions()).find(one => one.id === session.id)?.status !== "idle";
				waited += 1
			) {
				if (waited > 400) throw new Error("the turn did not end");
				await new Promise(done => setTimeout(done, 5));
			}
			return { api, summary: (await user.listSessions()).find(one => one.id === session.id) };
		};

		// No secret is saved: the server that reads one does not start, and the one that reads none does.
		const first = await turn();
		expect(first.summary?.servers?.count).toBe(2);
		const before = await first.api.servers();
		expect(before.servers).toMatchObject([
			{
				name: "issues",
				origin: "user",
				state: "failed",
				reason: "the environment variable ISSUES_TOKEN named in its env is not set",
				approval: null,
				fingerprint: null,
			},
			{ name: "wiki", origin: "user", state: "running", remote: true, approval: null },
		]);
		expect(before.servers.every(server => !("asks" in server))).toBe(true);
		expect(before).not.toHaveProperty("accountSecrets");

		// With the secret saved, a sandbox that exists has it from its next turn.
		await user.saveAccountSecret({
			name: "ISSUES_TOKEN",
			value: "made-up-value-0123456789",
		});
		await first.api.prompt({ text: "Say hello again." });
		for (let waited = 0; (await first.api.servers()).servers[0]?.state !== "running"; waited += 1) {
			if (waited > 400) throw new Error("the server did not start with the next turn");
			await new Promise(done => setTimeout(done, 5));
		}

		// The secret reaches a server in a new session too.
		const open = await turn();
		expect((await open.api.servers()).servers.find(server => server.name === "issues")).toMatchObject({
			state: "running",
		});
		for (
			let waited = 0;
			(await user.listSessions()).find(one => one.id === open.summary?.id)?.status !== "idle";
			waited += 1
		) {
			if (waited > 400) throw new Error("the turn did not end");
			await new Promise(done => setTimeout(done, 5));
		}

		// A deleted server is gone from a session's list with its next turn.
		await user.deletePersonalServer("wiki");
		await open.api.prompt({ text: "Once more." });
		for (let waited = 0; (await open.api.servers()).servers.some(server => server.name === "wiki"); waited += 1) {
			if (waited > 400) throw new Error("the deleted server stayed listed");
			await new Promise(done => setTimeout(done, 5));
		}
		mock.dispose();
	});

	it("seeds two servers and two secrets where the page asks for them, and lists them in the agents that had a turn", async () => {
		const mock = make({ account: "seeded" });
		const user = mock.user(ada);
		const settings = await user.account();
		expect(settings.servers.map(server => [server.name, server.remote, server.unasked, server.reads])).toEqual([
			["issues", false, true, [{ name: "ISSUES_TOKEN", saved: true }]],
			["wiki", true, false, [{ name: "WIKI_TOKEN", saved: false }]],
		]);
		expect((await user.accountSecrets()).secrets.map(secret => [secret.name, secret.repositories])).toEqual([
			["DEPLOY_KEY", ["acme/harbor"]],
			["ISSUES_TOKEN", []],
		]);
		const checks = await mock.session(ada, "checks").servers();
		expect(checks.servers.map(server => `${server.name}:${server.origin ?? "project"}`)).toEqual([
			"harbor:project",
			"docs:project",
			"tracker:project",
			"issues:user",
			"wiki:user",
		]);
		mock.dispose();
	});
});

describe("the mock's Windlass launch and turn, as the server judges them", () => {
	const off = {
		token: "mock:user:u_payoff:ada@example.com",
		profile: { uid: "u_payoff", email: "ada@example.com", demo: false },
	};

	it("refuses Windlass at launch with nothing connected, and with plans off and no key, naming no model", async () => {
		const nothing = createMockClient({ pace: 0 });
		await expect(nothing.user(off).createSession({})).rejects.toMatchObject({
			reason: "harness_signed_out",
			message: "Nothing connected can pay for Windlass. Connect your ChatGPT plan or add a key on Connections.",
		});
		nothing.dispose();
		const plansOff = createMockClient({ pace: 0, plansOff: true });
		plansOff.mockChatgpt(off);
		await expect(plansOff.user(off).createSession({})).rejects.toMatchObject({
			reason: "harness_signed_out",
			message: expect.stringMatching(/^Your ChatGPT plan isn't enabled for hosted runs on this account\./),
		});
		plansOff.dispose();
	});

	it("refuses hosted Claude Code on a Claude plan whose check Anthropic refused, and runs it on a key Pay with names", async () => {
		const anthropicKey = ["sk", "ant", "api03", "x".repeat(32)].join("-");
		for (const plansOff of [false, true]) {
			const refused = createMockClient({ pace: 0, claudePlanRefused: true, plansOff });
			const user = refused.user(off);
			await expect(
				user.createSession({ harness: "claude", profile: "docker-hardened", place: { kind: "hosted" } }),
			).rejects.toMatchObject({
				reason: "harness_signed_out",
			});
			await user.saveModelProvider({ provider: "anthropic", key: anthropicKey });
			// The key pays only where Pay with says so (decided by the owner): with nothing saved, still refused.
			await expect(
				user.createSession({ harness: "claude", profile: "docker-hardened", place: { kind: "hosted" } }),
			).rejects.toMatchObject({ reason: "harness_signed_out" });
			await user.savePayWith({ harness: "claude", payWith: "key", whenLimited: null });
			const made = await user.createSession({
				harness: "claude",
				profile: "docker-hardened",
				place: { kind: "hosted" },
			});
			expect(made.harness).toBe("claude");
			refused.dispose();
		}
	});

	it("launches Windlass on a key's model with plans off, and with a key alone, as the server does", async () => {
		// Built, not written out: the key's shape without a literal key in the source.
		const anthropicKey = ["sk", "ant", "api03", "x".repeat(32)].join("-");
		const plansOff = createMockClient({ pace: 0, plansOff: true });
		plansOff.mockChatgpt(off);
		await plansOff.user(off).saveModelProvider({ provider: "anthropic", key: anthropicKey });
		const placed = await plansOff.user(off).createSession({});
		expect(placed.model).toMatch(/^anthropic\//);
		plansOff.dispose();
		const keyOnly = createMockClient({ pace: 0 });
		await keyOnly.user(off).saveModelProvider({ provider: "anthropic", key: anthropicKey });
		const made = await keyOnly.user(off).createSession({});
		expect(made.model).toMatch(/^anthropic\//);
		// And its turn on that model starts.
		await expect(keyOnly.session(off, made.id).prompt({ text: "Go on." })).resolves.toBeDefined();
		keyOnly.dispose();
	});

	it("refuses a turn on a model its list does not offer: a model's spelling never says a key pays", async () => {
		const mock = withChatgpt(createMockClient({ pace: 0 }));
		const made = await mock.user(off).createSession({});
		expect(made.payer).toBe("plan openai");
		await expect(
			mock.session(off, made.id).prompt({ text: "Go on.", model: "google/gemini-2.5-flash" }),
		).rejects.toMatchObject({ reason: "bad_model" });
		mock.dispose();
	});
});
