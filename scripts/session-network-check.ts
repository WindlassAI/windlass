/**
 * A hosted session's network on its own (server/src/actors/agent-session/network.ts), driven as the session
 * actor drives it, on the real E2B provider over the in-memory E2B, with a stub `user` actor whose answers the
 * checks control: no server, no actor runtime, no GitHub, nothing sent anywhere.
 *
 *   cd server && npx tsx --test ../scripts/session-network-check.ts
 *
 * `internalNetworkChanged` of the session is `refreshNetwork` then `applyNetworkNow`, and every connect of a
 * session passes `connectOptions(meta, c)`: these checks call exactly those. A whole hosted session on a
 * repository (a turn, the GitHub connection) is the end-to-end suites' to run.
 *
 * What it holds to: a turn's connect held open while the narrowest setting is saved ends with E2B given the
 * narrowest; a read that fails narrows to the platform's own hosts (git and the model reachable), says so, and
 * the true setting comes back when a read succeeds; a change pushed to a paused sandbox reaches it at its next
 * connect; two saves racing converge on the last saved, in either order.
 */
import "./check-secret.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RepositoryNetworkSetting } from "../server/src/contract.js";
import { connectOptions, networkReader } from "../server/src/actors/agent-session/common.js";
import {
	type NetworkVoice,
	applyNetworkNow,
	connectMadeSandbox,
	keepNetwork,
	stopNetwork,
	networkTicket,
	refreshNetwork,
} from "../server/src/actors/agent-session/network.js";
import type { Ctx, SessionMeta } from "../server/src/actors/agent-session/state.js";
import { readE2bSettings } from "../server/src/sandbox/e2b/config.js";
import { FakeE2b, ScriptedMachine } from "../server/src/sandbox/e2b/fake.js";
import { readE2bNetwork } from "../server/src/sandbox/e2b/network.js";
import { e2bSandboxes } from "../server/src/sandbox/e2b/sandboxes.js";

const restricted = readE2bNetwork({ WLP_E2B_NETWORK: "restricted" });
const PLATFORM = JSON.stringify(restricted.parts?.platform);

type Answer = { setting: RepositoryNetworkSetting | null; hosts: string[] } | "fail";

/** One session on acme/harbor, its sandbox on the fake E2B, and a `user` actor that answers as told. */
async function session(start: Answer = { setting: "listed", hosts: ["registry.example.com"] }) {
	const machine = () =>
		new ScriptedMachine(command => {
			if (command.includes("windlass --version")) return { stdout: "Windlass 0.7.1 (linux-x64)\n" };
			const network = / wlp-network ([a-z]+) /.exec(command);
			if (network) return { stdout: `network ${network[1]}\n` };
			if (command.includes("# wlp-guest-hardening")) return { stdout: "hardened\n" };
			return undefined;
		});
	const fake = new FakeE2b({ machine });
	const sandboxes = e2bSandboxes(
		fake,
		{ ...readE2bSettings({}), deployment: "check", network: restricted },
		{ sleep: async () => {} },
	);
	const said: string[] = [];
	const voice: NetworkVoice = { say: text => said.push(text), saved: () => undefined };
	// The `user` actor's answers, in order: a function lets a check hold one back.
	let answer: () => Promise<Answer> = async () => start;
	const user = {
		internalSessionNetwork: async () => {
			const read = await answer();
			if (read === "fail") throw new Error("the user actor did not answer");
			return read;
		},
	};
	const meta = {
		uid: "u1",
		sessionId: "s1",
		place: { kind: "hosted" },
		repo: { provider: "github", id: 7101, owner: "acme", name: "harbor" },
		turns: 1,
		sandboxId: null as string | null,
	} as unknown as SessionMeta;
	const c = {
		key: ["u1", "s1"],
		vars: { meta, hostsAllowed: new Map() },
		client: () => ({ user: { get: () => user } }),
	} as unknown as Ctx;
	// The turn's start: the network read with its secrets, then the sandbox made with it.
	const first = start === "fail" ? { setting: "none" as const, hosts: [] } : start;
	keepNetwork(c, meta, first, networkTicket(c));
	meta.sandboxId = await sandboxes.create({
		uid: "u1",
		sessionId: "s1",
		profile: "e2b-open",
		...connectOptions(meta, c),
	});
	const allowed = () => fake.sandboxes.get(meta.sandboxId!)?.network?.allowOut ?? [];
	return {
		fake,
		sandboxes,
		meta,
		c,
		said,
		voice,
		allowed,
		answer: (next: () => Promise<Answer>) => {
			answer = next;
		},
		/** `internalNetworkChanged` of the session: read again, give it now. */
		changed: async () => {
			await refreshNetwork(c, meta, voice, async () => sandboxes);
			return applyNetworkNow(c, meta, sandboxes, voice);
		},
	};
}

