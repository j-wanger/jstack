import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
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

test('a path inside an option or a pytest node id counts; an absolute path inside the worktree does not', T, () => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'jstack-checks-')));
  const nodeDir = path.join(outside, 'node'); const optDir = path.join(outside, 'opt');
  mkdirSync(nodeDir); mkdirSync(optDir);
  writeFileSync(path.join(nodeDir, 'check_p.py'), '# node-id oracle\n');
  writeFileSync(path.join(optDir, 'spec.json'), '{"oracle": "option form"}\n');
  const done = `true ${path.join(nodeDir, 'check_p.py')}::test_a --spec=${path.join(optDir, 'spec.json')}`;
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-land'], { lead: ['build'], checks: [done] });
  // The worktree path is known only after start: add a done check naming a file inside it.
  const taskFile = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(taskFile, 'utf8'));
  const inside = `test -f ${path.join(f.worktree, 'README.md')}`;
  rec.checks.push(inside); rec.doneChecks = [done, inside];
  writeFileSync(taskFile, JSON.stringify(rec, null, 2));
  f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated');
  const [call] = f.leadCalls();
  const dirs = call.args.flatMap((a, i) => (call.args[i - 1] === '--add-dir' ? [a] : []));
  assert.deepEqual(dirs, [nodeDir, optDir], 'no --add-dir for the worktree file');
  assert.match(call.args[1], /node-id oracle/);
  assert.match(call.args[1], /option form/);
});
