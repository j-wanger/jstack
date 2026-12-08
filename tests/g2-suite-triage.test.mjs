// Origin: G-2
// Done check for jstack G-2 (depends on G-1b): a red suite command at a task tip that the task did not
// cause is not sent to the builder. Drive triages it once: a fresh run at the task base in a
// disposable checkout at <taskDir>/triage/<tip> (never the owner's checkout, never a stored pass),
// then one re-run at the tip. Red at base or flaky stops drive as `suite-blocked` with no build spent
// and the failing test named; a timed-out trial is inconclusive, not a verdict; a tip whose current
// check history holds a red suite result cannot be accepted until a new tip or a check-change; a real
// task failure gets a repair that says so, and a second one for the same command is a Lead stop.
// Run from a jstack checkout root:  node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repo, fake pi, fake claude). Each suite is a script outside the
// worktree whose behaviour comes from suite.json next to it; it logs every run (cwd, HEAD, task
// identity) and prints XCTest-shaped lines naming testP1Journey, as run 7's relaunch journey did.
// Its run counter is taken under an O_EXCL lock, so sequences stay deterministic even if an
// implementation runs the base trial and the tip re-run at the same time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const { fixture } = await import(pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href);
const T = { timeout: 240000 };
const DONE = 'test -f feature.txt';

