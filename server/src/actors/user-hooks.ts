/**
 * Webhooks inside the `user` actor: the Settings actions (make, list, revoke), taking a delivery from the route
 * (hooks/route.ts), and filing what was taken through the queue, cap and reservations every intake shares
 * (issue-intake.ts).
 *
 * A delivery is answered as soon as it is decided and saved; its item is made afterwards, by the actor's own
 * schedule. A signed webhook takes only deliveries its signer signed, each once, and their items start at once; an
 * unsigned webhook's items are drafts, since anyone who learns its address can post to it. While an alert's item is open a repeat of it only adds a line to that item; for a while after the item
 * ended a repeat is dropped; after that it is filed again.
 */

import { UserError } from "rivetkit";
import type { RawAccess } from "rivetkit/db";
import { mayUse } from "../access.js";
import { requireServiceFor, requireUser } from "../auth.js";
import { hostCaps } from "../codehost/capabilities.js";
import { config } from "../config.js";
import {
	type CreatedHook,
	type CreateItemInput,
	type GithubId,
	type Hook,
	HOOK_DEDUPE_HEADER,
	HOOKS_PATH,
	type HookSigningInput,
	type HostId,
	type ItemSummary,
	type SessionRepository,
	type UserProfile,
} from "../contract.js";
import type { WebhookBinding } from "../factory/intake.js";
import { githubApp } from "../github/app.js";
import { problemOf, resolveBoundRepository, resolveRepository } from "../github/repos.js";
import {
	checkHookSignature,
	cleanHookInput,
	cleanSigning,
	countRepeat,
	createHook,
	dueDeliveries,
	firstSeen,
	forgetSeen,
	hookOwner,
	HookProblem,
	type HookRepository,
	listHooks,
	type PendingDelivery,
	readHook,
	revokeHook,
	setHookSigning,
	useHook,
} from "../hooks/store.js";
import { hookTask } from "../hooks/task.js";
import { MINUTE_MS } from "../http-limits.js";
import { sourceCaps } from "../sources/registry.js";
import { accountLimits } from "../user-limits.js";
import { errorText } from "../util.js";
import { gitlabAccess, isActorGone, itemActor } from "./internal.js";
import { existingItem, filings, inIntakeQueue, intakeInput, intakeScope, quotaRefusal } from "./issue-intake.js";
import type { ItemsCtx, ItemsState } from "./user-items.js";

/** The action the actor's schedule fires to file what was taken. */
export const HOOK_DRAIN_ACTION = "internalHookDrain";

/** How a repeat of an alert is treated. An object so that a check can shorten the waits. */
export const HOOK_TIMING = {
	/** An open item is told of repeats at most this often. */
	noteEveryMs: 10 * MINUTE_MS,
	/** After its item ended, a repeat of an alert files nothing for this long. */
	quietMs: 60 * MINUTE_MS,
	/** A filing that failed is tried again after this long, times the attempt. */
	retryMs: 30_000,
};
/** A delivery whose filing keeps failing is given up after this many attempts. */
const MAX_ATTEMPTS = 5;

const DAY_MS = 86_400_000;

function enabled(): void {
	if (!config.items || !config.inboundHooks)
		throw new UserError("Webhooks are not available on this platform.", { code: "hooks_off" });
}

/** The platform's address as another system reaches it (WLP_PUBLIC_URL), keeping any path prefix, as GitLab's hooks do. */
const publicUrl = () =>
	(process.env.WLP_PUBLIC_URL?.trim() || `http://localhost:${config.httpPort}`).replace(/\/+$/, "");

/** Tells the user's open pages the webhooks as they are now (`UserEvents.hooks`), and answers with them. */
async function told(c: ItemsCtx): Promise<Hook[]> {
	const hooks = await listHooks(c.db);
	c.broadcast("hooks", hooks);
	return hooks;
}

function hookInput<T>(step: () => Promise<T>): Promise<T> {
	return step().catch(error => {
		if (error instanceof HookProblem) throw new UserError(error.message, { code: error.code });
		throw error;
	});
}

