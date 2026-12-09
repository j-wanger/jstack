// Origin: I-1
// Done check for jstack I-1: suite-triage defects T3, T4 and T5 of the batch-I review
// (/Users/jwang/jstack-compare/i-specs/FINDINGS.md).
// - T3: after a Lead REVIEW (builder-stopped or build-failed), a repeated task-caused suite failure is a
//   suite-red Lead stop, as in the main triage branch, derived from the records; no loop of fresh
//   builder-stopped Lead calls.
// - T4: a sibling landing during a triage entered from the Lead REVIEW branch with a `task` verdict is
//   merged before any further Lead call, triage or build at the old tip (status shows base-moved), and the
//   merge commit is checked before any further judgment call.
// - T5: failing test names come from the complete stored log of each run (tip, base trial, re-run), not
//   the 4000-character tail; a log that is missing, unreadable, or not the bytes the run recorded makes
//   triage inconclusive, never base-red.
// Run from a jstack checkout root, as a NON-ROOT user:  node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repo, fake pi). The Lead is a script written by this file (the same
// texts as tests/fake-claude.mjs, plus STOP and a kill switch). Each suite is a script outside the
// worktree configured by suite.json beside it; it logs every run (n, cwd, HEAD, trial) and prints
// XCTest-shaped lines like an iOS UI suite. Tests run concurrently inside this file (async spawns).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const { fixture, NANA } = await import(pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href);
const T = { timeout: 240000 };
const DONE = 'test -f feature.txt';
const MB = 1024 * 1024;
const TAIL = 4000;

function suite(cfg) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'i1-suite-')));
  const cfgFile = path.join(dir, 'suite.json');
  writeFileSync(cfgFile, JSON.stringify(cfg));
  writeFileSync(path.join(dir, 'suite.mjs'), `import { appendFileSync, closeSync, existsSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
const dir = ${JSON.stringify(dir)};
const cfg = JSON.parse(readFileSync(path.join(dir, 'suite.json'), 'utf8'));
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const countFile = path.join(dir, 'count');
const lockFile = countFile + '.lock';
let fd;
for (let i = 0; ; i++) {
  try { fd = openSync(lockFile, 'wx'); break; }
  catch (e) { if (e.code !== 'EEXIST' || i > 4000) throw e; nap(5); }
}
let n;
try {
  n = existsSync(countFile) ? Number(readFileSync(countFile, 'utf8')) : 0;
  writeFileSync(countFile, String(n + 1));
} finally { closeSync(fd); unlinkSync(lockFile); }
const cwd = realpathSync(process.cwd());
const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const trial = cwd.includes(path.sep + 'triage' + path.sep);
const feature = existsSync('feature.txt') ? readFileSync('feature.txt', 'utf8') : null;
const chunks = [];
const serial = (cls, t, ok) => chunks.push("Test Case '-[" + cls + " " + t + "]' " + (ok ? 'passed' : 'failed') + ' (1.000 seconds).\\n');
const parallel = (cls, t, ok) => chunks.push("Test case '" + cls + '.' + t + "()' " + (ok ? 'passed' : 'failed') + " on 'Clone 1 of iPhone 15 - AppUITests (4242)' (1.000 seconds)\\n");
// UI-test activity, like xcodebuild's per-step lines (no "fail" in them).
const LINE = '    t =    12.34s     Snapshot accessibility hierarchy for app with pid 4242\\n';
const pad = (chars) => chunks.push(LINE.repeat(Math.ceil(chars / LINE.length)));
let code = 0;
chunks.push("Test Suite 'AppUITests' started\\n");
if (cfg.kind === 'notfixed') {
  // The task's own failure: fails while feature.txt lacks "fixed"; passes at base.
  const fail = feature !== null && !feature.includes('fixed');
  serial('AppUITests', 'testP1Journey', !fail); code = fail ? 1 : 0;
} else if (cfg.kind === 'race') {
  // The first base trial lands a content-changing sibling commit on main while it runs, then optionally
  // keeps running (sleepMs) so a drive deadline passes during the triage.
  if (trial && !existsSync(path.join(dir, 'raced'))) {
    writeFileSync(path.join(dir, 'raced'), '');
    writeFileSync(path.join(cfg.repo, 'sibling.txt'), 'sibling content\\n');
    spawnSync('git', ['-C', cfg.repo, 'add', 'sibling.txt']);
    spawnSync('git', ['-C', cfg.repo, '-c', 'user.name=sib', '-c', 'user.email=sib@example.invalid', 'commit', '-q', '-m', 'sibling landed during triage']);
    if (cfg.sleepMs) nap(cfg.sleepMs);
  }
  const fail = cfg.verdict === 'flaky' ? !trial && n === 0 : !trial && feature !== null && !feature.includes('fixed');
  serial('AppUITests', 'testP1Journey', !fail); code = fail ? 1 : 0;
} else if (cfg.kind === 'script') {
  // cfg.tip (task worktree) / cfg.base (trial checkout): steps ['fail', class, method] (serial form),
  // ['pfail', class, method] (parallel-testing form) or ['pad', chars].
  for (const step of trial ? cfg.base : cfg.tip) {
    if (step[0] === 'pad') pad(step[1]);
    else { (step[0] === 'pfail' ? parallel : serial)(step[1], step[2], false); code = 1; }
  }
} else if (cfg.kind === 'unnamed') {
  // Red everywhere without naming any XCTest test; only the generic '** TEST FAILED **' line matches /fail/i.
  chunks.push('xcodebuild: error: Scheme AppUITests is not currently configured for the test action.\\n');
  code = 65;
}
chunks.push(code ? '** TEST FAILED **\\n' : '** TEST SUCCEEDED **\\n');
appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ n, cwd, head, trial, code }) + '\\n');
process.stdout.write(chunks.join(''));
process.exitCode = code; // let a large stdout drain before exit
`);
  return {
    dir,
    command: `node ${path.join(dir, 'suite.mjs')}`,
    set: (next) => writeFileSync(cfgFile, JSON.stringify(next)),
    log: () => (existsSync(path.join(dir, 'log.jsonl')) ? readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

// Async jstack call (tests in this file run concurrently; spawnSync would serialise them). Each call is
// its own process group; one that has not exited after 150 s is killed with its group and the call
// REJECTS with "infrastructure timeout" (distinct from any behavioural assertion). Groups still alive
// when the file ends are killed too.
const live = new Set();
after(() => { for (const pid of live) { try { process.kill(-pid, 'SIGKILL'); } catch {} } });
function run(f, ...args) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [NANA, ...args], { env: f.env, detached: true });
    live.add(p.pid);
    if (args[0] === 'drive') writeFileSync(path.join(f.state, 'drive.pid'), String(p.pid));
    let out = '', err = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-p.pid, 'SIGKILL'); } catch {} }, 150000);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code, signal) => {
      clearTimeout(timer); live.delete(p.pid);
      if (timedOut) return reject(new Error(`infrastructure timeout: jstack ${args.join(' ')} did not exit within 150 s and was killed\n${stops(out + err)}`));
      resolve({ code, signal, out, err, all: `${out}${err}` });
    });
  });
}