function suite(cfg) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'g2-suite-')));
  const cfgFile = path.join(dir, 'suite.json');
  writeFileSync(cfgFile, JSON.stringify(cfg));
  writeFileSync(path.join(dir, 'suite.mjs'), `import { appendFileSync, closeSync, existsSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
const dir = ${JSON.stringify(dir)};
const cfg = JSON.parse(readFileSync(path.join(dir, 'suite.json'), 'utf8'));
const countFile = path.join(dir, 'count');
// The run counter is taken under an O_EXCL lock, so two runs started at once (a base trial and a
// tip re-run in parallel) still get distinct, ordered n and the seq index never depends on luck.
const lockFile = countFile + '.lock';
let fd;
for (let i = 0; ; i++) {
  try { fd = openSync(lockFile, 'wx'); break; }
  catch (e) { if (e.code !== 'EEXIST' || i > 4000) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }
}
let n;
try {
  n = existsSync(countFile) ? Number(readFileSync(countFile, 'utf8')) : 0;
  writeFileSync(countFile, String(n + 1));
} finally { closeSync(fd); unlinkSync(lockFile); }
const cwd = realpathSync(process.cwd());
const head = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
const wt = process.env.JSTACK_WORKTREE ?? null;
let fail = false;
if (cfg.kind === 'seq') fail = (cfg.seq[n] ?? cfg.seq.at(-1)) === 'fail';
if (cfg.kind === 'exists') fail = existsSync(cfg.file);
if (cfg.kind === 'notfixed') fail = existsSync('feature.txt') && !readFileSync('feature.txt', 'utf8').includes('fixed');
appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ n, cwd, head, fail, task: process.env.JSTACK_TASK ?? null, worktree: wt && existsSync(wt) ? realpathSync(wt) : wt }) + '\\n');
if (cfg.kind === 'slowbase') { fail = true; if (cwd !== cfg.worktree) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000); }
console.log("Test Suite 'AppUITests' started");
console.log("Test Case '-[AppUITests testP0Launch]' passed (0.512 seconds).");
console.log("Test Case '-[AppUITests testP1Journey]' started.");
console.log(fail ? "Test Case '-[AppUITests testP1Journey]' failed (3.210 seconds)." : "Test Case '-[AppUITests testP1Journey]' passed (3.210 seconds).");
console.log(fail ? '** TEST FAILED **' : '** TEST SUCCEEDED **');
process.exit(fail ? 1 : 0);
`);
  return {
    command: `node ${path.join(dir, 'suite.mjs')}`,
    set: (next) => writeFileSync(cfgFile, JSON.stringify(next)),
    log: () => (existsSync(path.join(dir, 'log.jsonl')) ? readFileSync(path.join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

function setup(cfgs, modes, { lead = [], done = DONE, extra = [] } = {}) {
  const suites = (Array.isArray(cfgs) ? cfgs : [cfgs]).map(suite);
  const f = fixture(modes, { checks: suites.map((x) => x.command), extra: ['--done', done, ...extra], lead });
  const record = JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
  return { f, s: suites[0], suites, record };
}
const runsOf = (f, kind) => (existsSync(path.join(f.taskDir, 'runs')) ? readdirSync(path.join(f.taskDir, 'runs')).filter((n) => n.endsWith(kind)).sort() : []);
const instruction = (f, run) => readFileSync(path.join(f.taskDir, 'runs', run, 'instruction.md'), 'utf8');
const triageFile = (f, tip) => path.join(f.taskDir, 'checks', `${tip}.triage.json`);
const triageOf = (f, tip) => {
  assert.ok(existsSync(triageFile(f, tip)), `no triage record at ${tip}`);
  return JSON.parse(readFileSync(triageFile(f, tip), 'utf8'));
};
const verdictOf = (f, tip, command) => triageOf(f, tip).results.find((r) => r.command === command)?.verdict;
const triageFiles = (f) => readdirSync(path.join(f.taskDir, 'checks')).filter((n) => n.endsWith('.triage.json'));
const events = (f) => (existsSync(path.join(f.taskDir, 'events.jsonl')) ? readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const endTip = (f, run) => JSON.parse(readFileSync(path.join(f.taskDir, 'runs', run, 'end.json'), 'utf8')).endTip;
const leadDirs = (f) => (existsSync(path.join(f.taskDir, 'lead')) ? readdirSync(path.join(f.taskDir, 'lead')) : []);
const twoCheckouts = (f) => [realpathSync(f.repo), realpathSync(f.worktree)].sort();
const tipCheck = (f, tip) => JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
const trialDir = (f, tip) => path.join(f.taskDir, 'triage', tip);
const worktrees = (f) => execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: f.repo, encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => realpathSync(l.slice(9)));
// Runs of the suite at `rev` anywhere but the task worktree and the owner's main checkout.
const baseTrials = (s, f, rev) => s.log().filter((e) => e.head === rev && e.cwd !== realpathSync(f.worktree));
// The base trial ran in the disposable checkout for `tip`, with its own identity, and left nothing.
function trialWasDisposable(s, f, rev, tip) {
  const trials = baseTrials(s, f, rev);
  assert.ok(trials.length >= 1, `the suite ran fresh at ${rev.slice(0, 12)} outside the task worktree: ${JSON.stringify(s.log())}`);
  for (const e of trials) {
    assert.notEqual(e.cwd, realpathSync(f.repo), 'the base trial never runs in the owner\'s main checkout');
    assert.equal(e.cwd, trialDir(f, tip), 'the base trial checkout is <taskDir>/triage/<tip>');
    assert.equal(e.task, 't1-base', 'the base trial runs as JSTACK_TASK=<id>-base');
    assert.equal(e.worktree, e.cwd, 'JSTACK_WORKTREE names the trial checkout, not the task worktree');
  }
  assert.equal(existsSync(trialDir(f, tip)), false, 'the trial checkout is removed after triage');
  assert.deepEqual(worktrees(f).sort(), [realpathSync(f.repo), realpathSync(f.worktree)].sort(), 'git lists only the main checkout and the task worktree');
}

test('1. run-7 replay: a flaky suite test at the tip stops drive as suite-blocked, names the test, spends no build; re-checking cannot launder it; check-change clears it', T, () => {
  const { f, s, record } = setup({ kind: 'seq', seq: ['fail', 'pass'] }, ['build-ok', 'review-land']);
  const d = f.nana('drive', 't1');
  const st = f.status();
  assert.equal(st.state, 'suite-blocked', `a suite failure that passes on re-run must stop, not go to the builder:\n${d.all}`);
  assert.equal(d.code, 1, d.all);
  assert.match(d.all, /flaky/i, 'the stop line gives the verdict');
  assert.ok(d.all.includes('testP1Journey'), 'the stop line names the failing test from the tail');
  assert.ok(d.all.includes(s.command), 'the stop line names the suite command');
  assert.equal(runsOf(f, 'build').length, 1, 'no repair build was spent on it');
  assert.equal(runsOf(f, 'review').length, 0);
  assert.ok(d.all.includes('check-change'), 'the stop line gives the next action (fix or quarantine the test in its own task, or the owner\'s check-change)');
  assert.ok(d.all.includes(st.tip.slice(0, 12)) && d.all.includes(record.baseRev.slice(0, 12)), 'the stop line names the tip and base revisions');
  assert.equal(verdictOf(f, st.tip, s.command), 'flaky');
  const t = triageOf(f, st.tip);
  const r = t.results.find((x) => x.command === s.command);
  assert.equal(t.schema, 1);
  assert.equal(t.revision, st.tip);
  assert.equal(t.taskBase, record.baseRev);
  assert.equal(t.baseHead, f.g('rev-parse', 'main'));
  assert.ok('checkGeneration' in t, 'the triage record carries the check generation it belongs to');
  assert.equal(r.role, 'suite');
  assert.equal(r.tipExit, 1); assert.equal(r.baseExit, 0); assert.equal(r.rerunExit, 0);
  assert.ok(r.failingTests.includes('testP1Journey'), `failingTests is parsed from the XCTest tail: ${JSON.stringify(r.failingTests)}`);
  assert.ok(readdirSync(path.join(f.taskDir, 'checks')).some((n) => n.startsWith(`${st.tip}.`) && n.endsWith('.triage.record.json')), 'an immutable <tip>.<uuid>.triage.record.json is kept');
  assert.ok(events(f).some((e) => e.kind === 'suite-triage' && e.revision === st.tip), 'a suite-triage event is appended');
  assert.equal(tipCheck(f, st.tip).pass, false, 'the re-run never turns the tip record green');
  trialWasDisposable(s, f, record.baseRev, st.tip);
  assert.equal(s.log().at(-1).cwd === realpathSync(f.worktree) && s.log().at(-1).head === st.tip, true, 'the last triage run is the tip re-run in the task worktree');

  const b = f.nana('build', 't1');
  assert.notEqual(b.code, 0, `a manual build at a suite-blocked tip is refused: ${b.all}`);
  assert.match(b.all, /suite-blocked/, 'the refusal gives the reason');
  assert.equal(runsOf(f, 'build').length, 1);

  const c = f.nana('check', 't1');
  assert.equal(c.code, 0, `stage: the fourth suite run passes: ${c.all}`);
  assert.equal(f.status().state, 'suite-blocked', 'a green re-check of a flaky-triaged tip is not acceptance');
  const main = f.g('rev-parse', 'main');
  const i = f.nana('integrate', 't1');
  assert.notEqual(i.code, 0, i.all);
  assert.equal(f.g('rev-parse', 'main'), main);
  const runs = s.log().length;
  const again = f.nana('drive', 't1');
  assert.equal(again.code, 1, again.all);
  assert.equal(s.log().length, runs, 'a re-drive with nothing changed re-runs nothing');

  const cc = f.nana('check-change', 't1', '--reason', 'owner 2026-12-08: testP1Journey quarantined in its own task');
  assert.equal(cc.code, 0, cc.all);
  const d2 = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', `after a check-change the old triage and red records are stale and the task lands:\n${d2.all}`);
  assert.equal(runsOf(f, 'build').length, 1);
});

test('2. a suite command red at the task base stops as suite-blocked base-red after one build, naming the base', T, () => {
  const { f, s, record } = setup({ kind: 'exists', file: 'README.md' }, ['build-ok']);
  const d = f.nana('drive', 't1');
  const st = f.status();
  assert.equal(st.state, 'suite-blocked', `a suite command that also fails at base must stop, not go to the builder:\n${d.all}`);
  assert.equal(d.code, 1);
  assert.match(d.all, /base-red/);
  assert.ok(d.all.includes(record.baseRev.slice(0, 12)), 'the stop line names the base revision it ran at');
  assert.ok(d.all.includes('testP1Journey'));
  assert.equal(runsOf(f, 'build').length, 1, 'no build was spent on a failure the task did not cause');
  assert.equal(verdictOf(f, st.tip, s.command), 'base-red');
  assert.equal(s.log().filter((e) => e.cwd === realpathSync(f.worktree) && e.head === st.tip).length, 1, 'a base-red verdict needs no tip re-run: the suite ran once in the task worktree (the tip check)');
  trialWasDisposable(s, f, record.baseRev, st.tip);
});

test('3. a stored pass at the base tree is never reused by the base trial: the trial runs fresh and finds the base red', T, () => {
  const { f, s, record } = setup({ kind: 'seq', seq: ['pass', 'fail', 'fail', 'fail'] }, ['build-ok']);
  const c = f.nana('check', 't1');
  const stored = tipCheck(f, record.baseRev);
  assert.ok(stored.reusable && stored.results.find((x) => x.command === s.command)?.exit === 0, `stage: a reusable suite pass is stored at the base tree (the done check fails there, as it should): ${c.all}`);
  const d = f.nana('drive', 't1');
  const st = f.status();
  assert.equal(st.state, 'suite-blocked', `the stored base pass must not make the failure look like the task's:\n${d.all}`);
  assert.equal(verdictOf(f, st.tip, s.command), 'base-red', 'the base trial ran the suite, not the stored record');
  assert.equal(runsOf(f, 'build').length, 1);
  assert.ok(baseTrials(s, f, record.baseRev).some((e) => e.n >= 2), 'a fresh run at base after the tip failed');
});

test('4. a suite failure the task caused (fails twice at the tip, passes at base) is repaired with that attribution, and lands', T, () => {
  const { f, s, record } = setup({ kind: 'notfixed' }, ['build-ok', 'build-fix', 'review-land']);
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 2);
  const firstTip = endTip(f, builds[0]);
  assert.equal(verdictOf(f, firstTip, s.command), 'task');
  const text = instruction(f, builds[1]);
  assert.match(text, /fails twice/, `the repair says the command failed twice at the tip:\n${text}`);
  assert.ok(text.includes(record.baseRev.slice(0, 12)), 'the repair names the base it passed at');
  assert.ok(!text.includes(DONE), 'the repair lists only the failing commands, not the passing done check (in any format)');
  assert.ok(text.includes(s.command) && /role:?\s*suite/i.test(text), 'each listed result names its role');
  assert.match(text, /feature\.txt\s*\|\s*\d+/, 'the repair carries the task diffstat next to the failing test');
});

test('5. the same suite command still failing after a repair aimed at it is a Lead suite-red stop, not a third build', T, () => {
  const { f, s, record } = setup({ kind: 'notfixed' }, ['build-ok'], { lead: ['park'] });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  const builds = runsOf(f, 'build');
  assert.equal(builds.length, 2, `one repair, then a judgment stop:\n${d.all}`);
  assert.equal(verdictOf(f, endTip(f, builds[0]), s.command), 'task', 'the first tip was triaged as the task\'s failure');
  assert.equal(verdictOf(f, endTip(f, builds[1]), s.command), 'task', 'the guard fires on a second task verdict for the same command, not on any second failure');
  const leads = leadDirs(f);
  const stop = leads.find((n) => /suite-red/.test(n));
  assert.ok(stop, `a Lead was called at a suite-red stop: ${leads.join(', ')}`);
  const prompt = readFileSync(path.join(f.taskDir, 'lead', stop, 'prompt.md'), 'utf8');
  assert.ok(prompt.includes('testP1Journey') && prompt.includes(s.command), 'the Lead sees the failing check output');
  assert.ok(prompt.includes(record.baseRev.slice(0, 12)), 'the Lead sees the base trial result and where it ran');
  assert.ok(prompt.split('\n').some((l) => l.includes(record.baseRev.slice(0, 12)) && /\bonce\b/i.test(l)), 'the Lead is told the base trial passed only once');
  assert.match(prompt, /feature\.txt\s*\|\s*\d+/, 'the Lead sees the task diffstat');
  assert.notEqual(f.status().state, 'integrated');
});

test('6. outside drive, a red suite record at the tip cannot be laundered by a green re-check: the tip is suite-blocked and integrate refuses, naming the command', T, () => {
  const { f, s } = setup({ kind: 'seq', seq: ['fail', 'pass'] }, ['build-ok', 'review-land']);
  f.nana('build', 't1', '--wait');
  assert.equal(f.nana('check', 't1').code, 1, 'stage: first check is red');
  assert.equal(f.nana('check', 't1').code, 0, 'stage: second check is green');
  f.nana('review', 't1', '--wait');
  assert.equal(f.status().state, 'suite-blocked', 'a tip whose current-generation check history holds a red suite result is not accepted');
  const main = f.g('rev-parse', 'main');
  const i = f.nana('integrate', 't1');
  assert.notEqual(i.code, 0, `integrate accepted a tip with a red suite record: ${i.all}`);
  assert.ok(i.all.includes(s.command), 'the refusal names the suite command');
  assert.equal(f.g('rev-parse', 'main'), main);
});

test('7. a base trial that times out is inconclusive: drive stops naming where and the trial checkout, writes no verdict, spends no build', T, () => {
  const { f, s } = setup({ kind: 'seq', seq: ['fail'] }, ['build-ok'], { extra: ['--check-secs', '3'] });
  s.set({ kind: 'slowbase', worktree: realpathSync(f.worktree) });
  f.nana('build', 't1', '--wait');
  const tip = f.status().tip;
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.match(d.all, /inconclusive/i, `a timeout is not base-red:\n${d.all}`);
  assert.match(d.all, /timed out/i);
  assert.ok(d.all.includes(trialDir(f, tip)), 'the stop line names the trial checkout');
  assert.equal(existsSync(triageFile(f, tip)), false, 'no verdict is written for an inconclusive triage');
  assert.doesNotMatch(d.all, /base-red/);
  assert.equal(runsOf(f, 'build').length, 1);
  assert.equal(existsSync(trialDir(f, tip)), false, 'the trial checkout is removed');
  assert.deepEqual(worktrees(f).sort(), twoCheckouts(f), 'the trial checkout is unregistered (worktree prune), not only deleted');
  assert.ok(events(f).some((e) => e.kind === 'suite-triage-inconclusive'), 'a suite-triage-inconclusive event is appended');
  assert.equal(f.status().state, 'triage-inconclusive', 'an inconclusive triage leaves a state that is not changes-requested');
  const b = f.nana('build', 't1');
  assert.notEqual(b.code, 0, `a manual build after an inconclusive triage is refused: ${b.all}`);
  assert.equal(runsOf(f, 'build').length, 1);

  s.set({ kind: 'seq', seq: ['fail'] });
  const again = f.nana('drive', 't1');
  assert.equal(again.code, 1, again.all);
  assert.equal(verdictOf(f, tip, s.command), 'base-red', `a re-drive triages again:\n${again.all}`);
  assert.equal(runsOf(f, 'build').length, 1);
});

test('8. a leftover trial checkout from a killed triage is removed and reported before the next trial', T, () => {
  const { f, s, record } = setup({ kind: 'exists', file: 'README.md' }, ['build-ok']);
  f.nana('build', 't1', '--wait');
  const tip = f.status().tip;
  const stale = trialDir(f, tip);
  execFileSync('git', ['worktree', 'add', '-q', '--detach', stale, record.baseRev], { cwd: f.repo });
  writeFileSync(path.join(stale, 'junk.txt'), 'left by a killed triage\n');
  const d = f.nana('drive', 't1');
  assert.ok(d.all.includes(stale) && /leftover/i.test(d.all), `drive reports the leftover checkout it removed:\n${d.all}`);
  assert.equal(verdictOf(f, tip, s.command), 'base-red', 'the trial ran in a fresh checkout');
  trialWasDisposable(s, f, record.baseRev, tip);
});

test('9. mixed verdicts across two suite commands (one task, one flaky) stop as suite-blocked; no build is spent', T, () => {
  const { f, suites: [a, b] } = setup([{ kind: 'notfixed' }, { kind: 'seq', seq: ['fail', 'pass'] }], ['build-ok']);
  const d = f.nana('drive', 't1');
  const st = f.status();
  assert.equal(st.state, 'suite-blocked', d.all);
  assert.equal(d.code, 1);
  assert.equal(verdictOf(f, st.tip, a.command), 'task');
  assert.equal(verdictOf(f, st.tip, b.command), 'flaky');
  assert.ok(d.all.includes(b.command) && /flaky/i.test(d.all), 'the stop names the flaky command');
  assert.equal(runsOf(f, 'build').length, 1, 'a repair cannot help while another suite command is flaky');
});

test('10. with the build budget exhausted, drive still triages, so the stop names the cause before anyone raises the budget', T, () => {
  const { f, s } = setup({ kind: 'seq', seq: ['fail', 'pass'] }, ['build-ok'], { extra: ['--max-builds', '1'] });
  const d = f.nana('drive', 't1');
  const st = f.status();
  assert.equal(st.state, 'suite-blocked', d.all);
  assert.equal(d.code, 1, d.all);
  assert.match(d.all, /flaky/i);
  assert.doesNotMatch(d.all, /repair budget exhausted/, 'a flaky verdict is the stop, not the budget');
  assert.equal(runsOf(f, 'build').length, 1);
  assert.equal(verdictOf(f, st.tip, s.command), 'flaky');
});

test('11. after drive merges a moved base, triage runs the base trial at the new base head and the repair names the merge', T, () => {
  const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-fix', 'review-land']);
  f.nana('build', 't1', '--wait');
  const built = f.status().tip;
  writeFileSync(path.join(f.repo, 'other.txt'), 'a sibling landed\n');
  f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'sibling landed');
  const head = f.g('rev-parse', 'main');
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  const files = triageFiles(f);
  assert.equal(files.length, 1, `one triage, at the merge: ${files}`);
  const t = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', files[0]), 'utf8'));
  assert.deepEqual(f.g('rev-list', '--parents', '-n', '1', t.revision).split(' ').slice(1), [built, head], 'triage ran at drive\'s merge');
  assert.equal(t.taskBase, head, 'the task base after a merge is the base head (the merge-base)');
  assert.equal(t.results.find((r) => r.command === s.command)?.verdict, 'task');
  assert.ok(baseTrials(s, f, head).length >= 1, 'the base trial ran at the new base head');
  const text = instruction(f, runsOf(f, 'build')[1]);
  assert.match(text, /merge of base/i, `the repair says the merge fails, not the builder's tip:\n${text}`);
  assert.ok(text.includes(head.slice(0, 12)) && text.includes(built.slice(0, 12)), 'it names the base head and the builder\'s tip');
});

test('12. a moved base wins over suite-blocked: drive merges, re-checks, and the task lands without a build', T, () => {
  const { f } = setup({ kind: 'seq', seq: ['fail', 'pass'] }, ['build-ok', 'review-land']);
  f.nana('drive', 't1');
  assert.equal(f.status().state, 'suite-blocked', 'the flaky failure stops first (G-2 triage)');
  writeFileSync(path.join(f.repo, 'other.txt'), 'the fix for testP1Journey landed\n');
  f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'fix testP1Journey');
  assert.equal(f.status().state, 'base-moved', 'a moved base makes the triage stale');
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(runsOf(f, 'build').length, 1);
  assert.ok(existsSync(path.join(f.repo, 'other.txt')) && existsSync(path.join(f.repo, 'feature.txt')));
});

