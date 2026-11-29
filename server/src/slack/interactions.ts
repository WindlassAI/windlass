import { createHash } from "node:crypto";
import { MAX_NOTE_CHARS } from "../contract.js";
import type { Block, ButtonValue } from "./blocks.js";
import { admit, readSigned } from "./webhook.js";

export const SLACK_INTERACTIONS_PATH = "/slack/interactions";
/**
 * A button press or menu choice, or a submitted modal (`note`): "Request changes", or a typed answer to a plan question. `threadTs`: the thread it was in, where private
 * replies go; `message`: the pressed message as Slack sent it, whose buttons are replaced at once.
 */
export interface SlackInteraction {
	id: string;
	teamId: string;
	userId: string;
	channelId: string;
	trigger: string;
	value: ButtonValue;
	note?: string;
	threadTs?: string;
	message?: { ts: string; text: string; blocks: Block[] };
}
const isTs = (value: unknown): value is string => isId(value, /^\d{1,12}\.\d{1,12}$/);

const isId = (value: unknown, form: RegExp): value is string => typeof value === "string" && form.test(value);
function buttonValue(raw: unknown): ButtonValue | null {
	try {
		const v = typeof raw === "string" ? JSON.parse(raw) : raw;
		if (
			!isId(v?.i, /^i_[A-Za-z0-9_-]{1,64}$/) ||
			typeof v.q !== "string" ||
			v.q.length > 200 ||
			!isId(v.c, /^[a-z_]{1,32}$/)
		)
			return null;
		if (v.v !== undefined && !Number.isSafeInteger(v.v)) return null;
		// A plan press names the plan's question by its key and the option by its index.
		if (v.p !== undefined && !isId(v.p, /^[a-z][a-z0-9_-]{0,31}$/)) return null;
		if (v.o !== undefined && !(Number.isSafeInteger(v.o) && v.o >= 0 && v.o < 12)) return null;
		return {
			i: v.i,
			q: v.q,
			c: v.c,
			...(v.v !== undefined && { v: v.v }),
			...(v.p !== undefined && { p: v.p }),
			...(v.o !== undefined && { o: v.o }),
		};
	} catch {
		return null;
	}
}

function menuValue(action: { block_id?: unknown; selected_option?: { value?: unknown } }): ButtonValue | null {
	const base = buttonValue(action.block_id);
	const o = Number(action.selected_option?.value);
	return base?.c === "plan_answer" && base.o === undefined ? buttonValue({ ...base, o }) : null;
}

/** The modals and the choice each submits. */
const MODALS: Record<string, ButtonValue["c"]> = { windlass_revise: "revise", windlass_plan_answer: "plan_answer" };

export function parseInteraction(raw: string): SlackInteraction | null {
	const payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "null");
	const teamId = payload?.team?.id,
		userId = payload?.user?.id,
		trigger = payload?.trigger_id;
	if (!isId(teamId, /^T[A-Z0-9]+$/) || !isId(userId, /^[UW][A-Z0-9]+$/) || typeof trigger !== "string" || !trigger)
		return null;
	const id = "action:" + createHash("sha256").update(trigger).digest("hex");
	if (payload.type === "block_actions") {
		const action = payload.actions?.[0],
			channelId = payload.container?.channel_id ?? payload.channel?.id;
		// "Open in Windlass" and "Open pull request" are links: Slack still reports the press.
		if (!action || /^open/.test(String(action.action_id)) || !isId(channelId, /^[CG][A-Z0-9]+$/)) return null;
		// A menu's choice is the option's index; the rest of what it answers is the block's id.
		const value = action.type === "static_select" ? menuValue(action) : buttonValue(action.value);
		if (!value) return null;
		const threadTs = payload.container?.thread_ts ?? payload.message?.thread_ts,
			ts = payload.container?.message_ts,
			blocks = payload.message?.blocks;
		const message =
			isTs(ts) && Array.isArray(blocks) ? { ts, text: String(payload.message.text ?? ""), blocks } : undefined;
		return {
			id,
			teamId,
			userId,
			channelId,
			trigger,
			value,
			...(isTs(threadTs) && { threadTs }),
			...(message && { message }),
		};
	}
	const callback = payload.view?.callback_id;
	const modal = typeof callback === "string" && Object.hasOwn(MODALS, callback) ? MODALS[callback] : undefined;
	if (payload.type === "view_submission" && modal) {
		const meta = JSON.parse(payload.view.private_metadata ?? "null"),
			value = buttonValue(meta);
		const note = payload.view.state?.values?.note?.note?.value;
		if (
			!value ||
			value.c !== modal ||
			(modal === "plan_answer" && (value.p === undefined || value.o !== undefined)) ||
			!isId(meta.ch, /^[CG][A-Z0-9]+$/) ||
			typeof note !== "string" ||
			!note.trim()
		)
			return null;
		const threadTs = isTs(meta.th) ? { threadTs: meta.th } : {};
		return { id, teamId, userId, channelId: meta.ch, trigger, value, note: note.slice(0, MAX_NOTE_CHARS), ...threadTs };
	}
	return null;
}

export async function slackInteractionRoute(request: Request): Promise<Response> {
	const bytes = await readSigned(request);
	if (bytes instanceof Response) return bytes;
	let interaction;
	try {
		interaction = parseInteraction(bytes.toString("utf8"));
	} catch {
		return new Response(null, { status: 400 });
	}
	if (!interaction) return new Response(null, { status: 200 });
	const admitted = interaction;
	return admit(interaction.teamId, workspace => workspace.internalInteract(admitted));
}
