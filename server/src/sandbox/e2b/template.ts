/**
 * The E2B template sessions' sandboxes are made from: the Docker image's own Dockerfile
 * (sandbox/Dockerfile), handed to E2B's template builder, so a microVM has what a container has: the
 * user `agent`, /workspace, Windlass's data directory, `wlp-run`, git, bubblewrap, the Windlass binary,
 * and, in the shots variant, `wlp-shot` with Playwright and Chrome headless shell. E2B's builder reads FROM, RUN, COPY
 * (with --chmod), WORKDIR, USER, ENV, ARG and CMD, and passes over LABEL (https://docs.e2b.dev/template/base-image.md, "Parsing existing Dockerfiles"; the
 * SDK's `fromDockerfile`). The last USER and WORKDIR become the sandbox's defaults: `agent`, /workspace.
 *
 * Three things differ from the container, and the provider makes up for each:
 *
 *   ENV      A template's environment is only set while it is built
 *            (https://docs.e2b.dev/template/defining-template.md, "Environment variables"), so LANG and
 *            NO_COLOR are given to every sandbox when it is created (e2b/sandboxes.ts, `SANDBOX_ENVS`).
 *            HOME is the user's own.
 *   CMD      `sleep infinity` keeps a container alive. A microVM needs nothing to stay up, and E2B
 *            would run a CMD as the template's start command while building, so the line is left out
 *            of what the builder is given.
 *   the size E2B sets CPUs and memory when the template is built, not when a sandbox is made
 *            (https://docs.e2b.dev/template/build.md): `cpuCount`, `memoryMB` below.
 *
 * E2B's builder also provisions a base system of its own before these steps (systemd, an OpenSSH server that lets
 * root in, rpcbind, and the accounts `root` and `user` with empty passwords), so one last step, as root, takes that
 * away again (guest-hardening.ts). The provider runs the same script at every create and resume as well, for
 * templates built before it and as a second line.
 *
 * E2B's microVMs are x86_64, so the context must hold the x86_64 Windlass (sandbox/e2b/build.sh sees to
 * it). Nothing here talks to E2B but `buildSandboxTemplate`.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Template, type TemplateClass, defaultBuildLogger } from "e2b";
import { DEFAULT_CPU_COUNT, DEFAULT_MEMORY_MB, DEFAULT_TEMPLATE } from "./config.js";
import { GUEST_HARDENING_SCRIPT } from "./guest-hardening.js";
import type { AcpProfile } from "../harnesses.js";

/**
 * The last step of every template: E2B's SSH server and empty passwords taken away, as root, after its provisioning.
 * On one line, as base64, so that the builder's RUN needs no quoting of a script of many lines.
 */
const HARDENING_STEP = `echo ${Buffer.from(GUEST_HARDENING_SCRIPT).toString("base64")} | base64 -d | sh`;

/** The Dockerfile as E2B's builder gets it: without the line that only a container needs. */
export function templateDockerfile(dockerfile: string, shots = false): string {
	// The SDK accepts a single stage. Inline the inherited stage for its shots template.
	const [base, browser] = dockerfile.split(/^FROM base AS shots$/m);
	if (!browser) throw new Error("Missing sandbox Dockerfile shots stage");
	return (base.replace(/^FROM (\S+) AS base$/m, "FROM $1") + (shots ? browser : ""))
		.split("\n")
		.filter(line => !/^CMD\b/.test(line.trim()))
		.join("\n");
}

/**
 * The template, from a build context: a directory that holds `Dockerfile`, `wlp-run` and the Windlass
 * binary as `windlass`, which is what sandbox/build.sh makes for `docker build` too.
 */
export function sandboxTemplate(
	context: string,
	shots = false,
	image?: string,
	harness?: Pick<AcpProfile, "rootSetup">,
): TemplateClass {
	if (image) {
		// What the harness's image needs on E2B's Open profile (harnesses.ts `rootSetup`: Claude Code's Open policy).
		const setup = harness?.rootSetup?.["e2b-open"] ?? [];
		const base = Template().fromImage(image).runCmd(HARDENING_STEP, { user: "root" });
		return (setup.length ? base.runCmd(setup.join(" "), { user: "root" }) : base)
			.setUser("agent")
			.setWorkdir("/workspace");
	}
	return Template({ fileContextPath: context })
		.fromDockerfile(templateDockerfile(readFileSync(join(context, "Dockerfile"), "utf8"), shots))
		.runCmd(HARDENING_STEP, { user: "root" });
}

/** What E2B would be asked to build, as a Dockerfile again: for looking at it without an account. */
export function describeTemplate(
	context: string,
	shots = false,
	image?: string,
	harness?: Pick<AcpProfile, "rootSetup">,
): string {
	return Template.toDockerfile(sandboxTemplate(context, shots, image, harness));
}

export interface BuildTemplateOptions {
	apiKey: string;
	/** Default `windlass-platform-sandbox`: what WLP_E2B_TEMPLATE names. */
	name?: string;
	shots?: boolean;
	image?: string;
	/** The harness the image is of: its `rootSetup` for `e2b-open` is a build step. */
	harness?: Pick<AcpProfile, "rootSetup">;
	cpuCount?: number;
	memoryMB?: number;
}

/** Builds the template at E2B and waits for it: uploads the context, runs the steps, snapshots the result. Uses the account's build minutes, and no sandbox afterwards. */
export async function buildSandboxTemplate(
	context: string,
	options: BuildTemplateOptions,
): Promise<{ name: string; templateId: string; buildId: string; cpuCount: number; memoryMB: number }> {
	const name = options.name ?? DEFAULT_TEMPLATE;
	const cpuCount = options.cpuCount ?? DEFAULT_CPU_COUNT;
	const memoryMB = options.memoryMB ?? DEFAULT_MEMORY_MB;
	const built = await Template.build(sandboxTemplate(context, options.shots, options.image, options.harness), name, {
		apiKey: options.apiKey,
		cpuCount,
		memoryMB,
		onBuildLogs: defaultBuildLogger(),
	});
	return { name: built.name, templateId: built.templateId, buildId: built.buildId, cpuCount, memoryMB };
}