test("a turn's connect held open while the narrowest setting is saved ends with E2B given the narrowest", async () => {
	const s = await session();
	assert.ok(s.allowed().includes("registry.example.com"));
	await s.sandboxes.suspend(s.meta.sandboxId!);
	// The turn's connect, with its options taken now, waits at E2B.
	const gate = Promise.withResolvers<void>();
	const connect = s.fake.connect.bind(s.fake);
	let hold = true;
	s.fake.connect = async (...args: Parameters<typeof connect>) => {
		if (hold) {
			hold = false;
			await gate.promise;
		}
		return connect(...args);
	};
	const connecting = s.sandboxes.connect(s.meta.sandboxId!, connectOptions(s.meta, s.c));
	await new Promise(done => setTimeout(done, 10));
	// The person saves "GitHub and the model only": the user actor tells the session.
	s.answer(async () => ({ setting: "none", hosts: [] }));
	const outcome = await s.changed();
	assert.equal(outcome, "kept", "the sandbox was paused: left for the connect that is waiting");
	gate.resolve();
	await connecting;
	assert.equal(JSON.stringify(s.allowed()), PLATFORM, "the last network E2B was given is the narrowest");
	assert.equal(s.meta.networkSetting, "none");
});

test("the same race on a running sandbox: the push gives it at once, and the connect behind it keeps it", async () => {
	const s = await session();
	const gate = Promise.withResolvers<void>();
	const connect = s.fake.connect.bind(s.fake);
	let hold = true;
	s.fake.connect = async (...args: Parameters<typeof connect>) => {
		if (hold) {
			hold = false;
			await gate.promise;
		}
		return connect(...args);
	};
	const connecting = s.sandboxes.connect(s.meta.sandboxId!, connectOptions(s.meta, s.c));
	await new Promise(done => setTimeout(done, 10));
	s.answer(async () => ({ setting: "none", hosts: [] }));
	assert.equal(await s.changed(), "applied");
	assert.equal(JSON.stringify(s.allowed()), PLATFORM);
	gate.resolve();
	await connecting;
	assert.equal(JSON.stringify(s.allowed()), PLATFORM, "the waiting connect did not put the older setting back");
});

test("a failed read fails closed with git and the model reachable, says so, and the true setting returns when a read succeeds", async () => {
	const s = await session();
	s.answer(async () => "fail");
	const outcome = await s.changed();
	assert.equal(outcome, "applied");
	assert.equal(s.meta.networkSetting, "none");
	assert.equal(JSON.stringify(s.allowed()), PLATFORM);
	assert.ok(
		s.allowed().includes("github.com") && s.allowed().includes("api.openai.com"),
		"git and the model stay reachable",
	);
	assert.match(
		s.said.join(" "),
		/could not be read, so this agent's sandbox was narrowed to GitHub and the model only/,
	);
	// The user actor answers again: the background read (first after 2 s) gives the sandbox the true setting.
	s.answer(async () => ({ setting: "listed", hosts: ["registry.example.com"] }));
	for (let waited = 0; waited < 6_000 && !s.allowed().includes("registry.example.com"); waited += 100)
		await new Promise(done => setTimeout(done, 100));
	assert.ok(s.allowed().includes("registry.example.com"), "the true setting is back without waiting for a turn");
	assert.match(s.said.join(" "), /could be read again/);
	if (s.c.vars.networkRetry) clearTimeout(s.c.vars.networkRetry);
});

test("a change pushed to a paused sandbox reaches it at its next connect", async () => {
	const s = await session();
	await s.sandboxes.suspend(s.meta.sandboxId!);
	s.answer(async () => ({ setting: "none", hosts: [] }));
	assert.equal(await s.changed(), "kept");
	assert.ok(s.allowed().includes("registry.example.com"), "not started for it");
	await s.sandboxes.connect(s.meta.sandboxId!, connectOptions(s.meta, s.c));
	assert.equal(JSON.stringify(s.allowed()), PLATFORM);
});

for (const [name, order] of [
	["loosen then tighten", ["listed", "none"]],
	["tighten then loosen", ["none", "listed"]],
] as const) {
	test(`two saves racing (${name}) converge on the last saved, whichever read answers first`, async () => {
		const s = await session();
		const reads = order.map(setting => ({
			value: { setting, hosts: setting === "listed" ? ["registry.example.com"] : [] } as Answer,
			release: Promise.withResolvers<void>(),
		}));
		let next = 0;
		s.answer(async () => {
			const read = reads[next++]!;
			await read.release.promise;
			return read.value;
		});
		const earlier = s.changed();
		const later = s.changed();
		// The later save's read answers first; the earlier one's last.
		reads[1]!.release.resolve();
		await new Promise(done => setTimeout(done, 10));
		reads[0]!.release.resolve();
		await Promise.all([earlier, later]);
		assert.equal(s.meta.networkSetting, order[1], "the session holds the last saved");
		const wanted = order[1] === "none" ? PLATFORM : null;
		if (wanted) assert.equal(JSON.stringify(s.allowed()), wanted);
		else assert.ok(s.allowed().includes("registry.example.com") && !s.allowed().includes("registry.npmjs.org"));
	});
}

