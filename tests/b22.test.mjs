// Origin: B2-2
// Done check for jstack B2-2: a build is stopped only when it stops making progress, never at a fixed run time.
// Run from a jstack checkout: node --test <this file>. Uses that checkout's tests/helpers.mjs fixture and
// its own fake builder (fake-builder.mjs beside this file). Limits: no-progress window 3 s, command wait 8 s;
// the old build ceiling is set to 4 s and the old stall timer to 3 s, so either one still firing fails the check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { fixture, alive } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-builder.mjs');
chmodSync(FAKE, 0o755);
const T = { timeout: 180000 };
const W = 3, C = 8;

function run(mode) {
  const f = fixture([]);
  Object.assign(f.env, { JSTACK_PI: FAKE, B22_MODE: mode, B22_STATE: f.state, JSTACK_POLL_SECS: '0.2' });
  const file = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(rec.budget, { noProgressSecs: W, commandWaitSecs: C, buildSecs: 4, stallSecs: 3 });
  writeFileSync(file, JSON.stringify(rec, null, 2));
  const b = f.nana('build', 't1');
  assert.equal(b.code, 0, b.all);
  f.nana('wait', 't1');
  const dir = path.join(f.taskDir, 'runs', '001-build');
  const r = JSON.parse(readFileSync(path.join(dir, 'run.json'), 'utf8'));
  const e = JSON.parse(readFileSync(path.join(dir, 'end.json'), 'utf8'));
  const secs = (Date.parse(e.endedAt) - Date.parse(r.startedAt ?? r.createdAt)) / 1000;
  const childPid = existsSync(path.join(f.state, 'child.pid')) ? Number(readFileSync(path.join(f.state, 'child.pid'), 'utf8')) : null;
  return { f, e, secs, childPid, log: existsSync(path.join(dir, 'supervisor.log')) ? readFileSync(path.join(dir, 'supervisor.log'), 'utf8') : '' };
}

test('a build that keeps committing past the old ceiling is not stopped', T, () => {
  const { e, secs, log } = run('commits');
  assert.equal(e.outcome, 'completed', `outcome ${e.outcome} after ${secs}s\n${log}`);
  assert.ok(secs > 4, `ran ${secs}s, past the old 4 s ceiling`);
  assert.equal(e.commits.length, 10);
});

test('a build that keeps changing uncommitted content is not stopped', T, () => {
  const { e, secs, log } = run('edits');
  assert.equal(e.outcome, 'completed', `outcome ${e.outcome} after ${secs}s\n${log}`);
  assert.ok(secs > 4);
});

test('a build that is busy (CPU, session writes) without progress is stopped after the window, keeping its work', T, () => {
  const { f, e, secs, log } = run('busy');
  assert.equal(e.outcome, 'no-progress', `outcome ${e.outcome} after ${secs}s\n${log}`);
  assert.ok(secs >= W && secs < W + 6, `stopped after ${secs}s`);
  assert.equal(e.commits.length, 1, 'the commit is kept');
  assert.equal(readFileSync(path.join(f.worktree, 'scratch.txt'), 'utf8'), 'kept uncommitted\n', 'the uncommitted change is kept');
  assert.ok(e.dirty.some((d) => d.includes('scratch.txt')));
});

test('a build waiting on a live child (a job client) is not stopped while the child lives', T, () => {
  const { e, secs, log } = run('waiting-child');
  assert.equal(e.outcome, 'completed', `outcome ${e.outcome} after ${secs}s\n${log}`);
  assert.ok(secs > 6);
});

test('once the child exits and the window passes with no progress, the build is stopped', T, () => {
  const { e, secs, log } = run('child-then-idle');
  assert.equal(e.outcome, 'no-progress', `outcome ${e.outcome} after ${secs}s\n${log}`);
  assert.ok(secs >= 1.5 + W - 0.5 && secs < 1.5 + W + 6, `stopped after ${secs}s`);
  assert.equal(e.commits.length, 1);
});

test('a child that outlives the command wait limit is stopped, and so is the build', T, () => {
  const { e, secs, childPid, log } = run('child-outlives');
  assert.equal(e.outcome, 'no-progress', `outcome ${e.outcome} after ${secs}s\n${log}`);
  assert.ok(secs >= C - 0.5 && secs < C + W + 6, `stopped after ${secs}s`);
  assert.ok(childPid && !alive(childPid), 'the child was stopped with the build');
});
