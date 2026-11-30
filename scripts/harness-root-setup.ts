/**
 * Prints what a harness's image needs, as root, on one profile (harnesses.ts `rootSetup`), as one line for a build
 * argument: sandbox/daytona/Dockerfile `ROOT_SETUP` for a harness snapshot (docs/operating.md, "Daytona").
 *
 *   cd server && npx tsx ../scripts/harness-root-setup.ts claude daytona
 *
 * Prints nothing where the image as built is right, and fails for a harness or profile the record does not decide.
 */
import { machineHarness } from "../server/src/sandbox/harnesses.js";
import type { SandboxProfileId } from "../server/src/contract.js";

const [id, profile] = process.argv.slice(2);
const harness = machineHarness(id);
if (!harness || !profile) {
	console.error("usage: harness-root-setup.ts <claude|codex|opencode> <profile>");
	process.exit(2);
}
const setup = harness.rootSetup?.[profile as SandboxProfileId];
if (harness.rootSetup && setup === undefined) {
	console.error(`${harness.name}'s record decides nothing for ${profile} (harnesses.ts rootSetup).`);
	process.exit(1);
}
if (setup?.some(arg => !/^[A-Za-z0-9_./=-]+$/.test(arg))) throw new Error("rootSetup arguments must need no quoting");
console.log((setup ?? []).join(" "));
