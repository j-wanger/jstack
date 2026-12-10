// Liveness watchdog for one pi child. Adapted from nana-pi packages/nana-pack/bin/pi-watchdog.mjs
// at donor commit b0ed1491e95cf6c688efb1117d0fa1cab93c51b9 (see docs/history/PROVENANCE.md).
//
// Kept from the donor: CPU-flat stall detection (the subscription backend can hang a request with
// 0 CPU and no timeout), the wall-clock ceiling, kill on stall/ceiling/signal, `exit`/`error`
// promise registered before polling (donor R-1393/R-1395 fix), the parseCpuSample grammar, and
// the rule that success needs exit 0 + non-empty output + the caller's accept(text).
// Changed: output streams to a caller-owned file (kept as evidence, readable while running); the
// launch command is injected; no automatic retry (a mutating builder runs once per run); CPU is
// summed over the descendant tree and session-file growth counts as liveness; and kills reach
// every descendant process group, because pi puts each bash tool command in its own group (see
// tree.mjs). Builds instead use commit/content progress and bounded live-descendant waits, with
// no wall-clock ceiling. Donor win32 pi resolution is not carried; Windows is untested here.
import { spawn, execFileSync } from 'node:child_process';
import { openSync, closeSync, readFileSync, statSync, lstatSync, readlinkSync, readSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { killOwnedProcesses, killProcessTree, killTree, ownedLaunch } from './process-tree.mjs';
import { parseCpuSample } from './cpu.mjs';
import { killRemembered, remember, snapshot } from './tree.mjs';

export { parseCpuSample };

// Hash only dirty/untracked paths, streaming large files with bounded memory. Metadata is a
// cache key, never the fingerprint: rewriting identical bytes does not count as progress.
function contentProbe(cwd) {
  const cache = new Map();
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return () => {
    const tip = git('rev-parse', 'HEAD').trim();
    const names = [...new Set((git('diff', 'HEAD', '--name-only', '-z', '--no-renames', '--') +
      git('ls-files', '--others', '--exclude-standard', '-z')).split('\0').filter(Boolean))].sort();
    const hash = createHash('sha256'), live = new Set(names);
    for (const name of names) {
      const file = path.join(cwd, name);
      let digest;
      try {
        const st = lstatSync(file, { bigint: true });
        const key = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}:${st.mode}`;
        const prev = cache.get(name);
        if (prev?.key === key) digest = prev.digest;
        else {
          const h = createHash('sha256');
          h.update(String(st.mode));
          if (st.isSymbolicLink()) h.update(readlinkSync(file));
          else if (st.isFile()) {
            const fd = openSync(file, 'r'), buf = Buffer.allocUnsafe(128 * 1024);
            try { let n; while ((n = readSync(fd, buf, 0, buf.length, null))) h.update(buf.subarray(0, n)); }
            finally { closeSync(fd); }
          }
          digest = h.digest('hex');
          cache.set(name, { key, digest });
        }
      } catch (error) {
        // A single unreadable file must not discard evidence from all the other files.
        // Keep a stable sentinel (not timestamps), and retry it on the next poll.
        digest = error.code === 'ENOENT' ? 'deleted' : 'unreadable'; cache.delete(name);
      }
      hash.update(JSON.stringify([name, digest]));
    }
    for (const name of cache.keys()) if (!live.has(name)) cache.delete(name);
    return { tip, fingerprint: hash.digest('hex') };
  };
}

function winCpu(pid) {
  try { return parseCpuSample(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.Ticks`], { cwd: path.parse(process.execPath).root, windowsHide: true, encoding: 'utf8' })); }
  catch { return null; }
}

const activitySize = (file) => { try { return file ? statSync(file).size : -1; } catch { return -1; } };
const exited = (child) => child.exitCode !== null || child.signalCode !== null;
const waitClose = (child) => new Promise((r) => (exited(child) ? r() : child.once('close', r)));

/** Stop the child and everything it started: live tree, its own group, remembered groups. */
export function stopAll(child, groups, ownerToken, ownerPid = child?.pid) {
  if (process.platform === 'win32') { killProcessTree(child?.pid, { signal: 'SIGKILL' }); return; }
  if (ownerToken) killOwnedProcesses(ownerToken, ownerPid);
  if (child?.pid && !exited(child)) { try { killTree(child.pid); } catch { /* listing failed; fall through */ } }
  killProcessTree(child?.pid, { signal: 'SIGKILL' });
  killRemembered(groups);
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}

