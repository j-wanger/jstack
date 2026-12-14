// Origin: H-1
// Done check for jstack H-1 (FINDINGS S1): a plan-row task stopped at the base gate no longer holds
// its row for good. A row task that was never built (no NNN-build run, branch still at baseRev, no
// run lock) is superseded by a new `start --plan --row` for the same row: start takes the old task's
// run lock, writes superseded.json, creates the new task, then appends a `superseded` event (the old
// task.json is never rewritten). Status shows SUPERSEDED; drive, build, gate and integrate on the old
// task refuse naming the successor before writing anything; dependents start once the successor
// lands. `jstack gate` on a base-gated, never-built task re-runs the base checks once, fresh, and a
// green re-run appends `base-gate-cleared` naming the red records it clears, so G-2's laundering rule
// exempts exactly those. Every hint gives a command that works with --row. Run from a jstack checkout:
//   node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repos, fake pi, fake claude).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { acquireRowLock, rowDependencies } from '../lib/store.mjs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const { fixture, NANA } = await import(pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href);
const T = { timeout: 240000 };
const NO_DATA = ['--no-data', 'the fixture change reads no surface it does not write'];
const NO_HARM = ['--no-harm', 'fixture tests existing behaviour, not judge sensitivity'];

// Every temporary directory this file makes (suites, plans, fixture roots) is removed at the end.
const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix) => { const d = realpathSync(mkdtempSync(path.join(tmpdir(), prefix))); made.push(d); return d; };

const PLAN = `# Plan

| id | repository | goal line | done check | depends on | rests on | promises |
|---|---|---|---|---|---|---|
| A | /repo | a | a test | none | no external data | none |
| B | /repo | b | b test | none | no external data | none |
| C | /repo | c | c test | A | no external data | none |

## Outcomes

| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Do a. | launch; a | sh a | front | A |
| O2 | Do b. | launch; b | sh b | front | B |
| O3 | Do c. | launch; c | sh c | front | C |
`;
const BRIEF = { A: ['O1', 'Do a.'], B: ['O2', 'Do b.'], C: ['O3', 'Do c.'] };
const briefText = (row) => `# Row ${row}\n\n## Purpose\nAdd feature.txt.\n\n## Outcomes\n- ${BRIEF[row][0]}: "${BRIEF[row][1]}" Journey: launch.\n`;

// A UI-suite stand-in outside the worktree. Run n fails while n <= the number in <dir>/fails (an
// XCTest-shaped failure line) and passes after; each run logs "n HEAD" to runs.log. The fails file
// is not named by the command, so it is not pinned, and a test may raise it to make later runs red.
// Barrier: while <dir>/hold exists, a run creates <dir>/waiting and blocks until <dir>/go exists,
// then removes all three, so later runs do not block.
function flakySuite(fails) {
  const dir = tmp('h1-suite-');
  writeFileSync(path.join(dir, 'fails'), `${fails}\n`);
  writeFileSync(path.join(dir, 'suite.sh'), [
    `d='${dir}'`,
    'if [ -f "$d/hold" ]; then : > "$d/waiting"; while [ ! -f "$d/go" ]; do sleep 0.05; done; rm -f "$d/hold" "$d/waiting" "$d/go"; fi',
    'n=$(cat "$d/count" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$d/count"',
    'echo "$n $(git rev-parse HEAD)" >> "$d/runs.log"',
    'if [ "$n" -le "$(cat "$d/fails")" ]; then echo "Test Case \'-[AppUITests testCameraTip]\' failed (flake, run $n)"; exit 1; fi',
    'echo "Test Suite \'All tests\' passed (run $n)"',
    '',
  ].join('\n'));
  const runs = () => (existsSync(path.join(dir, 'runs.log')) ? readFileSync(path.join(dir, 'runs.log'), 'utf8').trim().split('\n').map((l) => l.split(' ')) : []);
  return { dir, cmd: `sh ${dir}/suite.sh`, runs, count: () => runs().length, setFails: (n) => writeFileSync(path.join(dir, 'fails'), `${n}\n`) };
}

// t1 is plan row A (playbook feature, done `test -f feature.txt` unless `done` is given, the suite as
// --check). The plan lives in a directory whose name has a space, so a hint must quote it.
function rowFixture({ modes = ['build-ok', 'review-land'], suite = flakySuite(0), playbook = true, done = 'test -f feature.txt' } = {}) {
  const plan = path.join(tmp('h1 plan-'), 'plan.md');
  writeFileSync(plan, PLAN);
  const pb = (on) => (on ? ['--playbook', 'feature', '--no-min-cases', 'existing row fixture', '--done', done] : ['--playbook', 'none']);
  const f = fixture(modes, { checks: [suite.cmd], extra: ['--plan', plan, '--row', 'A', ...pb(playbook)], brief: briefText('A') });
  made.push(f.root);
  const briefs = {};
  for (const row of Object.keys(BRIEF)) { briefs[row] = path.join(f.root, `brief-${row}.md`); writeFileSync(briefs[row], briefText(row)); }
  const startRow = (id, row, { checks = [suite.cmd], extra = [], withPlaybook = playbook, planArgs = ['--plan', plan, '--row', row] } = {}) => f.nana('start', '--repo', f.repo, '--brief', briefs[row], '--id', id, ...NO_DATA, ...NO_HARM,
    ...checks.flatMap((c) => ['--check', c]), ...pb(withPlaybook), ...planArgs, ...extra);
  const dir = (id) => path.join(f.root, 'records', 'proj', id);
  const read = (id, file) => readFileSync(path.join(dir(id), file), 'utf8');
  const events = (id) => read(id, 'events.jsonl').trim().split('\n').map((l) => JSON.parse(l));
  const statusOf = (id) => { const r = f.nana('status', id, '--json'); assert.equal(r.code, 0, `stage: status ${id} failed: ${r.all}`); return JSON.parse(r.out); };
  const builds = (id) => { try { return readdirSync(path.join(dir(id), 'runs')).filter((n) => /^\d{3,}-build$/.test(n)); } catch { return []; } };
  // Immutable check records of t1 at a revision (not triage records), with their parsed values.
  const records = (id, rev) => { try { return readdirSync(path.join(dir(id), 'checks')).filter((n) => n.startsWith(`${rev}.`) && n.endsWith('.record.json') && !n.includes('.triage.')).sort(); } catch { return []; } };
  const recordValue = (id, name) => JSON.parse(readFileSync(path.join(dir(id), 'checks', name), 'utf8'));
  const suiteRed = (id, name) => recordValue(id, name).results.some((r) => r.command === suite.cmd && r.exit !== 0);
  return { f, plan, suite, startRow, dir, read, events, statusOf, builds, records, recordValue, suiteRed };
}

