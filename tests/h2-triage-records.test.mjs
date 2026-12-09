// Origin: H-2
// Done check for jstack H-2: the G-2 suite-triage defects S3+S8, S4, S5, S6 and S7 of the batch-H review.
// - S3+S8: a Lead PARK or STOP at a suite-red stop holds on re-drive (plain, after a sibling lands, and
//   against a manual build) until the owner answers; the answers reach the next Lead and, on BUILD, the
//   builder; status says so.
// - S6: the repeat guard is derived from the records (run.json repair source and the triage at its start
//   tip), so a drive that dies at any point, a manual repair or a base import does not reset it.
// - S5: base-red needs the base trial to fail on every (class, method) the tip names; other tests, or a
//   failure before any test ran, is triage-inconclusive; unnamed tip failures keep the exit-code rule but
//   say the tests could not be compared.
// - S7: a suite-blocked task's Lead BUILD at base-conflict (the merge repair) is admitted; nothing else is.
// - S4: a finished triage whose base moved is kept, and drive re-derives and merges in the same process.
// Run from a jstack checkout root:  node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repo, fake pi, fake claude). Each suite is a script outside the
// worktree whose behaviour comes from suite.json beside it; it logs every run (n, cwd, HEAD) and prints
// XCTest-shaped lines, like an iOS UI suite. Tests run concurrently inside this file (async spawns).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const { fixture, NANA, FAKE, FAKE_CLAUDE } = await import(pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href);
const { checksHash } = await import(pathToFileURL(path.resolve(ROOT, 'lib/checks.mjs')).href);
const T = { timeout: 240000 };
const DONE = 'test -f feature.txt';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(fn, what, ms = 60000) {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) throw new Error(`stage: timed out waiting for ${what}`); await sleep(50); }
}

function suite(cfg) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'h2-suite-')));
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
const log = (extra) => appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ n, cwd, head, trial, ...extra }) + '\\n');
// Barrier: at run n === cfg.barrierAt the suite records {n, head}, waits until the test has killed drive
// and written "go", then logs and exits 1 without writing to the (closed) stdout.
if (cfg.barrierAt === n) {
  writeFileSync(path.join(dir, 'barrier.json'), JSON.stringify({ n, head, cwd }));
  const end = Date.now() + 60000;
  while (!existsSync(path.join(dir, 'go'))) { if (Date.now() > end) { log({ code: 9, barrierTimeout: true }); process.exit(9); } nap(20); }
  log({ code: 1, barrier: true });
  process.exit(1);
}
const feature = existsSync('feature.txt') ? readFileSync('feature.txt', 'utf8') : null;
const say = (cls, t, ok) => console.log(cfg.form === 'parallel'
  ? "Test case '" + cls + '.' + t + "()' " + (ok ? 'passed' : 'failed') + " on 'Clone 1 of iPhone 15 - AppUITests (4242)' (1.000 seconds)"
  : "Test Case '-[" + cls + " " + t + "]' " + (ok ? 'passed' : 'failed') + ' (1.000 seconds).');
let code = 0;
console.log("Test Suite 'AppUITests' started");
if (cfg.kind === 'notfixed' || cfg.kind === 'readme') {
  // notfixed: the task's own failure (fails while feature.txt lacks "fixed"; passes at base).
  // readme: red at base and tip on the same named test (README.md exists everywhere).
  const fail = cfg.kind === 'readme' ? existsSync('README.md') : feature !== null && !feature.includes('fixed');
  say('AppUITests', 'testP1Journey', !fail); code = fail ? 1 : 0;
} else if (cfg.kind === 'contentfail') {
  // Fails exactly when feature.txt has one of the listed contents (one command of a two-suite task).
  const fail = feature !== null && cfg.failOn.includes(feature.trim());
  say('AppUITests', cfg.test, !fail); code = fail ? 1 : 0;
} else if (cfg.kind === 'difftest') {
  // A pre-existing red test at base (testA_Settings) plus a regression the task caused (testB_Checkout).
  say('AppUITests', 'testA_Settings', false);
  if (feature !== null) say('AppUITests', 'testB_Checkout', false);
  code = 1;
} else if (cfg.kind === 'names') {
  // Fails on the listed [class, method] pairs: cfg.tip in the task worktree, cfg.base in the trial checkout.
  const list = trial ? cfg.base : cfg.tip;
  for (const [cls, t] of list) say(cls, t, false);
  code = list.length ? 1 : 0;
} else if (cfg.kind === 'needscfg') {
  // Needs an ignored local input (like Pods/ or a generated .xcodeproj) that a fresh checkout lacks;
  // where it is present the suite flakes once. selfProvision: the command creates it itself (fixed).
  if (!existsSync('local.cfg') && cfg.selfProvision) writeFileSync('local.cfg', 'provisioned\\n');
  if (!existsSync('local.cfg')) { console.log('xcodebuild: error: local.cfg not found (run setup first)'); log({ code: 65 }); console.log('** TEST FAILED **'); process.exit(65); }
  const fail = n === 0; say('AppUITests', 'testP1Journey', !fail); code = fail ? 1 : 0;
} else if (cfg.kind === 'unnamed') {
  // Red everywhere without naming any XCTest test; only the generic '** TEST FAILED **' line matches /fail/i.
  console.log('xcodebuild: error: Scheme AppUITests is not currently configured for the test action.');
  code = 65;
} else if (cfg.kind === 'longtail') {
  // Red everywhere; the named failure is followed by more than 4000 characters of log, so the stored
  // tail (lib/checks.mjs TAIL) holds no test name.
  say('AppUITests', 'testP1Journey', false);
  for (let i = 0; i < 80; i++) console.log('t = ' + i + '.00s     Snapshot accessibility hierarchy for app with pid 4242 (elapsed ' + i + ')');
  code = 1;
} else if (cfg.kind === 'flakyfix') {
  // Flaky on its first run only; never red once the base carries fixed.txt.
  const fail = n === 0 && !existsSync('fixed.txt'); say('AppUITests', 'testP1Journey', !fail); code = fail ? 1 : 0;
} else if (cfg.kind === 'trialhang') {
  // Red at the tip; the base trial hangs past --check-secs (G-2's inconclusive timeout).
  if (trial) nap(30000);
  say('AppUITests', 'testP1Journey', false); code = 1;
} else if (cfg.kind === 'race') {
  // The first base trial lands a content-changing sibling commit on main while it runs.
  if (trial && !existsSync(path.join(dir, 'raced'))) {
    writeFileSync(path.join(dir, 'raced'), '');
    writeFileSync(path.join(cfg.repo, cfg.siblingFile), 'sibling content\\n');
    spawnSync('git', ['-C', cfg.repo, 'add', cfg.siblingFile]);
    spawnSync('git', ['-C', cfg.repo, '-c', 'user.name=sib', '-c', 'user.email=sib@example.invalid', 'commit', '-q', '-m', 'sibling landed during triage']);
  }
  let fail;
  if (cfg.verdict === 'flaky') fail = !trial && n === 0;
  else if (cfg.verdict === 'task') fail = !trial && feature !== null && !feature.includes('fixed');
  else fail = !existsSync('fixed.txt'); // base-red at the old base; the sibling adds fixed.txt
  say('AppUITests', 'testP1Journey', !fail); code = fail ? 1 : 0;
}
log({ code });
console.log(code ? '** TEST FAILED **' : '** TEST SUCCEEDED **');
process.exit(code);
`);
  return {
    dir,
    command: `node ${path.join(dir, 'suite.mjs')}`,
    set: (next) => writeFileSync(cfgFile, JSON.stringify(next)),
    log: () => (existsSync(path.join(dir, 'log.jsonl')) ? readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

// Async jstack call (tests in this file run concurrently; spawnSync would serialise them).
function run(f, ...args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [NANA, ...args], { env: f.env });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err, all: `${out}${err}` }));
  });
}

// Wrappers around the fake builder (pi) and fake Lead (claude), written per fixture.
// pi: builder call `mergeAt` (0-based count of builder calls) merges main with -X ours before reporting;
//     builder call `barrierAt` writes builder-barrier and waits for "go" (the test kills drive meanwhile).
// claude: mode 'stop' prints a STOP with STOP-BODY-H2; `late` = { at, text } records an owner answer
//     with `jstack answer` while Lead call `at` (0-based) runs.
function wrapAgents(f, { mergeAt = -1, barrierAt = -1, late = null } = {}) {
  const piWrap = path.join(f.root, 'pi-wrap.mjs');
  writeFileSync(piWrap, `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
