/**
 * GitHub, GitLab, Linear, Jira, Slack and webhooks (user-hooks.ts) share one user queue, daily cap and reservation table.
 * Each intake keeps its permission checks, delivery identity and item binding separate.
 */

import { createHash } from "node:crypto";
import { gitlabApp } from "../gitlab/connect.js";
import { GitlabError, record, text } from "../gitlab/app.js";
import { gitlabCodeHost } from "../gitlab/host.js";
import { decimalId } from "../gitlab/ids.js";
import { gitlabLogin, type GitlabDelivery } from "../gitlab/webhook.js";
import { hostCaps } from "../codehost/capabilities.js";
import { isAddressed } from "../codehost/address.js";
import { marker, postOnce, type IssueWriter } from "../codehost/issue-notes.js";
import { askerOn } from "../sources/issue.js";
import { refusals, signed } from "../sources/wording.js";
import { slackAsker, slackReplies } from "../slack/words.js";
import { serviceParams } from "../auth.js";
import type { JiraReservation } from "./jira-site.js";
import { mayUse } from "../access.js";
import { config } from "../config.js";
import type { CreateItemInput, GithubId, ItemFiler, ItemSummary, UserProfile } from "../contract.js";
import {
	issueMode,
	linearIdentifier,
	trackerId,
	trackerName,
	taskOfText,
	taskOfTracker,
	taskOfSlack,
	type GitlabBinding,
	type Intake,
	type JiraFiling,
	type SlackFiling,
	type SlackBinding,
	type LinearFiling,
	type TrackerFiled,
	type TrackerRefusal,
} from "../factory/intake.js";
import { githubApp } from "../github/app.js";
import { isGithubId } from "../github/ids.js";
import { GithubProblem, problemOf, resolveBoundRepository, resolveRepository } from "../github/repos.js";
import { ownFiling, sourceCaps } from "../sources/registry.js";
import { SOURCE_IDS, type SourceId } from "../sources/types.js";
import { accountLimits } from "../user-limits.js";
import { gitlabAccess, type HasClient, isActorGone, itemActor } from "./internal.js";
import { type Surface, surfaceAccountsOf } from "./surface-accounts.js";
import type { ItemsCtx, ItemsState } from "./user-items.js";

/** A person who filed from another surface, resolved to the Windlass user they linked. */
export type Filer = { uid: string; verified: true; filer: ItemFiler };

/**
 * The one way every intake learns whose item a delivery is: the person on the surface who triggered it (added the label,
 * mentioned Windlass, assigned the issue), as the Windlass user they linked. Null when they linked none: then nothing is
 * filed for them, under nobody else's account. `tenant` is where the id is the surface's: a GitHub installation (which the
 * linked account must also have), a Slack team, a Linear workspace, Jira's `JIRA_TENANT`, a GitLab instance.
 */
export async function resolveFiler(
	c: HasClient,
	surface: Surface | "github",
	tenant: string,
	externalUserId: string | null | undefined,
): Promise<Filer | null> {
	if (!externalUserId) return null;
	let uid: string | null = null;
	try {
		if (surface === "github") {
			const link = await c.client().githubAccount.get([externalUserId], serviceOptions()).internalWho();
			if (link?.installations.some((id: GithubId) => String(id) === tenant)) uid = link.uid;
		} else uid = await surfaceAccountsOf(c, surface, tenant).internalWho(externalUserId);
	} catch (error) {
		if (!isActorGone(error)) throw error;
	}
	return uid ? { uid, verified: true, filer: { surface, externalUserId, verified: true } } : null;
}
const serviceOptions = () => ({ params: serviceParams() });

/** The sources of an item filed from an issue: the ones that share the queue, the cap and the reservations. */
export const INTAKE_SOURCES: ReadonlySet<ItemSummary["source"]> = new Set(SOURCE_IDS);

/** The in-memory scope of an issue-filed creation's key (`ItemsState.created`): apart from the web's and the API's, with one namespace for external intake (their keys differ in form). */
export const intakeScope = (key: string) => "intake:" + key;

const queues = new WeakMap<ItemsState, Promise<unknown>>();

/**
 * Runs a filing after every earlier one of this user's, whichever tracker it came from: all share the user's budget, so
 * the cap is read and the reservation made one filing at a time. A filing that fails does not hold up the next.
 */
