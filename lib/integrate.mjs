// Local integration of exactly the accepted revision. Informed by nana-pi nana-land.mjs
// (b0ed1491): fail closed, bind review evidence to the exact tip, refuse when the base moved, and
// never touch unrelated work. Not carried: GitHub CI reads, issue posting, memory generation.
import * as path from 'node:path';
import { event, git, now, readJsonOrNull, readLock, pinProblems, writeJsonAtomic } from './store.mjs';
import { worktreeState } from './runs.mjs';
import { acceptance } from './status.mjs';

function checkoutOf(repo, branch) {
  const listed = git(repo, ['worktree', 'list', '--porcelain']).split('\n');
  let current = null;
  for (const line of listed) {
    if (line.startsWith('worktree ')) current = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return current;
  }
  return null;
}

export function integrate(ctx) {
  const { record, paths } = ctx;
  if (readLock(paths)) throw new Error('task has an active or unrecovered run; refusing to integrate');
  const wt = worktreeState(record);
  if (wt.branch !== record.branch) throw new Error(`task worktree is on ${wt.branch || '(detached)'}, expected ${record.branch}`);
  if (wt.dirty.length) throw new Error('task worktree has uncommitted changes; only the reviewed commit can be integrated');
  const tip = wt.tip;
  const baseRef = `refs/heads/${record.base}`;
  const baseHead = git(record.repo, ['rev-parse', baseRef]);
  const previous = readJsonOrNull(paths.integrated);
  if (previous?.tip === tip && git(record.repo, ['merge-base', '--is-ancestor', tip, baseHead], { allowFail: true }).status === 0) {
    return { already: true, tip, base: record.base, baseHead };
  }
  const acc = acceptance(ctx, tip);
  if (!acc.accepted) throw new Error(`revision ${tip} is not accepted:\n  - ${acc.problems.join('\n  - ')}`);
  if (git(record.repo, ['merge-base', '--is-ancestor', baseHead, tip], { allowFail: true }).status !== 0) {
    throw new Error(`${record.base} moved to ${baseHead} and is not contained in the reviewed tip ${tip}; run \`jstack drive ${record.project}/${record.id}\` to merge the base and re-run checks (or stop for a Lead on conflict)`);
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
    if (r.status !== 0) throw new Error(`fast-forward of ${record.base} in ${checkout} refused by git (nothing changed): ${(r.stderr || r.stdout).trim()}`);
    method = `fast-forward in ${checkout}`;
    if (dirtyBefore) method += ' (pre-existing local changes preserved by git)';
  } else {
    const problems = pinProblems(record);
    if (problems.length) throw new Error(problems.join('; '));
    const r = git(record.repo, ['update-ref', '-m', `jstack integrate ${record.id}`, baseRef, tip, baseHead], { allowFail: true });
    if (r.status !== 0) throw new Error(`update of ${baseRef} refused (base moved concurrently?): ${r.stderr.trim()}`);
    method = 'ref update (base branch not checked out)';
  }
  const after = git(record.repo, ['rev-parse', baseRef]);
  if (after !== tip) throw new Error(`after integration ${record.base} is ${after}, expected ${tip}`);
  const result = { tip, base: record.base, previousBaseHead: baseHead, method, review: acc.review, at: now() };
  writeJsonAtomic(paths.integrated, result);
  event(paths, 'integrated', result);
  return result;
}

export const integratedPath = (paths) => path.basename(paths.integrated);