// Nothing of a refused start may exist: no records directory, no worktree, no branch.
function nothingCreated(f, id) {
  assert.equal(existsSync(path.join(f.root, 'records', 'proj', id)), false, `a refused start left the records directory records/proj/${id}`);
  assert.equal(existsSync(path.join(f.root, 'worktrees', 'proj', id)), false, `a refused start left a worktree for ${id}`);
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/jstack/${id}`], { cwd: f.repo }).status, 1, `a refused start left branch jstack/${id}`);
}

// Every file under a directory with its sha256: a refused command must leave this map unchanged.
function snapshot(dir) {
  const outMap = {};
  const walk = (rel) => {
    for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isDirectory()) walk(r);
      else outMap[r] = createHash('sha256').update(readFileSync(path.join(dir, r))).digest('hex');
    }
  };
  walk('');
  return outMap;
}

// The backticked span of a hint that carries `--plan`, split as /bin/sh would split it.
function planSpan(text, where) {
  const span = [...text.matchAll(/`([^`]*--plan[^`]*)`/g)].map((m) => m[1]).find((s) => /--row/.test(s));
  assert.ok(span, `${where} has no backticked \`--plan <plan> --row <row>\` for a replacement start: ${text}`);
  const r = spawnSync('/bin/sh', ['-c', `set -- ${span}\nfor a do printf '%s\\0' "$a"; done`], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${where}: the shell cannot parse ${span}: ${r.stderr}`);
  return r.stdout.split('\0').slice(0, -1);
}
function assertPlanRow(args, plan, row, where) {
  const at = (flag) => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1]; };
  assert.equal(at('--plan'), plan, `${where}: --plan does not give this task's plan path as one shell word: ${JSON.stringify(args)}`);
  assert.equal(at('--row'), row, `${where}: --row is not ${row}: ${JSON.stringify(args)}`);
  return ['--plan', at('--plan'), '--row', at('--row')];
}

// t1 stopped at the base gate by the flaky suite (first <fails> runs fail).
function baseGated(opts = {}) {
  const x = rowFixture({ suite: flakySuite(opts.fails ?? 1), ...opts });
  const g = x.f.nana('gate', 't1');
  assert.equal(g.code, 1, `stage: the gate did not stop on the flaky suite: ${g.all}`);
  assert.match(g.all, /gate: STOP/, `stage: no gate stop: ${g.all}`);
  assert.equal(x.statusOf('t1').state, 'base-gate', 'stage: t1 is not base-gated');
  assert.equal(x.suite.count(), 1, 'stage: the gate ran the suite once');
  return x;
}

// A jstack command in the background, with its combined output and exit code.
function background(f, ...args) {
  const child = spawn(process.execPath, [NANA, ...args], { env: f.env });
  let all = '';
  child.stdout.on('data', (c) => { all += c; });
  child.stderr.on('data', (c) => { all += c; });
  const done = new Promise((resolve) => child.on('close', (code) => resolve({ code, all })));
  return { child, done, output: () => all };
}
async function waitFile(file, bg, ms = 60000) {
  const end = Date.now() + ms;
  let exited = false;
  bg.done.then(() => { exited = true; });
  while (Date.now() < end) {
    if (existsSync(file)) return;
    if (exited) throw new Error(`stage: the background command exited before reaching the suite barrier: ${bg.output()}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`stage: the suite barrier was not reached in ${ms} ms: ${bg.output()}`);
}
async function finish(bg, ms = 90000) {
  let timer;
  const t = new Promise((resolve) => { timer = setTimeout(() => { bg.child.kill('SIGKILL'); resolve({ code: 'timeout', all: bg.output() }); }, ms); });
  const r = await Promise.race([bg.done, t]);
  clearTimeout(timer);
  return r;
}

// `jstack check` exits 1 at base because the feature done check is red there; read the suite's line.
const suiteResult = (out, suite) => { const m = out.split('\n').find((l) => l.includes(`) ${suite.cmd} — `)); assert.ok(m, `stage: no suite line in: ${out}`); return m.trim().split(' ')[0]; };
const iso = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(s) && Number.isFinite(Date.parse(s));

test('1. a new start for the row of a base-gated, never-built task supersedes it: marker {by, at, baseRev} and one event in the old task, task.json untouched, named in the output, status SUPERSEDED', T, () => {
  const x = baseGated();
  const { f } = x;
  const baseRev = x.statusOf('t1').baseRev;
  const taskBefore = x.read('t1', 'task.json');
  const eventsBefore = x.read('t1', 'events.jsonl');
  const startedAt = Date.now() - 1000;
  const r = x.startRow('t1b', 'A');
  assert.equal(r.code, 0, `a replacement start for row A was refused although t1 never built (tip at baseRev, no build): ${r.all}`);
  assert.match(r.all, /supersed/i, `start says it supersedes the old task: ${r.all}`);
  assert.match(r.all, /\bproj\/t1\b/, `start names the superseded task proj/t1: ${r.all}`);
  assert.ok(existsSync(path.join(x.dir('t1b'), 'task.json')), 'the successor task was created');
  const marker = JSON.parse(x.read('t1', 'superseded.json'));
  assert.equal(marker.by, 'proj/t1b', `superseded.json names the successor as <project>/<id>: ${JSON.stringify(marker)}`);
  assert.ok(iso(marker.at) && Date.parse(marker.at) >= startedAt && Date.parse(marker.at) <= Date.now(), `superseded.json has an ISO time from this start: ${JSON.stringify(marker)}`);
  assert.equal(marker.baseRev, baseRev, `superseded.json records the superseded task's baseRev: ${JSON.stringify(marker)}`);
  const eventsAfter = x.read('t1', 'events.jsonl');
  assert.ok(eventsAfter.startsWith(eventsBefore), 't1 events.jsonl was rewritten, not appended to');
  const ev = x.events('t1').filter((e) => e.kind === 'superseded');
  assert.equal(ev.length, 1, `exactly one superseded event in t1: ${JSON.stringify(ev)}`);
  assert.equal(ev[0].by, 'proj/t1b', `the event names the successor: ${JSON.stringify(ev[0])}`);
  assert.equal(x.read('t1', 'task.json'), taskBefore, 't1 task.json was rewritten in place');
  const s = x.statusOf('t1');
  assert.equal(s.state, 'superseded', `status of t1: ${s.state} — ${s.next}`);
  assert.match(s.next, /\bproj\/t1b\b/, `the next action names the successor: ${s.next}`);
  const text = f.nana('status', 't1');
  assert.match(text.out.split('\n')[0], /^proj\/t1: SUPERSEDED$/, `status line: ${text.out}`);
  assert.equal(x.read('t1', 'task.json'), taskBefore, 'reading status rewrote t1 task.json');
  const s2 = x.statusOf('t1b');
  assert.equal(s2.state, 'ready-to-build', `the successor starts ready to build: ${s2.state}`);
});