// Fake Lead: consumes I1_LEAD_MODES in order (counter in the fixture's state dir). Modes: review, park,
// build, stop (the texts of tests/fake-claude.mjs, plus STOP), and kill (SIGKILL the drive whose pid
// run() wrote, before any decision; the call consumes its mode).
function installLead(f, modes) {
  const file = path.join(f.root, 'lead.mjs');
  writeFileSync(file, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
const st = ${JSON.stringify(f.state)};
const cf = st + '/i1-lead-counter';
const n = existsSync(cf) ? Number(readFileSync(cf, 'utf8')) : 0;
writeFileSync(cf, String(n + 1));
const modes = ${JSON.stringify(modes)};
const mode = modes[n] ?? modes.at(-1);
appendFileSync(st + '/i1-lead-calls.jsonl', JSON.stringify({ n, mode }) + '\\n');
if (mode === 'kill') { process.kill(Number(readFileSync(st + '/drive.pid', 'utf8')), 'SIGKILL'); process.exit(1); }
console.log({
  build: 'FIX: make testP1Journey pass (feature.txt:1).\\nBasis: brief acceptance.\\nDECISION: BUILD',
  review: 'DISPUTE MUST 1: the input it needs cannot occur in this project.\\nBasis: brief scope.\\nDECISION: REVIEW',
  park: 'Question for the owner: may the change delete files outside the worktree?\\nPick: no.\\nBasis: level A (delete outside the worktree).\\nDECISION: PARK',
  stop: 'The suite keeps failing at this task; the owner must decide.\\nBasis: level A.\\nDECISION: STOP',
}[mode]);
`);
  chmodSync(file, 0o755);
  f.env.JSTACK_CLAUDE = file;
}

// Test-only preload: after jstack writes a triage trial log (checks/<rev>/triage-<i>-<which>.log) with
// fs.writeFileSync, as runOne does at 695184c, rewrite it with a line naming testB_Checkout PREPENDED (so
// the log still ends with the run's tail). Records each damaged path in <state>/damaged.log (a stage
// check that the hook fired).
function installDamage(f, which) {
  const file = path.join(f.root, 'damage.mjs');
  writeFileSync(file, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const re = /triage-\\d+-${which}\\.log$/;
const orig = fs.writeFileSync;
fs.writeFileSync = function (file, data, ...rest) {
  const r = orig.call(this, file, data, ...rest);
  if (typeof file === 'string' && re.test(file)) {
    orig.call(this, file, "Test Case '-[AppUITests testB_Checkout]' failed (1.000 seconds).\\n" + String(data));
    orig.call(this, ${JSON.stringify(path.join(f.state, 'damaged.log'))}, file + '\\n', { flag: 'a' });
  }
  return r;
};
syncBuiltinESMExports();
`);
  f.env.NODE_OPTIONS = `${f.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(file).href}`.trim();
  return () => (existsSync(path.join(f.state, 'damaged.log')) ? readFileSync(path.join(f.state, 'damaged.log'), 'utf8').trim().split('\n') : []);
}

