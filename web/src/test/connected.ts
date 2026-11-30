import type { MockClient } from "../api/mock";

/**
 * Signs the mock's accounts in to ChatGPT, which pays for Windlass on Hosted. With nothing connected, a new session
 * or item starts on a machine's signed-in agent instead (`connectedDefault`). The mock's own filing reads the same
 * sign-in, so what a screen shows and what the mock files agree.
 */
export function withChatgpt(client: MockClient): MockClient {
	const user = client.user.bind(client);
	client.user = who => {
		client.mockChatgpt(who);
		return user(who);
	};
	return client;
}