test('2. drive, build, gate and integrate on a superseded task refuse naming the successor; no file under the task changes (no SUMMARY.md, no event), nothing runs', T, () => {
  const x = baseGated();
  const { f } = x;
  const r = x.startRow('t1b', 'A');
  assert.equal(r.code, 0, `a replacement start for row A was refused although t1 never built: ${r.all}`);
  const before = snapshot(x.dir('t1'));
  const mainBefore = f.g('rev-parse', 'refs/heads/main');
  for (const cmd of [['drive', 't1'], ['build', 't1', '--wait'], ['gate', 't1'], ['integrate', 't1']]) {
    const o = f.nana(...cmd);
    assert.notEqual(o.code, 0, `${cmd.join(' ')} on a superseded task exited 0: ${o.all}`);
    assert.match(o.all, /\bproj\/t1b\b/, `${cmd.join(' ')} names the successor proj/t1b: ${o.all}`);
    assert.match(o.all, /supersed/i, `${cmd.join(' ')} says the task is superseded: ${o.all}`);
    assert.deepEqual(snapshot(x.dir('t1')), before, `${cmd.join(' ')} on a superseded task wrote under records/proj/t1 (a summary, an event, a lock or a run)`);
  }
  assert.equal(x.suite.count(), 1, 'drive or gate ran the suite again for the superseded task');
  assert.equal(f.calls().length, 0, 'a builder or reviewer was launched for the superseded task');
  assert.equal(f.leadCalls().length, 0, 'a Lead was launched for the superseded task');
  assert.equal(f.g('rev-parse', 'refs/heads/main'), mainBefore, 'main moved');
  assert.equal(x.statusOf('t1').state, 'superseded');
});

test('3. dependents: row C stays refused while the successor is unlanded, then starts once it lands, depending on the successor', T, () => {
  const x = baseGated();
  const { f } = x;
  const r = x.startRow('t1b', 'A');
  assert.equal(r.code, 0, `a replacement start for row A was refused, so row C can never start: ${r.all}`);
  const early = x.startRow('t3', 'C', { checks: ['test -f README.md'], withPlaybook: false });
  assert.notEqual(early.code, 0, `C started while A's successor has not landed: ${early.all}`);
  assert.match(early.all, /\bt1b\b/, `the refusal names the unlanded successor: ${early.all}`);
  nothingCreated(f, 't3');
  const d = f.nana('drive', 't1b');
  assert.equal(d.code, 0, `stage: the successor did not land: ${d.all}`);
  assert.equal(x.statusOf('t1b').state, 'integrated', 'stage: t1b not integrated');
  const landed = JSON.parse(x.read('t1b', 'integrated.json'));
  const ok = x.startRow('t3', 'C', { checks: ['test -f README.md'], withPlaybook: false });
  assert.equal(ok.code, 0, `row C must start once A's successor has landed: ${ok.all}`);
  const rec = JSON.parse(x.read('t3', 'task.json'));
  assert.deepEqual((rec.dependsOn ?? []).map((y) => [y.row, y.task, y.integratedTip]), [['A', 't1b', landed.tip]], `dependsOn: ${JSON.stringify(rec.dependsOn)}`);
  assert.equal(x.statusOf('t1').state, 'superseded');
});

