/**
 * The mock's side of a repository's page: what is kept for a repository, the defaults for new agents,
 * the remembered approvals and forgetting them, what GitHub says of a repository, and the repositories
 * something is saved for. The refusals are held against the server's own words.
 */
import { describe, expect, it } from "vitest";
import type { TimelineItem } from "@contract";
import { ChecksProblem, cleanChecks } from "../../../server/src/repository-checks";
import { DefaultsProblem, cleanDefaults } from "../../../server/src/repository-defaults";
import { NetworkProblem, cleanEntries } from "../../../server/src/repository-network";
import { readinessItem } from "../../../server/src/factory/readiness";
import { PlatformError, type SessionFeed } from "./client";
import { MOCK_FORGETTING, createMockClient } from "./mock";
import { withChatgpt } from "../test/connected";

const ada = {
	token: "mock:user:u_repo:ada@example.com",
	profile: { uid: "u_repo", email: "ada@example.com", demo: false },
};
const make = (options: Parameters<typeof createMockClient>[0] = {}) => createMockClient({ pace: 0, ...options });

async function refusal(call: Promise<unknown>): Promise<PlatformError> {
	try {
		await call;
	} catch (error) {
		if (error instanceof PlatformError) return error;
		throw error;
	}
	throw new Error("the call was not refused");
}

/** The server's refusal of a save, where the layer's picker lists `models` (`savedModels`). */
function serverRefusal(raw: unknown, models: readonly string[] = []): { code: string; message: string } {
	try {
		cleanDefaults(raw, { models: () => models, efforts: () => [] });
	} catch (error) {
		if (error instanceof DefaultsProblem) return { code: error.code, message: error.message };
		throw error;
	}
	throw new Error("the server took it");
}