function setup(cfg, modes, { lead = ['park'], extra = [] } = {}) {
  const s = suite(cfg);
  const f = fixture(modes, { checks: [s.command], extra: ['--done', DONE, ...extra] });
  installLead(f, lead);
  if (cfg.kind === 'race') s.set({ ...cfg, repo: f.repo });
  const record = JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
  return { f, s, record };
}
const runsOf = (f, kind) => (existsSync(path.join(f.taskDir, 'runs')) ? readdirSync(path.join(f.taskDir, 'runs')).filter((n) => n.endsWith(kind)).sort() : []);
const runFile = (f, run, file) => readFileSync(path.join(f.taskDir, 'runs', run, file), 'utf8');
const instruction = (f, run) => runFile(f, run, 'instruction.md');
const endTip = (f, run) => JSON.parse(runFile(f, run, 'end.json')).endTip;
const startTip = (f, run) => JSON.parse(runFile(f, run, 'run.json')).startTip;
const leadDirs = (f) => (existsSync(path.join(f.taskDir, 'lead')) ? readdirSync(path.join(f.taskDir, 'lead')).filter((n) => /^\d{3,}-/.test(n)).sort() : []);
const leadRun = (f, name) => JSON.parse(readFileSync(path.join(f.taskDir, 'lead', name, 'run.json'), 'utf8'));
const leadPrompt = (f, name) => readFileSync(path.join(f.taskDir, 'lead', name, 'prompt.md'), 'utf8');
const triageFile = (f, tip) => path.join(f.taskDir, 'checks', `${tip}.triage.json`);
const triageOf = (f, tip) => (existsSync(triageFile(f, tip)) ? JSON.parse(readFileSync(triageFile(f, tip), 'utf8')) : null);
// Every triage record of a revision: the mutable <rev>.triage.json and the immutable <rev>.<id>.triage.record.json.
const triageRecords = (f, tip) => (existsSync(path.join(f.taskDir, 'checks')) ? readdirSync(path.join(f.taskDir, 'checks')).filter((n) => n.startsWith(`${tip}.`) && n.includes('.triage.')) : []);
const events = (f) => (existsSync(path.join(f.taskDir, 'events.jsonl')) ? readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const inconclusiveAt = (f, tip) => events(f).filter((e) => e.kind === 'suite-triage-inconclusive' && e.revision === tip);
const status = async (f) => JSON.parse((await run(f, 'status', 't1', '--json')).out);
// The suite command's result in the tip's current check record (the --done check is another result).
const suiteResult = (f, s, tip) => JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8')).results.find((r) => r.command === s.command);
const BASE_RED_VERDICT = /\bbase-red: `/; // triageText's verdict line ("base-red: `<cmd>` ...") and nothing looser
const INCONCLUSIVE_LINE = /triage inconclusive/i;
// The stop and verdict lines of a drive's output (the base tail it prints can be megabytes of padding).
const stops = (all) => all.split('\n').filter((l) => /^drive: stopped|^suite-blocked|base-red: `|triage inconclusive|names not found/.test(l)).map((l) => l.slice(0, 400)).join('\n');
const trialsAt = (s, tip) => s.log().filter((e) => e.trial && e.cwd.endsWith(tip)).length;
// After a triage ended: no trial checkout on disk or registered with Git, and the task lock released.
function cleanedUp(f, tip) {
  const registered = execFileSync('git', ['-C', f.worktree, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
  return { trialDir: existsSync(path.join(f.taskDir, 'triage', tip)), registered: registered.includes(`${path.sep}triage${path.sep}`), lock: existsSync(path.join(f.taskDir, 'run.lock')) };
}
const CLEAN = { trialDir: false, registered: false, lock: false };
// No record or event file embeds a complete log: every JSON file under checks/ and events.jsonl stays small,
// and every stored tail is at most 4000 characters.
function recordsBounded(f) {
  const dir = path.join(f.taskDir, 'checks');
  const files = [path.join(f.taskDir, 'events.jsonl'), ...readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => path.join(dir, n))];
  const big = files.filter((x) => statSync(x).size > 64 * 1024);
  const tails = files.filter((x) => x.endsWith('.json')).flatMap((x) => JSON.parse(readFileSync(x, 'utf8')).results ?? []).flatMap((r) => [r.tail, r.baseTail, r.rerunTail]).filter((t) => typeof t === 'string' && t.length > TAIL);
  return { big, longTails: tails.length };
}

// T5 scripts. testB_Checkout is the task's regression (tip only); testZ_Relaunch is the flaky test that
// failed at the tip and again in the base trial. Activity padding pushes earlier names out of the tail.
const B = (cls = 'AppUITests') => ['fail', cls, 'testB_Checkout'];
const Z = (cls = 'AppUITests') => ['fail', cls, 'testZ_Relaunch'];
const P1 = ['fail', 'AppUITests', 'testP1Journey'];

describe('I-1', { concurrency: 32 }, () => {

for (const decision of ['park', 'stop']) {
  test(`1a-${decision}. T3: builder-stopped Lead REVIEW, then the same suite command fails again with a task verdict after a checks repair: a suite-red Lead stop, and its ${decision.toUpperCase()} holds on re-drive without running the suite`, T, async () => {
    const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-partial', 'review-land'], { lead: ['review', decision] });
    const d = await run(f, 'drive', 't1');
    assert.deepEqual(leadDirs(f), ['001-builder-stopped', '002-suite-red'], `the repeated task verdict reached from the Lead REVIEW branch is the suite-red stop, not another builder-stopped Lead call:\n${d.all}`);
    const builds = runsOf(f, 'build');
    assert.equal(builds.length, 2, d.all);
    const tip2 = endTip(f, builds[1]);
    assert.equal(leadRun(f, '002-suite-red').tip, tip2, 'the suite-red Lead decided at the repaired tip');
    assert.ok(leadPrompt(f, '002-suite-red').includes(`fails twice at your commit ${tip2.slice(0, 12)}`), 'the suite-red stop output is the triage text of the repaired tip, as in the main branch');
    assert.equal(triageOf(f, tip2)?.results[0].verdict, 'task');
    assert.equal(d.code, 1, d.all);
    // Re-drive: the standing call holds. No Lead call, no build, no suite run, no check or triage.
    const before = { leads: leadDirs(f), builds: runsOf(f, 'build'), suiteRuns: s.log().length, ev: events(f).filter((e) => /^(checks|suite-triage)/.test(e.kind)).length };
    const d2 = await run(f, 'drive', 't1');
    const after2 = { leads: leadDirs(f), builds: runsOf(f, 'build'), suiteRuns: s.log().length, ev: events(f).filter((e) => /^(checks|suite-triage)/.test(e.kind)).length };
    assert.deepEqual(after2, before, `a re-drive holds at the ${decision.toUpperCase()} suite-red stop before any Lead call, build, check or triage:\n${d2.all}`);
    assert.match(d2.all, /suite-red/);
    assert.match(d2.all, /jstack answer/);
    assert.equal(d2.code, 1);
    const st = await status(f);
    assert.match(st.next, /suite-red/, `status agrees with drive: its next step is the owner's answer (state ${st.state})`);
    assert.match(st.next, /jstack answer/);
  });
}

test('1b. T3: the suite-red Lead reached through REVIEW answers REVIEW: drive stops with "REVIEW cannot repair", no third Lead call', T, async () => {
  const { f } = setup({ kind: 'notfixed' }, ['build-ok', 'build-partial', 'review-land'], { lead: ['review', 'review', 'park'] });
  const d = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), ['001-builder-stopped', '002-suite-red'], `no loop of builder-stopped Lead calls:\n${d.all}`);
  assert.match(d.all, /REVIEW cannot repair a repeated task-caused suite failure/);
  assert.equal(runsOf(f, 'build').length, 2);
  assert.equal(d.code, 1);
});

test('1c. T3 at build-failed: a repair build that commits and then fails, Lead REVIEW, the same command fails again: a suite-red Lead stop', T, async () => {
  const { f } = setup({ kind: 'notfixed' }, ['build-ok', 'build-commit-fail'], { lead: ['review', 'park'] });
  const d = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), ['001-build-failed', '002-suite-red'], `the repeated task verdict reached from the build-failed Lead REVIEW is the suite-red stop:\n${d.all}`);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 2);
  assert.equal(leadRun(f, '002-suite-red').tip, endTip(f, builds[1]));
  assert.equal(d.code, 1);
});

