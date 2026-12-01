// Origin: task done check for computed base merges and conflict stops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';
const T = { timeout: 90000 };

function acceptedFixture(lead = []) {
  const f = fixture(['build-ok', 'review-land'], { lead });
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  const s = f.status();
  assert.equal(s.state, 'accepted', JSON.stringify(s));
  return { f, reviewed: s.tip };
}

test('base moved cleanly under an accepted task: drive merges, re-runs checks, keeps the review, lands', T, () => {
  const { f, reviewed } = acceptedFixture();
  writeFileSync(path.join(f.repo, 'other.txt'), 'other\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'main moved');
  const newBase = f.g('rev-parse', 'main');
  assert.equal(f.status().state, 'base-moved');
  const d = f.nana('drive', 't1');
  const s = f.status();
  assert.equal(s.state, 'integrated', `${d.all}\n${JSON.stringify(s)}`);
  const tip = f.g('rev-parse', 'main');
  assert.deepEqual(f.g('rev-parse', `${tip}^1`, `${tip}^2`).split('\n'), [reviewed, newBase], 'the task branch merged the new base into the reviewed tip');
  assert.equal(f.g('rev-parse', `${tip}^{tree}`), f.g('merge-tree', '--write-tree', reviewed, newBase), 'merged tree is the computed merge');
  assert.ok(existsSync(path.join(f.repo, 'other.txt')) && existsSync(path.join(f.repo, 'feature.txt')));
  assert.equal(f.calls().length, 2, 'no new build or review was spent');
  assert.equal(f.leadCalls().length, 0, 'a clean merge is not a judgment stop');
  const checks = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
  assert.equal(checks.pass, true, 'checks were re-run at the merged tip');
});

test('a merged tip whose tree is not the computed merge does not keep the review', T, () => {
  const { f, reviewed } = acceptedFixture();
  writeFileSync(path.join(f.repo, 'other.txt'), 'other\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'main moved');
  f.wg('merge', '-q', '--no-ff', '--no-edit', 'main');
  writeFileSync(path.join(f.worktree, 'sneaked.txt'), 'unreviewed\n'); f.wg('add', 'sneaked.txt'); f.wg('commit', '-q', '--amend', '--no-edit');
  assert.equal(f.wg('rev-parse', 'HEAD^1'), reviewed);
  assert.equal(f.nana('check', 't1').code, 0);
  const s = f.status();
  assert.notEqual(s.state, 'accepted', JSON.stringify(s));
  assert.notEqual(s.state, 'base-moved', JSON.stringify(s));
  assert.notEqual(f.nana('integrate', 't1').code, 0);
});

test('a base change that conflicts is a Lead stop; nothing is merged or landed', T, () => {
  const { f, reviewed } = acceptedFixture(['park']);
  writeFileSync(path.join(f.repo, 'feature.txt'), 'main side\n'); f.g('add', 'feature.txt'); f.g('commit', '-q', '-m', 'main conflicts');
  const base = f.g('rev-parse', 'main');
  const d = f.nana('drive', 't1');
  assert.match(d.out, /decided PARK|parked/, d.all);
  assert.equal(f.leadCalls().length, 1);
  assert.match(f.leadCalls()[0].args.join(' '), /conflict/i);
  assert.match(f.leadCalls()[0].args.join(' '), /feature\.txt/);
  assert.equal(f.wg('rev-parse', 'HEAD'), reviewed, 'the task branch is unchanged');
  assert.equal(f.g('rev-parse', 'main'), base, 'nothing landed');
  assert.equal(f.calls().length, 2);
});
