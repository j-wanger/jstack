// Origin: owner request 2026-12-02: "most of it re-running the same test suite over and over. Small batches of
// related fixes should be fast." Recorded: in the five base-merge tasks each task's base check re-ran the full
// suite on the exact commit the previous task had just checked at its tip (~/run3-archive/jstack-records).
// Done check for task suite-once: across two tasks in a row, drive runs a suite command once per distinct tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fixture } from '../helpers.mjs';
const T = { timeout: 120000 };

test('a second task starting from the first task\'s landed tip does not re-run the suite on that tree', T, () => {
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'jstack-suite-log-')), 'suite.log');
  const suite = `git rev-parse 'HEAD^{tree}' >> '${log}'`;
  const f = fixture(['build-ok', 'review-land', 'build-ok', 'review-land'], { checks: ['test -f feature.txt', suite], extra: ['--playbook', 'feature'] });
  const d1 = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d1.all);
  const landed = f.g('rev-parse', 'main');
  const s2 = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't2', '--no-data', 'fixture', '--no-harm', 'suite reuse fixture, not a judge sensitivity test', '--playbook', 'feature', '--no-min-cases', 'existing reuse fixture', '--check', 'grep -q "feature 2" feature.txt', '--check', suite);
  assert.equal(s2.code, 0, s2.all);
  const d2 = f.nana('drive', 't2');
  assert.match(d2.out, /landed/, d2.all);
  assert.notEqual(f.g('rev-parse', 'main'), landed, 't2 landed a new tip');
  const trees = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  // base of t1, tip of t1 (= base of t2), tip of t2
  assert.equal(new Set(trees).size, 3, `three distinct trees were checked: ${trees.join(', ')}`);
  assert.deepEqual(trees.length, 3, `the suite ran once per distinct tree, not again at t2's base:\n${trees.join('\n')}\n${d2.all}`);
});

test('a failed suite result is not reused: the next task re-runs it', T, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jstack-suite-flaky-'));
  const log = path.join(dir, 'suite.log');
  // fails on its first run only
  const suite = `git rev-parse 'HEAD^{tree}' >> '${log}'; test "$(wc -l < '${log}')" -gt 1`;
  const f = fixture(['build-ok', 'review-land'], { checks: ['test -f feature.txt', suite], extra: ['--playbook', 'feature'] });
  const d1 = f.nana('drive', 't1');
  assert.match(d1.out, /base is already red/, d1.all);
  const s2 = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't2', '--no-data', 'fixture', '--no-harm', 'suite reuse fixture, not a judge sensitivity test', '--playbook', 'feature', '--no-min-cases', 'existing reuse fixture', '--check', 'test -f feature.txt', '--check', suite);
  assert.equal(s2.code, 0, s2.all);
  const d2 = f.nana('drive', 't2');
  assert.doesNotMatch(d2.out, /base is already red/, `t2 re-ran the suite at the same base instead of reusing t1's failure:\n${d2.all}`);
});
