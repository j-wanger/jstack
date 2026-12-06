/**
 * @module packages/nana-pack/lib/process-tree.mjs
 * @purpose Provide shared process liveness, group kills and remembered process-tree snapshot signalling.
 * @inputs a pid, signal, platform, optional fallback and injected kill/run/start seams
 * @outputs Liveness and kill outcomes, remembered snapshot targets, and sealed process-list/taskkill constants.
 * @effects process (lists processes, signals groups or PIDs, or starts taskkill)
 * @errors Snapshot signalling throws unexpected kill errors; group-kill helpers never throw.
 */
import { spawn, spawnSync } from "node:child_process";

// contract R-2657: Windows' taskkill.exe, found on PATH without a shell.
export const TASKKILL_COMMAND = "taskkill";
// contract R-1233 and R-1700: taskkill must walk and forcibly end the whole tree.
export const TASKKILL_ARGS = Object.freeze(["/T", "/F", "/PID"]);
// chosen 2026-10-22: four of the six consolidated callers use SIGKILL.
export const DEFAULT_KILL_SIGNAL = "SIGKILL";

// contract (R-2527); chosen: one listing gives pid, parent pid and process group id.
export const TREE_LIST = ["ps", "-A", "-o", "pid=,ppid=,pgid="];

/** pid -> {ppid, pgid} from a `ps -A -o pid=,ppid=,pgid=`-shaped listing. */
function parseTree(output) {
	const procs = new Map();
	for (const line of output.split("\n")) {
		const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
		if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), pgid: Number(m[3]) });
	}
	return procs;
}

/** `rootPid` and every process reachable by following parent links down from it. */
function descendantsOf(rootPid, procs) {
	const children = new Map();
	for (const [pid, info] of procs) {
		if (!children.has(info.ppid)) children.set(info.ppid, []);
		children.get(info.ppid).push(pid);
	}
	const seen = new Set();
	const queue = [rootPid];
	while (queue.length) {
		const pid = queue.shift();
		if (seen.has(pid)) continue;
		seen.add(pid);
		for (const child of children.get(pid) ?? []) queue.push(child);
	}
	return seen;
}

/** Signal remembered process-group and single-pid targets; a gone or inaccessible target is harmless. */
export function signalTreeTargets(targets, { kill = process.kill, signal = "SIGKILL" } = {}) {
	for (const pgid of targets?.groups ?? []) {
		try { kill(-pgid, signal); }
		catch (error) { if (!["ESRCH", "EPERM"].includes(error?.code)) throw error; }
	}
	for (const pid of targets?.pids ?? []) {
		try { kill(pid, signal); }
		catch (error) { if (!["ESRCH", "EPERM"].includes(error?.code)) throw error; }
	}
}

/**
 * Signal the suite's whole process tree rooted at `rootPid` (R-2527), using
 * SIGKILL by default: signal by process group every group whose members all lie in the tree, and
 * by pid any tree process whose group also holds a process outside the tree. A group shared with
 * this command's caller is therefore never signalled as a group. Return every target signalled so
 * an escalation can reach a descendant orphaned after this snapshot.
 */
export function killTree(rootPid, { run = (args) => spawnSync(args[0], args.slice(1), { encoding: "utf8" }), kill = process.kill, signal = "SIGKILL" } = {}) {
	const listing = run(TREE_LIST);
	if (listing.status !== 0 || !listing.stdout) return { groups: [], pids: [] };
	const procs = parseTree(listing.stdout);
	const tree = descendantsOf(rootPid, procs);
	const groupHasOutsider = new Set();
	for (const [pid, info] of procs) if (!tree.has(pid)) groupHasOutsider.add(info.pgid);
	const targets = { groups: [], pids: [] };
	const targetGroups = new Set();
	for (const pid of tree) {
		const info = procs.get(pid);
		if (!info) continue;
		if (groupHasOutsider.has(info.pgid)) targets.pids.push(pid);
		else if (!targetGroups.has(info.pgid)) {
			targetGroups.add(info.pgid);
			targets.groups.push(info.pgid);
		}
	}
	signalTreeTargets(targets, { kill, signal });
	return targets;
}