const st = ${JSON.stringify(f.state)};
if (process.env.JSTACK_ROLE === 'builder') {
  const cf = st + '/h2-builder-n';
  const k = existsSync(cf) ? Number(readFileSync(cf, 'utf8')) : 0;
  writeFileSync(cf, String(k + 1));
  if (k === ${barrierAt}) {
    writeFileSync(st + '/builder-barrier', String(k));
    const end = Date.now() + 60000;
    while (!existsSync(st + '/go')) { if (Date.now() > end) process.exit(9); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
  }
  if (k === ${mergeAt}) execFileSync('git', ['merge', '--no-edit', '-X', 'ours', 'main'], { stdio: 'ignore' });
}
const r = spawnSync(${JSON.stringify(FAKE)}, process.argv.slice(2), { stdio: 'inherit' });
process.exit(r.status ?? 1);
`);
  chmodSync(piWrap, 0o755);
  f.env.JSTACK_PI = piWrap;
  const answerEnv = { PATH: f.env.PATH, HOME: f.env.HOME, JSTACK_RECORDS: f.env.JSTACK_RECORDS, JSTACK_WORKTREES: f.env.JSTACK_WORKTREES };
  const claudeWrap = path.join(f.root, 'claude-wrap.mjs');
  writeFileSync(claudeWrap, `#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const st = ${JSON.stringify(f.state)};
const modes = ${JSON.stringify(f.env.FAKE_LEAD_MODES.split(','))};
const late = ${JSON.stringify(late)};
const cf = st + '/lead-counter';
const n = existsSync(cf) ? Number(readFileSync(cf, 'utf8')) : 0;
if (late && late.at === n) {
  const a = spawnSync(process.execPath, [${JSON.stringify(NANA)}, 'answer', 't1', late.text], { env: ${JSON.stringify(answerEnv)}, encoding: 'utf8' });
  appendFileSync(st + '/late-answer.log', JSON.stringify({ n, status: a.status, out: a.stdout + a.stderr }) + '\\n');
}
if ((modes[n] ?? modes.at(-1)) === 'stop') {
  writeFileSync(cf, String(n + 1));
  appendFileSync(st + '/lead-calls.jsonl', JSON.stringify({ n, mode: 'stop' }) + '\\n');
  console.log('STOP-BODY-H2: the suite failure needs an owner decision about the test, not another build.\\nBasis: level A.\\nDECISION: STOP');
  process.exit(0);
}
const r = spawnSync(${JSON.stringify(FAKE_CLAUDE)}, process.argv.slice(2), { stdio: 'inherit' });
process.exit(r.status ?? 1);
`);
  chmodSync(claudeWrap, 0o755);
  f.env.JSTACK_CLAUDE = claudeWrap;
}

function setup(cfg, modes, { lead = [], extra = [], suites = null, agents = {} } = {}) {
  const ss = suites ?? [suite(cfg)];
  const f = fixture(modes, { checks: ss.map((x) => x.command), extra: ['--done', DONE, ...extra], lead });
  wrapAgents(f, agents);
  const record = JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
  return { f, s: ss[0], ss, record };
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
const verdictOf = (f, tip, command) => triageOf(f, tip)?.results.find((r) => r.command === command)?.verdict ?? null;
const events = (f) => (existsSync(path.join(f.taskDir, 'events.jsonl')) ? readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const branchTip = (f) => f.g('rev-parse', 'refs/heads/jstack/t1');
const stopLine = (all, re) => all.split('\n').find((l) => re.test(l)) ?? '';
const status = async (f) => JSON.parse((await run(f, 'status', 't1', '--json')).out);
const BASE_RED_VERDICT = /\bbase-red: `/; // triageText's verdict line ("base-red: `<cmd>` ...") and nothing looser

// Drive 1 of the suite-red cases: a suite failure the task caused, one repair that does not fix it, the
// repeat guard fires inside that drive and the suite-red Lead parks or stops (G-2 case 5; passes at a8449f5).
async function parkedSuiteRed(lead, opts = {}) {
  const { f, s, record } = setup({ kind: 'notfixed' }, ['build-ok'], { lead, ...opts });
  const d = await run(f, 'drive', 't1');
  const builds = runsOf(f, 'build');
  assert.equal(d.code, 1, `stage: drive 1 stops at the suite-red Lead:\n${d.all}`);
  assert.equal(builds.length, 2, `stage: one build and one repair:\n${d.all}`);
  assert.deepEqual(leadDirs(f), ['001-suite-red'], `stage: drive 1 called one suite-red Lead:\n${d.all}`);
  const tip2 = endTip(f, builds[1]);
  assert.equal(leadRun(f, '001-suite-red').tip, tip2, 'stage: the Lead decided at the repaired tip');
  return { f, s, record, tip2 };
}
const BODY = { park: 'Question for the owner: may the change delete files outside the worktree?', stop: 'STOP-BODY-H2' };

// Kill drive at a suite barrier (run n), wait for the killed drive and for the suite to finish.
async function driveKilledAtSuiteRun(f, s, t) {
  const p = spawn(process.execPath, [NANA, 'drive', 't1'], { env: f.env, stdio: 'ignore' });
  t.after(() => { if (alive(p.pid)) p.kill('SIGKILL'); writeFileSync(path.join(s.dir, 'go'), ''); });
  const exited = new Promise((resolve) => p.on('exit', (code, signal) => resolve({ code, signal })));
  const barrier = await until(() => existsSync(path.join(s.dir, 'barrier.json')) && JSON.parse(readFileSync(path.join(s.dir, 'barrier.json'), 'utf8')), 'the suite barrier');
  p.kill('SIGKILL');
  const exit = await exited;
  writeFileSync(path.join(s.dir, 'go'), '');
  await until(() => s.log().some((e) => e.n === barrier.n && e.barrier), 'the barrier suite run to finish');
  return { exit, barrier };
}

describe('H-2', { concurrency: 8 }, () => {

for (const kind of ['park', 'stop']) {
  const D = kind.toUpperCase();
  test(`1${kind === 'park' ? 'a' : 'b'}. S8/S3b: a Lead ${D} at a suite-red stop holds on a plain re-drive and against a manual build; status says to answer`, T, async () => {
    const { f, s, tip2 } = await parkedSuiteRed([kind]);
    const runs = s.log().length;
    const d2 = await run(f, 'drive', 't1');
    assert.equal(runsOf(f, 'build').length, 2, `a re-drive with no owner answer must not start a repair build over the ${D} at suite-red:\n${d2.all}`);
    assert.equal(d2.code, 1, d2.all);
    assert.deepEqual(leadDirs(f), ['001-suite-red'], 'no new Lead call: the standing decision is reused');
    assert.match(d2.all, /suite-red/, 'the stop names the stop kind');
    assert.ok(d2.all.includes('jstack answer'), 'the stop says how to release it (`jstack answer`)');
    assert.ok(d2.all.includes(BODY[kind]), `the stored Lead body is shown:\n${d2.all}`);
    assert.equal(s.log().length, runs, 'nothing is re-run: no check, no triage');
    assert.equal(branchTip(f), tip2, 'the task branch is unchanged');
    const st = await status(f);
    assert.match(st.next, /jstack answer/, `status tells a restarted Front to answer, not to build: ${st.next}`);
    assert.doesNotMatch(st.next, /jstack build/, 'status no longer recommends `jstack build`');
    const b = await run(f, 'build', 't1');
    assert.notEqual(b.code, 0, `a manual build without --message is refused while the suite-red decision stands: ${b.all}`);
    assert.match(b.all, /suite-red/); assert.ok(b.all.includes('jstack answer'), b.all);
    assert.equal(runsOf(f, 'build').length, 2, 'the refused build used no run');
    const d3 = await run(f, 'drive', 't1');
    assert.equal(d3.code, 1, d3.all);
    assert.equal(runsOf(f, 'build').length, 2, 'a third drive still holds');
    assert.deepEqual(leadDirs(f), ['001-suite-red']);
    const o = await run(f, 'build', 't1', '--message', 'owner override: try once more', '--wait');
    assert.equal(o.code, 0, `the documented owner override (--message) is still admitted: ${o.all}`);
    assert.equal(runsOf(f, 'build').length, 3);
  });

  test(`2${kind === 'park' ? 'a' : 'b'}. S3a: a ${D} at suite-red holds when a sibling lands: no merge over the parked tip, no build, no Lead call; status says to answer`, T, async () => {
    const { f, tip2 } = await parkedSuiteRed([kind]);
    writeFileSync(path.join(f.repo, 'other.txt'), 'sibling\n');
    f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'sibling landed');
    assert.equal((await status(f)).state, 'base-moved', 'stage: the sibling moved the base');
    const d2 = await run(f, 'drive', 't1');
    assert.equal(runsOf(f, 'build').length, 2, `a sibling landing must not dissolve the ${D} at suite-red into a merge and a repair build:\n${d2.all}`);
    assert.equal(d2.code, 1, d2.all);
    assert.equal(branchTip(f), tip2, 'the base is not merged over the parked tip (as for a parked pre-review call)');
    assert.deepEqual(leadDirs(f), ['001-suite-red'], 'no new Lead call');
    assert.ok(d2.all.includes('jstack answer'), 'the stop says how to release it');
    assert.ok(d2.all.includes(BODY[kind]), 'the stored Lead body is shown');
    assert.equal(events(f).some((e) => e.kind === 'base-merged'), false, 'no base-merged event');
    const st = await status(f);
    assert.match(st.next, /jstack answer/, `status after the base move still says to answer: ${st.next}`);
  });
}

test('3a. S3c: only the answers since the previous Lead call reach the next suite-red Lead\'s BUILD, verbatim, in order, under an owner heading', T, async () => {
  const s0 = suite({ kind: 'notfixed' });
  const { f } = setup(null, ['build-ok'], { lead: ['park', 'park', 'build', 'park'], suites: [s0] });
  const OLD = 'OWNER-H2-OLD: an answer recorded before any Lead call';
  const A1 = 'OWNER-H2-A1: first answer to the PARK';
  const A2 = 'OWNER-H2-A2: testP1Journey asserts the old copy';
  const A3 = 'OWNER-H2-A3: change only the label text in feature.txt';
  assert.equal(f.nana('answer', 't1', OLD).code, 0, 'stage: old answer');
  const d1 = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), ['001-suite-red'], `stage: drive 1 parks at suite-red:\n${d1.all}`);
  const tip2 = endTip(f, runsOf(f, 'build')[1]);
  assert.equal(f.nana('answer', 't1', A1).code, 0);
  const d2 = await run(f, 'drive', 't1');
  assert.equal(runsOf(f, 'build').length, 2, `after an answer, the re-drive calls a fresh suite-red Lead before any build (that Lead parks: no build):\n${d2.all}`);
  assert.deepEqual(leadDirs(f), ['001-suite-red', '002-suite-red'], d2.all);
  assert.equal(leadRun(f, '002-suite-red').tip, tip2, 'at the parked tip');
  assert.ok(leadPrompt(f, '002-suite-red').includes(A1), 'the Lead reads the answer');
  assert.equal(d2.code, 1, d2.all);
  assert.equal(f.nana('answer', 't1', A2).code, 0);
  assert.equal(f.nana('answer', 't1', A3).code, 0);
  const d3 = await run(f, 'drive', 't1');
  const leads = leadDirs(f);
  assert.equal(leadRun(f, leads[2]).tip, tip2, `the third Lead is at the parked tip:\n${d3.all}`);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 3, `the Lead's BUILD starts exactly one build:\n${d3.all}`);
  const ins = instruction(f, builds[2]);
  assert.ok(ins.includes('FIX: remove BUG from feature.txt'), 'the Lead\'s instruction');
  const i2 = ins.indexOf(A2), i3 = ins.indexOf(A3);
  assert.ok(i2 >= 0 && i3 > i2, `both answers since the previous Lead call, verbatim and in decision-log order:\n${ins}`);
  const heading = [...ins.matchAll(/^#+ .*owner.*$/gim)].map((m) => m.index).filter((x) => x < i2);
  assert.ok(heading.length, `the answers sit under a heading naming them as the owner's words:\n${ins}`);
  assert.ok(!ins.includes(A1), 'an answer the previous Lead already read is not forwarded');
  assert.ok(!ins.includes(OLD), 'an answer from before the parked call is not forwarded');
  assert.equal(leads.length, 4, 'the repaired tip fails again: one more suite-red Lead, which parks');
  assert.equal(leadRun(f, leads[3]).tip, endTip(f, builds[2]));
  assert.equal(d3.code, 1, d3.all);
});

test('3b. S3a+S3c: PARK, then a sibling lands, then the owner answers: the re-drive calls the suite-red Lead at the parked tip, with the answer, before merging', T, async () => {
  const { f, tip2 } = await parkedSuiteRed(['park', 'park']);
  writeFileSync(path.join(f.repo, 'other.txt'), 'sibling\n');
  f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'sibling landed');
  const ANSWER = 'OWNER-H2-ANSWER-3B: keep the test; fix the label';
  assert.equal(f.nana('answer', 't1', ANSWER).code, 0);
  const d2 = await run(f, 'drive', 't1');
  assert.equal(runsOf(f, 'build').length, 2, `the answered suite-red stop is handled before the base-moved merge: a fresh suite-red Lead (which parks), no merge, no build:\n${d2.all}`);
  assert.deepEqual(leadDirs(f), ['001-suite-red', '002-suite-red'], d2.all);
  assert.equal(leadRun(f, '002-suite-red').tip, tip2, 'at the parked tip, not a merge');
  assert.ok(leadPrompt(f, '002-suite-red').includes(ANSWER), 'with the answer');
  assert.equal(events(f).some((e) => e.kind === 'base-merged'), false, 'no merge before the Lead');
  assert.equal(branchTip(f), tip2);
  assert.equal(d2.code, 1, d2.all);
});

