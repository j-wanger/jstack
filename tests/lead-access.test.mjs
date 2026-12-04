import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';

const T = { timeout: 90000 };

test('the Lead gets read access to done-check files outside the worktree, and their text inline', T, () => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'jstack-checks-')));
  const doneDir = path.join(outside, 'done'); const suiteDir = path.join(outside, 'suite');
  mkdirSync(doneDir); mkdirSync(suiteDir);
  writeFileSync(path.join(doneDir, 'check_feature.sh'), '# oracle: counts feature lines in feature.txt\ntest -f feature.txt\n');
  writeFileSync(path.join(suiteDir, 'suite.sh'), '# suite marker\ntrue\n');
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-land'], {
    lead: ['build'],
    checks: [`sh ${path.join(doneDir, 'check_feature.sh')} README.md`, `sh '${path.join(suiteDir, 'suite.sh')}'`],
  });
  f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated');
  const [call] = f.leadCalls();
  const dirs = call.args.flatMap((a, i) => (call.args[i - 1] === '--add-dir' ? [a] : []));
  assert.deepEqual(dirs, [doneDir], 'one directory per outside done-check file; none for suite checks or worktree files');
  assert.match(call.args[1], /oracle: counts feature lines in feature\.txt/, 'the file text is in the prompt as a fallback');
  assert.ok(call.args[1].includes(path.join(doneDir, 'check_feature.sh')));
  assert.doesNotMatch(call.args[1], /suite marker/);
  assert.equal(call.cwd, f.worktree);
});
