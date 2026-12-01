/** Account and repository run choices share a schema. Saves patch only the settings they name. */
import {
	type AccountDefaults,
	type ItemPlaceDefaults,
	type MachineSummary,
	type StartPlace,
	type HostedSize,
	MAX_REPOSITORY_DEFAULTS,
	type RepositoryAutonomy,
	type RepositoryDefaults,
	HOSTED_SIZE_NAMES,
	readStored,
	isHostedSize,
} from "./contract.js";
import { runnable } from "./factory/agent-models.js";
import { type OfferedModel, type RunAccount, type RunContext, offeredModels } from "./factory/decide-run.js";
import { startPlaceProblem } from "./start-place.js";

const ACCOUNT = "account";
/** What a saved start place on a machine keeps as its profile: the one a machine has. It marks the place as one chosen for personal launches too (`personalPlace`). */
/** The `autoMergeSingles` column stays in rows saved while a review could merge by itself: it is not read. */
const AUTONOMY_FIELDS = ["autoApprovePlans", "waitForCiOnEachPart"] as const;

/** This module is bundled by the web app too, so it throws a plain error that the server's clientError turns into a `limit` refusal. */
export class RepositoryLimit extends Error {
	name = "RepositoryLimit";
}

/** At the cap, a new repository's settings are refused: older repositories' saved settings are never dropped to make room. */
export async function refuseAtRepositoryCap(
	db: DefaultsDb,
	table: string,
	project: string,
	max: number,
	what: string,
): Promise<void> {
	const [row] = await db.execute<{ known: number; total: number }>(
		`SELECT (SELECT COUNT(*) FROM ${table} WHERE project = ?) AS known, (SELECT COUNT(*) FROM ${table} WHERE project != 'account') AS total`,
		project,
	);
	if (row && !Number(row.known) && Number(row.total) >= max)
		throw new RepositoryLimit(
			`You have saved ${what} for ${max} repositories, the most this account keeps. Clear them for a repository you no longer use, then save again.`,
		);
}

export class DefaultsProblem extends Error {
	constructor(
		readonly code: "bad_input" | "bad_model",
		message: string,
	) {
		super(message);
		this.name = "DefaultsProblem";
	}
}

/** What a save changes: a field that is absent stays as it is, and null saves none for it. */
export interface DefaultsChange extends RepositoryAutonomy {
	reviewModel?: string | null;
	reviewEffort?: string | null;
	effort?: string | null;
	item_place?: ItemPlaceDefaults | null;
	previousStartPlace?: null;
	screenshots?: boolean;
	model?: string | null;
	hostedSize?: HostedSize | null;
}

export function repositoryDefaultsLog(uid: string, project: string, change: DefaultsChange): string {
	const fields = [`[wlp] defaults.saved uid=${uid} project=${project}`];
	if (change.model !== undefined) fields.push(`model=${change.model ?? "none"}`);
	if (change.hostedSize !== undefined) fields.push(`hosted_size=${change.hostedSize ?? "none"}`);
	for (const field of AUTONOMY_FIELDS) {
		if (change[field] !== undefined)
			fields.push(`${field.replace(/[A-Z]/g, c => "_" + c.toLowerCase())}=${change[field]}`);
	}
	return fields.join(" ");
}

/** A layer's model field: the builder's model, or the planning model (planner, reviewer, critic). */
export type ModelKey = "model" | "reviewModel";

/**
 * What a layer may save as its models, as decideRun judges them (`savedModels`): the canonical ids its pickers list,
 * and the efforts those take where they run.
 */
export interface SaveOffer {
	models(key: ModelKey): readonly string[];
	efforts(key: ModelKey): readonly string[];
}

/**
 * The models a layer may save: exactly those its Settings picker lists (`offeredModels` over the layers, this one's
 * model left out; the builder's for `model`, the critic's for `reviewModel`), and the efforts those models take. Read
 * once per key, only where a save names one.
 */
