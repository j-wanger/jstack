import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';

const T = { timeout: 90000 };

// A done check that logs each revision it runs at, outside the worktree, and prints a marker.
function counted() {
  const log = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), 'jstack-gate-'))), 'runs.log');
  const check = `echo base-probe-output; git rev-parse HEAD >> ${log}; test -f feature.txt`;
  const runsAt = (rev) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => l === rev).length : 0);
  return { check, runsAt };
}

test('gate runs the base checks once, prints each done check\'s exit and tail, and drive reuses it', T, () => {
  const c = counted();
  const f = fixture(['build-ok', 'review-land'], { checks: [c.check, 'test -f README.md'], extra: ['--playbook', 'feature'] });
  const baseRev = f.status().baseRev;
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 0, g.all);
  assert.match(g.out, /done FAIL \(exit 1/, 'the done check fails at base, as a feature check must');
  assert.match(g.out, /base-probe-output/, 'the log tail is printed, so a wrong-reason failure is visible');
  assert.match(g.out, /suite pass/);
  assert.equal(c.runsAt(baseRev), 1);
  const d = f.nana('drive', 't1');
  assert.match(d.out, /reused from `jstack gate`/, d.all);
  assert.equal(c.runsAt(baseRev), 1, 'drive does not run the base checks a second time');
  assert.equal(f.status().state, 'integrated', d.all);
});

test('drive runs the base checks again when the declared checks changed after gate', T, () => {
  const c = counted();
  const f = fixture(['build-ok', 'review-land'], { checks: [c.check, 'test -f README.md'], extra: ['--playbook', 'feature'] });
  const baseRev = f.status().baseRev;
  assert.equal(f.nana('gate', 't1').code, 0);
  const taskFile = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(taskFile, 'utf8'));
  rec.checks.push('test -f AGENTS.md');
  writeFileSync(taskFile, JSON.stringify(rec, null, 2));
  const d = f.nana('drive', 't1');
  assert.doesNotMatch(d.out, /reused from `jstack gate`/);
  assert.equal(c.runsAt(baseRev), 2, 'a different check list is not covered by the gate record');
  assert.equal(f.status().state, 'integrated', d.all);
});

test('gate stops a done check that already passes at base, and drive does not build', T, () => {
  const f = fixture(['build-ok', 'review-land'], { checks: ['test -f README.md'], extra: ['--playbook', 'feature'] });
  const g = f.nana('gate', 't1');
  assert.notEqual(g.code, 0);
  assert.match(g.out, /already passes at base/);
  assert.match(g.out, /done pass \(exit 0/);
  assert.equal(f.status().state, 'base-gate');
  f.nana('drive', 't1');
  assert.equal(f.calls().length, 0);
});

test('drive runs the base checks again when a done-check file outside the worktree changed after gate', T, () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'jstack-gate-file-')));
  const check = path.join(dir, 'check.sh');
  writeFileSync(check, 'echo ImportError; exit 1\n');
  const f = fixture(['build-ok', 'review-land'], { checks: [`sh ${check}`, 'test -f README.md'], extra: ['--playbook', 'feature'] });
  assert.equal(f.nana('gate', 't1').code, 0);
  writeFileSync(check, 'exit 0\n');
  const d = f.nana('drive', 't1');
  assert.doesNotMatch(d.out, /reused from `jstack gate`/, d.all);
  assert.match(d.out, /already passes at base/, d.all);
  assert.equal(f.calls().length, 0, 'a stale gate failure does not start a build');
});

test('drive does not reuse the gate record once the worktree is dirty', T, () => {
  const c = counted();
  const f = fixture(['build-ok', 'review-land'], { checks: [c.check, 'test -f README.md'], extra: ['--playbook', 'feature'] });
  assert.equal(f.nana('gate', 't1').code, 0);
  writeFileSync(path.join(f.worktree, 'stray.txt'), 'x\n');
  const d = f.nana('drive', 't1');
  assert.doesNotMatch(d.out, /reused from `jstack gate`/, d.all);
  assert.match(d.all, /uncommitted changes/, d.all);
  assert.equal(f.calls().length, 0);
});