test('4. a never-driven row task is superseded too; starts refused or failing for another reason supersede nothing; a later valid start supersedes the successor and leaves the first marker alone', T, () => {
  const x = rowFixture({ playbook: false });
  const { f } = x;
  assert.equal(x.statusOf('t1').state, 'ready-to-build', 'stage: t1 never driven');
  const r = x.startRow('t1b', 'A');
  assert.equal(r.code, 0, `a replacement start for row A was refused although t1 was never driven: ${r.all}`);
  assert.match(r.all, /supersed/i);
  assert.equal(x.statusOf('t1').state, 'superseded');
  const t1Marker = x.read('t1', 'superseded.json');
  const t1Events = x.read('t1', 'events.jsonl');
  // t1b is now the unbuilt holder of row A. Each start below is refused (or fails while creating) for
  // a reason other than the row; t1b must stay exactly as it was.
  const t1bBefore = snapshot(x.dir('t1b'));
  const unchanged = (label) => {
    assert.deepEqual(snapshot(x.dir('t1b')), t1bBefore, `${label}: t1b's records changed (a marker or an event was written)`);
    assert.equal(x.statusOf('t1b').state, 'ready-to-build', `${label}: t1b is no longer ready-to-build`);
    assert.equal(x.read('t1', 'superseded.json'), t1Marker, `${label}: t1's marker changed`);
    assert.equal(x.read('t1', 'events.jsonl'), t1Events, `${label}: t1's events changed`);
  };
  const late = [
    ['a missing --pin file', 't1c', { extra: ['--pin', path.join(f.root, 'no-such-file')] }],
    ['--max-builds 0', 't1c', { extra: ['--max-builds', '0'] }],
    ['--check-secs abc', 't1c', { extra: ['--check-secs', 'abc'] }],
    ['an unknown --playbook', 't1c', { extra: ['--playbook', 'no-such-playbook', '--done', 'test -f feature.txt'] }],
    ['the id of an existing task', 't1', {}],
  ];
  for (const [label, id, opts] of late) {
    const bad = x.startRow(id, 'A', opts);
    assert.notEqual(bad.code, 0, `stage: a start with ${label} was accepted: ${bad.all}`);
    if (id !== 't1') nothingCreated(f, id);
    unchanged(label);
  }
  // An existing branch and an existing worktree path are refused before anything is created.
  f.g('branch', 'jstack/t1d');
  const branchTip = f.g('rev-parse', 'refs/heads/jstack/t1d');
  const br = x.startRow('t1d', 'A');
  assert.notEqual(br.code, 0, `stage: a start whose branch exists was accepted: ${br.all}`);
  assert.equal(existsSync(x.dir('t1d')), false, 'a start refused for an existing branch left records');
  assert.equal(f.g('rev-parse', 'refs/heads/jstack/t1d'), branchTip, 'a refused start moved an existing branch');
  unchanged('an existing branch');
  mkdirSync(path.join(f.root, 'worktrees', 'proj', 't1e'), { recursive: true });
  const wt = x.startRow('t1e', 'A');
  assert.notEqual(wt.code, 0, `stage: a start whose worktree path exists was accepted: ${wt.all}`);
  assert.equal(existsSync(x.dir('t1e')), false, 'a start refused for an existing worktree path left records');
  unchanged('an existing worktree path');
  // A start that fails while creating the task (git cannot create jstack/t1f beside jstack/t1f/x)
  // must take back the marker it wrote.
  f.g('branch', 'jstack/t1f/x');
  const cf = x.startRow('t1f', 'A');
  assert.notEqual(cf.code, 0, `stage: git created jstack/t1f beside jstack/t1f/x: ${cf.all}`);
  unchanged('a start that failed while creating the task');
  // A valid start now supersedes t1b; t1 keeps its one marker and one event.
  const ok = x.startRow('t1c', 'A');
  assert.equal(ok.code, 0, `a valid start for row A after the refused ones: ${ok.all}`);
  assert.match(ok.all, /supersed/i);
  assert.match(ok.all, /\bproj\/t1b\b/, `start names the task it supersedes, t1b: ${ok.all}`);
  assert.doesNotMatch(ok.all, /supersed\w* proj\/t1\b/, `start superseded t1 a second time: ${ok.all}`);
  assert.equal(JSON.parse(x.read('t1b', 'superseded.json')).by, 'proj/t1c', 't1b names t1c');
  assert.equal(x.read('t1', 'superseded.json'), t1Marker, "t1's marker was rewritten by the second supersede");
  assert.equal(x.events('t1').filter((e) => e.kind === 'superseded').length, 1, 't1 got a second superseded event');
  assert.match(x.statusOf('t1').next, /\bproj\/t1b\b/, 't1 still names its own successor t1b');
  assert.equal(x.statusOf('t1c').state, 'ready-to-build');
});

// Origin: H-1 replay. Exercise the underlying record reader independently
// of the row admission guard, including records published by older clients.
test('a stale row snapshot cannot skip a successor published by another start', T, () => {
  const x = rowFixture();
  const before = process.env.JSTACK_RECORDS;
  const read = fs.readdirSync;
  try {
    process.env.JSTACK_RECORDS = x.f.env.JSTACK_RECORDS;
    fs.readdirSync = (dir, ...args) => {
      const entries = read(dir, ...args);
      if (dir === path.dirname(x.dir('t1'))) {
        const r = x.startRow('winner', 'A');
        assert.equal(r.code, 0, r.all);
      }
      return entries;
    };
    syncBuiltinESMExports();
    assert.throws(() => rowDependencies({ project: 'proj', repo: x.f.repo, plan: x.plan,
      row: 'A', dependencies: [], base: 'main' }), /proj\/winner/);
  } finally {
    fs.readdirSync = read;
    syncBuiltinESMExports();
    if (before === undefined) delete process.env.JSTACK_RECORDS;
    else process.env.JSTACK_RECORDS = before;
  }
  assert.equal(JSON.parse(x.read('t1', 'superseded.json')).by, 'proj/winner');
});

