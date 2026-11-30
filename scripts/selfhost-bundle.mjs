// Builds the self-host bundle of a platform release: a Compose file that runs the published server and engine images
// by digest, with no checkout and no build, beside the kit's scripts and a release manifest.
//
//   node scripts/selfhost-bundle.mjs tag <version>                       prints the release tag, platform-v<version>
//   node scripts/selfhost-bundle.mjs build <version> <commit> <server digest> <engine digest> <out dir>
//
// The Compose file is deploy/selfhost/compose.yaml with the parts that need a checkout taken out. Each edit below
// names the exact text it replaces and fails when that text is not there exactly once, so a change to compose.yaml
// that this file does not know about stops the release instead of shipping a different stack.
// Runs directly with Node 22, without dependencies.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const kit = join(root, "deploy/selfhost");
export const repository = "https://github.com/WindlassAI/windlass-platform";
export const images = {
	server: "ghcr.io/windlassai/windlass-platform-server",
	engine: "ghcr.io/windlassai/windlass-platform-engine",
};
// Copied as they are. They find compose.yaml beside themselves, so they work on the bundle's.
export const kitFiles = [
	"init-env.sh",
	"backup.sh",
	"data-disk.sh",
	"export.sh",
	"restore.sh",
	"offsite.sh",
	"drill.sh",
	"import-drill.sh",
	"fetch-export.sh",
	"archive-common.sh",
	"stack-wait.sh",
	"engine-ready.sh",
	"engine.json",
	"check-env-files.sh",
	"tunnel.example.yml",
];
const digest = /^sha256:[0-9a-f]{64}$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?$/;

function assert(test, message) {
	if (!test) throw new Error(message);
}

/** The parts of a release version; a version Docker cannot use as a tag is refused. */
function parts(version) {
	const match = semver.exec(version);
	assert(match && version.length <= 120, "Use a semantic version (x.y.z, optionally with a prerelease).");
	const [major, minor, patch] = match.slice(1, 4).map(Number);
	assert(minor < 1000 && patch < 1000, "Minor and patch versions go up to 999.");
	return { major, minor, patch };
}

export const releaseTag = version => (parts(version), "platform-v" + version);

/**
 * RIVET_NODE_VERSION for a release: a number that is higher for every later version, so new and woken actors go to
 * the newest server. A stack's env file may still set its own.
 */
export function nodeVersion(version) {
	const { major, minor, patch } = parts(version);
	return major * 1_000_000 + minor * 1_000 + patch;
}

export const signer = version =>
	`${repository}/.github/workflows/platform-release.yml@refs/tags/${releaseTag(version)}`;