test('3c. S3c: an owner answer recorded while the suite-red Lead runs is not skipped: no build from that Lead; a fresh Lead reads it first', T, async () => {
  const LATE = 'OWNER-H2-LATE: answered while the Lead was running';
  const { f, tip2 } = await parkedSuiteRed(['park', 'build', 'park'], { agents: { late: { at: 1, text: LATE } } });
  assert.equal(f.nana('answer', 't1', 'OWNER-H2-A1: go on').code, 0);
  const d2 = await run(f, 'drive', 't1');
  assert.equal(runsOf(f, 'build').length, 2, `a BUILD decided without an answer recorded during the call is not carried out:\n${d2.all}`);
  assert.ok(existsSync(path.join(f.state, 'late-answer.log')), 'stage: the late answer was recorded during Lead call 2');
  assert.equal(JSON.parse(readFileSync(path.join(f.state, 'late-answer.log'), 'utf8').trim().split('\n')[0]).status, 0, 'stage: `jstack answer` succeeded during the Lead call');
  const leads = leadDirs(f);
  assert.equal(leads.length, 3, `a fresh Lead is called:\n${d2.all}`);
  assert.equal(leadRun(f, leads[2]).tip, tip2);
  assert.ok(leadPrompt(f, leads[2]).includes(LATE), 'the fresh Lead reads the late answer');
  assert.equal(d2.code, 1, d2.all);
});