// Origin: H-1 supplemental replay. Hold the first start after its final
// lookup and before task.json publication. There is no twin to lock yet.
test('two simultaneous first starts for the same row cannot both publish', T, async () => {
  const x = rowFixture({ playbook: false });
  const { f, plan } = x;
  const bin = path.join(f.root, 'bin'), waiting = path.join(f.root, 'waiting'), go = path.join(f.root, 'go');
  const alias = path.join(f.root, 'alias.md');
  symlinkSync(plan, alias);
  mkdirSync(bin);
  const git = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh
if [ "$1" = worktree ] && [ "$2" = add ] && [ "$4" = jstack/first ]; then
  touch '${waiting}'
  while [ ! -e '${go}' ]; do sleep 0.05; done
fi
exec '${git}' "$@"
`, { mode: 0o755 });
  const bg = background({ env: { ...f.env, PATH: bin + ':' + f.env.PATH } }, 'start', '--repo', f.repo,
    '--brief', path.join(f.root, 'brief-B.md'), '--id', 'first', '--plan', plan, '--row', 'B',
    '--playbook', 'none', '--check', 'true', ...NO_DATA, ...NO_HARM);
  let loser;
  try {
    await waitFile(waiting, bg);
    loser = x.startRow('second', 'B', { planArgs: ['--plan', alias, '--row', 'B'] });
  } finally { writeFileSync(go, ''); }
  const first = await finish(bg);
  assert.equal(first.code, 0, first.all);
  assert.equal(loser.code, 1, loser.all);
  assert.ok(loser.all.includes('proj/first') && loser.all.includes(String(bg.child.pid)), loser.all);
  nothingCreated(f, 'second');
  assert.equal(x.statusOf('first').state, 'ready-to-build');
  assert.equal(x.statusOf('t1').state, 'ready-to-build');
});

test('different rows and plans can start independently and a foreign row lock is never reclaimed', T, () => {
  const x = rowFixture({ playbook: false });
  const before = process.env.JSTACK_RECORDS;
  try {
    process.env.JSTACK_RECORDS = x.f.env.JSTACK_RECORDS;
    const release = acquireRowLock({ project: 'proj', repo: x.f.repo, planRealpath: x.plan, row: 'A', id: 'old' });
    const dir = path.dirname(x.dir('t1'));
    const file = path.join(dir, readdirSync(dir).find(f => f.startsWith('.row-')));
    assert.equal(x.startRow('other-row', 'B').code, 0);
    const plan = path.join(x.f.root, 'another.md');
    writeFileSync(plan, PLAN);
    assert.equal(x.startRow('other-plan', 'A', { planArgs: ['--plan', plan, '--row', 'A'] }).code, 0);
    const stale = JSON.stringify({ task: 'proj/stale', pid: 99999999, token: 'foreign' });
    writeFileSync(file, stale);
    release();
    const blocked = x.startRow('blocked', 'A');
    assert.equal(blocked.code, 1, blocked.all);
    assert.ok(blocked.all.includes(file) && blocked.all.includes('proj/stale'), blocked.all);
    assert.equal(readFileSync(file, 'utf8'), stale);
    nothingCreated(x.f, 'blocked');
    assert.deepEqual(readdirSync(dir).filter(f => f.startsWith('.row-')), [path.basename(file)]);
  } finally {
    if (before === undefined) delete process.env.JSTACK_RECORDS;
    else process.env.JSTACK_RECORDS = before;
  }
});

test('5. torn or unexpected state crashes, naming it: an unparsable or schema-invalid superseded.json (start --row and status), a marker naming a task that does not exist, a twin branch that cannot be resolved; nothing is created', T, () => {
  const x = rowFixture({ playbook: false });
  const { f } = x;
  const baseRev = x.statusOf('t1').baseRev;
  const marker = path.join(x.dir('t1'), 'superseded.json');
  const at = new Date().toISOString();
  const invalid = [
    ['torn JSON', '{"by": "t1'],
    ['null', 'null'],
    ['an empty object', '{}'],
    ['an unqualified successor', JSON.stringify({ by: 't1b', at, baseRev })],
    ['a time that is not ISO', JSON.stringify({ by: 'proj/t1b', at: 'yesterday', baseRev })],
    ['another baseRev', JSON.stringify({ by: 'proj/t1b', at, baseRev: '0'.repeat(40) })],
  ];
  for (const [label, text] of invalid) {
    writeFileSync(marker, text);
    const r = x.startRow('t1b', 'A');
    assert.ok(r.all.includes(marker), `start --row did not name the ${label} marker ${marker}: ${r.all}`);
    assert.notEqual(r.code, 0, `start --row went on past a marker with ${label}: ${r.all}`);
    nothingCreated(f, 't1b');
    const s = f.nana('status', 't1');
    assert.notEqual(s.code, 0, `status read past a marker with ${label}: ${s.all}`);
    assert.ok(s.all.includes(marker), `status names the marker with ${label}: ${s.all}`);
  }
  // An interrupted start: the marker names a successor whose task record was never written.
  writeFileSync(marker, JSON.stringify({ by: 'proj/ghost', at, baseRev }));
  const ghost = x.startRow('t1b', 'A');
  assert.notEqual(ghost.code, 0, `start --row went on past a marker naming a missing task: ${ghost.all}`);
  assert.ok(ghost.all.includes(marker) && /ghost/.test(ghost.all), `the refusal names the marker and the missing successor: ${ghost.all}`);
  nothingCreated(f, 't1b');
  // An unbuilt twin whose branch is gone.
  rmSync(marker);
  f.g('worktree', 'remove', '--force', path.join(f.root, 'worktrees', 'proj', 't1'));
  f.g('branch', '-D', 'jstack/t1');
  const nb = x.startRow('t1b', 'A');
  assert.notEqual(nb.code, 0, `start --row went on past a twin whose branch is gone: ${nb.all}`);
  assert.match(nb.all, /refs\/heads\/jstack\/t1\b/, `the error names the unresolvable branch: ${nb.all}`);
  nothingCreated(f, 't1b');
});

test('6. re-gate a flake: jstack gate on a base-gated, never-built task re-runs the base checks once; red stays base-gate with no clear, green appends one base-gate-cleared naming the red records; status follows the latest stop or clear; logs and records are kept; drive reuses the green gate and lands', T, () => {
  const x = baseGated({ fails: 2 });
  const { f, suite } = x;
  const baseRev = x.statusOf('t1').baseRev;
  const firstLogPath = JSON.parse(x.read('t1', `checks/${baseRev}.json`)).results.find((r) => r.command === suite.cmd).log;
  const firstLog = readFileSync(firstLogPath);
  const eventsBefore = x.read('t1', 'events.jsonl');
  const clears = () => x.events('t1').filter((e) => e.kind === 'base-gate-cleared');
  const again = f.nana('gate', 't1');
  assert.match(again.all, /gate: STOP/, `jstack gate on a base-gated task did not re-run the base checks: ${again.all}`);
  assert.equal(suite.count(), 2, 'the re-gate ran the suite exactly once more');
  assert.equal(again.code, 1, 'a re-gate that is still red exits 1');
  assert.equal(clears().length, 0, 'a red re-gate appended base-gate-cleared');
  assert.equal(x.statusOf('t1').state, 'base-gate', 'still red: still base-gate');
  // Drive itself never re-runs the base checks of a base-gated task.
  const d1 = f.nana('drive', 't1');
  assert.equal(d1.code, 1, `drive of a base-gated task: ${d1.all}`);
  assert.equal(suite.count(), 2, 'drive re-ran the base checks of a base-gated task');
  assert.deepEqual(x.builds('t1'), [], 'drive built past the base gate');
  const green = f.nana('gate', 't1');
  assert.equal(green.code, 0, `the third gate run is green and must pass: ${green.all}`);
  assert.match(green.all, /gate: pass/);
  assert.equal(suite.count(), 3, 'the green re-gate ran the suite once');
  assert.equal(x.statusOf('t1').state, 'ready-to-build', 'a green re-gate replaces the base-gate stop');
  assert.ok(x.read('t1', 'events.jsonl').startsWith(eventsBefore), 'the old base-gate evidence was rewritten instead of appended to');
  assert.equal(x.events('t1').filter((e) => e.kind === 'base-gate').length, 2, 'both red gate runs stay in events.jsonl');
  // The clear names the green record and exactly the red records at baseRev it clears.
  const recs = x.records('t1', baseRev);
  assert.equal(recs.length, 3, `three immutable check records at baseRev (none deleted): ${recs}`);
  const reds = recs.filter((n) => x.suiteRed('t1', n));
  assert.equal(reds.length, 2, 'two of them have the red suite');
  const c = clears();
  assert.equal(c.length, 1, `exactly one base-gate-cleared after the green re-gate: ${JSON.stringify(c)}`);
  assert.equal(c[0].revision, baseRev, 'the clear is bound to baseRev');
  assert.deepEqual([...(c[0].cleared ?? [])].map((p) => path.basename(p)).sort(), reds, `the clear lists exactly the red records it clears: ${JSON.stringify(c[0])}`);
  assert.ok(recs.includes(path.basename(String(c[0].record))) && !x.suiteRed('t1', path.basename(c[0].record)), `the clear names the green record of the re-gate: ${JSON.stringify(c[0])}`);
  assert.deepEqual(readFileSync(firstLogPath), firstLog, 'a later gate run overwrote the log of the first red run');
  // A later red gate after the clear is the latest event again: status follows it; a green one clears it.
  suite.setFails(5);
  const red2 = f.nana('gate', 't1');
  assert.equal(red2.code, 1, `a red gate after the clear stops: ${red2.all}`);
  assert.equal(x.statusOf('t1').state, 'base-gate', 'a red gate after a clear: base-gate again');
  assert.equal(clears().length, 1, 'a red gate appended a clear');
  const red3 = f.nana('gate', 't1');
  assert.equal(red3.code, 1, `stage: run 5 is still red: ${red3.all}`);
  const green3 = f.nana('gate', 't1');
  assert.equal(green3.code, 0, `run 6 is green: ${green3.all}`);
  assert.equal(clears().length, 2, 'the second green re-gate appended a second clear');
  assert.equal(clears()[1].cleared.length, 4, 'the second clear lists all four red records at baseRev');
  assert.equal(x.statusOf('t1').state, 'ready-to-build');
  const d2 = f.nana('drive', 't1');
  assert.equal(d2.code, 0, `drive after a green re-gate must land: ${d2.all}`);
  assert.match(d2.all, /reused from `jstack gate`/, `drive reuses the green re-gate: ${d2.all}`);
  assert.equal(suite.runs().filter(([, head]) => head === baseRev).length, 6, 'the suite ran at the base only for the six gate runs');
  assert.equal(x.statusOf('t1').state, 'integrated');
});

test('7. a re-gate runs the suite fresh: a sibling row\'s stored green suite record at the same base tree is not reused', T, () => {
  const x = baseGated({ fails: 1 });
  const { f, suite } = x;
  const baseRev = x.statusOf('t1').baseRev;
  const t2 = x.startRow('t2', 'B');
  assert.equal(t2.code, 0, `stage: row B start: ${t2.all}`);
  const g2 = f.nana('gate', 't2');
  assert.equal(g2.code, 0, `stage: row B's gate is green: ${g2.all}`);
  assert.equal(suite.count(), 2, 'stage: row B ran the suite');
  const seed = JSON.parse(x.read('t2', `checks/${baseRev}.json`));
  assert.ok(seed.reusable && seed.results.some((r) => r.command === suite.cmd && r.exit === 0 && !r.reusedFrom), `stage: row B's green suite record is reusable: ${JSON.stringify(seed)}`);
  const re = f.nana('gate', 't1');
  assert.equal(re.code, 0, `the re-gate of t1 must pass on a fresh green run: ${re.all}`);
  assert.equal(suite.count(), 3, 'the re-gate did not run the suite (it reused a stored pass)');
  const gate = JSON.parse(x.read('t1', 'gate.json'));
  const r = gate.results.find((y) => y.command === suite.cmd);
  assert.equal(r.reusedFrom ?? null, null, `the re-gate's suite result was reused: ${JSON.stringify(r)}`);
  assert.equal(r.exit, 0);
});