export function inIntakeQueue<T>(c: ItemsCtx, job: () => Promise<T>): Promise<T> {
	const next = (queues.get(c.vars.items) ?? Promise.resolve()).then(job);
	queues.set(
		c.vars.items,
		next.catch(() => {}),
	);
	return next;
}

export async function existingItem(c: Pick<ItemsCtx, "client">, uid: string, id: string) {
	try {
		return await itemActor(c, uid, id).internalSummary();
	} catch (error) {
		if (!isActorGone(error) && (error as { code?: string })?.code !== "item_not_found") throw error;
	}
}

/**
 * The one cap on items filed from an issue: how many a day, all external intakes together, drafts among them. A flood of
 * labelled issues stops here. A filing interrupted after its key was reserved counts as filed (`github_item_keys` rows the
 * index does not have yet), and `resuming` is the id of one that is being finished, which the cap does not refuse again.
 * `waiting`: filings already accepted that have reserved no key yet (a webhook's deliveries), which count too.
 * Returns the limit when it is reached.
 */
export async function quotaRefusal(c: ItemsCtx, resuming?: string, waiting = 0): Promise<number | null> {
	const filed = [...c.vars.items.items.values()].filter(i => INTAKE_SOURCES.has(i.source) && !i.parent);
	const midnight = Math.floor(Date.now() / 86_400_000) * 86_400_000;
	const { githubItemsPerDay } = accountLimits(c.vars.items.limits).factory;
	const unindexed = "FROM github_item_keys k WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.id=k.id)";
	const [pending] = await c.db.execute<{ count: number; reserved: number }>(
		`SELECT count(*) AS count, count(CASE WHEN id=? THEN 1 END) AS reserved ${unindexed} AND created_at >= ? AND created_at < ?`,
		resuming ?? null,
		midnight,
		midnight + 86_400_000,
	);
	if (
		!pending.reserved &&
		filed.filter(i => i.createdAt >= midnight && i.createdAt < midnight + 86_400_000).length +
			pending.count +
			waiting >=
			githubItemsPerDay
	)
		return githubItemsPerDay;
	return null;
}

export function intakeInput(
	task: { title: string; body: string; acceptance: string[] },
	mode: "single" | "orchestrate",
	repository: { id: GithubId; branch: string },
	start: boolean,
	key: string,
): CreateItemInput {
	return { ...task, mode, repository, start, idempotencyKey: key };
}

export const isEnded = (item: Pick<ItemSummary, "state">) =>
	item.state === "done" || item.state === "failed" || item.state === "cancelled";

/** A GitLab issue's filings are keyed like the trackers': this base, then the generation. */
const gitlabBase = (projectId: string, iid: string) => `gitlab:${projectId}:${iid}:`;

/**
 * An issue's filings from the keys `<base><generation>`: those the index holds, and one the index does not yet (an
 * interrupted filing). `open` is the item still running, `resuming` an interrupted filing to finish, `ended` the
 * latest item once it ended, and `generation` the one this filing takes: an ended item lets the issue be filed again.
 */
export function filings(c: Pick<ItemsCtx, "vars">, base: string) {
	const prefix = intakeScope(base);
	const made = [...c.vars.items.created].flatMap(([key, entry]) =>
		key.startsWith(prefix) && /^\d+$/.test(key.slice(prefix.length))
			? [{ generation: Number(key.slice(prefix.length)), id: entry.id }]
			: [],
	);
	const last = made.sort((a, b) => a.generation - b.generation).at(-1);
	const held = last && c.vars.items.items.get(last.id);
	const resuming = last && !held ? last : undefined;
	return {
		open: last && held && !isEnded(held) ? last.id : undefined,
		ended: held && isEnded(held) ? held : undefined,
		resuming,
		generation: resuming?.generation ?? (last?.generation ?? 0) + 1,
	};
}

export type SiteJiraFiling = JiraFiling & { plan: JiraReservation };

