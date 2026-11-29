/**
 * Schedules on the user actor, against a stand-in GitHub and the fake sandbox: a schedule files an item on its timer,
 * skips while that item is open, files again once it ended, stops at the daily limit, and goes on after a firing
 * that was lost and after its actor slept. It needs write access to its repository, and "sign out everywhere" with
 * API tokens revoked pauses it.
 *
 * Run from server with npx tsx ../scripts/schedule-check.ts.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Schedule, ScheduleInput, ScheduleRun } from "../server/src/contract.js";
import { localListeners } from "./check-listeners.js";
import { sleep } from "./check-wait.js";
import { GithubStandin } from "./github-standin.js";
import { pollUntil } from "./issue-intake-fixture.js";
import { loginHttp } from "./login-http.js";

/** How far apart the server under test makes every recurrence come due (see the `--node` branch). */
const EVERY_MS = 3_000;
const until = pollUntil(60_000);
const origin = "http://127.0.0.1:5173";

async function run() {
	const {
			engine,
			http: [port],
		} = await localListeners(),
		api = `http://127.0.0.1:${port}`;
	const github = new GithubStandin({
		callbackUrl: api + "/github/callback",
		slug: "windlass-fk4w",
		strictBranches: false,
	});
	await github.start();
	const storage = mkdtempSync(join(tmpdir(), "wlp-schedule-"));
	const lose = join(storage, "lose-next-firing"),
		log = join(storage, "server.log"),
		errors = join(storage, "server.err");
	Object.assign(process.env, github.env(), {
		WLP_SECRET: randomBytes(32).toString("hex"),
		WLP_SANDBOX: "fake",
		WLP_DEMO: "1",
		WLP_ITEMS: "1",
		WLP_SCHEDULES: "1",
		// Three filed items a day, so the check reaches the limit.
		WLP_FACTORY_GITHUB_ITEMS_PER_DAY: "3",
		WLP_WEB_ORIGINS: origin,
		WLP_HTTP_PORT: String(port),
		WLP_PUBLIC_URL: api,
		WLP_FAKE_DELAY_MS: "10",
		WLP_MAX_KEPT_SANDBOXES: "unlimited",
		RIVETKIT_STORAGE_PATH: storage,
		RIVET_RUN_ENGINE_PORT: String(engine),
		RIVET_LOG_LEVEL: "silent",
		WLP_CHECK_LOSE_FIRING: lose,
	});
	for (const key of ["RIVET_ADMIN_TOKEN", "RIVET_ENDPOINT", "RIVET_ENGINE", "PORT", "WLP_FACTORY_ORCHESTRATE"])
		delete process.env[key];
	const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--node"], {
		cwd: fileURLToPath(new URL("../server", import.meta.url)),
		// The server's own warnings are kept for a failure; this process stays quiet.
		env: { ...process.env, RIVET_LOG_LEVEL: "warn" },
		stdio: ["ignore", openSync(log, "w"), openSync(errors, "w")],
	});
	const stopped = new Promise(resolve => child.once("exit", resolve));
	let stage = "starting the server";
	const step = (name: string) => {
		console.log("ok   " + stage);
		stage = name;
	};
	try {
		await until(
			"platform HTTP",
			async () => {
				assert.equal(child.exitCode, null, "server exited");
				return (await fetch(api + "/platform/info").catch(() => null))?.ok;
			},
			90_000,
		);
		const { createClient } = await import("../server/src/client.js");
		const client = createClient<import("../server/src/registry.js").Registry>({
			endpoint: `http://127.0.0.1:${engine}`,
		});
		const auth = await loginHttp(api).demo();
		const user = client.user.getOrCreate([auth.profile.uid], { params: { token: auth.token } });
		Object.assign(github.appPermissions, { checks: "write", statuses: "read", actions: "read" });
		const installation = github.addInstallation("acme", "Organization");
		const workflow =
			"on:\n  pull_request:\n  push:\n    branches: [main, 'windlass/**']\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps: [{run: 'true'}]\n";
		const repo = github.addRepository({
			installation,
			owner: "acme",
			name: "web",
			files: { ".github/workflows/build.yml": workflow },
		});
		repo.access.set("installer", "write");
		const readOnly = github.addRepository({ installation, owner: "acme", name: "docs" });
		readOnly.access.set("installer", "read");
		github.addUser("installer");
		const connect = await user.githubConnect({ origin });
		const back = await fetch(github.authorize("installer", connect.url), { redirect: "manual" });
		await user.githubComplete(back.headers.get("location")!.split("#github=")[1]);

		const weekly: ScheduleInput = {
			name: "  Update   dependencies ",
			repository: { id: repo.id },
			mode: "single",
			title: "Update dependencies",
			body: "Update every dependency to its latest version and fix what breaks.",
			cron: " 0  9 * * mon ",
			timeZone: "Europe/Berlin",
		};
		const one = async (id: string) => (await user.schedules()).find(schedule => schedule.id === id)!;
		/** The schedule once its latest run is another than `before`'s. */
		const nextRun = (id: string, before: ScheduleRun | null, label: string) =>
			until(label, async () => {
				const now = await one(id);
				return now.lastRun && now.lastRun.at !== before?.at ? (now as Schedule & { lastRun: ScheduleRun }) : null;
			});
		/** The numbers of the schedule's runs the server recorded, in order. */
		const recorded = (id: string) =>
			[...readFileSync(log, "utf8").matchAll(new RegExp(`schedule\\.run uid=\\S+ schedule=${id} run=(\\d+)`, "g"))].map(
				match => Number(match[1]),
			);
		const scheduled = () => user.listItems({ source: "schedule" });
		/** Cancels an item and waits until the account's list has it as ended, which is what a run reads. */
		const cancel = async (id: string) => {
			assert.equal((await user.actOnItem({ id, action: { kind: "cancel" } })).state, "cancelled");
			await until(
				"the cancelled item in the list",
				async () => (await scheduled()).find(item => item.id === id)?.state === "cancelled",
				120_000,
			);
		};

		step("what a schedule may be");
		assert.deepEqual(await user.schedules(), []);
		const refused = (change: Partial<Record<keyof ScheduleInput, unknown>>, words: RegExp, code = "bad_input") =>
			assert.rejects(
				user.createSchedule({ ...weekly, ...change } as ScheduleInput),
				(error: { code?: string; message?: string }) => error.code === code && words.test(error.message ?? ""),
				JSON.stringify(change),
			);
		await refused({ cron: "0 9 * *" }, /five fields/);
		await refused({ cron: "0 25 * * 1" }, /hour “25”/);
		await refused({ cron: "*/30 * * * *" }, /at most once an hour/);
		await refused({ cron: "0,30 9 * * 1" }, /at most once an hour/);
		await refused({ cron: "0 0 31 2 *" }, /never comes/);
		await refused({ timeZone: "Mars/Olympus" }, /time zone/);
		await refused({ name: " " }, /name/);
		await refused({ name: "x".repeat(81) }, /name/);
		await refused({ mode: "fast" }, /Quick or Plan first/);
		await refused({ title: "" }, /title/);
		await refused({ body: "" }, /what is to be done/);
		await refused({ repository: { id: 999_999 } }, /not among the ones/, "github_gone");
		await refused({ repository: { id: repo.id, branch: "bad branch" } }, /base branch/);
		// Every run pushes to the repository: one the account can only read is refused now, not on every run.
		await refused(
			{ repository: { id: readOnly.id } },
			/^A schedule's work is pushed to acme\/docs, and your GitHub account cannot write to it\. /,
			"github_denied",
		);
		await assert.rejects(user.pauseSchedule("sch_none"), { code: "schedule_not_found" });
		assert.deepEqual(await user.schedules(), [], "a refused schedule is not kept");

		step("a schedule files an item when it is due, and its timer is set again");
		const before = Date.now();
		const made = await user.createSchedule(weekly);
		assert.match(made.id, /^sch_[0-9a-f]{16}$/);
		assert.deepEqual(
			{ ...made, id: "", createdAt: 0, nextRunAt: 0 },
			{
				id: "",
				name: "Update dependencies",
				repository: { id: repo.id, owner: "acme", name: "web", branch: null },
				mode: "single",
				title: weekly.title,
				body: weekly.body,
				cron: "0 9 * * mon",
				timeZone: "Europe/Berlin",
				enabled: true,
				createdAt: 0,
				nextRunAt: 0,
				lastRun: null,
			},
		);
		assert.ok(made.nextRunAt! > before && made.nextRunAt! <= Date.now() + EVERY_MS);
		const first = await nextRun(made.id, null, "the first run");
		assert.equal(first.lastRun.kind, "filed");
		assert.ok(first.lastRun.at >= made.nextRunAt!, "it ran when it was due, not before");
		assert.ok(first.nextRunAt! > made.nextRunAt!, "the next run is set");
		const firstItem = (first.lastRun as Extract<ScheduleRun, { kind: "filed" }>).itemId;
		const view = await user.item(firstItem);
		assert.equal(view.source, "schedule");
		assert.deepEqual(view.schedule, { id: made.id, name: "Update dependencies" });
		assert.equal(view.origin, null);
		assert.equal(view.title, weekly.title);
		assert.equal(view.task.body, weekly.body);
		assert.equal(view.mode, "single");
		assert.equal(view.repository.name, "web");
		assert.notEqual(view.state, "draft", "its owner's own text starts at once");
		assert.equal(view.events[0]?.said, "Filed by the schedule “Update dependencies”.");
		assert.deepEqual(
			(await scheduled()).map(item => [item.id, item.schedule?.name]),
			[[firstItem, "Update dependencies"]],
			"the item list filters on schedules and names the schedule",
		);
		assert.deepEqual(await user.listItems({ source: "web" }), []);

		step("a run is skipped while the earlier item is open");
		const skipped = await nextRun(made.id, first.lastRun, "the second run");
		assert.deepEqual(skipped.lastRun, {
			kind: "skipped",
			at: skipped.lastRun.at,
			why: "previous_open",
			itemId: firstItem,
		});
		assert.ok(skipped.nextRunAt! > made.nextRunAt! && skipped.nextRunAt! >= first.nextRunAt!);
		const asked = await user.runScheduleNow(made.id);
		assert.deepEqual(
			{ ...asked.lastRun, at: 0 },
			{ kind: "skipped", at: 0, why: "previous_open", itemId: firstItem },
			"a run its owner asks for follows the same rule",
		);

		step("once that item ended, the next run files another");
		await cancel(firstItem);
		const second = await until("the next filed item", async () => {
			const now = await one(made.id);
			return now.lastRun?.kind === "filed" && now.lastRun.itemId !== firstItem ? now.lastRun : null;
		});
		assert.equal((await user.item(second.itemId)).schedule?.id, made.id);

		step("a paused schedule has no next run and files nothing; changing it keeps its results");
		const paused = await user.pauseSchedule(made.id);
		assert.equal(paused.enabled, false);
		assert.equal(paused.nextRunAt, null);
		await cancel(second.itemId);
		// A run begun just before the pause is recorded first.
		await sleep(EVERY_MS);
		const quiet = recorded(made.id).length;
		await sleep(EVERY_MS * 2);
		assert.equal(recorded(made.id).length, quiet, "nothing ran while paused");
		const renamed = await user.updateSchedule(made.id, { name: "Weekly updates", cron: "30 6 1 * *", timeZone: "UTC" });
		assert.deepEqual(
			[renamed.name, renamed.cron, renamed.timeZone, renamed.nextRunAt, renamed.title, renamed.repository.name],
			["Weekly updates", "30 6 1 * *", "UTC", null, weekly.title, "web"],
		);
		assert.deepEqual(renamed.lastRun, paused.lastRun);
		await assert.rejects(user.updateSchedule(made.id, { cron: "* * * * *" }), { code: "bad_input" });
		assert.equal((await one(made.id)).cron, "30 6 1 * *", "a refused change changes nothing");

		step("a lost firing: the timer is set again on wake, and the missed times run once");
		const ran = recorded(made.id);
		writeFileSync(lose, "");
		const resumed = await user.resumeSchedule(made.id);
		assert.ok(resumed.enabled && resumed.nextRunAt! > Date.now() - 1000);
		await until("the firing to be lost", async () => !existsSync(lose));
		// Three of its times pass with no timer standing.
		await sleep(EVERY_MS * 3);
		assert.deepEqual(recorded(made.id), ran, "nothing runs once a firing is lost");
		await forceSleep(engine, auth.profile.uid);
		await sleep(1_500);
		// Any call wakes the actor, and the wake sets the timer again. This call reads no schedule.
		await user.me();
		await until("the run after the wake", async () => recorded(made.id).length > ran.length);
		// Its next time is a whole interval on, so a second run this soon would be one of the missed times made up.
		await sleep(EVERY_MS / 3);
		assert.deepEqual(recorded(made.id), [...ran, ran.at(-1)! + 1], "one run for the three missed times");
		const third = await one(made.id);
		assert.equal(third.lastRun?.kind, "filed");
		const thirdItem = (third.lastRun as Extract<ScheduleRun, { kind: "filed" }>).itemId;
		assert.equal((await user.item(thirdItem)).events[0]?.said, "Filed by the schedule “Weekly updates”.");
		assert.ok(third.nextRunAt! > Date.now() - EVERY_MS, "and the next one is set from now");

		step("a firing lost while the actor stays awake: reading the schedules sets the timer again");
		writeFileSync(lose, "");
		await until("the firing to be lost", async () => !existsSync(lose));
		// A run begun before it is recorded first.
		await sleep(1_000);
		const stuck = recorded(made.id).length;
		await sleep(EVERY_MS * 2);
		assert.equal(recorded(made.id).length, stuck, "nothing runs once a firing is lost");
		await user.schedules();
		await until("a run after the schedules were read", async () => recorded(made.id).length > stuck);

		step("a sleeping actor is woken for its schedule");
		const awake = await one(made.id);
		await forceSleep(engine, auth.profile.uid);
		// Nothing calls the actor meanwhile: only its own timer can have run this.
		await sleep(EVERY_MS * 3 + 2_000);
		const asleepUntil = Date.now();
		const woken = await one(made.id);
		assert.ok(woken.lastRun!.at > awake.lastRun!.at, "a run happened while nobody called");
		assert.ok(woken.lastRun!.at < asleepUntil, "and before this check asked");
		assert.equal(woken.lastRun!.kind, "skipped");

		step("the daily limit is shared with every work source, and a run past it is skipped");
		await cancel(thirdItem);
		const capped = await until("a run at the limit", async () => {
			const now = await one(made.id);
			return now.lastRun?.kind === "skipped" && now.lastRun.why === "daily_limit" ? now : null;
		});
		assert.deepEqual(capped.lastRun, { kind: "skipped", at: capped.lastRun!.at, why: "daily_limit" });
		assert.equal((await scheduled()).length, 3);
		assert.deepEqual(
			{ ...(await user.runScheduleNow(made.id)).lastRun, at: 0 },
			{ kind: "skipped", at: 0, why: "daily_limit" },
		);

		step("an account keeps a limited number of schedules, and a deleted one runs no more");
		const { MAX_SCHEDULES } = await import("../server/src/contract.js");
		for (let n = 1; n < MAX_SCHEDULES; n++)
			await user.createSchedule({ ...weekly, name: `Paused ${n}`, enabled: false });
		await assert.rejects(user.createSchedule(weekly), { code: "schedule_limit" });
		const all = await user.schedules();
		assert.equal(all.length, MAX_SCHEDULES);
		assert.equal(all[0]!.id, made.id, "oldest first");
		assert.ok(
			all.slice(1).every(schedule => !schedule.enabled && schedule.nextRunAt === null && schedule.lastRun === null),
		);
		for (const { id } of all.slice(1)) await user.deleteSchedule(id);
		assert.deepEqual(await user.deleteSchedule(made.id), []);
		await sleep(EVERY_MS);
		const ended = recorded(made.id).length;
		await sleep(EVERY_MS * 2);
		assert.equal(recorded(made.id).length, ended, "nothing runs after its schedule is deleted");
		await assert.rejects(user.runScheduleNow(made.id), { code: "schedule_not_found" });

		step("sign out everywhere with API tokens revoked pauses every schedule");
		const kept = await user.createSchedule({ ...weekly, name: "Left running" });
		await until("a run of the schedule", async () => recorded(kept.id).length > 0);
		await user.signOutEverywhere({ revokeApiTokens: true });
		// A run begun just before is recorded first.
		await sleep(EVERY_MS);
		const signedOut = recorded(kept.id).length;
		await sleep(EVERY_MS * 3);
		assert.equal(recorded(kept.id).length, signedOut, "nothing runs after sign-out everywhere");
		step("done");
		console.log(
			"PASS a schedule files on its timer and sets it again, skips while its earlier item is open, files again after it, pauses, changes, recovers a lost firing on wake with one run and when its schedules are read, wakes its sleeping actor, stops at the shared daily limit, is capped and deleted, needs write access, and pauses on sign-out everywhere",
		);
	} catch (error) {
		console.error("FAIL " + stage);
		// What the server said of its schedules and items, and what it warned of.
		const said = readFileSync(log, "utf8")
			.split("\n")
			.filter(line => /schedule\.|item\./.test(line));
		const warned = readFileSync(errors, "utf8")
			.split("\n")
			.filter(line => line && !line.includes("http error response"));
		console.error([...said.slice(-30), ...warned.slice(-20)].join("\n"));
		throw error;
	} finally {
		child.kill("SIGTERM");
		const guard = setTimeout(() => child.kill("SIGKILL"), 15_000);
		await stopped;
		clearTimeout(guard);
		try {
			const { pid } = JSON.parse(readFileSync(join(storage, ".rivetkit/var/engine/runtime.json"), "utf8"));
			process.kill(pid, "SIGTERM");
		} catch {
			/* engine already stopped */
		}
		await github.stop();
		rmSync(storage, { recursive: true, force: true });
	}
}

