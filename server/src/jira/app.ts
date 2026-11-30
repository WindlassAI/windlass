import { jiraClientSecret, jiraConfig } from "../config.js";
import type { JiraSite } from "../contract.js";
import { adf, safeHref, type JiraMessage, type JiraRemoteLink } from "./adf.js";

export const JIRA_SCOPES = ["read:jira-user", "read:jira-work", "write:jira-work", "manage:jira-webhook"];
/** A sign-in that only proves which Atlassian account someone is (a linked account): reading their own user, nothing else. */
export const JIRA_PERSON_SCOPES = ["read:jira-user"];
export interface JiraToken {
	accessToken: string;
	refreshToken: string | null;
	expiresAt: number | null;
}
export class JiraError extends Error {
	constructor(
		readonly status: number,
		readonly retryAt = 0,
	) {
		super(`Jira request failed (${status}).`);
	}
}
type Person = { accountId: string; displayName: string };
/** The comment property that marks what Windlass wrote: an item's status or notice, or a refusal on the issue (no item). */
const MARK = "windlass";
export interface CommentMark {
	item: string | null;
	key: string;
}
const isMark = (value: unknown): value is CommentMark =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as CommentMark).key === "string" &&
	((value as CommentMark).item === null || typeof (value as CommentMark).item === "string");
type Node = { type: string; text?: string; attrs?: { text?: string }; content?: Node[] };
function visible(node?: Node, depth = 0): string {
	if (!node || depth > 64) return "";
	if (node.type === "text") return node.text ?? "";
	if (node.type === "hardBreak") return "\n";
	if (node.type === "mention") return node.attrs?.text ?? "";
	const body = node.content?.map(child => visible(child, depth + 1)).join("") ?? "";
	return ["paragraph", "heading", "codeBlock"].includes(node.type) ? body + "\n" : body;
}
const person = (p?: Person) => (p?.accountId ? { id: p.accountId, name: p.displayName } : null);
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

