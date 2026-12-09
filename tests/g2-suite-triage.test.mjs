// Origin: S-3a; G-2 cases 1-21 removed with triage. Controls retain the done/suite distinction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { setup, T, FIXED, run, status, runsOf, leadDirs, leadPrompt } from './s3a-fixture.mjs';
const triageFiles = (f) => readdirSync(path.join(f.taskDir, 'checks')).filter((n) => n.endsWith('.triage.json'));
const worktrees = (f) => execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: f.repo, encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => realpathSync(l.slice(9)));
const twoCheckouts = (f) => [realpathSync(f.repo), realpathSync(f.worktree)].sort();

test('control A (passes at base): a failing done check goes straight to repair with no triage and one suite run per tip', T, async () => {
  const { f, s } = setup({ kind: 'pass' }, ['build-ok', 'build-fix', 'review-land'], { done: 'grep -q fixed feature.txt' });
  const d = await run(f, 'drive', 't1');
  assert.equal((await status(f)).state, 'integrated', d.all);
  assert.equal(runsOf(f, 'build').length, 2);
  assert.deepEqual(triageFiles(f), [], 'no triage when the suite passes');
  assert.equal(s.log().length, 2, 'the suite ran once at each of the two tips, nothing extra');
  assert.deepEqual(worktrees(f).sort(), twoCheckouts(f), 'no checkout is left behind');
});

test('control B: a done check and a suite both red stop at the Lead, not automatic repair', T, async () => {
  const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-fix'], { done: 'grep -q fixed feature.txt', lead: ['park'] });
  const d = await run(f, 'drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.equal((await status(f)).state, 'changes-requested');
  assert.equal(runsOf(f, 'build').length, 1);
  assert.deepEqual(leadDirs(f), ['001-suite-red']);
  assert.ok(leadPrompt(f, '001-suite-red').includes(FIXED));
  assert.deepEqual(triageFiles(f), []);
  assert.equal(existsSync(path.join(f.taskDir, 'triage')), false);
  assert.equal(s.log().length, 1);
});