test("a save while the session's first sandbox is being made, which the push cannot find, reaches it right after it is made", async () => {
	// The turn read "Only this list"; the person saves the narrowest while the sandbox is being made. The push
	// finds no sandbox for this session, so nothing tells it: `session()` made the sandbox with the old setting.
	const s = await session();
	assert.ok(s.allowed().includes("registry.example.com"));
	s.answer(async () => ({ setting: "none", hosts: [] }));
	// The connect right after the sandbox was made (`openSandbox`), as the session runs it.
	const handle = await connectMadeSandbox(s.c, s.meta, s.voice, s.sandboxes, options =>
		s.sandboxes.connect(s.meta.sandboxId!, options),
	);
	assert.ok(handle);
	assert.equal(JSON.stringify(s.allowed()), PLATFORM, "the sandbox has the setting saved while it was being made");
	assert.equal(s.meta.networkSetting, "none");
});

test("a sandbox given an older change than the session holds is given the current one by the session's own check", async () => {
	const s = await session();
	const handle = await s.sandboxes.connect(s.meta.sandboxId!, connectOptions(s.meta, s.c));
	// The session learns of a change without telling the sandbox (as a read kept while nothing applied it).
	keepNetwork(s.c, s.meta, { setting: "none", hosts: [] }, networkTicket(s.c));
	const { checkNetworkGiven } = await import("../server/src/actors/agent-session/network.js");
	await checkNetworkGiven(s.c, s.meta, handle as { networkSeq?: number }, s.sandboxes, s.voice);
	assert.equal(JSON.stringify(s.allowed()), PLATFORM);
});

test("a session that sleeps stops its retry, and its readers write nothing afterwards", async () => {
	const s = await session();
	s.answer(async () => "fail");
	await s.changed();
	assert.ok(s.c.vars.networkRetry, "a failed read left a retry");
	stopNetwork(s.c);
	assert.equal(s.c.vars.networkRetry, null);
	// The user actor answers again, but nothing of the slept instance acts on it.
	s.answer(async () => ({ setting: "listed", hosts: ["registry.example.com"] }));
	await new Promise(done => setTimeout(done, 2_500));
	assert.equal(JSON.stringify(s.allowed()), PLATFORM, "no stale write from the slept instance");
	assert.equal(connectOptions(s.meta, s.c).latestNetwork?.(), null, "its reader gives nothing");
	s.fake.calls.length = 0;
	await s.sandboxes.setNetwork(s.meta.sandboxId!, { unheld: true, latest: networkReader(s.meta, s.c) });
	assert.equal(s.fake.calls.filter(call => call.startsWith("updateNetwork ")).length, 0);
});

test("when the background reads are spent it says so once, and the next save reads again", async () => {
	const s = await session();
	s.answer(async () => "fail");
	// Every wait of the retry made instant, to reach the end without waiting minutes.
	const realTimeout = globalThis.setTimeout;
	globalThis.setTimeout = ((fn: () => void) => realTimeout(fn, 1)) as typeof setTimeout;
	try {
		await s.changed();
		for (let waited = 0; waited < 200 && s.c.vars.networkRetry; waited += 1)
			await new Promise(done => realTimeout(done, 5));
	} finally {
		globalThis.setTimeout = realTimeout;
	}
	assert.match(s.said.join(" "), /still could not be read.*read again at the next turn, or when the setting is saved/);
	assert.equal(s.said.filter(text => /still could not be read/.test(text)).length, 1);
	s.answer(async () => ({ setting: "listed", hosts: ["registry.example.com"] }));
	assert.equal(await s.changed(), "applied");
	assert.ok(s.allowed().includes("registry.example.com"));
});

test("an actor that is stopping does not wait on `user`: a turn closing on its way out connects with what the session holds", async () => {
	const s = await session();
	let asked = 0;
	// A `user` actor that never answers, as during a shutdown.
	s.answer(() => {
		asked += 1;
		return new Promise<never>(() => {});
	});
	(s.c.vars as { stopping?: boolean }).stopping = true;
	const started = Date.now();
	assert.equal(await refreshNetwork(s.c, s.meta, s.voice), true);
	assert.ok(Date.now() - started < 1_000, "it returned at once");
	assert.equal(asked, 0, "`user` was not asked");
	assert.equal(s.meta.networkSetting, "listed", "the session keeps what it holds");
});
