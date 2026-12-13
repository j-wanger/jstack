import { existsSync, readdirSync } from 'node:fs';
import * as path from 'node:path';
import { readCurrentCheck, sha256 } from './store.mjs';

export function latestCases(paths) {
  if (!existsSync(paths.checks)) return null;
  const records = readdirSync(paths.checks).filter((f) => f.endsWith('.record.json') && !f.includes('.triage.'))
    .map((f) => readCurrentCheck(paths, path.join(paths.checks, f))).filter(Boolean)
    .sort((a, b) => a.ranAt.localeCompare(b.ranAt));
  // A separate landing check must not replace the coverage count with 0/0.
  const latest = records.at(-1);
  if (!latest) return null;
  return records.findLast(r => r.revision === latest.revision && r.casePhase !== false)?.doneCases ?? null;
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
const caseLine = /^\s*(?:#\s+)?(ok|FAIL)\s+\[(pos|neg)\]/;
export const emptyCases = () => ({ pos: { ok: 0, FAIL: 0 }, neg: { ok: 0, FAIL: 0 } });
// Use temporary digests to match labels across commands without retaining log text.
// A failure always wins for the same case.
const labels = () => ({ pos: {}, neg: {} });
function merge(into, kind, id, verdict) {
  if (into[kind][id] !== 'FAIL') into[kind][id] = verdict;
}
function totals(ids) {
  const counts = emptyCases();
  for (const kind of ['pos', 'neg']) for (const verdict of Object.values(ids[kind])) counts[kind][verdict]++;
  return counts;
}
const space = b => b === 32 || (b >= 9 && b <= 13);
export function caseEvidence(bytes) {
  const caseIds = labels();
  let unlabeledFailure = false;
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(0x0a, start);
    const end = newline === -1 ? bytes.length : newline;
    // Decode just the prefix, even on enormous lines. Hash the full label bytes.
    const prefix = bytes.subarray(start, Math.min(end, start + 64 * 1024)).toString('utf8');
    const match = caseLine.exec(prefix);
    if (match) {
      let first = start + Buffer.byteLength(match[0]);
      let last = end;
      while (first < last && space(bytes[first])) first++;
      while (first < last && space(bytes[last - 1])) last--;
      if (first < last) merge(caseIds, match[2], sha256(bytes.subarray(first, last)), match[1]);
      else if (match[1] === 'FAIL') unlabeledFailure = true;
    }
    start = end + 1;
  }
  return { cases: totals(caseIds), caseIds, ...(unlabeledFailure ? { unlabeledFailure } : {}) };
}
export const countBufferCases = bytes => caseEvidence(bytes).cases;
export const countCases = log => countBufferCases(Buffer.from(log));
export const caseTotal = (counts, kind) => counts[kind].ok + counts[kind].FAIL;
export function sumCases(results, entries, include = () => true) {
  const ids = labels();
  results.forEach((r, i) => {
    if (entries[i].role !== 'done' || !include(entries[i]) || !r.caseIds) return;
    for (const kind of ['pos', 'neg']) {
      for (const [id, verdict] of Object.entries(r.caseIds[kind])) merge(ids, kind, id, verdict);
    }
  });
  return totals(ids);
}
export function caseProblem(counts, minimum) {
  if (!minimum || ['pos', 'neg'].every((k) => caseTotal(counts, k) >= minimum[k])) return null;
  return `done checks declare ${caseTotal(counts, 'pos')} [pos] and ${caseTotal(counts, 'neg')} [neg] cases; this task needs pos=${minimum.pos}, neg=${minimum.neg}`;
}
export const caseText = (counts) => `done cases: ${caseTotal(counts, 'pos')} pos / ${caseTotal(counts, 'neg')} neg`;
