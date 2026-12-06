// Done check for jstack B2-4: run limits are set through a recorded command with the owner's reason,
// applied from the next run and never to an active one. Run from a jstack checkout: node --test <this file>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture, until } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const events = (f) => readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const LIMITS = [
  ['--no-progress-secs', 'noProgressSecs', 1234, 'build'],
  ['--command-wait-secs', 'commandWaitSecs', 2345, 'build'],
  ['--session-max-bytes', 'sessionMaxBytes', 7777777, 'build'],
  ['--review-secs', 'reviewSecs', 999, 'review'],
  ['--stall-secs', 'stallSecs', 321, 'review'],
];

test('each limit is set by command with a reason, recorded before/after, and the next run uses it', T, () => {
  const f = fixture(['build-bug', 'review-sendback']);
  const taskBefore = readFileSync(path.join(f.taskDir, 'task.json'), 'utf8');
  for (const [opt, key, value] of LIMITS) {
    const r = f.nana('budget', 't1', opt, String(value), '--reason', `owner 2026-12-06: set ${key}`);
    assert.equal(r.code, 0, `${opt}: ${r.all}`);
    const e = events(f).filter((x) => x.kind === 'budget').at(-1);
    assert.equal(e.reason, `owner 2026-12-06: set ${key}`, `${opt}: the event carries the reason`);
    assert.equal(e.after[key], value, `${opt}: after value`);
    assert.notEqual(e.before[key], value, `${opt}: before value differs`);
  }
  assert.notEqual(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'), taskBefore);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  assert.equal(f.nana('review', 't1', '--wait').code, 0);
  const build = json(path.join(f.taskDir, 'runs', '001-build', 'run.json'));
  const review = json(path.join(f.taskDir, 'runs', '002-review', 'run.json'));
  assert.equal(build.noProgressSecs, 1234);
  assert.equal(build.commandWaitSecs, 2345);
  assert.equal(build.sessionMaxBytes, 7777777);
  assert.equal(review.maxSecs, 999, 'review seconds reach the review run');
  assert.equal(review.stallSecs, 321);
});

test('bad values, a missing reason and a build-seconds limit are refused, and nothing is recorded', T, () => {
  const f = fixture(['build-ok']);
  const task = readFileSync(path.join(f.taskDir, 'task.json'), 'utf8');
  for (const args of [['--no-progress-secs', '0', '--reason', 'r'], ['--command-wait-secs', '-5', '--reason', 'r'], ['--session-max-bytes', 'abc', '--reason', 'r'], ['--review-secs', '600'], ['--build-secs', '600', '--reason', 'r']]) {
    const r = f.nana('budget', 't1', ...args);
    assert.notEqual(r.code, 0, `${args.join(' ')} must be refused`);
  }
  assert.equal(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'), task);
  assert.equal(events(f).filter((x) => x.kind === 'budget').length, 0);
});

test('a limit changed during an active build does not change that build', T, async () => {
  const f = fixture(['hang']);
  const b = f.nana('build', 't1');
  assert.equal(b.code, 0, b.all);
  const runFile = path.join(f.taskDir, 'runs', '001-build', 'run.json');
  await until(() => existsSync(runFile) && json(runFile).supervisorPid);
  const before = json(runFile).noProgressSecs;
  assert.ok(before, 'the build records its no-progress window');
  f.nana('budget', 't1', '--no-progress-secs', '600', '--reason', 'owner: shorter window');
  assert.equal(json(runFile).noProgressSecs, before, 'the active run keeps its limit');
  f.nana('cancel', 't1');
});
