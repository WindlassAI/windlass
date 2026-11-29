/**
 * What a caller of the items API (items-api.ts) sends beside a token, read into what the `user` actor
 * takes: the query of a list and the body of an action. Each refusal names the field at fault, for a
 * developer reading it in a script's output. What an action may do to an item, and when, is decided
 * where the web's own actions are (`actOnItem`); this reads only the shape.
 *
 * This file has no actor in it and reads no configuration.
 */

import { readRepoAddress } from "./codehost/ref.js";
import {
	ITEM_PAGE_DEFAULT,
	ITEM_PAGE_MAX,
	MAX_NOTE_CHARS,
	type ItemAction,
	type ItemCursor,
	type ItemState,
	type RepoAddress,
} from "./contract.js";
import { isRecord } from "./util.js";

/** Thrown for input that cannot be read; `message` names `field` and is fit to show. */
export class ApiInputProblem extends Error {
	constructor(
		readonly field: string,
		message: string,
	) {
		super(message);
		this.name = "ApiInputProblem";
	}
}

/** The states a list's "state" may name. */
export const ITEM_STATES: readonly ItemState[] = [
	"draft",
	"queued",
	"working",
	"waiting",
	"review",
	"done",
	"failed",
	"cancelled",
];
const CURSOR = /^([0-9]{1,16})-([A-Za-z0-9_]{1,64})$/;

/** The `next` of a page: where the page after it starts. */
export const cursorText = (cursor: ItemCursor) => `${cursor.createdAt}-${cursor.id}`;

/** A list as asked for, checked. */
export interface ApiListQuery {
	before: ItemCursor | null;
	limit: number;
	/** Null: every state. */
	states: ItemState[] | null;
	repository: RepoAddress | null;
	/** Only items changed after this mark (`ApiItemList.changed`, a time in milliseconds); null for all. */
	since: number | null;
}

const given = (value: unknown) => value !== undefined && value !== null && value !== "";

/** The query of `GET /api/items`: every value may be the text a URL carries, or the number itself. */
export function readListQuery(raw: unknown): ApiListQuery {
	const input = isRecord(raw) ? raw : {};
	let limit = ITEM_PAGE_DEFAULT;
	if (given(input.limit)) {
		limit = typeof input.limit === "string" && /^[0-9]{1,4}$/.test(input.limit) ? Number(input.limit) : NaN;
		if (typeof input.limit === "number") limit = input.limit;
		if (!Number.isInteger(limit) || limit < 1 || limit > ITEM_PAGE_MAX)
			throw new ApiInputProblem("limit", `"limit" must be a whole number from 1 to ${ITEM_PAGE_MAX}.`);
	}
	let before: ItemCursor | null = null;
	if (given(input.cursor)) {
		const cursor = typeof input.cursor === "string" ? CURSOR.exec(input.cursor) : null;
		if (!cursor) throw new ApiInputProblem("cursor", '"cursor" must be the "next" value of the page before.');
		before = { createdAt: Number(cursor[1]), id: cursor[2]! };
	}
	let states: ItemState[] | null = null;
	if (given(input.state)) {
		const names = typeof input.state === "string" ? input.state.split(",").map(name => name.trim()) : [];
		if (!names.length || !names.every((name): name is ItemState => ITEM_STATES.includes(name as ItemState)))
			throw new ApiInputProblem(
				"state",
				`"state" must be one or more of ${ITEM_STATES.join(", ")}, separated by commas.`,
			);
		states = names;
	}
	let repository: RepoAddress | null = null;
	if (given(input.repository)) {
		repository = readRepoAddress(input.repository);
		if (repository === null)
			throw new ApiInputProblem(
				"repository",
				'"repository" must be the id of a repository: GitHub\'s number for it, or gitlab:<project id>.',
			);
	}
	let since: number | null = null;
	if (given(input.since)) {
		const value = input.since;
		if (typeof value === "number") since = value;
		else if (typeof value === "string") since = /^[0-9]{1,16}$/.test(value) ? Number(value) : Date.parse(value);
		if (since === null || !Number.isFinite(since) || since < 0)
			throw new ApiInputProblem(
				"since",
				'"since" must be the "changed" value of an earlier answer, or a time: Unix milliseconds or ISO 8601.',
			);
	}
	return { before, limit, states, repository, since };
}

/** What an action's body asks for: one of the web's item actions, or the page's Merge. */
export type ApiAction = { kind: "act"; action: ItemAction } | { kind: "merge"; head: string };

/** The names a body's "action" may hold. "merge" needs the scope `items:merge`; every other `items:act`. */
export const API_ACTIONS = [
	"start",
	"cancel",
	"retry",
	"note",
	"send_back",
	"answer",
	"approve_plan",
	"edit_plan",
	"run_single",
	"update_feature",
	"cancel_subtask",
	"set_subtask_agent",
	"merge",
] as const;

export type ApiActionName = (typeof API_ACTIONS)[number];

/**
 * The fields each action's body holds beside "action": those it is refused without, and those it may
 * leave out. `readAction` below decides; this says the same to whoever describes the actions to a
 * caller (the MCP tools, mcp-tools.ts), and api-input.test.ts holds the two together.
 */