export function savedModels(account: RunAccount, context: RunContext, layer: "account" | "repository"): SaveOffer {
	const read = new Map<ModelKey, OfferedModel[]>();
	const offered = (key: ModelKey) => {
		let found = read.get(key);
		if (!found) {
			const without: RunContext = { ...context, [layer]: { ...context[layer], [key]: null } };
			found = offeredModels(account, without, key === "model" ? "builder" : "critic");
			read.set(key, found);
		}
		return found;
	};
	return {
		models: key => offered(key).map(one => one.model),
		efforts: key => [
			...new Set(
				offered(key).flatMap(({ run }) => {
					const list = runnable(account.models(run.place)[run.agent]);
					const id = run.model ?? list?.defaultModel;
					return list?.models.find(model => model.id === id)?.efforts ?? [];
				}),
			),
		],
	};
}

/**
 * What a client sent, as a change: `screenshots` is an optional boolean; `model` and `reviewModel` may be omitted,
 * null, or a canonical id (`provider/model`) the layer's picker lists (`savedModels`, decideRun's lists), and an effort
 * one those models take. Throws DefaultsProblem otherwise. A `profile` a client still sends is not read: a place has
 * one profile, so there is none to save.
 */
export function cleanDefaults(
	raw: unknown,
	offer: SaveOffer,
	sizes: readonly HostedSize[] = [],
	machines: readonly MachineSummary[] = [],
): DefaultsChange {
	const input = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<
		Record<keyof RepositoryDefaults, unknown>
	> & { startPlace?: StartPlace | null };
	const change: DefaultsChange = {};
	if (input.place !== undefined || input.startPlace !== undefined) change.previousStartPlace = null;
	if (input.startPlace !== undefined) {
		const place = input.startPlace;
		const problem = place === null ? null : startPlaceProblem(place, machines);
		if (problem) throw new DefaultsProblem("bad_input", problem);
		change.item_place = { place: place?.kind === "machine" ? { machine: place.machineId } : place ? "hosted" : null };
	}
	for (const field of AUTONOMY_FIELDS) {
		const value = input[field];
		if (value === undefined) continue;
		if (typeof value !== "boolean")
			throw new DefaultsProblem("bad_input", "A repository autonomy setting must be true or false.");
		change[field] = value;
	}
	if (input.screenshots !== undefined) {
		if (typeof input.screenshots !== "boolean")
			throw new DefaultsProblem("bad_input", "Screenshots must be true or false.");
		change.screenshots = input.screenshots;
	}
	for (const [key, models] of [
		["effort", "model"],
		["reviewEffort", "reviewModel"],
	] as const) {
		const effort = input[key];
		if (effort === undefined) continue;
		if (effort !== null && (typeof effort !== "string" || !offer.efforts(models).includes(effort)))
			throw new DefaultsProblem("bad_input", "Choose an effort offered by the model.");
		change[key] = effort;
	}
	for (const key of ["model", "reviewModel"] as const) {
		const model = input[key];
		if (model === undefined) continue;
		if (model !== null) {
			// Saved canonical only (`openai/gpt-6-luna`), and only a model decideRun runs as this layer's choice: what the
			// picker lists. A bare id, read once as a plan's or a key's, is not taken.
			if (typeof model !== "string" || model === "")
				throw new DefaultsProblem("bad_model", "Choose a model from the list.");
			if (!/^[^/\s]+\/\S+$/.test(model))
				throw new DefaultsProblem(
					"bad_model",
					`Save a model by its full id (provider/model), as the model list names it, not "${model}".`,
				);
			if (!offer.models(key).includes(model))
				throw new DefaultsProblem(
					"bad_model",
					`${model} isn't a model you can run with what you connected. Pick one from the model list.`,
				);
		}
		change[key] = model;
	}
	if (input.hostedSize !== undefined) {
		// The saved choice stays explicit if the deployment later withdraws a size.
		if (input.hostedSize !== null && (!isHostedSize(input.hostedSize) || !sizes.includes(input.hostedSize)))
			throw new DefaultsProblem(
				"bad_input",
				sizes.length > 1
					? `Choose one of the hosted sizes: ${sizes.map(size => HOSTED_SIZE_NAMES[size]).join(", ")}.`
					: "This deployment has one hosted size.",
			);
		change.hostedSize = input.hostedSize;
	}
	return change;
}