describe("the mock's repository page", () => {
	it("gathers what is kept for a repository, and nothing of a secret but how many there are", async () => {
		const mock = make();
		const view = await mock.user(ada).repository(7101);
		expect(view).toMatchObject({
			id: 7101,
			name: "acme/harbor",
			defaults: { model: "openai/gpt-6-luna" },
			forgetting: MOCK_FORGETTING,
			saved: { setup: true, secrets: 4 },
		});
		expect(view.approvals.map(approval => approval.name)).toEqual(["tracker", "harbor"]);
		expect(
			view.approvals.every(approval => approval.definitions === 1 && approval.expiresAt > approval.approvedAt),
		).toBe(true);
		expect(JSON.stringify(view)).not.toMatch(/NPM_TOKEN|value|sealed/);
		// A repository nothing is saved for has a page all the same, with nothing on it.
		expect(await mock.user(ada).repository(7110)).toMatchObject({
			name: null,
			defaults: { model: null, updatedAt: null },
			approvals: [],
			saved: { setup: false, secrets: 0 },
		});
		mock.dispose();
	});

	it("shows the current setup checks, finishes setup and files a failed check once", async () => {
		// Something pays for Windlass: an item is filed only where decideRun runs it.
		const mock = withChatgpt(make());
		const user = mock.user(ada);
		const partial = (await user.repository(7101)).readiness;
		expect(partial).toMatchObject({ weekly: false, run: "new", latest: { passed: 3 } });
		expect(partial.latest?.findings.filter(f => f.pass === null)).toHaveLength(3);
		await user.setSetupWeekly(7101, true);
		const { readiness } = await user.runReadiness(7101);
		expect(readiness).toMatchObject({ weekly: true, run: "finished", latest: { passed: 6, level: "Ask first" } });
		const task = readinessItem(7101, readiness.latest!, "areas");
		const item = await user.createItem(task);
		expect(item).toMatchObject({
			title: "Add missing guides to large source folders",
			state: "draft",
			repository: { id: 7101 },
		});
		expect((await user.item(item.id)).task.body).toBe(task.body);
		expect((await user.createItem(task)).id).toBe(item.id);
		await user.forgetRepository(7101);
		expect((await user.repository(7101)).readiness).toMatchObject({ weekly: false, latest: { passed: 3 } });
		mock.dispose();
	});

	it("saves a default field by field, and keeps nothing once both are cleared", async () => {
		// Something pays for Windlass: a model is saved only where decideRun runs it as the layer's choice.
		const mock = withChatgpt(make());
		const user = mock.user(ada);
		expect(await user.saveRepositoryDefaults(7103, { model: "openai/gpt-6-luna" })).toMatchObject({
			model: "openai/gpt-6-luna",
		});
		expect(await user.saveRepositoryDefaults(7103, {})).toMatchObject({ model: "openai/gpt-6-luna" });
		expect(await user.saveRepositoryDefaults(7103, { model: null })).toEqual({
			place: null,
			harness: null,
			placeFallback: null,
			screenshots: false,
			model: null,
			hostedSize: null,
			updatedAt: null,
		});
		expect((await user.savedRepositories()).some(repository => repository.id === 7103)).toBe(false);
		// Something saved for a repository no agent is on is listed under the name GitHub has for it.
		await user.saveRepositoryDefaults(7110, { model: "openai/gpt-6-luna" });
		expect((await user.savedRepositories()).find(repository => repository.id === 7110)?.name).toBe("ada/knots");
		mock.dispose();
	});

	it("reads no sandbox a client still sends, and refuses a model the picker does not list in the server's words", async () => {
		const mock = withChatgpt(make());
		const user = mock.user(ada);
		for (const change of [{ profile: "docker-hardened" }, { profile: "nowhere" }])
			expect(await user.saveRepositoryDefaults(7101, change as never)).not.toHaveProperty("profile");
		// A bare id is not taken, even of a model the list has; a canonical one only where decideRun runs it.
		for (const change of [{ model: "gpt-6-luna" }, { model: "openai/gpt-3" }, { reviewModel: "anthropic/missing" }]) {
			const refused = await refusal(user.saveRepositoryDefaults(7101, change));
			const server = serverRefusal(change);
			expect([refused.reason, refused.message]).toEqual([server.code, server.message]);
		}
		expect((await user.repository(7101)).defaults).toMatchObject({ model: "openai/gpt-6-luna" });
		mock.dispose();
	});

	it("keeps a repository's checks as one list, saved whole, and refuses what Windlass would not take in the server's words", async () => {
		const mock = make();
		const user = mock.user(ada);
		expect((await user.repositoryChecks(7101)).checks).toEqual([
			{ name: "test", command: "npm test" },
			{ name: "types", command: "npm run typecheck", when: ["src/**/*.ts"], timeoutSeconds: 300 },
		]);
		expect((await user.repository(7101)).saved.checks).toBe(2);
		expect(await user.repositoryChecks(7103)).toEqual({ checks: [], updatedAt: null });
		const saved = await user.saveRepositoryChecks(7103, [
			{ name: " lint ", command: " npm run lint\r\n", when: [" src/** ", ""], showOutput: true },
		]);
		expect(saved.checks).toEqual([{ name: "lint", command: "npm run lint", when: ["src/**"], showOutput: true }]);
		expect(saved.checks).toEqual(
			cleanChecks([{ name: " lint ", command: " npm run lint\r\n", when: [" src/** ", ""], showOutput: true }]),
		);
		for (const list of [
			[{ name: "", command: "npm test" }],
			[{ name: "has space", command: "npm test" }],
			[{ name: "test", command: "" }],
			[
				{ name: "test", command: "a" },
				{ name: "test", command: "b" },
			],
			[{ name: "test", command: "npm test", timeoutSeconds: 0 }],
			[{ name: "test", command: "npm test", when: ["!src/**"] }],
			Array.from({ length: 21 }, (_, index) => ({ name: `c${index}`, command: "true" })),
		]) {
			const refused = await refusal(user.saveRepositoryChecks(7103, list));
			let server = "";
			try {
				cleanChecks(list);
			} catch (error) {
				if (error instanceof ChecksProblem) server = error.message;
			}
			expect([refused.reason, refused.message]).toEqual(["bad_checks", server]);
		}
		// What was saved before a refusal is still there; an empty list saves none, and deleting what is saved takes the checks too.
		expect((await user.repositoryChecks(7103)).checks).toHaveLength(1);
		expect(await user.saveRepositoryChecks(7103, [])).toEqual({ checks: [], updatedAt: null });
		expect((await user.forgetRepository(7101)).saved).toEqual({ setup: false, secrets: 0, checks: 0, network: 0 });
		expect((await user.repositoryChecks(7101)).checks).toEqual([]);
		mock.dispose();
	});

	it("keeps a repository's network list as the server does: presets and exact names, refused in the server's words, deleted with what is saved", async () => {
		const mock = make();
		const user = mock.user(ada);
		const empty = await user.repositoryNetwork(7101);
		expect(empty.entries).toEqual([]);
		expect(empty.presets.map(preset => preset.id)).toEqual(
			expect.arrayContaining(["@node", "@playwright", "@prisma", "@debian", "@ubuntu"]),
		);
		expect(empty.hosted?.mode).toBe("restricted");
		const saved = await user.saveRepositoryNetwork(7101, ["@prisma", "Registry.Example.com"]);
		expect(saved.entries).toEqual(["@prisma", "registry.example.com"]);
		expect(saved.hosts).toEqual(["binaries.prisma.sh", "registry.example.com"]);
		for (const entries of [["*.example.com"], ["10.0.0.1"], ["@nope"]]) {
			const refused = await refusal(user.saveRepositoryNetwork(7101, entries));
			let server = "";
			try {
				cleanEntries(entries, []);
			} catch (error) {
				if (error instanceof NetworkProblem) server = error.message;
			}
			expect([refused.reason, refused.message]).toEqual(["bad_network", server]);
		}
		expect((await user.repository(7101)).saved.network).toBe(2);
		expect(saved.setting).toBe(null);
		expect(saved.choices).toEqual(["listed", "none"]);
		expect(saved.reach?.hosts).toContain("registry.npmjs.org");
		const listed = await user.saveRepositoryNetworkSetting(7101, "listed");
		// What the save did to the agents' sandboxes on the repository, for the page to say.
		expect(listed.pushed).toEqual(expect.objectContaining({ failed: 0, pending: 0 }));
		expect(listed.reach?.mode).toBe("restricted");
		expect(listed.reach?.hosts).toContain("registry.example.com");
		expect(listed.reach?.hosts).not.toContain("registry.npmjs.org");
		expect(listed.entries).toEqual(["@prisma", "registry.example.com"]);
		const closed = await user.saveRepositoryNetworkSetting(7101, "none");
		expect(closed.reach).toEqual({
			mode: "none",
			base: ["github.com", "memory-bucket.example.com", "model-relay.example.com"],
			hosts: ["github.com", "memory-bucket.example.com", "model-relay.example.com"],
		});
		expect((await refusal(user.saveRepositoryNetworkSetting(7101, "restricted"))).reason).toBe("bad_network");
		expect((await user.saveRepositoryNetworkSetting(7101, null)).setting).toBe(null);
		const scan = await user.scanRepositoryNetwork(7101);
		expect(scan.proposals.some(proposal => proposal.entry === "@prisma")).toBe(false);
		expect(scan.proposals.every(proposal => proposal.sources.length > 0)).toBe(true);
		expect((await user.forgetRepository(7101)).saved.network).toBe(0);
		expect((await user.repositoryNetwork(7101)).entries).toEqual([]);
		mock.dispose();
	});

	it("says on a turn's closing item what the work rests on: the checks that ran, whose they are, and the ones that did not apply", async () => {
		const mock = make();
		/** The last closing item of a session's timeline, as a client that opens the session is handed it. */
		const lastEnd = async (id: string) => {
			const timeline = await new Promise<TimelineItem[]>(resolve => {
				const feed: SessionFeed = {
					onSnapshot: snapshot => resolve(snapshot.timeline),
					onItem: () => undefined,
					onDelta: () => undefined,
					onSummary: () => undefined,
					onQuestion: () => undefined,
					onConnection: () => undefined,
				};
				mock.session(ada, id).open(feed);
			});
			return timeline.filter(item => item.kind === "turn.ended").at(-1);
		};
		const ended = await lastEnd("checks");
		expect(ended?.kind === "turn.ended" ? ended.verified : null).toMatchObject({
			state: "passed",
			run: { turn: 1, checks: [{ name: "test", command: "npm test", whose: "user", status: "passed", sentBack: 1 }] },
			unrun: [{ name: "types", command: "npm run typecheck" }],

			changedAfter: false,
		});
		// A session on a repository nothing is saved for says that nothing was set.
		const other = await lastEnd("add-test");
		expect(other?.kind === "turn.ended" ? other.verified : null).toMatchObject({
			state: "none_set",
			run: null,
			unrun: [],
		});
		mock.dispose();
	});

	it("keeps a default the user's plan stopped offering as it was saved", async () => {
		const mock = make();
		expect((await mock.user(ada).repository(7102)).defaults).toMatchObject({ model: "openai/gpt-5.5-terra" });
		expect((await mock.user(ada).models()).models.map(model => model.id)).not.toContain("gpt-5.5-terra");
		mock.dispose();
	});

	it("forgets an approval from the page, and the session that had it is asked about again", async () => {
		const mock = make();
		const user = mock.user(ada);
		const held = (await mock.session(ada, "checks").servers()).servers.find(server => server.name === "harbor");
		expect(held?.approval).not.toBeNull();
		const view = await user.forgetRepositoryApproval(7101, "harbor");
		expect(view.approvals.map(approval => approval.name)).toEqual(["tracker"]);
		expect(
			(await mock.session(ada, "checks").servers()).servers.find(server => server.name === "harbor")?.approval,
		).toBeNull();
		// Forgetting what is not remembered changes nothing.
		expect((await user.forgetRepositoryApproval(7101, "harbor")).approvals).toEqual(view.approvals);
		mock.dispose();
	});

	it("says what GitHub makes of a repository: one it covers, and one it no longer does", async () => {
		const mock = make();
		const user = mock.user(ada);
		expect(await user.githubRepository(7105)).toMatchObject({
			id: 7105,
			owner: "acme",
			name: "quay",
			canPush: false,
			defaultBranch: "main",
		});
		expect((await refusal(user.githubRepository(7190))).reason).toBe("github_gone");
		// What is saved for the one that is gone is still there, under the name it had.
		expect(await user.repository(7190)).toMatchObject({ name: "acme/old-pier", saved: { setup: true, secrets: 2 } });
		// One of them was saved before its name was reserved: the list marks it.
		expect((await user.repositorySecrets(7190)).secrets).toMatchObject([
			{ name: "CODEX_HOME", reserved: true },
			{ name: "PIER_KEY" },
		]);
		expect((await user.repositorySecrets(7190)).secrets[1]).not.toHaveProperty("reserved");
		await user.githubDisconnect();
		expect((await refusal(user.githubRepository(7105))).reason).toBe("github_not_connected");
		expect((await refusal(make({ github: false }).user(ada).githubRepository(7105))).reason).toBe("github_off");
		mock.dispose();
	});

	it("names the repositories something is saved for, and deleting what is saved for one takes it off the list", async () => {
		const mock = make();
		const user = mock.user(ada);
		expect((await user.savedRepositories()).map(repository => `${repository.id} ${repository.name}`)).toEqual([
			"7101 acme/harbor",
			"7190 acme/old-pier",
			"7105 acme/quay",
			"7106 acme/signal-flags",
			"7102 ada/tide-tables",
		]);
		const emptied = await user.forgetRepository(7190);
		expect(emptied).toMatchObject({
			defaults: { model: null },
			approvals: [],
			saved: { setup: false, secrets: 0, checks: 0, network: 0 },
		});
		expect((await user.repositorySetup(7190)).command).toBe("");
		expect((await user.repositorySecrets(7190)).secrets).toEqual([]);
		expect((await user.savedRepositories()).some(repository => repository.id === 7190)).toBe(false);
		// Independent agents stay when the repository settings are forgotten.
		const independentIds = async () =>
			(await user.listSessions())
				.filter(session => session.repository?.id === 7101 && !session.item)
				.map(session => session.id)
				.sort();
		const before = await independentIds();
		expect(before.length).toBeGreaterThan(0);
		await user.forgetRepository(7101);
		expect(await independentIds()).toEqual(before);
		expect(await make({ github: false }).user(ada).savedRepositories()).toEqual([]);
		mock.dispose();
	});

	it("lists each repository's onboarding stage as its view reads, leaving out the new ones", async () => {
		const mock = make();
		const user = mock.user(ada);
		const stages = await user.repositoryStages();
		expect(
			stages.map(row => `${row.id} ${row.name} ${row.stage} ${row.step} ${row.pull?.number ?? "-"}`).sort(),
		).toEqual([
			"7102 ada/tide-tables review null 42",
			"7103 acme/lighthouse-docs running learn -",
			"7106 acme/signal-flags ready null -",
			"7108 acme/charts failed null -",
			"7109 acme/harbor-infrastructure closed null 31",
		]);
		expect(stages.find(row => row.id === 7108)?.error).toMatch(/^Nothing on this account pays/);
		// Newest first, as the server orders them.
		const since = stages.map(row => row.since);
		expect(since).toEqual([...since].sort((a, b) => b - a));
		expect((await user.repository(7103)).readiness).toMatchObject({ run: "running", phase: "learn" });
		expect((await user.repository(7102)).knowledge.publication?.files).toEqual(["AGENTS.md", "src/tides/AGENTS.md"]);
		// Opening a new repository's page records nothing that would list it.
		await user.repository(7101);
		expect((await user.repositoryStages()).some(row => row.id === 7101)).toBe(false);
		expect(await make({ repoSetup: false }).user(ada).repositoryStages()).toEqual([]);
		mock.dispose();
	});
});
