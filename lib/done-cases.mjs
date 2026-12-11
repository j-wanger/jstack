import { existsSync, readdirSync } from 'node:fs';
import * as path from 'node:path';
import { readCurrentCheck } from './store.mjs';

export function latestCases(paths) {
  if (!existsSync(paths.checks)) return null;
  return readdirSync(paths.checks).filter((f) => f.endsWith('.record.json') && !f.includes('.triage.'))
    .map((f) => readCurrentCheck(paths, path.join(paths.checks, f))).filter(Boolean)
    .sort((a, b) => a.ranAt.localeCompare(b.ranAt)).at(-1)?.doneCases ?? null;
}

// Case evidence belongs to one execution, never to a log tail or an earlier rerun.
export function caseDecision(min, waiver, playbook) {
  if (min !== undefined && waiver !== undefined) throw new Error('use exactly one of --min-cases pos=N,neg=M or --no-min-cases "<why>"');
  if (waiver !== undefined && !waiver.trim()) throw new Error('--no-min-cases needs a reason');
  if (min === undefined) {
    if (['feature', 'bug-fix'].includes(playbook) && waiver === undefined) throw new Error('start needs exactly one of --min-cases pos=N,neg=M or --no-min-cases "<why>"');
    return null;
  }
  const match = /^pos=(\d+),neg=(\d+)$/.exec(min);
  const pos = Number(match?.[1]), neg = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(pos) || !Number.isSafeInteger(neg) || !(pos || neg)) throw new Error('--min-cases needs pos=N,neg=M: whole numbers, at least one above 0');
  return { pos, neg };
}
export const emptyCases = () => ({ pos: { ok: 0, FAIL: 0 }, neg: { ok: 0, FAIL: 0 } });
export function countCases(log) {
  const counts = emptyCases();
  for (const line of log.split('\n')) {
    const match = /^\s*(ok|FAIL)\s+\[(pos|neg)\]/.exec(line);
    if (match) counts[match[2]][match[1]]++;
  }
  return counts;
}
export const caseTotal = (counts, kind) => counts[kind].ok + counts[kind].FAIL;
export function sumCases(results, entries) {
  const counts = emptyCases();
  results.forEach((r, i) => {
    if (entries[i].role !== 'done') return;
    for (const kind of ['pos', 'neg']) for (const outcome of ['ok', 'FAIL']) counts[kind][outcome] += r.cases?.[kind]?.[outcome] ?? 0;
  });
  return counts;
}
export function caseProblem(counts, minimum) {
  if (!minimum || ['pos', 'neg'].every((k) => caseTotal(counts, k) >= minimum[k])) return null;
  return `done checks declare ${caseTotal(counts, 'pos')} [pos] and ${caseTotal(counts, 'neg')} [neg] cases; this task needs pos=${minimum.pos}, neg=${minimum.neg} cases required`;
}
export const caseText = (counts) => `done cases: ${caseTotal(counts, 'pos')} pos / ${caseTotal(counts, 'neg')} neg`;
