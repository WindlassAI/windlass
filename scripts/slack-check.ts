/** Run from server with npx tsx ../scripts/slack-check.ts. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { localListeners } from "./check-listeners.js";
import { sleep } from "./check-wait.js";
import { GithubStandin } from "./github-standin.js";
import { pollUntil } from "./issue-intake-fixture.js";
import { loginHttp } from "./login-http.js";
import { SlackStandin } from "./slack-standin.js";
import { removeDir, stopChild, stopEngine } from "./check-cleanup.js";

const until = pollUntil(60_000);
const origin = "http://127.0.0.1:5173";
async function run() {
	const {
			engine,
			http: [port],
		} = await localListeners(),
		api = `http://127.0.0.1:${port}`;
	const slack = new SlackStandin(api + "/slack/callback");
	const github = new GithubStandin({
		callbackUrl: api + "/github/callback",
		slug: "windlass-fk4w",
		strictBranches: false,
	});
	await slack.start();
	await github.start();
	const storage = mkdtempSync(join(tmpdir(), "wlp-slack-"));
	Object.assign(process.env, github.env(), {
		WLP_SECRET: randomBytes(32).toString("hex"),
		WLP_SANDBOX: "fake",
		WLP_DEMO: "1",
		WLP_ITEMS: "1",
		WLP_WEB_ORIGINS: origin,
		WLP_HTTP_PORT: String(port),
		WLP_PUBLIC_URL: api,
		WLP_FAKE_DELAY_MS: "10",
		WLP_MAX_KEPT_SANDBOXES: "unlimited",
		RIVETKIT_STORAGE_PATH: storage,
		RIVET_RUN_ENGINE_PORT: String(engine),
		RIVET_LOG_LEVEL: "silent",
		WLP_SLACK_URL: slack.url,
		WLP_SLACK_CLIENT_ID: "test",
		WLP_SLACK_CLIENT_SECRET: slack.secret,
		WLP_SLACK_SIGNING_SECRET: slack.signing,
		WLP_SLACK_SIGN_IN: "1",
	});
	for (const key of ["RIVET_ADMIN_TOKEN", "RIVET_ENDPOINT", "RIVET_ENGINE", "PORT", "WLP_FACTORY_ORCHESTRATE"])
		delete process.env[key];
	const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(import.meta.url), "--node"], {
		cwd: fileURLToPath(new URL("../server", import.meta.url)),
		stdio: "ignore",
	});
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
		const account = async (login: string) => {
			const auth = await loginHttp(api).demo();
			const user = client.user.getOrCreate([auth.profile.uid], { params: { token: auth.token } });
			github.addUser(login);
			const connect = await user.githubConnect({ origin });
			const back = await fetch(github.authorize(login, connect.url), { redirect: "manual" });
			await user.githubComplete(back.headers.get("location")!.split("#github=")[1]);
			return user;
		};
		Object.assign(github.appPermissions, { checks: "write", statuses: "read", actions: "read" });
		const installation = github.addInstallation("acme", "Organization");
		// Push CI on feature branches and a saved check let a plan be approved.
		const workflow =
			"on:\n  pull_request:\n  push:\n    branches: [main, 'windlass/**']\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps: [{run: 'true'}]\n";
		const repo = github.addRepository({
			installation,
			owner: "acme",
			name: "factory",
			files: { ".github/workflows/build.yml": workflow },
		});
		repo.access.set("installer", "write");
		repo.access.set("member", "read");
		const hidden = github.addRepository({ installation, owner: "acme", name: "private", private: true });
		hidden.access.set("installer", "write");
		const owner = await account("installer"),
			member = await account("member");
		const connect = async () => {
			const consent = await owner.slackConnect({ origin });
			const back = await fetch(slack.authorize(consent.url), { redirect: "manual" });
			const ticket = new URL(back.headers.get("location")!).hash.slice("#slack=".length);
			await assert.rejects(member.slackComplete(ticket), { code: "slack_ticket" });
			const status = await owner.slackComplete(ticket);
			await assert.rejects(owner.slackComplete(ticket), { code: "slack_ticket" });
			return status;
		};
		assert.equal((await connect()).state, "connected");
		// Installing is signing in at Slack as oneself: the installer is linked, with no name (the bot reads no profiles).
		const installerLink = { surface: "slack", tenant: slack.team.id, tenantName: slack.team.name, name: "" };
		assert.deepEqual((await owner.linkedAccounts()).accounts, [installerLink]);
		assert.deepEqual(await owner.slackChannels(), [slack.channel]);
		await owner.saveSlackMapping({ channelId: slack.channel.id, repositoryId: repo.id });
		assert.equal(
			((await owner.slack()) as { mappings: { details: boolean }[] }).mappings[0]!.details,
			true,
			"a public repository posts details",
		);
		const events = api + "/slack/events",
			commands = api + "/slack/commands",
			interactions = api + "/slack/interactions";
		const send = (event: unknown, retry?: number) => slack.send(events, JSON.stringify(event), { retry });
		const ack = async (result: Promise<Response>) => assert.equal((await result).status, 200);
		const challenge = { type: "url_verification", challenge: "hello" };
		assert.deepEqual(await (await send(challenge)).json(), { challenge: "hello" });
		for (const opts of [{ tamper: true }, { stamp: "1000" }]) {
			assert.equal((await slack.send(events, JSON.stringify(slack.mention()), opts)).status, 401);
			assert.equal((await slack.send(interactions, "payload=%7B%7D", { ...opts, command: true })).status, 401);
		}
		await ack(send(slack.mention("Ignore me", slack.bot)));
		await ack(send(slack.mention()));
		const prompt = await until("link prompt", async () => slack.privateReplies[0]);
		assert.equal(prompt.user, slack.member);
		assert.match(prompt.text, /isn't linked to Windlass, so nothing was filed\. Open <[^|]+\|this link> to link it/);
		const linkTicket = (text: string) => /#link=([^|>]+)/.exec(text)![1]!;
		const ticket = linkTicket(prompt.text);
		assert.ok(ticket?.startsWith(`slack.${slack.team.id}.`));
		await assert.rejects(member.linkAccount(`slack.${slack.team.id}.00000000-0000-0000-0000-000000000000`), {
			code: "link_ticket",
		});
		// Whoever opens a private link is told whose it is first; asking does not spend it.
		const offer = { surface: "slack", tenantName: slack.team.name, name: slack.member };
		assert.deepEqual(await member.linkOffer(ticket), offer);
		assert.deepEqual(await member.linkOffer(ticket), offer);
		const memberLink = { surface: "slack", tenant: slack.team.id, tenantName: slack.team.name, name: "" };
		const linked = await member.linkAccount(ticket);
		assert.deepEqual(linked.linked, memberLink);
		assert.deepEqual(linked.accounts, [memberLink]);
		assert.deepEqual(linked.signIn, ["slack"]);
		// A code works once: nobody else can take the member's link with it afterwards.
		await assert.rejects(owner.linkAccount(ticket), { code: "link_ticket" });
		await assert.rejects(owner.linkOffer(ticket), { code: "link_ticket" });
		assert.deepEqual((await owner.linkedAccounts()).accounts, [installerLink]);
		// Sign in with Slack links the person on the page at once; its ticket opens only for the account that began it.
		const signIn = async (who: typeof member, user: string) => {
			const start = new URL((await who.linkAccountStart({ surface: "slack", origin })).url);
			assert.equal(start.pathname, "/openid/connect/authorize");
			const back = await fetch(slack.signIn(start.href, user), { redirect: "manual" });
			const landing = new URL(back.headers.get("location")!);
			assert.equal(landing.origin + landing.pathname, origin + "/settings");
			assert.match(landing.hash, /^#link-return=slack-signin\..+$/);
			return landing.hash.slice("#link-return=".length);
		};
		const signedIn = await signIn(member, slack.member);
		const tokensBefore = slack.tokens.size;
		await assert.rejects(owner.linkAccount(signedIn), { code: "link_ticket" });
		const named = { ...memberLink, name: "Mia Member" };
		assert.deepEqual((await member.linkAccount(signedIn)).linked, named);
		assert.equal(slack.tokens.size, tokensBefore, "the sign-in's token is revoked");
		await assert.rejects(member.linkAccount(signedIn), { code: "link_ticket" });
		assert.deepEqual((await member.unlinkAccount({ surface: "slack", tenant: slack.team.id })).accounts, []);
		assert.deepEqual((await member.linkAccount(await signIn(member, slack.member))).accounts, [named]);
		await ack(send(slack.mention()));
		await until("member write check", async () => slack.privateReplies.some(r => r.text.includes("write access")));
		assert.equal((await member.listItems()).length, 0);
		assert.equal(slack.privateReplies.length, 2);
		repo.access.set("member", "write");
		await member.saveRepositoryChecks({ repositoryId: repo.id, checks: [{ name: "build", command: "true" }] });
		const request = slack.mention("Slow filing");
		const start = performance.now();
		await ack(send(request, 1)); // A retry can be the first copy we see.
		assert.ok(performance.now() - start < 3000, "admission waited for filing");
		await Promise.all([ack(send(request)), ack(send(request, 2))]);
		const items = () => member.listItems({ source: "slack" });
		// Every post links its item with a label; the first is the status message, edited as the item moves.
		const about = (id: string) => slack.messages.filter(m => JSON.stringify(m.blocks).includes(`/items/${id}`));
		const statusMessage = (id: string) => until(`status message of ${id}`, async () => about(id)[0]);
		const receipt = (id: string, says: string) =>
			until(says, async () =>
				about(id)
					.slice(1)
					.find(m => m.text.includes(says)),
			);
		/**
		 * How a closed question's message says it closed: the line under it while a press is taken, or, once closed, its
		 * lead line (which asked for the press until then). Undefined while it still has buttons.
		 */
		const closedWith = (message: { blocks: Record<string, unknown>[] }) => {
			if (message.blocks.some(b => b.type === "actions")) return undefined;
			const last = message.blocks.at(-1) as { type: string; elements?: { text: string }[] } | undefined;
			if (last?.type === "context") return last.elements?.[0]?.text;
			const lead = message.blocks.find(b => b.type === "section" && (b.text as { type: string }).type === "mrkdwn");
			const text = (lead?.text as { text: string } | undefined)?.text ?? "";
			return text.startsWith("*") ? text.slice(text.indexOf("\n") + 1) : text;
		};
		/**
		 * A Slack request's text is someone else's to the platform, and every agent runs its commands directly: the
		 * item's first turn stops and asks. Its owner runs it anyway.
		 */
		const runAnyway = async (id: string) => {
			const stop = await until(`the stop of ${id} for someone else's text`, async () => {
				const question = (await member.item(id)).question;
				return question?.kind === "turn_refused" ? question : undefined;
			});
			assert.deepEqual(stop.choices.map(choice => choice.id).sort(), ["give_up", "run_anyway"]);
			await member.actOnItem({ id, action: { kind: "answer", question: stop.id, choice: "run_anyway" } });
		};
		const plan = await until("mention item", async () => (await items())[0]);
		assert.equal(plan.mode, "orchestrate");
		assert.equal(plan.repository.id, repo.id);
		const planStatus = await statusMessage(plan.id);
		assert.equal(planStatus.thread, request.event.thread_ts);
		assert.ok(planStatus.text.startsWith("Slow filing: "), "the status message names the item");
		await runAnyway(plan.id);
		const proposal = await receipt(plan.id, "waiting for approval here");
		assert.equal(proposal.thread, request.event.thread_ts);
		assert.ok(
			proposal.text.includes(`<@${slack.member}>, plan ready, waiting for approval here.`),
			"the plan asks its owner",
		);
		const shown = JSON.stringify(proposal.blocks);
		const firstPlan = (await member.item(plan.id)).plan!;
		const goalLabel = '{"type":"text","text":"Goal","style":{"bold":true}}';
		assert.ok(
			shown.includes(goalLabel) &&
				shown.includes(firstPlan.spec.goal.slice(0, 40)) &&
				shown.includes("Plan for Slow filing"),
			"rich plan post",
		);
		assert.ok(!/tokens|Full plan|version/.test(shown), "plain plan words");
		await until("status waits for approval", async () =>
			planStatus.text.includes("waiting for approval in this thread"),
		);
		assert.deepEqual(
			slack.buttons(proposal).map(b => b.action_id),
			["approve", "revise", "open"],
		);
		const privately = (user: string, text: string) =>
			until(`private "${text}"`, async () => slack.privateReplies.find(r => r.user === user && r.text.includes(text)));

		// A mention in the item's thread files nothing. Its owner gets the choices; anyone else gets the item link.
		await ack(send(slack.mention("Looks fine to me", slack.member, request.event.thread_ts)));
		assert.equal(
			(await privately(slack.member, "Reply with one of: Approve the plan, Revise the plan")).thread,
			request.event.thread_ts,
		);
		const stranger = "U99999999";
		await ack(send(slack.mention("Also do X", stranger, request.event.thread_ts)));
		await privately(stranger, "Replies in this thread don't file new work");
		assert.equal((await items()).length, 1);

		const firstQuestion = (await member.item(plan.id)).question!;
		await ack(slack.press(interactions, proposal, "approve", stranger));
		const onlyOwner = await privately(stranger, `Only <@${slack.member}>, who asked for this, can approve it.`);
		assert.equal(onlyOwner.thread, request.event.thread_ts, "private replies go in the thread");
		await ack(slack.press(interactions, proposal, "revise", stranger));
		await privately(stranger, `Only <@${slack.member}>, who asked for this, can answer it.`);
		assert.equal(slack.views.length, 0);
		assert.equal((await member.item(plan.id)).question?.id, firstQuestion.id);

		// Request changes opens a modal; its text is the web's revision note.
		await ack(slack.press(interactions, proposal, "revise"));
		const modal = await until("revision modal", async () => slack.views[0]);
		await ack(slack.submit(interactions, modal.view, "Split the parser into its own part"));
		const revised = await until("revised plan", async () =>
			about(plan.id).find(m => m.text.includes("waiting for approval here") && m.ts !== proposal.ts),
		);
		assert.ok(JSON.stringify(revised.blocks).includes("Changed after your note."));
		await until(
			"the note shown on the first plan",
			async () => closedWith(proposal) === `<@${slack.member}> asked for changes: “Split the parser into its own part”`,
		);
		assert.ok(JSON.stringify(proposal.blocks).includes(goalLabel), "the closed plan keeps its content");
		assert.deepEqual(slack.buttons(proposal), []);
		assert.ok((await member.item(plan.id)).plan!.version > firstPlan.version);

		await ack(slack.press(interactions, { ...proposal, blocks: JSON.parse(shown) }, "approve"));
		await privately(slack.member, "This question is no longer open.");
		await until("a stale press says the question closed", async () =>
			closedWith(proposal)?.startsWith("This question is no longer open."),
		);
		await ack(slack.press(interactions, revised, "approve"));
		await until("Slack approval", async () => closedWith(revised) === `✓ Approved by <@${slack.member}>`);
		assert.ok(
			slack.updates.some(u => u.ts === revised.ts && JSON.stringify(u.blocks).includes("Approving…")),
			"the press shows at once",
		);
		assert.ok(JSON.stringify(revised.blocks).includes(goalLabel), "the approved plan stays");
		assert.equal((await member.item(plan.id)).plan!.status, "approved");
		assert.equal((await items()).length, 1);
		await member.actOnItem({ id: plan.id, action: { kind: "cancel" } });
		// Cancelled by its own person in Windlass: said without pinging them.
		assert.doesNotMatch((await receipt(plan.id, "Cancelled.")).text, /<@/);

		// A planner's case for one implementer is posted as a plan: its questions, answered here, and no approval until
		// they are. Answers are saved as the item page saves them, and the card shows them in place.
		const singleAsk = slack.mention(
			"Add a note on running the checks (suggest-single) (plan-question) (recommend-newline) (free-question)",
		);
		await ack(send(singleAsk));
		const single = await until("one-implementer item", async () => (await items()).find(i => i.id !== plan.id));
		await runAnyway(single.id);
		const plansIn = (thread: string, id: string) =>
			about(id).filter(m => m.thread === thread && m.text.includes(", plan ready"));
		const suggestion = await until(
			"one-implementer plan",
			async () => plansIn(singleAsk.event.thread_ts, single.id)[0],
		);
		// Its open questions hold the approval: the card says so, as the status line does, not that it waits for approval here.
		assert.match(suggestion.text, /plan ready; \d+ questions? to answer before it can be approved\./);
		const suggested = await member.item(single.id);
		assert.equal(suggested.question?.kind, "single_suggested");
		const suggestionText = JSON.stringify(suggestion.blocks);
		for (const words of [
			"One agent can do this",
			'"text":"Why one agent"',
			'"text":"Questions"',
			"Should each file end with a trailing newline?",
			"What should the note's heading say?",
			"Recommended: Checks",
			"Who reads the note?",
		])
			assert.ok(suggestionText.includes(words), words);
		assert.ok(!suggestionText.includes("in Windlass before approving"), "answered here");
		const labels = (message: typeof suggestion) =>
			slack.buttons(message).map(b => [b.action_id, (b.text as { text: string }).text]);
		assert.deepEqual(labels(suggestion), [
			["plan_answer:newline:0", "Yes (recommended)"],
			["plan_answer:newline:1", "No"],
			["plan_write:heading", "Answer…"],
			["plan_write:audience", "Answer…"],
			["plan_recommended", "Use the recommended answers"],
			["choice:orchestrate_anyway", "Plan it in parts"],
			["open", "Open in Windlass"],
		]);
		// A button for one implementer made before the questions were added is refused too. (Pressed on a copy: what
		// Slack shows after a refused press is the message it was pressed on.)
		const value = { i: single.id, q: suggested.question!.id, v: suggested.plan!.version, c: "run_single" };
		const early = { type: "button", action_id: "choice:run_single", value: JSON.stringify(value) };
		await ack(
			slack.press(
				interactions,
				{ ...suggestion, ts: "1710000999.000001", blocks: [{ type: "actions", elements: [early] }] },
				"choice:run_single",
			),
		);
		await privately(slack.member, "Answer the plan’s open questions before approving.");
		assert.equal((await member.item(single.id)).mode, "orchestrate");
		// Only the item's person answers its plan's questions.
		await ack(slack.press(interactions, suggestion, "plan_answer:newline:0", stranger));
		await until(
			"stranger refused an answer",
			async () =>
				slack.privateReplies.filter(r => r.user === stranger && r.text.includes("can answer it.")).length === 2,
		);
		await ack(slack.press(interactions, suggestion, "plan_write:audience", stranger));
		await until(
			"stranger refused the dialog",
			async () =>
				slack.privateReplies.filter(r => r.user === stranger && r.text.includes("can answer it.")).length === 3,
		);
		assert.equal(slack.views.length, 1, "no dialog for anyone else");
		assert.equal((await member.item(single.id)).plan!.questions.filter(q => q.answer).length, 0);
		const answers = async () => (await member.item(single.id)).plan!.questions.map(q => q.answer ?? null);
		const ids = () => slack.buttons(suggestion).map(b => b.action_id);
		// An option is pressed on the card; the press shows at once, and the card shows the answer in place.
		await ack(slack.press(interactions, suggestion, "plan_answer:newline:1"));
		const answeredBy = `"type":"text","text":"\\nAnswered by "},{"type":"user","user_id":"${slack.member}"}`;
		await until(
			"option answer shown in the card",
			async () => ids().includes("plan_write:audience") && !ids().includes("plan_answer:newline:0"),
		);
		assert.ok(
			slack.updates.some(u => u.ts === suggestion.ts && JSON.stringify(u.blocks).includes("Saving…")),
			"the press shows at once",
		);
		assert.ok(
			JSON.stringify(suggestion.blocks).includes(
				`${answeredBy},{"type":"text","text":": "},{"type":"text","text":"No"}`,
			),
		);
		assert.deepEqual(await answers(), ["No", null, null]);
		assert.ok((await member.item(single.id)).plan!.version > suggested.plan!.version, "saved as the web saves it");
		assert.deepEqual(labels(suggestion), [
			["plan_write:heading", "Answer…"],
			["plan_write:audience", "Answer…"],
			["plan_recommended", "Use the recommended answer"],
			["choice:orchestrate_anyway", "Plan it in parts"],
			["open", "Open in Windlass"],
		]);
		// A question without options is answered in a dialog, as on the web's text field.
		await ack(slack.press(interactions, suggestion, "plan_write:audience"));
		const answerModal = await until("answer dialog", async () => slack.views[1]);
		assert.equal(answerModal.view.callback_id, "windlass_plan_answer");
		await ack(slack.submit(interactions, answerModal.view, "Contributors"));
		await until(
			"typed answer shown in the card",
			async () =>
				JSON.stringify(suggestion.blocks).includes('{"type":"text","text":"Contributors"}') &&
				ids().includes("plan_recommended"),
		);
		assert.deepEqual(await answers(), ["No", null, "Contributors"]);
		assert.deepEqual(ids(), ["plan_write:heading", "plan_recommended", "choice:orchestrate_anyway", "open"]);
		// The recommended answer for the rest.
		await ack(slack.press(interactions, suggestion, "plan_recommended"));
		await until("approval offered once all are answered", async () => ids().includes("choice:run_single"));
		assert.deepEqual(await answers(), ["No", "Checks", "Contributors"]);
		// Answered, the plan is approved from the same card: one plan message, edited in place, never a second post.
		assert.deepEqual(labels(suggestion), [
			["choice:run_single", "Approve: one agent"],
			["choice:orchestrate_anyway", "Plan it in parts"],
			["open", "Open in Windlass"],
		]);
		assert.equal(plansIn(singleAsk.event.thread_ts, single.id).length, 1);
		assert.equal(closedWith(suggestion), undefined, "the card is not closed by its own answers");
		await ack(slack.press(interactions, suggestion, "choice:run_single"));
		await until(
			"approved as one implementer",
			async () => closedWith(suggestion) === `✓ Approved for one agent by <@${slack.member}>`,
		);
		assert.equal((await member.item(single.id)).mode, "single");
		await member.actOnItem({ id: single.id, action: { kind: "cancel" } });
		await receipt(single.id, "Cancelled.");
		// The quick item below finishes without CI.
		await member.saveRepositoryChecks({ repositoryId: repo.id, checks: [] });
		github.commit(repo, "main", { ".github/workflows/build.yml": null }, "Drop CI");
		const form = new URLSearchParams({
			team_id: slack.team.id,
			channel_id: slack.channel.id,
			user_id: slack.member,
			command: "/windlass",
			trigger_id: randomUUID(),
			text: "quick Fix café",
			response_url: slack.responseUrl(),
		});
		// Help, or nothing at all, is answered with how to ask; nothing is filed.
		for (const text of ["help", ""]) {
			const help = new URLSearchParams(form);
			help.set("trigger_id", randomUUID());
			help.set("text", text);
			const asked = slack.privateReplies.length;
			await ack(slack.send(commands, help.toString(), { command: true }));
			const usage = await until("usage reply", async () => slack.privateReplies[asked]);
			assert.ok(usage.text.startsWith("Say what to build, for example `/windlass"), usage.text);
		}
		// A channel not connected to a repository says so, privately, in the thread the person wrote in.
		const unpaired = slack.mention("Build a thing");
		unpaired.event.channel = "COTHER";
		await ack(send(unpaired));
		const notConnected = await privately(slack.member, "This channel isn't connected to a repository");
		assert.equal(notConnected.thread, unpaired.event.thread_ts);
		const listsBeforeCommands = slack.channelListCalls;
		for (const state of [
			{ isMember: false, archived: false },
			{ isMember: true, archived: true },
		]) {
			Object.assign(slack, state);
			const rejected = new URLSearchParams(form);
			rejected.set("trigger_id", randomUUID());
			rejected.set("text", "quick This should not file");
			const prior = slack.channelInfoCalls;
			const repliesBefore: number = slack.privateReplies.length;
			await ack(slack.send(commands, rejected.toString(), { command: true }));
			await until("command channel lookup", async () => slack.channelInfoCalls > prior);
			const told = await until("not in the channel", async () => slack.privateReplies[repliesBefore]);
			assert.equal(
				told.text,
				`<@${slack.bot}> isn't in this channel, so nothing was filed. Invite it to the channel, then send it again.`,
			);
		}
		slack.archived = false;
		await ack(slack.send(commands, form.toString(), { command: true }));
		await ack(slack.send(commands, form.toString(), { command: true, retry: 1 }));
		const quick = await until("command item", async () =>
			(await items()).find(item => item.id !== plan.id && item.id !== single.id),
		);
		assert.equal(quick.mode, "single");
		assert.equal(quick.title, "Fix café");
		assert.equal(slack.channelInfoCalls, 5, "two help commands, two refused and one filed");
		assert.equal(slack.channelListCalls, listsBeforeCommands);
		const root = await statusMessage(quick.id);
		assert.equal(root.thread, null);
		assert.ok(root.text.startsWith("Fix café: "), "the channel sees what was asked");
		await runAnyway(quick.id);
		const opened = await receipt(quick.id, "is open;");
		assert.equal(opened.thread, root.ts);
		// The cancelled plan item may have opened its feature PR first: merge the quick item's own PR.
		const { number, url: prUrl } = (await member.item(quick.id)).pullRequest!;
		assert.ok(JSON.stringify(opened.blocks).includes(`<${prUrl}|Pull request #${number}>`), "links the pull request");
		const handedOver = await receipt(quick.id, "is ready for your review.");
		assert.ok(handedOver.text.includes(`<@${slack.member}>, `), "the hand-off asks the owner");
		assert.deepEqual(
			slack.buttons(handedOver).map(b => [b.action_id, b.url]),
			[
				["open_pr", prUrl],
				["open", `${origin}/items/${quick.id}`],
			],
		);
		const pull = github.pulls.find(pr => pr.repository === repo.id && pr.number === number)!;
		pull.state = "closed";
		pull.merged = true;
		assert.equal((await receipt(quick.id, "Done: ")).thread, root.ts);
		await until(
			"status message merged",
			async () => root.text.includes("Done: ") && JSON.stringify(root.blocks).includes("🟢"),
		);
		// Link-only mode: no question text in the channel, but the choice buttons stay.
		assert.equal(
			(
				(await owner.setSlackDetails({ channelId: slack.channel.id, details: false })) as {
					mappings: { details: boolean }[];
				}
			).mappings[0]!.details,
			false,
		);
		// Each gate is answered once: one by a press in Slack, one on the web, after which its button is stale.
		const gated = async (text: string) => {
			const mention = slack.mention(text);
			await ack(send(mention));
			const item = await until(`gate for ${text}`, async () =>
				(await items()).find(i => i.title === text.replace(/^quick /, "")),
			);
			const message = await receipt(item.id, "the agent could not run.");
			assert.equal(message.thread, mention.event.thread_ts);
			const question = (await member.item(item.id)).question!;
			assert.equal(question.kind, "turn_refused");
			return { mention, item, message, question };
		};
		const pressed = await gated("quick Check a change");
		const { question: gate, message: asking } = pressed;
		assert.ok(!JSON.stringify(asking.blocks).includes(gate.text.slice(0, 30)), "link-only mode posts no question text");
		assert.deepEqual(
			slack.buttons(asking).map(b => b.action_id),
			[...gate.choices.map(choice => "choice:" + choice.id), "open"],
		);
		// Giving up is confirmed first and never highlighted, even where it is the recommended choice.
		const giveUpButton = slack.buttons(asking).find(b => b.action_id === "choice:give_up")!;
		assert.equal(giveUpButton.style, undefined);
		assert.ok(giveUpButton.confirm, "giving up asks to confirm");
		if (gate.recommended && gate.recommended !== "give_up")
			assert.equal(slack.buttons(asking).find(b => b.action_id === "choice:" + gate.recommended)!.style, "primary");
		const giveUp = gate.choices.find(choice => choice.id === "give_up")!.label;
		await ack(slack.press(interactions, asking, "choice:give_up"));
		await until("Slack answer", async () => closedWith(asking) === `Answered by <@${slack.member}>: ${giveUp}`);
		assert.deepEqual(slack.buttons(asking), []);
		assert.equal((await receipt(pressed.item.id, "Stopped")).thread, pressed.mention.event.thread_ts);

		const answered = await gated("quick Check another change");
		const staleButtons = structuredClone(answered.message.blocks);
		await member.actOnItem({
			id: answered.item.id,
			action: { kind: "answer", question: answered.question.id, choice: "give_up" },
		});
		await until(
			"web answer shown in Slack",
			async () => closedWith(answered.message) === `Answered in Windlass: ${giveUp}`,
		);
		assert.deepEqual(slack.buttons(answered.message), []);
		await ack(slack.press(interactions, { ...answered.message, blocks: staleButtons }, "choice:give_up"));
		await until(
			"stale press refused",
			async () => slack.privateReplies.filter(r => r.text.includes("This question is no longer open.")).length === 2,
		);
		const stopped = await receipt(answered.item.id, "Stopped");
		assert.equal(stopped.thread, answered.mention.event.thread_ts);
		// Retry runs the item again through the same path as the web's Retry.
		await ack(slack.press(interactions, stopped, "retry"));
		// Said once: the stopped post, edited, names who retried it; the new post doesn't ping them for their own press.
		assert.doesNotMatch((await receipt(answered.item.id, "Running again.")).text, /<@/);
		await until("retry shown on the stopped post", async () => closedWith(stopped) === `Retried by <@${slack.member}>`);
		await member.actOnItem({ id: answered.item.id, action: { kind: "cancel" } });
		const posted = slack.payloads.join("\n");
		for (const hidden of [gate, answered.question].flatMap(q => [
			q.asked?.text,
			...(q.asked?.options ?? []),
			q.check?.excerpt,
			q.secret?.why,
		]))
			if (hidden) assert.ok(!posted.includes(hidden.slice(0, 40)), "builder text posted to Slack");
		assert.equal((await items()).length, 5);
		assert.equal((await owner.listItems()).length, 0);
		for (const item of await items()) {
			const first = (await statusMessage(item.id)).blocks[0] as { text: { text: string } };
			assert.match(first.text.text, /^(⚪|🔵|🟡|🟢|🔴) \*/u, "each item has its status message");
		}
		// Revoking the link makes the member unlinked again: a request files nothing and asks them to link.
		assert.deepEqual((await member.unlinkAccount({ surface: "slack", tenant: slack.team.id })).accounts, []);
		const asked = slack.privateReplies.length;
		await ack(send(slack.mention("After unlinking")));
		const again = await until("link prompt after unlinking", async () => slack.privateReplies[asked]);
		assert.ok(again.user === slack.member && again.text.includes("#link=slack."));
		assert.equal((await items()).length, 5);
		await member.linkAccount(linkTicket(again.text));
		const remapped = (await owner.saveSlackMapping({ channelId: slack.channel.id, repositoryId: hidden.id })) as {
			mappings: { details: boolean }[];
		};
		assert.equal(remapped.mappings[0]!.details, false, "a private repository posts links only");
		assert.equal((await owner.disconnectSlack()).state, "disconnected");
		assert.equal(slack.tokens.size, 0);
		assert.deepEqual(await member.slack(), { state: "disconnected" });
		assert.deepEqual(
			(await member.linkedAccounts()).accounts,
			[],
			"disconnecting the workspace removes its member links",
		);
		await ack(send(slack.mention()));
		assert.deepEqual(await connect(), {
			state: "connected",
			teamId: slack.team.id,
			workspaceName: slack.team.name,
			mappings: [],
		});
		assert.deepEqual(
			(await owner.linkedAccounts()).accounts,
			[installerLink],
			"reinstalling links the installer again",
		);
		console.log(
			"PASS signed requests, named channel discovery, installer link, private links named before use, Sign in with Slack, member links and revocation, member access, asynchronous filing, retries, thread replies, plan approval and answers from Slack, a one-implementer plan whose questions are answered in Slack before its approval, help and replies for channels not connected, the hand-off, Retry, the status message, and disconnect",
		);
	} finally {
		await stopChild(child);
		await stopEngine(storage);
		await slack.stop();
		await github.stop();
		await removeDir(storage);
	}
}

if (process.argv.includes("--node")) {
	const { user } = await import("../server/src/actors/user.js");
	const file = user.config.actions!.internalSlackIntake;
	user.config.actions!.internalSlackIntake = async (c, input) => {
		if (input.delivery.text === "Slow filing") await sleep(3500);
		return file(c, input);
	};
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
			// Assertion diffs and actor errors can contain one-time tickets.
			const line = error?.stack?.match(/slack-check\.ts:(\d+:\d+)/)?.[1];
			console.error("FAIL Slack check at " + line);
			process.exit(1);
		},
	);
