/** Run from server with npx tsx ../scripts/jira-check.ts. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { localListeners } from "./check-listeners.js";
import { GithubStandin } from "./github-standin.js";
import { pollUntil } from "./issue-intake-fixture.js";
import { JiraStandin } from "./jira-standin.js";
import { loginHttp } from "./login-http.js";
import { removeDir, stopChild, stopEngine } from "./check-cleanup.js";

const until = pollUntil(60_000),
	origin = "http://127.0.0.1:5173";
async function run() {
	const {
			engine,
			http: [port],
		} = await localListeners(),
		api = `http://127.0.0.1:${port}`;
	const jira = new JiraStandin(api + "/jira/callback"),
		github = new GithubStandin({ callbackUrl: api + "/github/callback", strictBranches: false });
	await jira.start();
	await github.start();
	const storage = mkdtempSync(join(tmpdir(), "jira-check-"));
	Object.assign(process.env, github.env(), {
		WLP_SECRET: randomBytes(32).toString("hex"),
		WLP_SANDBOX: "fake",
		WLP_DEMO: "1",
		WLP_ITEMS: "1",
		WLP_HTTP_PORT: String(port),
		WLP_WEB_ORIGINS: origin,
		WLP_PUBLIC_URL: api,
		WLP_FAKE_DELAY_MS: "10",
		WLP_MAX_KEPT_SANDBOXES: "unlimited",
		WLP_JIRA_CLIENT_ID: "windlass",
		WLP_JIRA_CLIENT_SECRET: jira.secret,
		WLP_JIRA_AUTH_URL: jira.url,
		WLP_JIRA_API_URL: jira.url,
		WLP_JIRA_REDIRECT_URL: jira.callback,
		RIVETKIT_STORAGE_PATH: storage,
		RIVET_RUN_ENGINE_PORT: String(engine),
		RIVET_LOG_LEVEL: "silent",
	});
	for (const key of ["RIVET_ENDPOINT", "RIVET_ADMIN_TOKEN", "RIVET_ENGINE", "PORT", "WLP_FACTORY_ORCHESTRATE"])
		delete process.env[key];
	const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--node"], {
		cwd: fileURLToPath(new URL("../server", import.meta.url)),
		stdio: "ignore",
	});
	try {
		await until(
			"platform startup",
			async () => {
				assert.equal(child.exitCode, null, "platform exited");
				return (await fetch(api + "/platform/info").catch(() => null))?.ok;
			},
			90_000,
		);
		const { createClient } = await import("../server/src/client.js");
		const { serviceParams } = await import("../server/src/auth.js");
		const client = createClient<import("../server/src/registry.js").Registry>({
			endpoint: `http://127.0.0.1:${engine}`,
		});
		Object.assign(github.appPermissions, { checks: "read", statuses: "read", actions: "read", issues: "write" });
		const login = "jira-check";
		github.addUser(login);
		const repo = github.addRepository({
			owner: login,
			name: "factory",
			installation: github.addInstallation(login, "User"),
		});
		const account = async () => {
			const auth = await loginHttp(api).demo(),
				user = client.user.getOrCreate([auth.profile.uid], { params: { token: auth.token } });
			const gh = await fetch(github.authorize(login, (await user.githubConnect({ origin })).url), {
				redirect: "manual",
			});
			await user.githubComplete(new URL(gh.headers.get("location")!).hash.slice(8));
			return { user, uid: auth.profile.uid };
		};
		const { user: a, uid } = await account(),
			{ user: b } = await account();
		// Connecting Jira links the Jira account it signs in as: Ada is a's, Bob is b's.
		for (const [owner, other, person] of [
			[a, b, jira.ada],
			[b, a, jira.bob],
		] as const) {
			jira.consentAs = person;
			const callback = jira.authorize((await owner.jiraConnect({ origin })).url);
			const back = await fetch(callback, { redirect: "manual" });
			assert.equal(back.status, 302);
			assert.equal((await fetch(callback, { redirect: "manual" })).status, 400);
			const ticket = new URL(back.headers.get("location")!).hash.slice(6);
			assert.equal((await owner.jira()).state, "disconnected");
			await assert.rejects(other.jiraComplete(ticket), { code: "jira_ticket" });
			const status = await owner.jiraComplete(ticket);
			assert.ok(
				status.state === "connected" && status.connection.site === null && status.connection.sites.length === 2,
			);
			await assert.rejects(owner.jiraComplete(ticket), { code: "jira_ticket" });
			await owner.jiraSelectSite("acme");
			assert.deepEqual((await owner.linkedAccounts()).accounts, [
				{ surface: "jira", tenant: "atlassian", tenantName: "Atlassian", name: person.displayName },
			]);
		}
		const map = { projectId: "10", siteId: "acme", repositoryId: repo.id };
		await a.saveJiraMapping(map);
		await assert.rejects(b.saveJiraMapping(map), { code: "jira_project_taken" });
		let [hook, url] = [...jira.hooks][0];
		const labelled = jira.issue("acme", "101", ["windlass-quick"]),
			assigned = jira.issue("acme", "102", [], true);
		const event = {
			...jira.event(labelled, hook),
			webhookEvent: "jira:issue_updated",
			changelog: { items: [{ field: "labels", fromString: "", toString: "windlass-quick" }] },
		};
		const id = randomUUID();
		await jira.post(url, event, id, false);
		assert.equal(await jira.post(url, { ...event, matchedWebhookIds: [hook + 50] }), false);
		assert.equal(
			await jira.post(url, { ...event, issue: { ...labelled, self: "https://other.atlassian.net/issue/101" } }),
			false,
		);
		assert.equal(
			await jira.post(url, {
				...event,
				webhookEvent: "jira:issue_updated",
				changelog: { items: [{ field: "summary" }] },
			}),
			false,
		);
		labelled.fields.labels = [];
		assert.equal(await jira.post(url, event), false);
		labelled.fields.labels = ["windlass-quick"];
		assert.equal((await a.listItems()).length, 0);
		event.issue.fields.summary = "Unverified event text";
		assert.deepEqual((await Promise.all([jira.post(url, event, id), jira.post(url, event, id)])).sort(), [
			"duplicate",
			true,
		]);
		const [quick] = await a.listItems();
		assert.equal(quick.title, labelled.fields.summary);
		// Ada created the issue and its changelog shows no other writer: her own text (Linear's sole-author rule), which
		// starts at once and is not quoted.
		assert.deepEqual([quick.mode, quick.origin?.jira?.trusted, quick.fromOthers], ["single", true, undefined]);
		assert.notEqual(quick.state, "draft");
		const quickBody = (await a.item(quick.id)).task.body;
		assert.match(quickBody, /Print a greeting/);
		assert.doesNotMatch(quickBody, /> Print a greeting/);
		// One status comment per item, signed "Windlass:" and edited in place; no internal id in anything a person reads.
		const status = (item: string, says: RegExp) =>
			until(`status ${says}`, async () => {
				const [comment, ...more] = jira.marked(item, "status");
				assert.equal(more.length, 0, "one status comment");
				return comment && says.test(jira.text(comment)) && comment;
			});
		const notice = (item: string, key: RegExp) => until(`notice ${key}`, async () => jira.marked(item, key)[0]);
		const filedStatus = await status(
			quick.id,
			/^Windlass: working on this for Ada · Open in Windlass \(only they can open it\)\nStatus: .+\nQuick: no plan, work starts right away\.$/,
		);
		assert.ok(
			filedStatus.body.content[0]!.content.some(n => n.marks?.[0]?.attrs?.href === `${origin}/items/${quick.id}`),
		);
		await until("reconcile lost comment reply", async () => jira.readAfterPost);
		const pr = await until("pull request", async () => (await a.item(quick.id)).pullRequest);
		// Named by the pull request's own title at the code host.
		const title = github.pulls.find(p => p.number === pr.number)!.title;
		const change = `pull request jira-check/factory#${pr.number} "${title.replace(/[*`[\]]/g, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`;
		await status(quick.id, new RegExp(`Status: P${change.slice(1)} (is open|is ready for review|passed)`));
		await until(
			"pull request link",
			async () => jira.links.get("acme/101")?.get(`windlass:change:${quick.id}`)?.url === pr.url,
		);
		assert.equal(jira.links.get("acme/101")?.get(`windlass:item:${quick.id}`)?.url, `${origin}/items/${quick.id}`);
		Object.assign(github.pulls.find(p => p.number === pr.number)!, { state: "closed", merged: true });
		const merged = await status(quick.id, new RegExp(`Status: Done: ${change} was merged\\.`));
		assert.ok(merged.edits >= 2, "edited in place");
		await until("moved to Done", async () => jira.moves.filter(m => m.issue === "acme/101").length === 2);
		assert.deepEqual(
			jira.moves.filter(m => m.issue === "acme/101").map(m => m.to),
			["In Progress", "Done"],
			"forward to the first status of each category, preferring its usual name",
		);
		await until(
			"pull request link struck through",
			async () => jira.links.get("acme/101")?.get(`windlass:change:${quick.id}`)?.status.resolved,
		);
		for (const comment of jira.comments.filter(c => c.issue === "acme/101")) {
			assert.match(jira.text(comment), /^Windlass:/);
			assert.doesNotMatch(jira.text(comment), /i_[0-9a-f]{16}|\[windlass:/);
			assert.match(String((comment.properties[0]?.value as { key: string }).key), /^(status|notice:ready:\d+)$/);
		}

		// Her own issue is not stopped for its text, so the question the notices are checked on is a turn its provider refused.
		assigned.fields.summary += " (auth-fail)";
		assigned.fields.issuetype.name = "Bug";
		const assignment = {
			...jira.event(assigned, hook),
			webhookEvent: "jira:issue_updated",
			changelog: { items: [{ field: "assignee", from: null, to: assigned.fields.assignee!.accountId }] },
		};
		assert.equal(await jira.post(url, assignment), true);
		const failed = (await a.listItems()).find(i => i.origin?.jira?.id === assigned.id)!;
		assert.notEqual(failed.state, "draft");
		assert.equal(failed.mode, "single");
		const giveUp = async () => {
			const q = await until("the refused turn's question", async () => (await a.item(failed.id)).question);
			assert.equal(q.kind, "turn_refused");
			await a.actOnItem({ id: failed.id, action: { kind: "answer", question: q.id, choice: "give_up" } });
		};
		const asked = await notice(failed.id, /^notice:question:/);
		assert.match(
			jira.text(asked),
			/^Windlass: Ada, there is a question about this issue for you: Open in Windlass\.\nThe agent could not run\. .+\nIn Windlass you can:\n/,
		);
		// Ada's own connection posts it, and Jira notifies nobody of a mention of themselves: named, not mentioned.
		assert.equal(asked.author.accountId, jira.ada.accountId);
		assert.ok(!asked.body.content[0]!.content.some(n => n.type === "mention"));
		await giveUp();
		assert.match(jira.text(await notice(failed.id, /^notice:failed:/)), /^Windlass: Stopped on this issue/);
		await status(failed.id, /Status: Stopped/);
		assert.match(
			jira.text(jira.marked(failed.id, "status")[0]!),
			/\nFiled because the issue was assigned to the Jira account that connects Jira to Windlass\.$/,
		);
		assert.match(
			jira.text(jira.marked(failed.id, "status")[0]!),
			/Quick: the Bug issue type or bug label skips the plan/,
		);
		const site = client.jiraSite.get(["acme"], { params: serviceParams() });
		const stale = await site.internalGeneration(uid, assigned.id, Date.now() + 1);
		assert.ok(stale.kind === "file");
		await a.actOnItem({ id: failed.id, action: { kind: "retry" } });
		// "Running again" stands only until the retried work says more: here the turn is refused again at once.
		await status(failed.id, /Status: (Running again \(retried by Ada\)\.|Waiting for an answer to a question )/);
		await assert.rejects(site.internalReserveIssue(uid, assigned.id, "replacement", stale));
		// Interrupt a separate filing after its reservation, before the work-item actor exists.
		const interrupted = jira.issue("acme", "103", ["windlass"]);
		await site.internalReserveIssue(uid, interrupted.id, "i_0000000000000103", { generation: 1, activations: 0 });
		await a.removeJiraMapping(map);
		await b.saveJiraMapping(map);
		assert.equal(await jira.post(url, assignment), false);
		[hook, url] = [...jira.hooks][0];
		// From here Bob, b's own Jira account, assigns and labels: the project's new owner files as themselves.
		assigned.fields.assignee = jira.bob;
		interrupted.fields.creator = jira.bob;
		const current = jira.event(assigned, hook, jira.bob);
		assert.equal(await jira.post(url, current), true);
		assert.deepEqual(await b.listItems(), []);
		await giveUp();
		// The second failure after a retry is told too, now through the project's new owner.
		await until("second failure", async () => jira.marked(failed.id, /^notice:failed:/).length === 2);
		assert.equal(await jira.post(url, current), true);
		assert.deepEqual(await b.listItems(), []);
		const fresh = jira.event(assigned, hook, jira.bob);
		await Promise.all([jira.post(url, fresh), jira.post(url, fresh)]);
		assert.equal((await b.listItems()).length, 1);
		await assert.rejects(a.actOnItem({ id: failed.id, action: { kind: "retry" } }), { code: "item_conflict" });
		assert.equal(await jira.post(url, jira.event(interrupted, hook, jira.bob)), true);
		assert.equal(await site.internalActivateIssue(interrupted.id, uid, "i_0000000000000103", 1), false);
		assert.equal((await b.listItems()).filter(i => i.origin?.jira?.id === interrupted.id).length, 1);
		const page = { ended: true, source: "jira" as const, limit: 1 };
		const [first] = await a.listItems(page),
			[second] = await a.listItems({ ...page, before: { id: first.id, createdAt: first.createdAt } });
		assert.deepEqual([first.id, second.id], [failed.id, quick.id]);
		await b.jiraSelectSite("harbor");
		await b.saveJiraMapping({ ...map, siteId: "harbor" });
		[hook, url] = [...jira.hooks][0];
		const twin = jira.event(jira.issue("harbor", assigned.id, ["windlass"]), hook, jira.bob);
		assert.equal(await jira.post(url, twin), true);
		assert.equal((await b.listItems()).filter(i => i.origin?.jira?.id === assigned.id).length, 2);

		// The person who labels files in their own account: Ada labels on b's project and the item is a's.
		const prompts = (key: string) =>
			jira.comments.filter(
				c => c.issue === key && /^Windlass: @\w[\w ]*, your Jira account isn't linked to Windlass/.test(jira.text(c)),
			).length;
		const strangers = jira.issue("harbor", "104", ["windlass"]);
		assert.equal(await jira.post(url, jira.event(strangers, hook, jira.sam)), false);
		assert.equal(await jira.post(url, jira.event(strangers, hook, jira.sam)), false);
		assert.equal(prompts("harbor/104"), 1, "an unlinked person is asked to link once per issue");
		assert.equal((await a.listItems()).filter(i => i.origin?.jira?.id === "104").length, 0);
		assert.equal((await b.listItems()).filter(i => i.origin?.jira?.id === "104").length, 0);
		const adas = jira.issue("harbor", "105", ["windlass"]);
		assert.equal(await jira.post(url, jira.event(adas, hook, jira.ada)), true);
		const filed = (await a.listItems()).find(i => i.origin?.jira?.id === "105")!;
		assert.deepEqual(filed.origin?.filer, { surface: "jira", externalUserId: "acct:ada", verified: true });
		assert.equal((await b.listItems()).filter(i => i.origin?.jira?.id === "105").length, 0);
		// Its comments are written by the project's owner, with b's connection.
		assert.equal((await status(filed.id, /Status: /)).author.accountId, jira.bob.accountId);
		assert.equal(filed.origin?.jira?.trusted, true);

		// Someone else's issue that Ada labels herself: their text, quoted, and her label is the choice to run it, so it
		// starts and its first turn is not stopped; the item's log says who chose and when.
		const { runAnywayWords } = await import("../server/src/factory/untrusted.js");
		const bobs = jira.issue("harbor", "117", ["windlass"]);
		bobs.fields.creator = jira.bob;
		assert.equal(await jira.post(url, jira.event(bobs, hook, jira.ada)), true);
		const theirs = (await a.listItems()).find(i => i.origin?.jira?.id === "117")!;
		const bobSource = "Jira issue ENG-117 by Bob";
		assert.deepEqual([theirs.origin?.jira?.trusted, theirs.fromOthers], [false, [bobSource]]);
		assert.notEqual(theirs.state, "draft");
		const theirView = await a.item(theirs.id);
		assert.match(theirView.task.body, /> Print a greeting/);
		const chose = theirView.events.filter(
			e => e.said === runAnywayWords("windlass", [bobSource], "labelled this issue"),
		);
		assert.deepEqual(
			chose.map(e => e.by),
			[`person:${uid}`],
			theirView.events.map(e => e.said).join(" | "),
		);
		assert.ok(chose[0]!.at > 0);
		await until("someone else's issue runs its first turn without the stop", async () => {
			const view = await a.item(theirs.id);
			assert.notEqual(view.question?.kind, "turn_refused", view.question?.text);
			// Plan first: the planner's turn ran on the issue's text and filed its plan.
			return view.question?.kind === "plan_approval";
		});
		// Her own issue whose description someone else changed is not hers alone: someone else's text too.
		const edited = jira.issue("harbor", "118", ["windlass"]);
		jira.changelogs.set("harbor/118", [
			{ author: jira.ada, items: [{ field: "labels" }] },
			{ author: jira.bob, items: [{ field: "description" }] },
		]);
		assert.equal(await jira.post(url, jira.event(edited, hook, jira.ada)), true);
		const changed = (await a.listItems()).find(i => i.origin?.jira?.id === "118")!;
		assert.deepEqual([changed.origin?.jira?.trusted, changed.fromOthers], [false, ["Jira issue ENG-118 by Ada"]]);
		// Others changing fields that are not its text leave it hers.
		const relabelled = jira.issue("harbor", "119", ["windlass"]);
		jira.changelogs.set("harbor/119", [{ author: jira.bob, items: [{ field: "labels" }, { field: "status" }] }]);
		assert.equal(await jira.post(url, jira.event(relabelled, hook, jira.ada)), true);
		const hers = (await a.listItems()).find(i => i.origin?.jira?.id === "119")!;
		assert.deepEqual([hers.origin?.jira?.trusted, hers.fromOthers], [true, undefined]);
		// A changelog that cannot be read proves nothing: her own issue reads as someone else's.
		jira.changelogFailure = true;
		try {
			const unread = jira.issue("harbor", "122", ["windlass"]);
			assert.equal(await jira.post(url, jira.event(unread, hook, jira.ada)), true);
			assert.equal((await a.listItems()).find(i => i.origin?.jira?.id === "122")!.origin?.jira?.trusted, false);
		} finally {
			jira.changelogFailure = false;
		}
		// The reporter can be set to anyone: an issue someone else created with her as its reporter is not hers.
		const reported = jira.issue("harbor", "121", ["windlass"]);
		Object.assign(reported.fields, { creator: jira.bob, reporter: jira.ada });
		assert.equal(await jira.post(url, jira.event(reported, hook, jira.ada)), true);
		const notHers = (await a.listItems()).find(i => i.origin?.jira?.id === "121")!;
		assert.deepEqual([notHers.origin?.jira?.trusted, notHers.fromOthers], [false, ["Jira issue ENG-121 by Bob"]]);
		// Assigning a teammate's issue to the account that connected Jira is taking it as ordinary work, not a choice to
		// run it: a draft, with no choice recorded. Start, pressed by the person in Windlass, is the choice.
		const taken = jira.issue("harbor", "120", [], true);
		taken.fields.assignee = jira.bob;
		const selfAssigned = {
			...jira.event(taken, hook, jira.bob),
			webhookEvent: "jira:issue_updated",
			changelog: { items: [{ field: "assignee", from: null, to: jira.bob.accountId }] },
		};
		assert.equal(await jira.post(url, selfAssigned), true);
		const draft = (await b.listItems()).find(i => i.origin?.jira?.id === "120")!;
		assert.deepEqual([draft.state, draft.origin?.jira?.trusted], ["draft", false]);
		const chosen = /your choice to run text from someone else/;
		assert.ok(!(await b.item(draft.id)).events.some(e => chosen.test(e.said)));
		const begun = await b.actOnItem({ id: draft.id, action: { kind: "start" } });
		assert.equal(
			begun.events.filter(
				e => e.said === runAnywayWords("windlass", ["Jira issue ENG-120 by Ada"], "started this item"),
			).length,
			1,
			begun.events.map(e => e.said).join(" | "),
		);
		await b.actOnItem({ id: draft.id, action: { kind: "cancel" } });
		// Unlinking makes Ada unlinked again.
		assert.deepEqual((await a.unlinkAccount({ surface: "jira", tenant: "atlassian" })).accounts, []);
		const after = jira.issue("harbor", "106", ["windlass"]);
		assert.equal(await jira.post(url, jira.event(after, hook, jira.ada)), false);
		assert.equal(prompts("harbor/106"), 1);
		assert.equal((await a.listItems()).filter(i => i.origin?.jira?.id === "106").length, 0);

		// A teammate with no Jira connection links by a read-only sign-in at Atlassian; nobody's connection changes.
		const { user: c } = await account();
		const signIn = async (who: typeof c, person: typeof jira.sam) => {
			jira.consentAs = person;
			const start = new URL((await who.linkAccountStart({ surface: "jira", origin })).url);
			assert.equal(start.searchParams.get("scope"), "read:jira-user", "read-only, and no refresh token");
			const back = await fetch(jira.authorize(start.href), { redirect: "manual" });
			const landing = new URL(back.headers.get("location")!);
			assert.equal(landing.origin + landing.pathname, origin + "/settings");
			assert.match(landing.hash, /^#link-return=jira\..+$/);
			return landing.hash.slice("#link-return=".length);
		};
		const samTicket = await signIn(c, jira.sam);
		await assert.rejects(a.linkAccount(samTicket), { code: "link_ticket" });
		const sams = { surface: "jira", tenant: "atlassian", tenantName: "Atlassian", name: jira.sam.displayName };
		const result = await c.linkAccount(samTicket);
		assert.deepEqual(result.linked, sams);
		assert.deepEqual(result.accounts, [sams]);
		await assert.rejects(c.linkAccount(samTicket), { code: "link_ticket" });
		assert.equal((await c.jira()).state, "disconnected");
		assert.equal((await a.jira()).state, "connected");
		assert.equal((await b.jira()).state, "connected");
		const samFiles = jira.issue("harbor", "107", ["windlass"]);
		assert.equal(await jira.post(url, jira.event(samFiles, hook, jira.sam)), true);
		assert.equal((await c.listItems()).filter(i => i.origin?.jira?.id === "107").length, 1);
		// A refusal is the shared sentence, posted once per issue: Sam, now linked to an account with no GitHub connection.
		assert.deepEqual((await c.unlinkAccount({ surface: "jira", tenant: "atlassian" })).accounts, []);
		const { user: d } = await (async () => {
			const auth = await loginHttp(api).demo();
			return { user: client.user.getOrCreate([auth.profile.uid], { params: { token: auth.token } }) };
		})();
		await d.linkAccount(await signIn(d, jira.sam));
		const refusedIssue = jira.issue("harbor", "108", ["windlass:quick"]);
		refusedIssue.fields.creator = jira.sam;
		assert.equal(await jira.post(url, jira.event(refusedIssue, hook, jira.sam)), true);
		assert.equal(await jira.post(url, jira.event(refusedIssue, hook, jira.sam)), true);
		const refused = jira.comments.filter(c => c.issue === "harbor/108");
		assert.equal(refused.length, 1, "once per issue");
		assert.equal(
			jira.text(refused[0]!),
			"Windlass: @Sam, Windlass can't reach this repository through your GitHub connection. Connect GitHub again in Windlass Settings, then remove the windlass label and add it back.",
		);
		assert.ok(
			refused[0]!.body.content[0]!.content.some(n => n.type === "mention" && n.attrs?.id === jira.sam.accountId),
		);
		assert.deepEqual(await d.listItems(), []);
		// The connector relinks the same way without touching the connection.
		assert.equal((await a.linkAccount(await signIn(a, jira.ada))).linked.name, jira.ada.displayName);
		assert.equal((await a.jira()).state, "connected");

		assert.equal((await b.disconnectJira()).state, "disconnected");
		assert.equal(jira.hooks.size, 0);
		assert.equal(await jira.post(url, twin), false);
		console.log(
			"PASS Jira OAuth and account links, read-only link sign-in, signed intake as the person who asked, one status comment with notices, links and status moves, refusals, retry, owner handoff, paging and disconnect",
		);
	} finally {
		await stopChild(child, { graceMs: 10_000 });
		await stopEngine(storage);
		await jira.close();
		await github.stop();
		await removeDir(storage);
	}
}
if (process.argv.includes("--node")) {
	const { CI_POLLING } = await import("../server/src/github/ci.js");
	Object.assign(CI_POLLING, {
		everyMs: 250,
		crowdedEveryMs: 250,
		prEveryMs: 250,
		webhookEveryMs: 250,
		webhookCrowdedEveryMs: 250,
		webhookPrEveryMs: 250,
		noneAfterMs: 0,
	});
	await import("../server/src/index.js");
} else
	await run().then(
		() => process.exit(0),
		error => {
			// Actor errors and assertion diffs may include one-time credentials.
			console.error("FAIL Jira check", error?.code ?? "", error?.stack?.match(/jira-check\.ts:(\d+:\d+)/)?.[1] ?? "");
			process.exit(1);
		},
	);
