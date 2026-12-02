// Origin: task done check for computed base merges and conflict stops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';
const T = { timeout: 90000 };
const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();

function acceptedFixture(lead = []) {
  const f = fixture(['build-ok', 'review-land'], { lead });
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  const s = f.status();
  assert.equal(s.state, 'accepted', JSON.stringify(s));
  return { f, reviewed: s.tip };
}

test('base moved cleanly under an accepted task: drive merges, re-runs checks, keeps the review, lands', T, () => {
  const { f, reviewed } = acceptedFixture();
  writeFileSync(path.join(f.repo, 'other.txt'), 'other\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'main moved');
  const newBase = f.g('rev-parse', 'main');
  assert.equal(f.status().state, 'base-moved');
  const d = f.nana('drive', 't1');
  const s = f.status();
  assert.equal(s.state, 'integrated', `${d.all}\n${JSON.stringify(s)}`);
  const tip = f.g('rev-parse', 'main');
  assert.deepEqual(f.g('rev-parse', `${tip}^1`, `${tip}^2`).split('\n'), [reviewed, newBase], 'the task branch merged the new base into the reviewed tip');
  assert.equal(f.g('rev-parse', `${tip}^{tree}`), f.g('merge-tree', '--write-tree', reviewed, newBase), 'merged tree is the computed merge');
  assert.ok(existsSync(path.join(f.repo, 'other.txt')) && existsSync(path.join(f.repo, 'feature.txt')));
  assert.equal(f.calls().length, 2, 'no new build or review was spent');
  assert.equal(f.leadCalls().length, 0, 'a clean merge is not a judgment stop');
  const checks = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
  assert.equal(checks.pass, true, 'checks were re-run at the merged tip');
});

test('D1: a concurrent task commit survives the base merge, and a held run lock prevents merging', T, () => {
  const { f, reviewed } = acceptedFixture();
  writeFileSync(path.join(f.repo, 'other.txt'), 'other\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'base moved');
  const base = f.g('rev-parse', 'main');
  const lock = path.join(f.taskDir, 'run.lock');
  writeFileSync(lock, JSON.stringify({ run: 'another-holder' }));
  const held = f.nana('drive', 't1');
  assert.equal(f.wg('rev-parse', 'HEAD'), reviewed);
  assert.equal(f.wg('status', '--porcelain'), '');
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).run, 'another-holder');
  rmSync(lock);

  const shimDir = path.join(f.root, 'shim'); mkdirSync(shimDir);
  const shim = path.join(shimDir, 'git');
  const raced = path.join(f.root, 'raced');
  const observedLock = path.join(f.root, 'observed-lock');
  writeFileSync(shim, `#!${process.execPath}\nimport { existsSync, writeFileSync } from 'node:fs';\nimport { spawnSync } from 'node:child_process';\nconst args = process.argv.slice(2);\nconst real = ${JSON.stringify(realGit)};\nconst marker = ${JSON.stringify(raced)};\nif (args[0] === 'commit-tree' && !existsSync(marker)) {\n  writeFileSync(${JSON.stringify(observedLock)}, existsSync(${JSON.stringify(lock)}) ? (await import('node:fs')).readFileSync(${JSON.stringify(lock)}, 'utf8') : 'null');\n  const r = spawnSync(real, ['commit', '-q', '--allow-empty', '-m', 'concurrent task commit'], { stdio: 'inherit' });\n  if (r.status !== 0) process.exit(r.status ?? 1);\n  writeFileSync(marker, spawnSync(real, ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim());\n}\nconst r = spawnSync(real, args, { stdio: 'inherit' });\nprocess.exit(r.status ?? 1);\n`);
  chmodSync(shim, 0o755);
  f.env.PATH = `${shimDir}${path.delimiter}${f.env.PATH}`;
  const d = f.nana('drive', 't1');
  const concurrent = readFileSync(raced, 'utf8');
  assert.equal(f.wg('rev-parse', 'HEAD'), concurrent, 'the concurrent commit must not be dropped');
  assert.match(d.all, /stopped/);
  assert.ok(d.all.includes(reviewed) && d.all.includes(concurrent), d.all);
  assert.equal(JSON.parse(readFileSync(observedLock, 'utf8'))?.run, 'base-merge');
  assert.match(held.all, /interrupted/);
  assert.match(held.all, /jstack recover/);
  assert.equal(f.wg('rev-parse', 'HEAD^'), reviewed);
  assert.equal(f.g('rev-parse', 'main'), base);
  assert.equal(f.wg('status', '--porcelain'), '');
  assert.equal(existsSync(lock), false);
});

