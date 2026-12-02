// @vitest-environment jsdom
/** The model menu's agent row: how each agent state is drawn, the line under it, and its keys. */
import type { HarnessId } from "@contract";
import type { KeyboardEvent } from "react";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { agentLine, agentModelMenu, type AgentChoice, type AgentModelMenuOptions } from "./AgentModelMenu";
import type { MenuGroup } from "./ui/Menu";

const agents: AgentChoice[] = [
	{ id: "windlass", state: "auto-pick" },
	{ id: "claude", state: "available" },
	{ id: "codex", state: "refused", reason: "Nothing pays for it." },
];
const groups: MenuGroup[] = [
	{
		id: "vendor:anthropic",
		items: [
			{ id: "claude-sonnet", label: "Sonnet", onSelect: () => {} },
			{ id: "gone", label: "Gone", disabled: true },
		],
	},
];
const key = (name: string) => ({ key: name }) as KeyboardEvent<HTMLElement>;

function spec(over: Partial<AgentModelMenuOptions> = {}) {
	const options: AgentModelMenuOptions = {
		agents,
		auto: true,
		onAgent: vi.fn(),
		groups,
		focus: null,
		onFocus: vi.fn(),
		rowId: "row",
		...over,
	};
	return { options, spec: agentModelMenu(options) };
}

const header = (over: Partial<AgentModelMenuOptions> = {}) => {
	const host = document.createElement("div");
	host.innerHTML = renderToStaticMarkup(createElement(Fragment, null, spec(over).spec.header));
	const button = (id: HarnessId | "auto") => host.querySelector<HTMLButtonElement>(`[data-agent="${id}"]`)!;
	return { host, button };
};

describe("agentLine", () => {
	it("names Auto's pick, the chosen agent, or the running one", () => {
		expect(agentLine({ agents, auto: true })).toBe("Automatic · picks Windlass");
		expect(agentLine({ agents: [{ id: "claude", state: "chosen" }], auto: false })).toBe("Claude Code");
		expect(agentLine({ agents, auto: true, locked: "codex" })).toBe("Codex");
	});
});

describe("agentModelMenu", () => {
	it("draws Auto pressed, its pick dashed and a refused agent disabled with why", () => {
		const { host, button } = header();
		expect(button("auto").getAttribute("aria-pressed")).toBe("true");
		expect(button("windlass").className).toContain("agent-switch-pick");
		expect(button("windlass").getAttribute("aria-pressed")).toBe("false");
		expect(button("claude").getAttribute("aria-disabled")).toBeNull();
		expect(button("codex").getAttribute("aria-disabled")).toBe("true");
		expect(host.querySelector(".picker-agent-line")?.textContent).toBe("Automatic · picks Windlass");
	});

	it("marks an agent that also changes the model or place, keeps it open to take, and says what", () => {
		const onAgent = vi.fn();
		const moving: AgentChoice[] = [
			{ id: "windlass", state: "auto-pick" },
			{ id: "claude", state: "available", note: "switches to its default model" },
		];
		const { button } = header({ agents: moving, onAgent });
		expect(button("claude").className).toContain("agent-switch-moves");
		expect(button("claude").getAttribute("aria-description")).toBe("switches to its default model");
		expect(button("claude").getAttribute("aria-disabled")).toBeNull();
		expect(button("windlass").className).not.toContain("agent-switch-moves");
	});

	it("presses a chosen agent and not Auto", () => {
		const { button } = header({ auto: false, agents: [{ id: "claude", state: "chosen" }] });
		expect(button("auto").getAttribute("aria-pressed")).toBe("false");
		expect(button("claude").getAttribute("aria-pressed")).toBe("true");
	});

	it("shows only a running session's agent pressed, and the rest disabled", () => {
		const { button } = header({ locked: "claude" });
		expect(button("claude").getAttribute("aria-pressed")).toBe("true");
		expect(button("claude").getAttribute("aria-disabled")).toBeNull();
		for (const id of ["auto", "windlass", "codex"] as const) {
			expect(button(id).getAttribute("aria-pressed")).toBe("false");
			expect(button(id).getAttribute("aria-disabled")).toBe("true");
		}
	});

	it("owns the row and gives every enabled row the ←→ keys", () => {
		const { spec: menu } = spec();
		expect(menu.owns).toBe("row");
		const [enabled, disabled] = menu.groups[0]!.items;
		expect(enabled!.keyHint).toBe("agent");
		expect(enabled!.onKey).toBeTypeOf("function");
		expect(disabled!.onKey).toBeUndefined();
	});

	it("moves over the logos from the pressed one, wrapping", () => {
		const { options, spec: menu } = spec();
		const row = menu.groups[0]!.items[0]!;
		expect(row.onKey!(key("ArrowRight"))).toBe(true);
		expect(options.onFocus).toHaveBeenLastCalledWith(1);
		expect(row.onKey!(key("ArrowLeft"))).toBe(true);
		expect(options.onFocus).toHaveBeenLastCalledWith(3);
	});

	it("names the reached logo as the active descendant, and ↵ takes it", () => {
		const { options, spec: menu } = spec({ focus: 2 });
		const row = menu.groups[0]!.items[0]!;
		expect(row.activeDescendant).toBe("row-claude");
		expect(row.onKey!(key("Enter"))).toBe(true);
		expect(options.onAgent).toHaveBeenCalledWith("claude");
		expect(options.onFocus).toHaveBeenLastCalledWith(null);
	});

	it("takes Auto as null, and not a refused agent", () => {
		const auto = spec({ focus: 0, auto: false, agents: [{ id: "claude", state: "chosen" }] });
		auto.spec.groups[0]!.items[0]!.onKey!(key("Enter"));
		expect(auto.options.onAgent).toHaveBeenCalledWith(null);
		const refused = spec({ focus: 3 });
		refused.spec.groups[0]!.items[0]!.onKey!(key("Enter"));
		expect(refused.options.onAgent).not.toHaveBeenCalled();
	});

	it("leaves ←→ to the text cursor in a filter field that holds text, and takes them once it is empty", () => {
		const { options, spec: menu } = spec();
		const row = menu.groups[0]!.items[0]!;
		const input = document.createElement("input");
		input.value = "son";
		const inField = (name: string) => ({ key: name, target: input }) as unknown as KeyboardEvent<HTMLElement>;
		expect(row.onKey!(inField("ArrowLeft"))).toBe(false);
		expect(row.onKey!(inField("ArrowRight"))).toBe(false);
		expect(options.onFocus).not.toHaveBeenCalledWith(expect.any(Number));
		input.value = "";
		expect(row.onKey!(inField("ArrowRight"))).toBe(true);
		expect(options.onFocus).toHaveBeenLastCalledWith(1);
	});

	it("gives ↑↓ back to the rows", () => {
		const { options, spec: menu } = spec({ focus: 1 });
		expect(menu.groups[0]!.items[0]!.onKey!(key("ArrowDown"))).toBe(false);
		expect(options.onFocus).toHaveBeenLastCalledWith(null);
	});
});