// ---------------------------------------------------------------------------------------------
// The repository a webhook files on
// ---------------------------------------------------------------------------------------------

/** A repository the account can file on now. `project`: a GitLab project, as its items take it. */
interface Bound {
	repository: HookRepository;
	defaultBranch: string;
	project?: SessionRepository;
}

/** Why a webhook's repository cannot be filed on, in a sentence for its owner. */
class RepositoryRefusal extends Error {}

/** How each code host says whether the account may file on a repository: one entry per host. */
const BIND: Record<HostId, (c: ItemsCtx, id: GithubId) => Promise<Bound>> = {
	github: async (c, id) => {
		const app = githubApp(),
			connection = c.vars.github;
		if (!app || !connection) throw new RepositoryRefusal("Connect GitHub in Settings to file on this repository.");
		try {
			const { installation } = await resolveRepository(app, connection, id, "read");
			// Discovery may be cached. Check write access now, as it is.
			const { repository } = await resolveBoundRepository(app, connection, id, installation.id, "write");
			return {
				repository: { provider: "github", id: repository.id, owner: repository.owner, name: repository.name },
				defaultBranch: repository.defaultBranch,
			};
		} catch (error) {
			const failure = problemOf(error, connection.user.login);
			// A GitHub that cannot answer is no refusal: the filing is tried again.
			if (failure.code === "github_failed" || failure.code === "github_unreachable") throw failure;
			throw new RepositoryRefusal("Your GitHub account needs write access to this repository.");
		}
	},
	gitlab: async (c, id) => {
		try {
			const { project } = await gitlabAccess(c, c.key[0]!, String(id));
			return {
				repository: { provider: "gitlab", id: project.id, owner: project.owner, name: project.name },
				defaultBranch: project.branch,
				project,
			};
		} catch (error) {
			const code = (error as { code?: string })?.code;
			if (code === "gitlab_off") throw new RepositoryRefusal("GitLab is not available on this platform.");
			// An account that never opened GitLab has no connection at all.
			if (code === "gitlab_project" || code === "gitlab_not_connected" || isActorGone(error))
				throw new RepositoryRefusal("Select this project in your GitLab connection in Settings to file on it.");
			throw error;
		}
	},
};

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

export const hookSettingsActions = {
	hooks: async (c: ItemsCtx): Promise<Hook[]> => {
		requireUser(c);
		enabled();
		return await listHooks(c.db);
	},

	createHook: async (c: ItemsCtx, input: unknown): Promise<CreatedHook> => {
		const profile = requireUser(c);
		enabled();
		const asked = await hookInput(async () => cleanHookInput(input));
		const host = asked.repository.provider;
		if (asked.mode === "orchestrate" && !hostCaps(host).planFirst)
			throw new UserError(
				`${sourceCaps(host).displayName} repositories take Quick items only. Choose Quick for this webhook.`,
				{ code: "bad_input" },
			);
		if (asked.mode === "orchestrate" && process.env.WLP_FACTORY_ORCHESTRATE === "0")
			throw new UserError("Plan first is off on this platform. Choose Quick for this webhook.", { code: "bad_input" });
		let bound: Bound;
		try {
			bound = await BIND[host](c, asked.repository.id);
		} catch (error) {
			if (error instanceof RepositoryRefusal) throw new UserError(error.message, { code: "bad_input" });
			throw new UserError("The repository could not be checked. Try again.", { code: "repository_unreachable" });
		}
		// Admission and minting must agree even if sign-out commits while this call waits for SQLite.
		const made = await c.db.transaction(async tx => {
			const [{ gen }] = await tx.execute<{ gen: number }>("SELECT gen FROM token_generation WHERE id = 1");
			requireUser({ key: c.key, conn: c.conn, vars: { tokenGen: gen } });
			return hookInput(() => createHook(tx, profile.uid, { ...asked, repository: bound.repository }, Date.now()));
		});
		console.log(`[wlp] hook.created uid=${profile.uid} hook=${made.hook.id} signing=${made.hook.signing ?? "none"}`);
		await told(c);
		return {
			hook: made.hook,
			url: publicUrl() + HOOKS_PATH + made.address,
			signingSecret: made.signingSecret,
			warning: made.hook.signing === null ? UNSIGNED_WARNING : null,
		};
	},

	setHookSigning: async (
		c: ItemsCtx,
		id: string,
		input: HookSigningInput,
	): Promise<{ hook: Hook; signingSecret: string | null }> => {
		const profile = requireUser(c);
		enabled();
		const changed = await hookInput(async () => {
			const given = (typeof input === "object" && input !== null ? input : {}) as Partial<HookSigningInput>;
			const signing = cleanSigning(given.signing, given.secret, false)!;
			return setHookSigning(c.db, profile.uid, id, signing);
		});
		console.log(`[wlp] hook.signing uid=${profile.uid} hook=${changed.hook.id} signing=${changed.hook.signing}`);
		await told(c);
		return changed;
	},

	revokeHook: async (c: ItemsCtx, id: string): Promise<Hook[]> => {
		const profile = requireUser(c);
		enabled();
		await revokeHook(c.db, id);
		console.log(`[wlp] hook.revoked uid=${profile.uid} hook=${String(id).slice(0, 40)}`);
		return await told(c);
	},
};

