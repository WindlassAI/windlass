// A ChatGPT sign-in kept on the machine (OpenCode's, Codex's): its relay is the only process that refreshes it.
const { Stopping } = require("./server.cjs");

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const TOKEN_URL = "https://auth.openai.com/oauth/token";

function claims(token) {
	try {
		return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
	} catch {
		return {};
	}
}
function accountId(token) {
	const c = claims(token);
	return c.chatgpt_account_id || c["https://api.openai.com/auth"]?.chatgpt_account_id || c.organizations?.[0]?.id;
}

/**
 * The current record ({access, refresh, expires, accountId?}), refreshed at auth.openai.com when it is about to
 * expire. One refresh at a time: the token endpoint spends the old refresh token. `load` reads the record as it is
 * now (undefined when there is none), `save` keeps a rotated one, `remember` is told every record read.
 */
function chatgptRefresher({ load, save, exchange = fetch, remember = () => {} }) {
	let refresh,
		stopping = false;
	const fresh = record => record.expires > Date.now() + 30000;
	return {
		async credential() {
			const record = await load();
			if (!record) return;
			remember(record);
			if (fresh(record)) return record;
			// A stopping relay starts no refresh it might not live to save. The relay answers 503, or 401 after a logout.
			if (stopping && !refresh) throw new Stopping();
			// Re-read inside the single flight: a concurrent request may have already rotated.
			return (refresh ??= (async () => {
				const latest = await load();
				if (!latest) return;
				if (fresh(latest)) return latest;
				const res = await exchange(TOKEN_URL, {
					method: "POST",
					redirect: "error",
					signal: AbortSignal.timeout(20000),
					body: new URLSearchParams({
						grant_type: "refresh_token",
						client_id: CLIENT_ID,
						refresh_token: latest.refresh,
					}),
				});
				if (!res.ok) return;
				const tokens = await res.json();
				if (
					typeof tokens.access_token !== "string" ||
					!tokens.access_token ||
					(tokens.refresh_token !== undefined && (typeof tokens.refresh_token !== "string" || !tokens.refresh_token)) ||
					!Number.isFinite(tokens.expires_in) ||
					tokens.expires_in <= 0
				)
					return;
				const id = accountId(tokens.id_token) || accountId(tokens.access_token);
				// The token endpoint may keep the refresh token unchanged and omit it from the reply.
				const next = {
					...latest,
					access: tokens.access_token,
					refresh: tokens.refresh_token ?? latest.refresh,
					accountId: id || latest.accountId,
					expires: Date.now() + 1000 * tokens.expires_in,
				};
				await save(next);
				remember(next);
				return next;
			})().finally(() => {
				refresh = undefined;
			}));
		},
		/** Starts no further refresh and settles once an in-flight refresh has been saved or abandoned. */
		async drain() {
			stopping = true;
			await refresh?.catch(() => {});
		},
	};
}

module.exports = { chatgptRefresher, claims, accountId };
