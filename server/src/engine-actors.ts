/** The engine's admin list of actors, for operator scripts run in the server's environment (src/export.ts, src/machine-orphans.ts). */
import { ownEngineEndpoint } from "./config.js";
import { actorKey } from "./export/run.js";

type Listed = { actor_id: string; key: string; destroy_ts?: number | null };

/** The keys of every actor of one type the engine has, destroyed ones left out. */
export async function* listActors(name: string): AsyncGenerator<string[]> {
	const endpoint = ownEngineEndpoint();
	const namespace = engineNamespace();
	// A local engine (RIVET_RUN_ENGINE_PORT) asks for no token; the self-hosted one gets RIVET_ADMIN_TOKEN.
	const adminToken = (process.env.RIVET_ADMIN_TOKEN ?? "").trim() || "default";
	let cursor: string | undefined;
	for (;;) {
		const query = new URLSearchParams({ namespace, name, limit: "100", ...(cursor && { cursor }) });
		const response = await fetch(`${endpoint}/actors?${query}`, {
			headers: { authorization: `Bearer ${adminToken}` },
			signal: AbortSignal.timeout(30_000),
		});
		if (!response.ok) throw new Error(`the engine refused to list ${name}: HTTP ${response.status}`);
		const body = (await response.json()) as { actors?: Listed[]; pagination?: { cursor?: string | null } };
		for (const actor of body.actors ?? []) if (!actor.destroy_ts) yield actorKey(actor.key);
		cursor = body.pagination?.cursor ?? undefined;
		if (!cursor || !body.actors?.length) return;
	}
}

export const engineNamespace = () => process.env.RIVET_NAMESPACE || "default";
