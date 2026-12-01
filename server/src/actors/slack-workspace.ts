import { randomUUID } from "node:crypto";
import { actor, UserError } from "rivetkit";
import { db, type RawAccess } from "rivetkit/db";
import { internalConnection, requireServiceFor } from "../auth.js";
import { config } from "../config.js";
import { MAX_NOTE_CHARS, type SlackMapping } from "../contract.js";
import { openSecret } from "../repo-secrets.js";
import { serverSealer } from "../signin/seal.js";
import {
	isJoinedChannel,
	listChannels,
	openView,
	postMessage,
	postPrivate,
	respond,
	revoke,
	updateMessage,
} from "../slack/app.js";
import { APPROVALS } from "../factory/feature-plan.js";
import { refusals } from "../sources/wording.js";
import {
	escapeText,
	isPlanPress,
	link,
	planAnswerModal,
	revisionModal,
	withoutButtons,
	type ButtonValue,
	type SlackMessage,
	type SlackPost,
} from "../slack/blocks.js";
import type { SlackInteraction } from "../slack/interactions.js";
import { closed } from "../slack/thread.js";
import type { SlackDelivery } from "../slack/webhook.js";
import { asksHelp, slackAsker, slackReplies } from "../slack/words.js";
import { type ActorClient, userActor } from "./internal.js";
import { resolveFiler } from "./issue-intake.js";
import { surfaceAccountsOf } from "./surface-accounts.js";
import { exportPage, exportSchema } from "../export/actions.js";
import type { ExportCursor, ExportRow, PageOptions } from "../export/actor-tables.js";
import { type ImportPart, importFinish, importPart, importRows } from "../import/actor-rows.js";
import { slackWorkspaceSpec } from "../export/specs/integrations.js";
import {
	holdActor,
	holdStatus,
	IMPORT_HOLD_TABLE,
	type ImportHold,
	readHold,
	refuseWhileHeld,
	releaseActor,
} from "../import/hold.js";
import { holdOnCreate, type RestoreInput } from "../import/restore.js";

type Install = { owner: string; name: string; bot: string; sealed: string };
type Mapping = { id: string; name: string; repository: string; generation: string; details: number };
/** The thread an item posts into, recorded with its first message. */
type Thread = { uid: string; item: string; generation: string };
type Vars = {
	queue: Promise<unknown>;
	/** Set while held after an import (import/hold.ts): deliveries are stored and not sent on, nothing is posted. */
	importHold: ImportHold | null;
	importReleased?: boolean;
};
type Ctx = { db: RawAccess; key: string[]; vars: Vars; client(): ActorClient };
const unavailable = () => new UserError("This Slack connection is no longer available.", { code: "slack_unavailable" });

function serial<T>(c: Ctx, work: () => Promise<T>) {
	const run = c.vars.queue.then(work);
	c.vars.queue = run.catch(() => {});
	return run;
}
async function install(c: Ctx, owner?: string) {
	const [row] = await c.db.execute<Install>("SELECT * FROM install");
	if (!row || (owner && row.owner !== owner)) throw unavailable();
	return row;
}
function token(c: Ctx, row: Install) {
	return openSecret(serverSealer(), row.owner, `slack:${c.key[0]}`, "bot", row.sealed);
}

const route = "SELECT m.generation, m.repository FROM mapping m, install WHERE m.id=? AND install.bot<>?";
type Route = { generation: string; repository: string };
/** The Windlass user a Slack member linked (surface-accounts.ts), or null. */
const memberOf = async (c: Ctx, userId: string) => (await resolveFiler(c, "slack", c.key[0]!, userId))?.uid ?? null;
const itemUrl = (item: string) => `${config.origins[0]}/items/${item}`;
const openItem = (item: string) => link(itemUrl(item), "Open in Windlass");

/**
 * A private reply to whoever sent `d`, in the thread they wrote in. A slash command is answered at its reply address,
 * which also reaches a channel Windlass is not in.
 */
async function tell(bearer: string, d: SlackDelivery, text: string) {
	if (d.responseUrl) {
		try {
			return await respond(d.responseUrl, text);
		} catch {
			// The address expires after half an hour: reply in the channel instead.
		}
	}
	await postPrivate(bearer, d.channelId, d.userId, text, d.threadTs);
}