/** Puts the user's actor to sleep through the engine's control plane. */
async function forceSleep(engine: number, uid: string): Promise<void> {
	const control = (path: string, method = "GET") =>
		fetch(`http://127.0.0.1:${engine}${path}`, {
			method,
			headers: { Authorization: "Bearer default", "Content-Type": "application/json" },
			body: method === "GET" ? undefined : "{}",
		});
	const { actors } = (await (await control("/actors?namespace=default&name=user")).json()) as {
		actors: Array<{ actor_id: string; key: string }>;
	};
	const record = actors.find(entry => entry.key.includes(uid));
	assert.ok(record, "the engine lists the user's actor");
	const slept = await control(`/actors/${record.actor_id}/sleep?namespace=default`, "POST");
	assert.ok(slept.ok, `the engine refused the sleep: ${slept.status}`);
}

if (process.argv.includes("--node")) {
	const schedules = await import("../server/src/actors/user-schedules.js");
	// Every recurrence that comes due at all comes due a few seconds on, so the check sees run after run.
	const real = schedules.SCHEDULE_CLOCK.next;
	schedules.SCHEDULE_CLOCK.next = (cron, zone, after) => (real(cron, zone, after) === null ? null : after + EVERY_MS);
	// One firing is dropped on request, as a server that stopped right after RivetKit took the schedule would.
	const { user } = await import("../server/src/actors/user.js");
	const tick = user.config.actions!.internalScheduleTick;
	const lose = process.env.WLP_CHECK_LOSE_FIRING!;
	user.config.actions!.internalScheduleTick = async c => {
		if (!existsSync(lose)) return tick(c);
		rmSync(lose);
	};
	await import("../server/src/index.js");
} else
	await run().then(
		() => process.exit(0),
		error => {
			console.error(error);
			process.exit(1);
		},
	);
