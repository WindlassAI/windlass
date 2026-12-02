import { describe, expect, it } from "vitest";
import { agentNote, placeNote } from "./choices";

const box = [{ machineId: "m_nas", name: "nas" }] as never;

describe("what taking an option also changes", () => {
	it("says an agent refused for the model switches to its default, or moves where it runs", () => {
		const base = {
			agent: "claude" as const,
			refused: "Claude Code can't run GPT-6 Sol.",
			onDefault: false,
			elsewhere: null,
		};
		expect(agentNote({ ...base, refused: null }, box)).toBeNull();
		expect(agentNote({ ...base, onDefault: true }, box)).toBe("switches to its default model");
		expect(agentNote({ ...base, elsewhere: { place: { machine: "m_nas" }, onDefault: false } }, box)).toBe(
			"moves to nas",
		);
		expect(agentNote({ ...base, elsewhere: { place: "hosted", onDefault: true } }, box)).toBe(
			"moves to Hosted, on its default model",
		);
		expect(agentNote(base, box)).toBeNull();
	});

	it("says what a refused place changes: the default model, or another agent", () => {
		const base = { place: "hosted" as const, refused: "Claude Code doesn't list Opus on Hosted." };
		expect(placeNote({ ...base, refused: null, fix: null })).toBeNull();
		expect(placeNote({ ...base, fix: { model: null } })).toBe("runs the agent's default model there");
		expect(placeNote({ ...base, fix: { agent: null, runs: "windlass" } })).toBe("runs Windlass there instead");
		expect(placeNote({ ...base, fix: { agent: null, runs: "codex", model: null } })).toBe(
			"runs Codex there instead, on its default model",
		);
		expect(placeNote({ ...base, fix: null })).toBeNull();
	});
});