// A mention in an item's thread never files new work. Its owner may answer the open question by a choice's label.
async function reply(c: Ctx, bearer: string, d: SlackDelivery, thread: Thread, uid: string | null) {
	const say = (text: string) => tell(bearer, d, text);
	if (uid === thread.uid) {
		const answer = await userActor(c, uid).internalSlackReply({ id: thread.item, text: d.text, slackUser: d.userId });
		if (answer.kind === "answered") return;
		if (answer.kind === "choices")
			return say(
				`Reply with one of: ${answer.labels.map(escapeText).join(", ")}. Or answer in ${link(itemUrl(thread.item), "Windlass")}.`,
			);
	}
	await say(`Replies in this thread don't file new work. ${openItem(thread.item)}`);
}

/** `generation`: the channel's mapping when the request arrived; null when the channel was not connected. */
async function deliver(c: Ctx, d: SlackDelivery, generation: string | null, uid: string | null) {
	const row = await install(c);
	const bearer = token(c, row);
	const say = (text: string) => tell(bearer, d, text);
	if (!generation) return say(slackReplies.unpaired());
	const [current] = await c.db.execute<Route>(route, d.channelId, d.userId);
	if (!current || current.generation !== generation || (await memberOf(c, d.userId)) !== uid)
		return say(slackReplies.changed);
	// Slash commands also reach channels the bot has left since the mapping was saved.
	if (d.deliveryId.startsWith("command:") && !(await isJoinedChannel(bearer, d.channelId)))
		return say(slackReplies.notJoined(row.bot));
	const [thread] = d.threadTs
		? await c.db.execute<Thread>(
				"SELECT uid, item, generation FROM thread WHERE channel=? AND ts=?",
				d.channelId,
				d.threadTs,
			)
		: [];
	if (thread) return reply(c, bearer, d, thread, thread.generation === generation ? uid : null);
	if (!uid) {
		// Sent privately: only this member can open it, which is what proves the Slack account is theirs.
		const proof = await surfaceAccountsOf(c, "slack", c.key[0]!).internalOffer(d.userId, "", row.name);
		const linkUrl = `${config.origins[0]}/settings#link=slack.${c.key[0]}.${proof}`;
		return say(refusals.unlinked(slackAsker(d.userId, undefined, linkUrl)));
	}
	if (asksHelp(d.text)) return say(slackReplies.usage);
	const repository: SlackMapping["repository"] = JSON.parse(current.repository);
	const filer = { surface: "slack", externalUserId: d.userId, verified: true };
	const result = await userActor(c, uid).internalSlackIntake({ delivery: d, repository, generation, filer });
	if (result.kind === "refused") await say(result.reason);
}

/** What a pressed button shows until the press is taken. */
function pending(value: ButtonValue): string {
	if (value.q === "") return "Retrying…";
	if (isPlanPress(value.c)) return "Saving…";
	if (APPROVALS.has(value.c)) return "Approving…";
	if (value.c === "orchestrate_anyway") return "Asking for a plan in parts…";
	return "Sending your answer…";
}
const verb = (value: ButtonValue) => (value.q === "" ? "retry" : APPROVALS.has(value.c) ? "approve" : "answer");

/**
 * Who may act on an item's buttons: the Slack member linked to the item's owner, while the mapping that filed it stands.
 * Resolved from our own tables. The payload contributes only the signed Slack user id and the item it names.
 */
async function authorize(
	c: Ctx,
	a: SlackInteraction,
): Promise<{ bearer: string; owner: string | null; refusal: string | null }> {
	const bearer = token(c, await install(c));
	const [thread] = await c.db.execute<Thread>(
		`SELECT t.uid, t.item, t.generation FROM thread t JOIN mapping m ON m.id=t.channel AND m.generation=t.generation
		WHERE t.channel=? AND t.item=?`,
		a.channelId,
		a.value.i,
	);
	if (!thread)
		return {
			bearer,
			owner: null,
			refusal: `This item no longer posts to this channel. ${openItem(a.value.i)}`,
		};
	if ((await memberOf(c, a.userId)) === thread.uid) return { bearer, owner: thread.uid, refusal: null };
	const owner = await surfaceAccountsOf(c, "slack", c.key[0]!).internalLinkOf(thread.uid);
	const refusal = owner
		? `Only <@${owner.externalUserId}>, who asked for this, can ${verb(a.value)} it.`
		: `Only the person who asked for this can ${verb(a.value)} it.`;
	return { bearer, owner: null, refusal };
}