test('4a. S6: the repeat guard survives a restart: drive killed in the tip-2 check after the repair ended; the next drive stops at a suite-red Lead', T, async (t) => {
  // Suite runs in drive 1: 0 tip-1 check, 1 base trial, 2 tip-1 re-run (verdict task), repair build,
  // 3 tip-2 check: the barrier; the test SIGKILLs drive there (a container restart or a cut tool call).
  const { f, s } = setup({ kind: 'notfixed', barrierAt: 3 }, ['build-ok'], { lead: ['park'] });
  const { exit, barrier } = await driveKilledAtSuiteRun(f, s, t);
  const builds1 = runsOf(f, 'build');
  assert.equal(exit.signal, 'SIGKILL', `stage: drive 1 was killed: ${JSON.stringify(exit)}`);
  assert.equal(builds1.length, 2, 'stage: drive 1 started the repair before it died');
  const tip2 = endTip(f, builds1[1]);
  assert.equal(barrier.head, tip2, 'stage: drive 1 died in the tip-2 check');
  assert.deepEqual(leadDirs(f), [], 'stage: no Lead yet');
  const d2 = await run(f, 'drive', 't1');
  assert.equal(runsOf(f, 'build').length, 2, `the second task verdict for the same command after a repair is a suite-red Lead stop, whichever drive made the repair:\n${d2.all}`);
  assert.equal(verdictOf(f, tip2, s.command), 'task', 'tip 2 was triaged as task');
  assert.deepEqual(leadDirs(f), ['001-suite-red'], `one suite-red Lead:\n${d2.all}`);
  assert.equal(leadRun(f, '001-suite-red').tip, tip2, 'at tip 2');
  assert.equal(d2.code, 1, d2.all);
});

test('4b. S6: drive killed while the repair build is still running (no end record yet); the next drive waits for it and stops at a suite-red Lead', T, async (t) => {
  const { f, s } = setup({ kind: 'notfixed' }, ['build-ok'], { lead: ['park'], agents: { barrierAt: 1 } });
  const p = spawn(process.execPath, [NANA, 'drive', 't1'], { env: f.env, stdio: 'ignore' });
  t.after(() => { if (alive(p.pid)) p.kill('SIGKILL'); writeFileSync(path.join(f.state, 'go'), ''); });
  const exited = new Promise((resolve) => p.on('exit', (code, signal) => resolve({ code, signal })));
  await until(() => existsSync(path.join(f.state, 'builder-barrier')), 'the repair builder to start');
  const builds1 = runsOf(f, 'build');
  assert.equal(builds1.length, 2, 'stage: the repair build started');
  assert.equal(existsSync(path.join(f.taskDir, 'runs', builds1[1], 'end.json')), false, 'stage: the repair has no end record');
  p.kill('SIGKILL');
  assert.equal((await exited).signal, 'SIGKILL', 'stage: drive 1 was killed');
  writeFileSync(path.join(f.state, 'go'), '');
  const d2 = await run(f, 'drive', 't1');
  assert.equal(runsOf(f, 'build').length, 2, `the repair drive 1 started still counts once it ends; no third build:\n${d2.all}`);
  const tip2 = endTip(f, builds1[1]);
  assert.equal(verdictOf(f, tip2, s.command), 'task');
  assert.deepEqual(leadDirs(f), ['001-suite-red'], d2.all);
  assert.equal(leadRun(f, '001-suite-red').tip, tip2);
  assert.equal(d2.code, 1, d2.all);
});

test('4c. S6: a manual `jstack build` (no --message) from a task triage is a checks repair: the next task verdict on that command is a suite-red Lead stop', T, async () => {
  const { f, s } = setup({ kind: 'notfixed' }, ['build-ok'], { lead: ['park'], extra: ['--max-builds', '1'] });
  const d1 = await run(f, 'drive', 't1');
  assert.match(d1.all, /repair budget exhausted/, `stage: drive 1 triages tip 1 and stops at the budget:\n${d1.all}`);
  const tip1 = endTip(f, runsOf(f, 'build')[0]);
  assert.equal(verdictOf(f, tip1, s.command), 'task', 'stage: task verdict at tip 1');
  assert.equal(f.nana('budget', 't1', '--max-builds', '4', '--reason', 'owner 2026-12-08: two more builds').code, 0, 'stage: budget raised');
  const b = await run(f, 'build', 't1', '--wait');
  assert.equal(b.code, 0, `stage: manual repair admitted: ${b.all}`);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 2, 'stage: manual repair ran');
  assert.match(instruction(f, builds[1]), /fails twice/, 'stage: the manual build was given the task triage');
  const d2 = await run(f, 'drive', 't1');
  assert.equal(runsOf(f, 'build').length, 2, `the manual checks repair counts for the guard; tip 2 failing the same command goes to the suite-red Lead:\n${d2.all}`);
  assert.deepEqual(leadDirs(f), ['001-suite-red'], d2.all);
  assert.equal(leadRun(f, '001-suite-red').tip, endTip(f, builds[1]));
  assert.equal(d2.code, 1, d2.all);
});

