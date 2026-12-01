// Liveness watchdog for one pi child. Adapted from nana-pi packages/nana-pack/bin/pi-watchdog.mjs
// at donor commit b0ed1491e95cf6c688efb1117d0fa1cab93c51b9 (see PROVENANCE.md).
//
// Kept from the donor: CPU-flat stall detection (the subscription backend can hang a request with
// 0 CPU and no timeout), the wall-clock ceiling, kill on stall/ceiling/signal, `exit`/`error`
// promise registered before polling (donor R-1393/R-1395 fix), the parseCpuSample grammar, and
// the rule that success needs exit 0 + non-empty output + the caller's accept(text).
// Changed: output streams to a caller-owned file (kept as evidence, readable while running); the
// launch command is injected; no automatic retry (a mutating builder runs once per run); CPU is
// summed over the descendant tree and session-file growth counts as liveness; and kills reach
// every descendant process group, because pi puts each bash tool command in its own group (see
// tree.mjs). Donor win32 pi resolution is not carried; Windows is untested for this variant.
import { spawn, execFileSync } from 'node:child_process';
import { openSync, closeSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { killProcessTree, killTree } from './process-tree.mjs';
import { parseCpuSample } from './cpu.mjs';
import { killRemembered, remember, snapshot } from './tree.mjs';

export { parseCpuSample };

function winCpu(pid) {
  try { return parseCpuSample(execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.Ticks`], { cwd: path.parse(process.execPath).root, windowsHide: true, encoding: 'utf8' })); }
  catch { return null; }
}

const activitySize = (file) => { try { return file ? statSync(file).size : -1; } catch { return -1; } };
const exited = (child) => child.exitCode !== null || child.signalCode !== null;
const waitClose = (child) => new Promise((r) => (exited(child) ? r() : child.once('close', r)));

/** Stop the child and everything it started: live tree, its own group, remembered groups. */
export function stopAll(child, groups) {
  if (process.platform === 'win32') { killProcessTree(child?.pid, { signal: 'SIGKILL' }); return; }
  if (child?.pid && !exited(child)) { try { killTree(child.pid); } catch { /* listing failed; fall through */ } }
  killProcessTree(child?.pid, { signal: 'SIGKILL' });
  killRemembered(groups);
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}

/**
 * Run one child under the watchdog.
 * opts: { command, args, cwd, env, outFile, activityFile (() => path; growth counts as liveness),
 *   stallSecs, pollSecs, maxSecs, accept, onSpawn, onGroups (remembered groups changed), log, signal (AbortSignal) }
 * Returns { ok, exitCode, signal, stalled, ceiling, cancelled, spawnError, text, groups }.
 */
export async function runWatched(opts) {
  const { command, args, cwd, env = process.env, outFile, activityFile, stallSecs = 300, pollSecs = 15, maxSecs = 0, accept = () => true, log = () => {}, signal } = opts;
  const startedAt = Date.now();
  const fd = openSync(outFile, 'a');
  let child;
  try {
    child = spawn(command, args, { cwd, stdio: ['ignore', fd, fd], detached: process.platform !== 'win32', env });
  } catch (error) {
    closeSync(fd);
    return { ok: false, spawnError: error.message, text: '', groups: [] };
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
  const sample = () => {
    if (process.platform === 'win32') return winCpu(child.pid);
    const snap = snapshot(child.pid);
    if (remember(groups, snap)) { try { opts.onGroups?.(groups); } catch {} }
    return snap ? snap.cpu : null;
  };
  sample();

  const readText = () => { try { closeSync(fd); } catch {} try { return readFileSync(outFile, 'utf8'); } catch { return ''; } };
  const finish = async (result) => { sample(); stopAll(child, groups); await waitClose(child); return { ...result, text: readText(), groups }; };
  let lastCpu = -1, lastActivity = -1, flat = 0;
  const maxFlat = Math.max(1, Math.ceil(stallSecs / pollSecs));
  try {
    while (true) {
      const remainingMs = maxSecs ? Math.max(0, maxSecs * 1000 - (Date.now() - startedAt)) : pollSecs * 1000;
      let timer;
      await Promise.race([new Promise((r) => { timer = setTimeout(r, Math.min(pollSecs * 1000, remainingMs)); }), ended, aborted]);
      clearTimeout(timer);
      if (spawnError) return { ok: false, spawnError: spawnError.message, text: readText(), groups };
      if (signal?.aborted) return finish({ ok: false, cancelled: true, signal: String(signal.reason ?? 'abort') });
      if (exited(child)) break;
      if (maxSecs && Date.now() - startedAt >= maxSecs * 1000) {
        log(`wall-clock ceiling ${maxSecs}s reached — stopping the run's processes`);
        return finish({ ok: false, ceiling: true });
      }
      const cpu = sample();
      if (exited(child)) break;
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
    killProcessTree(child.pid, { signal: 'SIGKILL' });
    killRemembered(groups);
    const text = readText();
    const ok = child.exitCode === 0 && text.trim() !== '' && accept(text);
    return { ok, exitCode: child.exitCode, signal: child.signalCode, text, groups };
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}