test('13. the Front text: suite-blocked is reported, check-change is the owner\'s act, and a budget is never raised to chase a suite failure (prose)', () => {
  const skill = readFileSync(path.resolve(ROOT, 'skills/build/SKILL.md'), 'utf8');
  const sentences = skill.replace(/\n(?!\n)/g, ' ').split(/(?<=[.!?])\s+/);
  assert.match(skill, /suite-blocked/, 'SKILL.md explains suite-blocked');
  assert.ok(sentences.some((x) => /check-change/.test(x) && /owner/i.test(x) && /suite-blocked|unblock/i.test(x)), 'a sentence says only the owner\'s check-change clears suite-blocked; the Front never runs it to unblock itself');
  assert.ok(sentences.some((x) => /raise/i.test(x) && /budget/i.test(x) && /suite|triage/i.test(x) && /\b(never|not|don't)\b/i.test(x)), 'a sentence says never to raise a budget to chase a suite failure');
  assert.ok(sentences.some((x) => /--message/.test(x) && /suite-blocked|suite failure/i.test(x) && /\b(never|not|don't)\b/i.test(x)), 'a sentence says never to use `jstack build --message` to chase a suite-blocked test');
});

test('16. a new tip does not launder a flaky verdict: after a flaky stop, a --message build is admitted, but its tip stays suite-blocked even with a green check', T, () => {
  const { f, s } = setup({ kind: 'seq', seq: ['fail', 'pass'] }, ['build-ok', 'build-ok', 'review-land']);
  const d = f.nana('drive', 't1');
  const first = f.status().tip;
  assert.equal(f.status().state, 'suite-blocked', `the flaky failure stops drive first, as in case 1:\n${d.all}`);
  const b = f.nana('build', 't1', '--message', 'work around testP1Journey', '--wait');
  assert.equal(b.code, 0, `an explicit --message build is not refused for suite-blocked reasons: ${b.all}`);
  const st = f.status();
  assert.notEqual(st.tip, first, 'stage: the --message build made a new tip');
  assert.equal(f.nana('check', 't1').code, 0, 'stage: the suite is green at the new tip');
  assert.equal(f.status().state, 'suite-blocked', 'a flaky verdict for the command blocks later tips with the same task base and check generation');
  const main = f.g('rev-parse', 'main');
  const i = f.nana('integrate', 't1');
  assert.notEqual(i.code, 0, `integrate accepted a tip after a flaky verdict: ${i.all}`);
  assert.ok(i.all.includes(s.command), 'the refusal names the suite command');
  assert.equal(f.g('rev-parse', 'main'), main);
});

test('17. the repeat guard is per command: a repair that fixes suite A, followed by a task verdict on suite B, is a third build, not a Lead stop', T, () => {
  // A: tip-1 check fails, base trial passes, re-run fails (task); passes at tip 2 and after.
  // B: passes at tip 1; tip-2 check fails, base trial passes, re-run fails (task); passes at tip 3.
  const { f, suites: [a, b] } = setup([{ kind: 'seq', seq: ['fail', 'pass', 'fail', 'pass', 'pass'] }, { kind: 'seq', seq: ['pass', 'fail', 'pass', 'fail', 'pass'] }], ['build-ok', 'build-ok', 'build-ok', 'review-land'], { lead: ['park'] });
  const d = f.nana('drive', 't1');
  const builds = runsOf(f, 'build');
  assert.equal(verdictOf(f, endTip(f, builds[0]), a.command), 'task', `the first tip was triaged (A is the task's):\n${d.all}`);
  assert.equal(builds.length, 3, `a task verdict on a different command is repaired, not a suite-red stop:\n${d.all}`);
  assert.equal(leadDirs(f).filter((n) => /suite-red/.test(n)).length, 0, 'no suite-red Lead stop');
  assert.equal(verdictOf(f, endTip(f, builds[1]), b.command), 'task');
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(triageOf(f, endTip(f, builds[1])).results.some((r) => r.command === a.command), false, 'only failing commands are triaged');
});

test('18. a task verdict with the build budget exhausted gives the budget stop with the triage line, naming the cause', T, () => {
  const { f, s, record } = setup({ kind: 'notfixed' }, ['build-ok'], { extra: ['--max-builds', '1'] });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.match(d.all, /repair budget exhausted/, 'a task verdict keeps today\'s budget stop');
  assert.match(d.all, /fails twice/, `the stop carries the triage line:\n${d.all}`);
  assert.ok(d.all.includes(s.command) && d.all.includes(record.baseRev.slice(0, 12)), 'the triage line names the command and the base it passed at');
  assert.equal(verdictOf(f, f.status().tip, s.command), 'task');
  assert.equal(runsOf(f, 'build').length, 1);
});

test('19. a Lead REVIEW at a tip whose suite is flaky goes through triage: suite-blocked, no repair, no review', T, () => {
  const { f, s } = setup({ kind: 'seq', seq: ['fail', 'pass'] }, ['build-partial', 'review-land'], { lead: ['review'] });
  const d = f.nana('drive', 't1');
  const st = f.status();
  assert.equal(st.state, 'suite-blocked', `the Lead-REVIEW failing-check branch triages like the checks-only branch:\n${d.all}`);
  assert.equal(d.code, 1, d.all);
  assert.equal(f.leadCalls().length, 1, 'stage: the Lead was called once, at builder-stopped');
  assert.equal(runsOf(f, 'build').length, 1, 'no repair build');
  assert.equal(runsOf(f, 'review').length, 0, 'no review');
  assert.equal(verdictOf(f, st.tip, s.command), 'flaky');
});

test('20. a trial checkout that cannot be created is not a verdict: drive stops with the real error, writes no triage, spends no build', T, () => {
  const { f, s, record } = setup({ kind: 'exists', file: 'README.md' }, ['build-ok']);
  f.nana('build', 't1', '--wait');
  const tip = f.status().tip;
  writeFileSync(path.join(f.taskDir, 'triage'), 'a file where the triage directory goes\n');
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.equal(existsSync(triageFile(f, tip)), false, 'no triage record when the trial could not run');
  assert.equal(runsOf(f, 'build').length, 1, `a trial that could not run is not sent to the builder:\n${d.all}`);
  assert.ok(d.all.includes(path.join(f.taskDir, 'triage')), 'the stop gives the real error, naming the path');
  assert.doesNotMatch(d.all, /base-red|flaky/);
  assert.equal(baseTrials(s, f, record.baseRev).length, 0, 'the suite never ran at base');
});

test('21. jstack recover removes a leftover trial checkout and reports it', T, () => {
  const { f, record } = setup({ kind: 'exists', file: 'README.md' }, ['build-ok']);
  f.nana('build', 't1', '--wait');
  const stale = trialDir(f, f.status().tip);
  execFileSync('git', ['worktree', 'add', '-q', '--detach', stale, record.baseRev], { cwd: f.repo });
  writeFileSync(path.join(stale, 'junk.txt'), 'left by a killed triage\n');
  const r = f.nana('recover', 't1');
  assert.ok(r.all.includes(stale) && /leftover/i.test(r.all), `recover reports the leftover checkout it removed:\n${r.all}`);
  assert.equal(existsSync(stale), false);
  assert.deepEqual(worktrees(f).sort(), twoCheckouts(f), 'git lists only the main checkout and the task worktree');
});

test('control A (passes at base): a failing done check goes straight to repair with no triage and one suite run per tip', T, () => {
  const { f, s } = setup({ kind: 'seq', seq: ['pass'] }, ['build-ok', 'build-fix', 'review-land'], { done: 'grep -q fixed feature.txt' });
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(runsOf(f, 'build').length, 2);
  assert.deepEqual(triageFiles(f), [], 'no triage when the suite passes');
  assert.equal(s.log().length, 2, 'the suite ran once at each of the two tips, nothing extra');
  assert.deepEqual(worktrees(f).sort(), twoCheckouts(f), 'no checkout is left behind');
});

test('control B (passes at base): a done check and a suite command both red repair exactly as today, with no triage', T, () => {
  const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-fix', 'review-land'], { done: 'grep -q fixed feature.txt' });
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(runsOf(f, 'build').length, 2);
  assert.deepEqual(triageFiles(f), [], 'a red done check means the task is not done: no triage');
  assert.equal(s.log().length, 2, 'the suite ran once per tip');
});