test('4d. S6: the guard survives a base import: drive killed after the repair, a sibling lands, the next drive merges and the merged tip failing the same command is a suite-red Lead stop', T, async (t) => {
  const { f, s } = setup({ kind: 'notfixed', barrierAt: 3 }, ['build-ok'], { lead: ['park'] });
  const { exit } = await driveKilledAtSuiteRun(f, s, t);
  assert.equal(exit.signal, 'SIGKILL', 'stage: drive 1 killed in the tip-2 check');
  assert.equal(runsOf(f, 'build').length, 2, 'stage: build and repair');
  writeFileSync(path.join(f.repo, 'other.txt'), 'sibling\n');
  f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'sibling landed');
  const d2 = await run(f, 'drive', 't1');
  assert.equal(runsOf(f, 'build').length, 2, `a base import does not reset the guard: the merged tip failing the same command goes to the suite-red Lead:\n${d2.all}`);
  const merged = events(f).find((e) => e.kind === 'base-merged');
  assert.ok(merged, 'stage: drive 2 merged the base');
  assert.deepEqual(leadDirs(f), ['001-suite-red'], d2.all);
  assert.equal(leadRun(f, '001-suite-red').tip, merged.merge, 'at the merged tip');
  assert.equal(d2.code, 1, d2.all);
});

test('5. S5a: a base trial red on other tests is triage-inconclusive: full event, no record, trial removed, re-drive triages again', T, async () => {
  const { f, s, record } = setup({ kind: 'difftest' }, ['build-ok', 'review-land']);
  const d = await run(f, 'drive', 't1');
  const st = await status(f);
  assert.equal(st.state, 'triage-inconclusive', `the base trial failed testA_Settings only; the tip also fails testB_Checkout, so base-red would blame the base for the task's regression:\n${d.all}`);
  assert.equal(d.code, 1, d.all);
  assert.doesNotMatch(d.all, BASE_RED_VERDICT, 'no base-red verdict line');
  assert.equal(existsSync(triageFile(f, st.tip)), false, 'inconclusive writes no triage record');
  const line = stopLine(d.all, /triage inconclusive/i);
  for (const x of ['testB_Checkout', 'testA_Settings', record.baseRev.slice(0, 12), 'base exit 1']) assert.ok(line.includes(x), `the stop line names ${x}: ${line}`);
  const ev = events(f).filter((e) => e.kind === 'suite-triage-inconclusive' && e.revision === st.tip);
  assert.equal(ev.length, 1, 'one suite-triage-inconclusive event at the tip');
  assert.equal(ev[0].taskBase, record.baseRev); assert.equal(ev[0].baseHead, f.g('rev-parse', 'main')); assert.equal(ev[0].command, s.command);
  assert.ok('checkGeneration' in ev[0]); assert.ok(typeof ev[0].where === 'string' && ev[0].where.length); assert.match(ev[0].reason, /other tests|before any test/);
  assert.equal(existsSync(path.join(f.taskDir, 'triage', st.tip)), false, 'the trial checkout is removed');
  assert.doesNotMatch(f.g('worktree', 'list', '--porcelain'), /\/triage\//, 'and pruned');
  assert.equal(runsOf(f, 'build').length, 1, 'no build spent');
  const b = await run(f, 'build', 't1');
  assert.notEqual(b.code, 0); assert.match(b.all, /triage-inconclusive/, `a manual build is refused at triage-inconclusive: ${b.all}`);
  assert.equal(runsOf(f, 'build').length, 1);
  const n = s.log().length;
  const d2 = await run(f, 'drive', 't1');
  assert.ok(s.log().slice(n).some((e) => e.trial), 're-drive triages again (a fresh base trial)');
  assert.equal((await status(f)).state, 'triage-inconclusive', d2.all);
  assert.equal(existsSync(triageFile(f, st.tip)), false);
});

test('6. S5b: a base trial that fails before any test ran is triage-inconclusive; once the command provisions itself, a re-drive triages to the right verdict', T, async () => {
  const { f, s, record } = setup({ kind: 'needscfg' }, ['build-ok', 'review-land']);
  appendFileSync(path.join(f.repo, '.git', 'info', 'exclude'), 'local.cfg\n');
  writeFileSync(path.join(f.worktree, 'local.cfg'), 'setup output\n');
  const d = await run(f, 'drive', 't1');
  const st = await status(f);
  assert.equal(st.state, 'triage-inconclusive', `the base trial exited 65 before any test ran; that is no evidence the base is red:\n${d.all}`);
  assert.equal(d.code, 1, d.all);
  assert.doesNotMatch(d.all, BASE_RED_VERDICT);
  assert.match(d.all, /inconclusive/i);
  assert.equal(existsSync(triageFile(f, st.tip)), false, 'no triage record');
  const line = stopLine(d.all, /triage inconclusive/i);
  for (const x of ['testP1Journey', record.baseRev.slice(0, 12), 'base exit 65']) assert.ok(line.includes(x), `the stop line names ${x}: ${line}`);
  assert.match(line, /none/i, 'the base named no failing test');
  assert.ok(d.all.includes('local.cfg not found'), 'the base trial\'s own error (its tail) is shown');
  assert.ok(events(f).some((e) => e.kind === 'suite-triage-inconclusive' && e.revision === st.tip && e.command === s.command), 'the inconclusive event');
  assert.equal(runsOf(f, 'build').length, 1, 'no build spent');
  assert.ok(s.log().some((e) => e.trial && e.code === 65), 'stage: the base trial ran in a fresh checkout without local.cfg');
  s.set({ kind: 'needscfg', selfProvision: true });
  const n = s.log().length;
  const d2 = await run(f, 'drive', 't1');
  assert.ok(s.log().slice(n).some((e) => e.trial && e.code === 0), `the re-drive ran a fresh base trial, which passed:\n${d2.all}`);
  assert.equal(verdictOf(f, st.tip, s.command), 'flaky', 'the right verdict once the cause is fixed');
  assert.equal((await status(f)).state, 'suite-blocked');
});

test('7a. S5c: when the tip failure names no test, base-red still follows the base exit, and the stop says the tests could not be compared', T, async () => {
  const { f, s, record } = setup({ kind: 'unnamed' }, ['build-ok']);
  const d = await run(f, 'drive', 't1');
  assert.match(d.all, /could not be compared/i, `the base-red stop must say the failing tests could not be compared:\n${d.all}`);
  const st = await status(f);
  assert.equal(st.state, 'suite-blocked', d.all);
  assert.equal(verdictOf(f, st.tip, s.command), 'base-red', 'unnamed failures keep the exit-code rule');
  assert.equal(d.code, 1);
  assert.ok(d.all.includes(record.baseRev.slice(0, 12)));
  assert.equal(runsOf(f, 'build').length, 1);
});

// Origin: I-1 — full verified logs supersede the tail-only expectation.
test('7b. S5c: a named failure outside the tail is compared from the full log: base-red without the unnamed warning', T, async () => {
  const { f, s } = setup({ kind: 'longtail' }, ['build-ok']);
  const d = await run(f, 'drive', 't1');
  assert.doesNotMatch(d.all, /could not be compared/i, `full logs retain names outside the tail:\n${d.all}`);
  const st = await status(f);
  assert.equal(verdictOf(f, st.tip, s.command), 'base-red');
  assert.equal(d.code, 1);
});

test('8. S5 identity: test identity is the exact (class, method); the base must fail every tip-named test (subset), else triage-inconclusive', T, async () => {
  const rows = [
    ['tip [A.a], base [A.b]', { tip: [['AppUITests', 'testA']], base: [['AppUITests', 'testB']] }],
    ['tip [A.a, A.b], base [A.a, A.c]', { tip: [['AppUITests', 'testA'], ['AppUITests', 'testB']], base: [['AppUITests', 'testA'], ['AppUITests', 'testC']] }],
    ['same method, other class', { tip: [['CheckoutTests', 'testLaunch']], base: [['SettingsTests', 'testLaunch']] }],
    ['suffixed name is not fuzzy-matched', { tip: [['AppUITests', 'testLogin_phone']], base: [['AppUITests', 'testLogin']] }],
    ['parallel-testing form, other test at base', { form: 'parallel', tip: [['AppUITests', 'testA'], ['AppUITests', 'testB']], base: [['AppUITests', 'testA']] }],
  ];
  const got = await Promise.all(rows.map(async ([name, cfg]) => {
    const { f } = setup({ kind: 'names', ...cfg }, ['build-ok']);
    const d = await run(f, 'drive', 't1');
    return [name, (await status(f)).state, d.code];
  }));
  assert.deepEqual(got, rows.map(([name]) => [name, 'triage-inconclusive', 1]), 'per row: [row, state, drive exit]');
});

test('9a. S7: a flaky-blocked task whose unblocking base change conflicts: the Lead BUILD at base-conflict is admitted, the merge clears the verdict, the task lands', T, async () => {
  const { f, s, record } = setup({ kind: 'flakyfix' }, ['build-ok', 'build-nothing', 'review-land'], { lead: ['build', 'park'], agents: { mergeAt: 1 } });
  const d1 = await run(f, 'drive', 't1');
  assert.equal((await status(f)).state, 'suite-blocked', `stage: drive 1 stops suite-blocked (flaky):\n${d1.all}`);
  const tip1 = (await status(f)).tip;
  assert.equal(verdictOf(f, tip1, s.command), 'flaky', 'stage: flaky verdict');
  // A fix task lands on main; it also touches the task's feature.txt (in iOS, project.pbxproj).
  writeFileSync(path.join(f.repo, 'fixed.txt'), 'fix for testP1Journey\n');
  writeFileSync(path.join(f.repo, 'feature.txt'), 'main version\n');
  f.g('add', '.'); f.g('commit', '-q', '-m', 'fix testP1Journey; touch feature.txt');
  assert.equal((await status(f)).state, 'base-moved', 'stage: base-moved wins over suite-blocked');
  const manual = await run(f, 'build', 't1');
  assert.notEqual(manual.code, 0, `guard (passes at a8449f5): a manual build without --message is still refused for the suite-blocked tip: ${manual.all}`);
  const d2 = await run(f, 'drive', 't1');
  assert.equal(runsOf(f, 'build').length, 2, `the Lead's BUILD at base-conflict must be admitted, not refused as suite-blocked:\n${d2.all}`);
  assert.doesNotMatch(d2.all, /suite-blocked: drive to triage/, 'not refused as suite-blocked');
  assert.deepEqual(leadDirs(f), ['001-base-conflict'], 'one Lead call, at base-conflict');
  assert.ok(instruction(f, runsOf(f, 'build')[1]).includes('FIX: remove BUG from feature.txt'), 'the build carries the Lead\'s instruction');
  assert.equal((await status(f)).state, 'integrated', `the merge gives a new task base, so the old flaky verdict no longer blocks; the task lands:\n${d2.all}`);
  assert.equal(d2.code, 0, d2.all);
  assert.ok(existsSync(path.join(f.repo, 'fixed.txt')));
  assert.notEqual(record.baseRev, f.g('rev-parse', 'main'));
});

test('9b. S7: admission is permission to attempt the merge, not evidence of it: a Lead BUILD that commits without merging leaves the flaky block in force', T, async () => {
  const { f, s } = setup({ kind: 'flakyfix' }, ['build-ok', 'build-ok', 'review-land'], { lead: ['build', 'park'] });
  await run(f, 'drive', 't1');
  const tip1 = (await status(f)).tip;
  assert.equal(verdictOf(f, tip1, s.command), 'flaky', 'stage: flaky verdict');
  const before = readFileSync(triageFile(f, tip1));
  writeFileSync(path.join(f.repo, 'fixed.txt'), 'fix\n');
  writeFileSync(path.join(f.repo, 'feature.txt'), 'main version\n');
  f.g('add', '.'); f.g('commit', '-q', '-m', 'fix; touch feature.txt');
  const mainAfterFix = f.g('rev-parse', 'main');
  const d2 = await run(f, 'drive', 't1');
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 2, `the base-conflict Lead BUILD is admitted:\n${d2.all}`);
  assert.equal(startTip(f, builds[1]), tip1);
  assert.ok(readFileSync(triageFile(f, tip1)).equals(before), 'the flaky evidence is byte-preserved');
  const st = await status(f);
  assert.ok(!['accepted', 'integrated'].includes(st.state), `the unmerged tip keeps the old task base and stays blocked: ${st.state}`);
  assert.equal(f.g('rev-parse', 'main'), mainAfterFix, 'nothing landed');
  assert.equal(d2.code, 1, d2.all);
});

