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

	it("says what a refused place changes: the agent's default model, another agent, or a named one", () => {
		const base = { place: "hosted" as const, refused: "Claude Code doesn't list Opus on Hosted." };
		expect(placeNote({ ...base, refused: null, fix: null })).toBeNull();
		expect(placeNote({ ...base, fix: { runs: "claude", model: null } })).toBe("runs Claude Code's default model there");
		expect(placeNote({ ...base, fix: { runs: "windlass", agent: null } })).toBe("runs Windlass there instead");
		expect(placeNote({ ...base, fix: { runs: "codex", agent: null, model: null } })).toBe(
			"runs Codex there instead, on its default model",
		);
		expect(placeNote({ ...base, fix: { runs: "windlass", agent: "windlass" } })).toBe("sets the agent to Windlass");
		expect(placeNote({ ...base, fix: null })).toBeNull();
	});
});