test('base-merge lock: a live holder reads as running and cannot be recovered; a dead holder is recoverable', T, async () => {
  const { spawn } = await import('node:child_process');
  const { lockHolder } = await import('../lib/store.mjs');
  const { f } = acceptedFixture();
  const lock = path.join(f.taskDir, 'run.lock');
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(lock, JSON.stringify({ run: 'base-merge', holder: lockHolder(sleeper.pid), at: new Date().toISOString() }));
    const s = f.status();
    assert.equal(s.state, 'running', JSON.stringify(s));
    assert.equal(s.activeRun.kind, 'base-merge');
    const r = f.nana('recover', 't1');
    assert.notEqual(r.code, 0, r.all);
    assert.match(r.all, /base-merge is in progress/);
    assert.equal(existsSync(lock), true, 'recover must not delete a live merge lock');
    const c = f.nana('cancel', 't1');
    assert.notEqual(c.code, 0, c.all);
    assert.equal(existsSync(lock), true, 'cancel must not delete a live merge lock');
  } finally { sleeper.kill('SIGKILL'); }
  await new Promise((r) => sleeper.exitCode !== null || sleeper.signalCode !== null ? r() : sleeper.once('exit', r));
  assert.equal(f.status().state, 'interrupted', 'a dead holder leaves an interrupted lock');
  const r = f.nana('recover', 't1');
  assert.equal(r.code, 0, r.all);
  assert.equal(existsSync(lock), false);
  assert.equal(f.status().state, 'accepted');
});

test('D1: an ignored local file survives when the moved base tracks its path', T, () => {
  const { f, reviewed } = acceptedFixture();
  const exclude = f.wg('rev-parse', '--git-path', 'info/exclude');
  writeFileSync(path.resolve(f.worktree, exclude), 'local.cfg\n');
  const local = path.join(f.worktree, 'local.cfg');
  writeFileSync(local, 'local data\n');
  writeFileSync(path.join(f.repo, 'local.cfg'), 'base data\n');
  f.g('add', '-f', 'local.cfg'); f.g('commit', '-q', '-m', 'base tracks local config');
  const base = f.g('rev-parse', 'main');
  const d = f.nana('drive', 't1');
  assert.match(d.all, /stopped/);
  assert.match(d.all, /local.cfg/);
  assert.equal(f.wg('rev-parse', 'HEAD'), reviewed);
  assert.equal(f.g('rev-parse', 'main'), base);
  assert.equal(readFileSync(local, 'utf8'), 'local data\n');
  assert.equal(f.wg('status', '--porcelain'), '');
  assert.equal(existsSync(path.join(f.taskDir, 'run.lock')), false);
  assert.equal(f.calls().length, 2);
});

test('D2: REVIEW at a base conflict stops without checks or a review', T, () => {
  const { f, reviewed } = acceptedFixture(['review']);
  writeFileSync(path.join(f.repo, 'feature.txt'), 'main side\n'); f.g('add', 'feature.txt'); f.g('commit', '-q', '-m', 'conflict');
  const checksFile = path.join(f.taskDir, 'checks', `${reviewed}.json`);
  const checks = readFileSync(checksFile, 'utf8');
  const d = f.nana('drive', 't1');
  assert.match(d.all, /REVIEW cannot resolve a base conflict/);
  assert.match(d.all, /answer.*drive again/);
  assert.equal(f.calls().length, 2);
  assert.equal(f.leadCalls().length, 1);
  assert.equal(f.wg('rev-parse', 'HEAD'), reviewed);
  assert.equal(readFileSync(checksFile, 'utf8'), checks);
});

