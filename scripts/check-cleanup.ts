/**
 * Stops what a check started on a fresh state directory, waits until it has exited, and only then
 * removes the directory.
 *
 * A check's server starts the RivetKit engine as its own child and records the engine's pid in
 * `<storage>/.rivetkit/var/engine/runtime.json`. The engine can outlive its server for a moment, so
 * a check that only signals it and removes the directory right away races the engine's last writes
 * and fails with ENOTEMPTY after every assertion passed. Here every signal is followed by a bounded
 * wait for the process, its children and its process group; whatever is still running after that is
 * killed and reported as a leak. A directory that still cannot be removed is reported too, but never
 * fails the check: its assertions already decided the result.
 */
import type { ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { sleep } from "./check-wait.js";

/** A running process, told apart from a later one that reuses its pid by its start time. */
type Proc = { pid: number; start: string };

const LINUX = process.platform === "linux";

/** `/proc/<pid>/stat` fields after the command name: [state, ppid, pgrp, ...]. */
function stat(pid: number): string[] | undefined {
	try {
		const text = readFileSync(`/proc/${pid}/stat`, "utf8");
		return text.slice(text.lastIndexOf(")") + 2).split(" ");
	} catch {
		return undefined;
	}
}

function identify(pid: number): Proc | undefined {
	if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return undefined;
	if (!LINUX) return alive({ pid, start: "" }) ? { pid, start: "" } : undefined;
	const fields = stat(pid);
	// Field 22 of the full line is the start time; it is index 19 after the name.
	return fields && fields[0] !== "Z" ? { pid, start: fields[19] ?? "" } : undefined;
}

/** True while the process runs. A zombie has exited: its files are closed and only its parent's reap is left. */
function alive(proc: Proc): boolean {
	if (!LINUX) {
		try {
			process.kill(proc.pid, 0);
			return true;
		} catch (error) {
			return (error as NodeJS.ErrnoException).code === "EPERM";
		}
	}
	const fields = stat(proc.pid);
	return !!fields && fields[0] !== "Z" && fields[19] === proc.start;
}

/** The process and everything it started that is still running (Linux; elsewhere only the process). */
function tree(root: Proc): Proc[] {
	if (!LINUX) return [root];
	const children = new Map<number, number[]>();
	for (const name of readdirSync("/proc")) {
		const pid = Number(name);
		if (!Number.isSafeInteger(pid)) continue;
		const ppid = Number(stat(pid)?.[1]);
		if (ppid) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
	}
	const found = [root];
	for (let i = 0; i < found.length; i++)
		for (const pid of children.get(found[i]!.pid) ?? []) {
			const proc = identify(pid);
			if (proc) found.push(proc);
		}
	return found;
}

function signal(pid: number, sig: NodeJS.Signals): void {
	try {
		process.kill(pid, sig);
	} catch {
		/* Gone already. */
	}
}

async function gone(procs: Proc[], ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (procs.some(alive)) {
		if (Date.now() > deadline) return false;
		await sleep(50);
	}
	return true;
}

/** Process groups the processes lead, other than this process's own. */
function groups(procs: Proc[]): number[] {
	if (!LINUX) return [];
	const own = Number(stat(process.pid)?.[2]);
	return [...new Set(procs.map(p => Number(stat(p.pid)?.[2])))].filter(
		g => Number.isSafeInteger(g) && g > 1 && g !== own && procs.some(p => p.pid === g),
	);
}

/**
 * Sends `sig` to the processes and waits up to `graceMs` for all of them to exit. Any left are
 * killed with their process groups; any that survive that too are reported as leaked. Returns true
 * when everything exited.
 */
async function reap(
	what: string,
	procs: Proc[],
	{ sig = "SIGTERM" as NodeJS.Signals, graceMs = 10_000 } = {},
): Promise<boolean> {
	procs = procs.filter(alive);
	if (!procs.length) return true;
	for (const p of procs) signal(p.pid, sig);
	if (await gone(procs, graceMs)) return true;
	const left = procs.filter(alive);
	console.error(
		`check-cleanup: ${what} (pid ${left.map(p => p.pid).join(", ")}) is still running ${graceMs} ms after ${sig}; sending SIGKILL`,
	);
	for (const g of groups(left)) signal(-g, "SIGKILL");
	for (const p of left) signal(p.pid, "SIGKILL");
	if (await gone(left, 5_000)) return true;
	console.error(
		`check-cleanup: LEAK: ${what} (pid ${left
			.filter(alive)
			.map(p => p.pid)
			.join(", ")}) is still running after SIGKILL`,
	);
	return false;
}

/** The engine a check's server started on `storage`, with its children, while it runs. */
function engineProcesses(storage: string): Proc[] {
	let pid: unknown;
	try {
		({ pid } = JSON.parse(readFileSync(join(storage, ".rivetkit", "var", "engine", "runtime.json"), "utf8")));
	} catch {
		return [];
	}
	const proc = identify(Number(pid));
	return proc ? tree(proc) : [];
}

/**
 * Stops the engine recorded under `storage` and waits for it and its children to exit. A server
 * restart calls this between stopping the old server and starting the new one, so the engine does
 * not keep the port or the state.
 */
export async function stopEngine(
	storage: string,
	options: { sig?: NodeJS.Signals; graceMs?: number } = {},
): Promise<boolean> {
	return reap("the engine", engineProcesses(storage), options);
}

/**
 * Stops a child the check spawned: `sig`, a wait of `graceMs`, then SIGKILL. Waits for its exit,
 * then stops everything it had started (the engine among them) and waits for that too, so call it
 * only once nothing else still needs what the child started.
 */
export async function stopChild(
	child: ChildProcess,
	{ sig = "SIGTERM" as NodeJS.Signals, graceMs = 15_000, what = "the server" } = {},
): Promise<boolean> {
	const running = child.exitCode === null && child.signalCode === null;
	const procs = running && child.pid ? tree({ pid: child.pid, start: identify(child.pid)?.start ?? "" }) : [];
	if (running) {
		const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
		child.kill(sig);
		let timer: NodeJS.Timeout | undefined;
		const timedOut = await Promise.race([
			exited.then(() => false),
			new Promise<boolean>(resolve => {
				timer = setTimeout(() => resolve(true), graceMs);
			}),
		]);
		clearTimeout(timer);
		if (timedOut) {
			console.error(
				`check-cleanup: ${what} (pid ${child.pid}) is still running ${graceMs} ms after ${sig}; sending SIGKILL`,
			);
			child.kill("SIGKILL");
			const dead = await Promise.race([exited.then(() => true), sleep(5_000).then(() => false)]);
			if (!dead) console.error(`check-cleanup: LEAK: ${what} (pid ${child.pid}) is still running after SIGKILL`);
		}
	}
	return reap(`what ${what} started`, procs.slice(1));
}

/**
 * Removes a check's directory. Retries for files a process that just exited was still closing, and
 * reports rather than throws when it still cannot: the check's result is already decided.
 */
export async function removeDir(dir: string): Promise<void> {
	try {
		await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
	} catch (error) {
		console.error(`check-cleanup: could not remove ${dir}: ${(error as Error).message}`);
	}
}
