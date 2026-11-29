/**
 * Webhooks that file work items (server/src/hooks/, server/src/actors/user-hooks.ts).
 * Run from server with npx tsx ../scripts/inbound-hook-check.ts.
 *
 * `presets` reads sample payloads without a server. `delivery` starts a server with the GitHub stand-in and posts
 * to a webhook's address: its cases share state and run in order. WLP_CHECK_SECTIONS selects by those two names.
 */
// First: the server modules this check imports sign service tokens with the key the server under test gets.
import "./check-secret.js";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localListeners } from "./check-listeners.js";
import { Report } from "./check-report.js";
import { matchesSection } from "./check-sections.js";
import { sleep, waitFor } from "./check-wait.js";
import { GithubStandin } from "./github-standin.js";
import { readProvenance } from "./issue-intake-fixture.js";
import { loginHttp } from "./login-http.js";

const origin = "http://127.0.0.1:5173";
/** How long a repeat files nothing after its item ended, in the server under test. */
const QUIET_MS = 3_000;
/** The daily cap of the account under test: the cases before the cap's file four items. */
const DAILY_CAP = 5;
const report = new Report();

const sentryIssue = (id: string, title: string, action = "created") => ({
	action,
	installation: { uuid: "a8e5d37a-696c-4c54-adb5-b3f28d64c7de" },
	data: {
		issue: {
			id,
			shortId: "STOREFRONT-1A",
			title,
			culprit: "checkout/cart.ts in total",
			level: "error",
			status: "unresolved",
			web_url: `https://sentry.example.test/organizations/acme/issues/${id}/`,
			project: { id: "1", slug: "storefront", name: "Storefront" },
			metadata: { type: "TypeError", value: "Cannot read properties of undefined (reading 'id')" },
		},
	},
});