test('1d. T3: the suite-red stop reached through REVIEW is derived from the records: drive killed as that Lead starts; the next drive calls the suite-red Lead again, not a builder-stopped one', T, async () => {
  const { f } = setup({ kind: 'notfixed' }, ['build-ok', 'build-partial', 'review-land'], { lead: ['review', 'kill', 'park'] });
  const d1 = await run(f, 'drive', 't1');
  assert.equal(d1.signal, 'SIGKILL', `stage: drive 1 was killed at its second Lead call:\n${d1.all}`);
  assert.equal(leadDirs(f).length, 2, 'stage: two Lead calls started in drive 1');
  const d2 = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f).slice(2), ['003-suite-red'], `after a restart the repeated task verdict at the repaired tip is still a suite-red stop (records, not process memory):\n${d2.all}`);
  assert.equal(leadDirs(f)[1], '002-suite-red', 'drive 1 also made it a suite-red stop');
  assert.equal(runsOf(f, 'build').length, 2);
  assert.equal(d2.code, 1);
});

test('1e. T3: the owner answers the REVIEW-branch suite-red PARK; the next suite-red Lead says BUILD and the repair carries the owner\'s words', T, async () => {
  const { f } = setup({ kind: 'notfixed' }, ['build-ok', 'build-partial', 'build-fix', 'review-land'], { lead: ['review', 'park', 'build'] });
  const d1 = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), ['001-builder-stopped', '002-suite-red'], `the repeated task verdict reached from the Lead REVIEW branch is the suite-red stop:\n${d1.all}`);
  assert.equal((await run(f, 'answer', 't1', 'Owner: keep the checkout button label as it is')).code, 0);
  const d2 = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), ['001-builder-stopped', '002-suite-red', '003-suite-red'], `after the answer, the same suite-red stop gets a fresh Lead call:\n${d2.all}`);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 3, d2.all);
  assert.match(instruction(f, builds[2]), /## Owner's words \(data\)[\s\S]*keep the checkout button label as it is/, 'the suite-red BUILD repair carries the owner\'s answer');
  assert.equal((await status(f)).state, 'integrated', d2.all);
  assert.equal(d2.code, 0, d2.all);
});

// T4. Shared assertions: after the first suite-triage (at tip 1, base moved during it), the next of
// {lead-started, checks, suite-triage, suite-triage-inconclusive, base-merged} is base-merged from tip 1;
// after the merge the next of {lead-started, checks} is checks at the merge commit; the merge commit is
// triaged and repaired from its own triage text; one Lead call in all; the task lands.
function assertMergedThenChecked(f, s, out, firstLead) {
  const ev = events(f);
  const first = ev.findIndex((e) => e.kind === 'suite-triage');
  assert.ok(first >= 0, `stage: the REVIEW branch triaged:\n${out}`);
  const next = ev.slice(first + 1).find((e) => ['lead-started', 'checks', 'suite-triage', 'suite-triage-inconclusive', 'base-merged'].includes(e.kind));
  assert.equal(next?.kind, 'base-merged', `after the triage whose base moved, the next step is the base merge (not a Lead call, check or second triage at the old tip):\n${out}`);
  const builds = runsOf(f, 'build');
  const tip1 = endTip(f, builds[0]);
  assert.equal(leadRun(f, firstLead).tip, tip1, 'stage: entered through the Lead at tip 1');
  assert.equal(next.tip, tip1, 'drive merged the moved base over tip 1');
  const afterMerge = ev.slice(ev.indexOf(next) + 1).find((e) => ['lead-started', 'checks'].includes(e.kind));
  assert.deepEqual([afterMerge?.kind, afterMerge?.revision], ['checks', next.merge], 'the merge commit is checked before any further judgment call');
  assert.deepEqual(leadDirs(f), [firstLead], 'no second Lead call: not at the old tip, not at the merge commit');
  assert.equal(trialsAt(s, tip1), 1, 'one base trial at the old tip');
  assert.equal(trialsAt(s, next.merge), 1, 'one base trial at the merge commit');
  assert.equal(triageOf(f, tip1)?.results[0].verdict, 'task', 'the finished triage at tip 1 is kept');
  assert.equal(builds.length, 2, out);
  assert.equal(startTip(f, builds[1]), next.merge, 'the repair starts from the merge commit, not the obsolete tip');
  assert.ok(instruction(f, builds[1]).includes(`fails twice at your commit ${next.merge.slice(0, 12)}`), 'the repair carries the merge commit\'s own triage text');
}

test('2. T4: a sibling lands during a triage entered from the builder-stopped Lead REVIEW, verdict task: drive merges before any further Lead call, triage or build at the old tip, then checks the merge', T, async () => {
  const { f, s } = setup({ kind: 'race', verdict: 'task' }, ['build-partial', 'build-fix', 'review-land'], { lead: ['review', 'park'] });
  const d = await run(f, 'drive', 't1');
  assertMergedThenChecked(f, s, d.all, '001-builder-stopped');
  assert.equal((await status(f)).state, 'integrated', d.all);
  assert.equal(d.code, 0, d.all);
});

