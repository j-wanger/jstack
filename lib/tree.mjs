// Descendant process groups of a run.
//
// Observed with installed pi 1.4.0 on this Mac (2026-11-30): pi starts each bash tool command in
// its OWN process group, so signalling pi's group leaves a running tool command orphaned to
// launchd. The run therefore remembers every descendant group it has seen (with member commands)
// and stops all of them; a remembered group is signalled only while a current member still runs a
// command recorded for it, so an unrelated process that later reuses the id is not touched.
import { spawnSync } from 'node:child_process';
import { parseCpuSample } from './cpu.mjs';
import { ownedProcessPids } from './process-tree.mjs';

function listing() {
  if (process.platform === 'win32') return null;
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,time=,stat=,lstart=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.status !== 0) return null;
  const procs = new Map();
  for (const line of r.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.*)$/.exec(line);
    if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), pgid: Number(m[3]), cpu: parseCpuSample(m[4]), zombie: m[5].includes('Z'), started: m[6], command: m[7].slice(0, 300) });
  }
  return procs;
}

/** CPU/groups/live descendants, including marked or previously observed owned processes.
 * OS responsibility (Darwin) or an inherited marker discovers a daemon even if its
 * intermediate parent exited between polls.
 * Remembered PID birth identities retain ownership through reparenting, group changes and exec.
 */
export function snapshot(rootPid, { ownerToken, ownerPid = rootPid, owned = new Map() } = {}) {
  const marked = ownerToken ? ownedProcessPids(ownerToken, ownerPid) : [];
  const procs = listing();
  if (!procs || (!procs.has(rootPid) && !ownerToken)) return null;
  const kids = new Map();
  for (const [pid, p] of procs) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(pid); }
  let cpu = 0;
  const groups = new Map(), descendants = new Map();
  const queue = [rootPid, ...marked], seen = new Set();
  for (const [pid, started] of owned) {
    if (procs.get(pid)?.started === started) queue.push(pid);
    else owned.delete(pid);
  }
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const p = procs.get(pid);
    if (!p) continue;
    if (!p.zombie) owned.set(pid, p.started);
    if (pid !== rootPid && !p.zombie) descendants.set(pid, { command: p.command, pgid: p.pgid });
    cpu += p.cpu ?? 0;
    if (!groups.has(p.pgid)) groups.set(p.pgid, new Set());
    groups.get(p.pgid).add(p.command);
    queue.push(...(kids.get(pid) ?? []));
  }
  return { cpu, groups, descendants };
}

/** Merge a snapshot's groups into a remembered list [{pgid, commands}]. Returns true when it changed. */
export function remember(list, snap) {
  if (!snap) return false;
  let changed = false;
  for (const [pgid, commands] of snap.groups) {
    let entry = list.find((g) => g.pgid === pgid);
    if (!entry) { entry = { pgid, commands: [] }; list.push(entry); changed = true; }
    for (const c of commands) if (!entry.commands.includes(c)) { entry.commands.push(c); changed = true; }
  }
  return changed;
}

/** SIGKILL remembered groups that still contain a process running a command recorded for them. */
export function killRemembered(list, { exceptPgid = process.pid } = {}) {
  const procs = listing();
  if (!procs) return [];
  const killed = [];
  for (const g of list ?? []) {
    if (!Number.isSafeInteger(g.pgid) || g.pgid <= 1 || g.pgid === exceptPgid) continue;
    const members = [...procs.values()].filter((p) => p.pgid === g.pgid);
    if (!members.some((p) => g.commands.includes(p.command))) continue;
    try { process.kill(-g.pgid, 'SIGKILL'); killed.push(g.pgid); } catch { /* gone */ }
  }
  return killed;
}
