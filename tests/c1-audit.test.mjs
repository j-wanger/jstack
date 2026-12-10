// Origin: C-1; writer exclusion rewritten for S-3a (replay case 3 deleted).
// Run from the checkout root: node --test <this file>
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const lib = (f) => pathToFileURL(path.join(ROOT, 'lib', f)).href;
const BIN = path.join(ROOT, 'bin', 'jstack.mjs');
const tmp = (p) => realpathSync(mkdtempSync(path.join(tmpdir(), p)));

test('1. harm input operand does not depend on the order of overlapping done commands', async () => {
  const { validateHarms, harmInputOperands, validateHarmInputs } = await import(lib('task-checks.mjs'));
  const dir = tmp('c1-order-');
  try {
    writeFileSync(path.join(dir, 'bad.json'), '{}');
    const done = ['node judge.mjs', 'node judge.mjs --mode edge'];
    const harm = 'node judge.mjs --mode edge bad.json';
    for (const order of [done, [...done].reverse()]) {
      validateHarms(order, [harm], undefined, 'feature');
      assert.equal(harmInputOperands(order, [harm], dir)[0].argument, 'bad.json', `order ${JSON.stringify(order)}`);
      assert.equal(validateHarmInputs(order, [harm], dir)[0].argument, 'bad.json', `order ${JSON.stringify(order)}`);
    }
    // A harm under the shorter command alone still binds its own first operand.
    assert.equal(harmInputOperands(done, ['node judge.mjs bad.json'], dir)[0].argument, 'bad.json');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function startTask(root) {
  const repo = path.join(root, 'proj'); mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 'c1'); git('config', 'user.email', 'c1@example.invalid');
  writeFileSync(path.join(repo, 'README.md'), 'c1'); git('add', '.'); git('commit', '-qm', 'base');
  const judge = path.join(root, 'judge.mjs'), bad = path.join(root, 'bad.json'), brief = path.join(root, 'brief.md');
  writeFileSync(judge, "import{readFileSync}from'node:fs';if(process.argv[2]){JSON.parse(readFileSync(process.argv[2]));console.error('known bad');process.exit(1)}");
  writeFileSync(bad, '{"bad":1}'); writeFileSync(brief, '# C1\n');
  const env = { ...process.env, JSTACK_RECORDS: path.join(root, 'records'), JSTACK_WORKTREES: path.join(root, 'trees') };
  const r = spawnSync(process.execPath, [BIN, 'start', '--playbook', 'none', '--repo', repo, '--brief', brief, '--id', 'c1',
    '--no-data', 'c1 test', '--done', `node ${judge}`, '--check', 'true', '--harm', `node ${judge} ${bad}`], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(root, 'records', 'proj', 'c1');
  const paths = { dir, task: path.join(dir, 'task.json'), events: path.join(dir, 'events.jsonl'), lock: path.join(dir, 'run.lock') };
  return { env, bad, paths, ctx: () => ({ record: JSON.parse(readFileSync(paths.task, 'utf8')), paths }) };
}

test('2. check-change re-pins harm inputs: an owner-approved input revision runs and is recorded', async () => {
  const root = tmp('c1-repin-');
  const saved = { ...process.env };
  try {
    const t = startTask(root);
    Object.assign(process.env, { JSTACK_RECORDS: t.env.JSTACK_RECORDS, JSTACK_WORKTREES: t.env.JSTACK_WORKTREES });
    const { runHarms, harmProblems } = await import(lib('harm.mjs'));
    const { recordCheckChange, pinProblems } = await import(lib('store.mjs'));
    let ctx = t.ctx();
    await runHarms(ctx); assert.deepEqual(harmProblems(ctx), []);
    writeFileSync(t.bad, '{"bad":2}');
    ctx = t.ctx();
    recordCheckChange(ctx, 'owner authorized corrected known-bad input');
    assert.deepEqual(pinProblems(ctx.record), []);
    // The change is on record with before/after digests for the input.
    const ev = readFileSync(t.paths.events, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.kind === 'check-change').at(-1);
    const entry = ev.files.find((f) => f.path === t.bad);
    assert.ok(entry, `check-change event lists the harm input: ${JSON.stringify(ev.files)}`);
    assert.notEqual(entry.before, entry.after);
    ctx = t.ctx();
    const result = await runHarms(ctx);
    assert.equal(result.results[0].error, undefined, result.results[0].error);
    assert.equal(result.results[0].exit, 1);
    assert.deepEqual(harmProblems(t.ctx()), []);
    // An input changed again WITHOUT a re-pin is still refused.
    writeFileSync(t.bad, '{"bad":3}');
    const again = await runHarms(t.ctx());
    assert.match(String(again.results[0].error), /harm input bytes differ/);
    // A missing input cannot be re-pinned, and nothing is recorded for the refused attempt.
    rmSync(t.bad);
    const before = readFileSync(t.paths.events, 'utf8');
    assert.throws(() => recordCheckChange(t.ctx(), 'owner words'), /missing|unreadable/);
    assert.equal(readFileSync(t.paths.events, 'utf8'), before);
  } finally { process.env = saved; rmSync(root, { recursive: true, force: true }); }
});

// Origin: S-3a, C-1 review 002 MUST 1. Count against the source of record, never through the join or mapping the change itself uses.
test('4. a live writer excludes budget and check-change; retry preserves approval order', () => {
  const root = tmp('c1-budget-writer-');
  try {
    const t = startTask(root);
    const record = t.ctx().record;
    const hook = path.join(root, 'pause-writer.mjs');
    writeFileSync(hook, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {spawnSync} from 'node:child_process';
const append=fs.appendFileSync;let fired=false;
fs.appendFileSync=function(file,...args){
  if(!fired && file===${JSON.stringify(t.paths.events)}) {
    fired=true;
    const files=${JSON.stringify([t.paths.task, t.paths.events])};
    const before=files.map(f=>fs.readFileSync(f,'utf8'));
    const run=(args)=>{const r=spawnSync(process.execPath,[${JSON.stringify(BIN)},...args],{env:process.env,encoding:'utf8',timeout:10000});return {status:r.status,all:r.stdout+r.stderr};};
    const budget=run(['budget','proj/c1','--no-progress-secs','600','--reason','owner reduces again']);
    const check=run(['check-change','proj/c1','--reason','owner re-pins']);
    console.log('RACE '+JSON.stringify({budget,check,unchanged:files.every((f,i)=>fs.readFileSync(f,'utf8')===before[i])}));
  }
  return append(file,...args);
};syncBuiltinESMExports();`);
    const first = spawnSync(process.execPath, ['--import', hook, BIN, 'budget', 'proj/c1', '--no-progress-secs', '900', '--reason', 'owner reduces idle limit'], { env: t.env, encoding: 'utf8', timeout: 30000 });
    const line = first.stdout.split('\n').find((l) => l.startsWith('RACE '));
    assert.ok(line, first.stdout + first.stderr);
    const race = JSON.parse(line.slice(5));
    for (const result of [race.budget, race.check]) {
      assert.notEqual(result.status, 0, JSON.stringify(result));
      assert.ok(result.all.includes(path.join(t.paths.dir, 'write.lock')), result.all);
    }
    assert.equal(race.unchanged, true);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(t.ctx().record.budget.noProgressSecs, 900);
    const retry = spawnSync(process.execPath, [BIN, 'budget', 'proj/c1', '--no-progress-secs', '600', '--reason', 'owner reduces again'], { env: t.env, encoding: 'utf8' });
    assert.equal(retry.status, 0, retry.stderr);
    const check = spawnSync(process.execPath, [BIN, 'check-change', 'proj/c1', '--reason', 'owner re-pins'], { env: t.env, encoding: 'utf8' });
    assert.equal(check.status, 0, check.stderr);
    assert.equal(t.ctx().record.budget.noProgressSecs, 600);
    const events = readFileSync(t.paths.events, 'utf8').trim().split('\n').map(JSON.parse);
    const budgets = events.filter((e) => e.kind === 'budget');
    assert.deepEqual(budgets.map((e) => [e.before.noProgressSecs, e.after.noProgressSecs]), [[record.budget.noProgressSecs, 900], [900, 600]]);
    assert.equal(events.filter((e) => e.kind === 'check-change').length, 1);
    assert.equal(existsSync(path.join(t.paths.dir, 'write.lock')), false);
    assert.equal(spawnSync(process.execPath, [BIN, 'status', 'proj/c1'], { env: t.env }).status, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
