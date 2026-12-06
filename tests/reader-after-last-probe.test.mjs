// Done check for jstack B3-1: the trace gate requires a reader after the last successful probe,
// not only after the first. Run from a jstack checkout: node --test <this file>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const FIXTURE = path.join(process.cwd(), 'tests', 'fixture');
const lib = await import(pathToFileURL(path.join(process.cwd(), 'lib', 'trace.mjs')).href);

function copy() {
  const dir = mkdtempSync(path.join(tmpdir(), 'b31-'));
  process.env.JSTACK_RECORDS = mkdtempSync(path.join(tmpdir(), 'b31-rec-'));
  cpSync(FIXTURE, dir, { recursive: true });
  const trace = path.join(dir, 'trace.md');
  lib.seedAnchor(trace);
  return { dir, trace, plan: path.join(dir, 'plan.md') };
}
const problems = (t) => lib.checkTrace(t.trace, t.plan).problems ?? [];
const ordering = (p) => p.filter((x) => /reader/i.test(x) && /probe/i.test(x));

test('must preserve: the fixture trace (reader after the last probe) passes', () => {
  const t = copy();
  const r = lib.checkTrace(t.trace, t.plan);
  assert.equal(r.ok, true, (r.problems ?? []).join('\n'));
});

test('a successful probe logged after the last reader fails the gate until a reader runs again', () => {
  const t = copy();
  writeFileSync(path.join(t.dir, 'probes.sh'), '#!/bin/sh\necho "q99: late round ok"\n');
  const p = lib.probeTrace(t.trace, 'sh probes.sh data');
  assert.equal(p.ok, true, JSON.stringify(p));
  const after = problems(t);
  assert.ok(ordering(after).length >= 1, `no problem names the reader running before the last probe:\n${after.join('\n')}`);
  // A new reader after that probe clears the ordering problem.
  const body = '## Re-derive\nx\n## Audit binding\nx\n## Recompute\nx\n## Bounded profile\nx\n## Spot-check L\nx\n\nGaps: 0\n';
  const read = lib.logReader(t.trace, { text: body, model: 'openai-codex/gpt-6.1-sol' });
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.deepEqual(ordering(problems(t)), [], problems(t).join('\n'));
});

test('must preserve: a failed probe after the last reader measures nothing and needs no new reader', () => {
  const t = copy();
  writeFileSync(path.join(t.dir, 'probes.sh'), '#!/bin/sh\necho "q99: broke"\nexit 3\n');
  const p = lib.probeTrace(t.trace, 'sh probes.sh data');
  assert.equal(p.ok, false);
  assert.deepEqual(ordering(problems(t)), [], problems(t).join('\n'));
});
