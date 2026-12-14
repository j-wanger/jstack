// Origin: S-3d recovery after an interrupted check leaves a file in place of jstack-repro.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { lockHolder } from '../lib/store.mjs';
import { fixture } from './helpers.mjs';

function setup(t) {
  const f = fixture([], { checks: ['test -f README.md'] });
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const repro = path.join(f.worktree, 'jstack-repro');
  const aside = path.join(path.dirname(f.worktree), '.t1.jstack-repro-aside');
  const lock = path.join(f.taskDir, 'checks.lock');
  writeFileSync(repro, 'crashed check output');
  return { f, repro, aside, lock };
}

test('check offers recovery when a file blocks the original probes after an interruption', (t) => {
  const { f, repro, aside, lock } = setup(t);
  mkdirSync(aside);
  writeFileSync(path.join(aside, 'notes'), 'builder evidence');
  const result = f.nana('check', 't1');
  assert.notEqual(result.code, 0);
  assert.equal(existsSync(lock), false);
  assert.equal(readFileSync(repro, 'utf8'), 'crashed check output');
  assert.equal(readFileSync(path.join(aside, 'notes'), 'utf8'), 'builder evidence');
  const command = result.all.match(/`(mkdir -p [^`]+)`/)?.[1];
  assert.ok(command, result.all);
  execFileSync('/bin/sh', ['-c', command], { cwd: f.worktree });
  assert.equal(readFileSync(path.join(repro, 'notes'), 'utf8'), 'builder evidence');
  const checks = path.join(f.taskDir, 'checks', f.wg('rev-parse', 'HEAD'));
  const [run] = readdirSync(checks);
  assert.equal(readFileSync(path.join(checks, run, 'jstack-repro'), 'utf8'), 'crashed check output');
  const retry = f.nana('check', 't1');
  assert.equal(retry.code, 0, retry.all);
});

test('a jstack-repro file without an aside still blocks checks as uncommitted work', (t) => {
  const { f, repro, lock } = setup(t);
  const result = f.nana('check', 't1');
  assert.notEqual(result.code, 0);
  assert.match(result.all, /\?\? jstack-repro/);
  assert.equal(existsSync(lock), false);
  assert.equal(readFileSync(repro, 'utf8'), 'crashed check output');
});

test('a live checks lock takes precedence over recovery advice', (t) => {
  const { f, aside, lock } = setup(t);
  mkdirSync(aside);
  const held = JSON.stringify({ run: 'checks live', holder: lockHolder() });
  writeFileSync(lock, held);
  const result = f.nana('check', 't1');
  assert.notEqual(result.code, 0);
  assert.match(result.all, /checks are already running/);
  assert.doesNotMatch(result.all, /jstack-repro-aside/);
  assert.equal(readFileSync(lock, 'utf8'), held);
});
