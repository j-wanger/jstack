// Origin: failure observed in run 002-review and reproduced during this repair:
// a legacy repeated --check was accepted because its red suite entry lost its positional role.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fixture } from '../helpers.mjs';

test('legacy repeated --check keeps its red second entry as a suite check', { timeout: 120000 }, () => {
  const f = fixture(['build-ok', 'review-land'], {
    checks: ['test -f feature.txt', 'test -f feature.txt', 'true'],
    extra: ['--playbook', 'feature'],
  });
  const file = `${f.taskDir}/task.json`;
  const record = JSON.parse(readFileSync(file, 'utf8'));
  delete record.doneChecks;
  writeFileSync(file, JSON.stringify(record));
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'base-gate', d.all);
  assert.match(d.out, /the base is already red: `test -f feature.txt`/);
  assert.deepEqual(f.calls(), []);
});