test('8. a red suite record at baseRev written after the clear still counts: G-2\'s laundering rule blocks the first build', T, () => {
  const x = baseGated({ fails: 1, done: 'test "$H1_SUITE_ONLY" = 1' });
  const { f, suite } = x;
  const re = f.nana('gate', 't1');
  assert.equal(re.code, 0, `the re-gate is green: ${re.all}`);
  assert.equal(x.statusOf('t1').state, 'ready-to-build', 'stage: cleared');
  suite.setFails(3);
  // Fail-fast requires the done check to pass before exercising the suite manually.
  f.env.H1_SUITE_ONLY = '1';
  assert.equal(suiteResult(f.nana('check', 't1').all, suite), 'FAIL', 'stage: run 3 is red');
  assert.equal(suiteResult(f.nana('check', 't1').all, suite), 'pass', 'stage: run 4 is green');
  delete f.env.H1_SUITE_ONLY;
  assert.equal(suite.count(), 4, 'stage: four suite runs');
  const d = f.nana('drive', 't1');
  assert.notEqual(d.code, 0, `drive built past a red→green suite pair at baseRev that no re-gate cleared: ${d.all}`);
  assert.match(d.all, /the base is already red:.*later green check does not clear it/, `drive refuses laundered base evidence: ${d.all}`);
  assert.deepEqual(x.builds('t1'), [], 'a build ran');
  assert.equal(f.calls().length, 0, 'a builder was launched');
});