// ---------------------------------------------------------------------------------------------
// Taking a delivery
// ---------------------------------------------------------------------------------------------

/** One POST to a webhook's address, as the route hands it over. */
export interface HookDelivery {
	/** The last part of the address: `<uid>.<secret>`. */
	address: string;
	/** The raw body, base64: a signature is over these bytes. */
	body: string;
	/** The request's headers a preset or the signature check may read, by lower-case name. */
	headers: Record<string, string>;
}

/** What the owner of an unsigned webhook is told when it is made. */
const UNSIGNED_WARNING =
	"This webhook is not signed: anyone who learns its address can file work items with it. Each delivery files a draft that waits for you to start it. To have them start at once, give it a signing secret with setHookSigning.";

/** What the sender is told: taken to be filed, a repeat of an alert already filed, or nothing to file. */
export type HookReceipt = { status: "accepted" | "repeat" | "ignored"; message: string };

const dailyCapWords = (n: number) =>
	`This account has filed ${n} work items from other tools today, the most it may in a day. Send this again after 00:00 UTC.`;

/** The seconds until the daily cap starts again, at 00:00 UTC. */
const untilMidnight = (now: number) => Math.ceil((DAY_MS - (now % DAY_MS)) / 1000);

async function waitingCount(db: RawAccess): Promise<number> {
	const [row] = await db.execute<{ count: number }>("SELECT count(*) AS count FROM hook_delivery");
	return row?.count ?? 0;
}

/**
 * Decides one delivery and saves what is to be filed. Throws a UserError the route turns into its answer:
 * `invalid_hook`, `bad_signature`, `hook_rate_limited` and `daily_cap` (both with `retryAfter` seconds), `bad_input`.
 */