/** The part of the actor's database these functions use. */
export interface DefaultsDb {
	execute<Row extends Record<string, unknown> = Record<string, unknown>>(
		query: string,
		...args: unknown[]
	): Promise<Row[]>;
}

export const DEFAULTS_TABLE = `
	CREATE TABLE IF NOT EXISTS repository_defaults (
		project TEXT PRIMARY KEY,
		label TEXT NOT NULL,
		settings TEXT NOT NULL DEFAULT '{}',
		screenshots INTEGER NOT NULL DEFAULT 0,
		${AUTONOMY_FIELDS.map(field => `${field} INTEGER NOT NULL DEFAULT 0`).join(", ")},
		updated_at INTEGER NOT NULL
	)
`;

/** Fold separate defaults columns into settings. The caller runs the whole upgrade in one transaction. */
export async function migrateDefaults(db: DefaultsDb): Promise<void> {
	const columns = (await db.execute<{ name: string }>("PRAGMA table_info(repository_defaults)")).map(c => c.name);
	const accountColumns = await db.execute<{ name: string }>("PRAGMA table_info(account_defaults)");
	const hadSettings = columns.includes("settings");
	const oldColumns = ["profile", "model", "hosted_size", "item_place", "start_place"].filter(c => columns.includes(c));
	for (const field of ["screenshots", ...AUTONOMY_FIELDS]) {
		if (!columns.includes(field))
			await db.execute(`ALTER TABLE repository_defaults ADD COLUMN ${field} INTEGER NOT NULL DEFAULT 0`);
	}
	if (!hadSettings) await db.execute("ALTER TABLE repository_defaults ADD COLUMN settings TEXT NOT NULL DEFAULT '{}'");
	if (oldColumns.length) {
		for (const row of await db.execute(`SELECT project, settings, ${oldColumns.join(", ")} FROM repository_defaults`)) {
			await db.execute(
				"UPDATE repository_defaults SET settings=? WHERE project=?",
				migratedSettings(row, hadSettings),
				row.project,
			);
		}
		for (const name of oldColumns) await db.execute(`ALTER TABLE repository_defaults DROP COLUMN ${name}`);
	}
	if (!accountColumns.length) return;
	const [old] = await db.execute("SELECT * FROM account_defaults WHERE id=1");
	if (old) {
		const [current] = await db.execute("SELECT settings, updated_at FROM repository_defaults WHERE project=?", ACCOUNT);
		// A later save or deletion supersedes the old account row. Without item_place the previous import failed.
		if (!current && (!hadSettings || !oldColumns.length || !accountColumns.some(c => c.name === "item_place"))) {
			await db.execute(
				"INSERT INTO repository_defaults (project, label, updated_at, settings) VALUES (?, '', ?, ?)",
				ACCOUNT,
				old.updated_at,
				migratedSettings(old, false),
			);
		} else if (current) {
			await db.execute(
				"UPDATE repository_defaults SET settings=? WHERE project=?",
				migratedSettings({ ...old, ...current }, true, current.updated_at === old.updated_at),
				ACCOUNT,
			);
		}
	}
	await db.execute("DROP TABLE account_defaults");
}

function migratedSettings(row: Record<string, unknown>, hadSettings: boolean, adoptStart = true): string {
	const item = readStored<ItemPlaceDefaults>(String(row.item_place ?? "{}"));
	const settings: Partial<RepositoryDefaults> = hadSettings
		? readStored(String(row.settings))
		: Object.fromEntries(
				Object.entries({
					...item,
					model: row.model,
					hostedSize: row.hosted_size,
				}).filter(([, value]) => value != null),
			);
	const start = readStored<StartPlace | null>(String(row.start_place ?? "null"));
	if (start) {
		const place = start.kind === "hosted" ? "hosted" : { machine: start.machineId };
		const samePlace = (a: ItemPlaceDefaults["place"], b: ItemPlaceDefaults["place"]) =>
			a && b && typeof a === "object" && typeof b === "object" ? a.machine === b.machine : (a ?? null) === (b ?? null);
		if (samePlace(settings.place, place)) return JSON.stringify(settings);
		const unchanged = !hadSettings || samePlace(settings.place, item.place);
		if (adoptStart && unchanged && !settings.place) settings.place = place;
		else settings.previousStartPlace = start;
	}
	return JSON.stringify(settings);
}

