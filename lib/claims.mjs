// Claims are citations, not acceptance gates or judgments about what a file proves.
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { git, now, readJsonl, readJsonOrNull, readSuperseded, sha256 } from './store.mjs';

import { compareWords } from './plan.mjs';

export const readClaims = (paths) => readJsonl(path.join(paths.dir, 'claims.jsonl'));

export function recordClaim(ctx, { outcome, promise, cite, claim }) {
  if (promise !== undefined) {
    if (outcome !== undefined) throw new Error('claim needs either --outcome or --promise, not both');
    const available = (ctx.record.promises ?? []).filter((p) => !p.cut);
    const matched = available.find((p) => compareWords(p.text) === compareWords(promise));
    if (!matched) throw new Error(`unknown or cut promise "${promise}"; task promises: ${(ctx.record.promises ?? []).map((p) => `"${p.text}"${p.cut ? ' (cut)' : ''}`).join('; ') || 'none'}`);
    promise = matched.text;
  } else if (!(ctx.record.outcomes ?? []).some((o) => o.id === outcome)) throw new Error(`unknown outcome ${outcome ?? '(missing)'}`);
  if (!claim?.trim()) throw new Error('claim must not be empty');
  if (!cite) throw new Error('claim needs --cite <file>');
  const source = path.resolve(cite);
  const refuseView = (file) => {
    if (path.basename(file).toLowerCase() === 'summary.md') {
      throw new Error('SUMMARY.md is a view; cite the file it summarises instead');
    }
  };
  refuseView(source);
  const root = realpathSync(ctx.paths.dir);
  const file = realpathSync(source);
  refuseView(file); // A differently named symlink to the view is still circular evidence.
  const inside = (file) => {
    const relative = path.relative(root, file);
    return !!relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const external = !inside(file);
  const fd = openSync(file, 'r');
  let bytes;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('cited path must be a regular file');
    if (!external) bytes = readFileSync(fd);
    else {
      // Bound the read too: a live log can grow after stat. Hash and write the same snapshot.
      const cap = 52428800;
      const tooBig = () => { throw new Error(`outside citation exceeds the ${cap}-byte (50 MiB) limit`); };
      if (stat.size > cap) tooBig();
      const chunks = [];
      let size = 0;
      while (true) {
        const chunk = Buffer.alloc(Math.min(65536, cap + 1 - size));
        const n = readSync(fd, chunk, 0, chunk.length, null);
        if (!n) break;
        size += n;
        if (size > cap) tooBig();
        chunks.push(chunk.subarray(0, n));
      }
      bytes = Buffer.concat(chunks, size);
    }
  } finally { closeSync(fd); }
  // Finish validation (including git) before creating any evidence files.
  const entry = { ...(promise !== undefined ? { promise } : { outcome }), claim: claim.trim(), cite: file, sha256: sha256(bytes), tip: git(ctx.record.repo, ['rev-parse', `refs/heads/${ctx.record.branch}`]), at: now() };
  if (!external) {
    appendFileSync(path.join(root, 'claims.jsonl'), `${JSON.stringify(entry)}\n`);
    return entry;
  }
  const copies = path.join(root, 'evidence', 'claims');
  mkdirSync(copies, { recursive: true });
  if (!inside(realpathSync(copies))) throw new Error('claim evidence folder must be inside this task’s records');
  entry.copiedFrom = source;
  entry.cite = path.join(realpathSync(copies), `${randomUUID()}-${path.basename(source)}`);
  const copyFd = openSync(entry.cite, 'wx'); // Never overwrite an earlier claim's evidence.
  try {
    try { writeFileSync(copyFd, bytes); } finally { closeSync(copyFd); }
    appendFileSync(path.join(root, 'claims.jsonl'), `${JSON.stringify(entry)}\n`);
  } catch (error) {
    unlinkSync(entry.cite); // A refused claim must not leave a partial or orphaned copy.
    throw error;
  }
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
    const stale = c.tip !== tip;
    const changed = hash === null || hash !== c.sha256;
    return { ...c, changed, stale, unavailable: hash === null, current: !changed && !stale };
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
