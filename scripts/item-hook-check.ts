import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localListeners } from "./check-listeners.js";
import { Report } from "./check-report.js";
import { GitlabStandin } from "./gitlab-standin.js";
import { GithubStandin } from "./github-standin.js";
import { pollUntil, readProvenance } from "./issue-intake-fixture.js";
import { loginHttp } from "./login-http.js";

async function testNode() {
	const { requireServiceFor } = await import("../server/src/auth.js");
	const { workItem } = await import("../server/src/actors/work-item.js");
	type Context = Parameters<NonNullable<typeof workItem.config.actions>["internalView"]>[0];
	Object.assign(workItem.config.actions!, {
		checkAlert: async (c: Context, age: boolean) => {
			requireServiceFor(c, "call");
			if (age) {
				assert.equal(c.vars.stored!.item.state, "cancelled");
				c.vars.stored!.item.endedAt = Date.now() - 3_600_001;
			}
			return (await readProvenance(c)).untrusted;
		},
	});
	await import("../server/src/index.js");
}

async function presets() {
	const { hookPayload } = await import("../server/src/item-hook-payload.js");
	const map = (value: unknown, dedupe: string | null = null) =>
		hookPayload(JSON.stringify(value), value, { sentry: null, pagerduty: false, dedupe }, "Alerts");
	const incident = (title: string) =>
		map({ event: { event_type: "incident.triggered", data: { id: "P10", title, service: { summary: "Checkout" } } } });
	assert.equal(incident("Slow queue").task.title, "Slow queue");
	assert.equal(incident("Slow queue").key, incident("Recovered").key);
	const group = (title: string) =>
		map({ alerts: [{ fingerprint: "ab", annotations: { summary: title } }], status: "firing" });
	assert.equal(group("Memory warning").task.title, "Memory warning");
	assert.equal(group("Memory warning").key, group("Recovered").key);
	const event = (title: string) =>
		map({ data: { event: { title, web_url: "https://sentry.io/organizations/example/issues/45/events/abc/" } } });
	assert.equal(event("Crash").task.title, "Crash");
	assert.equal(event("Crash").key, event("Issue changed").key);
	assert.equal(map({ title: "One" }, "queue").key, map({ title: "Two" }, "queue").key);
	assert.notEqual(map({ title: "One" }).key, map({ title: "Two" }).key);
	assert.ok(map({ title: "A".repeat(512), text: "B".repeat(60_000) }).task.body.length < 20_000);
	assert.equal(map(null).task.title, "Alerts");
}