export const ACTION_FIELDS: Record<
	ApiActionName,
	{ required: readonly ActionField[]; optional: readonly ActionField[] }
> = {
	start: { required: [], optional: [] },
	cancel: { required: [], optional: [] },
	retry: { required: [], optional: [] },
	run_single: { required: [], optional: [] },
	update_feature: { required: [], optional: [] },
	note: { required: ["note"], optional: [] },
	send_back: { required: ["note"], optional: [] },
	answer: { required: ["question", "choice"], optional: ["note", "budget", "agents"] },
	approve_plan: { required: ["version"], optional: ["agents", "bases"] },
	edit_plan: { required: ["version", "plan"], optional: [] },
	cancel_subtask: { required: ["key"], optional: [] },
	set_subtask_agent: { required: ["key", "agent"], optional: [] },
	merge: { required: ["head"], optional: [] },
};

/** Each of those fields as JSON Schema: the shape `readAction` takes it in. */
export const ACTION_FIELD_SHAPES = {
	note: { type: "string", minLength: 1, maxLength: MAX_NOTE_CHARS },
	question: { type: "string", minLength: 1, maxLength: 255 },
	choice: { type: "string", minLength: 1, maxLength: 255 },
	head: { type: "string", minLength: 1, maxLength: 255 },
	key: { type: "string", minLength: 1, maxLength: 255 },
	version: { type: "integer" },
	agents: { type: "array", items: { type: "string" } },
	bases: { type: "object" },
	budget: { type: "object" },
	plan: { type: "object" },
	agent: { type: ["object", "null"] },
} as const;
export type ActionField = keyof typeof ACTION_FIELD_SHAPES;

/** The body of `POST /api/items/<id>/actions`: `{ "action": "<name>", …its fields }`. */
export function readAction(raw: unknown): ApiAction {
	if (!isRecord(raw)) throw new ApiInputProblem("action", 'The body must be a JSON object with an "action".');
	const text = (field: string, what: string, most = 255): string => {
		const value = raw[field];
		if (typeof value !== "string" || value.trim() === "" || value.length > most)
			throw new ApiInputProblem(field, `"${field}" is required: ${what}.`);
		return value;
	};
	const note = () => text("note", `text of 1 to ${MAX_NOTE_CHARS} characters`, MAX_NOTE_CHARS);
	const version = (): number => {
		if (typeof raw.version !== "number" || !Number.isInteger(raw.version))
			throw new ApiInputProblem("version", '"version" is required: the "version" of the plan you read.');
		return raw.version;
	};
	const optional = <T>(field: string, fits: (value: unknown) => boolean, what: string): T | undefined => {
		const value = raw[field];
		if (value === undefined || value === null) return undefined;
		if (!fits(value)) throw new ApiInputProblem(field, `"${field}" must be ${what}.`);
		return value as T;
	};
	const agents = () =>
		optional<string[]>(
			"agents",
			value => Array.isArray(value) && value.every(key => typeof key === "string"),
			"a list of subtask keys",
		);
	const act = (action: ItemAction): ApiAction => ({ kind: "act", action });
	switch (raw.action) {
		case "start":
		case "cancel":
		case "retry":
		case "run_single":
		case "update_feature":
			return act({ kind: raw.action });
		case "note":
		case "send_back":
			return act({ kind: raw.action, note: note() });
		case "answer": {
			const answerNote = optional<string>("note", value => typeof value === "string", "text");
			const budget = optional<Record<string, number>>("budget", isRecord, "an object of the budget's new figures");
			const confirmed = agents();
			return act({
				kind: "answer",
				question: text("question", 'the "id" of the item\'s open question'),
				choice: text("choice", 'the "id" of one of the question\'s choices') as never,
				...(answerNote !== undefined && { note: answerNote }),
				...(budget && { budget }),
				...(confirmed && { agents: confirmed }),
			});
		}
		case "approve_plan": {
			const confirmed = agents();
			const bases = optional<Record<string, string>>("bases", isRecord, "an object of repository alias to commit");
			return act({
				kind: "approve_plan",
				version: version(),
				...(confirmed && { agents: confirmed }),
				...(bases && { bases }),
			});
		}
		case "edit_plan": {
			if (!isRecord(raw.plan)) throw new ApiInputProblem("plan", '"plan" is required: the edited plan, as an object.');
			return act({ kind: "edit_plan", version: version(), plan: raw.plan as never });
		}
		case "cancel_subtask":
			return act({ kind: "cancel_subtask", key: text("key", "the subtask's key in the plan") });
		case "set_subtask_agent": {
			const key = text("key", "the subtask's key in the plan");
			if (raw.agent !== null && !isRecord(raw.agent))
				throw new ApiInputProblem("agent", '"agent" is required: the agent as an object, or null for Windlass.');
			return act({ kind: "set_subtask_agent", key, agent: raw.agent as never });
		}
		case "merge":
			return { kind: "merge", head: text("head", 'the commit you reviewed, the item\'s "head"') };
		default:
			throw new ApiInputProblem("action", `"action" must be one of ${API_ACTIONS.join(", ")}.`);
	}
}