async function presets() {
	const { hookTask } = await import("../server/src/hooks/task.js");
	const read = (payload: unknown, headers: Record<string, string> = {}) =>
		hookTask({
			hookName: "Ops alerts",
			payload,
			header: name => headers[name] ?? null,
			dedupeHeader: "x-windlass-dedupe",
		});

	await report.check("presets: a Sentry issue is named, keyed by its issue id and quoted", () => {
		const long = "TypeError: Cannot read properties of undefined (reading 'id') in the checkout total of a cart";
		const first = read(sentryIssue("4509877862", long), { "sentry-hook-resource": "issue" });
		assert.equal(first.preset, "sentry");
		assert.equal(first.skip, null);
		assert.equal(first.task.title.length, 80);
		assert.ok(first.task.title.endsWith("…") && long.startsWith(first.task.title.slice(0, -1)));
		const { body } = first.task;
		assert.ok(
			body.startsWith("From the webhook “Ops alerts”, sent by Sentry.\n\nWhat it sent, written by another system."),
		);
		for (const line of [
			"> Level: error",
			"> Where: checkout/cart.ts in total",
			"> Project: storefront",
			"> Link: https://sentry.example.test/organizations/acme/issues/4509877862/",
			"> ```json",
			'>       "shortId": "STOREFRONT-1A",',
		])
			assert.ok(body.includes(line), line);
		// Everything after the platform's two sentences is quoted.
		assert.ok(
			body
				.split("\n")
				.slice(3)
				.every(line => line.startsWith(">")),
		);
		// Another event of the same issue is the same alert; another issue is not. The shape alone is enough.
		assert.equal(read(sentryIssue("4509877862", "Something else")).dedupe, first.dedupe);
		assert.notEqual(read(sentryIssue("4509877863", long)).dedupe, first.dedupe);
		const alert = {
			action: "triggered",
			data: { event: { issue_id: "4509877862", title: "Boom" }, triggered_rule: "Prod" },
		};
		assert.equal(read(alert).dedupe, first.dedupe);
		assert.ok(read(alert).task.body.includes("> Rule: Prod"));
		assert.match(read(sentryIssue("4509877862", long, "resolved")).skip ?? "", /^Sentry sent “resolved”/);
	});

	await report.check("presets: PagerDuty, Alertmanager and a plain sender", () => {
		const incident = (type: string) => ({
			event: {
				id: "01DEN4HPBQAAAG05V5QQYBRZMF",
				event_type: type,
				resource_type: "incident",
				data: {
					id: "PGR0VU2",
					type: "incident",
					html_url: "https://acme.pagerduty.test/incidents/PGR0VU2",
					number: 2,
					status: "triggered",
					title: "Checkout latency over 2 s",
					service: { summary: "Storefront" },
					urgency: "high",
				},
			},
		});
		const paged = read(incident("incident.triggered"));
		assert.equal(paged.preset, "pagerduty");
		assert.equal(paged.task.title, "Checkout latency over 2 s");
		assert.ok(paged.task.body.includes("> Service: Storefront") && paged.task.body.includes("> Urgency: high"));
		assert.match(read(incident("incident.resolved")).skip ?? "", /^PagerDuty sent “incident.resolved”/);
		assert.equal(read({ ...incident("incident.triggered"), extra: 1 }).dedupe, paged.dedupe);

		const firing = (status: string, groupKey = '{}:{alertname="HighErrorRate"}') => ({
			receiver: "windlass",
			status,
			alerts: [
				{
					status,
					labels: { alertname: "HighErrorRate", severity: "page" },
					annotations: { summary: "5xx rate above 5% on checkout" },
					fingerprint: "c5a1f0d3b2e4a6f8",
					generatorURL: "https://prometheus.example.test/graph?g0.expr=up",
				},
			],
			commonLabels: { alertname: "HighErrorRate" },
			commonAnnotations: {},
			groupKey,
		});
		const fired = read(firing("firing"));
		assert.equal(fired.preset, "alertmanager");
		assert.equal(fired.task.title, "5xx rate above 5% on checkout");
		assert.ok(fired.task.body.includes("> Severity: page"));
		assert.notEqual(read(firing("firing", "{}:other")).dedupe, fired.dedupe);
		assert.equal(read(firing("resolved")).skip, "The alert resolved, which reports nothing new.");
		// Grafana sends the same shape with a title of its own.
		assert.equal(
			read({ ...firing("firing"), title: "[FIRING:1] HighErrorRate" }).task.title,
			"[FIRING:1] HighErrorRate",
		);

		const plain = read({ title: "  Nightly export\tfailed ", message: "Exit code 2" });
		assert.equal(plain.preset, "generic");
		assert.equal(plain.task.title, "Nightly export failed");
		assert.ok(plain.task.body.startsWith("From the webhook “Ops alerts”.\n"));
		assert.ok(plain.task.body.includes("> Message: Exit code 2"));
		// Without an id of the sender's, the header names the alert; without the header, the title does.
		assert.equal(read({ title: "Nightly export failed", run: 2 }).dedupe, plain.dedupe);
		assert.notEqual(read({ title: "Another" }).dedupe, plain.dedupe);
		const named = read({ title: "A" }, { "x-windlass-dedupe": "export" });
		assert.equal(read({ title: "B" }, { "x-windlass-dedupe": "export" }).dedupe, named.dedupe);
		assert.notEqual(read({ title: "A" }).dedupe, named.dedupe);
		// Text a reader cannot see does not ride along, and a payload with nothing to name it still files.
		assert.equal(read({ title: "Fix‮ it<!-- now -->" }).task.title, "Fix it");
		assert.equal(read([1, 2]).task.title, "Request from Ops alerts");
		assert.ok(read({ blob: "x".repeat(30_000) }).task.body.includes("(cut: the payload is longer)"));
		assert.ok(read({ blob: "x".repeat(30_000) }).task.body.length <= 20_000);
	});
}

