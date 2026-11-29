import type { MockClient } from "../api/mock";

/**
 * Signs the mock's accounts in to ChatGPT, which pays for Windlass on Hosted. With nothing connected, a new session
 * or item starts on a machine's signed-in agent instead (`connectedDefault`).
 */
export function withChatgpt(client: MockClient): MockClient {
	const user = client.user.bind(client);
	client.user = who => ({
		...user(who),
		chatgpt: async () => ({ connected: true, email: who.profile.email, accessExpiresAt: null }),
	});
	return client;
}
