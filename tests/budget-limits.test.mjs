// Done check for jstack B2-4: run limits are set through a recorded command with the owner's reason,
// applied from the next run and never to an active one. Run from a jstack checkout: node --test <this file>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture, until, NANA } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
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

// Origin: B2-4, review 002 MUST 1: SIGKILL after task.json rename lost the budget event.
test('an interrupted event-first budget save is never replayed; stale lock stops writers and repeating finishes', T, () => {
  const f = fixture(['build-bug', 'review-sendback']);
  const taskFile = path.join(f.taskDir, 'task.json');
  const eventFile = path.join(f.taskDir, 'events.jsonl');
  const before = json(taskFile).budget;
  const taskBefore = readFileSync(taskFile, 'utf8');
  const hook = path.join(f.root, 'kill-after-save.mjs');
  writeFileSync(hook, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.renameSync;
fs.renameSync = function(a, b) {
  const result = rename(a, b);
  if (b === process.env.KILL_TASK) process.kill(process.pid, 'SIGKILL');
  return result;
};
const append = fs.appendFileSync;
fs.appendFileSync = function(file, ...args) {
  const result = append(file, ...args);
  if (file === process.env.KILL_TASK) process.kill(process.pid, 'SIGKILL');
  return result;
};
syncBuiltinESMExports();
`);
  const killed = (target, ...args) => spawnSync(process.execPath, ['--import', hook, NANA, ...args], {
    env: { ...f.env, KILL_TASK: target }, encoding: 'utf8', timeout: 120000,
  });
  const reason = 'owner: measured edit gaps justify fifteen minutes';
  const change = killed(eventFile, 'budget', 't1', '--no-progress-secs', '900', '--reason', reason);
  assert.equal(change.signal, 'SIGKILL');
  assert.equal(readFileSync(taskFile, 'utf8'), taskBefore, 'event published before task.json changes');
  const recorded = events(f).filter((e) => e.kind === 'budget');
  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0].before, before);
  assert.deepEqual(recorded[0].after, { ...before, noProgressSecs: 900 });
  assert.equal(recorded[0].reason, reason);
  const eventAfter = readFileSync(eventFile, 'utf8');
  for (const command of ['status', 'report', 'drive', 'build']) {
    const r = f.nana(command, 't1');
    assert.notEqual(r.code, 0, r.all);
    assert.ok(r.all.includes(taskFile), r.all);
    assert.match(r.all, /jstack budget proj\/t1/);
    assert.equal(readFileSync(taskFile, 'utf8'), taskBefore);
    assert.equal(readFileSync(eventFile, 'utf8'), eventAfter, 'readers never replay');
  }
  assert.equal(f.calls().length, 0);
  const lock = path.join(f.taskDir, 'write.lock');
  for (const args of [['budget', 't1', '--no-progress-secs', '900', '--reason', reason], ['check-change', 't1', '--reason', 'owner words']]) {
    const r = f.nana(...args);
    assert.notEqual(r.code, 0, r.all);
    assert.ok(r.all.includes(lock), r.all);
    assert.equal(readFileSync(taskFile, 'utf8'), taskBefore);
    assert.equal(readFileSync(eventFile, 'utf8'), eventAfter);
  }
  rmSync(lock);
  assert.equal(f.nana('budget', 't1', '--no-progress-secs', '900', '--reason', reason).code, 0);
  assert.equal(f.nana('status', 't1').code, 0);
  assert.equal(json(taskFile).budget.noProgressSecs, 900);
  assert.equal(events(f).filter((e) => e.kind === 'budget').at(-1).after.noProgressSecs, 900);
});

// Origin: B2-4, review 004 MUST 1: replacing the log erased a concurrent build-ended event.
test('budget recording preserves a concurrent supervisor event append', T, () => {
  const storeUrl = new URL('../lib/store.mjs', import.meta.url).href;
  {
    const f = fixture([]);
    const eventFile = path.join(f.taskDir, 'events.jsonl');
    const taskFile = path.join(f.taskDir, 'task.json');
    const before = readFileSync(eventFile, 'utf8');
    const hook = path.join(f.root, 'concurrent-event.mjs');
    const writer = `import { event } from ${JSON.stringify(storeUrl)};
event(${JSON.stringify({ events: eventFile, dir: f.taskDir })}, 'build-ended', { run: '001-build', outcome: 'completed', source: 'concurrent supervisor' });`;
    writeFileSync(hook, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
const rename = fs.renameSync, append = fs.appendFileSync;
let injected = false;
function inject(target) {
  if (target !== ${JSON.stringify(eventFile)} || injected) return;
  injected = true;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    ${JSON.stringify(writer)}
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
}
fs.renameSync = function(a, b) {
  inject(b);
  const result = rename(a, b);
  if (b === process.env.KILL_TASK) process.kill(process.pid, 'SIGKILL');
  return result;
};
fs.appendFileSync = function(file, ...args) { inject(file); return append(file, ...args); };
syncBuiltinESMExports();
`);
    const call = (args, kill = false) => spawnSync(process.execPath, ['--import', hook, NANA, ...args], {
      env: { ...f.env, ...(kill ? { KILL_TASK: taskFile } : {}) }, encoding: 'utf8', timeout: 120000,
    });
    const args = ['budget', 't1', '--command-wait-secs', '187', '--reason', 'owner: remote job latency'];
    const r = call(args);
    assert.equal(r.status, 0, r.stderr);
    const text = readFileSync(eventFile, 'utf8');
    assert.ok(text.startsWith(before), 'all earlier lines remain unchanged and in order');
    const added = text.slice(before.length).trim().split('\n').map(JSON.parse);
    assert.deepEqual(added.map(e => e.kind), ['build-ended', 'budget'], 'the concurrent append survives before the budget event');
    assert.equal(added[0].source, 'concurrent supervisor');
    assert.equal(added[1].after.commandWaitSecs, 187);
    assert.equal(f.nana('status', 't1').code, 0);
    assert.equal(readFileSync(eventFile, 'utf8'), text, 'a status read adds nothing');
  }
});