async function delivery() {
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
	const storage = mkdtempSync(join(tmpdir(), "wlp-hook-"));
	Object.assign(process.env, github.env(), {
		WLP_SANDBOX: "fake",
		WLP_DEMO: "1",
		WLP_ITEMS: "1",
		WLP_INBOUND_WEBHOOKS: "1",
		WLP_FACTORY_GITHUB_ITEMS_PER_DAY: String(DAILY_CAP),
		WLP_WEB_ORIGINS: origin,
		WLP_HTTP_PORT: String(port),
		WLP_PUBLIC_URL: api,
		// Slow turns: an item filed here is still open when its alert repeats.
		WLP_FAKE_DELAY_MS: "60000",
		WLP_MAX_KEPT_SANDBOXES: "unlimited",
		RIVETKIT_STORAGE_PATH: storage,
		RIVET_RUN_ENGINE_PORT: String(engine),
		RIVET_LOG_LEVEL: "silent",
	});
	for (const key of ["RIVET_ADMIN_TOKEN", "RIVET_ENDPOINT", "RIVET_ENGINE", "PORT", "WLP_FACTORY_ORCHESTRATE"])
		delete process.env[key];
	const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--node"], {
		cwd: fileURLToPath(new URL("../server", import.meta.url)),
		stdio: process.env.WLP_HOOK_CHECK_LOG ? "inherit" : "ignore",
	});
	const stopped = new Promise(resolve => child.once("exit", resolve));
	try {
		await waitFor(
			"platform HTTP",
			async () => {
				assert.equal(child.exitCode, null, "server exited");
				return (await fetch(api + "/platform/info").catch(() => null))?.ok;
			},
			90_000,
			100,
		);
		const { createClient } = await import("../server/src/client.js");
		const { serviceParams } = await import("../server/src/auth.js");
		const client = createClient<import("../server/src/registry.js").Registry>({
			endpoint: `http://127.0.0.1:${engine}`,
		});
		const auth = await loginHttp(api).demo();
		const uid = auth.profile.uid;
		const owner = client.user.getOrCreate([uid], { params: { token: auth.token } });
		// The account's GitHub user has the App installed before connecting, as a person who installed it does.
		const installation = github.addInstallation("acme", "Organization");
		const repo = github.addRepository({ installation, owner: "acme", name: "storefront" });
		repo.access.set("installer", "write");
		const readOnly = github.addRepository({ installation, owner: "acme", name: "docs" });
		readOnly.access.set("installer", "read");
		github.addUser("installer");
		const connect = await owner.githubConnect({ origin });
		const back = await fetch(github.authorize("installer", connect.url), { redirect: "manual" });
		await owner.githubComplete(back.headers.get("location")!.split("#github=")[1]);

		const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
			fetch(url, {
				method: "POST",
				headers: { "content-type": "application/json", ...headers },
				body: typeof body === "string" ? body : JSON.stringify(body),
			});
		/** The status, the JSON answer, and the answer's whole text for what it must not say. */
		const send = async (url: string, body: unknown, headers?: Record<string, string>) => {
			const answer = await post(url, body, headers);
			const text = await answer.text();
			return { status: answer.status, text, json: JSON.parse(text) as Record<string, string>, headers: answer.headers };
		};
		const items = () => owner.listItems({ source: "webhook" });
		const titled = async (title: string) => (await items()).filter(item => item.title === title);
		const filed = (title: string, count = 1) =>
			waitFor(`“${title}” filed`, async () => {
				const found = await titled(title);
				return found.length >= count && found;
			});
		const probe = (id: string) =>
			client.workItem.get([uid, id], { params: serviceParams() }) as unknown as {
				checkProvenance(): Promise<{ untrusted: string[] | null }>;
			};

		let hook!: Awaited<ReturnType<typeof owner.createHook>>;
		await report.check("delivery: a webhook is made once, and its address is never shown again", async () => {
			assert.deepEqual(await owner.hooks(), []);
			hook = await owner.createHook({ name: "  Ops   alerts ", repository: { id: repo.id } });
			assert.match(hook.url, new RegExp(`^${api}/hooks/${uid}\\.[A-Za-z0-9_-]{43}$`));
			assert.equal(hook.signingSecret, null);
			const { id, createdAt, ...rest } = hook.hook;
			assert.match(id, /^hook_[a-f0-9]{16}$/);
			assert.deepEqual(rest, {
				name: "Ops alerts",
				repository: { provider: "github", id: repo.id, owner: "acme", name: "storefront" },
				branch: "",
				mode: "single",
				signed: false,
				usedAt: null,
				problem: null,
			});
			const listed = JSON.stringify(await owner.hooks());
			assert.ok(listed.includes(id) && !listed.includes(hook.url.split(".").at(-1)!));
			await assert.rejects(owner.createHook({ name: "", repository: { id: repo.id } }), { code: "bad_input" });
			await assert.rejects(owner.createHook({ name: "A “quoted” name", repository: { id: repo.id } }), {
				code: "bad_input",
			});
			await assert.rejects(owner.createHook({ name: "Docs", repository: { id: readOnly.id } }), {
				code: "bad_input",
				message: "Your GitHub account needs write access to this repository.",
			});
			await assert.rejects(
				owner.createHook({ name: "Plans", repository: { provider: "gitlab", id: 7 }, mode: "orchestrate" }),
				{ code: "bad_input", message: "GitLab repositories take Quick items only. Choose Quick for this webhook." },
			);
			assert.equal((await owner.hooks()).length, 1);
		});

		await report.check("delivery: a valid delivery is answered at once and files an untrusted item", async () => {
			const title = "Checkout fails with a 500";
			const started = performance.now();
			const answer = await send(hook.url, {
				title,
				message: "POST /checkout answers 500 since 14:02",
				url: "https://x.test/1",
			});
			assert.equal(answer.status, 202, answer.text);
			assert.deepEqual(answer.json, { status: "accepted", message: "Taken. A work item is being filed." });
			assert.ok(performance.now() - started < 3_000, "the answer waited for the filing");
			const [item] = await filed(title);
			assert.equal(item!.source, "webhook");
			assert.deepEqual(item!.hook, { name: "Ops alerts" });
			assert.equal(item!.origin, null);
			assert.equal(item!.mode, "single");
			assert.equal(item!.repository.id, repo.id);
			assert.notEqual(item!.state, "draft");
			const view = await owner.item(item!.id);
			assert.equal(view.events[0]!.said, "Filed from the webhook “Ops alerts”.");
			assert.ok(
				view.task.body.startsWith("From the webhook “Ops alerts”.\n\nWhat it sent, written by another system."),
			);
			assert.ok(view.task.body.includes("> Message: POST /checkout answers 500 since 14:02"));
			// Marked as someone else's text: the agent is told, and such an item never merges without its owner.
			assert.deepEqual((await probe(item!.id).checkProvenance()).untrusted, ["the webhook “Ops alerts”"]);
			assert.ok(((await owner.hooks())[0]!.usedAt ?? 0) > 0);
		});

		await report.check("delivery: a wrong address, signature or body is refused, and nothing is echoed", async () => {
			const secret = hook.url.split(".").at(-1)!;
			const wrong = hook.url.slice(0, -1) + (secret.endsWith("A") ? "B" : "A");
			for (const url of [wrong, `${api}/hooks/u_nobody.${secret}`, `${api}/hooks/${uid}`, `${api}/hooks/`]) {
				const refused = await send(url, { title: "Never filed" });
				assert.equal(refused.status, 401, url.replace(secret, "…"));
				assert.deepEqual(refused.json, { code: "invalid_hook", message: "That webhook address is not valid." });
			}
			assert.equal((await fetch(hook.url)).status, 405);
			assert.equal((await send(hook.url, "not json")).json.code, "bad_input");
			const large = await send(hook.url, { title: "Never filed", blob: "x".repeat(70_000) });
			assert.equal(large.status, 413);
			assert.equal(large.json.code, "body_too_large");

			const signed = await owner.createHook({ name: "Signed", repository: { id: repo.id }, signed: true });
			assert.match(signed.signingSecret ?? "", /^whsec_[A-Za-z0-9_-]{43}$/);
			assert.equal(signed.hook.signed, true);
			assert.ok(!JSON.stringify(await owner.hooks()).includes(signed.signingSecret!));
			const body = JSON.stringify({ title: "Signed delivery" });
			const sign = (key: string, text = body) => "sha256=" + createHmac("sha256", key).update(text).digest("hex");
			for (const signature of [undefined, "sha256=00", sign("whsec_wrong"), sign(signed.signingSecret!, body + " ")]) {
				const refused = await send(signed.url, body, signature ? { "x-windlass-signature": signature } : {});
				assert.equal(refused.status, 401);
				assert.equal(refused.json.code, "bad_signature");
				assert.ok(!refused.text.includes(signed.signingSecret!) && !refused.text.includes(signed.url));
			}
			const taken = await send(signed.url, body, { "X-Windlass-Signature": sign(signed.signingSecret!) });
			assert.equal(taken.status, 202, taken.text);
			const [item] = await filed("Signed delivery");
			assert.deepEqual(item!.hook, { name: "Signed" });
			assert.equal((await titled("Never filed")).length, 0);
			// Revoked, its address is as unknown as any other.
			assert.equal((await owner.revokeHook(signed.hook.id)).length, 1);
			assert.equal((await send(signed.url, body, { "x-windlass-signature": sign(signed.signingSecret!) })).status, 401);
		});

		const sentryTitle = "TypeError: Cannot read properties of undefined (reading 'id')";
		const sentry = (title = sentryTitle, action?: string) =>
			send(hook.url, sentryIssue("4509877862", title, action), { "sentry-hook-resource": "issue" });
		await report.check("delivery: a Sentry issue files an item with its fields", async () => {
			assert.deepEqual((await sentry(sentryTitle, "resolved")).json, {
				status: "ignored",
				message: "Sentry sent “resolved”, which reports nothing new.",
			});
			assert.equal((await sentry()).json.status, "accepted");
			const [item] = await filed(sentryTitle);
			const { task } = await owner.item(item!.id);
			assert.ok(task.body.startsWith("From the webhook “Ops alerts”, sent by Sentry."));
			for (const line of ["> Level: error", "> Where: checkout/cart.ts in total", "> Project: storefront", "> ```json"])
				assert.ok(task.body.includes(line), line);
		});

		await report.check(
			"delivery: a repeat adds one line while the item is open, then is dropped, then files again",
			async () => {
				const [item] = await titled(sentryTitle);
				const again = "The webhook “Ops alerts” reported this again";
				const lines = async () => (await owner.item(item!.id)).events.filter(event => event.said.startsWith(again));
				const repeat = await sentry("The same issue under a new title");
				assert.equal(repeat.status, 202);
				assert.deepEqual(repeat.json, {
					status: "repeat",
					message: "This was reported before. Its work item is still open.",
				});
				const [line] = await waitFor("the repeat's line", async () => {
					const found = await lines();
					return found.length > 0 && found;
				});
				assert.equal(line!.said, `${again}: once since this item was filed.`);
				assert.equal(line!.by, "platform");
				// More repeats are counted, and the item is told of them at most once in a while.
				assert.equal((await sentry()).json.status, "repeat");
				assert.equal((await sentry()).json.status, "repeat");
				await sleep(500);
				assert.equal((await lines()).length, 1);
				// The repeat's own text went nowhere: no item, no note for the agent.
				assert.equal((await titled("The same issue under a new title")).length, 0);
				assert.ok(!JSON.stringify(await owner.item(item!.id)).includes("The same issue under a new title"));
				assert.equal((await items()).length, 3);

				await owner.actOnItem({ id: item!.id, action: { kind: "cancel" } });
				assert.deepEqual((await sentry()).json, {
					status: "ignored",
					message: "The work item for this ended a short while ago, so nothing new was filed.",
				});
				await sleep(QUIET_MS + 200);
				assert.equal((await sentry()).json.status, "accepted");
				const both = await filed(sentryTitle, 2);
				assert.equal(both.filter(found => found.state === "cancelled").length, 1);
				assert.equal((await items()).length, 4);
			},
		);

		await report.check("delivery: at the daily cap a delivery is refused with when to try again", async () => {
			// Four items are filed; the cap is five. The fifth is taken, and counts before its item is made.
			assert.equal((await send(hook.url, { title: "Fifth today" })).status, 202);
			const refused = await send(hook.url, { title: "Sixth today" });
			assert.equal(refused.status, 429, refused.text);
			assert.deepEqual(refused.json, {
				code: "daily_cap",
				message: `This account has filed ${DAILY_CAP} work items from other tools today, the most it may in a day. Send this again after 00:00 UTC.`,
			});
			const wait = Number(refused.headers.get("retry-after"));
			assert.ok(Number.isInteger(wait) && wait > 0 && wait <= 86_400, `retry-after ${wait}`);
			await filed("Fifth today");
			assert.equal((await send(hook.url, { title: "Sixth today" })).status, 429);
			// A repeat of an open item's alert files nothing, so the cap does not refuse it.
			assert.equal((await send(hook.url, { title: "Fifth today" })).json.status, "repeat");
			assert.equal((await titled("Sixth today")).length, 0);
			assert.equal((await items()).length, DAILY_CAP);
			assert.equal((await owner.hooks())[0]!.problem, null);
		});
	} finally {
		child.kill("SIGTERM");
		await stopped;
		await github.stop();
		rmSync(storage, { recursive: true, force: true });
	}
}

if (process.argv.includes("--node")) {
	const { requireServiceFor } = await import("../server/src/auth.js");
	const { workItem } = await import("../server/src/actors/work-item.js");
	type ItemCtx = Parameters<NonNullable<typeof workItem.config.actions>["internalView"]>[0];
	Object.assign(workItem.config.actions!, {
		checkProvenance: async (c: ItemCtx) => {
			requireServiceFor(c, "call");
			return readProvenance(c);
		},
	});
	const { HOOK_TIMING } = await import("../server/src/actors/user-hooks.js");
	HOOK_TIMING.quietMs = QUIET_MS;
	await import("../server/src/index.js");
} else {
	if (matchesSection("presets")) await presets();
	if (matchesSection("delivery"))
		await delivery().catch(error =>
			report.fail("delivery", error instanceof Error ? (error.stack ?? error.message) : String(error)),
		);
	process.exit(report.summary());
}