export class JiraApp {
	constructor(readonly settings: NonNullable<ReturnType<typeof jiraConfig>["app"]>) {}
	/** `person`: someone signing in as themselves, read-only and without a refresh token, to prove their account. */
	authorizeUrl(state: string, as: "app" | "person" = "app") {
		const query = new URLSearchParams({
			audience: "api.atlassian.com",
			client_id: this.settings.clientId,
			redirect_uri: this.settings.redirectUrl,
			response_type: "code",
			prompt: "consent",
			scope: (as === "app" ? [...JIRA_SCOPES, "offline_access"] : JIRA_PERSON_SCOPES).join(" "),
			state,
		});
		return `${this.settings.authUrl}/authorize?${query}`;
	}
	private async send(url: string, method = "GET", token?: string, body?: unknown) {
		try {
			const res = await fetch(url, {
				method,
				redirect: "manual",
				signal: AbortSignal.timeout(20_000),
				body: JSON.stringify(body),
				headers: {
					accept: "application/json",
					...(token && { authorization: `Bearer ${token}` }),
					...(body !== undefined && { "content-type": "application/json" }),
				},
			});
			if (!res.ok) {
				const after = res.headers.get("retry-after") ?? "";
				throw new JiraError(
					res.status,
					/^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after) || 0,
				);
			}
			const chunks: Uint8Array[] = [];
			let size = 0;
			for await (const part of res.body ?? []) {
				size += part.length;
				if (size > 1024 * 1024) throw new JiraError(502);
				chunks.push(part);
			}
			return size ? JSON.parse(Buffer.concat(chunks).toString()) : null;
		} catch (error) {
			throw error instanceof JiraError ? error : new JiraError(0);
		}
	}
	private async token(form: Record<string, string>): Promise<JiraToken> {
		const row = await this.send(`${this.settings.authUrl}/oauth/token`, "POST", undefined, {
			...form,
			client_id: this.settings.clientId,
			client_secret: jiraClientSecret(),
		});
		if (!row?.access_token) throw new JiraError(502);
		return {
			accessToken: row.access_token,
			refreshToken: row.refresh_token ?? null,
			expiresAt: positive(row.expires_in) ? Date.now() + row.expires_in * 1000 : null,
		};
	}
	exchangeCode(code: string) {
		return this.token({ grant_type: "authorization_code", code, redirect_uri: this.settings.redirectUrl });
	}
	refresh(refresh_token: string) {
		return this.token({ grant_type: "refresh_token", refresh_token });
	}

	async sites(token: string, needed = JIRA_SCOPES): Promise<JiraSite[]> {
		const rows: (JiraSite & { scopes: string[] })[] = await this.send(
			`${this.settings.apiUrl}/oauth/token/accessible-resources`,
			"GET",
			token,
		);
		return rows.flatMap(({ id, name, url, scopes }) => {
			const site = URL.parse(url);
			return /^[a-z0-9][a-z0-9-]{0,127}$/.test(id) &&
				site?.protocol === "https:" &&
				!site.username &&
				!site.password &&
				needed.every(s => scopes.includes(s))
				? [{ id, name, url: site.origin }]
				: [];
		});
	}
	private rest(token: string, site: string, path: string, method = "GET", body?: unknown) {
		return this.send(`${this.settings.apiUrl}/ex/jira/${site}/rest/api/3/${path}`, method, token, body);
	}
	async identity(token: string, site: string) {
		const user = person(await this.rest(token, site, "myself"));
		if (!user) throw new JiraError(502);
		return user;
	}
	private async pages<T>(token: string, site: string, path: string, field = "values") {
		const result: T[] = [];
		for (let page = 0; page < 100; page++) {
			const start = result.length,
				row = await this.rest(token, site, `${path}${path.includes("?") ? "&" : "?"}startAt=${start}&maxResults=100`);
			const values: T[] = row[field];
			if (!Array.isArray(values) || (row.startAt !== undefined && row.startAt !== start)) throw new JiraError(502);
			result.push(...values);
			if (
				row.isLast ||
				result.length >= row.total ||
				(row.isLast !== false && !row.nextPage && row.total === undefined && values.length < (row.maxResults ?? 100))
			)
				return result;
			if (!values.length) break;
		}
		throw new JiraError(502);
	}
	async projects(token: string, site: string) {
		return (await this.pages<{ id: string; key: string; name: string }>(token, site, "project/search"))
			.filter(p => /^[1-9]\d{0,31}$/.test(p.id) && p.key)
			.map(({ id, key, name }) => ({ id, key, name }));
	}
	async issue(token: string, site: string, id: string) {
		let row;
		try {
			row = await this.rest(
				token,
				site,
				`issue/${id}?fields=project,summary,description,labels,creator,reporter,assignee,issuetype,status`,
			);
		} catch (error) {
			if (error instanceof JiraError && error.status === 404) return null;
			throw error;
		}
		const f = row.fields,
			reporter = person(f.reporter);
		if (!/^[A-Za-z][A-Za-z0-9_]{0,31}-\d{1,16}$/.test(row.key)) throw new JiraError(502);
		return {
			id: String(row.id),
			identifier: String(row.key),
			projectId: String(f.project.id),
			title: String(f.summary ?? ""),
			description: visible(f.description).trimEnd(),
			labels: (Array.isArray(f.labels) ? f.labels.filter((s: unknown) => typeof s === "string") : []) as string[],
			creator: person(f.creator) ?? reporter,
			/** Who created it, as Jira records it: a reporter can be set to anyone. */
			createdBy: person(f.creator),
			reporter,
			assignee: person(f.assignee),
			issueType: String(f.issuetype?.name ?? ""),
			closed: f.status?.statusCategory?.key === "done",
		};
	}
	/**
	 * Whether nobody but `creatorId` changed the issue's summary or description, by its changelog (Linear's rule,
	 * linear/app.ts `writtenByCreator`). Call it after reading the text, so an edit made in between shows. Throws when the
	 * changelog cannot be read in full.
	 */
	async writtenByCreator(token: string, site: string, id: string, creatorId: string): Promise<boolean> {
		type Change = { author?: Person; items?: { field?: unknown }[] };
		const changes = await this.pages<Change>(token, site, `issue/${id}/changelog`);
		return changes.every(
			change =>
				change.author?.accountId === creatorId ||
				!change.items?.some(item => item.field === "summary" || item.field === "description"),
		);
	}
	/** The comment `author` wrote on the issue with this mark (its `windlass` property), if any. */
	private async marked(token: string, site: string, issue: string, author: string, mark: CommentMark) {
		const comments = await this.pages<{ id: string; author?: Person; properties?: { key: string; value: unknown }[] }>(
			token,
			site,
			`issue/${issue}/comment?expand=properties`,
			"comments",
		);
		return comments.find(c => {
			const value = c.author?.accountId === author && c.properties?.find(p => p.key === MARK)?.value;
			return isMark(value) && value.item === mark.item && value.key === mark.key;
		});
	}
	private post(token: string, site: string, issue: string, mark: CommentMark, message: JiraMessage) {
		return this.rest(token, site, `issue/${issue}/comment`, "POST", {
			body: adf(message),
			properties: [{ key: MARK, value: mark }],
		});
	}
	/**
	 * Writes the comment marked `mark` once: a reply lost after Jira saved it is found again by its mark, which is a
	 * comment property, never text a person sees.
	 */
	async postOnce(token: string, site: string, issue: string, author: string, mark: CommentMark, message: JiraMessage) {
		if (await this.marked(token, site, issue, author, mark)) return;
		await this.post(token, site, issue, mark, unmentioned(message, author));
	}
	/** Creates the comment marked `mark`, or edits it in place without notifying anyone again. */
	async upsert(token: string, site: string, issue: string, author: string, mark: CommentMark, message: JiraMessage) {
		const found = await this.marked(token, site, issue, author, mark);
		if (!found) await this.post(token, site, issue, mark, unmentioned(message, author));
		else if (!/^\d{1,32}$/.test(found.id)) throw new JiraError(502);
		else
			await this.rest(token, site, `issue/${issue}/comment/${found.id}?notifyUsers=false`, "PUT", {
				body: adf(message),
			});
	}
	/** Adds or updates the issue's links; each `globalId` is one link. */
	async remoteLinks(token: string, site: string, issue: string, links: JiraRemoteLink[]) {
		for (const link of links)
			await this.rest(token, site, `issue/${issue}/remotelink`, "POST", {
				globalId: link.globalId,
				application: { type: "com.usewindlass", name: "Windlass" },
				relationship: "Windlass",
				object: {
					url: safeHref(link.url),
					title: link.title.slice(0, 255),
					summary: link.summary.slice(0, 255),
					status: { resolved: link.resolved },
				},
			});
	}
	/**
	 * Moves the issue forward to the first status of the category, the way Linear's states move: "started" only from a
	 * to-do status, "done" from anything not done yet. Prefers a status named "In Progress" or "Done". False when the
	 * issue is already there or its workflow offers no such move.
	 */
	async move(token: string, site: string, issue: string, to: "started" | "done") {
		const category = to === "started" ? "indeterminate" : "done";
		const row = await this.rest(token, site, `issue/${issue}?fields=status`);
		const now = String(row?.fields?.status?.statusCategory?.key ?? "");
		if (now === "done" || (to === "started" && now !== "new")) return false;
		const { transitions } = (await this.rest(token, site, `issue/${issue}/transitions`)) ?? {};
		const moves = (Array.isArray(transitions) ? transitions : []).filter(
			(t: { id?: unknown; to?: { statusCategory?: { key?: unknown } } }) =>
				typeof t.id === "string" && /^\d{1,32}$/.test(t.id) && t.to?.statusCategory?.key === category,
		) as { id: string; to: { name?: unknown } }[];
		const named = to === "started" ? "in progress" : "done";
		const move = moves.find(t => String(t.to.name ?? "").toLowerCase() === named) ?? moves[0];
		if (!move) return false;
		await this.rest(token, site, `issue/${issue}/transitions`, "POST", { transition: { id: move.id } });
		return true;
	}
	async registerWebhook(token: string, site: string, url: string, jqlFilter: string) {
		const row = await this.rest(token, site, "webhook", "POST", {
			url,
			webhooks: [{ jqlFilter, events: ["jira:issue_created", "jira:issue_updated"] }],
		});
		const id = row.webhookRegistrationResult?.[0]?.createdWebhookId;
		if (!positive(id)) throw new JiraError(502);
		return id;
	}
	async refreshWebhook(token: string, site: string, id: number) {
		const { expirationDate } = await this.rest(token, site, "webhook/refresh", "PUT", { webhookIds: [id] });
		const expires = typeof expirationDate === "number" ? expirationDate : Date.parse(expirationDate);
		if (!positive(expires)) throw new JiraError(502);
		return expires;
	}
	async hasWebhook(token: string, site: string, id: number) {
		return (await this.pages<{ id: number }>(token, site, "webhook")).some(h => h.id === id);
	}
	deleteWebhook(token: string, site: string, id: number) {
		return this.rest(token, site, "webhook", "DELETE", { webhookIds: [id] });
	}
}
/**
 * The message without its mention when it would mention `author`, the account posting it: Jira notifies nobody of their
 * own comment or of a mention of themselves, so the mention would only read as the person addressing themselves. The
 * name stays, as plain text.
 */
function unmentioned(message: JiraMessage, author: string): JiraMessage {
	if (message.mention?.id !== author) return message;
	const { mention: _, ...rest } = message;
	return rest;
}

export function jiraApp() {
	const { app } = jiraConfig();
	return app && new JiraApp(app);
}
