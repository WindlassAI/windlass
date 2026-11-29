import { UserError } from "rivetkit";
import { GithubProblem } from "../github/problem.js";
import { mayUse } from "../access.js";
import { requireServiceFor, requireUser } from "../auth.js";
import { filingTarget } from "../codehost/item.js";
import { config } from "../config.js";
import type { CreateItemInput, ItemHookInput, ItemSummary, UserProfile } from "../contract.js";
import type { Intake } from "../factory/intake.js";
import { admitHook, cleanHook, HookProblem, listHooks, mintHook } from "../item-hooks.js";
import { hookPayload, type HookHeaders } from "../item-hook-payload.js";
import { itemActor } from "./internal.js";
import { filings, inIntakeQueue, intakeInput, isEnded, quotaRefusal } from "./issue-intake.js";
import type { ItemsCtx } from "./user-items.js";

const enabled = () => {
	if (!config.items || !config.itemHooks) throw new UserError("Item webhooks are off.", { code: "hooks_off" });
};

export const hookActions = {
	async itemHooks(c: ItemsCtx) {
		requireUser(c);
		enabled();
		return listHooks(c.db);
	},
	async createItemHook(c: ItemsCtx, input: ItemHookInput) {
		const profile = requireUser(c);
		enabled();
		try {
			const settings = cleanHook(input);
			await filingTarget(c, profile.uid, c.vars.github, settings.repository, settings.branch);
			return await c.db.transaction(async tx => {
				const [{ gen }] = await tx.execute<{ gen: number }>("SELECT gen FROM token_generation WHERE id=1");
				requireUser({ key: c.key, conn: c.conn, vars: { tokenGen: gen } });
				return mintHook(tx, profile.uid, settings);
			});
		} catch (error) {
			if (error instanceof HookProblem || error instanceof GithubProblem)
				throw new UserError(error.message, { code: error.code });
			throw error;
		}
	},
	async revokeItemHook(c: ItemsCtx, id: string) {
		requireUser(c);
		enabled();
		await c.db.execute("DELETE FROM item_hook WHERE id=?", id);
		return listHooks(c.db);
	},
};

export interface HookDelivery extends HookHeaders {
	digest: string;
	body: string;
	signature: string | null;
}
export type HookResult = "accepted" | "invalid" | "limited" | "bad_json" | { daily: string };
const HOOK_COOLDOWN = 3_600_000;

export async function receiveItemHook(
	c: ItemsCtx,
	d: HookDelivery,
	file: (profile: UserProfile, input: CreateItemInput, intake: Intake) => Promise<ItemSummary>,
): Promise<HookResult> {
	requireServiceFor(c, "api");
	enabled();
	const profile = c.vars.profile;
	if (!profile || !mayUse(profile, config.access)) return "invalid";
	const bytes = Buffer.from(d.body, "base64");
	const hook = await admitHook(c.db, profile.uid, d.digest, bytes, d.signature);
	if (typeof hook === "string") return hook;
	let raw: string, value: unknown;
	try {
		raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		value = JSON.parse(raw);
	} catch {
		return "bad_json";
	}
	const { task, key } = hookPayload(raw, value, d, hook.name);
	return inIntakeQueue(c, async () => {
		if (!(await c.db.execute("SELECT 1 FROM item_hook WHERE id=?", hook.id)).length) return "invalid";
		const base = `webhook:${hook.id}:${key}:`;
		const { history, resuming, generation } = filings(c, base);
		// An owner can restart an older filing after a newer one has ended.
		let coolingDown = false;
		for (const [index, { id }] of history.entries()) {
			const summary = c.vars.items.items.get(id);
			if (!summary || (index > 0 && isEnded(summary))) continue;
			const endedAt = await itemActor(c, profile.uid, id).internalWebhookRepeat();
			if (endedAt === null) return "accepted";
			coolingDown ||= Date.now() < endedAt + HOOK_COOLDOWN;
		}
		if (coolingDown) return "accepted";
		const daily = await quotaRefusal(c, resuming?.id, "webhook");
		if (daily) return { daily: "You have reached the daily limit for outside filings. Try again after 00:00 UTC." };
		const target = await filingTarget(c, profile.uid, c.vars.github, hook.repository, hook.branch);
		const binding = {
			ref: { source: "webhook", tenant: profile.uid, scope: hook.id, id: key, display: hook.name, url: null },
			role: "origin",
			generation,
			mappingGeneration: null,
			origin: { author: "", sender: "", trusted: false },
			trigger: null,
		} as const;
		const input = intakeInput(task, hook.mode, { id: target.id, branch: target.branch }, false, base + generation);
		await file(profile, input, { webhook: { binding, gitlabProject: target.gitlabProject } });
		return "accepted";
	});
}