async function interact(c: Ctx, a: SlackInteraction) {
	const { bearer, owner, refusal } = await authorize(c, a);
	const say = (text: string) => postPrivate(bearer, a.channelId, a.userId, text, a.threadTs);
	if (!owner) return say(refusal!);
	// The press shows at once and is taken once per message; the item's own edit then says how its question closed.
	const pressed = a.message;
	const show = async (message: SlackMessage) => {
		if (pressed) await updateMessage(bearer, a.channelId, pressed.ts, message).catch(() => {});
	};
	if (pressed) {
		const fresh = await c.db.execute("INSERT OR IGNORE INTO pressed VALUES(?,?) RETURNING ts", pressed.ts, Date.now());
		if (!fresh.length) return say("That button was already pressed.");
		await show(withoutButtons(pressed, pending(a.value)));
	}
	try {
		await userActor(c, owner).internalSlackAct({
			id: a.value.i,
			question: a.value.q,
			choice: a.value.c,
			version: a.value.v,
			note: a.note,
			slackUser: a.userId,
			...(a.value.p !== undefined && { planQuestion: a.value.p }),
			...(a.value.o !== undefined && { option: a.value.o }),
		});
	} catch (error) {
		// A question closed meanwhile says so; anything else is pressable again.
		const { code, message } = error as { code?: string; message?: string };
		if (pressed) {
			await c.db.execute("DELETE FROM pressed WHERE ts=?", pressed.ts);
			await show(code === "question_closed" ? closed(pressed, message ?? "") : pressed);
		}
		// Refusals carry our own wording. Anything else is retried by the inbox.
		if (!code || !["item_conflict", "question_closed", "bad_input", "item_not_found", "items_off"].includes(code))
			throw error;
		if (code === "item_not_found" && message?.includes("does not exist")) return say(slackReplies.deleted);
		return say(`${message} ${openItem(a.value.i)}`);
	}
	if (pressed && a.value.q === "") await show(withoutButtons(pressed, `Retried by <@${a.userId}>`));
}

/** Tells the person a request or press that kept failing did not go through. */
async function toldNotDone(c: Ctx, payload: SlackDelivery | SlackInteraction) {
	const bearer = token(c, await install(c));
	if ("deliveryId" in payload) return tell(bearer, payload, slackReplies.notFiled());
	await postPrivate(
		bearer,
		payload.channelId,
		payload.userId,
		slackReplies.notDone(itemUrl(payload.value.i)),
		payload.threadTs,
	);
}

