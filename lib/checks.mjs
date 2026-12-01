// Run the task's declared project checks against one exact committed revision.
//
// Checks run in the task worktree only when it is clean and at the revision being checked, so the
// result binds to that commit (ignored files such as installed dependencies remain available).
// A check that moves HEAD or leaves tracked/untracked changes fails the record.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { event, now, readLock, sha256, writeJsonAtomic } from './store.mjs';
import { killProcessTree } from './process-tree.mjs';
import { childEnv } from './launch.mjs';
import { worktreeState } from './runs.mjs';

export const checksHash = (checks) => sha256(JSON.stringify(checks));
const TAIL = 4000;

function runOne(command, cwd, env, timeoutSecs, logFile, signal) {
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks = [];
    const child = spawn('/bin/sh', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killProcessTree(child.pid, { signal: 'SIGKILL' }); }, timeoutSecs * 1000);
    const onAbort = () => killProcessTree(child.pid, { signal: 'SIGKILL' });
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (exit, sig, error) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      killProcessTree(child.pid, { signal: 'SIGKILL' }); // no orphaned check processes
      const out = Buffer.concat(chunks).toString('utf8');
      writeFileSync(logFile, out);
      resolve({ command, exit, signal: sig, timedOut, error: error ?? null, durationMs: Date.now() - started, log: logFile, tail: out.slice(-TAIL) });
    };
    child.once('error', (e) => finish(null, null, e.message));
    child.once('close', (code, sig) => finish(code, sig));
  });
}

export async function runChecks(ctx, { timeoutSecs } = {}) {
  const { record, paths } = ctx;
  if (readLock(paths)) throw new Error('task has an active or unrecovered run; checks would race it — see `jstack status`');
  const before = worktreeState(record);
  if (before.dirty.length) throw new Error(`worktree has uncommitted changes; checks bind to a commit:\n  ${before.dirty.slice(0, 10).join('\n  ')}`);
  const revision = before.tip;
  const dir = path.join(paths.checks, revision);
  mkdirSync(dir, { recursive: true });
  const stop = new AbortController();
  const onSig = () => stop.abort('signal');
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, onSig);
  const results = [];
  try {
    for (const [i, command] of record.checks.entries()) {
      const r = await runOne(command, record.worktree, { ...childEnv('checks', record.worktree), CI: '1' }, timeoutSecs ?? record.budget.checkSecs, path.join(dir, `${i + 1}.log`), stop.signal);
      results.push(r);
      if (stop.signal.aborted) break;
    }
  } finally {
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(s, onSig);
  }
  const after = worktreeState(record);
  const problems = [];
  if (after.tip !== revision) problems.push(`HEAD moved during checks: ${revision} -> ${after.tip}`);
  if (after.dirty.length) problems.push(`checks left changes in the worktree: ${after.dirty.slice(0, 10).join(', ')}`);
  if (stop.signal.aborted) problems.push('checks interrupted');
  if (!record.checks.length) problems.push('no project checks declared');
  const pass = problems.length === 0 && results.length === record.checks.length && results.every((r) => r.exit === 0 && !r.timedOut);
  const result = { revision, checks: record.checks, checksHash: checksHash(record.checks), pass, problems, results, ranAt: now() };
  writeJsonAtomic(path.join(paths.checks, `${revision}.json`), result);
  event(paths, 'checks', { revision, pass });
  return result;
}
