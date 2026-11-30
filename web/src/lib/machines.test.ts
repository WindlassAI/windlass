/** A machine whose runner reported a container's id for its host name is called by what it is. */
import { describe, expect, it } from "vitest";
import { profilesFor } from "../../../server/src/sandbox/profiles.js";
import { hostedSessionNetwork, isMachineIdName, machineHostNote, machineLabel, workspaceNetwork } from "./machines";

describe("machineLabel", () => {
	it("keeps a name a person gave the host", () => {
		expect(machineLabel({ name: "nas", os: "Linux", arch: "arm64" })).toBe("nas");
		expect(machineLabel({ name: "  build-box ", os: "Linux", arch: "x64" })).toBe("build-box");
		expect(machineHostNote({ name: "nas", os: "Linux", arch: "arm64" })).toBeNull();
	});

	it("calls a container's id by the OS and architecture, with the start of the id", () => {
		const machine = { name: "f892b469d6c5", os: "Linux", arch: "arm64" };
		expect(machineLabel(machine)).toBe("Linux arm64 machine (f892b4)");
		expect(machineHostNote(machine)).toBe("f892b469d6c5");
		expect(machineLabel({ name: "a".repeat(64), os: "Linux", arch: "x64" })).toBe("Linux x64 machine (aaaaaa)");
	});

	it("says something for a machine that reported no name", () => {
		expect(machineLabel({ name: "", os: "Linux", arch: "x64" })).toBe("Linux x64 machine");
		expect(machineLabel({ name: "", os: "", arch: "" })).toBe("Machine");
		expect(machineHostNote({ name: "", os: "Linux", arch: "x64" })).toBeNull();
	});

	it("does not take a word of hex letters, or a short one, for an id", () => {
		expect(isMachineIdName("deadbeef")).toBe(false);
		expect(isMachineIdName("cafe-box")).toBe(false);
		expect(isMachineIdName("F892B469D6C5")).toBe(true);
	});
});

describe("machineLabel's OS words", () => {
	it("names the OS as people do, whatever case the runner reported it in", () => {
		expect(machineLabel({ name: "d5eb81162177", os: "linux", arch: "arm64" })).toBe("Linux arm64 machine (d5eb81)");
		expect(machineLabel({ name: "d5eb81162177", os: "darwin", arch: "arm64" })).toBe("macOS arm64 machine (d5eb81)");
		expect(machineLabel({ name: "d5eb81162177", os: "FreeBSD", arch: "x64" })).toBe("FreeBSD x64 machine (d5eb81)");
	});
});

it("describes the actual workspace egress for commands outside the command sandbox", () => {
	expect(workspaceNetwork("open")).toContain("local network");
	expect(workspaceNetwork("restricted")).toContain("through the web proxy");
	expect(workspaceNetwork("none")).toContain("no direct outbound network access");
	expect(workspaceNetwork()).toContain("workspace’s network policy");
});

it("describes a hosted sandbox's network in the deployment's words, and nothing new where it has no mode", () => {
	expect(workspaceNetwork("restricted", true)).toBe(
		"The workspace can reach only the model API, GitHub and the hosts this deployment allows.",
	);
	expect(workspaceNetwork("none", true)).toBe("The workspace can reach only the model API.");
	expect(workspaceNetwork(undefined, true)).toBe(workspaceNetwork());
});

it("follows a repository's narrower setting in a hosted session's facts and setup note", () => {
	const profile = profilesFor("e2b", { windlassSandbox: false, openProfile: true, network: "restricted" }).find(
		one => one.id === "e2b-open",
	)!;
	const listed = hostedSessionNetwork(profile, "restricted", "listed");
	expect(listed.egress).toBe("restricted");
	expect(listed.profile.commandNetworkText).toBe(
		"commands can reach only the model API, GitHub and the hosts this repository allows",
	);
	const none = hostedSessionNetwork(profile, "restricted", "none");
	expect(none.egress).toBe("none");
	expect(none.profile.commandNetwork).toBe(true);
	expect(none.profile.commandNetworkText).toContain("only GitHub and the model API");
	expect(workspaceNetwork(none.egress, true, undefined, "none")).toContain("installs from package registries fail");
	expect(workspaceNetwork(none.egress, true, undefined, "none")).toContain("set to GitHub and the model only");
	expect(workspaceNetwork("restricted", true, undefined, "listed")).toBe(
		"The workspace can reach only the model API, GitHub and the hosts this repository allows.",
	);
	// Unset, or a setting that would not narrow, leaves the deployment's words and profile as they were.
	expect(hostedSessionNetwork(profile, "restricted", undefined).profile).toBe(profile);
	expect(hostedSessionNetwork(profile, "restricted", "restricted").profile).toBe(profile);
	expect(hostedSessionNetwork(profile, "none", "listed")).toEqual({
		egress: "none",
		profile,
		network: "The model API only, by the deployment",
	});
	// The network on a line of its own: the repository's setting by its name, else the deployment's.
	expect(listed.network).toBe("Only this list, your setting for this repository");
	expect(none.network).toBe("GitHub and the model only, your setting for this repository");
	expect(hostedSessionNetwork(profile, "restricted", undefined).network).toBe("Restricted by the deployment");
	expect(hostedSessionNetwork(profile, undefined, undefined).egress).toBeUndefined();
	// An open deployment narrowed by its repository.
	const open = profilesFor("e2b", { windlassSandbox: false, openProfile: true }).find(one => one.id === "e2b-open")!;
	expect(hostedSessionNetwork(open, undefined, "restricted").egress).toBe("restricted");
	expect(hostedSessionNetwork(open, undefined, "restricted").profile.commandNetworkText).toContain(
		"default package registries",
	);
});
