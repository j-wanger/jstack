import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';

const T = { timeout: 90000 };

// status: a failed build does not hide newer acceptance evidence at the same tip.

test('checks and a LAND review after a failed build at the same tip are accepted, and drive lands (run 6b P8)', T, () => {
  const f = fixture(['build-ok', 'exit-nonzero', 'review-land']);
  f.nana('build', 't1', '--wait');
  const tip = f.status().tip;
  f.nana('build', 't1', '--wait', '--message', 'gather evidence');
  const failed = f.status();
  assert.equal(failed.state, 'failed');
  assert.equal(failed.tip, tip);
  assert.equal(f.nana('check', 't1').code, 0);
  assert.equal(f.status().state, 'ready-for-review', 'a passing re-check after a commit-less failure opens review');
  f.nana('review', 't1', '--wait');
  const s = f.status();
  assert.equal(s.state, 'accepted', JSON.stringify(s));
  assert.ok(s.notes.some((n) => n.includes('002-build')), s.notes.join('\n'));
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(f.g('rev-parse', 'main'), tip);
  assert.equal(f.leadCalls().length, 0);
});

test('a failed build with no evidence newer than it stays failed', T, () => {
  const f = fixture(['build-ok', 'review-land', 'exit-nonzero']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  assert.equal(f.status().state, 'accepted');
  f.nana('build', 't1', '--wait', '--message', 'gather evidence');
  assert.equal(f.status().state, 'failed');
});

test('a review after the failed build at another revision does not count', T, () => {
  const f = fixture(['build-ok', 'exit-nonzero', 'review-land']);
  f.nana('build', 't1', '--wait');
  const tip = f.status().tip;
  f.nana('build', 't1', '--wait', '--message', 'gather evidence');
  // The review is of a later commit; the worktree then returns to the failed build's tip.
  f.wg('commit', '-q', '--allow-empty', '-m', 'other revision');
  f.nana('review', 't1', '--wait');
  f.wg('reset', '-q', '--hard', tip);
  // No passing re-check: a review at another revision cannot open this tip.
  const s = f.status();
  assert.equal(s.tip, tip);
  assert.equal(s.state, 'failed', JSON.stringify(s));
});

test('a failed build that moved the tip leaves the new tip failed, even with checks and a review after it', T, () => {
  const f = fixture(['build-ok', 'review-land', 'build-commit-fail', 'review-land']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  const reviewed = f.status().tip;
  f.nana('build', 't1', '--wait', '--message', 'one more change');
  const moved = f.status();
  assert.notEqual(moved.tip, reviewed);
  assert.equal(moved.state, 'failed');
  f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  assert.equal(f.status().state, 'failed');
});

test('uncommitted changes after a failed build still block newer evidence', T, () => {
  const f = fixture(['build-ok', 'exit-nonzero', 'review-land']);
  f.nana('build', 't1', '--wait'); f.nana('build', 't1', '--wait', '--message', 'gather evidence');
  f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  assert.equal(f.status().state, 'accepted');
  writeFileSync(path.join(f.worktree, 'stray.txt'), 'x\n');
  assert.equal(f.status().state, 'failed');
});

test('checks recorded before the failed build do not count, even with a later LAND review', T, () => {
  const f = fixture(['build-ok', 'exit-nonzero', 'review-land']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1');
  f.nana('build', 't1', '--wait', '--message', 'gather evidence');
  assert.equal(f.status().state, 'failed');
  f.nana('review', 't1', '--wait');
  assert.equal(f.status().state, 'failed', JSON.stringify(f.status()));
});

test('after a failed build, a LAND review and checks, drive merges a moved base and still lands', T, () => {
  const f = fixture(['build-ok', 'exit-nonzero', 'review-land']);
  f.nana('build', 't1', '--wait');
  const reviewed = f.status().tip;
  f.nana('build', 't1', '--wait', '--message', 'gather evidence');
  f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  assert.equal(f.status().state, 'accepted');
  writeFileSync(path.join(f.repo, 'other.txt'), 'other\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'main moved');
  const newBase = f.g('rev-parse', 'main');
  assert.equal(f.status().state, 'base-moved');
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  const tip = f.g('rev-parse', 'main');
  assert.deepEqual(f.g('rev-parse', `${tip}^1`, `${tip}^2`).split('\n'), [reviewed, newBase]);
  assert.equal(f.calls().length, 3, 'no new build or review was spent');
});

const moveBase = (f, name) => { writeFileSync(path.join(f.repo, name), `${name}\n`); f.g('add', name); f.g('commit', '-q', '-m', `main moved (${name})`); };

test('after a failed build, evidence survives two base merges by drive, and drive lands', T, () => {
  const f = fixture(['build-ok', 'exit-nonzero', 'review-land']);
  f.nana('build', 't1', '--wait');
  f.nana('build', 't1', '--wait', '--message', 'gather evidence');
  f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  moveBase(f, 'one.txt');
  f.nana('drive', 't1', '--no-land');
  assert.equal(f.status().state, 'accepted', JSON.stringify(f.status()));
  moveBase(f, 'two.txt');
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(f.leadCalls().length, 0, d.all);
  assert.equal(f.calls().length, 3, 'no new build or review was spent');
});

test('a commit on top of the drive base merge after a failed build stays failed', T, () => {
  const f = fixture(['build-ok', 'exit-nonzero', 'review-land']);
  f.nana('build', 't1', '--wait');
  f.nana('build', 't1', '--wait', '--message', 'gather evidence');
  f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  moveBase(f, 'one.txt');
  f.nana('drive', 't1', '--no-land');
  assert.equal(f.status().state, 'accepted');
  writeFileSync(path.join(f.worktree, 'extra.txt'), 'x\n'); f.wg('add', 'extra.txt'); f.wg('commit', '-q', '-m', 'hand commit');
  f.nana('check', 't1');
  assert.equal(f.status().state, 'failed', JSON.stringify(f.status()));
});
