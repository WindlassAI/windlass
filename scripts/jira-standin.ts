import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const scopes = ["read:jira-user", "read:jira-work", "write:jira-work", "manage:jira-webhook"];
const author = { accountId: "acct:ada", displayName: "Ada" };
type Person = typeof author;
function issue(id: string, labels: string[], assigned: boolean) {
	return {
		id,
		key: "ENG-" + id,
		fields: {
			project: { id: "10" },
			summary: "Task " + id,
			labels,
			creator: author,
			assignee: assigned ? author : null,
			description: {
				type: "doc",
				content: [{ type: "paragraph", content: [{ type: "text", text: "Print a greeting." }] }],
			},
			issuetype: { name: "Story" },
			status: { name: "To Do", statusCategory: { key: "new" } },
		},
	};
}
/** The workflow every issue has: a done status that is not "Done" comes first, so a move must prefer "Done". */
const transitions = [
	{ id: "11", to: { name: "In Progress", statusCategory: { key: "indeterminate" } } },
	{ id: "21", to: { name: "Won't Do", statusCategory: { key: "done" } } },
	{ id: "31", to: { name: "Done", statusCategory: { key: "done" } } },
];
type Inline = {
	type: string;
	text?: string;
	attrs?: { id?: string; text?: string };
	marks?: { type: string; attrs?: { href: string } }[];
};
export class JiraStandin {
	readonly secret = randomUUID();
	readonly sites = ["acme", "harbor"].map(id => ({
		id,
		name: id.toUpperCase(),
		url: `https://${id}.atlassian.net`,
		scopes,
	}));
	readonly hooks = new Map<number, string>();
	readonly comments: {
		id: string;
		issue: string;
		body: { content: { type: string; content: Inline[] }[] };
		author: Person;
		properties: { key: string; value: unknown }[];
		edits: number;
	}[] = [];
	/** Remote links by issue, then by global id. */
	readonly links = new Map<string, Map<string, { url: string; title: string; status: { resolved: boolean } }>>();
	/** Status moves by issue, in order. */
	readonly moves: { issue: string; to: string }[] = [];
	readonly issues = new Map<string, ReturnType<typeof issue>>();
	/** Each issue's changelog ("site/id"): who changed which fields after it was created. */
	/** Set while an issue's changelog cannot be read. */
	changelogFailure = false;
	readonly changelogs = new Map<string, { author: Person; items: { field: string }[] }[]>();
	readonly ada = author;
	readonly bob: Person = { accountId: "acct:bob", displayName: "Bob" };
	readonly sam: Person = { accountId: "acct:sam", displayName: "Sam" };
	/** Who signs in at the next consent. */
	consentAs: Person = author;
	readonly codes = new Map<string, { person: Person; scopes: string[] }>();
	private readonly access = new Map<string, { person: Person; scopes: string[] }>();
	readAfterPost = false;
	private sequence = 0;
	private readonly server = createServer((req, res) => this.route(req, res).catch(() => res.writeHead(400).end()));
	constructor(readonly callback: string) {}
	async start() {
		await new Promise<void>(resolve => this.server.listen(0, "127.0.0.1", resolve));
	}
	get url() {
		return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
	}
	close() {
		this.server.closeAllConnections();
		return new Promise<void>(resolve => this.server.close(() => resolve()));
	}
	authorize(url: string) {
		const { origin, searchParams } = new URL(url);
		assert.equal(origin, this.url);
		assert.equal(searchParams.get("redirect_uri"), this.callback);
		const asked = searchParams.get("scope")?.split(" ").sort();
		// Connecting asks for everything and a refresh token; linking one's own account asks to read oneself, nothing more.
		const person = asked?.length === 1 && asked[0] === "read:jira-user";
		if (!person) assert.deepEqual(asked, [...scopes, "offline_access"].sort());
		const code = randomUUID();
		this.codes.set(code, { person: this.consentAs, scopes: person ? ["read:jira-user"] : scopes });
		return this.callback + "?" + new URLSearchParams({ code, state: searchParams.get("state")! });
	}
	issue(site: string, id: string, labels: string[], assigned = false) {
		const row = issue(id, labels, assigned);
		this.issues.set(site + "/" + id, row);
		return row;
	}
	/** A comment's text as a person reads it: a paragraph a line, a mention as its name, a list item a "• " line. */
	text(comment: (typeof this.comments)[number]) {
		const line = (nodes: Inline[]): string => nodes.map(n => n.text ?? n.attrs?.text ?? "").join("");
		type Nested = { content: { content: Inline[] }[] };
		return comment.body.content
			.map(block =>
				block.type === "blockquote"
					? (block.content as unknown as { content: Inline[] }[]).map(p => "> " + line(p.content)).join("\n")
					: block.type === "bulletList"
						? (block.content as unknown as Nested[]).map(item => "• " + line(item.content[0]!.content)).join("\n")
						: line(block.content),
			)
			.join("\n");
	}
	/** The comment Windlass marked `key` for `item` (null: an issue's refusal). */
	marked(item: string | null, key: string | RegExp) {
		return this.comments.filter(c =>
			c.properties.some(p => {
				const v = p.value as { item?: unknown; key?: unknown };
				return (
					p.key === "windlass" && v.item === item && (typeof key === "string" ? v.key === key : key.test(String(v.key)))
				);
			}),
		);
	}
	event(issue: ReturnType<typeof this.issue>, hook: number, user: Person = author) {
		return {
			webhookEvent: "jira:issue_created",
			timestamp: Date.now(),
			matchedWebhookIds: [hook],
			issue: structuredClone(issue),
			user,
		};
	}
	async post(url: string, body: object, id = randomUUID(), valid = true) {
		const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
		const jwt = part({ alg: "HS256" }) + "." + part({ aud: "windlass", exp: Math.floor(Date.now() / 1000) + 60 });
		const sig = createHmac("sha256", valid ? this.secret : "invalid")
			.update(jwt)
			.digest("base64url");
		const res = await fetch(url, {
			method: "POST",
			body: JSON.stringify(body),
			headers: { authorization: `Bearer ${jwt}.${sig}`, "x-atlassian-webhook-identifier": id },
		});
		assert.equal(res.status, valid ? 202 : 401);
		return (await res.json()).taken;
	}
	private async route(req: IncomingMessage, res: ServerResponse) {
		const { pathname, searchParams } = new URL(req.url!, this.url);
		const chunks: Buffer[] = [];
		for await (const chunk of req) chunks.push(chunk);
		const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
		const reply = (data: unknown) => res.end(JSON.stringify(data));
		if (pathname === "/oauth/token") {
			const grant = this.codes.get(body.code);
			assert.ok(body.client_id === "windlass" && body.client_secret === this.secret && grant);
			this.codes.delete(body.code);
			const token = randomUUID();
			this.access.set(token, grant);
			const refresh = grant.scopes.length > 1 ? { refresh_token: randomUUID() } : {};
			return reply({ access_token: token, ...refresh, expires_in: 3600 });
		}
		const grant = this.access.get(req.headers.authorization?.replace(/^Bearer /, "") ?? "");
		assert.ok(grant);
		const caller = grant.person;
		if (pathname === "/oauth/token/accessible-resources")
			return reply(this.sites.map(site => ({ ...site, scopes: grant.scopes })));
		if (grant.scopes.length === 1 && !pathname.endsWith("/myself")) return res.writeHead(403).end();
		const [, site, path] = /^\/ex\/jira\/(acme|harbor)\/rest\/api\/3\/(.+)$/.exec(pathname)!;
		if (path === "myself") return reply(caller);
		if (path === "project/search")
			return reply({ isLast: true, values: [{ id: "10", key: "ENG", name: "Engineering" }] });
		if (path === "webhook" && req.method === "POST") {
			assert.equal(body.webhooks[0].jqlFilter, "project = 10");
			assert.deepEqual(body.webhooks[0].events, ["jira:issue_created", "jira:issue_updated"]);
			this.hooks.set(++this.sequence, body.url);
			return reply({ webhookRegistrationResult: [{ createdWebhookId: this.sequence }] });
		}
		if (path === "webhook/refresh" && this.hooks.has(body.webhookIds[0]))
			return reply({ expirationDate: Date.now() + 30 * 86_400_000 });
		if (path === "webhook" && req.method === "DELETE") {
			this.hooks.delete(body.webhookIds[0]);
			return res.end();
		}
		const [, id, sub, subId] = /^issue\/(\d+)(?:\/(comment|remotelink|transitions|changelog)(?:\/(\d+))?)?$/.exec(
			path,
		)!;
		const key = site + "/" + id;
		const row = this.issues.get(key);
		if (!row) return res.writeHead(404).end();
		if (!sub) return reply(row);
		if (sub === "changelog") {
			if (this.changelogFailure) return res.writeHead(503).end();
			const values = this.changelogs.get(key) ?? [];
			return reply({ startAt: 0, maxResults: 100, total: values.length, isLast: true, values });
		}
		if (sub === "remotelink") {
			assert.equal(req.method, "POST");
			assert.ok(body.globalId && body.object.url && body.object.title);
			if (!this.links.has(key)) this.links.set(key, new Map());
			this.links.get(key)!.set(body.globalId, body.object);
			return reply({ id: 1 });
		}
		if (sub === "transitions") {
			if (req.method === "GET") return reply({ transitions });
			const move = transitions.find(t => t.id === body.transition.id)!;
			row.fields.status = { name: move.to.name, statusCategory: move.to.statusCategory };
			this.moves.push({ issue: key, to: move.to.name });
			return res.writeHead(204).end();
		}
		if (subId) {
			const comment = this.comments.find(c => c.id === subId && c.issue === key);
			if (!comment || req.method !== "PUT") return res.writeHead(404).end();
			if (comment.author.accountId !== caller.accountId) return res.writeHead(403).end();
			assert.equal(searchParams.get("notifyUsers"), "false");
			Object.assign(comment, { body: body.body, edits: comment.edits + 1 });
			return reply({ id: subId });
		}
		if (req.method === "POST") {
			const id = String(this.comments.length + 1);
			this.comments.push({
				id,
				issue: key,
				body: body.body,
				author: caller,
				properties: body.properties ?? [],
				edits: 0,
			});
			// The first successful write loses its reply. The outbox must reconcile its marker.
			if (this.comments.length === 1) return res.destroy();
			return reply({ id });
		}
		const all = this.comments.filter(c => c.issue === key),
			startAt = Number(searchParams.get("startAt"));
		if (all.length) this.readAfterPost = true;
		const expand = searchParams.get("expand") === "properties";
		const page = all
			.slice(startAt, startAt + 1)
			.map(({ properties, ...c }) => ({ ...c, ...(expand && { properties }) }));
		return reply({ startAt, total: all.length, comments: page });
	}
}