async function run() {
	const {
		engine,
		http: [port],
	} = await localListeners();
	const api = `http://127.0.0.1:${port}`,
		origin = "http://127.0.0.1:5173";
	const github = new GithubStandin({
		callbackUrl: api + "/github/callback",
		slug: "windlass-hook",
		strictBranches: false,
	});
	await github.start();
	const gitlab = await GitlabStandin.start({ callbackUrl: api + "/gitlab/callback" });
	const storage = mkdtempSync(join(tmpdir(), "wlp-item-hook-"));
	Object.assign(process.env, github.env(), {
		WLP_SANDBOX: "fake",
		WLP_DEMO: "1",
		WLP_ITEMS: "1",
		WLP_ITEM_WEBHOOKS: "1",
		WLP_FACTORY_GITHUB_ITEMS_PER_DAY: "3",
		WLP_GITLAB_CLIENT_ID: gitlab.clientId,
		WLP_GITLAB_CLIENT_SECRET: gitlab.clientSecret,
		WLP_GITLAB_BASE_URL: gitlab.url,
		WLP_GITLAB_REDIRECT_URL: gitlab.redirectUrl,
		WLP_API_TOKEN_PER_MINUTE: "24",
		WLP_SECRET: randomBytes(32).toString("hex"),
		WLP_WEB_ORIGINS: origin,
		WLP_HTTP_PORT: String(port),
		WLP_PUBLIC_URL: api,
		RIVETKIT_STORAGE_PATH: storage,
		RIVET_RUN_ENGINE_PORT: String(engine),
		RIVET_LOG_LEVEL: "silent",
	});
	for (const key of ["RIVET_ADMIN_TOKEN", "RIVET_ENDPOINT", "RIVET_ENGINE", "PORT", "WLP_FACTORY_ORCHESTRATE"])
		delete process.env[key];
	const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--node"], {
		cwd: fileURLToPath(new URL("../server", import.meta.url)),
		stdio: "ignore",
	});
	const stopped = new Promise(resolve => child.once("exit", resolve));
	try {
		await pollUntil(90_000)("platform HTTP", async () => {
			assert.equal(child.exitCode, null, "server exited");
			return (await fetch(api + "/platform/info").catch(() => null))?.ok;
		});
		const { createClient } = await import("../server/src/client.js");
		const { serviceParams } = await import("../server/src/auth.js");
		const client = createClient<import("../server/src/registry.js").Registry>({
			endpoint: `http://127.0.0.1:${engine}`,
		});
		const auth = await loginHttp(api).demo();
		const uid = auth.profile.uid;
		const owner = client.user.getOrCreate([uid], { params: { token: auth.token } });
		github.addUser("installer");
		const installation = github.addInstallation("acme", "Organization");
		const repo = github.addRepository({ installation, owner: "acme", name: "alerts" });
		repo.access.set("installer", "write");
		const connect = await owner.githubConnect({ origin });
		const back = await fetch(github.authorize("installer", connect.url), { redirect: "manual" });
		await owner.githubComplete(back.headers.get("location")!.split("#github=")[1]);
		const { hook, url, signingSecret } = await owner.createItemHook({
			name: "Production errors",
			repository: repo.id,
			mode: "single",
			signed: true,
		});
		assert.ok(signingSecret);
		assert.deepEqual(await owner.itemHooks(), [hook]);
		assert.deepEqual(Object.keys(hook).sort(), ["branch", "createdAt", "id", "mode", "name", "repository", "signed"]);
		const raw = JSON.stringify({
			action: "created",
			data: { issue: { id: "720", title: "Checkout timed out", culprit: "orders" } },
		});
		const signature = (body: string) => "sha256=" + createHmac("sha256", signingSecret).update(body).digest("hex");
		const post = (body = raw, sig = signature(body), address = url) =>
			fetch(address, {
				method: "POST",
				body,
				headers: { "Sentry-Hook-Resource": "issue", "X-Windlass-Signature": sig },
			});
		assert.equal(
			(await post(raw, signature(raw), url.replace(/\.[\w-]+$/, "." + randomBytes(32).toString("base64url")))).status,
			401,
		);
		assert.equal((await post(raw + "\n", signature(raw))).status, 401);
		assert.equal((await post(raw, "")).status, 401);
		assert.equal((await post("{")).status, 400);
		assert.equal((await post(" ".repeat(65_537))).status, 413);
		const items = () => owner.listItems({ source: "webhook" });
		assert.equal((await items()).length, 0);
		assert.equal((await post()).status, 202);
		const [first] = await items();
		assert.equal(first.title, "Checkout timed out");
		assert.equal(first.repository.branch, repo.defaultBranch);
		const view = await owner.item(first.id);
		assert.equal(view.state, "draft");
		assert.match(view.events[0].said, /Production errors/);
		assert.match(view.task.body, /> Location: orders/);
		assert.ok(view.task.body.includes(raw));
		const probe = client.workItem.get([uid, first.id], { params: serviceParams() }) as unknown as {
			checkAlert(age: boolean): Promise<string[]>;
		};
		assert.deepEqual(await probe.checkAlert(false), ["a webhook payload"]);
		for (const response of await Promise.all([post(), post(raw.replace("timed out", "failed"))]))
			assert.equal(response.status, 202);
		assert.equal((await items()).length, 1);
		assert.equal(
			(await owner.item(first.id)).events.filter(e => e.said.includes("received this alert again")).length,
			1,
		);
		await owner.actOnItem({ id: first.id, action: { kind: "cancel" } });
		assert.equal((await post()).status, 202);
		assert.equal((await items()).filter(i => i.id !== first.id).length, 0);
		await probe.checkAlert(true);
		assert.equal((await post()).status, 202);
		assert.equal((await items()).filter(i => i.id !== first.id).length, 1);
		const project = gitlab.addProject({ owner: "group", name: "checkout", defaultBranch: "trunk" });
		await owner.openGitlab();
		const gitlabAccount = client.userGitlab.get([uid], { params: { token: auth.token } });
		const consent = await gitlabAccount.gitlabConnect({ origin });
		const callback = await fetch(gitlab.authorize(consent.url), { redirect: "manual" });
		await gitlabAccount.gitlabComplete(new URL(callback.headers.get("location")!).hash.slice("#gitlab=".length));
		await gitlabAccount.gitlabPickProject(String(project.id));
		const gitlabHook = await owner.createItemHook({
			name: "Deploys",
			repository: `gitlab:${project.id}`,
			mode: "orchestrate",
			branch: "release",
		});
		const sendDeploy = () =>
			fetch(gitlabHook.url, { method: "POST", body: JSON.stringify({ title: "Deploy failed" }) });
		assert.equal((await sendDeploy()).status, 202);
		const deploy = (await items()).find(i => i.title === "Deploy failed")!;
		assert.equal(deploy.mode, "orchestrate");
		assert.equal(deploy.repository.provider, "gitlab");
		assert.equal(deploy.repository.branch, "release");
		assert.equal(String(deploy.repository.id), String(project.id));
		const capped = await post(raw.replace("720", "721"));
		assert.equal(capped.status, 429);
		assert.ok(Number(capped.headers.get("retry-after")) > 0);
		assert.match(await capped.text(), /daily limit.*00:00 UTC/);
		// A second hook has an independent request budget, even for the same account and address.
		const other = await owner.createItemHook({ name: "Generic", repository: repo.id, mode: "orchestrate" });
		let reply = await post("{", "", other.url);
		for (let n = 0; n < 50 && reply.status === 400; n++) reply = await post("{", "", other.url);
		assert.equal(reply.status, 429);
		assert.ok(Number(reply.headers.get("retry-after")) > 0);
		await owner.revokeItemHook(hook.id);
		assert.equal((await post()).status, 401);
	} finally {
		child.kill("SIGTERM");
		const guard = setTimeout(() => child.kill("SIGKILL"), 15_000);
		await stopped;
		clearTimeout(guard);
		try {
			const { pid } = JSON.parse(readFileSync(join(storage, ".rivetkit/var/engine/runtime.json"), "utf8"));
			process.kill(pid, "SIGTERM");
		} catch {
			/* engine stopped */
		}
		await gitlab.stop();
		await github.stop();
		rmSync(storage, { recursive: true, force: true });
	}
}

if (process.argv.includes("--node")) await testNode();
else {
	const report = new Report();
	await report.check("Webhook filing, signatures, repeat alerts and daily cap", run, error => {
		// An assertion or engine error may include the one-time hook URL.
		if (
			error instanceof assert.AssertionError &&
			typeof error.actual === "number" &&
			typeof error.expected === "number"
		)
			return `Expected ${error.expected}, received ${error.actual} at ${error.stack?.match(/item-hook-check\.ts:(\d+:\d+)/)?.[1]}`;
		return error instanceof Error
			? "Failed at " + (error.stack?.match(/item-hook-check\.ts:(\d+:\d+)/)?.[1] ?? error.name)
			: "Failed";
	});
	await report.check("Alert presets and generic JSON", presets);
	process.exit(report.summary());
}
