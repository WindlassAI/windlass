// Records saved while a sandbox profile was a choice, read back now.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CODEX_MODE, WINDLASS_MODES, currentProfile, readStored } from "./profiles.js";

// biome-ignore lint/suspicious/noExplicitAny: records of any shape, as they were saved
type Saved = Record<string, any>;

test("a former profile reads as the profile of the same place, wherever a record names it", () => {
	assert.equal(currentProfile("docker-windlass-sandbox"), "docker-hardened");
	assert.equal(currentProfile("e2b"), "e2b-open");
	for (const id of ["docker-hardened", "e2b-open", "daytona"]) assert.equal(currentProfile(id), id);

	// A work item with its plan, its parts' needs, its resolved runs and its saved defaults.
	const item = readStored<Saved>(
		JSON.stringify({
			item: {
				place: { kind: "machine", machineId: "m_1" },
				context: { repository: { profile: "e2b", machineProfile: "docker-windlass-sandbox" }, account: {} },
				featurePlan: { subtasks: [{ key: "a", needs: { profile: "docker-windlass-sandbox", cpus: 2 } }] },
				jobs: [{ task: { resolved: { profile: "e2b", place: "hosted" } }, hostedProfile: "e2b" }],
			},
			meta: { uid: "u" },
		}),
	);
	assert.equal(item.item.context.repository.profile, "e2b-open");
	assert.equal(item.item.context.repository.machineProfile, "docker-hardened");
	assert.deepEqual(item.item.featurePlan.subtasks[0].needs, { profile: "docker-hardened", cpus: 2 });
	assert.equal(item.item.jobs[0].task.resolved.profile, "e2b-open");
	assert.equal(item.item.jobs[0].hostedProfile, "e2b-open");
	// Not a profile: a value under another key is left as it is.
	assert.equal(readStored<{ provider: string }>('{"provider":"e2b"}').provider, "e2b");
});

test("a session saved in a former profile keeps a mode its place still has", () => {
	const windlass = readStored<Saved>(
		JSON.stringify({
			profile: "e2b",
			mode: "auto",
			availableModes: [
				{ id: "ask", name: "Ask", description: "" },
				{ id: "auto", name: "Auto", description: "" },
			],
		}),
	);
	assert.deepEqual([windlass.profile, windlass.mode], ["e2b-open", "full"]);
	assert.deepEqual(windlass.availableModes, WINDLASS_MODES);
	const asking = readStored<Saved>('{"profile":"docker-windlass-sandbox","harness":"windlass","mode":"ask"}');
	assert.deepEqual([asking.profile, asking.mode], ["docker-hardened", "ask"]);

	const codex = readStored<Saved>(
		JSON.stringify({
			profile: "docker-windlass-sandbox",
			harness: "codex",
			mode: "workspace-write",
			availableModes: [],
		}),
	);
	assert.deepEqual([codex.profile, codex.mode, codex.availableModes], ["docker-hardened", CODEX_MODE.id, [CODEX_MODE]]);

	// Claude Code's own "auto" is no former mode, and a session already in the place's profile is not touched.
	const claude = readStored<Saved>('{"profile":"docker-hardened","harness":"claude","mode":"auto"}');
	assert.equal(claude.mode, "auto");
	const current = readStored<Saved>('{"profile":"e2b-open","mode":"full","availableModes":[]}');
	assert.deepEqual(current, { profile: "e2b-open", mode: "full", availableModes: [] });
});
