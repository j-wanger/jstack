// Report only. A Lead instruction is neither a review verdict nor evidence that a repair worked.
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { sha256 } from './store.mjs';
import { leadMessageFor } from './lead.mjs';
import { readFindings } from './verdict.mjs';

const directive = /^[\s*_-]*(?:\d+\.[\s*_]*)?(FIX|WAIVE|DISPUTE|STRIKE) MUST ([1-9]\d*)\**:\s*\S/;
const confirmed = /^NOTE [1-9]\d*: MUST ([1-9]\d*) (fixed|closed):\s*\S/;

function reviewText(review) {
  try {
    const text = readFileSync(path.join(review.dir, 'review.md'), 'utf8');
    if (sha256(text) === review.end.outputSha256) return text;
  } catch { /* unavailable evidence cannot confirm a repair */ }
  return null;
}

export function reviewDispositions(runs, leads, tip, verifiedRun) {
  const reviews = runs.filter(r => r.name.endsWith('review') && r.end?.outcome === 'completed');
  const sources = reviews.filter(r => r.end.verdict === 'SEND-BACK');
  if (!sources.length) return [];

  // Only the current verified review may confirm an earlier finding. Historical records
  // identified their source by SHA alone, which is insufficient after same-tip re-reviews.
  const current = reviews.find(r => r.name === verifiedRun && r.end.revision === tip && r.end.verdict === 'LAND');
  const prior = current?.run?.confirmationOf
    ? reviews.slice(0, reviews.indexOf(current)).filter(r => r.end.verdict === 'SEND-BACK') : [];
  const previous = prior.filter(s => s.end.revision === current.run.confirmationOf
    && (current.run.confirmationRun === undefined || current.run.confirmationRun === s.name));
  const origin = previous.length === 1 && previous[0] === prior.at(-1) ? previous[0] : null;
  const confirmations = origin ? (reviewText(current) ?? '').split(/\r?\n/).map(l => confirmed.exec(l)).filter(Boolean) : [];

  return sources.flatMap(source => {
    const revision = source.end.revision;
    const call = leadMessageFor(leads, source);
    const directions = (call?.body ?? '').split(/\r?\n/).map(line => directive.exec(line)).filter(Boolean);
    const text = reviewText(source);
    const musts = (text === null ? source.end.findings ?? [] : readFindings(text)).filter(f => f.cls === 'MUST');
    return musts.map(({ n, text: finding }) => {
      const unique = text !== null && Number.isSafeInteger(n) && n > 0 && musts.filter(f => f.n === n).length === 1;
      const orders = directions.filter(m => Number(m[2]) === n);
      const instructions = orders.map(m => m.input);
      const label = unique && orders.length === 1 ? orders[0][1] : null;
      const action = label && label !== 'STRIKE' ? label : 'unclear';
      const matches = confirmations.filter(m => Number(m[1]) === n);
      const note = unique && source === origin && matches.length === 1 ? matches[0] : null;
      // A same-tip re-review can close a dispute, but cannot prove a code change.
      const confirmation = note && (note[2] !== 'fixed' || revision !== tip)
        ? { run: current.name, revision: tip, kind: note[2], evidence: note.input } : null;
      return { run: source.name, revision, n, finding, action, instructions, confirmation };
    });
  });
}
