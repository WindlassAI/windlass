/**
 * `connect claude|codex --this-machine`: keeps an agent's login on this computer only, for this machine's agent. The
 * login goes to the Windlass runner on this computer, never to the platform; the runner reports it itself, so nothing
 * is sent from here. What differs per agent is in `HERE`:
 * - Claude Code: `claude setup-token` runs here as for `connect claude` (connect.ts `claudeToken`), and its token goes
 *   on the standard input of `windlass-runner login claude --token-stdin` in the runner's container. Never on an
 *   argument, never printed, never over the network.
 * - Codex: the runner's own `windlass-runner login codex` (Codex's device sign-in) runs attached to this terminal.
 *   The CLI never holds that login: a copied one and the runner's would renew the same login and sign each other out.
 */
import { spawn } from "node:child_process";
import { validPlanToken } from "../../server/src/contract/connect.ts";
import {
	MACHINE_CONNECT_COMMAND,
	RUNNER_CONTAINER,
	THIS_MACHINE_CLAUDE_COMMAND,
	THIS_MACHINE_CODEX_COMMAND,
} from "../../server/src/contract/machine-setup.ts";
import { claudeToken } from "./connect.ts";
import { checkDocker, docker } from "./machine.ts";
import { CliError } from "./platform.ts";
import { ask, interactive, printable, say } from "./terminal.ts";
import { scrub } from "./token.ts";

const PAIR_FIRST = `Pair this machine first: ${MACHINE_CONNECT_COMMAND}`;

export type HereAgent = "claude" | "codex";

interface HereLogin {
	/** The agent, as the person knows it. */
	name: string;
	/** What pays for it on the machine without a login there. */
	plan: string;
	command: string;
	/** Whether `--token-stdin` can hand it a token (a Claude setup token); Codex's login is only ever made by the runner. */
	takesToken: boolean;
	intro: string;
	/** Hands the login to the runner; throws a CliError when the runner did not keep it. */
	keep(options: { token?: string }): Promise<void>;
	done: string;
}

/** The agents that can keep a login on this machine, in the order `connect --machine` asks about them. */
export const HERE: Record<HereAgent, HereLogin> = {
	claude: {
		name: "Claude Code",
		plan: "your Claude plan from Windlass",
		command: THIS_MACHINE_CLAUDE_COMMAND,
		takesToken: true,
		intro: "This keeps a Claude login on this computer for its Claude Code. It never leaves this machine.",
		keep: keepClaudeToken,
		done: "Claude Code on this machine now uses this login. It stays on this machine.",
	},
	codex: {
		name: "Codex",
		plan: "your ChatGPT plan or OpenAI key from Windlass",
		command: THIS_MACHINE_CODEX_COMMAND,
		takesToken: false,
		intro: "This keeps a ChatGPT login on this computer for its Codex. It never leaves this machine.",
		keep: keepCodexSignIn,
		done: "Codex on this machine now uses this login. It stays on this machine.",
	},
};

export async function connectHere(agent: HereAgent, options: { token?: string } = {}): Promise<void> {
	const here = HERE[agent];
	if (options.token !== undefined && !validPlanToken("anthropic", options.token))
		throw new CliError("Standard input does not hold a setup token (it starts with sk-ant-oat01-).");
	await localRunner();
	say(`${here.intro}\n`);
	await here.keep(options);
	say(here.done);
	say(`To pay with ${here.plan} again, choose Switch back to your plan on Connections.`);
}

/** The runner's container is here and running, or a message that says to pair this machine first. */
async function localRunner(): Promise<void> {
	await checkDocker(PAIR_FIRST);
	const state = await docker(["container", "inspect", "--format", "{{.State.Running}}", RUNNER_CONTAINER], "pipe");
	if (state.code === 0 && state.stdout.trim() === "true") return;
	throw new CliError(
		state.code === 0
			? `The Windlass runner on this computer is stopped. Start it with docker start ${RUNNER_CONTAINER}, then run this again.`
			: `No Windlass runner is running on this computer. ${PAIR_FIRST}`,
	);
}

/** `claude setup-token` here (unless a token was piped in), then the token to the runner's `login claude --token-stdin`. */
async function keepClaudeToken(options: { token?: string }): Promise<void> {
	const token = options.token ?? (await claudeToken());
	const kept = await runnerTokenLogin(token);
	if (kept.code === 0) return;
	const reason = lastLine(kept.output);
	throw new CliError(
		reason ? `The runner did not keep the login: ${reason}` : "The runner did not keep the login. Try again.",
	);
}

/** `docker exec -i` the runner's login with the token on its standard input; what it said, for an error. */
function runnerTokenLogin(token: string): Promise<{ code: number | null; output: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			"docker",
			["exec", "-i", RUNNER_CONTAINER, "windlass-runner", "login", "claude", "--token-stdin"],
			{ stdio: ["pipe", "pipe", "pipe"] },
		);
		let output = "";
		child.stdout.on("data", chunk => (output += chunk));
		child.stderr.on("data", chunk => (output += chunk));
		child.once("error", reject);
		child.once("close", code => resolve({ code, output }));
		child.stdin.on("error", () => {});
		child.stdin.end(token + "\n");
	});
}

/**
 * `docker exec -it` the runner's `login codex` on this terminal: Codex's device sign-in shows its address and code
 * here, and the runner says itself why it failed. Its exit code becomes the CLI's.
 */
async function keepCodexSignIn(): Promise<void> {
	if (!interactive()) throw new CliError("Run this in a terminal: Codex signs in with a code it shows there.");
	const code = await new Promise<number | null>((resolve, reject) => {
		const child = spawn("docker", ["exec", "-it", RUNNER_CONTAINER, "windlass-runner", "login", "codex"], {
			stdio: "inherit",
		});
		child.once("error", reject);
		child.once("close", resolve);
	});
	if (code !== 0) throw new CliError("The runner did not keep the Codex login. It says why above.", code ?? 1);
}

/** The last thing the runner said, scrubbed and printable. */
function lastLine(output: string): string {
	const line =
		output
			.split(/\r?\n/)
			.map(part => part.trim())
			.filter(Boolean)
			.at(-1) ?? "";
	return printable(scrub(line)).slice(0, 300);
}

/**
 * The end of `connect --machine`: how each agent that can keep a login here pays. `keepHere` keeps one here without
 * asking (`--local-claude`); at a terminal the person is asked about the others, Windlass's plan or key being the
 * default; with no one to ask, Windlass pays.
 */
export async function chooseLoginsHere(keepHere: HereAgent[]): Promise<void> {
	for (const agent of Object.keys(HERE) as HereAgent[]) {
		const here = HERE[agent];
		let keep = keepHere.includes(agent);
		if (!keep && interactive()) {
			say(`\n${here.name} on this machine:`);
			say(`  1. Use ${here.plan} (recommended)`);
			say("  2. Keep a login on this machine only");
			keep = (await ask("Choose 1 or 2 [1]: ")) === "2";
		}
		if (!keep) {
			say(`\n${here.name} on this machine uses ${here.plan}. To keep a login here instead: ${here.command}`);
			continue;
		}
		say("");
		try {
			await connectHere(agent);
		} catch (error) {
			if (!(error instanceof CliError)) throw error;
			throw new CliError(
				`The machine is connected, but no ${here.name} login was kept on it. ${error.message} To try again: ${here.command}`,
				error.exitCode,
			);
		}
	}
}