test('9. a stop that is not a red suite (the done check passes at base): the hint offers only a replacement start, and a re-gate re-runs everything and does not clear it', T, () => {
  const x = rowFixture({ suite: flakySuite(0), done: 'test -f README.md' });
  const { f, plan } = x;
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 1, `stage: the gate did not stop: ${g.all}`);
  assert.match(g.all, /already passes at base/, `stage: ${g.all}`);
  assertPlanRow(planSpan(g.all, 'the gate STOP'), plan, 'A', 'the gate STOP');
  assert.ok(!g.all.includes('jstack gate proj/t1'), `the STOP offers a re-gate for a done check that passes at base: ${g.all}`);
  const s = x.statusOf('t1');
  assert.equal(s.state, 'base-gate', 'stage');
  assertPlanRow(planSpan(s.next, 'status next'), plan, 'A', 'status next');
  assert.ok(!s.next.includes('jstack gate'), `status offers a re-gate for a done check that passes at base: ${s.next}`);
  const again = f.nana('gate', 't1');
  assert.equal(again.code, 1, `the re-gate must stop again: ${again.all}`);
  assert.match(again.all, /already passes at base/, `the re-gate ran the done check again: ${again.all}`);
  assert.equal(x.suite.count(), 2, 'the re-gate ran the suite too');
  assert.equal(x.events('t1').filter((e) => e.kind === 'base-gate-cleared').length, 0, 'a re-gate whose done check passes at base cleared the stop');
  assert.equal(x.statusOf('t1').state, 'base-gate');
});

test('10. hints give commands that work with --row: gate STOP and status name `jstack gate <task>` and a replacement `--plan <quoted plan> --row A`; both run as given', T, () => {
  const x = rowFixture({ suite: flakySuite(1) });
  const { f, plan } = x;
  assert.match(plan, / /, 'stage: the plan path has a space');
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 1, `stage: gate did not stop: ${g.all}`);
  assert.ok(g.all.includes('jstack gate proj/t1'), `the gate STOP names \`jstack gate proj/t1\` to re-run a flake once: ${g.all}`);
  assertPlanRow(planSpan(g.all, 'the gate STOP'), plan, 'A', 'the gate STOP');
  const s = x.statusOf('t1');
  assert.equal(s.state, 'base-gate', 'stage');
  assert.ok(s.next.includes('`jstack gate proj/t1`'), `status next names \`jstack gate proj/t1\`: ${s.next}`);
  assertPlanRow(planSpan(s.next, 'status next'), plan, 'A', 'status next');
  // The status's re-gate command works as given.
  const cmd = s.next.match(/`jstack (gate proj\/t1)`/)[1].split(' ');
  const rerun = f.nana(...cmd);
  assert.equal(rerun.code, 0, `the command status gave did not work: ${rerun.all}`);
  assert.match(rerun.all, /gate: pass/);
  assert.match(rerun.all, /supersed/i, `the gate pass hint says the replacement supersedes this task: ${rerun.all}`);
  // The gate pass hint's replacement, as the shell splits it, starts a task that supersedes t1.
  const planArgs = assertPlanRow(planSpan(rerun.all, 'the gate pass hint'), plan, 'A', 'the gate pass hint');
  const rep = x.startRow('t1b', 'A', { planArgs });
  assert.equal(rep.code, 0, `the replacement the hint gave was refused: ${rep.all}`);
  assert.equal(x.statusOf('t1').state, 'superseded');
});

test('11. races, with a barrier inside the suite: a drive past its base gate cannot build a task superseded meanwhile, and a green re-gate finishing on a task superseded meanwhile does not clear it', T, async () => {
  // (i) drive t1 is inside its base gate (suite held) when t1b supersedes t1.
  {
    const x = rowFixture({ suite: flakySuite(0) });
    const { f, suite } = x;
    const mainBefore = f.g('rev-parse', 'refs/heads/main');
    writeFileSync(path.join(suite.dir, 'hold'), '');
    const bg = background(f, 'drive', 't1');
    let r;
    try {
      await waitFile(path.join(suite.dir, 'waiting'), bg);
      r = x.startRow('t1b', 'A');
    } finally { writeFileSync(path.join(suite.dir, 'go'), ''); }
    const d = await finish(bg);
    assert.equal(r.code, 0, `a replacement start was refused while drive of t1 was in its base gate (drive holds no lock there): ${r.all}`);
    assert.notEqual(d.code, 0, `drive of t1 went on after t1 was superseded: ${d.all}`);
    assert.match(d.all, /\bproj\/t1b\b/, `the drive refusal names the successor: ${d.all}`);
    assert.deepEqual(x.builds('t1'), [], 'build admission let a superseded task build');
    assert.equal(f.calls().length, 0, 'a builder was launched for the superseded task');
    assert.equal(f.g('rev-parse', 'refs/heads/main'), mainBefore, 'main moved');
    assert.equal(x.statusOf('t1').state, 'superseded');
  }
  // (ii) a re-gate of t1 is inside the suite (held; this run will pass) when t1b supersedes t1.
  {
    const x = baseGated({ fails: 1 });
    const { f, suite } = x;
    writeFileSync(path.join(suite.dir, 'hold'), '');
    const bg = background(f, 'gate', 't1');
    let r;
    try {
      await waitFile(path.join(suite.dir, 'waiting'), bg);
      r = x.startRow('t1b', 'A');
    } finally { writeFileSync(path.join(suite.dir, 'go'), ''); }
    const g = await finish(bg);
    assert.equal(r.code, 0, `a replacement start was refused while a re-gate of t1 ran: ${r.all}`);
    assert.notEqual(g.code, 0, `a re-gate that finished on a superseded task exited 0: ${g.all}`);
    assert.match(g.all, /\bproj\/t1b\b/, `the re-gate names the successor: ${g.all}`);
    assert.equal(x.events('t1').filter((e) => e.kind === 'base-gate-cleared').length, 0, 'a re-gate cleared the stop of a superseded task');
    assert.equal(x.statusOf('t1').state, 'superseded');
  }
});

