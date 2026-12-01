import { NETWORK_PRESETS, type NetworkProposal, type RepositoryNetwork, repositoryNetworkChoices } from "@contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NetworkSetting, ProposalItem, WideHostNote, pushedWords, reachSentence } from "./Network";

const preset = (id: string) => NETWORK_PRESETS.find(item => item.id === id);
const render = (proposal: NetworkProposal) =>
	renderToStaticMarkup(
		createElement(ProposalItem, { proposal, preset: preset(proposal.entry), busy: null, onAllow: () => {} }),
	);

it("shows a preset proposal's own words beside its hosts, where it is allowed", () => {
	const html = render({
		entry: "@prisma",
		hosts: ["binaries.prisma.sh"],
		sources: ["package.json dependencies.@prisma/client"],
	});
	expect(html).toContain("The engines Prisma downloads when it is installed");
	expect(html).toContain("binaries.prisma.sh");
});

it("warns on the Google Cloud Storage proposal that it reaches every public bucket", () => {
	const html = render({
		entry: "@gcs",
		hosts: ["storage.googleapis.com"],
		sources: ["package.json devDependencies.@playwright/test (Playwright's Chromium redirects there)"],
	});
	expect(html).toContain("every public Google Cloud Storage bucket");
	expect(html).toContain("tone-warn");
	expect(
		render({ entry: "storage.googleapis.com", hosts: ["storage.googleapis.com"], sources: [".npmrc line 1"] }),
	).toContain("tone-warn");
});

it("says nothing more for a host that serves only itself", () => {
	expect(renderToStaticMarkup(createElement(WideHostNote, { hosts: ["registry.example.com"] }))).toBe("");
	expect(
		render({ entry: "npm.pkg.github.com", hosts: ["npm.pkg.github.com"], sources: [".npmrc line 1"] }),
	).not.toContain("tone-warn");
});

const network = (
	setting: RepositoryNetwork["setting"],
	reach: RepositoryNetwork["reach"],
	hosted: RepositoryNetwork["hosted"] = {
		mode: "restricted",
		hosts: ["api.openai.com", "github.com", "registry.npmjs.org"],
	},
	choicesNote?: string,
): RepositoryNetwork => ({
	setting,
	choices: hosted && !choicesNote ? repositoryNetworkChoices(hosted.mode) : [],
	...(choicesNote && { choicesNote }),
	reach,
	entries: ["registry.example.com"],
	hosts: ["registry.example.com"],
	updatedAt: null,
	requests: [],
	presets: [],
	hosted,
	limit: 40,
});
const control = (read: RepositoryNetwork, setup = false) =>
	renderToStaticMarkup(createElement(NetworkSetting, { network: read, busy: false, setup, onChange: () => {} }));
const closedReach = {
	mode: "none" as const,
	base: ["api.openai.com", "github.com"],
	hosts: ["api.openai.com", "github.com"],
};

it("offers the repository's network setting as one control, for the agents you start, with what they reach in one statement", () => {
	const html = control(
		network(null, {
			mode: "restricted",
			base: ["api.openai.com", "github.com", "registry.npmjs.org"],
			hosts: ["api.openai.com", "github.com", "registry.example.com", "registry.npmjs.org"],
		}),
	);
	expect(html).toContain("As the deployment");
	expect(html).toContain(
		"This repository&#x27;s hosted sandboxes reach: api.openai.com, github.com, registry.example.com, registry.npmjs.org.",
	);
	expect(html).toContain("For the agents you start on this repository, not other people&#x27;s.");
	expect(html).toContain("--egress");
	expect(html).toContain("never widen");
});

it("calls the narrowest setting what it is, keeps its note to the option's own line, and links to what it does not stop", () => {
	const html = control(network("none", closedReach));
	expect(html).toContain("GitHub and the model only");
	expect(html).not.toContain("No network");
	expect(html).toContain("Stops registries and every other host. GitHub and the model API stay reachable.");
	expect(html).toContain('href="/docs/settings#network"');
	expect(html).not.toContain("Not a seal");
	expect(html).toContain("reach: api.openai.com, github.com.");
});

