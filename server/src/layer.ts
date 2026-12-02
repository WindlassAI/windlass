/** Load the selected sandbox layer and its vendor SDK on first use. */

import { config } from "./config.js";
import type { ConcretePlace } from "./contract.js";
import type { SandboxLayer } from "./sandbox/api.js";
import type { RunnerLink } from "./sandbox/runner-layer.js";

let loading: Promise<SandboxLayer> | null = null;

async function load(): Promise<SandboxLayer> {
	if (config.sandbox === "fake") {
		const { createFakeSandboxLayer } = await import("./sandbox-fake.js");
		return createFakeSandboxLayer();
	}
	// Not a literal, so this file type-checks and loads without the real layers being present.
	const specifier = "./sandbox/index.js";
	const module = (await import(specifier)) as {
		createSandboxLayer?: () => SandboxLayer;
		createHostedLayer?: (settings: NonNullable<typeof config.hosted>) => Promise<SandboxLayer>;
	};
	if (config.hosted) {
		if (typeof module.createHostedLayer !== "function")
			throw new Error("server/src/sandbox/index.ts does not export createHostedLayer()");
		return module.createHostedLayer(config.hosted);
	}
	if (typeof module.createSandboxLayer !== "function") {
		throw new Error("server/src/sandbox/index.ts does not export createSandboxLayer()");
	}
	return module.createSandboxLayer();
}

export function getLayer(): Promise<SandboxLayer> {
	if (!loading) {
		loading = load().catch(error => {
			loading = null;
			throw error;
		});
	}
	return loading;
}

/**
 * The layer of a session's place. A machine is addressed by its owner and its id, and its layer is
 * made from those, in the session's link to the machine's runner, on whichever server asks, so no
 * server has to have been told of the machine. Making it calls nothing, and whether the machine is
 * offline or removed does not matter to it: such a session stays readable, and its operations say why
 * they fail (sandbox/runner-layer.ts). It throws only for a link that is not the session's own, which
 * is the caller's mistake.
 */
export async function layerFor(place: ConcretePlace, uid: string, link: RunnerLink | null): Promise<SandboxLayer> {
	if (place === "hosted") return getLayer();
	if (link === null || link.who.uid !== uid || link.who.machineId !== place.machine)
		throw new Error("A machine's layer is its session's: pass the session's link.");
	const { machineLayer } = await import("./sandbox/runner-layer.js");
	return machineLayer(link, await getLayer());
}