test('9c. S7: direct admission at suite-blocked tips (flaky, base-red, laundering, inconclusive): only a Lead BUILD made at base-conflict is admitted', T, async () => {
  const probe = (f) => {
    const file = path.join(f.root, 'admit.mjs');
    writeFileSync(file, `import { findTask } from ${JSON.stringify(pathToFileURL(path.resolve(ROOT, 'lib/store.mjs')).href)};
import { startBuild } from ${JSON.stringify(pathToFileURL(path.resolve(ROOT, 'lib/runs.mjs')).href)};
const rows = [['manual', {}], ['lead, no stop', { lead: 'FIX: x' }], ['lead at suite-red', { lead: 'FIX: x', leadStop: 'suite-red' }], ['lead at builder-stopped', { lead: 'FIX: x', leadStop: 'builder-stopped' }], ['lead at base-conflict', { lead: 'FIX: merge main', leadStop: 'base-conflict' }]];
const out = [];
for (const [name, opts] of rows) { try { startBuild(findTask('proj/t1'), opts); out.push([name, 'admitted']); } catch (e) { out.push([name, /suite-blocked|triage-inconclusive/.test(e.message) ? 'refused' : 'other: ' + e.message]); } }
console.log(JSON.stringify(out));
`);
    return file;
  };
  const prepare = {
    flaky: async () => { const x = setup({ kind: 'flakyfix' }, ['build-ok', 'build-nothing']); await run(x.f, 'drive', 't1'); return x.f; },
    'base-red': async () => { const x = setup({ kind: 'readme' }, ['build-ok', 'build-nothing']); await run(x.f, 'drive', 't1'); return x.f; },
    inconclusive: async () => { const x = setup({ kind: 'trialhang' }, ['build-ok', 'build-nothing'], { extra: ['--check-secs', '3'] }); await run(x.f, 'drive', 't1'); return x.f; },
    laundering: async () => {
      const x = setup({ kind: 'flakyfix' }, ['build-ok', 'build-nothing']);
      await run(x.f, 'build', 't1', '--wait'); await run(x.f, 'check', 't1'); await run(x.f, 'check', 't1');
      return x.f;
    },
  };
  const got = await Promise.all(Object.entries(prepare).map(async ([state, make]) => {
    const f = await make();
    const st = await status(f);
    const r = await new Promise((resolve) => {
      const p = spawn(process.execPath, [probe(f)], { env: f.env });
      let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
      p.on('close', () => resolve(out));
    });
    await run(f, 'wait', 't1');
    const cli = await run(f, 'build', 't1', '--lead-stop', 'base-conflict');
    let rows; try { rows = JSON.parse(r.trim().split('\n').at(-1)); } catch { rows = r; }
    return [state, st.state, rows, cli.code !== 0 ? 'cli refused' : 'cli admitted'];
  }));
  const want = (state, st) => [state, st, [['manual', 'refused'], ['lead, no stop', 'refused'], ['lead at suite-red', 'refused'], ['lead at builder-stopped', 'refused'], ['lead at base-conflict', 'admitted']], 'cli refused'];
  assert.deepEqual(got, [want('flaky', 'suite-blocked'), want('base-red', 'suite-blocked'), want('inconclusive', 'triage-inconclusive'), want('laundering', 'suite-blocked')], 'per state: [fixture, status, admission per build source, CLI --lead-stop]');
});