test('D3: a standing PARK does not survive a different conflicting base head', T, () => {
  const { f, reviewed } = acceptedFixture(['park', 'park']);
  writeFileSync(path.join(f.repo, 'feature.txt'), 'first conflict\n'); f.g('add', 'feature.txt'); f.g('commit', '-q', '-m', 'first conflict');
  const first = f.g('rev-parse', 'main');
  f.nana('drive', 't1');
  f.nana('drive', 't1');
  assert.equal(f.leadCalls().length, 1, 'same base keeps the standing call');
  writeFileSync(path.join(f.repo, 'feature.txt'), 'second conflict\n'); f.g('add', 'feature.txt'); f.g('commit', '-q', '-m', 'second conflict');
  const second = f.g('rev-parse', 'main');
  f.nana('drive', 't1');
  assert.equal(f.leadCalls().length, 2);
  const logFile = path.join(f.taskDir, 'decisions.jsonl');
  const log = readFileSync(logFile, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(log.map((d) => d.baseHead), [first, second]);
  assert.equal(f.wg('rev-parse', 'HEAD'), reviewed);
  delete log.at(-1).baseHead;
  writeFileSync(logFile, log.map((d) => JSON.stringify(d)).join('\n'));
  f.nana('drive', 't1');
  assert.equal(f.leadCalls().length, 3, 'legacy entries without a base head do not stand');
});

test('D4: integrate on a moved base points to drive, not rebase', T, () => {
  const { f, reviewed } = acceptedFixture();
  writeFileSync(path.join(f.repo, 'other.txt'), 'other\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'base moved');
  const base = f.g('rev-parse', 'main');
  const d = f.nana('integrate', 't1');
  assert.notEqual(d.code, 0);
  assert.match(d.all, /jstack drive proj\/t1/);
  assert.doesNotMatch(d.all, /rebase|re-review/i);
  assert.ok(d.all.includes(base) && d.all.includes(reviewed), d.all);
});

test('D5: drive records the computed base merge and reports only other outside-build commits', T, () => {
  const { f, reviewed } = acceptedFixture();
  writeFileSync(path.join(f.repo, 'other.txt'), 'other\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'base moved');
  const baseHead = f.g('rev-parse', 'main');
  f.nana('drive', 't1', '--no-land');
  const merge = f.wg('rev-parse', 'HEAD');
  const events = readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).filter((e) => e.kind === 'base-merged');
  assert.equal(events.length, 1);
  const { tip, baseHead: recordedBase, merge: recordedMerge, tree } = events[0];
  assert.deepEqual({ tip, baseHead: recordedBase, merge: recordedMerge, tree }, { tip: reviewed, baseHead, merge, tree: f.wg('rev-parse', 'HEAD^{tree}') });
  assert.deepEqual(f.wg('rev-parse', 'HEAD^1', 'HEAD^2').split('\n'), [tip, baseHead]);
  assert.equal(tree, f.g('merge-tree', '--write-tree', tip, baseHead));
  assert.equal(f.wg('status', '--porcelain'), '');
  assert.deepEqual(JSON.parse(f.nana('report', 't1', '--json').out).commitsOutsideBuilds, []);
  f.wg('commit', '-q', '--allow-empty', '-m', 'outside builder');
  assert.deepEqual(JSON.parse(f.nana('report', 't1', '--json').out).commitsOutsideBuilds, [f.wg('rev-parse', 'HEAD')]);
});

test('a merged tip whose tree is not the computed merge does not keep the review', T, () => {
  const { f, reviewed } = acceptedFixture();
  writeFileSync(path.join(f.repo, 'other.txt'), 'other\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'main moved');
  f.wg('merge', '-q', '--no-ff', '--no-edit', 'main');
  writeFileSync(path.join(f.worktree, 'sneaked.txt'), 'unreviewed\n'); f.wg('add', 'sneaked.txt'); f.wg('commit', '-q', '--amend', '--no-edit');
  assert.equal(f.wg('rev-parse', 'HEAD^1'), reviewed);
  assert.equal(f.nana('check', 't1').code, 0);
  const s = f.status();
  assert.notEqual(s.state, 'accepted', JSON.stringify(s));
  assert.notEqual(s.state, 'base-moved', JSON.stringify(s));
  assert.notEqual(f.nana('integrate', 't1').code, 0);
});

test('a base change that conflicts is a Lead stop; nothing is merged or landed', T, () => {
  const { f, reviewed } = acceptedFixture(['park']);
  writeFileSync(path.join(f.repo, 'feature.txt'), 'main side\n'); f.g('add', 'feature.txt'); f.g('commit', '-q', '-m', 'main conflicts');
  const base = f.g('rev-parse', 'main');
  const d = f.nana('drive', 't1');
  assert.match(d.out, /decided PARK|parked/, d.all);
  assert.equal(f.leadCalls().length, 1);
  assert.match(f.leadCalls()[0].args.join(' '), /conflict/i);
  assert.match(f.leadCalls()[0].args.join(' '), /feature\.txt/);
  assert.equal(f.wg('rev-parse', 'HEAD'), reviewed, 'the task branch is unchanged');
  assert.equal(f.g('rev-parse', 'main'), base, 'nothing landed');
  assert.equal(f.calls().length, 2);
});
