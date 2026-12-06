// Repro for jstack B2-0: the trace gate cannot pass with jstack's own reader, and loops.
// Fixture: batch 2's real trace (second log) as of 2026-12-06 17:37Z, copied read-only.
// Run from a jstack checkout: node --test <this file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const FIXTURE = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixture');
const lib = await import(pathToFileURL(path.join(process.cwd(), 'lib', 'trace.mjs')).href);

function copy() {
  const dir = mkdtempSync(path.join(tmpdir(), 'b20-'));
  process.env.JSTACK_RECORDS = mkdtempSync(path.join(tmpdir(), 'b20-rec-'));
  cpSync(FIXTURE, dir, { recursive: true });
  const trace = path.join(dir, 'trace.md');
  lib.seedAnchor(trace);
  return { dir, trace, plan: path.join(dir, 'plan.md') };
}
const problems = (t) => lib.checkTrace(t.trace, t.plan).problems ?? [];

test('jstack reader output with numbered headings and a bolded Gaps line is accepted as finished', () => {
  const p = problems(copy());
  assert.deepEqual(p.filter((x) => /heading; the reader did not do every step|"Gaps: <n>" line/.test(x)), [], p.join('\n'));
});

test('open rows that carry a default and quote no result do not demand a new probe after a later commit', () => {
  const p = problems(copy());
  assert.deepEqual(p.filter((x) => /no successful probe ran after its prediction was committed/.test(x)), [], p.join('\n'));
});

test('the real batch 2 trace passes the gate once those two defects are fixed', () => {
  const t = copy();
  const r = lib.checkTrace(t.trace, t.plan);
  assert.equal(r.ok, true, (r.problems ?? []).join('\n'));
});

test('trace commit refuses a row id the gate cannot read back (OPEN-C1 reads as C1)', () => {
  const t = copy();
  const text = readFileSync(t.trace, 'utf8').replace('| RD36 |', '| OPEN-C9 |');
  writeFileSync(t.trace, text);
  const r = lib.commitTrace(t.trace);
  assert.equal(r.ok, false, 'commit accepted OPEN-C9');
  assert.match((r.problems ?? []).join('\n'), /OPEN-C9/);
});

// Must preserve: the gate still refuses what it should.
test('must preserve: a row that quotes a result no probe printed still fails', () => {
  const t = copy();
  writeFileSync(t.trace, readFileSync(t.trace, 'utf8').replace('`q7: ceiling builds 7 ran_secs min 3600.04 max 3600.194`', '`q7: ceiling builds 9 ran_secs min 1 max 2`'));
  assert.ok(problems(t).some((x) => /Q7/.test(x)), 'a fabricated result passed');
});

test('must preserve: an open row with a backticked result committed after the last probe still needs a probe', () => {
  const t = copy();
  writeFileSync(t.trace, readFileSync(t.trace, 'utf8').replace('default: B2-5 brief states both classes', '`EVIDENCE_ONLY_COMPLETED 6`'));
  assert.ok(problems(t).some((x) => /RD21/.test(x)), 'an unmeasured quoted result passed');
});

test('must preserve: a reader output with a step missing still fails', () => {
  const t = copy();
  const f = path.join(t.dir, 'trace.md.readers', '001.md');
  writeFileSync(f, readFileSync(f, 'utf8').replace(/^## 4\. Bounded profile$/m, '## 4. Skipped'));
  assert.ok(problems(t).some((x) => /Bounded profile/.test(x)), 'a reader output missing a step passed');
});
