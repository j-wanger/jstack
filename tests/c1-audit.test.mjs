// Origin: C-1
// C-1 done check: the three defects an outside audit (Codex) reproduced at run6b 60a23f3.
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
  const r = spawnSync(process.execPath, [BIN, 'start', '--repo', repo, '--brief', brief, '--id', 'c1',
    '--no-data', 'c1 test', '--done', `node ${judge}`, '--check', 'true', '--harm', `node ${judge} ${bad}`], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(root, 'records', 'proj', 'c1');
  const paths = { dir, task: path.join(dir, 'task.json'), events: path.join(dir, 'events.jsonl'), lock: path.join(dir, 'run.lock'), budgetPending: path.join(dir, 'budget.pending.json') };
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

test('3. a pending budget change is applied exactly once when two readers race', () => {
  const root = tmp('c1-budget-');
  try {
    const dir = path.join(root, 'demo', 't1'); mkdirSync(dir, { recursive: true });
    const eventFile = path.join(dir, 'events.jsonl');
    const before = { maxBuilds: 4, noProgressSecs: 1800 }, after = { maxBuilds: 4, noProgressSecs: 900 };
    const event = { at: '2026-12-06T12:00:00.000Z', kind: 'budget', before, after, reason: 'owner: set 900' };
    writeFileSync(path.join(dir, 'task.json'), JSON.stringify({ id: 't1', project: 'demo', budget: before }));
    writeFileSync(eventFile, '');
    writeFileSync(path.join(dir, 'budget.pending.json'), JSON.stringify({ eventOffset: 0, event }));
    // Reader A touches the event log; at that moment reader B (another process) runs to completion.
    const script = `
      import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { spawnSync } from 'node:child_process';
      const url = ${JSON.stringify(lib('store.mjs'))}; const eventFile = ${JSON.stringify(eventFile)};
      let interleaved = false, child = null;
      const hook = (name) => { const real = fs[name]; fs[name] = function (file, ...a) {
        if (!interleaved && String(file) === eventFile) { interleaved = true;
          child = spawnSync(process.execPath, ['--input-type=module', '-e', 'import {findTask} from ' + JSON.stringify(url) + '; findTask("demo/t1"); console.log("B ok")'], { env: process.env, encoding: 'utf8', timeout: 30000 }); }
        return real.call(this, file, ...a); }; };
      for (const n of ['readFileSync', 'appendFileSync', 'writeFileSync', 'openSync']) hook(n);
      syncBuiltinESMExports();
      const { findTask } = await import(url);
      let error = null; try { findTask('demo/t1'); } catch (e) { error = e.code + ': ' + e.message; }
      console.log(JSON.stringify({ interleaved, b: child && { status: child.status, out: child.stdout.trim(), err: child.stderr.trim() }, error }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, JSTACK_RECORDS: root }, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1));
    assert.ok(out.interleaved, 'test hook fired: reader A touched the event log');
    assert.equal(out.b?.status, 0, `reader B: ${JSON.stringify(out.b)}`);
    assert.equal(out.error, null, `reader A: ${out.error}`);
    const events = readFileSync(eventFile, 'utf8').trim().split('\n').filter(Boolean);
    assert.equal(events.length, 1, `budget event recorded exactly once: ${events.length}`);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'task.json'), 'utf8')).budget, after);
    assert.equal(existsSync(path.join(dir, 'budget.pending.json')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// Origin: C-1, review 002 MUST 1, jstack-repro/budget-race.mjs.
// Count against the source of record, never through the join or mapping the change itself uses.
test('4. budget and check-change cannot overwrite a live reader recovery; retry preserves approval order', () => {
  for (const command of ['status', 'drive']) {
    const root = tmp('c1-budget-writer-');
    try {
      const t = startTask(root);
      const record = t.ctx().record;
      // Keep drive on a terminal fixture, never launching a model or changing the repo.
      writeFileSync(path.join(t.paths.dir, 'integrated.json'), JSON.stringify({ tip: record.baseRev, at: '2026-12-07T12:00:00Z' }));
      const original = readFileSync(t.paths.task, 'utf8');
      const negative = spawnSync(process.execPath, [BIN, 'status', 'proj/c1'], { env: t.env, encoding: 'utf8' });
      assert.equal(negative.status, 0, negative.stderr);
      assert.equal(readFileSync(t.paths.task, 'utf8'), original, 'no-pending read leaves task bytes untouched');
      const eventText = readFileSync(t.paths.events, 'utf8');
      const after = { ...record.budget, noProgressSecs: 900 };
      writeFileSync(t.paths.budgetPending, JSON.stringify({ eventOffset: eventText.length,
        event: { at: '2026-12-07T12:00:00Z', kind: 'budget', before: record.budget, after, reason: 'owner reduces idle limit' } }));
      const hook = path.join(root, 'pause-recovery.mjs');
      writeFileSync(hook, `import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; import {spawnSync} from 'node:child_process';
        const link=fs.linkSync; let fired=false;
        fs.linkSync=function(...args) { const result=link(...args);
          if (!fired && String(args[1]).endsWith('0.json')) { fired=true;
            const files=${JSON.stringify([t.paths.task, t.paths.events, t.paths.budgetPending])};
            const before=files.map(f=>fs.readFileSync(f,'utf8'));
            const run=(args)=>{const r=spawnSync(process.execPath,[${JSON.stringify(BIN)},...args],{env:{...process.env,OLDPWD:'/tmp/another-session'},cwd:${JSON.stringify(root)},encoding:'utf8',timeout:10000});return {status:r.status,out:r.stdout,err:r.stderr};};
            const budget=run(['budget','proj/c1','--no-progress-secs','600','--reason','owner reduces again']);
            const check=run(['check-change','proj/c1','--reason','owner re-pins']);
            console.log('RACE '+JSON.stringify({budget,check,unchanged:files.every((f,i)=>fs.readFileSync(f,'utf8')===before[i])}));
          } return result;
        }; syncBuiltinESMExports();`);
      const reader = spawnSync(process.execPath, ['--import', hook, BIN, command, 'proj/c1'], { env: t.env, encoding: 'utf8', timeout: 15000 });
      const line = reader.stdout.split('\n').find(l => l.startsWith('RACE '));
      assert.ok(line, `recovery claim hook fired: ${reader.stdout} ${reader.stderr}`);
      const race = JSON.parse(line.slice(5));
      assert.notEqual(race.budget.status, 0, JSON.stringify(race));
      assert.match(race.budget.err, /retry/i);
      assert.notEqual(race.check.status, 0, JSON.stringify(race));
      assert.match(race.check.err, /retry/i);
      assert.equal(race.unchanged, true, 'refused writers change neither task, log, nor intent');
      assert.equal(reader.status, 0, reader.stderr);
      assert.equal(t.ctx().record.budget.noProgressSecs, 900);
      assert.equal(existsSync(t.paths.budgetPending), false);
      const retry = spawnSync(process.execPath, [BIN, 'budget', 'proj/c1', '--no-progress-secs', '600', '--reason', 'owner reduces again'], { env: t.env, cwd: root, encoding: 'utf8' });
      assert.equal(retry.status, 0, retry.stderr);
      assert.equal(t.ctx().record.budget.noProgressSecs, 600);
      const budgets = readFileSync(t.paths.events, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'budget');
      assert.equal(budgets.length, 2);
      assert.deepEqual(budgets.map(e => [e.before.noProgressSecs, e.after.noProgressSecs]), [[record.budget.noProgressSecs, 900], [900, 600]]);
      assert.equal(existsSync(t.paths.budgetPending), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
