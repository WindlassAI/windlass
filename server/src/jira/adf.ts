/**
 * What Windlass writes on a Jira issue, as data the item builds (sources/jira.ts) and the project owner's connection
 * posts (jira/app.ts), and its rendering as Atlassian Document Format: Jira renders no Markdown.
 */

/**
 * What follows a comment's lines: outside text (a question, a plan's parts) as it is, never read for marks. `label`, ours,
 * leads it in bold: a paragraph's label starts the paragraph, a list's or a quote's is a paragraph above it. A paragraph
 * marked `code` shows its text as code (a secret's name).
 */
export type JiraBlock =
	| { kind: "paragraph"; label?: string; text: string; code?: boolean }
	| { kind: "list"; label?: string; items: string[] }
	| { kind: "quote"; label?: string; text: string };

/** A comment: paragraphs in wording.ts's marks (`**bold**`, `` `code` `` and `[text](url)`), then outside text in blocks. */
export interface JiraMessage {
	lines: string[];
	/** Outside text after the lines, in order. */
	blocks?: JiraBlock[];
	/** The first time `text` appears outside marks it is a mention of this Jira account, which notifies them. */
	mention?: { text: string; id: string };
}

/** A link on the issue (Jira "remote link"), one per `globalId`: posting it again updates it. */
export interface JiraRemoteLink {
	globalId: string;
	url: string;
	title: string;
	summary: string;
	/** Shown struck through in Jira: the work it links to has ended. */
	resolved: boolean;
}

/** What the item asks the project owner's connection to do on its issue. */
export type JiraAction =
	/** The one status comment, created on filing and edited in place, and the issue's links. */
	| { kind: "status"; message: JiraMessage; links: JiraRemoteLink[] }
	/** A new comment for someone who must act, once per `key`. */
	| { kind: "notice"; key: string; message: JiraMessage }
	/** Moves the issue forward to the first status of that category, never back. */
	| { kind: "move"; to: "started" | "done" };

type Mark = { type: string; attrs?: Record<string, string> };
export type AdfNode = {
	type: string;
	version?: number;
	text?: string;
	attrs?: Record<string, unknown>;
	marks?: Mark[];
	content?: AdfNode[];
};

/** An http(s) address without credentials, as Jira takes in a link. */
export function safeHref(href: string): string {
	const url = URL.parse(href);
	if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password)
		throw new Error("Invalid Jira link");
	return url.href;
}

const MARKS = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** One line of wording's marks as ADF inline nodes. */
function inline(line: string): AdfNode[] {
	const nodes: AdfNode[] = [];
	const text = (value: string, marks?: Mark[]) =>
		value && nodes.push({ type: "text", text: value, ...(marks && { marks }) });
	let at = 0;
	for (const m of line.matchAll(MARKS)) {
		text(line.slice(at, m.index));
		if (m[1] !== undefined) text(m[1], [{ type: "strong" }]);
		else if (m[2] !== undefined) text(m[2], [{ type: "code" }]);
		else text(m[3]!, [{ type: "link", attrs: { href: safeHref(m[4]!) } }]);
		at = m.index + m[0].length;
	}
	text(line.slice(at));
	return nodes;
}

/** Splits the first unmarked text node that holds `mention.text` around a mention of that account. */
function mentioned(nodes: AdfNode[], mention: NonNullable<JiraMessage["mention"]>): boolean {
	for (const [i, node] of nodes.entries()) {
		const at = !node.marks && node.text ? node.text.indexOf(mention.text) : -1;
		if (at < 0 || !mention.text) continue;
		const parts: AdfNode[] = [
			{ type: "text", text: node.text!.slice(0, at) },
			{ type: "mention", attrs: { id: mention.id, text: `@${mention.text}` } },
			{ type: "text", text: node.text!.slice(at + mention.text.length) },
		].filter(part => part.type === "mention" || part.text);
		nodes.splice(i, 1, ...parts);
		return true;
	}
	return false;
}

const textNode = (text: string, marks?: Mark[]): AdfNode => ({ type: "text", text, ...(marks && { marks }) });
const strong = (text: string) => textNode(text, [{ type: "strong" }]);
const plainParagraph = (text: string): AdfNode => ({ type: "paragraph", content: text ? [textNode(text)] : [] });

/** Outside text's lines, trimmed, without the empty ones (ADF takes no empty text node). */
const linesOf = (text: string) =>
	text
		.split("\n")
		.map(line => line.trimEnd())
		.filter(Boolean);

/** A block of outside text as ADF nodes: plain text only, whatever marks it holds. */
function blockNodes(block: JiraBlock): AdfNode[] {
	if (block.kind === "paragraph") {
		const text = block.text.replace(/\s+/g, " ").trim();
		const content = [
			...(block.label ? [strong(text ? `${block.label} ` : block.label)] : []),
			...(text ? [textNode(text, block.code ? [{ type: "code" }] : undefined)] : []),
		];
		return content.length ? [{ type: "paragraph", content }] : [];
	}
	const label = block.label ? [{ type: "paragraph", content: [strong(block.label)] }] : [];
	if (block.kind === "list") {
		const items = block.items.map(item => item.replace(/\s+/g, " ").trim()).filter(Boolean);
		if (!items.length) return [];
		return [
			...label,
			{
				type: "bulletList",
				content: items.map(item => ({ type: "listItem", content: [plainParagraph(item)] })),
			},
		];
	}
	const quoted = linesOf(block.text);
	return quoted.length ? [...label, { type: "blockquote", content: quoted.map(plainParagraph) }] : [];
}

/** The message as an ADF document. */
export function adf(message: JiraMessage): AdfNode {
	let mention = message.mention;
	const content: AdfNode[] = message.lines.map(line => {
		const nodes = inline(line);
		if (mention && mentioned(nodes, mention)) mention = undefined;
		return { type: "paragraph", content: nodes };
	});
	for (const block of message.blocks ?? []) content.push(...blockNodes(block));
	return { type: "doc", version: 1, content };
}