export async function fileTrackerIssue(
	c: ItemsCtx,
	f: LinearFiling | SiteJiraFiling,
	itemId: (uid: string, key: string) => string,
	file: (profile: UserProfile, input: CreateItemInput, source: SourceId, intake: Intake) => Promise<ItemSummary>,
): Promise<TrackerFiled> {
	const { profile } = c.vars,
		{ issue, trigger } = f;
	const jira = "project" in f ? f : null,
		sourceId: SourceId = jira ? "jira" : "linear",
		tracker = jira ? "Jira" : "Linear";
	if ("team" in f) {
		const { team } = f;
		if (
			!(
				issue &&
				trigger &&
				team &&
				f.repository &&
				trackerId(issue.id) &&
				linearIdentifier(issue.identifier) &&
				trackerId(team.id) &&
				trackerId(team.workspaceId) &&
				isGithubId(f.repository.id) &&
				(trigger.via === "label" || trigger.via === "assignment") &&
				Number.isFinite(trigger.at) &&
				trackerId(trigger.sender?.id) &&
				typeof issue.title === "string" &&
				typeof issue.description === "string" &&
				Array.isArray(issue.labels) &&
				(issue.creator === null || (trackerId(issue.creator?.id) && typeof issue.creator.name === "string")) &&
				(issue.soleAuthor === undefined || issue.soleAuthor === true) &&
				typeof issue.url === "string" &&
				/^https:\/\/[^\s/]+\//.test(issue.url)
			)
		)
			return { kind: "refused", reason: "The Linear issue was not well formed." };
	}
	const keyPrefix = jira ? `jira:${jira.project.siteId}:${issue.id}:` : `linear:${issue.id}:`;
	if (!profile || !mayUse(profile, config.access))
		return { kind: "ignored", why: "The owner may not use Windlass here." };
	if (issue.closed) return { kind: "ignored", why: `The issue is closed in ${tracker}.` };
	const uid = profile.uid;

	// The issue's earlier filings, from the keys; the Jira site actor has already chosen the generation.
	const prefix = intakeScope(keyPrefix);
	let generation = jira?.plan.generation ?? 1;
	if (!jira) {
		const found = filings(c, keyPrefix);
		if (found.open) return { kind: "exists", itemId: found.open };
		generation = found.generation;
	}
	const resuming = c.vars.items.created.get(prefix + generation);
	const indexed = resuming && c.vars.items.items.get(resuming.id);
	if (indexed) return { kind: "exists", itemId: indexed.id };
	if (trigger.lapsed && !resuming) return { kind: "ignored", why: "The issue no longer has what qualified it." };

	const refuse = (reason: string, refusal: TrackerRefusal): TrackerFiled => ({
		kind: "refused",
		reason,
		refusal,
		generation,
		...(refusal.code === "daily" && { dailyCap: true as const }),
	});
	if (!config.items) return refuse("Not taken: work items are off.", { code: "off" });
	const app = githubApp(),
		connection = c.vars.github;
	if (!app || !connection)
		return refuse("Not taken: GitHub is not connected, so there is no repository to file this on.", {
			code: "connection",
		});
	let repository;
	try {
		const resolved = await resolveRepository(app, connection, f.repository.id, "read");
		repository = resolved.repository;
		if (repository.archived)
			return refuse(`Not taken: ${repository.owner}/${repository.name} is archived on GitHub.`, { code: "archived" });
		if (!resolved.described.canPush)
			return refuse(`Not taken: ${connection.user.login} cannot write to ${repository.owner}/${repository.name}.`, {
				code: "read",
			});
	} catch (error) {
		// A GitHub that cannot answer is no refusal: the delivery fails and the tracker redelivers it.
		if (error instanceof GithubProblem && error.code !== "github_unreachable" && error.code !== "github_failed")
			return refuse("Not taken: " + error.message, { code: "connection" });
		throw error;
	}

	const labels = issue.labels
		.filter((label): label is string => typeof label === "string")
		.map(label => label.trim().toLowerCase());
	const bugType = jira?.issue.issueType.trim().toLowerCase() === "bug";
	if (bugType) labels.push("bug");
	const {
		mode,
		reason: modeReason,
		refused,
	} = issueMode("", labels, process.env.WLP_FACTORY_ORCHESTRATE !== "0", sourceCaps(sourceId).quickLabels);
	const resumed = resuming && (await existingItem(c, uid, resuming.id));
	if (refused) return refuse("Not taken: Plan first is off.", { code: "planOff" });
	const cap = resumed ? null : await quotaRefusal(c, resuming?.id);
	if (cap !== null) return refuse(`Not taken: the daily limit of ${cap} is reached.`, { code: "daily", limit: cap });

	const key = keyPrefix + generation;
	// The person who asked wrote all of the issue themselves: their own text (GitHub's rule). The tracker names the
	// issue's creator and the signed delivery the sender, the linked person this files for; creating an issue is not
	// writing it, so its history must show nobody else changed the text (user-linear.ts and user-jira.ts). The item
	// keeps this snapshot: later edits to the issue never reach it.
	const trusted = ownFiling(sourceId, {
		author: issue.creator !== null && issue.creator.id === trigger.sender.id,
		soleAuthor: issue.soleAuthor === true,
	});
	const author = trackerName(issue.creator?.name),
		sender = trackerName(trigger.sender.name);
	const { task } = taskOfTracker({ ...issue, body: issue.description, author, trusted }, tracker);
	const source = { id: issue.id, identifier: issue.identifier, url: issue.url, author };
	const fields = {
		modeReason: bugType ? ("bug" as const) : modeReason,
		generation,
		via: trigger.via,
		triggeredAt: trigger.at,
		senderId: trigger.sender.id,
	};
	// Someone else's issue starts too where the person's own label or assignment is their choice to run it
	// (user-items.ts). An assignment that only gives the issue to the person's own account chooses nothing: a draft.
	const chose = !(trigger.via === "assignment" && sourceCaps(sourceId).assignsToPerson);
	const input = intakeInput(task, mode, { id: repository.id, branch: repository.defaultBranch }, trusted || chose, key);
	let intake: Intake;
	if ("project" in f) {
		const site = c.client().jiraSite.get([f.project.siteId], { params: serviceParams() });
		await site.internalReserveIssue(uid, issue.id, itemId(uid, key), f.plan);
		intake = {
			jira: {
				...fields,
				siteId: f.project.siteId,
				projectId: f.project.id,
				origin: { jira: { ...source, trusted }, sender, ...(f.filer && { filer: f.filer }) },
			},
		};
	} else
		intake = {
			linear: {
				...fields,
				workspaceId: f.team.workspaceId,
				teamId: f.team.id,
				origin: { linear: { ...source, trusted }, sender, ...(f.filer && { filer: f.filer }) },
			},
		};
	const item = await file(profile, input, sourceId, intake);
	return { kind: "filed", itemId: item.id, state: item.state };
}