export const slackWorkspace = actor({
	onBeforeConnect: internalConnection,
	onCreate: (c, input?: RestoreInput) => holdOnCreate(c, "slackWorkspace", input),
	db: db({
		onMigrate: async db => {
			await db.execute(
				"CREATE TABLE IF NOT EXISTS install (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT, name TEXT, bot TEXT, sealed TEXT)",
			);
			await db.execute(
				"CREATE TABLE IF NOT EXISTS mapping (id TEXT PRIMARY KEY, name TEXT, repository TEXT, generation TEXT, details INTEGER NOT NULL DEFAULT 0)",
			);
			await db.execute(
				"CREATE TABLE IF NOT EXISTS thread (channel TEXT, ts TEXT, uid TEXT, item TEXT, generation TEXT, PRIMARY KEY(channel, ts))",
			);
			await db.execute(
				"CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, received INTEGER, payload TEXT, generation TEXT, uid TEXT, attempts INTEGER DEFAULT 0)",
			);
			// Messages whose buttons a press was taken from.
			await db.execute("CREATE TABLE IF NOT EXISTS pressed (ts TEXT PRIMARY KEY, at INTEGER NOT NULL)");
			await db.execute(IMPORT_HOLD_TABLE);
		},
	}),
	createVars: async (c: { db: RawAccess }): Promise<Vars> => ({
		queue: Promise.resolve() as Promise<unknown>,
		importHold: await readHold(c.db),
	}),
	actions: {
		internalExportSchema: c => exportSchema(c, slackWorkspaceSpec),
		internalExportPage: (c, table: string, after: ExportCursor | null, options?: PageOptions) =>
			exportPage(c, slackWorkspaceSpec, { table, after, options }),
		internalImportRows: (c, exportId: string, table: string, rows: ExportRow[]) =>
			importRows(c, slackWorkspaceSpec, { exportId, table, rows }),
		internalImportPart: (c, exportId: string, table: string, part: ImportPart) =>
			importPart(c, slackWorkspaceSpec, { exportId, table, part }),
		internalImportFinish: (c, exportId: string) => importFinish(c, slackWorkspaceSpec, exportId),
		internalImportHold: (c, exportId: string) => holdActor(c, exportId),
		internalImportStatus: c => holdStatus(c),
		// A delivery is sent on by its own schedule, which no wake sets again: one is set for each that waits.
		internalImportRelease: (c, exportId: string) =>
			releaseActor(c, "slackWorkspace", exportId, async () => {
				const waiting = await c.db.execute<{ id: string }>("SELECT id FROM inbox WHERE payload IS NOT NULL");
				for (const { id } of waiting) await c.schedule.after(0, "internalDeliver", id);
			}),
		async internalInstall(c, row: Install) {
			requireServiceFor(c, "call");
			const saved = await c.db.execute(
				"INSERT INTO install VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,bot=excluded.bot,sealed=excluded.sealed WHERE owner=excluded.owner RETURNING id",
				row.owner,
				row.name,
				row.bot,
				row.sealed,
			);
			if (!saved.length)
				throw new UserError("Another Windlass account manages this workspace.", { code: "slack_owner" });
		},
		async internalView(c, uid: string) {
			requireServiceFor(c, "call");
			const [row] = await c.db.execute<Install>("SELECT * FROM install WHERE owner=?", uid);
			if (!row) return null;
			const mappings = await c.db.execute<Mapping>("SELECT * FROM mapping ORDER BY name");
			return {
				workspaceName: row.name,
				mappings: mappings.map(m => ({
					channel: { id: m.id, name: m.name },
					repository: JSON.parse(m.repository) as SlackMapping["repository"],
					details: m.details === 1,
				})),
			};
		},
		async internalChannels(c, uid: string) {
			requireServiceFor(c, "call");
			return listChannels(token(c, await install(c, uid)));
		},
		/** `details`: post plan and question content, not only links. */
		async internalMap(c, uid: string, id: string, repository: SlackMapping["repository"] | null, details = false) {
			requireServiceFor(c, "call");
			await serial(c, async () => {
				const row = await install(c, uid);
				if (!repository) {
					await c.db.execute("DELETE FROM mapping WHERE id=?", id);
					return;
				}
				const channel = (await listChannels(token(c, row))).find(channel => channel.id === id);
				if (!channel) throw unavailable();
				await c.db.execute(
					"INSERT OR REPLACE INTO mapping VALUES(?,?,?,?,?)",
					id,
					channel.name,
					JSON.stringify(repository),
					randomUUID(),
					details ? 1 : 0,
				);
			});
		},
		async internalDetails(c, uid: string, id: string, details: boolean) {
			requireServiceFor(c, "call");
			await serial(c, async () => {
				await install(c, uid);
				if (!(await c.db.execute("UPDATE mapping SET details=? WHERE id=? RETURNING id", details ? 1 : 0, id)).length)
					throw unavailable();
			});
		},
		async internalDisconnect(c, uid: string) {
			requireServiceFor(c, "call");
			await serial(c, async () => {
				const row = await install(c, uid);
				await c.db.transaction(async tx => {
					for (const table of ["install", "mapping", "thread"]) await tx.execute(`DELETE FROM ${table}`);
					await tx.execute("UPDATE inbox SET payload=NULL,uid=NULL");
				});
				await surfaceAccountsOf(c, "slack", c.key[0]!).internalClear();
				await revoke(token(c, row)).catch(() => {}); // Local disconnect also works with a revoked token.
			});
		},
		async internalReceive(c, d: SlackDelivery) {
			requireServiceFor(c, "call");
			// Snapshot authority in the same write as the dedupe key. A retry number identifies an attempt, not a request.
			await c.db.execute("DELETE FROM inbox WHERE received<?", Date.now() - 7 * 86_400_000);
			const uid = await memberOf(c, d.userId);
			await c.db.transaction(async tx => {
				const [current] = await tx.execute<Route>(route, d.channelId, d.userId);
				// A channel not connected is told so, without the request's words.
				const [bot] = await tx.execute<{ bot: string }>("SELECT bot FROM install");
				const payload = current
					? JSON.stringify(uid ? d : { ...d, text: "" })
					: bot && bot.bot !== d.userId
						? JSON.stringify({ ...d, text: "" })
						: null;
				await tx.execute(
					"INSERT OR IGNORE INTO inbox(id,received,payload,generation,uid) VALUES(?,?,?,?,?)",
					d.deliveryId,
					Date.now(),
					payload,
					current?.generation ?? null,
					current ? uid : null,
				);
			});
			if ((await c.db.execute("SELECT 1 FROM inbox WHERE id=? AND payload IS NOT NULL", d.deliveryId)).length)
				await c.schedule.after(0, "internalDeliver", d.deliveryId);
		},
		async internalDeliver(c, id: string) {
			if (!c.scheduledFire) throw unavailable();
			// Held after an import: the delivery stays as it is, and the release sets its schedule again.
			if (c.vars.importHold) return;
			await serial(c, async () => {
				const [row] = await c.db.execute<{
					payload: string;
					generation: string | null;
					uid: string | null;
					attempts: number;
				}>("UPDATE inbox SET attempts=attempts+1 WHERE id=? AND payload IS NOT NULL RETURNING *", id);
				if (!row) return;
				// Arm the retry before contacting another actor. Its idempotency key survives a lost reply.
				const retry = await c.schedule.after(
					Math.min(1800_000, 15_000 * 2 ** Math.min(row.attempts - 1, 7)),
					"internalDeliver",
					id,
				);
				const payload = JSON.parse(row.payload);
				try {
					await ("deliveryId" in payload ? deliver(c, payload, row.generation, row.uid) : interact(c, payload));
				} catch (error) {
					const unavailable = (error as { code?: string }).code === "slack_unavailable";
					if (row.attempts < 8 && !unavailable) return;
					c.log.warn({ msg: "Slack filing could not be delivered", attempts: row.attempts });
					// Nothing is dropped unsaid: the person hears it did not go through, where they asked.
					if (!unavailable) await toldNotDone(c, payload).catch(() => {});
				}
				await c.db.execute("UPDATE inbox SET payload=NULL,uid=NULL WHERE id=?", id);
				await c.schedule.cancel(retry);
			});
		},
		async internalInteract(c, a: SlackInteraction) {
			requireServiceFor(c, "call");
			if ((a.value.c === "revise" || a.value.c === "plan_write") && a.note === undefined) {
				// The modal must open within three seconds of the press. Opening it changes nothing.
				refuseWhileHeld(c);
				const { bearer, owner, refusal } = await authorize(c, a);
				const where = { ...a.value, ch: a.channelId, ...(a.threadTs && { th: a.threadTs }) };
				const modal = a.value.c === "revise" ? revisionModal : planAnswerModal;
				if (!owner) await postPrivate(bearer, a.channelId, a.userId, refusal!, a.threadTs);
				else await openView(bearer, a.trigger, modal(where, MAX_NOTE_CHARS));
				return;
			}
			await c.db.execute("DELETE FROM inbox WHERE received<?", Date.now() - 7 * 86_400_000);
			await c.db.execute("DELETE FROM pressed WHERE at<?", Date.now() - 7 * 86_400_000);
			const saved = await c.db.execute(
				"INSERT OR IGNORE INTO inbox(id,received,payload) VALUES(?,?,?) RETURNING id",
				a.id,
				Date.now(),
				JSON.stringify(a),
			);
			if (saved.length) await c.schedule.after(0, "internalDeliver", a.id);
		},
		/** `item` owns the thread this message starts or joins. */
		async internalPost(
			c,
			channel: string,
			generation: string,
			post: SlackPost,
			threadTs: string | null,
			item: { uid: string; id: string },
		) {
			requireServiceFor(c, "call");
			refuseWhileHeld(c);
			return serial(c, async () => {
				const row = await install(c);
				const [mapping] = await c.db.execute<{ details: number }>(
					"SELECT details FROM mapping WHERE id=? AND generation=?",
					channel,
					generation,
				);
				if (!mapping) throw unavailable();
				const ts = await postMessage(
					token(c, row),
					channel,
					mapping.details === 1 && post.full ? post.full : post.brief,
					threadTs,
				);
				await c.db.execute(
					"INSERT OR IGNORE INTO thread VALUES(?,?,?,?,?)",
					channel,
					threadTs ?? ts,
					item.uid,
					item.id,
					generation,
				);
				return ts;
			});
		},
		async internalUpdate(c, channel: string, generation: string, ts: string, post: SlackPost) {
			requireServiceFor(c, "call");
			refuseWhileHeld(c);
			await serial(c, async () => {
				const row = await install(c);
				const [mapping] = await c.db.execute<{ details: number }>(
					"SELECT details FROM mapping WHERE id=? AND generation=?",
					channel,
					generation,
				);
				if (!mapping) throw unavailable();
				const message = mapping.details === 1 && post.full ? post.full : post.brief;
				await updateMessage(token(c, row), channel, ts, message);
				// A message edited in place with fresh buttons (a plan whose answers were saved) takes a press again.
				if (message.blocks?.some(b => b.type === "actions")) await c.db.execute("DELETE FROM pressed WHERE ts=?", ts);
			});
		},
	},
});
