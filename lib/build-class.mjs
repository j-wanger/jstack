// Builder attribution and infrastructure evidence are independent of budget accounting.
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { git, readJsonlTolerant } from './store.mjs';

export function baseHead(record) {
  return git(record.repo, ['rev-parse', `refs/heads/${record.base}`], { allowFail: true }).stdout?.trim() || null;
}

export function attribution(r, record) {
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
export function infrastructureError(r) {
  if (!r.end || r.end.outcome === 'completed') return false;
  const start = Date.parse(r.run?.startedAt ?? r.run?.createdAt), end = Date.parse(r.end?.endedAt);
  const errors = Number.isFinite(start) && Number.isFinite(end) ? readJsonlTolerant(r.run?.sessionFile).filter((e) => {
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return false;
    const at = Date.parse(e.timestamp);
    return at >= start && at <= end && e.type === 'message' && e.message?.role === 'assistant';
  }).map((e) => e.message?.errorMessage ?? '').join('\n') : '';
  let report = '';
  try { report = readFileSync(path.join(r.dir, 'report.md'), 'utf8').split(/\r?\n/).find((line) => line.trim()) ?? ''; } catch {}
  if (r.end?.spawnError) return `spawn error: ${r.end.spawnError}`;
  const RX = /model upstream|upstream.*(?:fail|error)|unable to verify model access|auth(?:entication|orization)?(?:\s|[-_:]).*(?:fail|error|expired|invalid|denied)|(?:invalid|incorrect|expired|missing) (?:api key|token)|\b401\b|\bunauthorized\b|proxy.*(?:refus|error|fail)|ECONNREFUSED|rate.?limit|overloaded/i;
  return [errors, report, r.end?.error].join('\n').split('\n').find((l) => RX.test(l))?.trim().slice(0, 200) || false;
}

/** Why a build ended on an infrastructure cause (no Lead; drive stops; a re-drive re-runs it), or null. */
export function buildInfraCause(r) {
  const e = r?.end;
  if (!e || e.outcome === 'completed') return null;
  if (e.outcome === 'cancelled') return 'was cancelled';
  if (['no-progress', 'stalled', 'ceiling', 'spawn-failed'].includes(e.outcome)) return `ended ${e.outcome}${e.reason ? ` (${e.reason})` : ''}`;
  if (e.outcome === 'failed' && e.exitCode === 75) return 'ended with exit 75 (build-service refusal)';
  if (e.outcome === 'failed') { const m = infrastructureError(r); if (m) return `ended on an upstream/model error (${m})`; }
  return null;
}

/** Per-build facts for status and reports; budgets count run directories directly. */
export function buildFacts(runs, record) {
  return runs.filter((r) => r.name.endsWith('build')).map((r) => ({
    name: r.name, outcome: r.end?.outcome ?? 'running',
    builderCommits: attribution(r, record)?.length ?? 'unknown',
  }));
}
