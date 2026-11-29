/**
 * The one rule for a comment that asks Windlass for something on a code host: `/windlass`, or a mention of the host's
 * app (`@<slug>`), as its first word, in any case and after any leading whitespace. Browser-safe.
 */

/** What follows the address (empty for the address alone), or null when `body` does not address Windlass. `slug`: the host's app to mention, null where there is none (GitLab). */
export function isAddressed(body: string, slug: string | null): string | null {
	const words = /^(\S+)(?:\s+([\s\S]*))?$/.exec(body.trimStart());
	const address = words?.[1].toLowerCase();
	return address === "/windlass" || (slug !== null && address === "@" + slug.toLowerCase()) ? (words?.[2] ?? "") : null;
}