// S4: the first base trial lands a content-changing sibling commit on main.
async function raceSetup(verdict, siblingFile, modes, opts = {}) {
  const x = setup({ kind: 'race', verdict, siblingFile }, modes, opts);
  x.s.set({ kind: 'race', verdict, siblingFile, repo: x.f.repo });
  x.mainBefore = x.f.g('rev-parse', 'main');
  return x;
}
function assertKeptTriage(f, record, tip, verdict, mainBefore) {
  const t = triageOf(f, tip);
  assert.ok(t, `the finished triage of ${tip.slice(0, 12)} is written, not thrown away`);
  assert.deepEqual(t.results.map((r) => r.verdict), [verdict]);
  assert.equal(t.taskBase, record.baseRev, 'keyed to the task base it ran at');
  assert.equal(t.baseHead, mainBefore, 'and to the base head it started with, not the moved one');
  assert.equal(t.checksHash, checksHash(record.checks));
  assert.equal(t.checkGeneration, null, 'current check generation (no check-change)');
  const imm = readdirSync(path.join(f.taskDir, 'checks')).filter((n) => n.startsWith(`${tip}.`) && n.endsWith('.triage.record.json'));
  assert.equal(imm.length, 1, 'one immutable triage record');
  assert.deepEqual(JSON.parse(readFileSync(path.join(f.taskDir, 'checks', imm[0]), 'utf8')), t, 'equal to triage.json');
  assert.ok(events(f).some((e) => e.kind === 'suite-triage' && e.revision === tip), 'a suite-triage event');
  assert.equal(events(f).some((e) => e.kind === 'suite-triage-inconclusive'), false, 'no inconclusive event');
}

test('10a. S4 flaky: a sibling lands during triage: the triage is kept, drive merges, checks the merged revision and lands in the same drive', T, async () => {
  const { f, s, record, mainBefore } = await raceSetup('flaky', 'sibling.txt', ['build-ok', 'review-land']);
  const d = await run(f, 'drive', 't1');
  assert.equal((await status(f)).state, 'integrated', `a base move during triage is a base-moved merge, not an exit-1 stop:\n${d.all}`);
  assert.equal(d.code, 0, d.all);
  assert.doesNotMatch(d.all, /base moved during suite triage/);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 1, 'no build spent');
  const tip1 = endTip(f, builds[0]);
  assertKeptTriage(f, record, tip1, 'flaky', mainBefore);
  const merged = events(f).find((e) => e.kind === 'base-merged');
  assert.equal(merged?.tip, tip1, 'drive merged the moved base over tip 1');
  assert.ok(s.log().some((e) => !e.trial && e.head === merged.merge), 'the suite ran at the merged revision');
  assert.ok(existsSync(path.join(f.repo, 'sibling.txt')));
});

test('10b. S4 task: a task verdict whose base moved is not repaired against the old base: drive merges first; the merged tip is checked and repaired', T, async () => {
  const { f, s, record, mainBefore } = await raceSetup('task', 'sibling.txt', ['build-ok', 'build-fix', 'review-land'], { lead: ['park'] });
  const d = await run(f, 'drive', 't1');
  assert.doesNotMatch(d.all, /base moved during suite triage/, `no stop on the base move:\n${d.all}`);
  const builds = runsOf(f, 'build');
  const tip1 = endTip(f, builds[0]);
  const merged = events(f).find((e) => e.kind === 'base-merged');
  assert.equal(merged?.tip, tip1, `drive merged before any repair:\n${d.all}`);
  assertKeptTriage(f, record, tip1, 'task', mainBefore);
  assert.equal(builds.length, 2, d.all);
  assert.equal(startTip(f, builds[1]), merged.merge, 'the repair starts from the merged tip, not the obsolete one');
  assert.ok(s.log().some((e) => !e.trial && e.head === merged.merge && e.code === 1), 'the merged tip was checked (old evidence did not substitute)');
  assert.equal(verdictOf(f, merged.merge, s.command), 'task', 'and triaged at the new base');
  assert.deepEqual(leadDirs(f), [], 'the first task verdict at the merged tip is an ordinary repair, not a suite-red stop');
  assert.equal((await status(f)).state, 'integrated', d.all);
  assert.equal(d.code, 0, d.all);
});

test('10c. S4 base-red: a same-tests base-red verdict whose base moved does not stop the drive: it merges the sibling that fixes the base and lands', T, async () => {
  const { f, s, record, mainBefore } = await raceSetup('base-red', 'fixed.txt', ['build-ok', 'review-land']);
  const d = await run(f, 'drive', 't1');
  assert.equal((await status(f)).state, 'integrated', `the base-red verdict is at the old base; drive re-derives (base-moved) and merges:\n${d.all}`);
  assert.equal(d.code, 0, d.all);
  const tip1 = endTip(f, runsOf(f, 'build')[0]);
  assertKeptTriage(f, record, tip1, 'base-red', mainBefore);
  const merged = events(f).find((e) => e.kind === 'base-merged');
  assert.equal(merged?.tip, tip1);
  assert.ok(s.log().some((e) => !e.trial && e.head === merged.merge && e.code === 0), 'the merged revision was checked and passed');
  assert.equal(runsOf(f, 'build').length, 1);
});

test('10d. S4 via Lead REVIEW: triage entered from a builder-stopped Lead REVIEW whose base moved is kept, and drive merges', T, async () => {
  const { f, record, mainBefore } = await raceSetup('flaky', 'sibling.txt', ['build-partial'], { lead: ['review', 'park'] });
  const d = await run(f, 'drive', 't1');
  assert.doesNotMatch(d.all, /base moved during suite triage/, `the Lead REVIEW branch re-derives too:\n${d.all}`);
  const tip1 = endTip(f, runsOf(f, 'build')[0]);
  assert.ok(events(f).some((e) => e.kind === 'base-merged' && e.tip === tip1), `drive merged the moved base over tip 1:\n${d.all}`);
  assertKeptTriage(f, record, tip1, 'flaky', mainBefore);
  assert.equal(leadDirs(f)[0], '001-builder-stopped', 'stage: entered through the builder-stopped Lead');
  assert.equal(runsOf(f, 'build').length, 1, 'no repair from the old-base verdict');
});

