// Codex's own ChatGPT login kept on this machine (`windlass-runner login codex`). It stays in the pairing's Codex
// login volume, which only its relay mounts (sandbox/relay/codex.cjs); the relay alone refreshes it. Sessions never
// see it: Codex in a session reaches the relay with a signed placeholder, and its image refuses an auth.json.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { docker, helperFlags, runHelper, tmpName } from "../../server/src/sandbox/docker.js";
import { removeRelay, type ProviderLogin } from "./claude-relay.js";
import { setupFlags, withLoginVolume } from "./harness-login.js";
import { harnessImage, image, type MachineDocker } from "./policy.js";
import { loadPair, read, RunnerError, save } from "./state.js";

interface CodexCredential {
	access: string;
	refresh: string;
	expires: number;
	accountId?: string;
}

const metadata = (m: MachineDocker) => "codex-login-" + m.identity.machineId + ".json";

/** The login kept on this machine, as the runner recorded it; the relay checks the volume's copy against its generation. */
export function codexLogin(m: MachineDocker): ProviderLogin | undefined {
	const value = read(metadata(m));
	if (value == null) return;
	const generation = (value as { generation?: unknown }).generation;
	if (typeof generation !== "string" || !/^[a-f0-9]{32}$/.test(generation))
		throw new RunnerError("Invalid Codex login metadata. Run windlass-runner logout codex, then login codex.");
	return { provider: "chatgpt", generation };
}

/** The login, where its volume is still there. */
export async function installedCodexLogin(m: MachineDocker) {
	const login = codexLogin(m);
	return login && (await m.ownedVolume(false, m.codexVolume)) ? login : undefined;
}

/** When a token expires, from its own `exp`; now where it names none, so the relay refreshes it first. */
function expiresOf(token: string): number {
	try {
		const exp = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()).exp;
		if (Number.isSafeInteger(exp) && exp > 0) return exp * 1000;
	} catch {}
	return Date.now();
}

/** Codex's auth.json of a ChatGPT sign-in, as Codex writes it with `cli_auth_credentials_store = "file"`. */
export function credentialOf(text: string): CodexCredential {
	let tokens: Record<string, unknown> | undefined;
	try {
		tokens = JSON.parse(text)?.tokens;
	} catch {}
	const field = (name: string) => {
		const value = tokens?.[name];
		return typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value) ? value : undefined;
	};
	const access = field("access_token");
	const refresh = field("refresh_token");
	if (!access || !refresh) throw new RunnerError("Codex did not return a ChatGPT login.");
	const accountId = field("account_id");
	return { access, refresh, expires: expiresOf(access), ...(accountId && { accountId }) };
}

/** Codex's own device sign-in in a container of its image, with its home in memory; what it saved, read back once. */
async function deviceLogin(machine: MachineDocker, pin: string): Promise<CodexCredential> {
	const name = tmpName();
	const id = (
		await docker(
			[
				"run",
				"--rm",
				"-d",
				"--name",
				name,
				...setupFlags(machine),
				"--tmpfs",
				"/login:rw,nosuid,nodev,mode=0700,uid=1000,gid=1000",
				"-e",
				"CODEX_HOME=/login",
				pin,
				"sleep",
				"900",
			],
			{ check: true },
		)
	).stdout.trim();
	try {
		const result = spawnSync("docker", ["exec", "-it", id, "codex", "login", "--device-auth"], { stdio: "inherit" });
		if (result.status !== 0) throw new RunnerError("Codex device sign-in did not finish.");
		const file = await docker(["exec", id, "cat", "/login/auth.json"]);
		if (file.code !== 0) throw new RunnerError("Codex did not return a ChatGPT login.");
		return credentialOf(file.stdout);
	} finally {
		const removed = await docker(["rm", "-f", id]);
		if (removed.code !== 0 && !/No such container/i.test(removed.stderr))
			throw new RunnerError("Could not remove the Codex sign-in container.");
	}
}

/** Keeps `credential` as this machine's Codex login, or removes the login without one. */
export async function storeCodexLogin(m: MachineDocker, credential?: CodexCredential) {
	await m.ensureImage();
	await withLoginVolume(m, async () => {
		if (!credential) {
			save(metadata(m), null);
			try {
				await removeRelay(m, "codex", true);
			} finally {
				await m.dropVolume(m.codexVolume);
			}
			return;
		}
		// The device sign-in can take minutes. A re-pair or removal meanwhile must not install it for the former pairing.
		const pair = loadPair();
		if (!pair?.key || pair.current.machineId !== m.identity.machineId || pair.current.uid !== m.identity.uid)
			throw new RunnerError("The machine pairing changed during login. Run windlass-runner login codex again.");
		// Stop the sole refresh writer before replacing the login.
		await removeRelay(m, "codex");
		await m.ownedVolume(true, m.codexVolume);
		const generation = randomBytes(16).toString("hex");
		const name = tmpName();
		// The base image, no network, a private temporary file: no login data in Docker's argv, environment or logs.
		const script = `set -eu
cd "$1"
chown 1000:1000 .
chmod 0700 .
umask 077
t=$(mktemp .login.XXXXXXXX)
trap 'rm -f -- "$t"' EXIT
cat > "$t"
chown 1000:1000 "$t"
mv -fT -- "$t" login.json`;
		const stored = await runHelper(
			[
				...helperFlags(name, "none"),
				...m.pairingLabelFlags,
				"--pull",
				"never",
				"--user",
				"0",
				"--cap-add",
				"CHOWN",
				"--cap-add",
				"DAC_OVERRIDE",
				"--cap-add",
				"FOWNER",
				"--mount",
				`type=volume,src=${m.codexVolume},dst=/login,volume-nocopy`,
			],
			name,
			["sh", "-c", script, "store-codex", "/login"],
			{ image, stdin: JSON.stringify({ ...credential, generation }) },
		);
		if (stored.code !== 0) throw new RunnerError("Could not store the Codex login on this machine.");
		save(metadata(m), { generation });
	});
}

/** `login codex` / `logout codex`. */
export async function changeCodexLogin(machine: MachineDocker, login: boolean, signal: AbortSignal) {
	if (!login) return storeCodexLogin(machine);
	const pin = harnessImage("codex");
	if (!pin) throw new RunnerError("This runner was built without the Codex image.");
	if (!process.stdin.isTTY || !process.stdout.isTTY)
		throw new RunnerError("Use an interactive terminal for device sign-in.");
	console.log(
		"This signs Codex in with your ChatGPT account, for this machine only. The login stays on this machine: " +
			"a relay here holds it, and Windlass never receives it. Codex sessions here use it while they are running.",
	);
	await machine.ensureImage(pin);
	const credential = await deviceLogin(machine, pin);
	signal.throwIfAborted();
	await storeCodexLogin(machine, credential);
}
