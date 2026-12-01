/**
 * The mock's webhooks (`hooks`, `createHook`, `setHookSigning`, `revokeHook`; server/src/actors/user-hooks.ts and
 * server/src/hooks/store.ts): kept per account in memory, refused in the server's words, each change sent to the
 * account's open feeds as `onHooks`. A made webhook's address and Windlass secret are answered once, as the server
 * answers them; nothing is ever posted to the address here.
 */
import {
	type AuthResult,
	type CreatedHook,
	type CreateHookInput,
	type GithubId,
	type Hook,
	HOOK_SIGNERS,
	HOOKS_PATH,
	type HookSigner,
	type HostId,
	MAX_HOOK_NAME_CHARS,
	MAX_HOOKS,
	type SessionRepository,
	type UserActions,
} from "@contract";
import { hostCaps } from "../../../server/src/codehost/capabilities.js";
import { PlatformError, type UserFeed } from "./client";
import type { MockItemsState } from "./mock-items";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface MockHooksDeps {
	/** False plays a deployment without WLP_INBOUND_WEBHOOKS: every action refuses with `hooks_off`. */
	enabled: boolean;
	state: MockItemsState;
	/** The platform's public address, which a webhook's address begins with. */
	origin: string;
	now(): number;
	latency(ms: number): Promise<void>;
	feeds(auth: AuthResult): Set<UserFeed>;
	/** A GitHub repository of the account's connection, by id; null when there is no connection or no such one. */
	repository(auth: AuthResult, id: GithubId): { owner: string; name: string; canPush: boolean } | null;
	/** The GitLab project chosen in Settings, which is the one a webhook can file on; null without one. */
	gitlabProject(auth: AuthResult): SessionRepository | null;
}

type HookActions = Pick<UserActions, "hooks" | "createHook" | "setHookSigning" | "revokeHook">;

const refuse = (message: string, reason = "bad_input") => new PlatformError("user", message, { reason });
const random = (length: number) => {
	const bytes = crypto.getRandomValues(new Uint8Array(length));
	return btoa(String.fromCharCode(...bytes))
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
};

function seed(state: MockItemsState, at: number): Hook[] {
	if (!["all", "few", "features", "full", "many"].includes(state)) return [];
	const minute = (ago: number) => Math.floor((at - ago) / MINUTE) * MINUTE;
	const seeded: Hook[] = [
		{
			id: "hook_sentry_prod",
			name: "Sentry prod",
			repository: { provider: "github", id: 7101, owner: "acme", name: "harbor" },
			branch: "",
			mode: "single",
			signing: "sentry",
			createdAt: at - 21 * 24 * HOUR,
			usedAt: minute(9 * MINUTE),
			problem: null,
		},
		{
			id: "hook_nightly_export",
			name: "Nightly export script",
			repository: { provider: "github", id: 7102, owner: "ada", name: "tide-tables" },
			branch: "",
			mode: "single",
			signing: "windlass",
			createdAt: at - 9 * 24 * HOUR,
			usedAt: minute(14 * HOUR),
			problem:
				"This account has filed 20 work items from other tools today, the most it may in a day. Send this again after 00:00 UTC.",
		},
		{
			id: "hook_grafana",
			name: "Grafana alerts",
			repository: { provider: "gitlab", id: "90071992547409931", owner: "acme/tools", name: "harbor" },
			branch: "",
			mode: "single",
			signing: null,
			createdAt: at - 3 * 24 * HOUR,
			usedAt: null,
			problem: null,
		},
	];
	if (state !== "full") return seeded;
	const more = Array.from(
		{ length: MAX_HOOKS - seeded.length },
		(_, index): Hook => ({ ...seeded[0]!, id: `hook_more_${index}`, name: `Alerts ${index + 1}`, usedAt: null }),
	);
	return [...seeded, ...more];
}

/** The signing choice, refused as `cleanSigning` (server/src/hooks/store.ts) refuses it. */
function cleanSigning(
	signing: unknown,
	secret: unknown,
	allowNone: boolean,
): { signer: HookSigner; secret?: string } | null {
	const signer = signing ?? "windlass";
	if (signer === "none" && allowNone) return null;
	if (!HOOK_SIGNERS.includes(signer as HookSigner))
		throw refuse(
			allowNone
				? "Choose who signs the webhook's deliveries: windlass, sentry, pagerduty, or none."
				: "Choose who signs the webhook's deliveries: windlass, sentry or pagerduty.",
		);
	if (signer === "windlass") {
		if (secret !== undefined && secret !== null && secret !== "")
			throw refuse("Windlass makes this webhook's signing secret. Leave the secret out.");
		return { signer };
	}
	const given = typeof secret === "string" ? secret.trim() : "";
	const sender =
		signer === "sentry" ? "the client secret of your Sentry integration" : "your PagerDuty subscription's secret";
	if (!/^[\x21-\x7e]{16,256}$/.test(given)) throw refuse(`Paste ${sender}: 16 to 256 characters, without spaces.`);
	return { signer: signer as HookSigner, secret: given };
}

