// Local integration of exactly the accepted revision. Informed by nana-pi nana-land.mjs
// (b0ed1491): fail closed, bind review evidence to the exact tip, refuse when the base moved, and
// never touch unrelated work. Not carried: GitHub CI reads, issue posting, memory generation.
import * as path from 'node:path';
import { closeSync, linkSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { refuseSuperseded, event, git, now, readJsonOrNull, readLock, pinProblems, writeJsonAtomic, readJsonTolerant } from './store.mjs';
import { landChecksPassed } from './checks.mjs';
import { readCurrentCheck } from './store.mjs';
import { worktreeState } from './runs.mjs';
import { acceptance, taskBase, landLockPath, staleLandLock, integrationPointer } from './status.mjs';

function checkoutOf(repo, branch) {
  const listed = git(repo, ['worktree', 'list', '--porcelain']).split('\n');
  let current = null;
  for (const line of listed) {
    if (line.startsWith('worktree ')) current = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return current;
  }
  return null;
}

// Serialise only the shared-base operation; never reclaim somebody else's lock.
function acquireLandLock(paths, task) {
  const file = landLockPath(paths);
  const lock = { pid: process.pid, task, token: randomUUID(), at: now() };
  const started = Date.now();
  const prepared = `${file}.${lock.pid}.${lock.token}`;
  const fd = openSync(prepared, 'wx');
  try {
    try { writeFileSync(fd, JSON.stringify(lock)); }
    finally { closeSync(fd); }
    while (true) {
      // An exclusive hard link publishes complete bytes atomically: unlike rename it
      // cannot replace another holder, and unlike open+write it exposes no empty lock.
      try { linkSync(prepared, file); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const stale = staleLandLock(paths);
        if (stale) throw new Error(stale);
        const holder = readJsonTolerant(file);
        if (Date.now() - started >= 60000) throw new Error(`land lock ${file} held by pid ${holder?.pid} (task ${holder?.task}) since ${holder?.at}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        continue;
      }
      return () => {
        const held = readJsonTolerant(file);
        if (held?.pid === lock.pid && held?.token === lock.token) unlinkSync(file);
      };
    }
  } finally { unlinkSync(prepared); }
}

function baseMoved(record, seen, current, detail = '') {
  return Object.assign(new Error(`${record.base} moved to ${current}${detail}`), {
    code: 'BASE_MOVED', baseHeadSeen: seen, baseHeadNow: current,
  });
}

// A new scope answer and the final acceptance check/ref change must not interleave.
export function withLandLock({ paths, record }, action) {
  const release = acquireLandLock(paths, record.id);
  try { return action(); }
  finally { release(); }
}

export function integrate(ctx) {
  refuseSuperseded(ctx);
  const { record, paths } = ctx;
  if (readLock(paths)) throw new Error('task has an active or unrecovered run; refusing to integrate');
  const wt = worktreeState(record);
  if (wt.branch !== record.branch) throw new Error(`task worktree is on ${wt.branch || '(detached)'}, expected ${record.branch}`);
  if (wt.dirty.length) throw new Error('task worktree has uncommitted changes; only the reviewed commit can be integrated');
  return withLandLock(ctx, () => integrateLocked(ctx, wt.tip));
}

function integrateLocked(ctx, tip) {
  const { record, paths } = ctx;
  const baseRef = `refs/heads/${record.base}`;
  const baseHead = git(record.repo, ['rev-parse', baseRef]);
  const previous = readJsonOrNull(paths.integrated);
  if (previous?.tip === tip && git(record.repo, ['merge-base', '--is-ancestor', tip, baseHead], { allowFail: true }).status === 0) {
    return { already: true, tip, base: record.base, baseHead };
  }
  const acc = acceptance(ctx, tip);
  if (record.landChecks?.length) {
    const land = readCurrentCheck(paths, path.join(paths.checks, `${tip}.land.json`));
    if (!landChecksPassed(record, land, tip)) throw new Error(`land checks have not passed at ${tip}; run jstack check ${record.project}/${record.id} --land`);
  }
  if (!acc.accepted) throw new Error(`revision ${tip} is not accepted:\n  - ${acc.problems.join('\n  - ')}`);
  if (git(record.repo, ['merge-base', '--is-ancestor', baseHead, tip], { allowFail: true }).status !== 0) {
    throw baseMoved(record, taskBase(record, tip), baseHead, ` and is not contained in the reviewed tip ${tip}; run \`jstack drive ${record.project}/${record.id}\` to merge the base and re-run checks (or stop for a Lead on conflict)`);
  }
  // Re-read the tip immediately before the ref change: a revision that moved after review is refused.
  if (git(record.worktree, ['rev-parse', 'HEAD']) !== tip) throw new Error('task tip moved during integration; re-run status');
  const checkout = checkoutOf(record.repo, record.base);
  let method;
  if (checkout) {
    // git refuses a fast-forward that would overwrite local changes, so unrelated dirty work survives.
    const dirtyBefore = git(checkout, ['status', '--porcelain']);
    const problems = pinProblems(record);
    if (problems.length) throw new Error(problems.join('; '));
    const r = git(checkout, ['merge', '--ff-only', '--no-edit', tip], { allowFail: true });
    if (r.status !== 0) {
      const current = git(record.repo, ['rev-parse', baseRef]);
      if (current !== baseHead) throw baseMoved(record, baseHead, current);
      throw new Error(`fast-forward of ${record.base} in ${checkout} refused by git (nothing changed): ${(r.stderr || r.stdout).trim()}`);
    }
    method = `fast-forward in ${checkout}`;
    if (dirtyBefore) method += ' (pre-existing local changes preserved by git)';
  } else {
    const problems = pinProblems(record);
    if (problems.length) throw new Error(problems.join('; '));
    const r = git(record.repo, ['update-ref', '-m', `jstack integrate ${record.id}`, baseRef, tip, baseHead], { allowFail: true });
    if (r.status !== 0) {
      const current = git(record.repo, ['rev-parse', baseRef]);
      if (current !== baseHead) throw baseMoved(record, baseHead, current);
      throw new Error(`update of ${baseRef} refused by git: ${r.stderr.trim()}`);
    }
    method = 'ref update (base branch not checked out)';
  }
  const after = git(record.repo, ['rev-parse', baseRef]);
  if (after !== tip) throw new Error(`after integration ${record.base} is ${after}, expected ${tip}`);
  const result = { tip, base: record.base, previousBaseHead: baseHead, method, review: acc.review, at: now() };
  writeJsonAtomic(paths.integrated, result);
  // Plain task records carry no records-root location. Publish a locator for callers
  // outside this CLI environment without rewriting concurrent task configuration.
  writeJsonAtomic(integrationPointer(record), { file: paths.integrated });
  event(paths, 'integrated', result);
  return result;
}

export const integratedPath = (paths) => path.basename(paths.integrated);