export type GitlabTrigger = Extract<GitlabDelivery, { event: "issue" | "note" }>;

/** Writes on a GitLab issue as the person whose grant `access` holds: GitLab has the platform act as them. */
function gitlabWriter(
	app: NonNullable<ReturnType<typeof gitlabApp>>,
	{ project, token, viewer }: Awaited<ReturnType<typeof gitlabAccess>>,
	iid: string,
) {
	const host = gitlabCodeHost(app, { id: viewer, project, accessToken: async () => token });
	return {
		host,
		token,
		repo: project,
		issue: Number(iid),
		isOwn: comment => comment.person !== null && String(comment.person.id) === viewer,
	} satisfies IssueWriter;
}

/** GitLab notes are written with the project owner's own account (`HostCaps.actsAs`), so each says it is Windlass's. */
const relayed = { relayed: hostCaps("gitlab").actsAs === "user" };

const gitlabTrigger = (d: GitlabTrigger) => ({
	via: d.event === "note" ? ("mention" as const) : ("label" as const),
	label: "windlass",
});

/**
 * A hook identifies the subject; only the selected project's current issue and note supply task text. Once the trigger
 * is known to be the filer's own, every refusal is a note on the issue, written once, as for GitHub (sources/wording.ts).
 */
export async function fileGitlabIssue(
	c: ItemsCtx,
	delivery: GitlabTrigger,
	file: (profile: UserProfile, input: CreateItemInput, binding: GitlabBinding) => Promise<ItemSummary>,
): Promise<string | null> {
	const profile = c.vars.profile,
		app = gitlabApp();
	if (!profile || !mayUse(profile, config.access) || !app) return null;
	const projectId = decimalId(delivery.projectId),
		iid = decimalId(delivery.iid);
	if (!projectId || !iid) return null;
	let access;
	try {
		access = await gitlabAccess(c, profile.uid, projectId);
	} catch (error) {
		// A linked filer whose own GitLab connection does not hold this project files nothing, and has no grant to reply with.
		if (
			(error as { code?: string })?.code === "gitlab_project" ||
			(error as { code?: string })?.code === "gitlab_not_connected"
		) {
			console.log(`gitlab.intake.no_access uid=${profile.uid} project=${projectId}`);
			return null;
		}
		throw error;
	}
	const { project, token, viewer } = access;
	if (viewer !== delivery.senderId) return null;
	const path = `/projects/${projectId}/issues/${iid}`;
	const get = async (path: string) => {
		try {
			return record((await app.call({ path, token })).body);
		} catch (e) {
			if (e instanceof GitlabError && e.status === 404) return null;
			throw e;
		}
	};
	const issue = await get(path);
	if (!issue || issue.state !== "opened" || decimalId(issue.iid) !== iid || decimalId(issue.project_id) !== projectId)
		return null;
	let words = "",
		login = delivery.senderLogin,
		noteId: string | null = null;
	if (delivery.event === "note") {
		noteId = decimalId(delivery.noteId);
		if (!noteId) return null;
		const note = await get(`${path}/notes/${noteId}`);
		const said = note && isAddressed(text(note.body), null);
		if (
			!note ||
			decimalId(note.id) !== noteId ||
			note.system ||
			decimalId(record(note.author).id) !== viewer ||
			said == null
		)
			return null;
		words = said.trim();
		login = gitlabLogin(record(note.author).username) || login;
	} else if (!Array.isArray(issue.labels) || !issue.labels.includes("windlass")) return null;

	// The trigger is the filer's own from here: what is not filed is said on the issue.
	const writer = gitlabWriter(app, access, iid),
		host = writer.host;
	const trigger = gitlabTrigger(delivery);
	// The filer's own account writes the reply: signed as Windlass, and naming them without a mention.
	const asker = askerOn("gitlab", login, trigger, true);
	const { open, resuming, generation } = filings(c, gitlabBase(projectId, iid));
	const reply = (what: string, text: string) =>
		postOnce(writer, marker(`issue-${what}:${iid}:${generation}`), signed(relayed, text));
	const acknowledge = () =>
		host
			.react(
				token,
				project,
				delivery.event === "note"
					? { kind: "issue_comment", id: `${iid}:${delivery.noteId}` }
					: { kind: "issue", id: iid },
				"eyes",
			)
			// Acknowledgement is best effort: failure to react must never undo a successful filing.
			.catch(() => undefined);
	if (/^feature(?:\s|$)/i.test(words)) {
		await reply("refusal", refusals.feature(asker));
		return null;
	}
	if (!config.items) {
		await reply("refusal", refusals.off(asker));
		return null;
	}
	if (open) {
		await acknowledge();
		const item = c.vars.items.items.get(open);
		const pr = item?.pullRequest ? { n: item.pullRequest.number, host: hostCaps("gitlab") } : null;
		await postOnce(writer, marker(`issue-running:${iid}:${open}`), signed(relayed, refusals.running(asker, pr)));
		return open;
	}
	const limit = await quotaRefusal(c, resuming?.id);
	if (limit !== null) {
		await reply("refusal", refusals.daily(asker, limit));
		return null;
	}
	const key = gitlabBase(projectId, iid) + generation;
	const author = record(issue.author);
	// Their own issue is their own text only if nobody else changed it, read after the text above (GitHub's rule). A
	// history that cannot be read leaves it someone else's.
	const wrote = decimalId(author.id) === viewer;
	const soleAuthor =
		wrote &&
		(await app.writtenByAuthor(token, path, viewer).catch(error => {
			console.warn(`gitlab.intake.edits_unread status=${error instanceof GitlabError ? error.status : "none"}`);
			return false;
		}));
	const trusted = ownFiling("gitlab", { author: wrote, soleAuthor });
	const { task } = taskOfText({
		title: text(issue.title),
		body: text(issue.description),
		fallbackTitle: `Issue #${iid}`,
		from: `From GitLab issue #${iid}. ${project.url}/-/issues/${iid}`,
		by: trackerName(author.username),
		tracker: "GitLab",
		trusted,
		// The note is the filer's own (checked above), as a GitHub comment that asks is.
		note: words,
	});
	// Someone else's issue starts too: the person's own label or note is their choice to run it (user-items.ts).
	const input = intakeInput(task, "single", project, true, key);
	// The sender is this account's own GitLab user (checked above), linked by connecting GitLab.
	const filer = { surface: "gitlab", externalUserId: viewer, verified: true };
	const item = await file(profile, input, {
		project,
		iid,
		url: `${project.url}/-/issues/${iid}`,
		author: gitlabLogin(author.username),
		sender: login,
		via: delivery.event === "note" ? "note" : "label",
		triggeredAt: Date.now(),
		senderId: viewer,
		generation,
		trusted,
		filer,
	});
	await acknowledge();
	return item.id;
}