export async function receiveHook(c: ItemsCtx, input: HookDelivery): Promise<HookReceipt> {
	requireServiceFor(c, "hook");
	const refused = new UserError("That webhook address is not valid.", { code: "invalid_hook" });
	const owner = hookOwner(input?.address);
	const profile = c.vars.profile;
	// The access rules hold for a webhook as for a sign-in: someone taken off the list is locked out at once.
	if (!config.items || !config.inboundHooks || !owner || owner.uid !== c.key[0]) throw refused;
	if (!profile || !mayUse(profile, config.access)) throw refused;
	const now = Date.now();
	const hook = await useHook(c.db, owner.digest, now, config.httpLimits.hookRequests);
	if (hook === "invalid") throw refused;
	if (hook === "limited")
		throw new UserError("This webhook has reached its request limit. Try again next minute.", {
			code: "hook_rate_limited",
			metadata: { retryAfter: Math.ceil((MINUTE_MS - (now % MINUTE_MS)) / 1000) },
		});
	const headers = input.headers ?? {};
	const header = (name: string) => headers[name] ?? null;
	const body = Buffer.from(typeof input.body === "string" ? input.body : "", "base64");
	const signed = hook.signing !== null && hook.sealed !== null;
	let seen: string | null = null;
	if (hook.signing !== null && hook.sealed !== null) {
		const check = checkHookSignature(
			profile.uid,
			{ ...hook, signing: hook.signing, sealed: hook.sealed },
			body,
			header,
			now,
		);
		if (!check.ok) throw new UserError(check.message, { code: "bad_signature" });
		// The same delivery sent again (a retry whose answer was lost, or a copy someone kept) is not taken twice.
		if (!(await firstSeen(c.db, hook.id, check.digest, now, now + check.keepMs)))
			return { status: "ignored", message: "This delivery was taken before, so nothing new was filed." };
		seen = check.digest;
	}
	try {
		return await decideDelivery(c, profile.uid, hook, body, header, now, signed);
	} catch (error) {
		// Refused (the daily cap, a body that is not JSON): the same delivery sent again later is taken.
		if (seen !== null) await forgetSeen(c.db, hook.id, seen);
		throw error;
	}
}

/** What a delivery that passed its webhook's checks files, saved to be filed. */
async function decideDelivery(
	c: ItemsCtx,
	uid: string,
	hook: { id: string; name: string },
	body: Buffer,
	header: (name: string) => string | null,
	now: number,
	signed: boolean,
): Promise<HookReceipt> {
	let payload: unknown;
	try {
		payload = JSON.parse(body.toString("utf8"));
	} catch {
		throw new UserError("The body is not JSON.", { code: "bad_input" });
	}
	const made = hookTask({ hookName: hook.name, payload, header, dedupeHeader: HOOK_DEDUPE_HEADER });
	if (made.skip) return { status: "ignored", message: made.skip };

	const base = `webhook:${hook.id}:${made.dedupe}:`;
	const repeat: HookReceipt = { status: "repeat", message: "This was reported before. Its work item is still open." };
	const [taken] = await c.db.execute("SELECT 1 FROM hook_delivery WHERE base = ?", base);
	if (taken) return repeat;
	const found = filings(c, base);
	if (found.open) {
		const { times, tell } = await countRepeat(c.db, base, found.open, now, HOOK_TIMING.noteEveryMs);
		if (tell)
			void c
				.keepAwake(itemActor(c, uid, found.open).internalHookRepeat(times))
				.catch(error => console.error(`[wlp] hook.repeat.failed uid=${uid}: ${errorText(error)}`));
		return repeat;
	}
	if (found.ended && now - (found.ended.endedAt ?? found.ended.updatedAt) < HOOK_TIMING.quietMs)
		return { status: "ignored", message: "The work item for this ended a short while ago, so nothing new was filed." };
	if (!found.resuming && (await quotaRefusal(c, undefined, await waitingCount(c.db))) !== null)
		throw new UserError(dailyCapWords(accountLimits(c.vars.items.limits).factory.githubItemsPerDay), {
			code: "daily_cap",
			metadata: { retryAfter: untilMidnight(now) },
		});
	await c.db.execute(
		"INSERT OR IGNORE INTO hook_delivery (hook, alert, base, generation, preset, task, at, due_at, start) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
		hook.id,
		made.dedupe,
		base,
		found.generation,
		made.preset,
		JSON.stringify(made.task),
		now,
		now,
		Number(signed),
	);
	await c.schedule.at(now, HOOK_DRAIN_ACTION);
	return signed
		? { status: "accepted", message: "Taken. A work item is being filed." }
		: {
				status: "accepted",
				message: "Taken. This webhook is not signed, so a draft work item is being filed for its owner to start.",
			};
}

// ---------------------------------------------------------------------------------------------
// Filing what was taken
// ---------------------------------------------------------------------------------------------

/** Files one item for a delivery, as user-items.ts makes any intake's. */
export type FileHook = (profile: UserProfile, input: CreateItemInput, binding: WebhookBinding) => Promise<ItemSummary>;