// Darwin responsibility is inherited across forks, exec, setsid and reparenting. Disclaim
// responsibility for a fresh owner process (SETEXEC does not establish an inheritable
// responsibility root). The owner stays alive until the builder exits and its daemons
// are cleaned: Darwin forgets responsibility when the responsible process exits. FD 3
// identifies the owner and builder, neither of which is a waiting tool command.
// ctypes is used only for these OS metadata/spawn APIs; no process environments are read.
const DARWIN_LAUNCH = `
import ctypes, os, sys
lib = ctypes.CDLL(None)
attr = ctypes.c_void_p()
def checked(result):
    if result: raise OSError(result, os.strerror(result))
checked(lib.posix_spawnattr_init(ctypes.byref(attr)))
checked(lib.responsibility_spawnattrs_setdisclaim(ctypes.byref(attr), 1))
argv = (ctypes.c_char_p * len(sys.argv))(*[os.fsencode(s) for s in sys.argv[1:]], None)
env = (ctypes.c_char_p * (len(os.environ) + 1))(*[os.fsencode(k + '=' + v) for k,v in os.environ.items()], None)
pid = ctypes.c_int()
checked(lib.posix_spawnp(ctypes.byref(pid), argv[0], None, ctypes.byref(attr), argv, env))
_, status = os.waitpid(pid.value, 0)
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
`;
const DARWIN_OWNER = `
import { spawn } from 'node:child_process';
import { writeSync, closeSync } from 'node:fs';
import { ownedProcessPids } from ${JSON.stringify(import.meta.url)};
const [command, ...args] = process.argv.slice(1);
const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'] });
const finish = (code) => {
  for (const pid of ownedProcessPids(process.env.JSTACK_PROCESS_OWNER, process.pid)) {
    if (pid === process.pid) continue;
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
  process.exit(code);
};
child.on('error', (error) => { console.error(error.message); finish(1); });
child.on('exit', (code) => finish(code ?? 1));
if (child.pid) writeSync(3, process.pid + ' ' + child.pid + '\\n');
closeSync(3);
`;
const DARWIN_OWNED = `
import ctypes, sys
lib = ctypes.CDLL(None)
root = int(sys.argv[1])
size = lib.proc_listpids(1, 0, None, 0) + 4096
pids = (ctypes.c_int * (size // ctypes.sizeof(ctypes.c_int)))()
size = lib.proc_listpids(1, 0, pids, ctypes.sizeof(pids))
for pid in pids[:max(0, size) // ctypes.sizeof(ctypes.c_int)]:
    if pid > 1 and lib.responsibility_get_pid_responsible_for_pid(pid) == root: print(pid)
`;

export function ownedLaunch(command, args) {
	return process.platform === 'darwin'
		? { command: '/usr/bin/python3', args: ['-c', DARWIN_LAUNCH, process.execPath, '--input-type=module', '-e', DARWIN_OWNER, command, ...args] }
		: { command, args };
}

export function ownedProcessPids(token, rootPid) {
	if (process.platform === 'win32' || !validPid(rootPid)) return [];
	let r;
	if (process.platform === 'darwin') {
		r = spawnSync('/usr/bin/python3', ['-c', DARWIN_OWNED, String(rootPid)], { encoding: 'utf8' });
	} else {
		if (!/^[a-zA-Z0-9-]+$/.test(token ?? '')) return [];
		// Non-Darwin fallback: filter to the inherited launch marker inside the subprocess;
		// only matching PIDs, never process environments, are returned to the supervisor.
		r = spawnSync('/bin/sh', ['-c', `ps eww -A -o pid=,command= | awk -v token="$1" '
			{ for (i=2; i<=NF; i++) if ($i == ("JSTACK_PROCESS_OWNER=" token)) { print $1; break } }
		'`, 'jstack-owned-processes', token], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
	}
	if (r.status !== 0) return [];
	return r.stdout.split(/\s+/).map(Number).filter(validPid);
}

export function killOwnedProcesses(token, rootPid) {
	const pids = ownedProcessPids(token, rootPid);
	// Keep the responsibility root alive until after all its descendants are signalled.
	for (const pid of [...pids.filter((p) => p !== rootPid), ...pids.filter((p) => p === rootPid)]) {
		try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
	}
	return pids;
}

const validPid = (pid) => Number.isSafeInteger(pid) && pid > 1;

/** Whether a pid names a live or inaccessible process; invalid and absent pids are false. */
export function pidAlive(pid, { kill = process.kill } = {}) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try { kill(pid, 0); return true; }
	catch (error) { return error?.code === "EPERM"; }
}
const useFallback = (fallback, signal) => {
	if (typeof fallback !== "function") return;
	try { fallback(signal); } catch { /* best effort */ }
};

/** Signal a process tree and synchronously observe taskkill's status on Windows. */
export function killProcessTree(pid, {
	signal = DEFAULT_KILL_SIGNAL,
	fallback,
	platform = process.platform,
	kill = process.kill,
	run = (command, args, options) => spawnSync(command, args, options),
} = {}) {
	if (!validPid(pid)) return false;
	if (platform !== "win32") {
		try {
			kill(-pid, signal);
			return true;
		} catch {
			useFallback(fallback, signal);
			return false;
		}
	}
	try {
		const result = run(TASKKILL_COMMAND, [...TASKKILL_ARGS, String(pid)], { stdio: "ignore", windowsHide: true });
		if (result?.status === 0 && !result?.error) return true;
	} catch { /* fallback below */ }
	useFallback(fallback, signal);
	return false;
}

/** Start a Windows tree kill without waiting; on POSIX the group signal remains synchronous. */
export function killProcessTreeNoWait(pid, {
	signal = DEFAULT_KILL_SIGNAL,
	fallback,
	platform = process.platform,
	kill = process.kill,
	start = (command, args, options) => spawn(command, args, options),
} = {}) {
	if (!validPid(pid)) return;
	if (platform !== "win32") {
		try { kill(-pid, signal); } catch { useFallback(fallback, signal); }
		return;
	}
	let failed = false;
	const failOnce = () => {
		if (failed) return;
		failed = true;
		useFallback(fallback, signal);
	};
	try {
		const taskkill = start(TASKKILL_COMMAND, [...TASKKILL_ARGS, String(pid)], { stdio: "ignore", windowsHide: true });
		taskkill.once("error", failOnce);
		taskkill.once("close", (code) => { if (code !== 0) failOnce(); });
	} catch {
		failOnce();
	}
}