test('11. Front text (prose): inconclusive covers other tests and setup; a suite-red PARK holds until jstack answer; suite-blocked reports observations; trial provisioning', () => {
  const skill = readFileSync(path.resolve(ROOT, 'skills/build/SKILL.md'), 'utf8');
  const sentences = skill.replace(/\n(?!\n)/g, ' ').split(/(?<=[.!?])\s+/);
  assert.ok(sentences.some((x) => /triage-inconclusive/.test(x) && /other tests|different tests/i.test(x) && /setup|before any test/i.test(x)), 'a sentence says triage-inconclusive also means the base trial failed on other tests or before any test ran');
  assert.ok(sentences.some((x) => /suite-red/.test(x) && /PARK/.test(x) && /jstack answer/.test(x)), 'a sentence says a suite-red PARK holds until `jstack answer`');
  assert.doesNotMatch(skill, /did not cause the failure/, 'suite-blocked is not described as proof the task did not cause the failure');
  assert.ok(sentences.some((x) => /suite-blocked/.test(x) && /\bonce\b/.test(x)), 'a sentence says what suite-blocked observed (the base failed, or the tip passed, once)');
  assert.ok(sentences.some((x) => /fresh checkout/i.test(x) && /-base\b/.test(x)), 'a sentence says the base trial runs in a fresh checkout as `<task>-base` and the command must provision its own inputs');
});

test('control A (passes at a8449f5): a suite red at base on the same named test is still base-red, and is compared', T, async () => {
  const { f, s, record } = setup({ kind: 'readme' }, ['build-ok']);
  const d = await run(f, 'drive', 't1');
  const st = await status(f);
  assert.equal(st.state, 'suite-blocked', d.all);
  assert.equal(d.code, 1);
  assert.match(d.all, BASE_RED_VERDICT);
  assert.ok(d.all.includes('testP1Journey'));
  assert.ok(d.all.includes(record.baseRev.slice(0, 12)));
  assert.equal(verdictOf(f, st.tip, s.command), 'base-red');
  assert.equal(runsOf(f, 'build').length, 1);
  assert.doesNotMatch(d.all, /could not be compared/i, 'same named test at base and tip: compared');
  assert.doesNotMatch(d.all, /inconclusive/i);
});

test('control B (passes at a8449f5): an ordinary task-caused suite failure gets one repair with no Lead and lands', T, async () => {
  const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-fix', 'review-land'], { lead: ['park'] });
  const d = await run(f, 'drive', 't1');
  assert.equal((await status(f)).state, 'integrated', d.all);
  assert.equal(d.code, 0, d.all);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 2);
  assert.equal(verdictOf(f, endTip(f, builds[0]), s.command), 'task');
  assert.deepEqual(leadDirs(f), [], 'the first task verdict is repaired, not sent to a Lead');
  assert.match(instruction(f, builds[1]), /fails twice/);
});

test('control C (passes at a8449f5): the base failing every tip-named test, plus more, or a repeated name, is base-red (subset, not set equality)', T, async () => {
  const rows = [
    ['tip [A.a], base [A.a, A.b]', { tip: [['AppUITests', 'testA']], base: [['AppUITests', 'testA'], ['AppUITests', 'testB']] }],
    ['tip repeats A.a (retry), base [A.a]', { tip: [['AppUITests', 'testA'], ['AppUITests', 'testA']], base: [['AppUITests', 'testA']] }],
    ['parallel-testing form, same test', { form: 'parallel', tip: [['AppUITests', 'testA']], base: [['AppUITests', 'testA']] }],
  ];
  const got = await Promise.all(rows.map(async ([name, cfg]) => {
    const { f, s } = setup({ kind: 'names', ...cfg }, ['build-ok']);
    const d = await run(f, 'drive', 't1');
    const st = await status(f);
    return [name, st.state, verdictOf(f, st.tip, s.command), d.code];
  }));
  assert.deepEqual(got, rows.map(([name]) => [name, 'suite-blocked', 'base-red', 1]));
});

test('control D (passes at a8449f5): a base-conflict Lead BUILD from a tip with a task triage is not a checks repair: the merged tip\'s task verdict is repaired, no suite-red Lead', T, async () => {
  const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-nothing', 'build-fix', 'review-land'], { lead: ['build', 'park'], extra: ['--max-builds', '1'], agents: { mergeAt: 1 } });
  const d1 = await run(f, 'drive', 't1');
  assert.match(d1.all, /repair budget exhausted/, `stage:\n${d1.all}`);
  const tip1 = endTip(f, runsOf(f, 'build')[0]);
  assert.equal(verdictOf(f, tip1, s.command), 'task', 'stage: task verdict at tip 1');
  assert.equal(f.nana('budget', 't1', '--max-builds', '4', '--reason', 'owner 2026-12-08: more builds').code, 0);
  // main's own feature.txt passes the suite (it says "fixed"), so the new base is green; it conflicts with the task's.
  writeFileSync(path.join(f.repo, 'feature.txt'), 'main version, fixed\n');
  f.g('add', '.'); f.g('commit', '-q', '-m', 'touch feature.txt');
  const d2 = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), ['001-base-conflict'], `only the base-conflict Lead; the merged tip's task verdict is an ordinary repair:\n${d2.all}`);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 3, d2.all);
  assert.match(instruction(f, builds[2]), /fails twice/, 'the third build is a checks repair');
  assert.equal((await status(f)).state, 'integrated', d2.all);
  assert.equal(d2.code, 0, d2.all);
});

test('control E (passes at a8449f5): the guard compares the latest checks repair only: A, then B, then A again are three ordinary repairs', T, async () => {
  const sA = suite({ kind: 'contentfail', test: 'testA_Settings', failOn: ['feature 0', 'feature 2'] });
  const sB = suite({ kind: 'contentfail', test: 'testB_Checkout', failOn: ['feature 1'] });
  const { f } = setup(null, ['build-ok', 'build-ok', 'build-ok', 'build-ok', 'review-land'], { lead: ['park'], suites: [sA, sB] });
  const d = await run(f, 'drive', 't1');
  const builds = runsOf(f, 'build');
  assert.deepEqual(leadDirs(f), [], `a historical union of repaired commands would stop at tip 3 (A again after a repair aimed at B):\n${d.all}`);
  assert.equal(builds.length, 4, d.all);
  assert.equal(verdictOf(f, endTip(f, builds[0]), sA.command), 'task');
  assert.equal(verdictOf(f, endTip(f, builds[1]), sB.command), 'task');
  assert.equal(verdictOf(f, endTip(f, builds[2]), sA.command), 'task');
  assert.equal((await status(f)).state, 'integrated', d.all);
  assert.equal(d.code, 0);
});

test('control F (passes at a8449f5 and must keep passing): the G-2 suite-triage tests, with the moves listed in the plan', { timeout: 400000 }, async () => {
  const r = await new Promise((resolve) => {
    const p = spawn(process.execPath, ['--test', path.resolve(ROOT, 'tests/g2-suite-triage.test.mjs')], { cwd: ROOT, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT')) });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => resolve({ code, out }));
  });
  assert.equal(r.code, 0, r.out.split('\n').filter((l) => /^not ok|# (pass|fail)/.test(l)).join('\n'));
});

});