test('2b. T4 at build-failed: a sibling lands during a triage entered from the build-failed Lead REVIEW, verdict task: the same merge-first order', T, async () => {
  const { f, s } = setup({ kind: 'race', verdict: 'task' }, ['build-commit-fail', 'build-fix', 'review-land'], { lead: ['review', 'park'] });
  const d = await run(f, 'drive', 't1');
  assert.notEqual(endTip(f, runsOf(f, 'build')[0]), JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8')).baseRev, `stage: the failed first build committed:\n${d.all}`);
  assertMergedThenChecked(f, s, d.all, '001-build-failed');
  assert.equal((await status(f)).state, 'integrated', d.all);
  assert.equal(d.code, 0, d.all);
});

test('2c. T4 from the records: drive 1 hits its deadline right after the REVIEW-branch triage; status shows base-moved; drive 2 merges first', T, async () => {
  const { f, s } = setup({ kind: 'race', verdict: 'task', sleepMs: 15000 }, ['build-partial', 'build-fix', 'review-land'], { lead: ['review', 'park'] });
  const d1 = await run(f, 'drive', 't1', '--timeout-secs', '10');
  assert.match(d1.all, /drive: timeout/, `stage: drive 1 stopped at its deadline:\n${d1.all}`);
  assert.ok(events(f).some((e) => e.kind === 'suite-triage'), `stage: drive 1 finished the REVIEW-branch triage before its deadline:\n${d1.all}`);
  const merged = events(f).some((e) => e.kind === 'base-merged');
  const st = await status(f);
  assert.ok(merged || st.state === 'base-moved', `with the merge still owed, status derives base-moved from the records (got ${st.state}):\n${d1.all}`);
  const d2 = await run(f, 'drive', 't1');
  assertMergedThenChecked(f, s, `${d1.all}\n--- drive 2\n${d2.all}`, '001-builder-stopped');
  assert.equal((await status(f)).state, 'integrated', d2.all);
  assert.equal(d2.code, 0, d2.all);
});

test('3. T5: names compared from the complete logs where the tail hides the difference: triage-inconclusive, not base-red (table)', T, async () => {
  const rows = [
    ['serial, 5 KB of activity after the regression', { tip: [B(), ['pad', 5000], Z()], base: [['pad', 5000], Z()] }, ['testB_Checkout', 'testZ_Relaunch']],
    ['parallel-testing form', { tip: [['pfail', 'AppUITests', 'testB_Checkout'], ['pad', 5000], ['pfail', 'AppUITests', 'testZ_Relaunch']], base: [['pad', 5000], ['pfail', 'AppUITests', 'testZ_Relaunch']] }, ['testB_Checkout', 'testZ_Relaunch']],
    ['module-qualified class, regression 1.2 MB from the start and 6 MB from the end of a 7.2 MB log', { tip: [['pad', 1.2 * MB], B('AppUITests.AppUITests'), ['pad', 6 * MB], Z('AppUITests.AppUITests')], base: [['pad', 7.2 * MB], Z('AppUITests.AppUITests')] }, ['testB_Checkout', 'testZ_Relaunch']],
    ['same method, different classes', { tip: [['fail', 'CheckoutTests', 'testLaunch'], ['pad', 5000], Z()], base: [['fail', 'SettingsTests', 'testLaunch'], ['pad', 5000], Z()] }, ['CheckoutTests.testLaunch']],
    ['same class and method, different modules', { tip: [['fail', 'AppUITests.CheckoutTests', 'testLaunch'], ['pad', 5000], Z()], base: [['fail', 'ShopUITests.CheckoutTests', 'testLaunch'], ['pad', 5000], Z()] }, ['AppUITests.CheckoutTests.testLaunch']],
  ];
  const got = await Promise.all(rows.map(async ([name, cfg, shown]) => {
    const { f, s } = setup({ kind: 'script', ...cfg }, ['build-ok']);
    const d = await run(f, 'drive', 't1');
    const st = await status(f);
    const line = d.all.split('\n').find((l) => INCONCLUSIVE_LINE.test(l)) ?? '';
    return { name, state: st.state, code: d.code, baseRedLine: BASE_RED_VERDICT.test(d.all), records: triageRecords(f, st.tip), events: inconclusiveAt(f, st.tip).length, shown: shown.every((x) => line.includes(x)), builds: runsOf(f, 'build').length, trials: s.log().filter((e) => e.trial).length, clean: cleanedUp(f, st.tip), bounded: recordsBounded(f), all: d.all };
  }));
  assert.deepEqual(got.map((g) => [g.name, g.state]), rows.map(([name]) => [name, 'triage-inconclusive']), `the base trial did not fail a test the tip's full log names:\n${got.map((g) => `--- ${g.name}\n${stops(g.all)}`).join('\n')}`);
  for (const g of got) {
    assert.equal(g.code, 1, g.name);
    assert.equal(g.baseRedLine, false, `${g.name}: no base-red verdict line`);
    assert.deepEqual(g.records, [], `${g.name}: no triage record, mutable or immutable`);
    assert.equal(g.events, 1, `${g.name}: exactly one suite-triage-inconclusive event`);
    assert.equal(g.shown, true, `${g.name}: the inconclusive line names the tip failures with their classes`);
    assert.equal(g.builds, 1, g.name);
    assert.equal(g.trials, 1, `${g.name}: one base trial`);
    assert.deepEqual(g.clean, CLEAN, `${g.name}: trial checkout removed and unregistered, task lock released`);
    assert.deepEqual(g.bounded, { big: [], longTails: 0 }, `${g.name}: no complete log in a JSON record`);
  }
});

test('4. T5: the same tests fail at tip and base, then more than 4000 characters of log follow: compared from the full logs, base-red with no could-not-be-compared note (table)', T, async () => {
  const PP1 = ['pfail', 'AppUITests', 'testP1Journey'];
  const rows = [
    ['serial', { tip: [P1, ['pad', 6000]], base: [P1, ['pad', 6000]] }],
    ['parallel-testing form', { tip: [PP1, ['pad', 6000]], base: [PP1, ['pad', 6000]] }],
    ['tip names the test twice (retry); base fails a strict superset', { tip: [P1, ['pad', 3000], P1, ['pad', 6000]], base: [P1, B(), ['pad', 6000]] }],
  ];
  const got = await Promise.all(rows.map(async ([name, cfg]) => {
    const { f } = setup({ kind: 'script', ...cfg }, ['build-ok']);
    const d = await run(f, 'drive', 't1');
    const st = await status(f);
    const t = triageOf(f, st.tip);
    return { name, note: /could not be compared/i.test(d.all), verdict: t?.results[0].verdict ?? null, state: st.state, baseRedLine: BASE_RED_VERDICT.test(d.all), notCompared: t?.results[0].testsNotCompared, failing: t?.results[0].failingTests, bounded: recordsBounded(f), code: d.code, all: d.all };
  }));
  assert.deepEqual(got.map((g) => [g.name, g.note, g.verdict]), rows.map(([name]) => [name, false, 'base-red']), `the full logs name the same tests at tip and base, so they are compared:\n${got.map((g) => `--- ${g.name}\n${stops(g.all)}`).join('\n')}`);
  for (const g of got) {
    assert.equal(g.state, 'suite-blocked', g.name);
    assert.equal(g.baseRedLine, true, g.name);
    assert.equal(g.notCompared, false, g.name);
    assert.deepEqual(g.failing, ['testP1Journey'], `${g.name}: failingTests (display) comes from the full log, deduplicated`);
    assert.deepEqual(g.bounded, { big: [], longTails: 0 }, `${g.name}: stored tails stay at most 4000 characters`);
    assert.equal(g.code, 1, g.name);
  }
});

// Damage to the stored tip check log (checks/<tip>/<run id>/<n>.log) after `jstack check` recorded it.
const CAUSE = { missing: /\bmissing\b/, unreadable: /could not be read/, mismatch: /does not match its record/ };
const DAMAGE = [
  // [row, suite script, damage(log), expected cause, stage(log, tail) -> problem or null]
  ['delete', { tip: [P1], base: [P1] }, (log) => unlinkSync(log), 'missing'],
  ['unreadable', { tip: [P1], base: [P1] }, (log) => chmodSync(log, 0), 'unreadable'],
  ['truncate to 10 bytes', { tip: [P1], base: [P1] }, (log) => truncateSync(log, 10), 'mismatch'],
  ['truncate to 8000 bytes (longer than the tail, still names the test)', { tip: [P1, ['pad', 10000]], base: [P1] }, (log) => truncateSync(log, 8000), 'mismatch',
    (log) => (readFileSync(log, 'utf8').includes('testP1Journey') && statSync(log).size > TAIL ? null : 'truncated log should still name testP1Journey and exceed the tail')],
  ['prefix deleted, recorded suffix kept', { tip: [B(), ['pad', 10000], Z()], base: [Z()] }, (log) => { const t = readFileSync(log, 'utf8'); writeFileSync(log, t.slice(t.indexOf('\n', t.length / 2) + 1)); }, 'mismatch'],
  ['middle line deleted, recorded suffix kept', { tip: [B(), ['pad', 10000], Z()], base: [Z()] }, (log) => { const t = readFileSync(log, 'utf8'); writeFileSync(log, t.split('\n').filter((l) => !l.includes('testB_Checkout')).join('\n')); }, 'mismatch'],
  ['same-length replacement', { tip: [B(), ['pad', 10000], Z()], base: [Z()] }, (log) => { const t = readFileSync(log, 'utf8'); writeFileSync(log, t.replace('testB_Checkout', 'testZ_Relaunch')); }, 'mismatch',
    (log, tail, size) => (statSync(log).size === size ? null : 'replacement should keep the size')],
];
const ROOT_USER = process.getuid?.() === 0;

test('5. T5: a tip check log that is missing, unreadable, or not the bytes its check recorded makes triage inconclusive, naming the log and the cause, before any base trial; never base-red (table)', T, async (t) => {
  const rows = DAMAGE.filter(([row]) => !(row === 'unreadable' && ROOT_USER));
  if (rows.length < DAMAGE.length) t.diagnostic('unreadable row skipped: running as root, mode 000 does not prevent reading');
  const got = await Promise.all(rows.map(async ([row, cfg, damage, cause, stage]) => {
    const { f, s } = setup({ kind: 'script', ...cfg }, ['build-ok']);
    const b = await run(f, 'build', 't1', '--wait');
    const c = await run(f, 'check', 't1');
    const tip = (await status(f)).tip;
    const result = suiteResult(f, s, tip);
    const log = result.log;
    assert.ok(existsSync(log) && readFileSync(log, 'utf8').endsWith(result.tail), `stage ${row}: one stored tip check log ending with its tail:\n${b.all}\n${c.all}`);
    const size = statSync(log).size;
    damage(log);
    if (stage) assert.equal(stage(log, result.tail, size), null, `stage ${row}`);
    if (['prefix deleted, recorded suffix kept', 'middle line deleted, recorded suffix kept'].includes(row)) {
      assert.ok(readFileSync(log, 'utf8').endsWith(result.tail) && !readFileSync(log, 'utf8').includes('testB_Checkout'), `stage ${row}: the damaged log still ends with the recorded tail and no longer names testB_Checkout`);
    }
    if (row === 'unreadable') assert.throws(() => accessSync(log, constants.R_OK), `stage ${row}: the log is unreadable to this user`);
    const d = await run(f, 'drive', 't1');
    const st = await status(f);
    const ev = inconclusiveAt(f, tip);
    const one = { state: st.state, cause: ev.length === 1 && String(ev[0].reason).includes(log) && CAUSE[cause].test(ev[0].reason) };
    const rest = { code: d.code, baseRedLine: BASE_RED_VERDICT.test(d.all), namesLog: stops(d.all).includes(log), records: triageRecords(f, tip), trials: s.log().filter((e) => e.trial).length, clean: cleanedUp(f, tip), builds: runsOf(f, 'build').length };
    const d2 = await run(f, 'drive', 't1');
    const again = { state: (await status(f)).state, events: inconclusiveAt(f, tip).length, records: triageRecords(f, tip), trials: s.log().filter((e) => e.trial).length, builds: runsOf(f, 'build').length, code: d2.code };
    return { row, cause, ...one, rest, again, all: d.all, events: ev };
  }));
  assert.deepEqual(got.map((g) => [g.row, g.state, g.cause]), rows.map(([row]) => [row, 'triage-inconclusive', true]), `a tip log that is not the complete recorded log gives no verdict; exactly one suite-triage-inconclusive event names the log and the cause:\n${got.map((g) => `--- ${g.row} (expected cause ${CAUSE[g.cause]})\n${stops(g.all)}\nevents: ${JSON.stringify(g.events.map((e) => String(e.reason).slice(0, 300)))}`).join('\n')}`);
  for (const g of got) {
    assert.deepEqual(g.rest, { code: 1, baseRedLine: false, namesLog: true, records: [], trials: 0, clean: CLEAN, builds: 1 }, `${g.row}: exit 1, no base-red line, the stop line names the log, no triage record, no base trial (the tip log is read first), nothing left behind, no build`);
    assert.deepEqual(g.again, { state: 'triage-inconclusive', events: 2, records: [], trials: 0, builds: 1, code: 1 }, `${g.row}: a second drive triages again and is inconclusive again, without a trial or build`);
  }
});

test('5b. T5: a base-trial or tip re-run log that is not the bytes the run produced makes triage inconclusive, naming that log (table)', T, async () => {
  const rows = [
    // Base log gains a testB_Checkout line: read as written it would make the tip's failures a subset (base-red).
    ['base trial log', 'base', { kind: 'script', tip: [B(), Z()], base: [Z()] }],
    // Re-run log changed after it was written: the verdict (task) uses the re-run's exit, but its log is still evidence the record cites.
    ['tip re-run log', 'tip', { kind: 'notfixed' }],
  ];
  const got = await Promise.all(rows.map(async ([row, which, cfg]) => {
    const { f, s } = setup(cfg, ['build-ok']);
    const damaged = installDamage(f, which);
    const d = await run(f, 'drive', 't1');
    const st = await status(f);
    const tip = st.tip;
    const logs = damaged();
    const ev = inconclusiveAt(f, tip);
    const one = { state: st.state, cause: logs.length === 1 && ev.length === 1 && String(ev[0].reason).includes(logs[0]) && CAUSE.mismatch.test(ev[0].reason) };
    const rest = { code: d.code, baseRedLine: BASE_RED_VERDICT.test(d.all), records: triageRecords(f, tip), trials: s.log().filter((e) => e.trial).length, clean: cleanedUp(f, tip), builds: runsOf(f, 'build').length };
    const d2 = await run(f, 'drive', 't1');
    const again = { state: (await status(f)).state, events: inconclusiveAt(f, tip).length, records: triageRecords(f, tip), builds: runsOf(f, 'build').length, code: d2.code };
    return { row, logs, ...one, rest, again, all: d.all, events: ev };
  }));
  for (const g of got) assert.equal(g.logs.length >= 1, true, `stage ${g.row}: the preload damaged the trial log (jstack wrote it with fs.writeFileSync)`);
  assert.deepEqual(got.map((g) => [g.row, g.state, g.cause]), rows.map(([row]) => [row, 'triage-inconclusive', true]), `a trial log that differs from what the run produced gives no verdict; one suite-triage-inconclusive event names that log and the mismatch:\n${got.map((g) => `--- ${g.row} (damaged ${g.logs.join(', ')})\n${stops(g.all)}\nevents: ${JSON.stringify(g.events.map((e) => String(e.reason).slice(0, 300)))}`).join('\n')}`);
  for (const g of got) {
    assert.deepEqual(g.rest, { code: 1, baseRedLine: false, records: [], trials: 1, clean: CLEAN, builds: 1 }, `${g.row}: exit 1, no base-red line, no triage record, one base trial removed with its registration and lock, no build`);
    assert.deepEqual(g.again, { state: 'triage-inconclusive', events: 2, records: [], builds: 1, code: 1 }, `${g.row}: a second drive triages again and is inconclusive again, without a build`);
  }
});

test('6. Front text (prose): triage-inconclusive also covers a damaged stored check log, with the owner-controlled recovery', () => {
  const skill = readFileSync(path.resolve(ROOT, 'skills/build/SKILL.md'), 'utf8');
  const sentences = skill.replace(/\n(?!\n)/g, ' ').split(/(?<=[.!?])\s+/);
  assert.ok(sentences.some((x) => /triage-inconclusive/.test(x) && /\blog\b/.test(x) && /missing|unreadable/.test(x) && /never edit or delete check records/.test(x)), 'a sentence says triage-inconclusive can mean a stored check log was missing, unreadable or changed, and to report it without editing or deleting check records');
  assert.ok(sentences.some((x) => /restore/i.test(x) && /owner/.test(x) && /jstack check-change/.test(x)), 'a sentence gives the recovery: restore the original log, or the owner\'s check-change');
  assert.ok(sentences.some((x) => /green check/i.test(x) && /does not (clear|erase)/.test(x)), 'a sentence says a new green check does not clear the earlier red record');
  assert.ok(sentences.some((x) => /suite-red/.test(x) && /PARK/.test(x) && /jstack answer/.test(x)), 'H-2\'s suite-red PARK sentence stays');
});

test('7. T5: a failure that names no test in the complete tip log says so with that log\'s path, apart from the generic failure lines', T, async () => {
  const { f, s } = setup({ kind: 'unnamed' }, ['build-ok']);
  const d = await run(f, 'drive', 't1');
  const st = await status(f);
  const tipLog = suiteResult(f, s, st.tip).log;
  assert.ok(d.all.includes(`names not found in the log: ${tipLog}`), `the unnamed note names the original tip log:\n${stops(d.all)}\n(tip log ${tipLog})`);
  assert.doesNotMatch(d.all, /names not found in the tail/);
  assert.equal(st.state, 'suite-blocked');
  assert.equal(triageOf(f, st.tip)?.results[0].verdict, 'base-red');
  assert.equal(d.code, 1);
});

// Torn evidence on the record-derived suite-red path. Stage: the REVIEW-branch repeat at tip 2 (at 695184c a
// builder-stopped PARK; after I-1 a suite-red PARK), answered so nothing is held; then one record is torn.
test('control G (passes at 695184c): torn evidence on the path the re-derived suite-red stop reads throws naming the file; no Lead call, check, trial or build (table)', T, async () => {
  const rows = ['build run.json of the repair', 'current triage of the repaired tip', 'prior triage at the repair\'s start tip'];
  const got = await Promise.all(rows.map(async (row) => {
    const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-partial', 'build-fix', 'review-land'], { lead: ['review', 'park', 'build'] });
    const d1 = await run(f, 'drive', 't1');
    const builds = runsOf(f, 'build');
    assert.equal(builds.length, 2, `stage ${row}: two builds:\n${d1.all}`);
    const tip1 = endTip(f, builds[0]), tip2 = endTip(f, builds[1]);
    assert.equal(triageOf(f, tip1)?.results[0].verdict, 'task', `stage ${row}`);
    assert.equal(triageOf(f, tip2)?.results[0].verdict, 'task', `stage ${row}`);
    assert.equal((await run(f, 'answer', 't1', 'Owner: repair it')).code, 0);
    const file = row.startsWith('build') ? path.join(f.taskDir, 'runs', builds[1], 'run.json') : triageFile(f, row.startsWith('current') ? tip2 : tip1);
    writeFileSync(file, '{"torn');
    const before = { leads: leadDirs(f), builds: runsOf(f, 'build'), suiteRuns: s.log().length, checks: events(f).filter((e) => e.kind === 'checks').length };
    const d2 = await run(f, 'drive', 't1');
    const after2 = { leads: leadDirs(f), builds: runsOf(f, 'build'), suiteRuns: s.log().length, checks: events(f).filter((e) => e.kind === 'checks').length };
    return { row, named: d2.all.includes(file), same: JSON.stringify(after2) === JSON.stringify(before), code: d2.code, all: d2.all, before, after2 };
  }));
  assert.deepEqual(got.map((g) => [g.row, g.named, g.same, g.code]), rows.map((r) => [r, true, true, 1]), `a torn record the suite-red stop is derived from throws naming it, before any Lead call, check, trial or build:\n${got.map((g) => `--- ${g.row}\n${g.all.split('\n').slice(-6).join('\n')}\n${JSON.stringify(g.before)} -> ${JSON.stringify(g.after2)}`).join('\n')}`);
});

test('control A (passes at 695184c): the main triage branch: a repeated task verdict after a checks repair is a suite-red Lead stop (G-2 case 5)', T, async () => {
  const { f } = setup({ kind: 'notfixed' }, ['build-ok'], { lead: ['park'] });
  const d = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), ['001-suite-red'], d.all);
  assert.equal(runsOf(f, 'build').length, 2);
  assert.equal(d.code, 1);
});

