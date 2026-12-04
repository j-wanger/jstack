import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './helpers.mjs';
import * as runs from '../lib/runs.mjs';

const T = { timeout: 90000 };

test('a commit-nudge build that commits nothing does not use a build slot; the budget line says so', T, () => {
  const f = fixture(['build-ok-dirty', 'build-discard', 'review-sendback', 'build-fix', 'review-land'], { lead: ['build'], extra: ['--max-builds', '2'] });
  const d = f.nana('drive', 't1');
  assert.deepEqual(f.calls().map((c) => c.mode), ['build-ok-dirty', 'build-discard', 'review-sendback', 'build-fix', 'review-land'], d.all);
  assert.match(f.calls()[1].args.at(-1), /left uncommitted changes/);
  assert.equal(f.status().state, 'integrated', d.all);
  const r = JSON.parse(f.nana('report', 't1', '--json').out);
  assert.equal(r.budget.builds, '2/2');
  assert.equal(r.budget.nudgeExempt, '002-build');
  assert.match(f.nana('report', 't1').out, /budget used: builds 2\/2 \(nudge build 002-build committed nothing; not counted\)/);
});

test('the nudge exemption applies once per task, only to a completed nudge build with no commit', () => {
  const b = (name, run, end) => ({ name, run, end: end && { outcome: 'completed', ...end } });
  const list = [
    b('001-build', {}, { commits: [] }), // an ordinary build with no commit still counts
    b('002-review', {}, {}),
    b('003-build', { nudge: true }, { commits: ['a1'] }), // a nudge that committed counts
    b('004-build', { nudge: true }, { outcome: 'stalled', commits: [] }), // a failed or stalled nudge counts
    b('005-build', { nudge: true }, { commits: [] }), // exempt
    b('006-build', { nudge: true }, { commits: [] }), // a second empty nudge counts
    b('007-build', { nudge: true }, undefined), // not ended: counts
  ];
  assert.deepEqual(runs.buildsUsed(list), { used: 5, nudgeExempt: '005-build' });
  assert.deepEqual(runs.buildsUsed(list.slice(0, 4)), { used: 3, nudgeExempt: null });
});

test('drive nudges even when the dirty build used the last slot', T, () => {
  const f = fixture(['build-ok-dirty', 'build-discard', 'review-land'], { extra: ['--max-builds', '1'] });
  const d = f.nana('drive', 't1');
  assert.deepEqual(f.calls().map((c) => c.mode), ['build-ok-dirty', 'build-discard', 'review-land'], d.all);
  assert.doesNotMatch(d.out, /budget exhausted/);
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(JSON.parse(f.nana('report', 't1', '--json').out).budget.builds, '1/1');
});
