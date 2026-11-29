/**
 * What Windlass replies to a person in Slack outside an item's thread posts: who asked, for the shared refusals
 * (sources/wording.ts), and the replies only Slack has (usage, a channel not connected, the app not in the channel).
 * Replies are mrkdwn: links are labelled and times use Slack's date token, so each person reads their own time.
 */

import { config } from "../config.js";
import { sourceCaps } from "../sources/registry.js";
import type { Asker } from "../sources/wording.js";

const settings = () => `<${config.origins[0]}/settings|Windlass Settings>`;

/**
 * The Slack member `userId` as a refusal addresses them. `repository`: the channel's, named in the refusal; `linkUrl`: the
 * private link that links their Slack account.
 */
export function slackAsker(userId: string, repository?: { owner: string; name: string }, linkUrl?: string): Asker {
	return {
		who: `<@${userId}>`,
		source: sourceCaps("slack").displayName,
		ask: "file it",
		again: "send it again",
		link: linkUrl ? `open <${linkUrl}|this link> to link it` : sourceCaps("slack").link,
		...(repository && { repo: `${repository.owner}/${repository.name} on GitHub` }),
		settings: settings(),
		resetAt: at => `after <!date^${Math.floor(at / 1000)}^{time} {date_short_pretty}|00:00 UTC>`,
	};
}

/** Asking for help, or for nothing. */
export const asksHelp = (text: string) => /^(?:help|\?)?$/i.test(text.trim());

export const slackReplies = {
	usage:
		"Say what to build, for example `/windlass Add a dark mode toggle to Settings`, or mention Windlass with the same words. " +
		"Windlass posts a plan in the thread for you to approve before it starts; start with `quick` to skip the plan.",
	unpaired: () =>
		`This channel isn't connected to a repository, so nothing was filed. The person who added Windlass to Slack can connect it in ${settings()}.`,
	changed: "This channel's Windlass connection changed while your request waited, so nothing was filed. Send it again.",
	notJoined: (bot: string) =>
		`<@${bot}> isn't in this channel, so nothing was filed. Invite it to the channel, then send it again.`,
	notFiled: () => `Windlass couldn't file this. Try again in a minute, or file it in <${config.origins[0]}|Windlass>.`,
	notDone: (url: string) =>
		`Windlass couldn't do that just now. Try again in a minute, or open the item in <${url}|Windlass>.`,
	deleted: "This work item was deleted.",
};