export function createMockHooks(deps: MockHooksDeps) {
	const kept = new Map<string, Hook[]>();

	const listOf = (auth: AuthResult): Hook[] => {
		let found = kept.get(auth.profile.uid);
		if (!found) {
			found = seed(deps.state, deps.now());
			kept.set(auth.profile.uid, found);
		}
		return found;
	};
	const tell = (auth: AuthResult): Hook[] => {
		const list = structuredClone(listOf(auth));
		for (const feed of deps.feeds(auth)) feed.onHooks?.(structuredClone(list));
		return list;
	};
	const ready = async (auth: AuthResult, ms: number) => {
		await deps.latency(ms);
		if (!deps.enabled) throw refuse("Webhooks are not available on this platform.", "hooks_off");
		return listOf(auth);
	};

	/** The repository a webhook files on, refused as each host's binding (`BIND`, user-hooks.ts) refuses it. */
	function bind(auth: AuthResult, provider: HostId, id: GithubId): Hook["repository"] {
		if (provider === "gitlab") {
			const project = deps.gitlabProject(auth);
			if (!project || String(project.id) !== String(id))
				throw refuse("Select this project in your GitLab connection in Settings to file on it.");
			return { provider, id: project.id, owner: project.owner, name: project.name };
		}
		const found = deps.repository(auth, id);
		if (!found) throw refuse("Connect GitHub in Settings to file on this repository.");
		if (!found.canPush) throw refuse("Your GitHub account needs write access to this repository.");
		return { provider, id, owner: found.owner, name: found.name };
	}

	function calls(auth: AuthResult): HookActions {
		return {
			async hooks() {
				return structuredClone(await ready(auth, 200));
			},
			async createHook(input: CreateHookInput): Promise<CreatedHook> {
				const list = await ready(auth, 380);
				const given = (input ?? {}) as Partial<CreateHookInput>;
				const name = typeof given.name === "string" ? given.name.replace(/\s+/g, " ").trim() : "";
				if (name === "" || name.length > MAX_HOOK_NAME_CHARS || /[“”]/.test(name))
					throw refuse(`Name the webhook, in at most ${MAX_HOOK_NAME_CHARS} characters and without quotation marks.`);
				const provider = given.repository?.provider ?? "github";
				if (given.repository?.id === undefined) throw refuse("Choose one of your repositories for the webhook.");
				const mode = given.mode ?? "single";
				const signing = cleanSigning(given.signing, given.secret, true);
				if (mode === "orchestrate" && !hostCaps(provider).planFirst)
					throw refuse(`${hostCaps(provider).name} repositories take Quick items only. Choose Quick for this webhook.`);
				const repository = bind(auth, provider, given.repository.id);
				if (list.length >= MAX_HOOKS)
					throw refuse(`You have ${MAX_HOOKS} webhooks, which is the most. Revoke one first.`, "too_many_hooks");
				const hook: Hook = {
					id: `hook_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
					name,
					repository,
					branch: given.branch ?? "",
					mode,
					signing: signing?.signer ?? null,
					createdAt: deps.now(),
					usedAt: null,
					problem: null,
				};
				list.unshift(hook);
				tell(auth);
				return {
					hook: structuredClone(hook),
					url: `${deps.origin.replace(/\/+$/, "")}${HOOKS_PATH}${auth.profile.uid}.${random(32)}`,
					signingSecret: signing?.signer === "windlass" ? `whsec_${random(32)}` : null,
					warning:
						signing === null
							? "This webhook is not signed: anyone who learns its address can file work items with it. Each delivery files a draft that waits for you to start it. To have them start at once, give it a signing secret with setHookSigning."
							: null,
				};
			},
			async setHookSigning(id, input) {
				const list = await ready(auth, 320);
				const hook = list.find(one => one.id === id);
				if (!hook) throw refuse("That webhook does not exist.", "hook_not_found");
				const signing = cleanSigning(input?.signing, input?.secret, false)!;
				hook.signing = signing.signer;
				tell(auth);
				return {
					hook: structuredClone(hook),
					signingSecret: signing.signer === "windlass" ? `whsec_${random(32)}` : null,
				};
			},
			async revokeHook(id) {
				const list = await ready(auth, 260);
				kept.set(
					auth.profile.uid,
					list.filter(one => one.id !== id),
				);
				return tell(auth);
			},
		};
	}

	return {
		calls,
		/** Sign-out everywhere with API tokens revoked: every webhook is revoked. */
		revokeAll(auth: AuthResult) {
			kept.set(auth.profile.uid, []);
			tell(auth);
		},
	};
}
