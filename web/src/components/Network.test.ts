import { NETWORK_PRESETS, type NetworkProposal, type RepositoryNetwork, repositoryNetworkChoices } from "@contract";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NetworkSetting, ProposalItem, WideHostNote, reachSentence } from "./Network";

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
): RepositoryNetwork => ({
	setting,
	choices: hosted ? repositoryNetworkChoices(hosted.mode) : [],
	reach,
	entries: ["registry.example.com"],
	hosts: ["registry.example.com"],
	updatedAt: null,
	requests: [],
	presets: [],
	hosted,
	limit: 40,
});
const control = (read: RepositoryNetwork) =>
	renderToStaticMarkup(createElement(NetworkSetting, { network: read, busy: false, onChange: () => {} }));

it("offers the repository's network setting as one control, with what its sandboxes reach under it", () => {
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
	expect(html).toContain("--egress");
	expect(html).toContain("never more");
});

it("says plainly what stops working when the repository is set to no network", () => {
	const html = control(
		network("none", { mode: "none", base: ["api.openai.com", "github.com"], hosts: ["api.openai.com", "github.com"] }),
	);
	expect(html).toContain("No network");
	expect(html).toContain("Dependency installs, package registries and every host in the list below fail");
	expect(html).toContain("cannot be allowed");
	expect(html).toContain("reach: api.openai.com, github.com.");
});

it("has nothing to choose where the deployment gives no network, and says so", () => {
	const html = control(
		network(
			null,
			{ mode: "none", base: ["api.openai.com"], hosts: ["api.openai.com"] },
			{ mode: "none", hosts: ["api.openai.com"] },
		),
	);
	expect(html).toContain("nothing to narrow");
	expect(html).not.toContain("As the deployment");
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
