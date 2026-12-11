// Claims are citations, not acceptance gates or judgments about what a file proves.
import { appendFileSync, readFileSync, realpathSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { git, now, readJsonl, readJsonOrNull, readSuperseded, sha256 } from './store.mjs';

export const readClaims = (paths) => readJsonl(path.join(paths.dir, 'claims.jsonl'));

export function recordClaim(ctx, { outcome, cite, claim }) {
  if (!(ctx.record.outcomes ?? []).some((o) => o.id === outcome)) throw new Error(`unknown outcome ${outcome ?? '(missing)'}`);
  if (!claim?.trim()) throw new Error('claim must not be empty');
  if (!cite) throw new Error('claim needs --cite <file>');
  const root = realpathSync(ctx.paths.dir);
  const file = realpathSync(path.resolve(cite));
  const relative = path.relative(root, file);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !statSync(file).isFile()) {
    throw new Error('cited path must be a file inside this task’s records directory');
  }
  const entry = { outcome, claim: claim.trim(), cite: file, sha256: sha256(readFileSync(file)), tip: git(ctx.record.repo, ['rev-parse', `refs/heads/${ctx.record.branch}`]), at: now() };
  appendFileSync(path.join(root, 'claims.jsonl'), `${JSON.stringify(entry)}\n`);
  return entry;
}

// Resolve evidence against git, not the worktree-dependent status tip. A branch that
// moved since integration is a new task tip; an unchanged/deleted branch retains the land.
export function evidenceRevision({ record, paths }) {
  const branch = git(record.repo, ['rev-parse', '--verify', `refs/heads/${record.branch}^{commit}`], { allowFail: true });
  const branchTip = branch.status === 0 ? branch.stdout.trim() : null;
  const integrated = readJsonOrNull(paths.integrated);
  const cleaned = !branchTip && !integrated?.tip && readSuperseded({ record, paths })
    && readJsonl(paths.events).some((e) => e.kind === 'empty-twin-removed'
      && e.branch === record.branch && e.baseRev === record.baseRev && e.worktree === record.worktree);
  const target = integrated?.tip && (!branchTip || branchTip === integrated.tip) ? integrated.tip
    : branchTip ?? (cleaned ? record.baseRev : null);
  const revision = target && git(record.repo, ['rev-parse', '--verify', `${target}^{commit}`], { allowFail: true });
  if (!revision || revision.status !== 0) throw new Error('comparison revision unknown / not verified: no landed or task branch revision found in git');
  return revision.stdout.trim();
}

export function claimFacts(paths, tip) {
  if (!tip) throw new Error('comparison revision unknown / not verified');
  return readClaims(paths).map((c) => {
    let hash = null;
    try { hash = sha256(readFileSync(c.cite)); } catch { /* missing evidence is not unchanged */ }
    return { ...c, changed: hash !== c.sha256, stale: !c.tip || c.tip !== tip };
  });
}

// Use the acceptance-selected run, never a revision-only join (two reviews can share a tip).
export function lookedAt(review) {
  return (review?.end?.evidence ?? []).map((rel) => {
    const hashes = path.basename(rel).match(/(?<![a-zA-Z0-9])[a-fA-F0-9]{7,40}(?![a-zA-Z0-9])/g) ?? [];
    const revision = review.end.revision;
    return { path: path.join(review.dir, 'evidence', rel), review: review.name, revision,
      freshness: !hashes.length ? 'unknown' : hashes.every((h) => revision?.toLowerCase().startsWith(h.toLowerCase())) ? 'fresh' : 'stale' };
  });
}