test('control A (passes at base): a row task holds its row when its branch moved, under a live or dead run lock, with any build directory, after a failed, an empty or a committing build; gate is refused after a build; starts without --row or for another row supersede nothing', T, () => {
  const x = rowFixture({ modes: ['exit-nonzero', 'build-nothing', 'build-ok'], playbook: false });
  const { f } = x;
  const baseRev = x.statusOf('t1').baseRev;
  const plain = f.nana('start', '--playbook', 'none', '--repo', f.repo, '--brief', f.brief, '--id', 't9', ...NO_DATA, ...NO_HARM, '--check', x.suite.cmd);
  assert.equal(plain.code, 0, `a start without --row: ${plain.all}`);
  const rowB = x.startRow('t2', 'B');
  assert.equal(rowB.code, 0, `a start for row B: ${rowB.all}`);
  const held = (label, id, { status = true } = {}) => {
    const twin = x.startRow(id, 'A');
    assert.notEqual(twin.code, 0, `a second task for row A started beside t1 (${label}): ${twin.all}`);
    assert.match(twin.all, /\bt1\b/, `the refusal names t1 (${label})`);
    nothingCreated(f, id);
    assert.equal(existsSync(path.join(x.dir('t1'), 'superseded.json')), false, `t1 was superseded (${label})`);
    if (status) assert.notEqual(x.statusOf('t1').state, 'superseded', label);
  };
  assert.equal(existsSync(path.join(x.dir('t1'), 'superseded.json')), false, 'a start without --row or for another row superseded t1');
  // Never built, but its branch was moved by hand.
  f.wg('commit', '--allow-empty', '-q', '-m', 'hand');
  held('branch moved by hand, no build', 't1b');
  f.wg('reset', '-q', '--hard', baseRev);
  // A live and a dead run lock.
  const lock = path.join(x.dir('t1'), 'run.lock');
  const command = execFileSync('ps', ['-o', 'command=', '-p', String(process.pid)], { encoding: 'utf8' }).trim();
  writeFileSync(lock, JSON.stringify({ run: 'drive', holder: { pid: process.pid, command }, at: new Date().toISOString() }));
  held('a live run lock', 't1b');
  writeFileSync(lock, JSON.stringify({ run: 'build-admission', holder: { pid: 2 ** 22 + 17, command: 'gone' }, at: new Date().toISOString() }));
  held('an unrecovered run lock', 't1b');
  rmSync(lock);
  // An empty build directory (an admission that never got further).
  const empty = path.join(x.dir('t1'), 'runs', '001-build');
  mkdirSync(empty, { recursive: true });
  held('an empty 001-build directory', 't1b', { status: false }); // status of a torn run directory is not this spec's
  rmSync(path.join(x.dir('t1'), 'runs'), { recursive: true });
  // A failed build, a completed build with no commit (tip still at baseRev), a build that commits.
  const b0 = f.nana('build', 't1', '--wait');
  assert.equal(b0.code, 0, `stage: build: ${b0.all}`);
  assert.equal(x.statusOf('t1').state, 'failed', 'stage: the first build failed');
  held('a failed build', 't1b');
  const b1 = f.nana('build', 't1', '--message', 'try again', '--wait');
  assert.equal(b1.code, 0, `stage: build: ${b1.all}`);
  assert.equal(f.wg('rev-parse', 'HEAD'), baseRev, 'stage: the build-nothing build left the tip at baseRev');
  held('a build with no commit', 't1b');
  const b2 = f.nana('build', 't1', '--message', 'add feature.txt', '--wait');
  assert.equal(b2.code, 0, `stage: second build: ${b2.all}`);
  assert.notEqual(f.wg('rev-parse', 'HEAD'), baseRev, 'stage: the third build committed');
  held('a build with a commit', 't1c');
  const g = f.nana('gate', 't1');
  assert.notEqual(g.code, 0, `gate after a build: ${g.all}`);
  assert.match(g.all, /before the first build/, `gate after a build is refused as before: ${g.all}`);
});

test('control B (passes at base): a base-gated task without a row keeps "start a new task" and names no --plan or --row', T, () => {
  const suite = flakySuite(1);
  const f = fixture(['build-ok'], { checks: [suite.cmd], extra: ['--playbook', 'feature', '--done', 'test -f feature.txt'] });
  made.push(f.root);
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 1, `stage: the gate stops: ${g.all}`);
  assert.ok(!/--row|--plan|undefined/.test(g.all), `a task without a row got a row hint: ${g.all}`);
  const s = JSON.parse(f.nana('status', 't1', '--json').out);
  assert.equal(s.state, 'base-gate');
  assert.match(s.next, /start a new task/, `status next: ${s.next}`);
  assert.ok(!/--row|--plan|undefined/.test(s.next), `a task without a row got a row hint: ${s.next}`);
});

test('control C (passes at base): with no re-gate, a red→green suite pair at baseRev still blocks the first build (G-2 laundering)', T, () => {
  const x = rowFixture({ suite: flakySuite(1), done: 'test "$H1_SUITE_ONLY" = 1' });
  const { f, suite } = x;
  f.env.H1_SUITE_ONLY = '1';
  assert.equal(suiteResult(f.nana('check', 't1').all, suite), 'FAIL', 'stage: run 1 is red');
  assert.equal(suiteResult(f.nana('check', 't1').all, suite), 'pass', 'stage: run 2 is green');
  delete f.env.H1_SUITE_ONLY;
  const d = f.nana('drive', 't1');
  assert.notEqual(d.code, 0, `drive built past a red→green suite pair at baseRev: ${d.all}`);
  assert.match(d.all, /the base is already red:.*later green check does not clear it/, `drive refuses laundered base evidence: ${d.all}`);
  assert.deepEqual(x.builds('t1'), [], 'a build ran');
  assert.equal(f.calls().length, 0, 'a builder was launched');
});