/** Null: filed, or nothing left to file. A sentence: why this delivery files nothing, for the webhook's owner. */
async function fileDelivery(c: ItemsCtx, delivery: PendingDelivery, file: FileHook): Promise<string | null> {
	const profile = c.vars.profile;
	if (!profile || !mayUse(profile, config.access) || !config.items || !config.inboundHooks) return null;
	const hook = await readHook(c.db, delivery.hook);
	if (!hook) return null;
	const key = delivery.base + delivery.generation;
	const held = c.vars.items.created.get(intakeScope(key));
	if (held && c.vars.items.items.has(held.id)) return null;
	const resumed = held && (await existingItem(c, profile.uid, held.id));
	// Other intakes may have filed since this was taken: the cap is read again, without counting this delivery twice.
	const waiting = (await waitingCount(c.db)) - 1;
	if (!resumed && (await quotaRefusal(c, held?.id, waiting)) !== null)
		return dailyCapWords(accountLimits(c.vars.items.limits).factory.githubItemsPerDay);
	let bound: Bound;
	try {
		bound = await BIND[hook.repository.provider](c, hook.repository.id);
	} catch (error) {
		if (error instanceof RepositoryRefusal) return error.message;
		throw error;
	}
	const branch = hook.branch || bound.defaultBranch;
	const input = intakeInput(delivery.task, hook.mode, { id: bound.repository.id, branch }, delivery.start, key);
	try {
		await file(profile, input, {
			hookId: hook.id,
			hookName: hook.name,
			alert: delivery.alert,
			generation: delivery.generation,
			signed: delivery.start,
			...(bound.project && { project: { ...bound.project, branch } }),
		});
	} catch (error) {
		// What the filing itself refuses (a branch that is gone, a mode that is off) will be refused again: it is said, not retried.
		if (error instanceof UserError && error.code !== "internal_error") return error.message;
		throw error;
	}
	return null;
}

const draining = new WeakMap<ItemsState, Promise<void>>();

/** Files every delivery that is due, one at a time, after any earlier run of this. Called by the actor's schedule. */
export function drainHooks(c: ItemsCtx, file: FileHook): Promise<void> {
	if (!c.scheduledFire) throw new UserError("This action is internal.", { code: "forbidden" });
	const next = (draining.get(c.vars.items) ?? Promise.resolve()).then(() => drain(c, file));
	draining.set(
		c.vars.items,
		next.catch(() => {}),
	);
	return next;
}

async function drain(c: ItemsCtx, file: FileHook): Promise<void> {
	const uid = c.key[0];
	const due = await dueDeliveries(c.db, Date.now());
	for (const delivery of due) {
		let problem: string | null;
		try {
			problem = await inIntakeQueue(c, () => fileDelivery(c, delivery, file));
		} catch (error) {
			const attempts = delivery.attempts + 1;
			console.error(
				`[wlp] hook.filing.failed uid=${uid} hook=${delivery.hook} attempt=${attempts}: ${errorText(error)}`,
			);
			if (attempts < MAX_ATTEMPTS) {
				const due = Date.now() + HOOK_TIMING.retryMs * attempts;
				await c.db.execute(
					"UPDATE hook_delivery SET attempts = ?, due_at = ? WHERE id = ?",
					attempts,
					due,
					delivery.id,
				);
				await c.schedule.at(due, HOOK_DRAIN_ACTION);
				continue;
			}
			problem = "A delivery could not be filed after several tries. Send it again.";
		}
		await c.db.execute("DELETE FROM hook_delivery WHERE id = ?", delivery.id);
		await c.db.execute("UPDATE hook SET problem = ? WHERE id = ?", problem, delivery.hook);
		if (problem) console.log(`[wlp] hook.filing.refused uid=${uid} hook=${delivery.hook}`);
	}
	// When it was used and why its latest delivery filed nothing may have changed.
	if (due.length) await told(c);
	// Counts of alerts whose items ended long ago are of no use any more.
	await c.db.execute("DELETE FROM hook_repeat WHERE noted_at < ?", Date.now() - 7 * DAY_MS);
}
