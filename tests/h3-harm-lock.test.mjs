// Origin: H-3 — port of done-check cases 1, 7 and control C.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, NANA } from './helpers.mjs';

const REAL_GIT = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const events = (f) => readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
const merges = (f) => events(f).filter((e) => e.kind === 'base-merged');
const harm = (f) => JSON.parse(readFileSync(path.join(f.taskDir, 'harm.json'), 'utf8'));
const builds = (f) => f.calls().filter((c) => c.role === 'builder').length;
const lockFile = (f) => path.join(f.taskDir, 'run.lock');
const lines = (file) => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [];

function run(f, ...args) {
  const child = spawn(process.execPath, [NANA, ...args], { env: f.env, stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { pid: child.pid, all: '' };
  return new Promise((resolve) => {
    const timer = setTimeout(() => { r.timedOut = true; child.kill('SIGKILL'); }, 90000);
    child.stdout.on('data', (d) => { r.all += d; });
    child.stderr.on('data', (d) => { r.all += d; });
    child.on('error', (e) => { r.error = e.message; });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ ...r, code, signal }); });
  });
}
const detail = (r) => JSON.stringify(r);
async function stage(f, ...args) {
  const r = await run(f, ...args);
  assert.equal(r.code, 0, detail(r));
  return r;
}

async function setup({ fresh = false, conflict = false } = {}) {
  // The judge lives outside the task worktree, like the done-check instrument.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'h3-judge-')));
  const judge = path.join(dir, 'judge.mjs');
  const bad = path.join(dir, 'bad.txt');
  const callsFile = path.join(dir, 'judge.jsonl');
  writeFileSync(bad, 'BAD output\n');
  writeFileSync(judge, `import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const taskDir = process.env.H3_TASK_DIR, wt = process.env.H3_TASK_WT;
const arg = process.argv[2] ?? null;
const git = (cwd) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
const exit = arg ? (readFileSync(arg, 'utf8').includes('BAD') ? 1 : 0) : (existsSync('feature.txt') ? 0 : 1);
appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({ arg, exit, cwd: realpathSync(process.cwd()), head: git(process.cwd()), taskHead: git(wt),
  merged: readFileSync(taskDir + '/events.jsonl', 'utf8').split('\\n').filter((l) => l.includes('"base-merged"')).length,
  lock: existsSync(taskDir + '/run.lock') ? JSON.parse(readFileSync(taskDir + '/run.lock', 'utf8')) : null }) + '\\n');
console.log('judge: ' + (exit ? 'reject' : 'accept'));
process.exit(exit);
`);
  // Declare the judge through the public CLI, not by editing task records.
  const task = fixture(['build-ok', 'review-land'], {
    extra: ['--done', `node ${judge}`, '--harm', `node ${judge} ${bad}`], lead: ['park'],
  });
  task.env.H3_TASK_DIR = task.taskDir;
  task.env.H3_TASK_WT = task.worktree;
  const shim = path.join(task.root, 'shim');
  const gitLog = path.join(shim, 'git.jsonl');
  mkdirSync(shim);
  writeFileSync(path.join(shim, 'git'), `#!/bin/sh
case "$1" in
  merge-tree|commit-tree|merge)
    lk=$(cat ${JSON.stringify(lockFile(task))} 2>/dev/null || printf null)
    printf '%s\\t%s\\t%s\\n' "$PPID" "$lk" "$*" >> ${JSON.stringify(gitLog)} ;;
esac
exec ${JSON.stringify(REAL_GIT)} "$@"
`);
  chmodSync(path.join(shim, 'git'), 0o755);
  task.env.PATH = `${shim}:${task.env.PATH}`;
  await stage(task, 'gate', 't1');
  await stage(task, 'build', 't1', '--wait');
  const builtTip = task.wg('rev-parse', 'HEAD');
  const baseRev = JSON.parse(readFileSync(path.join(task.taskDir, 'task.json'), 'utf8')).baseRev;
  if (!fresh) await stage(task, 'check-change', 't1', '--reason', 'owner 2026-12-08: "quarantine flaky testP1Journey"');
  assert.equal(Boolean(harm(task).stale), !fresh, 'check-change stales harm evidence');
  const siblingFile = conflict ? 'feature.txt' : 'other.txt';
  writeFileSync(path.join(task.repo, siblingFile), 'sibling\n');
  task.g('add', siblingFile); task.g('commit', '-q', '-m', 'sibling landed');
  const sibling = task.g('rev-parse', 'main');
  assert.equal(JSON.parse((await stage(task, 'status', 't1', '--json')).all).state, 'base-moved');
  const calls = () => lines(callsFile).map(JSON.parse);
  const steps = () => lines(gitLog).map((l) => {
    const [pid, lock, args] = l.split('\t');
    return { pid: Number(pid), lock: JSON.parse(lock), sub: args.split(' ')[0], args };
  });
  return { f: task, bad, calls, steps, builtTip, baseRev, sibling, judgeMark: calls().length, gitMark: steps().length, buildMark: builds(task) };
}