/**
 * Run one child under the watchdog.
 * opts: { command, args, cwd, env, outFile, stderrFile (optional; otherwise merged into outFile),
 *   activityFile (() => path; growth counts as liveness),
 *   stallSecs, pollSecs, maxSecs, noProgressSecs (build mode), commandWaitSecs, accept,
 *   onSpawn, onGroups (remembered groups changed), log, signal (AbortSignal), input (stdin) }
 * Returns { ok, exitCode, signal, stalled, ceiling, noProgress, reason, cancelled, spawnError, text, groups }.
 */
export async function runWatched(opts) {
  const { command, args, cwd, env = process.env, outFile, activityFile, stallSecs = 300, pollSecs = 15, maxSecs = 0, accept = () => true, log = () => {}, signal } = opts;
  const buildProgress = opts.noProgressSecs !== undefined;
  const probe = buildProgress ? contentProbe(cwd) : null;
  const ownerToken = buildProgress ? opts.ownerToken ?? randomUUID() : null;
  const owned = new Map();
  const progress = { lastAt: Date.now(), sampledAt: Date.now(), idleMs: 0, pausedMs: 0, tip: null, fingerprint: null, descendants: new Map() };
  const readProgress = (at) => {
    try {
      const p = probe();
      if (p.tip !== progress.tip || p.fingerprint !== progress.fingerprint) {
        progress.lastAt = progress.sampledAt = at;
        progress.idleMs = progress.pausedMs = 0;
      }
      progress.tip = p.tip; progress.fingerprint = p.fingerprint;
    } catch (error) { log(`progress probe unreadable: ${error.message}`); }
  };
  if (buildProgress) readProgress(Date.now());
  const startedAt = Date.now();
  const fd = openSync(outFile, 'a');
  let child, stderrFd = fd, builderPid = null, ownerPid = null;
  const darwinOwner = buildProgress && process.platform === 'darwin';
  try {
    if (opts.stderrFile) stderrFd = openSync(opts.stderrFile, 'a');
    const launch = buildProgress ? ownedLaunch(command, args) : { command, args };
    child = spawn(launch.command, launch.args, { cwd, stdio: darwinOwner ? ['ignore', fd, stderrFd, 'pipe'] : [opts.input === undefined ? 'ignore' : 'pipe', fd, stderrFd], detached: process.platform !== 'win32', env: ownerToken ? { ...env, JSTACK_PROCESS_OWNER: ownerToken } : env });
    if (opts.input !== undefined) {
      child.stdin.on('error', () => {}); // An early exit is judged by its output and status, not EPIPE.
      child.stdin.end(opts.input);
    }
    if (darwinOwner) {
      let identity = '';
      child.stdio[3].setEncoding('utf8');
      child.stdio[3].on('data', (chunk) => {
        identity += chunk;
        if (/^\d+ \d+\n$/.test(identity)) {
          [ownerPid, builderPid] = identity.trim().split(' ').map(Number);
          try { opts.onIdentity?.({ ownerPid, builderPid }); } catch { /* best effort */ }
        }
      });
    }
  } catch (error) {
    closeSync(fd);
    return { ok: false, spawnError: error.message, text: '', groups: [] };
  } finally {
    // The child owns its inherited descriptor; the parent does not need to keep it open.
    if (stderrFd !== fd) closeSync(stderrFd);
  }
  const groups = [];
  let spawnError = null;
  let notifyEnded;
  const ended = new Promise((resolve) => { notifyEnded = resolve; });
  child.on('exit', () => notifyEnded());
  child.on('error', (e) => { spawnError = e; notifyEnded(); });
  let notifyAbort;
  const aborted = new Promise((resolve) => { notifyAbort = resolve; });
  const onAbort = () => notifyAbort();
  if (signal) { if (signal.aborted) notifyAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  try { opts.onSpawn?.(child); } catch { /* identity record is best effort */ }
  let liveSnapshot = null;
  const sample = () => {
    if (process.platform === 'win32') return winCpu(child.pid);
    const snap = snapshot(child.pid, { ownerToken, ownerPid: ownerPid ?? child.pid, owned });
    // The Darwin launcher and owner wait on the builder, not on tool commands.
    if (builderPid) snap?.descendants.delete(builderPid);
    if (ownerPid) snap?.descendants.delete(ownerPid);
    liveSnapshot = snap;
    if (remember(groups, snap)) { try { opts.onGroups?.(groups); } catch {} }
    return snap ? snap.cpu : null;
  };
  sample();

  const readText = () => { try { closeSync(fd); } catch {} try { return readFileSync(outFile, 'utf8'); } catch { return ''; } };
  const finish = async (result) => { sample(); stopAll(child, groups, ownerToken, ownerPid ?? child.pid); await waitClose(child); return { ...result, text: readText(), groups }; };
  let lastCpu = -1, lastActivity = -1, flat = 0;
  const maxFlat = Math.max(1, Math.ceil(stallSecs / pollSecs));
  try {
    while (true) {
      const remainingMs = !buildProgress && maxSecs ? Math.max(0, maxSecs * 1000 - (Date.now() - startedAt)) : pollSecs * 1000;
      let timer;
      await Promise.race([new Promise((r) => { timer = setTimeout(r, Math.min(pollSecs * 1000, remainingMs)); }), ended, aborted]);
      clearTimeout(timer);
      if (spawnError) return { ok: false, spawnError: spawnError.message, text: readText(), groups };
      if (signal?.aborted) return finish({ ok: false, cancelled: true, signal: String(signal.reason ?? 'abort') });
      if (exited(child)) break;
      if (!buildProgress && maxSecs && Date.now() - startedAt >= maxSecs * 1000) {
        log(`wall-clock ceiling ${maxSecs}s reached — stopping the run's processes`);
        return finish({ ok: false, ceiling: true });
      }
      const cpu = sample();
      if (exited(child)) break;
      if (buildProgress) {
        const at = Date.now();
        readProgress(at);
        // No reliable Mac-job discriminator exists here, so descendant start/exit is
        // never progress. Live commands pause the clock, with one cumulative wait cap
        // since the last commit/content change, regardless of child turnover.
        const live = liveSnapshot?.descendants ?? new Map();
        const elapsed = at - progress.sampledAt;
        if (live.size || progress.descendants.size) progress.pausedMs += elapsed;
        else progress.idleMs += elapsed;
        progress.sampledAt = at;
        progress.descendants = live;
        const idleSecs = progress.idleMs / 1000;
        log(`progress idle=${idleSecs.toFixed(1)}s paused=${(progress.pausedMs / 1000).toFixed(1)}s live-descendants=${live.size} groups=${groups.length}`);
        const reason = progress.pausedMs >= opts.commandWaitSecs * 1000
          ? `command waits exceeded cumulative wait limit ${opts.commandWaitSecs}s since last progress`
          : idleSecs >= opts.noProgressSecs ? `no progress for ${opts.noProgressSecs}s` : null;
        if (reason) {
          log(`NO-PROGRESS (${reason}) — stopping the run's processes`);
          return finish({ ok: false, noProgress: true, reason });
        }
        continue;
      }
      const activity = activitySize(activityFile?.());
      if ((cpu === null || cpu === lastCpu) && activity === lastActivity) flat++; else flat = 0;
      if (cpu !== null) lastCpu = cpu;
      lastActivity = activity;
      log(`cpu=${cpu ?? 'unreadable'} flat=${flat}/${maxFlat} groups=${groups.length}`);
      if (flat >= maxFlat) {
        log(`STALL (${stallSecs}s flat CPU and no session activity) — stopping the run's processes`);
        return finish({ ok: false, stalled: true });
      }
    }
    await ended;
    // pi has exited; anything it left running (a backgrounded tool command) belongs to the run.
    sample();
    killProcessTree(child.pid, { signal: 'SIGKILL' });
    killRemembered(groups);
    if (ownerToken) killOwnedProcesses(ownerToken, ownerPid ?? child.pid);
    const text = readText();
    const ok = child.exitCode === 0 && text.trim() !== '' && accept(text);
    return { ok, exitCode: child.exitCode, signal: child.signalCode, text, groups };
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}
