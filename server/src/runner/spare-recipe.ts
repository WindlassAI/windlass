import type { SandboxProfileId } from "../contract.js";
import { count, is, object, optional, text, type Of } from "./check.js";

/** Whether a sandbox of this profile is one a machine makes, so that a spare can stand in for it. */
export function spareProfile(profile: SandboxProfileId) {
	return profile === "docker-hardened";
}

// A spare recipe carries only the repository and its setup. Connected repositories also
// have an independently observed GitHub head. URLs with embedded credentials are ineligible.
const spareUrl = is<string>(v => {
	if (typeof v !== "string" || v.length > 2048) return false;
	try {
		const u = new URL(v);
		return (
			["http:", "https:"].includes(u.protocol) &&
			!u.username &&
			!u.password &&
			!u.search &&
			!u.hash &&
			/^\/[a-zA-Z0-9._~/-]+$/.test(u.pathname) &&
			u.href === v
		);
	} catch {
		return false;
	}
});
export const spareRecipe = object({
	url: spareUrl,
	connected: optional(
		object({
			repo: is<string>(v => typeof v === "string" && /^[1-9]\d{0,19}$/.test(v)),
			branch: text(250),
			commit: is<string>(v => typeof v === "string" && /^[0-9a-f]{40}$/.test(v)),
			command: is<string>(v => typeof v === "string" && v.length <= 65536),
			timeoutMs: is<number>(v => count(v) && v <= 24 * 60 * 60_000),
			generation: is<string>(v => typeof v === "string" && /^[0-9a-f]{64}$/.test(v)),
		}),
	),
});
export type SpareRecipe = Of<typeof spareRecipe>;

// The command is already part of the verified recipe. Only its actual execution times cross back.
export const spareSetup = object({ startedAt: count, durationMs: count });
export type SpareSetup = Of<typeof spareSetup>;