function assertLocked(c, d, merged) {
  const steps = c.steps().slice(c.gitMark).filter((e) => e.sub !== 'merge' || e.args.includes('--no-overwrite-ignore'));
  assert.ok(steps.some((e) => e.sub === 'merge-tree'), 'conflict computed');
  for (const sub of ['commit-tree', 'merge']) assert.equal(steps.some((e) => e.sub === sub), merged, sub);
  for (const e of steps) {
    assert.equal(e.lock?.run, 'base-merge', `${e.sub} held the base-merge lock`);
    assert.equal(e.lock.holder?.pid, d.pid, 'lock belongs to the drive');
    assert.equal(e.pid, d.pid, 'git invoked by the drive');
  }
}
function assertRefreshed(c) {
  const calls = c.calls().slice(c.judgeMark).filter((r) => r.arg === c.bad);
  assert.equal(calls.length, 1, 'harm ran exactly once');
  const [r] = calls;
  assert.equal(r.head, c.baseRev);
  assert.notEqual(r.cwd, realpathSync(c.f.worktree));
  assert.equal(r.taskHead, c.builtTip, 'harm preceded merge');
  assert.equal(r.merged, 0);
  assert.equal(r.lock?.run, 'harm');
  assert.equal(r.exit, 1);
  const h = harm(c.f);
  assert.ok(!h.stale);
  assert.equal(h.revision, c.baseRev);
  assert.deepEqual(h.problems, []);
  assert.equal(h.results[0].exit, 1);
  assert.match(h.results[0].tail, /judge: reject/);
}
async function assertLanded(c, d) {
  assert.equal(d.code, 0, detail(d));
  assert.equal(JSON.parse((await stage(c.f, 'status', 't1', '--json')).all).state, 'integrated');
  const es = merges(c.f);
  assert.equal(es.length, 1);
  assert.equal(es[0].tip, c.builtTip);
  assert.equal(es[0].baseHead, c.sibling);
  assert.deepEqual(c.f.g('rev-list', '--parents', '-n', '1', es[0].merge).split(' ').slice(1), [c.builtTip, c.sibling]);
  c.f.g('merge-base', '--is-ancestor', es[0].merge, 'main');
  for (const file of ['feature.txt', 'other.txt']) c.f.g('cat-file', '-e', `main:${file}`);
  assert.equal(builds(c.f), c.buildMark);
  assert.equal(existsSync(lockFile(c.f)), false);
}

describe('H-3: harm refresh precedes base-merge lock', { concurrency: 3 }, () => {
  it('check-change, sibling land, re-drive: refresh once at base, merge locked and land', { timeout: 180000 }, async () => {
    const c = await setup();
    const d = await run(c.f, 'drive', 't1');
    assert.doesNotMatch(d.all, /active or unrecovered run \(base-merge\)/, detail(d));
    assertRefreshed(c);
    assertLocked(c, d, true);
    await assertLanded(c, d);
  });
  it('conflicting sibling: refresh before locked conflict computation and Lead PARK', { timeout: 180000 }, async () => {
    const c = await setup({ conflict: true });
    const leadMark = c.f.leadCalls().length;
    const d = await run(c.f, 'drive', 't1');
    assert.doesNotMatch(d.all, /active or unrecovered run \(base-merge\)/, detail(d));
    assertRefreshed(c);
    assertLocked(c, d, false);
    assert.match(d.all, /base-conflict/);
    assert.equal(d.code, 1);
    assert.equal(c.f.leadCalls().length - leadMark, 1);
    assert.equal(merges(c.f).length, 0);
    assert.equal(c.f.wg('rev-parse', 'HEAD'), c.builtTip);
    assert.equal(builds(c.f), c.buildMark);
    assert.equal(existsSync(lockFile(c.f)), false);
  });
  it('fresh evidence: merge locked and land without re-running harm', { timeout: 180000 }, async () => {
    const c = await setup({ fresh: true });
    const ranAt = harm(c.f).ranAt;
    const d = await run(c.f, 'drive', 't1');
    assertLocked(c, d, true);
    await assertLanded(c, d);
    assert.equal(c.calls().slice(c.judgeMark).filter((r) => r.arg === c.bad).length, 0);
    assert.equal(harm(c.f).ranAt, ranAt);
  });
});