/**
 * A GitLab user linked to no Windlass account asked on the issue: told once per issue how to link it, by the hook's
 * owner (whom the platform acts as on GitLab), with no link to the platform.
 */
export async function replyGitlabUnlinked(c: HasClient, ownerUid: string, d: GitlabTrigger) {
	const app = gitlabApp(),
		iid = decimalId(d.iid);
	if (!app || !iid || !d.senderLogin) return;
	let access;
	try {
		access = await gitlabAccess(c, ownerUid, d.projectId);
	} catch (error) {
		const code = (error as { code?: string })?.code;
		if (code === "gitlab_project" || code === "gitlab_not_connected") return;
		throw error;
	}
	await postOnce(
		gitlabWriter(app, access, iid),
		marker(`issue-unlinked:${iid}:${d.senderId}`),
		signed(relayed, refusals.unlinked(askerOn("gitlab", d.senderLogin, gitlabTrigger(d)))),
	);
}

/** A signed request is one filing forever, even after the item ends. Called in the linked user's intake queue. */
export async function fileSlackRequest(
	c: ItemsCtx,
	f: SlackFiling,
	file: (profile: UserProfile, filing: { input: CreateItemInput; binding: SlackBinding }) => Promise<ItemSummary>,
): Promise<TrackerFiled> {
	const { profile, github: connection } = c.vars;
	const d = f.delivery;
	const asker = slackAsker(d.userId, f.repository);
	if (!profile || !mayUse(profile, config.access)) return { kind: "refused", reason: refusals.access(asker) };
	if (!config.items) return { kind: "refused", reason: refusals.off(asker) };
	// The request is the text of the person's own message alone: a thread's other messages are never read into it, so
	// what their linked Slack account wrote is theirs.
	const trusted = ownFiling("slack", { verified: f.filer?.verified === true });
	const parsed = taskOfSlack(d.text, trusted);
	if (!parsed) return { kind: "refused", reason: slackReplies.usage };
	const app = githubApp();
	if (!app || !connection) return { kind: "refused", reason: refusals.codeHost(asker, "GitHub") };
	let repository;
	try {
		const { installation } = await resolveRepository(app, connection, f.repository.id, "read");
		// Discovery may be cached. Verify current access to the mapped repository before starting work.
		repository = (await resolveBoundRepository(app, connection, f.repository.id, installation.id, "write")).repository;
	} catch (error) {
		const failure = problemOf(error, connection.user.login);
		if (failure.code === "github_failed" || failure.code === "github_unreachable") throw failure;
		return { kind: "refused", reason: refusals.read(asker) };
	}
	const key = "slack:" + createHash("sha256").update(`${d.teamId}:${d.deliveryId}`).digest("hex");
	const held = c.vars.items.created.get(intakeScope(key));
	if (held && c.vars.items.items.has(held.id)) return { kind: "exists", itemId: held.id };
	const resumed = held && (await existingItem(c, profile.uid, held.id));
	const cap = resumed ? null : await quotaRefusal(c, held?.id);
	if (cap !== null) return { kind: "refused", reason: refusals.daily(asker, cap), dailyCap: true };
	const mode = issueMode(parsed.quick ? "quick" : "", [], process.env.WLP_FACTORY_ORCHESTRATE !== "0");
	const input = intakeInput(
		parsed.task,
		mode.mode,
		{ id: repository.id, branch: repository.defaultBranch },
		trusted,
		key,
	);
	const binding = {
		teamId: d.teamId,
		channelId: d.channelId,
		threadTs: d.threadTs,
		generation: f.generation,
		...(f.filer && { filer: f.filer }),
		trusted,
		modeReason: mode.reason,
	};
	const item = await file(profile, { input, binding });
	return { kind: "filed", itemId: item.id, state: item.state };
}