it("warns at the control when a setup command would be cut off, and not otherwise", () => {
	expect(control(network("none", closedReach), true)).toContain("This repository has a setup command");
	expect(control(network("none", closedReach))).not.toContain("setup command");
	expect(control(network(null, closedReach), true)).not.toContain("setup command");
});

it("has nothing to choose where the setting would do nothing, and says why", () => {
	const none = control(
		network(
			null,
			{ mode: "none", base: ["api.openai.com"], hosts: ["api.openai.com"] },
			{ mode: "none", hosts: ["api.openai.com"] },
			"This deployment gives hosted sandboxes no network but the model API, so there is nothing to narrow.",
		),
	);
	expect(none).toContain("nothing to narrow");
	expect(none).not.toContain("As the deployment");
	const unnamed = control(
		network(
			null,
			{ mode: "open", base: [], hosts: [] },
			{ mode: "open", hosts: [] },
			"This deployment's git host is not an https address with a DNS name (WLP_GITHUB_URL).",
		),
	);
	expect(unnamed).toContain("WLP_GITHUB_URL");
	expect(unnamed).not.toContain("As the deployment");
});

it("names the narrowed reach under an open deployment", () => {
	const read = network(
		"listed",
		{
			mode: "restricted",
			base: ["api.openai.com", "github.com"],
			hosts: ["api.openai.com", "github.com", "registry.example.com"],
		},
		{ mode: "open", hosts: [] },
	);
	expect(read.choices).toEqual(["restricted", "listed", "none"]);
	expect(reachSentence(read)).toBe(
		"This repository's hosted sandboxes reach: api.openai.com, github.com, registry.example.com.",
	);
	expect(control(read)).toContain("Only this list");
});

it("says what a save did to the agents' sandboxes, each kind as what it is, and makes one that could not be changed visible", () => {
	expect(pushedWords(undefined)).toEqual({ tone: "good", text: "Saved." });
	expect(pushedWords({ now: 2, later: 1, next: 0, failed: 0, pending: 0 })).toEqual({
		tone: "good",
		text: "Saved. 2 running sandboxes of your agents have it now; 1 paused sandbox gets it when it starts again.",
	});
	expect(pushedWords({ now: 0, later: 0, next: 1, failed: 0, pending: 0 }).text).toBe(
		"Saved. 1 running sandbox gets it the next time the agent uses it.",
	);
	expect(pushedWords({ now: 0, later: 0, next: 0, failed: 0, pending: 0 }).text).toContain(
		"each gets it at its next turn",
	);
	expect(pushedWords({ now: 1, later: 0, next: 0, failed: 1, pending: 0 })).toEqual({
		tone: "bad",
		text: "Saved, but 1 running sandbox could not be changed now. It is tried again shortly, and gets it the next time the agent uses it at the latest. 1 running sandbox of your agents has it now.",
	});
	expect(pushedWords({ now: 0, later: 0, next: 0, failed: 2, pending: 0 }).text).toContain(
		"2 running sandboxes could not be changed now. They are tried again shortly, and get it",
	);
	expect(pushedWords({ now: 0, later: 0, next: 0, failed: 0, pending: 1 }).text).toContain("has not answered yet");
});

it("shows what saving the setting said right under the control that was changed", () => {
	const html = renderToStaticMarkup(
		createElement(NetworkSetting, {
			network: network("none", closedReach),
			busy: false,
			said: { tone: "good", text: "Saved. 1 running sandbox of your agents has it now." },
			onChange: () => {},
		}),
	);
	expect(html.indexOf("Saved. 1 running sandbox")).toBeGreaterThan(html.indexOf('data-picker="repo-network-setting"'));
	expect(html.indexOf("Saved. 1 running sandbox")).toBeLessThan(html.indexOf("Stops registries and every other host"));
});

it("keeps the runner's flag whole, and drops the old 'too' from the setup warning", () => {
	const html = control(network("none", closedReach), true);
	expect(html).toContain('<code class="repo-network-flag">--egress</code>');
	expect(html).toContain("it reaches only the hosts above, so an install");
});
