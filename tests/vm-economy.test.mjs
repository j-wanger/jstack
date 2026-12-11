import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { commandEnv } from '../lib/command-budget.mjs';
import { fixture } from './helpers.mjs';

const json = file => JSON.parse(readFileSync(file, 'utf8'));
const latest = f => json(path.join(f.taskDir, 'checks', `${f.wg('rev-parse', 'HEAD')}.json`));

test('budget shims support .mjs, .js and plain names beneath a module package', () => {
  const names = ['xcm.mjs', 'xcj.js', 'xcb'];
  const f = fixture([], { extra: names.flatMap(name => ['--command-budget', `${name}=2`]) });
  writeFileSync(path.join(f.root, 'package.json'), '{"type":"module"}\n');
  const bin = path.join(f.root, "real ' commands");
  const dir = path.join(f.taskDir, "run ' with spaces");
  mkdirSync(bin);
  for (const name of names) writeFileSync(path.join(bin, name), '#!/bin/sh\nprintf "arg:<%s>\\n" "$@"\nprintf "env:<%s>\\n" "$PROBE_ENV"\n/bin/cat\nexit 7\n', { mode: 0o755 });
  const env = commandEnv(json(path.join(f.taskDir, 'task.json')), dir,
    { ...f.env, PATH: `${bin}${path.delimiter}${f.env.PATH}`, PROBE_ENV: 'unchanged value' }, true);
  assert.equal(env.PATH.split(path.delimiter)[0], path.join(dir, 'command-shims'));
  assert.ok(!env.PATH.split(path.delimiter).includes(path.join(dir, 'command-counters')));
  assert.ok(names.every(name => existsSync(path.join(dir, 'command-counters', `${name}.shim.cjs`))));
  const argv = ['a b', '', "single'quote", '$literal'];
  for (const name of names) {
    for (let call = 1; call <= 3; call++) {
      const r = spawnSync(name, argv, { cwd: f.worktree, env, input: 'stdin\n', encoding: 'utf8' });
      assert.equal(r.status, call <= 2 ? 7 : 2, `${name} call ${call}: ${r.stderr}`);
      assert.equal(r.stdout, call <= 2 ? "arg:<a b>\narg:<>\narg:<single'quote>\narg:<$literal>\nenv:<unchanged value>\nstdin\n" : '');
      assert.equal(r.stderr, call <= 2 ? '' : `jstack: ${name} budget for this build is used (2 of 2); commit and finish your report\n`);
    }
  }
  const log = readFileSync(path.join(dir, 'commands.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(log.length, 9);
  for (const name of names) {
    const calls = log.filter(row => row.name === name);
    assert.deepEqual(calls.map(row => row.argv), [argv, argv, argv]);
    assert.deepEqual(calls.map(row => row.refused), [false, false, true]);
    assert.ok(calls.every(row => Number.isFinite(Date.parse(row.time))));
  }
});

test('checks fail fast without logs or reusable/red evidence for skipped commands; gate runs all', () => {
  const f = fixture([], { checks: ['test -f feature.txt', 'false', 'true'] });
  assert.equal(f.nana('check', 't1').code, 1);
  const c = latest(f);
  assert.equal(c.pass, false);
  assert.equal(c.reusable, false);
  for (const r of c.results.slice(1)) {
    assert.equal(r.skipped, 'an earlier check failed');
    assert.equal(r.log, undefined);
  }
  assert.equal(f.nana('gate', 't1').code, 0); // playbook none still records all base commands
  assert.equal(latest(f).results.length, 3);
  assert.equal(latest(f).results.some(r => r.skipped), false);
});

test('land checks run only at gate and accepted tips, failed land checks repair under build cap', () => {
  const f = fixture(['build-bug', 'review-land', 'build-fix', 'review-land'], {
    checks: ['test -f feature.txt'],
    extra: ['--land-check', "test -f feature.txt && ! grep -q BUG feature.txt"],
  });
  const r = f.nana('drive', 't1');
  assert.equal(r.code, 0, r.all);
  assert.equal(f.status().state, 'integrated');
  assert.equal(f.calls().filter(c => c.role === 'builder').length, 2);
  const records = readdirSync(path.join(f.taskDir, 'checks')).filter(n => n.endsWith('.record.json')).map(n => json(path.join(f.taskDir, 'checks', n)));
  assert.equal(records.filter(c => c.land).length, 2);
  assert.deepEqual(records.filter(c => c.land).map(c => c.pass).sort(), [false, true]);
  for (const c of records.filter(c => !c.land && c.revision !== f.status().baseRev)) assert.deepEqual(c.checks, ['test -f feature.txt']);
  assert.equal(f.status().landChecks.pass, true);
  assert.equal(JSON.parse(f.nana('report', 't1', '--json').out).landChecks.pass, true);
});

test('land checks must fail at base even without a playbook; no-land still obtains tip evidence', () => {
  const invalid = fixture([], { extra: ['--land-check', 'true'] });
  assert.equal(invalid.nana('gate', 't1').code, 1);
  assert.equal(invalid.calls().length, 0);
  const f = fixture(['build-ok', 'review-land'], { extra: ['--land-check', 'test -f feature.txt && true'] });
  const r = f.nana('drive', 't1', '--no-land');
  assert.equal(r.code, 0, r.all);
  assert.equal(f.status().landChecks.pass, true);
  assert.equal(existsSync(path.join(f.taskDir, 'integrated.json')), false);
  assert.match(r.out, /land checks: pass/);
});

test('manual land failure blocks direct integration and no-land acceptance under exhausted cap', () => {
  const f = fixture(['build-ok', 'review-land'], { extra: ['--land-check', 'false', '--max-builds', '1'] });
  const r = f.nana('drive', 't1', '--no-land');
  assert.equal(r.code, 1, r.all);
  assert.equal(existsSync(path.join(f.taskDir, 'integrated.json')), false);
  assert.equal(f.nana('integrate', 't1').code, 1);
  const manual = f.nana('check', 't1', '--land');
  assert.equal(manual.code, 1, manual.all);
  assert.equal(json(path.join(f.taskDir, 'checks', `${f.wg('rev-parse', 'HEAD')}.land.json`)).land, true);
});

test('direct integration refuses missing land evidence; manual land checks do not replace project evidence', () => {
  const f = fixture(['build-ok', 'review-land'], { extra: ['--land-check', 'test -f feature.txt && true'] });
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  assert.equal(f.nana('check', 't1').code, 0);
  const project = latest(f);
  assert.equal(f.nana('review', 't1', '--wait').code, 0);
  const refused = f.nana('integrate', 't1');
  assert.equal(refused.code, 1, refused.all);
  assert.match(refused.all, /land checks have not passed/);
  assert.equal(f.nana('check', 't1', '--land').code, 0);
  assert.deepEqual(latest(f), project);
  assert.equal(f.nana('integrate', 't1').code, 0);
});

test('budget wrappers preserve argv/stdin/exit, reset per build and count unlimited checks', () => {
  const f = fixture(['build-budget', 'build-budget'], { extra: ['--command-budget', 'budget-probe=2'], checks: ['budget-probe one; budget-probe two; budget-probe three'] });
  const bin = path.join(f.root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'budget-probe'), '#!/bin/sh\nprintf "arg:<%s>\\n" "$@"\n/bin/cat\nexit 7\n', { mode: 0o755 });
  f.env.PATH = `${bin}${path.delimiter}${f.env.PATH}`;
  for (let i = 0; i < 2; i++) {
    const r = f.nana('build', 't1', '--wait', '--message', 'exercise budget');
    assert.equal(r.code, 0, r.all);
    const calls = json(path.join(f.state, `budget-${i}.json`));
    assert.deepEqual(calls.map(c => c.code), [7, 7, 2]);
    assert.equal(calls[0].out, 'arg:<a b>\narg:<>\nstdin\n');
    assert.match(calls[2].err, /budget for this build is used \(2 of 2\)/);
  }
  assert.equal(f.nana('check', 't1').code, 1); // command exit 7 passes through, not a budget refusal
  assert.equal(latest(f).results[0].exit, 7);
  assert.deepEqual(latest(f).commandCounts, { 'budget-probe': 3 });
  const s = f.status();
  assert.equal(s.commands.builds.length, 2);
  assert.deepEqual(s.commands.totals['budget-probe'], { total: 7, builds: 4, checks: 3 });
  const report = f.nana('report', 't1');
  assert.match(report.out, /commands: budget-probe 7 \(builds 4, checks 3\)/);
});