/** deploy/selfhost/compose.yaml as a release runs it: published images by digest, nothing read from a checkout. */
export function releaseCompose(source, version, server, engine) {
	assert(digest.test(server) && digest.test(engine), "Image digests must be sha256:<64 hex>.");
	let text = source;
	const edit = (from, to) => {
		assert(text.split(from).length === 2, `compose.yaml no longer has exactly one:\n${from}`);
		text = text.replace(from, () => to);
	};
	edit(
		"name: ${COMPOSE_PROJECT_NAME:?use the stack env file}\n",
		`# Windlass platform ${version}: the Compose file of this release. It is generated from deploy/selfhost/compose.yaml\n` +
			"# and runs the published images by digest. Replace it with the next release's file to upgrade.\n" +
			"name: ${COMPOSE_PROJECT_NAME:?use the stack env file}\n",
	);
	edit(
		"    # Tagged apart from the server release, so a server release leaves the running engine alone.\n" +
			"    image: ${COMPOSE_PROJECT_NAME}-engine:${SELFHOST_ENGINE_TAG:-3.1.1}\n" +
			"    build:\n" +
			"      context: ../..\n" +
			"      dockerfile: deploy/selfhost/engine.Dockerfile\n",
		`    image: \${WLP_ENGINE_IMAGE:-${images.engine}@${engine}}\n`,
	);
	// The image carries engine-ready.sh.
	edit(
		"      - ${SELFHOST_DATA_DIR:-${SELFHOST_VOLUME:+engine-data}}:/var/lib/rivet\n" +
			"      - ./engine-ready.sh:/usr/local/lib/windlass/engine-ready.sh:ro\n",
		"      - ${SELFHOST_DATA_DIR:-${SELFHOST_VOLUME:+engine-data}}:/var/lib/rivet\n",
	);
	edit(
		"    image: ${COMPOSE_PROJECT_NAME}-server:${SELFHOST_RELEASE:-local}\n" +
			"    build:\n" +
			"      context: ../..\n" +
			"      dockerfile: server/Dockerfile\n" +
			"      target: ${SELFHOST_SERVER_TARGET:-demo}\n" +
			"      args:\n" +
			"        WLP_COMMIT: ${WLP_COMMIT:-}\n",
		`    image: \${WLP_SERVER_IMAGE:-${images.server}@${server}}\n`,
	);
	// The optional sealing key comes from the stack env file as before, without the file that named it.
	edit(
		"      - path: ${SELFHOST_SERVER_ENV_FILE:-../../.data/selfhost/${COMPOSE_PROJECT_NAME}.server.env}\n" +
			"        required: false\n" +
			"      - ./signin-key.env\n",
		"      - path: ${SELFHOST_SERVER_ENV_FILE:-./${COMPOSE_PROJECT_NAME}.server.env}\n        required: false\n",
	);
	edit(
		"      RIVET_NODE_VERSION: ${RIVET_NODE_VERSION:-1}\n",
		`      RIVET_NODE_VERSION: \${RIVET_NODE_VERSION:-${nodeVersion(version)}}\n`,
	);
	edit(
		"      WLP_SIGNIN_RUNNER: ${WLP_SIGNIN_RUNNER:-}\n",
		"      WLP_SIGNIN_RUNNER: ${WLP_SIGNIN_RUNNER:-}\n      WLP_SIGNIN_KEY:\n",
	);
	// The image carries bootstrap.mjs.
	edit("    volumes:\n      - ./bootstrap.mjs:/app/server/bootstrap.mjs:ro\n", "");
	for (const left of [
		"build:",
		"../",
		"./bootstrap",
		"./engine-ready",
		"signin-key.env",
		"SELFHOST_RELEASE",
		"SELFHOST_ENGINE_TAG",
	])
		assert(!text.includes(left), `The release Compose file still refers to ${left}`);
	return text;
}

export function releaseManifest(version, commit, server, engine) {
	assert(/^[0-9a-f]{40}$/.test(commit), "The commit must be a full SHA.");
	return {
		version,
		commit,
		signer: signer(version),
		nodeVersion: nodeVersion(version),
		images: {
			server: { ref: images.server, index: server },
			engine: { ref: images.engine, index: engine },
		},
	};
}

/** Writes the bundle's files into `out` (created, and expected empty). */
export function build(version, commit, server, engine, out) {
	const manifest = releaseManifest(version, commit, server, engine);
	const compose = releaseCompose(readFileSync(join(kit, "compose.yaml"), "utf8"), version, server, engine);
	mkdirSync(out, { recursive: true });
	writeFileSync(join(out, "compose.yaml"), compose);
	writeFileSync(join(out, "release.json"), JSON.stringify(manifest, null, 2) + "\n");
	for (const file of kitFiles) {
		copyFileSync(join(kit, file), join(out, file));
		if (file.endsWith(".sh")) chmodSync(join(out, file), 0o755);
	}
	copyFileSync(join(root, "docs/self-hosting.md"), join(out, "INSTALL.md"));
	return manifest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [command, ...args] = process.argv.slice(2);
	try {
		if (command === "tag" && args.length === 1) console.log(releaseTag(args[0]));
		else if (command === "build" && args.length === 5) console.log(JSON.stringify(build(...args)));
		else
			throw new Error(
				"usage: selfhost-bundle.mjs tag <version> | build <version> <commit> <server digest> <engine digest> <out dir>",
			);
	} catch (error) {
		console.error(error.message);
		process.exit(1);
	}
}
