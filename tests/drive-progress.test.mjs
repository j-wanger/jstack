import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';

const T = { timeout: 90000 };
const decisions = (f) => readFileSync(path.join(f.taskDir, 'decisions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// drive's repair guard: progress at an unchanged tip is more than a new commit.

test('a repair that reports DONE with no commit, then a new SEND-BACK review at the same tip, goes to a Lead (run 6b P8)', T, () => {
  const f = fixture(['build-partial', 'build-nothing', 'review-sendback'], { lead: ['build', 'park'] });
  const d = f.nana('drive', 't1');
  assert.deepEqual(f.calls().map((c) => c.mode), ['build-partial', 'build-nothing', 'review-sendback'], d.all);
  assert.deepEqual(decisions(f).map((x) => [x.stop, x.decision]), [['builder-stopped', 'BUILD'], ['send-back', 'PARK']], d.all);
  assert.doesNotMatch(d.out, /diagnose or replan/);
});

test('an evidence-only repair that reports DONE with no commit goes back to the Lead, whose re-review lands (run 6b B2)', T, () => {
  const f = fixture(['build-ok', 'review-sendback', 'build-nothing', 'review-land'], { lead: ['build', 'review'] });
  const d = f.nana('drive', 't1');
  assert.deepEqual(f.calls().map((c) => c.mode), ['build-ok', 'review-sendback', 'build-nothing', 'review-land'], d.all);
  assert.deepEqual(decisions(f).map((x) => x.decision), ['BUILD', 'REVIEW']);
  assert.equal(f.status().state, 'integrated', d.all);
});

test('two repairs in a row at one tip with nothing new in between stop; the second is never started', T, () => {
  const f = fixture(['build-ok', 'review-sendback', 'build-nothing', 'build-nothing'], { lead: ['build', 'build'] });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.match(d.out, /drive: stopped — two repairs in a row at \w+ with nothing new in between/, d.all);
  assert.deepEqual(f.calls().map((c) => c.mode), ['build-ok', 'review-sendback', 'build-nothing']);
  assert.deepEqual(decisions(f).map((x) => x.decision), ['BUILD', 'BUILD']);
  assert.equal(f.status().state, 'changes-requested');
});

test('a repair that changes nothing and does not report DONE still stops before another Lead call', T, () => {
  const f = fixture(['build-ok', 'review-sendback', 'empty'], { lead: ['build', 'build'] });
  const d = f.nana('drive', 't1');
  assert.match(d.out, /drive: stopped — the last repair made no new commit/, d.all);
  assert.deepEqual(f.calls().map((c) => c.mode), ['build-ok', 'review-sendback', 'empty']);
  assert.equal(f.leadCalls().length, 1);
});

test('a new completed review at the tip after a no-commit repair is progress, so the next repair may start (review count in the mark)', T, () => {
  const f = fixture(['build-ok', 'review-sendback', 'build-nothing', 'review-sendback', 'build-ok', 'review-land'], { lead: ['build', 'review', 'build'] });
  const d = f.nana('drive', 't1');
  assert.equal(f.calls().length, 6, d.all);
  assert.equal(f.status().state, 'integrated', d.all);
  assert.doesNotMatch(d.out, /two repairs in a row/);
});
