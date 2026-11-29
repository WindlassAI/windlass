// The self-host bundle of a platform release (scripts/selfhost-bundle.mjs): its Compose file runs published images
// with nothing from a checkout, init-env.sh works from the bundle, and the release workflow passes the lint.
//
//   node --test scripts/selfhost-bundle-check.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build, images, kitFiles, nodeVersion, releaseCompose, releaseTag, signer } from "./selfhost-bundle.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = readFileSync(join(root, "deploy/selfhost/compose.yaml"), "utf8");
const server = "sha256:" + "1".repeat(64);
const engine = "sha256:" + "2".repeat(64);
const commit = "a".repeat(40);
function scratch(t) {
	const dir = mkdtempSync(join(tmpdir(), "selfhost-bundle-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("a release's tag, signer and node version", () => {
	assert.equal(releaseTag("1.2.3"), "platform-v1.2.3");
	assert.equal(releaseTag("1.2.3-rc.1"), "platform-v1.2.3-rc.1");
	assert.match(signer("1.2.3"), /\/platform-release\.yml@refs\/tags\/platform-v1\.2\.3$/);
	for (const bad of ["1.2", "v1.2.3", "1.2.3+build", "01.2.3", "1.1000.0", "1.0.1000", ""])
		assert.throws(() => releaseTag(bad), undefined, bad);
	// Every later version gets a higher number, also across a minor or major step.
	const order = ["0.1.0", "0.1.1", "0.1.999", "0.2.0", "0.999.999", "1.0.0", "1.0.1", "2.0.0"].map(nodeVersion);
	assert.deepEqual(
		order,
		[...order].sort((a, b) => a - b),
	);
	assert.equal(new Set(order).size, order.length);
	assert.ok(nodeVersion("0.1.0") > 1);
});

test("the release Compose file names the images by digest and reads nothing from a checkout", () => {
	const text = releaseCompose(source, "0.4.2", server, engine);
	assert.ok(text.includes(`image: \${WLP_SERVER_IMAGE:-${images.server}@${server}}`));
	assert.ok(text.includes(`image: \${WLP_ENGINE_IMAGE:-${images.engine}@${engine}}`));
	assert.ok(text.includes("RIVET_NODE_VERSION: ${RIVET_NODE_VERSION:-4002}"));
	assert.ok(!/^\s*build:/m.test(text));
	// The only path left is the optional server env file, beside the Compose file unless the stack env file names one.
	assert.deepEqual(text.match(/\.\.?\/\S*/g), ["./${COMPOSE_PROJECT_NAME}.server.env}"]);
	assert.throws(() => releaseCompose(source, "0.4.2", "sha256:short", engine), /digests/);
	// A compose.yaml this script does not know stops the release.
	assert.throws(
		() => releaseCompose(source.replace("      - ./bootstrap.mjs:", "      - ./other.mjs:"), "0.4.2", server, engine),
		/no longer has exactly one/,
	);
	assert.throws(
		() => releaseCompose(source + "\n  extra:\n    build: .\n", "0.4.2", server, engine),
		/still refers to build:/,
	);
});

test("the images carry what a checkout's Compose file mounts", () => {
	const mounted = [...source.matchAll(/^\s*- \.\/(\S+?):(\S+?):ro$/gm)].map(match => [match[1], match[2]]);
	assert.deepEqual(mounted, [
		["engine-ready.sh", "/usr/local/lib/windlass/engine-ready.sh"],
		["bootstrap.mjs", "/app/server/bootstrap.mjs"],
	]);
	const engineFile = readFileSync(join(root, "deploy/selfhost/engine.Dockerfile"), "utf8");
	assert.ok(
		engineFile.includes("COPY --chmod=755 deploy/selfhost/engine-ready.sh /usr/local/lib/windlass/engine-ready.sh"),
	);
	const serverFile = readFileSync(join(root, "server/Dockerfile"), "utf8");
	assert.ok(
		/^WORKDIR \/app$/m.test(serverFile) &&
			serverFile.includes("COPY deploy/selfhost/bootstrap.mjs server/bootstrap.mjs"),
	);
	// One builder makes both architectures only while nothing runs in a stage of the target's architecture.
	for (const [name, file] of [
		["engine", engineFile],
		["server", serverFile],
	]) {
		let native = false;
		for (const line of file.split("\n")) {
			if (line.startsWith("FROM ")) native = !line.includes("--platform=$BUILDPLATFORM");
			else if (line.startsWith("RUN ")) assert.ok(!native, `${name}: ${line} runs on the target's architecture`);
		}
	}
});

test("a bundle installs without a checkout", t => {
	const dir = scratch(t);
	const out = join(dir, "windlass-selfhost-0.4.2");
	const manifest = build("0.4.2", commit, server, engine, out);
	assert.deepEqual(JSON.parse(readFileSync(join(out, "release.json"), "utf8")), manifest);
	assert.deepEqual(manifest.images.server, { ref: images.server, index: server });
	assert.equal(manifest.commit, commit);
	for (const file of [...kitFiles, "compose.yaml", "INSTALL.md"]) assert.ok(existsSync(join(out, file)), file);
	// Every script the bundle's scripts load is in it.
	for (const file of kitFiles.filter(name => name.endsWith(".sh")))
		for (const [, loaded] of readFileSync(join(out, file), "utf8").matchAll(
			/(?:\$kit|\$\(dirname -- "\$0"\))\/([\w.-]+)/g,
		))
			assert.ok(existsSync(join(out, loaded)), `${file} loads ${loaded}, which is not in the bundle`);

	// From outside any checkout, with a home of its own.
	const home = join(dir, "home");
	const init = spawnSync("bash", [join(out, "init-env.sh"), "live"], {
		cwd: dir,
		env: { PATH: process.env.PATH, HOME: home },
		encoding: "utf8",
	});
	assert.equal(init.status, 0, init.stderr);
	const envDir = join(home, ".config/windlass-platform/live");
	const stack = join(envDir, "live.env");
	assert.equal(statSync(envDir).mode & 0o777, 0o700);
	for (const file of [stack, join(envDir, "wlp-live.server.env")])
		assert.equal(statSync(file).mode & 0o777, 0o600, file);
	const settings = readFileSync(stack, "utf8");
	assert.ok(settings.includes(`SELFHOST_SERVER_ENV_FILE=${join(envDir, "wlp-live.server.env")}\n`));
	// The release's Compose file decides these, so a later release moves them without an edit to the env file.
	for (const name of ["RIVET_NODE_VERSION", "SELFHOST_RELEASE", "SELFHOST_SERVER_TARGET"])
		assert.ok(!settings.includes(name + "="), name);
	assert.notEqual(
		spawnSync("bash", [join(out, "init-env.sh"), "live"], { cwd: dir, env: { PATH: process.env.PATH, HOME: home } })
			.status,
		0,
	);

	appendFileSync(join(envDir, "wlp-live.server.env"), "WLP_ALLOWED_USERS=someone\n");
	if (spawnSync("docker", ["compose", "version"]).status !== 0)
		return t.diagnostic("no Docker Compose here: the resolved configuration was not checked");
	const resolved = JSON.parse(
		execFileSync(
			"docker",
			["compose", "--env-file", stack, "-f", join(out, "compose.yaml"), "config", "--format", "json"],
			{
				encoding: "utf8",
			},
		),
	);
	const services = resolved.services;
	assert.equal(resolved.name, "wlp-live");
	assert.equal(services.server.image, `${images.server}@${server}`);
	assert.equal(services.engine.image, `${images.engine}@${engine}`);
	assert.ok(!("build" in services.server) && !("build" in services.engine));
	assert.equal(services.server.volumes, undefined);
	assert.deepEqual(
		services.engine.volumes.map(volume => volume.type),
		["volume"],
	);
	assert.equal(services.server.environment.RIVET_NODE_VERSION, "4002");
	// The sealing key reaches the server from the stack env file.
	assert.match(services.server.environment.WLP_SIGNIN_KEY, /^[0-9a-f]{64}$/);
	// A setting in the server env file the stack env file names reaches the server too.
	assert.equal(services.server.environment.WLP_ALLOWED_USERS, "someone");
});

test("release workflow permissions and immutable action references", () => {
	execFileSync(
		process.execPath,
		[join(root, "scripts/workflow-lint.ts"), join(root, ".github/workflows/platform-release.yml")],
		{
			stdio: "pipe",
		},
	);
});