/** The saved place as the launch controls take it: there is one default place, for items and for agents a person starts. */
function personalPlace(settings: ItemPlaceDefaults): StartPlace | undefined {
	const place = settings.place;
	if (place === "hosted") return { kind: "hosted" };
	if (place && typeof place === "object") return { kind: "machine", machineId: place.machine };
}

export async function readDefaults(db: DefaultsDb, project: string): Promise<RepositoryDefaults> {
	const [row] = await db.execute<
		{ settings: string; screenshots: number; updated_at: number } & Record<(typeof AUTONOMY_FIELDS)[number], number>
	>(
		`SELECT settings, screenshots, updated_at, ${AUTONOMY_FIELDS.join(", ")} FROM repository_defaults WHERE project=?`,
		project,
	);
	// `profile` and `machineProfile` are in rows saved while a profile was a choice: read and left out.
	const {
		profile: _profile,
		machineProfile: _machineProfile,
		...settings
	} = readStored<Partial<RepositoryDefaults> & { profile?: unknown; machineProfile?: unknown }>(row?.settings ?? "{}");
	return {
		place: null,
		harness: null,
		placeFallback: null,
		screenshots: row?.screenshots === 1,
		model: null,
		hostedSize: null,
		...settings,
		startPlace: personalPlace(settings),
		updatedAt: row?.updated_at ?? null,
		...Object.fromEntries(AUTONOMY_FIELDS.filter(field => row?.[field] === 1).map(field => [field, true])),
	};
}

export async function saveDefaults(
	db: DefaultsDb,
	project: string,
	label: string,
	change: DefaultsChange,
	now: number,
): Promise<RepositoryDefaults> {
	const { model, effort, reviewModel, reviewEffort, hostedSize } = change;
	const changed = JSON.stringify({
		model,
		effort,
		reviewModel,
		reviewEffort,
		hostedSize,
		previousStartPlace: change.previousStartPlace,
		...change.item_place,
	});
	// A save also takes out the keys a row kept from when a profile was a choice, so that a row left with nothing goes.
	const patch =
		changed === "{}" ? changed : JSON.stringify({ ...JSON.parse(changed), profile: null, machineProfile: null });
	const columns = (["screenshots", ...AUTONOMY_FIELDS] as const).filter(key => change[key] !== undefined);
	if (patch !== "{}" || columns.length) {
		if (project !== ACCOUNT)
			await refuseAtRepositoryCap(db, "repository_defaults", project, MAX_REPOSITORY_DEFAULTS, "defaults");
		await db.execute(
			`INSERT INTO repository_defaults (project, label, updated_at, settings${columns.map(k => ", " + k).join("")})
			VALUES (?, ?, ?, json_patch('{}', ?)${columns.map(() => ", ?").join("")})
			ON CONFLICT(project) DO UPDATE SET label = CASE WHEN excluded.label = '' THEN label ELSE excluded.label END,
			updated_at = excluded.updated_at, settings = json_patch(settings, ?)${columns.map(k => `, ${k}=excluded.${k}`).join("")}`,
			project,
			label,
			now,
			patch,
			...columns.map(k => Number(change[k])),
			patch,
		);
		await db.execute(
			`DELETE FROM repository_defaults WHERE project=? AND settings='{}' AND screenshots=0 AND ${AUTONOMY_FIELDS.map(k => k + "=0").join(" AND ")}`,
			project,
		);
	}
	return readDefaults(db, project);
}

function accountFields<T extends RepositoryAutonomy & { screenshots?: boolean }>({
	screenshots,
	autoApprovePlans,
	waitForCiOnEachPart,
	...settings
}: T) {
	return settings;
}

export async function readAccountDefaults(db: DefaultsDb): Promise<AccountDefaults> {
	return accountFields(await readDefaults(db, ACCOUNT));
}

export async function saveAccountDefaults(
	db: DefaultsDb,
	change: DefaultsChange,
	now: number,
): Promise<AccountDefaults> {
	return accountFields(await saveDefaults(db, ACCOUNT, "", accountFields(change), now));
}