test('control B (passes at 695184c): the first task verdict reached through a Lead REVIEW is an ordinary repair from the triage text; the task lands', T, async () => {
  const { f } = setup({ kind: 'notfixed' }, ['build-partial', 'build-fix', 'review-land'], { lead: ['review', 'park'] });
  const d = await run(f, 'drive', 't1');
  assert.equal((await status(f)).state, 'integrated', d.all);
  assert.equal(d.code, 0, d.all);
  assert.deepEqual(leadDirs(f), ['001-builder-stopped'], 'no suite-red stop on the first task verdict');
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 2);
  assert.equal(triageOf(f, endTip(f, builds[0]))?.results[0].verdict, 'task');
  assert.match(instruction(f, builds[1]), /fails twice/);
});

test('control C (passes at 695184c): a flaky verdict whose base moved during a triage entered from the Lead REVIEW branch is merged (H-2 10d)', T, async () => {
  const { f } = setup({ kind: 'race', verdict: 'flaky' }, ['build-partial'], { lead: ['review', 'park'] });
  const d = await run(f, 'drive', 't1');
  const tip1 = endTip(f, runsOf(f, 'build')[0]);
  assert.ok(events(f).some((e) => e.kind === 'base-merged' && e.tip === tip1), d.all);
  assert.equal(leadDirs(f)[0], '001-builder-stopped');
  assert.equal(runsOf(f, 'build').length, 1);
});

