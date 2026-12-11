#!/usr/bin/env node
// Done check for T2: three refusals/records in `jstack start` and supersede.
//   node done-T2.mjs [<jstack tree root>]   (default: cwd)
// Runs <root>/bin/jstack.mjs on throwaway git repos with a throwaway records root, worktrees
// root and HOME, all under one temp dir it removes. No network, models or pi: the trace reader
// is a stub that exits 1, after which the fixture logs a fallback reader as jstack allows.
// Prints "ok|FAIL <what>: <value>" per sub-check and a count line.
// Exit 0: all pass; 1: any FAIL; 2: own setup error (bad argument, missing file, fixture failed).
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

let tmp = null;
const cleanup = () => { if (tmp) { rmSync(tmp, { recursive: true, force: true }); tmp = null; } };
class SetupError extends Error {}
const setup = (msg) => { throw new SetupError(msg); };

const results = [];
const check = (what, ok, value) => { results.push({ ok: Boolean(ok), what, value }); };
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);

function main() {
  if (process.argv.length > 3) setup(`usage: node done-T2.mjs [<jstack tree root>] (got ${process.argv.length - 2} arguments)`);
  const root = path.resolve(process.argv[2] ?? process.cwd());
  const CLI = path.join(root, 'bin', 'jstack.mjs');
  if (!existsSync(CLI)) setup(`no ${CLI}`);
  if (spawnSync('git', ['--version']).status !== 0) setup('git is not runnable');

  tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'done-t2-')));
  const home = path.join(tmp, 'home'); mkdirSync(home);
  const env = {
    PATH: process.env.PATH, HOME: home, TMPDIR: tmp, LANG: 'C',
    JSTACK_RECORDS: path.join(tmp, 'records'), JSTACK_WORKTREES: path.join(tmp, 'wt'),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'done t2', GIT_AUTHOR_EMAIL: 'done@example.invalid', GIT_COMMITTER_NAME: 'done t2', GIT_COMMITTER_EMAIL: 'done@example.invalid',
  };
  const stub = path.join(tmp, 'stub-reader.sh');
  writeFileSync(stub, '#!/bin/sh\nexit 1\n'); chmodSync(stub, 0o755);

  const jstack = (args, { cwd = tmp, extraEnv = {} } = {}) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd, env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: r.stdout ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n[spawn error: ${r.error.message}]` : ''}` };
  };
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
    return { status: r.status, out: (r.stdout ?? '').trim(), err: r.stderr ?? '' };
  };
  const gitOk = (cwd, ...args) => {
    const r = git(cwd, ...args);
    if (r.status !== 0) setup(`git ${args.join(' ')} in ${cwd}: ${oneLine(r.err)}`);
    return r.out;
  };
  const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); return file; };
  const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

  function makeRepo(name) {
    const repo = path.join(tmp, name);
    mkdirSync(repo);
    gitOk(repo, 'init', '-q', '-b', 'main');
    write(path.join(repo, 'README.md'), 'fixture\n');
    gitOk(repo, 'add', '.'); gitOk(repo, 'commit', '-q', '-m', 'init');
    return realpathSync(repo);
  }

  const PLAN = `# Plan

| id | repository | goal | done check | depends-on | rests on | promises |
|---|---|---|---|---|---|---|
| T7 | /repo | seven | true | none | no external data | none |
| T8 | /repo | eight | true | T7 | no external data | none |
| T9 | /repo | nine | true | none | no external data | none |

## Outcomes

| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Do seven. | launch; seven | sh seven | front | T7 |
| O2 | Do eight. | launch; eight | sh eight | front | T8 |
| O3 | Do nine. | launch; nine | sh nine | front | T9 |

## What this plan assumes about your data
No external data.
- same-family reader: the stub reader fails in this fixture.
`;
  const WORDS = { T7: ['O1', 'Do seven.'], T8: ['O2', 'Do eight.'], T9: ['O3', 'Do nine.'] };
  const briefs = {};
  for (const [row, [id, words]] of Object.entries(WORDS)) {
    briefs[row] = write(path.join(tmp, 'briefs', `${row}.md`), `# Row ${row}\n\n## Outcomes\n- ${id}: "${words}" Journey: launch.\n`);
  }
  const common = ['--playbook', 'none', '--no-harm', 'x', '--done', 'true', '--check', 'true'];
  const noData = ['--no-data', 'fixture reads no data'];

  // A data trace that passes `jstack trace check` against PLAN: commit, probe, a failed default
  // reader (stub), then a logged fallback reader, all through the tree's own CLI.
  function makeTrace(dir) {
    const t = write(path.join(dir, 'trace.md'), `# Trace\n\n## Table\n| id | kind | element | origin | cost | predicted | source of record | projections | probe | literal result | verdict | plan lines |\n|---|---|---|---|---|---|---|---|---|---|---|---|\n| E1 | entity | code | S1 | L | none | code | — | — | | | — |\n\n## Reader diff\n- none\n`);
    write(path.join(dir, 'plan.md'), PLAN);
    write(path.join(dir, 'probes.sh'), 'echo "files: 0"\n');
    const prompt = write(path.join(dir, '..', `${path.basename(dir)}-prompt.md`), 'paths: trace.md\n');
    const readerOut = write(path.join(dir, '..', `${path.basename(dir)}-reader.md`), '## Re-derive\n- none\n## Audit binding\n## Recompute\n## Bounded profile\n## Spot-check L\n\nGaps: 0\n');
    const steps = [
      [jstack(['trace', 'commit', t]), 0],
      [jstack(['trace', 'probe', 'trace.md', '--run', 'sh probes.sh .'], { cwd: dir }), 0],
      [jstack(['trace', 'read', t, '--prompt-file', prompt], { extraEnv: { JSTACK_PI: stub } }), 'nonzero'],
      [jstack(['trace', 'read', t, '--fallback', 'stub reader failed', '--from', readerOut]), 0],
      [jstack(['trace', 'check', t, '--plan', path.join(dir, 'plan.md')]), 0],
    ];
    for (const [r, want] of steps) {
      if (want === 0 ? r.code !== 0 : r.code === 0) setup(`trace fixture in ${dir}: ${oneLine(r.all)}`);
    }
    return dir;
  }

  const created = (project, id, repo) => {
    const parts = [];
    if (existsSync(path.join(env.JSTACK_RECORDS, project, id))) parts.push('records dir');
    if (existsSync(path.join(env.JSTACK_WORKTREES, project, id))) parts.push('worktree');
    if (git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/jstack/${id}`).status === 0) parts.push('branch');
    return parts;
  };
  const refusedClean = (r, project, id, repo) => {
    const left = created(project, id, repo);
    return { ok: r.code !== 0 && r.code !== null && left.length === 0, desc: `exit ${r.code}; left: ${left.join(', ') || 'nothing'}; said: ${oneLine(r.all)}` };
  };
  const taskJson = (project, id) => {
    try { return JSON.parse(readFileSync(path.join(env.JSTACK_RECORDS, project, id, 'task.json'), 'utf8')); } catch { return null; }
  };

  // ---- (1) a plan with rows needs --row -------------------------------------------------------
  {
    const repo = makeRepo('p1');
    const trace = makeTrace(path.join(tmp, 'trace1'));
    const plan = path.join(trace, 'plan.md');
    const namesRows = (s) => /--row/.test(s) && ['T7', 'T8', 'T9'].every((id) => new RegExp(`\\b${id}\\b`).test(s));

    let r = jstack(['start', '--repo', repo, '--brief', briefs.T7, '--id', 'trace-norow', '--trace', trace, ...common]);
    let c = refusedClean(r, 'p1', 'trace-norow', repo);
    check('(1) start --trace <dir> without --row on a plan with rows is refused naming --row and T7, T8, T9, nothing created', c.ok && namesRows(r.all), c.desc);

    r = jstack(['start', '--repo', repo, '--brief', briefs.T7, '--id', 'plan-norow', '--plan', plan, ...noData, ...common]);
    c = refusedClean(r, 'p1', 'plan-norow', repo);
    check('(1) start --plan <plan> without --row on a plan with rows is refused naming --row and T7, T8, T9, nothing created', c.ok && namesRows(r.all), c.desc);

    r = jstack(['start', '--repo', repo, '--brief', briefs.T7, '--id', 'no-plan', ...noData, ...common]);
    check('(1) control: start --no-data with no plan and no --row still starts', r.code === 0 && taskJson('p1', 'no-plan') !== null, `exit ${r.code}; ${oneLine(r.all).slice(0, 120)}`);

    r = jstack(['start', '--repo', repo, '--brief', briefs.T7, '--id', 'trace-row', '--trace', trace, '--row', 'T7', ...common]);
    check('(1) control: start --trace <dir> --row T7 still starts with the row recorded', r.code === 0 && taskJson('p1', 'trace-row')?.row === 'T7', `exit ${r.code}; row ${taskJson('p1', 'trace-row')?.row}; ${oneLine(r.all).slice(0, 120)}`);
  }

  // ---- (2) an owner-accepted dependency that landed before jstack had records ------------------
  {
    const repo = makeRepo('p2');
    write(path.join(repo, 'seven.txt'), 'T7 output, landed before jstack kept records\n');
    gitOk(repo, 'add', '.'); gitOk(repo, 'commit', '-q', '-m', 'T7 output');
    const landed = gitOk(repo, 'rev-parse', 'HEAD');
    write(path.join(repo, 'later.txt'), 'later\n');
    gitOk(repo, 'add', '.'); gitOk(repo, 'commit', '-q', '-m', 'later');
    gitOk(repo, 'checkout', '-q', '-b', 'side', `${landed}~1`);
    write(path.join(repo, 'side.txt'), 'side\n');
    gitOk(repo, 'add', '.'); gitOk(repo, 'commit', '-q', '-m', 'side');
    const offBase = gitOk(repo, 'rev-parse', 'HEAD');
    gitOk(repo, 'checkout', '-q', 'main');
    let unknown = randomBytes(20).toString('hex');
    while (git(repo, 'cat-file', '-e', `${unknown}^{commit}`).status === 0) unknown = randomBytes(20).toString('hex');
    const plan = write(path.join(tmp, 'plan2', 'plan.md'), PLAN);
    const planSha = sha(plan);
    const reason = 'owner 2026-12-01: T7 shipped before jstack kept records';
    const startT8 = (id, extra) => jstack(['start', '--repo', repo, '--brief', briefs.T8, '--id', id, '--plan', plan, '--row', 'T8', ...noData, ...common, ...extra]);
    const notUnknownOption = (s) => !/unknown option/.test(s);

    let r = startT8('dep-none', []);
    let c = refusedClean(r, 'p2', 'dep-none', repo);
    check('(2) control: start --row T8 without --landed is still refused "depends-on T7 has not landed"', c.ok && /depends-on T7 has not landed/.test(r.all), c.desc);

    const refusal = (id, label, extra, said) => {
      const rr = startT8(id, extra);
      const cc = refusedClean(rr, 'p2', id, repo);
      check(`(2) --landed refused: ${label}, nothing created`, cc.ok && notUnknownOption(rr.all) && said(rr.all), cc.desc);
    };
    refusal('dep-unknown', 'commit unknown to the repo (message names it)', ['--landed', `T7=${unknown}`, '--reason', reason], (s) => s.includes(unknown.slice(0, 7)));
    refusal('dep-offbase', 'commit not on base main (message names it)', ['--landed', `T7=${offBase}`, '--reason', reason], (s) => s.includes(offBase.slice(0, 7)));
    refusal('dep-notdep', 'T9 is not one of T8\'s depends-on (message names T9)', ['--landed', `T9=${landed}`, '--reason', reason], (s) => /\bT9\b/.test(s));
    refusal('dep-noreason', 'no --reason (message names --reason or owner)', ['--landed', `T7=${landed}`], (s) => /--reason|owner/i.test(s));
    refusal('dep-notowner', 'reason not owner-sourced (message names owner)', ['--landed', `T7=${landed}`, '--reason', 'front 2026-12-01: looks landed'], (s) => /owner/i.test(s));

    r = startT8('dep-landed', ['--landed', `T7=${landed}`, '--reason', reason]);
    const rec = taskJson('p2', 'dep-landed');
    const field = rec && Object.entries(rec).find(([, v]) => { const j = JSON.stringify(v); return j.includes('"T7"') && j.includes(landed) && j.includes(JSON.stringify(reason).slice(1, -1)); });
    check('(2) start --row T8 --landed T7=<ancestor of main> --reason "owner ..." starts', r.code === 0 && rec !== null, `exit ${r.code}; ${oneLine(r.all).slice(0, 160)}`);
    check('(2) task.json has a field naming row T7, the full commit and the reason', Boolean(field), field ? `field ${field[0]}: ${oneLine(JSON.stringify(field[1])).slice(0, 200)}` : `no top-level field holds "T7", ${landed.slice(0, 12)} and the reason; keys: ${rec ? Object.keys(rec).join(',') : 'no task.json'}`);
    let evLine = null;
    try { evLine = readFileSync(path.join(env.JSTACK_RECORDS, 'p2', 'dep-landed', 'events.jsonl'), 'utf8').split('\n').find((l) => l.includes(landed) && l.includes('"T7"')); } catch {}
    check('(2) events.jsonl has an event naming T7 and the commit', Boolean(evLine), evLine ? oneLine(evLine).slice(0, 200) : 'no event line holds "T7" and the full commit');
    check('(2) control: the plan file is never modified', sha(plan) === planSha, `sha256 ${sha(plan).slice(0, 12)} (was ${planSha.slice(0, 12)})`);

    // False-refusal side of the trust surface: a commit EQUAL to the base head, given abbreviated,
    // is accepted and recorded as the full hash. A separate plan copy keeps it from being a twin.
    const head = gitOk(repo, 'rev-parse', 'refs/heads/main');
    const planB = write(path.join(tmp, 'plan2b', 'plan.md'), PLAN);
    r = jstack(['start', '--repo', repo, '--brief', briefs.T8, '--id', 'dep-head', '--plan', planB, '--row', 'T8', ...noData, ...common, '--landed', `T7=${head.slice(0, 10)}`, '--reason', reason]);
    const recB = taskJson('p2', 'dep-head');
    const fieldB = recB && Object.entries(recB).find(([, v]) => { const j = JSON.stringify(v); return j.includes('"T7"') && j.includes(head); });
    check('(2) --landed T7=<abbreviated hash equal to the main head> starts and task.json records the full hash', r.code === 0 && Boolean(fieldB), `exit ${r.code}; ${fieldB ? `field ${fieldB[0]}: ${oneLine(JSON.stringify(fieldB[1])).slice(0, 160)}` : `no top-level field holds "T7" and ${head.slice(0, 12)} (full); ${oneLine(r.all).slice(0, 120)}`}`);
  }

  // ---- (3) superseding a never-built task removes its empty worktree and branch ----------------
  {
    const repo = makeRepo('p3');
    const wtOf = (id) => path.join(env.JSTACK_WORKTREES, 'p3', id);
    const registered = (p) => gitOk(repo, 'worktree', 'list', '--porcelain').split('\n').some((l) => l === `worktree ${p}`);
    const branchExists = (id) => git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/jstack/${id}`).status === 0;
    const pair = (n, oldId, newId, dirty) => {
      const plan = write(path.join(tmp, `plan3-${n}`, 'plan.md'), PLAN);
      const first = jstack(['start', '--repo', repo, '--brief', briefs.T7, '--id', oldId, '--plan', plan, '--row', 'T7', ...noData, ...common]);
      if (first.code !== 0) { check(`(3) setup: first start of ${oldId}`, false, `exit ${first.code}; ${oneLine(first.all)}`); return null; }
      const wt = realpathSync(wtOf(oldId));
      dirty?.(wt);
      const second = jstack(['start', '--repo', repo, '--brief', briefs.T7, '--id', newId, '--plan', plan, '--row', 'T7', ...noData, ...common]);
      const supersededOk = second.code === 0 && existsSync(path.join(env.JSTACK_RECORDS, 'p3', oldId, 'superseded.json')) && existsSync(path.join(env.JSTACK_RECORDS, 'p3', oldId, 'task.json')) && taskJson('p3', newId) !== null;
      check(`(3) control: ${newId} supersedes ${oldId}; superseded.json and ${oldId}'s records stay`, supersededOk, `exit ${second.code}; ${oneLine(second.all).slice(0, 160)}`);
      return { wt, second };
    };

    const clean = pair('clean', 'old-clean', 'new-clean');
    if (clean) {
      check('(3) clean never-built twin: its worktree directory is removed', !existsSync(clean.wt), existsSync(clean.wt) ? `${clean.wt} still exists` : 'gone');
      check('(3) clean never-built twin: git no longer lists its worktree', !registered(clean.wt), registered(clean.wt) ? '`git worktree list` still lists it' : 'not listed');
      check('(3) clean never-built twin: branch jstack/old-clean is deleted', !branchExists('old-clean'), branchExists('old-clean') ? 'refs/heads/jstack/old-clean still exists' : 'gone');
      check('(3) control: the successor new-clean keeps its worktree and branch', existsSync(wtOf('new-clean')) && branchExists('new-clean'), `worktree ${existsSync(wtOf('new-clean'))}, branch ${branchExists('new-clean')}`);
    }

    for (const [n, label, dirty, kept] of [
      ['untracked', 'an untracked file', (wt) => writeFileSync(path.join(wt, 'notes.txt'), 'work in progress\n'), (wt) => existsSync(path.join(wt, 'notes.txt'))],
      ['modified', 'an uncommitted edit to a tracked file', (wt) => writeFileSync(path.join(wt, 'README.md'), 'edited, not committed\n'), (wt) => readFileSync(path.join(wt, 'README.md'), 'utf8') === 'edited, not committed\n'],
    ]) {
      const oldId = `old-${n}`;
      const got = pair(n, oldId, `new-${n}`, dirty);
      if (!got) continue;
      const keptBoth = existsSync(got.wt) && kept(got.wt) && branchExists(oldId);
      check(`(3) control: twin with ${label} keeps its worktree, the change and its branch`, keptBoth, `worktree ${existsSync(got.wt)}, change ${existsSync(got.wt) && kept(got.wt)}, branch ${branchExists(oldId)}`);
      const line = got.second.all.split('\n').find((l) => l.includes(oldId) && /\bkep[t]|\bkeep/i.test(l) && /untracked|uncommitted|dirty|changes?|modified/i.test(l));
      check(`(3) twin with ${label}: one output line names ${oldId}, that it was kept, and why`, Boolean(line), line ? oneLine(line) : `no such line in: ${oneLine(got.second.all).slice(0, 200)}`);
    }
  }
}

let code;
try {
  main();
  for (const r of results) console.log(`${r.ok ? 'ok' : 'FAIL'} ${r.what}: ${r.value}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed}/${results.length} sub-checks passed`);
  code = failed ? 1 : 0;
} catch (error) {
  for (const r of results) console.log(`${r.ok ? 'ok' : 'FAIL'} ${r.what}: ${r.value}`);
  console.log(`setup error: ${error instanceof SetupError ? error.message : error.stack}`);
  code = 2;
} finally {
  cleanup();
}
process.exit(code);
