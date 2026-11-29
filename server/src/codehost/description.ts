// Browser-safe: pure text helpers for a pull or merge request's description.

/** The lines Windlass's own text stands between in a description: comments, which the hosts do not show. */
const START = "<!-- windlass-platform:description -->";
const END = "<!-- /windlass-platform:description -->";
const MARKERS = /<!--\s*\/?\s*windlass-platform:description\s*-->/g;

/** Windlass's text as the block it manages: nothing in the text can end the block early or start another. */
export function descriptionBlock(text: string): string {
	return `${START}\n${text.replace(MARKERS, "").trim()}\n${END}`;
}

/**
 * `body` with Windlass's block written again as `text`, and every other word kept: what a person added on the host
 * survives the next push. A description without the block (its markers were removed) gets it at the top.
 */
export function withDescription(body: string, text: string): string {
	const block = descriptionBlock(text);
	const normal = body.replace(/\r\n?/g, "\n");
	const start = normal.indexOf(START);
	const end = normal.indexOf(END, start);
	if (start !== -1 && end !== -1) return normal.slice(0, start) + block + normal.slice(end + END.length);
	const rest = normal.replace(MARKERS, "").trim();
	return rest === "" ? block : `${block}\n\n${rest}`;
}