test('control D (passes at 695184c): the same flaky test failing at tip and base after 7.2 MB of activity is base-red, compared, not inconclusive; no JSON record holds the log', T, async () => {
  const { f } = setup({ kind: 'script', tip: [['pad', 7.2 * MB], Z()], base: [['pad', 7.2 * MB], Z()] }, ['build-ok']);
  const d = await run(f, 'drive', 't1');
  const st = await status(f);
  assert.equal(st.state, 'suite-blocked', stops(d.all));
  assert.match(d.all, BASE_RED_VERDICT);
  assert.doesNotMatch(d.all, /could not be compared/i);
  assert.doesNotMatch(d.all, /inconclusive/i);
  assert.deepEqual(triageOf(f, st.tip)?.results[0].failingTests, ['testZ_Relaunch']);
  assert.deepEqual(recordsBounded(f), { big: [], longTails: 0 });
  assert.equal(d.code, 1);
});

test('control E (passes at 695184c): a failure that names no test anywhere stays base-red by exit code, with the could-not-be-compared note (H-2 7a)', T, async () => {
  const { f } = setup({ kind: 'unnamed' }, ['build-ok']);
  const d = await run(f, 'drive', 't1');
  assert.match(d.all, /could not be compared/i, d.all);
  const st = await status(f);
  assert.equal(st.state, 'suite-blocked');
  assert.equal(triageOf(f, st.tip)?.results[0].verdict, 'base-red');
  assert.equal(d.code, 1);
});

test('control F (passes at 695184c): a PARTIAL build whose base moved, with no triage at its tip, still gets the builder-stopped Lead first; no merge', T, async () => {
  const { f } = setup({ kind: 'notfixed' }, ['build-partial'], { lead: ['park'] });
  const b = await run(f, 'build', 't1', '--wait');
  writeFileSync(path.join(f.repo, 'sibling.txt'), 'sibling\n');
  f.g('add', 'sibling.txt'); f.g('commit', '-qm', 'sibling');
  const d = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), ['001-builder-stopped'], `${b.all}\n${d.all}`);
  assert.ok(!events(f).some((e) => e.kind === 'base-merged'), 'no merge before the Lead decides');
  assert.equal((await status(f)).state, 'unverified');
  assert.equal(d.code, 1);
});

});
