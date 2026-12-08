// One source for build attribution, classification and charge. Missing evidence is not equality.
import { closeSync, lstatSync, openSync, readFileSync, readlinkSync, readSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as path from 'node:path';
import { git, readJsonl, readJsonlTolerant, readCurrentCheck } from './store.mjs';

// Same content identity as B2-2's contentProbe, without its polling cache. Includes deletions,
// modes, symlink targets and untracked bytes; streams large files rather than buffering them.
export function dirtyFingerprint(cwd) {
  try {
    const raw = (args) => {
      const r = git(cwd, args, { allowFail: true });
      if (r.status !== 0) throw new Error('git probe failed');
      return r.stdout;
    };
    const names = [...new Set((raw(['diff', 'HEAD', '--name-only', '-z', '--no-renames', '--']) +
      raw(['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean))].sort();
    const hash = createHash('sha256');
    for (const name of names) {
      let digest;
      try {
        const st = lstatSync(path.join(cwd, name));
        const h = createHash('sha256');
        h.update(String(st.mode));
        if (st.isSymbolicLink()) h.update(readlinkSync(path.join(cwd, name)));
        else if (st.isFile()) {
          const fd = openSync(path.join(cwd, name), 'r'), buf = Buffer.allocUnsafe(128 * 1024);
          try { let n; while ((n = readSync(fd, buf, 0, buf.length, null))) h.update(buf.subarray(0, n)); }
          finally { closeSync(fd); }
        }
        digest = h.digest('hex');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        digest = 'deleted';
      }
      hash.update(JSON.stringify([name, digest]));
    }
    return hash.digest('hex');
  } catch { return null; }
}

export function baseHead(record) {
  return git(record.repo, ['rev-parse', `refs/heads/${record.base}`], { allowFail: true }).stdout?.trim() || null;
}

// Drive's progress mark: commit, completed review, check result, or owner decision.
export function buildEvidence(paths, tip) {
  const reviews = readJsonl(paths.events).filter((e) => e.kind === 'review-ended' && e.outcome === 'completed' && e.endTip === tip).length;
  return JSON.stringify([tip, reviews, readCurrentCheck(paths, path.join(paths.checks, `${tip}.json`))?.ranAt ?? null,
    readJsonl(path.join(paths.dir, 'decisions.jsonl')).filter((d) => d.by === 'owner').length]);
}

function attribution(r, record) {
  const { run, end } = r;
  if (!end) return null;
  // Without a base snapshot, old newly-reachable history is not proof of authorship.
  if (record?.repo && run?.startTip && end.endTip && end.baseHead) {
    const result = git(record.repo, ['rev-list', end.endTip, `^${run.startTip}`, `^${end.baseHead}`], { allowFail: true });
    if (result.status === 0) return result.stdout.split('\n').filter(Boolean);
  }
  if (Array.isArray(end.commits) && end.commits.length === 0) return [];
  return null;
}

// Read only session error fields, never tool results, and never errors from an earlier use of
// a continued session. Only a failed run's first report line can supply report evidence:
// ordinary DONE prose about auth/rate-limit behavior is not an infrastructure failure.
function infrastructureError(r) {
  if (!r.end || r.end.outcome === 'completed') return false;
  const start = Date.parse(r.run?.startedAt ?? r.run?.createdAt), end = Date.parse(r.end?.endedAt);
  const errors = Number.isFinite(start) && Number.isFinite(end) ? readJsonlTolerant(r.run?.sessionFile).filter((e) => {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return false;
    const at = Date.parse(e.timestamp);
    return at >= start && at <= end && e.type === 'message' && e.message?.role === 'assistant';
  }).map((e) => e.message?.errorMessage ?? '').join('\n') : '';
  let report = '';
  try { report = readFileSync(path.join(r.dir, 'report.md'), 'utf8').split(/\r?\n/).find((line) => line.trim()) ?? ''; } catch {}
  return Boolean(r.end?.spawnError) || /model upstream|upstream.*(?:fail|error)|unable to verify model access|auth(?:entication|orization)?(?:\s|[-_:]).*(?:fail|error|expired|invalid|denied)|(?:invalid|incorrect|expired|missing) (?:api key|token)|\b401\b|\bunauthorized\b|proxy.*(?:refus|error|fail)|ECONNREFUSED|rate.?limit|overloaded/i.test([errors, report, r.end?.error].join('\n'));
}

export function classifyBuilds(runs, record = null) {
  const builds = runs.filter((r) => r.name.endsWith('build'));
  let nudgeExempt = null;
  return builds.map((r, i) => {
    const { run = {}, end } = r;
    const commits = attribution(r, record);
    const builderCommits = commits?.length ?? 'unknown';
    const contentSame = run.startFingerprint != null && end?.dirtyFingerprint != null
      ? run.startFingerprint === end.dirtyFingerprint
      : run.startFingerprint === undefined && end?.dirtyFingerprint === undefined
        && Array.isArray(run.startDirty) && run.startDirty.length === 0 && Array.isArray(end?.dirty) && end.dirty.length === 0 ? true : null;
    let tipSame = run.startTip && end?.endTip ? run.startTip === end.endTip : null;
    // A fast-forward consisting solely of base history leaves no builder work. A reset or a
    // divergent rewrite is not a free infrastructure failure just because rev-list is empty.
    if (tipSame === false && commits?.length === 0 && record?.repo && end.baseHead) {
      tipSame = git(record.repo, ['merge-base', '--is-ancestor', run.startTip, end.endTip], { allowFail: true }).status === 0
        && git(record.repo, ['merge-base', '--is-ancestor', end.endTip, end.baseHead], { allowFail: true }).status === 0;
    }
    const noChange = tipSame === true && contentSame === true && commits?.length === 0;
    const prev = builds[i - 1];
    const repeated = noChange && prev?.run?.startTip === prev?.end?.endTip && prev?.end?.endTip === run.startTip
      && prev?.run?.startFingerprint != null && prev.run.startFingerprint === prev.end?.dirtyFingerprint
      && prev.end.dirtyFingerprint === run.startFingerprint;
    // A moved tip may be imported base history. Without attribution, neither a repair nor
    // partial progress is established (especially for older ceiling/stall records).
    let cls = 'unknown', charge = 1;
    if (end) {
      if (noChange && infrastructureError(r)) { cls = 'infrastructure'; charge = 0; }
      else if (repeated) cls = 'repetition';
      else if (commits?.length > 0 && ['no-progress', 'ceiling', 'stalled', 'failed', 'spawn-failed', 'cancelled', 'interrupted'].includes(end.outcome)) cls = 'partial-progress';
      else if (noChange && end.outcome === 'completed' && end.reportVerdict === 'DONE') {
        cls = 'evidence-only';
        const next = builds[i + 1];
        if (end.evidenceMark != null && end.evidenceMark === next?.run?.startEvidenceMark
          && next.run.startTip === end.endTip && next.run.startFingerprint === end.dirtyFingerprint) charge = 0;
      } else if (commits !== null && (commits.length > 0 || contentSame === false || tipSame === false)) cls = 'repair';
      else if (noChange) cls = 'no-change';
    }
    // Preserve the existing single completed, commit-less nudge exemption, including old records.
    const nudge = !nudgeExempt && run.nudge && end?.outcome === 'completed' && Array.isArray(end.commits) && end.commits.length === 0;
    if (nudge) { nudgeExempt = r.name; charge = 0; }
    return { name: r.name, class: cls, charge, builderCommits, builderCommitShas: commits, nudgeExempt: nudge ? r.name : null };
  });
}
