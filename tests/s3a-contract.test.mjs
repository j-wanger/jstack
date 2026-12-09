// Origin: S-3a
// Done check for jstack S-3a (slim-down, DESIGN.md section 3: "Delete machinery with no trigger").
// - Suite triage is deleted (automatic base trials, verdicts, triage states and records, the repeat guard).
//   A red suite check at a tip goes to ONE Lead stop through the existing Lead path; its stop output names
//   the failing tests, read from the complete, verified stored check log, with each result's command,
//   exit, log path and tail, and the fixed line FIXED below. drive never starts an automatic builder
//   repair for a red suite check. Kept: the laundering rule, the base gate, check pins, the automatic
//   repair of a failing done check, reviews (the review-checkout helper moves out of the triage module),
//   standing PARK/STOP holds and owner continuation.
// - BASE_MOVED land retries are deleted: a raced land stops with the cause and "drive again".
// - Budget/check-change replay is deleted: `jstack budget` appends its event first, then publishes
//   task.json atomically, under a fail-fast writer lock (write.lock) shared with check-change; readers
//   never write; a budget event that task.json does not carry stops every status-deriving read and build
//   admission naming task.json; a stale write.lock or a legacy budget.pending.json stops naming the file.
// Run from a jstack checkout root:  node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repo, fake pi). The Lead is a script written by this file (texts like
// tests/fake-claude.mjs, plus STOP, a kill switch and a late owner answer). Each suite command is
// `node <tmp>/suite.mjs` outside the worktree, configured by suite.json; it logs every run and prints
// XCTest-shaped output whose first failing test lies outside the 4000-character tail check records keep.
// Concurrency is bounded: 4 tests at a time in this file, at most 2 fixtures at a time inside a table.
// Every jstack call is its own process group; one still running after 150 s, or one that cannot be
// spawned, REJECTS with "infrastructure ..." (never a behavioural assertion message).
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const { fixture, NANA, until } = await import(pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href);
const T = { timeout: 400000 };
const DONE = 'test -f feature.txt';
const DONE_FIXED = 'grep -q fixed feature.txt';
const FIXED = "this failure may be pre-existing at base; if it is not this task's, stop with BLOCKED and the tail";
const NAMES = ['testB_Checkout', 'testZ_Relaunch'];
const ALT = ['testC_Cart', 'testY_Yank'];
const ACT = 'Snapshot accessibility hierarchy';
const MARKER = 'S3A-LEAD-MARKER';
const TASK = 'proj/t1';

// ---------- fixtures ----------

// cfg.kind: red (fails while feature.txt lacks "fixed"; passes at base, where feature.txt is absent),
// flakyOnce (fails on its first run only), pass, basered (always fails), shift (always fails; names
// alternate NAMES / ALT by run). cfg.form: objc `Test Case '-[C m]' failed` (default), swift
// `Test case 'C.m()' failed on '<device>'`, noname (eight FAILMARK lines, no test name). cfg.names: the
// two failing tests (objc/swift). A failing run exits 65 and prints: first name, ~10 KB of activity
// lines, second name, five "note: failure ..." lines, "** TEST FAILED **" (noname: FAILMARK-1..8 first).
function suite(cfg) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 's3a-suite-')));
  const cfgFile = path.join(dir, 'suite.json');
  writeFileSync(cfgFile, JSON.stringify(typeof cfg === 'string' ? { kind: cfg } : cfg));
  writeFileSync(path.join(dir, 'suite.mjs'), `import { appendFileSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
const dir = ${JSON.stringify(dir)};
const cfg = JSON.parse(readFileSync(path.join(dir, 'suite.json'), 'utf8'));
const countFile = path.join(dir, 'count');
const n = existsSync(countFile) ? Number(readFileSync(countFile, 'utf8')) : 0;
writeFileSync(countFile, String(n + 1));
const cwd = realpathSync(process.cwd());
const feature = existsSync('feature.txt') ? readFileSync('feature.txt', 'utf8') : null;
const k = cfg.kind;
const fail = k === 'basered' || k === 'shift' || (k === 'flakyOnce' && n === 0) || (k === 'red' && feature !== null && !feature.includes('fixed'));
const LINE = '    t =    12.34s     ${ACT} for app with pid 4242\\n';
const [a, b] = k === 'shift' ? (n % 2 ? ${JSON.stringify(ALT)} : ${JSON.stringify(NAMES)}) : (cfg.names ?? ${JSON.stringify(NAMES)});
const NOISE = [1, 2, 3, 4, 5].map((i) => 'note: failure diagnostics ' + i + ' attached\\n').join('');
const form = cfg.form ?? 'objc';
const line = (t) => form === 'swift' ? "Test case 'AppTests." + t + "()' failed on 'iPhone 16 Pro' (1.000 seconds).\\n" : "Test Case '-[AppUITests " + t + "]' failed (1.000 seconds).\\n";
let out = "Test Suite 'AppUITests' started\\n";
if (fail && form === 'noname') out += [1, 2, 3, 4, 5, 6, 7, 8].map((i) => 'FAILMARK-' + i + ': setup step failed\\n').join('') + LINE.repeat(130) + '** TEST FAILED **\\n';
else if (fail) out += line(a) + LINE.repeat(130) + line(b) + NOISE + '** TEST FAILED **\\n';
else out += "Test Case '-[AppUITests testB_Checkout]' passed (1.000 seconds).\\n** TEST SUCCEEDED **\\n";
appendFileSync(path.join(dir, 'log.jsonl'), JSON.stringify({ n, cwd, task: process.env.JSTACK_TASK ?? null, trial: cwd.includes(path.sep + 'triage' + path.sep), code: fail ? 65 : 0 }) + '\\n');
process.stdout.write(out);
process.exitCode = fail ? 65 : 0;
`);
  const logFile = path.join(dir, 'log.jsonl');
  return {
    dir, command: `node ${path.join(dir, 'suite.mjs')}`,
    set: (next) => writeFileSync(cfgFile, JSON.stringify(next)),
    log: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

// Fake Lead (JSTACK_CLAUDE): consumes `modes` in order. build / review / park / stop print a decision
// (build's body carries MARKER); kill SIGKILLs the drive whose pid run() wrote, before any decision;
// answer-build records an owner answer with the real `jstack answer` while the call runs, then says BUILD.
function installLead(f, modes) {
  const file = path.join(f.root, 'lead.mjs');
  writeFileSync(file, `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const st = ${JSON.stringify(f.state)};
const cf = st + '/s3a-lead-counter';
const n = existsSync(cf) ? Number(readFileSync(cf, 'utf8')) : 0;
writeFileSync(cf, String(n + 1));
const modes = ${JSON.stringify(modes)};
const mode = modes[n] ?? modes.at(-1);
appendFileSync(st + '/s3a-lead-calls.jsonl', JSON.stringify({ n, mode }) + '\\n');
if (mode === 'kill') { process.kill(Number(readFileSync(st + '/drive.pid', 'utf8')), 'SIGKILL'); process.exit(1); }
if (mode === 'answer-build') {
  const r = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(NANA)}, 'answer', ${JSON.stringify(TASK)}, 'OWNER-LATE-ANSWER: keep the change inside feature.txt'], { env: { ...process.env, JSTACK_RECORDS: ${JSON.stringify(f.env.JSTACK_RECORDS)}, JSTACK_WORKTREES: ${JSON.stringify(f.env.JSTACK_WORKTREES)} }, encoding: 'utf8' });
  if (r.status !== 0) { console.log('answer failed: ' + r.stderr); process.exit(1); }
}
console.log({
  build: 'FIX: ${MARKER} make the failing suite test pass without touching unrelated tests (feature.txt:1).\\nBasis: brief acceptance.\\nDECISION: BUILD',
  'answer-build': 'FIX: ${MARKER} make the failing suite test pass (feature.txt:1).\\nBasis: brief acceptance.\\nDECISION: BUILD',
  review: 'DISPUTE MUST 1: the input it needs cannot occur in this project.\\nBasis: brief scope.\\nDECISION: REVIEW',
  park: 'Question for the owner: may the change delete files outside the worktree?\\nPick: no.\\nBasis: level A (delete outside the worktree).\\nDECISION: PARK',
  stop: 'The suite keeps failing at this task; the owner must decide.\\nBasis: level A.\\nDECISION: STOP',
}[mode]);
`);
  chmodSync(file, 0o755);
  f.env.JSTACK_CLAUDE = file;
}

function setup(cfg, modes, { lead = ['park'], done = DONE, extra = [], suites = null } = {}) {
  const s = suite(cfg);
  const all = suites ? [s, ...suites] : [s];
  const f = fixture(modes, { checks: all.map((x) => x.command), extra: ['--done', done, ...extra] });
  installLead(f, lead);
  return { f, s, all };
}

// Async jstack call. Each call is its own process group. Infrastructure failures (spawn error, 150 s
// timeout) reject with a message starting "infrastructure", never a behavioural assertion.
const live = new Set();
after(() => { for (const pid of live) { try { process.kill(-pid, 'SIGKILL'); } catch {} } });
function spawnNode(f, nodeArgs, args) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(process.execPath, [...nodeArgs, NANA, ...args], { env: f.env, detached: true }); }
    catch (error) { reject(new Error(`infrastructure: could not spawn jstack ${args.join(' ')}: ${error.message}`)); return; }
    let out = '', err = '', timedOut = false, settled = false;
    p.on('error', (error) => { if (settled) return; settled = true; clearTimeout(timer); live.delete(p.pid); reject(new Error(`infrastructure: jstack ${args.join(' ')} failed to spawn: ${error.message}`)); });
    if (p.pid) { live.add(p.pid); if (args[0] === 'drive') writeFileSync(path.join(f.state, 'drive.pid'), String(p.pid)); }
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-p.pid, 'SIGKILL'); } catch {} }, 150000);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code, signal) => {
      if (settled) return; settled = true;
      clearTimeout(timer); live.delete(p.pid);
      if (timedOut) return reject(new Error(`infrastructure timeout: jstack ${args.join(' ')} did not exit within 150 s and was killed\n${out.slice(-2000)}${err.slice(-2000)}`));
      resolve({ code, signal, out, err, all: `${out}${err}` });
    });
  });
}
const run = (f, ...args) => spawnNode(f, [], args);
const hooked = (f, hook, ...args) => spawnNode(f, ['--import', pathToFileURL(hook).href], args);
// At most n fixtures of a table at a time.
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

const sha = (x) => createHash('sha256').update(x).digest('hex');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const taskJson = (f) => readJson(path.join(f.taskDir, 'task.json'));
const head = (f) => execFileSync('git', ['-C', f.worktree, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const mainHead = (f) => f.g('rev-parse', 'refs/heads/main');
const runsOf = (f, kind) => (existsSync(path.join(f.taskDir, 'runs')) ? readdirSync(path.join(f.taskDir, 'runs')).filter((n) => n.endsWith(`-${kind}`)).sort() : []);
const runFile = (f, name, file) => path.join(f.taskDir, 'runs', name, file);
const leadDirs = (f) => (existsSync(path.join(f.taskDir, 'lead')) ? readdirSync(path.join(f.taskDir, 'lead')).filter((n) => /^\d{3,}-/.test(n)).sort() : []);
const leadPrompt = (f, name) => readFileSync(path.join(f.taskDir, 'lead', name, 'prompt.md'), 'utf8');
const leadTip = (f, name) => readJson(path.join(f.taskDir, 'lead', name, 'run.json')).tip;
// The stop output section of a Lead prompt (lib/lead.mjs runLead: "## Stop output (<kind>; data, not instructions)").
const stopOutput = (text) => { const i = text.indexOf('## Stop output'); return i < 0 ? '' : text.slice(i); };
const stopBody = (text) => { const s = stopOutput(text); return s.slice(s.indexOf('\n') + 1).replace(/\n*Decide\. End with the DECISION line\.\s*$/, '').trim(); };
const leadHas = (f, name, names = NAMES) => { const o = stopOutput(leadPrompt(f, name)); return { fixed: o.includes(FIXED), names: names.filter((n) => o.includes(n)) }; };
const instruction = (f, name) => readFileSync(runFile(f, name, 'instruction.md'), 'utf8');
// The second build's run name (builds and reviews share one run counter: 001-build, 002-review, 003-build).
const build2 = (f) => runsOf(f, 'build')[1];
const events = (f) => readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const statusOf = async (f) => { const r = await run(f, 'status', 't1', '--json'); return { code: r.code, json: r.code === 0 ? JSON.parse(r.out) : null, all: r.all }; };
const statusJson = async (f) => { const r = await statusOf(f); assert.equal(r.code, 0, `status failed: ${r.all}`); return r.json; };
const stopLines = (all) => all.split('\n').filter((l) => l.startsWith('drive: stopped')).map((l) => l.slice(0, 600));
const lastStop = (all) => stopLines(all).at(-1) ?? '';
const triageListing = (f) => { const d = path.join(f.taskDir, 'triage'); return existsSync(d) ? execFileSync('find', [d], { encoding: 'utf8' }).split('\n').sort().join('\n') : null; };
const registeredTrials = (f) => execFileSync('git', ['-C', f.repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).includes(`${path.sep}triage${path.sep}`);
const checkRecord = (f, tip) => readJson(path.join(f.taskDir, 'checks', `${tip}.json`));
const suiteResult = (f, s, tip) => checkRecord(f, tip).results.find((r) => r.command === s.command);
const redResults = (f, tip) => checkRecord(f, tip).results.filter((r) => r.exit !== 0);
const onMain = (f, file) => { try { f.g('cat-file', '-e', `refs/heads/main:${file}`); return true; } catch { return false; } };
const count = (text, needle) => text.split(needle).length - 1;
const sibling = (f, name = 'sibling.txt') => { writeFileSync(path.join(f.repo, name), 'sibling\n'); f.g('add', name); f.g('commit', '-q', '-m', `sibling ${name}`); };

// Every field the contract requires for each red suite result, in a stop output or a BUILD instruction:
// the command, its exit (65), its stored log path, the end of its stored tail; and no more activity
// lines than the tails hold (the complete log is parsed for names, never pasted).
function fieldProblems(text, results) {
  const p = [];
  for (const r of results) {
    if (!text.includes(r.command)) p.push(`command ${r.command}`);
    if (!text.includes(r.log)) p.push(`log path ${r.log}`);
    if (!text.includes(r.tail.trim().slice(-200))) p.push(`tail of ${r.command}`);
  }
  if (!/exit(?:ed)?(?:\s+(?:code|status))?[\s:=]*65\b/i.test(text)) p.push('exit 65');
  const max = results.reduce((n, r) => n + count(r.tail, ACT), 0);
  if (count(text, ACT) > max) p.push(`${count(text, ACT)} activity lines, more than the ${max} in the tails (the complete log was pasted, not parsed)`);
  return p;
}

// Records exactly as jstack 0eea3ad's suite triage leaves them (lib/suite-triage.mjs:128-134). The
// verdict record lists a test name, testQ_FromTriageRecord, that no log holds: it shows only if the old
// record is read.
function injectTriage(f, s, tip, verdict) {
  const record = taskJson(f);
  const base = record.baseRev;
  const baseHead = mainHead(f);
  const tipLog = suiteResult(f, s, tip)?.log ?? null;
  const eventsFile = path.join(f.taskDir, 'events.jsonl');
  if (verdict === 'inconclusive') {
    const e = { at: new Date().toISOString(), kind: 'suite-triage-inconclusive', revision: tip, taskBase: base, baseHead, checkGeneration: null, command: s.command, where: `base ${base.slice(0, 12)} in ${path.join(f.taskDir, 'triage', tip)}`, reason: `triage inconclusive: \`${s.command}\` failed at base ${base.slice(0, 12)} on other tests or before any test ran; tip failed: AppUITests.testB_Checkout, AppUITests.testZ_Relaunch; base failed: none; base exit 65` };
    writeFileSync(eventsFile, `${readFileSync(eventsFile, 'utf8')}${JSON.stringify(e)}\n`);
    return;
  }
  const result = {
    schema: 1, revision: tip, taskBase: base, baseHead, checkGeneration: null, checksHash: sha(JSON.stringify(record.checks)),
    results: [{ command: s.command, role: 'suite', tipExit: 65, baseExit: verdict === 'base-red' ? 65 : 0, rerunExit: verdict === 'base-red' ? null : verdict === 'flaky' ? 0 : 65,
      baseTail: verdict === 'base-red' ? "Test Case '-[AppUITests testZ_Relaunch]' failed (1.000 seconds).\n** TEST FAILED **\n" : '** TEST SUCCEEDED **\n',
      rerunTail: verdict === 'base-red' ? null : verdict === 'flaky' ? '** TEST SUCCEEDED **\n' : '** TEST FAILED **\n',
      logs: [tipLog].filter(Boolean), trialPath: path.join(f.taskDir, 'triage', tip), testsNotCompared: false, failingTests: [...NAMES, 'testQ_FromTriageRecord'], verdict }],
    ranAt: new Date().toISOString(),
  };
  const checks = path.join(f.taskDir, 'checks');
  writeFileSync(path.join(checks, `${tip}.${randomUUID()}.triage.record.json`), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(path.join(checks, `${tip}.triage.json`), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(eventsFile, `${readFileSync(eventsFile, 'utf8')}${JSON.stringify({ at: new Date().toISOString(), kind: 'suite-triage', revision: tip, verdicts: [verdict] })}\n`);
}

// Obsolete 0eea3ad artifacts that are not valid JSON, and a leftover triage directory: never read.
function injectMalformed(f, tip) {
  const checks = path.join(f.taskDir, 'checks');
  writeFileSync(path.join(checks, `${tip}.triage.json`), '{"schema":1,"resul');
  writeFileSync(path.join(checks, `${tip}.${randomUUID()}.triage.record.json`), '{not json');
  mkdirSync(path.join(f.taskDir, 'triage', tip), { recursive: true });
  writeFileSync(path.join(f.taskDir, 'triage', tip, 'leftover.txt'), 'a 0eea3ad trial leftover\n');
}
const obsoleteBytes = (f) => readdirSync(path.join(f.taskDir, 'checks')).filter((n) => n.includes('.triage.')).sort().map((n) => [n, sha(readFileSync(path.join(f.taskDir, 'checks', n)))]);

// A built task with a red suite check record at its tip, then what a 0eea3ad drive would have left for
// `row`: flaky, base-red (verdict records), inconclusive (event), laundering (red then green check at the
// same tip), malformed (unparsable obsolete files + triage dir), repeat (a checks repair from a `task`
// verdict, then the same command red again with a `task` verdict).
async function oldRecords(row) {
  const { f, s } = setup(row === 'laundering' ? 'flakyOnce' : 'red', ['build-ok', 'build-ok'], { lead: ['park'] });
  const b = await run(f, 'build', 't1', '--wait');
  assert.equal(b.code, 0, `stage ${row}: build 1: ${b.all}`);
  let tip = head(f);
  assert.equal((await run(f, 'check', 't1')).code, 1, `stage ${row}: the tip's suite check is red`);
  if (row === 'laundering') assert.equal((await run(f, 'check', 't1')).code, 0, `stage ${row}: the re-check at the same tip is green`);
  else if (row === 'malformed') injectMalformed(f, tip);
  else if (row === 'repeat') {
    injectTriage(f, s, tip, 'task');
    const b2 = await run(f, 'build', 't1', '--wait');
    assert.equal(b2.code, 0, `stage ${row}: the checks repair: ${b2.all}`);
    assert.equal(readJson(runFile(f, build2(f), 'run.json')).repair?.kind, 'checks', `stage ${row}: build 2 is a checks repair`);
    tip = head(f);
    assert.equal((await run(f, 'check', 't1')).code, 1, `stage ${row}: still red after the repair`);
    injectTriage(f, s, tip, 'task');
  } else injectTriage(f, s, tip, row);
  return { f, s, tip };
}

const SWEEP = ['flaky', 'base-red', 'inconclusive', 'laundering', 'malformed'];

// ---------- test-only preloads (node --import) ----------

// SIGKILL right after the first budget transition: any write that leaves task.json with a budget other
// than the one it had, or events.jsonl with one more `budget` event. Unrelated appends do not trigger it.
function killAtBudgetTransition(f) {
  const file = path.join(f.root, 'kill-at-budget-transition.mjs');
  writeFileSync(file, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const T = ${JSON.stringify(path.join(f.taskDir, 'task.json'))}, E = ${JSON.stringify(path.join(f.taskDir, 'events.jsonl'))};
const read = fs.readFileSync;
const canon = (v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
const budgetOf = () => JSON.stringify(canon(JSON.parse(read(T, 'utf8')).budget));
const budgetEvents = () => read(E, 'utf8').split('\\n').filter((l) => { try { return JSON.parse(l).kind === 'budget'; } catch { return false; } }).length;
const b0 = budgetOf(), n0 = budgetEvents();
const changed = () => { try { return budgetOf() !== b0 || budgetEvents() > n0; } catch { return true; } };
for (const name of ['renameSync', 'appendFileSync', 'writeFileSync', 'copyFileSync', 'writeSync', 'closeSync', 'linkSync', 'truncateSync', 'ftruncateSync']) {
  const orig = fs[name];
  fs[name] = function (...a) { const r = orig.apply(this, a); if (changed()) process.kill(process.pid, 'SIGKILL'); return r; };
}
syncBuiltinESMExports();
`);
  return file;
}

// Pause the process just BEFORE its first write that would touch task.json or events.jsonl, until the
// test creates <root>/go; <root>/paused says it is waiting.
function pauseBeforeFirstWrite(f) {
  const file = path.join(f.root, 'pause-before-write.mjs');
  writeFileSync(file, `import fs from 'node:fs';
import * as path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const T = ${JSON.stringify(path.join(f.taskDir, 'task.json'))}, E = ${JSON.stringify(path.join(f.taskDir, 'events.jsonl'))};
const root = ${JSON.stringify(f.root)};
const w = fs.writeFileSync;
let paused = false;
const hit = (p) => typeof p === 'string' && [T, E].includes(path.resolve(p));
const pause = () => { if (paused) return; paused = true; w(root + '/paused', String(process.pid)); const end = Date.now() + 120000; while (!fs.existsSync(root + '/go') && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); };
const ra = fs.renameSync; fs.renameSync = function (a, b) { if (hit(b)) pause(); return ra.call(this, a, b); };
const ap = fs.appendFileSync; fs.appendFileSync = function (p, ...a) { if (hit(p)) pause(); return ap.call(this, p, ...a); };
fs.writeFileSync = function (p, ...a) { if (hit(p)) pause(); return w.call(this, p, ...a); };
syncBuiltinESMExports();
`);
  return file;
}

// Observe how task.json is published: direct writes (open for writing, writeFileSync, append, truncate,
// copy onto it) are logged as violations; each rename onto it is checked before (old file complete) and
// after (new file complete); every other write checks that task.json is complete JSON at that moment.
function observeTaskWrites(f) {
  const file = path.join(f.root, 'observe-task-writes.mjs');
  const logFile = path.join(f.root, 'task-writes.jsonl');
  writeFileSync(file, `import fs from 'node:fs';
import * as path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
const T = ${JSON.stringify(path.join(f.taskDir, 'task.json'))};
const LOG = ${JSON.stringify(logFile)};
const ap = fs.appendFileSync, read = fs.readFileSync;
const log = (x) => ap(LOG, JSON.stringify(x) + '\\n');
const isT = (p) => (typeof p === 'string' || p instanceof URL) && path.resolve(String(p instanceof URL ? p.pathname : p)) === T;
const complete = () => { try { JSON.parse(read(T, 'utf8')); return true; } catch { return false; } };
const wrap = (name, test) => { const orig = fs[name]; fs[name] = function (...a) { if (test(a)) log({ direct: name }); else if (!complete()) log({ torn: name }); return orig.apply(this, a); }; };
wrap('writeFileSync', (a) => isT(a[0]));
wrap('appendFileSync', (a) => isT(a[0]));
wrap('truncateSync', (a) => isT(a[0]));
wrap('copyFileSync', (a) => isT(a[1]));
wrap('createWriteStream', (a) => isT(a[0]));
wrap('openSync', (a) => isT(a[0]) && a[1] !== undefined && a[1] !== 'r' && a[1] !== 0);
const rn = fs.renameSync;
fs.renameSync = function (a, b) {
  if (!isT(b)) return rn.call(this, a, b);
  const before = complete();
  const r = rn.call(this, a, b);
  log({ rename: true, before, after: complete() });
  return r;
};
syncBuiltinESMExports();
`);
  return { file, log: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) };
}

// Count successful land-lock acquisitions (the exclusive link onto <project>/.land.lock in lib/integrate.mjs).
function countLandLocks(f) {
  const file = path.join(f.root, 'count-land-locks.mjs');
  const counter = path.join(f.root, 'land-locks');
  writeFileSync(file, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const ln = fs.linkSync, ap = fs.appendFileSync;
fs.linkSync = function (a, b) { const r = ln.call(this, a, b); if (String(b).endsWith('.land.lock')) ap(${JSON.stringify(counter)}, '1\\n'); return r; };
syncBuiltinESMExports();
`);
  return { file, count: () => (existsSync(counter) ? readFileSync(counter, 'utf8').trim().split('\n').filter(Boolean).length : 0) };
}

describe('S-3a', { concurrency: 4 }, () => {
  // ---------- cases that fail at 0eea3ad ----------

  test('1. deleted states are unreachable: records 0eea3ad left (flaky, base-red, inconclusive, laundered, malformed obsolete files) derive the ordinary changes-requested state (table)', T, async () => {
    const fx = await pool(SWEEP, 2, (row) => oldRecords(row));
    const obsolete = fx.map(({ f }) => ({ files: obsoleteBytes(f), triage: triageListing(f) }));
    const st = await pool(fx, 2, ({ f }) => statusOf(f));
    assert.deepEqual(SWEEP.map((row, i) => [row, st[i].code === 0 ? st[i].json.state : `exit ${st[i].code}`]), SWEEP.map((row) => [row, 'changes-requested']),
      `a red suite check record at the tip is an ordinary failing check: changes-requested, never suite-blocked, triage-inconclusive or a read error on an obsolete file:\n${SWEEP.map((r, i) => `${r}: ${st[i].code === 0 ? st[i].json.next : st[i].all.slice(0, 300)}`).join('\n')}`);
    for (const [i, row] of SWEEP.entries()) {
      const { f, s } = fx[i];
      const j = st[i].json;
      assert.doesNotMatch(j.next, /triage|suite-blocked/i, `${row}: status next names no triage: ${j.next}`);
      assert.equal(j.acceptance.accepted, false, `${row}: a tip with a red suite record is never accepted`);
      const problems = JSON.stringify(j.acceptance.problems);
      assert.doesNotMatch(problems, /suite-blocked|triage/i, `${row}: acceptance problems name no triage state: ${problems}`);
      assert.ok(problems.includes(s.command) && /checks\/[0-9a-f]{40}\.[^"]*json/.test(problems), `${row}: acceptance lists the red record (file and command): ${problems}`);
      assert.deepEqual({ files: obsoleteBytes(f), triage: triageListing(f) }, obsolete[i], `${row}: obsolete files and directories are left as they were`);
    }
  });

  test('2. drive over those records (plus a repeated task verdict): one Lead call whose stop output names both failing tests from the complete log and carries the fixed line; obsolete records unread; no trial, no build, no re-run (table)', T, async () => {
    const rows = [...SWEEP, 'repeat'];
    const fx = await pool(rows, 2, (row) => oldRecords(row));
    const before = fx.map(({ f, s }) => ({ builds: runsOf(f, 'build').length, suiteRuns: s.log().length, obsolete: obsoleteBytes(f), triage: triageListing(f) }));
    const drives = await pool(fx, 2, ({ f }) => run(f, 'drive', 't1'));
    const seen = fx.map(({ f }) => { const d = leadDirs(f); return { leads: d.length, fixed: d.length ? leadHas(f, d[0]).fixed : false }; });
    assert.deepEqual(seen, rows.map(() => ({ leads: 1, fixed: true })), `every row stops at one Lead call carrying the fixed line:\n${rows.map((r, i) => `${r}: ${JSON.stringify(leadDirs(fx[i].f))} ${stopLines(drives[i].all).join(' | ') || drives[i].all.slice(-300)}`).join('\n')}`);
    for (const [i, row] of rows.entries()) {
      const { f, s, tip } = fx[i];
      const lead = leadDirs(f)[0];
      const out = stopOutput(leadPrompt(f, lead));
      assert.deepEqual(leadHas(f, lead).names, NAMES, `${row}: the stop output names both failing tests, including testB_Checkout, which only the complete stored log holds`);
      assert.ok(!out.includes('testQ_FromTriageRecord'), `${row}: nothing is read from an obsolete triage record`);
      assert.equal(leadTip(f, lead), tip, `${row}: the Lead is called at the red tip`);
      assert.equal(runsOf(f, 'build').length, before[i].builds, `${row}: no build was started (no automatic repair)`);
      assert.equal(s.log().length, before[i].suiteRuns, `${row}: the suite was not run again (no base trial, no tip re-run, no re-check): ${JSON.stringify(s.log())}`);
      assert.deepEqual({ obsolete: obsoleteBytes(f), triage: triageListing(f), registered: registeredTrials(f) }, { obsolete: before[i].obsolete, triage: before[i].triage, registered: false }, `${row}: no trial checkout; obsolete files untouched`);
      assert.equal(drives[i].code, 1, `${row}: drive exits 1 at the Lead's PARK`);
      assert.match(drives[i].all, /Lead decided PARK/, `${row}: the stop is the Lead's PARK`);
    }
  });

  test('3. a red suite at a fresh tip: one Lead stop with names, fields and the fixed line; the PARK holds on re-drive and against a manual build; --message overrides', T, async () => {
    const { f, s } = setup('red', ['build-ok', 'build-fix', 'review-land'], { lead: ['park'] });
    const d = await run(f, 'drive', 't1');
    const dirs = leadDirs(f);
    assert.deepEqual({ leads: dirs.length, builds: runsOf(f, 'build').length, fixed: dirs.length ? leadHas(f, dirs[0]).fixed : false },
      { leads: 1, builds: 1, fixed: true }, `a red suite check goes to one Lead stop with the fixed line, never to an automatic repair build: ${JSON.stringify(dirs)}\n${stopLines(d.all).join('\n')}`);
    const tip = head(f);
    const r = suiteResult(f, s, tip);
    assert.ok(!r.tail.includes('testB_Checkout') && r.tail.includes('testZ_Relaunch'), 'stage: testB_Checkout is outside the stored tail');
    const out = stopOutput(leadPrompt(f, dirs[0]));
    assert.deepEqual(leadHas(f, dirs[0]).names, NAMES, 'the stop output names both failing tests from the complete stored log');
    assert.deepEqual(fieldProblems(out, [r]), [], 'the stop output carries the command, exit, log path and tail of the red result');
    assert.equal(leadTip(f, dirs[0]), tip);
    assert.deepEqual(s.log().map((e) => e.cwd === realpathSync(f.worktree)), [true], 'the suite ran once, at the tip, for the check; no base trial or tip re-run');
    assert.equal(triageListing(f) === null && !registeredTrials(f), true, 'no trial checkout');
    assert.equal(d.code, 1);
    // Re-drive: the standing PARK holds; nothing runs.
    const d2 = await run(f, 'drive', 't1');
    assert.equal(d2.code, 1, d2.all);
    assert.deepEqual(leadDirs(f), dirs, `the PARK holds: no new Lead call: ${stopLines(d2.all).join(' | ')}`);
    assert.equal(runsOf(f, 'build').length, 1, 'no build on re-drive');
    assert.equal(s.log().length, 1, 'no suite run on re-drive');
    assert.match(d2.all, /jstack answer/, 'the re-drive says how to answer the parked call');
    assert.match((await statusJson(f)).next, /jstack answer/, 'status says to answer the parked call');
    // A manual build is refused while the call stands; --message is the owner's explicit override.
    const mb = await run(f, 'build', 't1');
    assert.notEqual(mb.code, 0, `a manual build without --message is refused at a standing PARK: ${mb.all}`);
    assert.equal(runsOf(f, 'build').length, 1);
    const ob = await run(f, 'build', 't1', '--message', 'owner 2026-12-09: try the checkout fix', '--wait');
    assert.equal(ob.code, 0, `--message overrides the hold: ${ob.all}`);
    assert.equal(runsOf(f, 'build').length, 2);
    assert.match(instruction(f, build2(f)), /owner 2026-12-09: try the checkout fix/);
  });

  test('4. a Lead BUILD at the red-suite stop: the instruction is the Lead body followed by the stop output verbatim; a still-red repair goes to a second Lead stop, not a repair loop (table)', T, async () => {
    const names = ['fixes', 'still-red'];
    const rows = {
      fixes: setup('red', ['build-ok', 'build-fix', 'review-land'], { lead: ['build'] }),
      'still-red': setup('red', ['build-ok', 'build-ok', 'build-ok'], { lead: ['build', 'park'] }),
    };
    const drives = await pool(names, 2, (n) => run(rows[n].f, 'drive', 't1'));
    const seen = names.map((n) => { const { f } = rows[n]; const d = leadDirs(f); return { leads: Math.min(d.length, 1), fixed: d.length ? leadHas(f, d[0]).fixed : false }; });
    assert.deepEqual(seen, names.map(() => ({ leads: 1, fixed: true })), `the first Lead call is the red-suite stop with the fixed line: ${names.map((n, i) => `${n}: ${JSON.stringify(leadDirs(rows[n].f))} ${stopLines(drives[i].all).join(' | ')}`).join('\n')}`);
    for (const [i, n] of names.entries()) {
      const { f } = rows[n];
      assert.ok(runsOf(f, 'build').length >= 2, `${n}: the Lead's BUILD started build 2: ${drives[i].all.slice(-1500)}`);
      const ins = instruction(f, build2(f));
      const body = stopBody(leadPrompt(f, leadDirs(f)[0]));
      assert.ok(body.length > 0 && ins.includes(body), `${n}: build 2's instruction carries the Lead 1 stop output verbatim:\n--- stop output\n${body.slice(0, 1500)}\n--- instruction\n${ins.slice(0, 3000)}`);
      assert.ok(ins.includes(MARKER) && ins.indexOf(MARKER) < ins.indexOf(FIXED), `${n}: the Lead's own instruction comes first, then the stop output`);
      for (const t of NAMES) assert.ok(ins.includes(t), `${n}: build 2's instruction names ${t}`);
      assert.equal(readJson(runFile(f, build2(f), 'run.json')).lead, true, `${n}: build 2 was ordered by the Lead`);
    }
    const ok = rows.fixes;
    assert.equal(drives[0].code, 0, `fixes: the repair passes, is reviewed and lands: ${drives[0].all.slice(-1500)}`);
    assert.equal((await statusJson(ok.f)).state, 'integrated');
    assert.deepEqual([leadDirs(ok.f).length, runsOf(ok.f, 'build').length, runsOf(ok.f, 'review').length], [1, 2, 1], 'fixes: one Lead call, two builds, one review');
    const red = rows['still-red'];
    const dirs = leadDirs(red.f);
    assert.equal(dirs.length, 2, `still-red: the repair's red tip is a second Lead stop: ${JSON.stringify(dirs)}`);
    assert.equal(leadTip(red.f, dirs[1]), head(red.f), 'still-red: the second Lead is at the repair tip');
    assert.ok(leadHas(red.f, dirs[1]).fixed, 'still-red: the second stop carries the fixed line too');
    assert.equal(runsOf(red.f, 'build').length, 2, 'still-red: exactly the two builds (no automatic third)');
    assert.equal(drives[1].code, 1);
  });

  test('5. a Lead REVIEW at the red-suite stop is refused: no review, build or re-run; the refusal does not stand, so the next drive makes one fresh Lead call', T, async () => {
    const { f, s } = setup('red', ['build-ok', 'build-ok', 'review-land'], { lead: ['review', 'review'] });
    const d = await run(f, 'drive', 't1');
    const dirs = leadDirs(f);
    assert.deepEqual({ leads: dirs.length, fixed: dirs.length ? leadHas(f, dirs[0]).fixed : false, builds: runsOf(f, 'build').length, reviews: runsOf(f, 'review').length },
      { leads: 1, fixed: true, builds: 1, reviews: 0 }, `REVIEW at the red-suite stop starts nothing: ${JSON.stringify(dirs)} ${stopLines(d.all).join(' | ')}`);
    assert.equal(s.log().length, 1, 'the suite ran once (the check)');
    assert.equal(d.code, 1);
    assert.equal(stopLines(d.all).length, 1, `drive prints one stop line: ${d.all.slice(-800)}`);
    const d2 = await run(f, 'drive', 't1');
    assert.equal(d2.code, 1, d2.all);
    assert.equal(leadDirs(f).length, 2, `the re-drive makes exactly one fresh Lead call (no loop): ${JSON.stringify(leadDirs(f))}`);
    assert.ok(leadHas(f, leadDirs(f)[1]).fixed, 'the fresh call is the red-suite stop');
    assert.deepEqual([runsOf(f, 'build').length, runsOf(f, 'review').length, s.log().length], [1, 0, 1]);
  });

  test('6. a done check and a suite check both red: the Lead stop, not an automatic repair aimed at the suite', T, async () => {
    const { f, s } = setup('red', ['build-ok', 'build-fix', 'review-land'], { lead: ['park'], done: DONE_FIXED });
    const d = await run(f, 'drive', 't1');
    const dirs = leadDirs(f);
    assert.deepEqual({ leads: dirs.length, fixed: dirs.length ? leadHas(f, dirs[0]).fixed : false, builds: runsOf(f, 'build').length },
      { leads: 1, fixed: true, builds: 1 }, `a red suite check stops for the Lead even when a done check also fails: ${JSON.stringify(dirs)} ${stopLines(d.all).join(' | ')}`);
    assert.deepEqual(leadHas(f, dirs[0]).names, NAMES);
    assert.equal(s.log().length, 1);
    assert.equal(d.code, 1);
  });

  test('7. the Lead-REVIEW branch: builder PARTIAL, Lead REVIEW, the checks show a red suite: the red-suite Lead stop, no repair; the builder-stopped stop has no fixed line; a re-drive holds the PARK', T, async () => {
    const { f, s } = setup('red', ['build-partial', 'build-partial', 'build-partial'], { lead: ['review', 'park', 'park'] });
    const d = await run(f, 'drive', 't1');
    const dirs = leadDirs(f);
    assert.deepEqual({ builds: runsOf(f, 'build').length, leads: dirs.length, second: dirs[1] ? leadHas(f, dirs[1]).fixed : false },
      { builds: 1, leads: 2, second: true }, `after the builder-stopped REVIEW, the red suite is the Lead stop with the fixed line, not a repair: ${JSON.stringify(dirs)} ${stopLines(d.all).join(' | ')}`);
    assert.match(dirs[0], /^001-builder-stopped$/, 'stage: the first Lead call is the builder-stopped stop');
    assert.equal(leadHas(f, dirs[0]).fixed, false, 'the builder-stopped stop carries no red-suite line (no checks had run)');
    assert.deepEqual(leadHas(f, dirs[1]).names, NAMES);
    assert.equal(leadTip(f, dirs[1]), head(f));
    assert.equal(s.log().length, 1, 'one suite run (the checks the REVIEW asked for)');
    assert.equal(d.code, 1);
    const d2 = await run(f, 'drive', 't1');
    assert.equal(d2.code, 1);
    assert.deepEqual(leadDirs(f), dirs, `the PARK at the red-suite stop holds on re-drive (derived from the records, not a fresh builder-stopped call): ${stopLines(d2.all).join(' | ')}`);
    assert.equal(runsOf(f, 'build').length, 1);
    assert.equal(s.log().length, 1);
  });

  test('8. a raced land stops with the cause and "drive again": one land attempt, nothing landed, no race event; the next drive merges and lands (table: fast-forward, compare-and-swap)', T, async () => {
    const rows = ['ff', 'cas'];
    const fx = await pool(rows, 2, async (mode) => {
      const f = fixture(['build-ok', 'review-land']);
      assert.equal((await run(f, 'build', 't1', '--wait')).code, 0);
      assert.equal((await run(f, 'check', 't1')).code, 0);
      assert.equal((await run(f, 'review', 't1', '--wait')).code, 0);
      assert.equal((await statusJson(f)).state, 'accepted', `stage ${mode}: accepted`);
      if (mode === 'cas') f.g('checkout', '-q', '-b', 'owner-work');
      return { f, sh: raceShim(f, mode), locks: countLandLocks(f) };
    });
    const drives = await pool(fx, 2, ({ f, locks }) => hooked(f, locks.file, 'drive', 't1'));
    assert.deepEqual(drives.map((d) => d.code), [1, 1], `a lost land race ends the drive (exit 1), not a re-merge in the same drive:\n${drives.map((d) => stopLines(d.all).join(' | ') || d.all.slice(-600)).join('\n')}`);
    for (const [i, mode] of rows.entries()) {
      const { f, sh, locks } = fx[i];
      const winner = f.g('log', '--format=%H', '-n', '1', 'main', '--', 'race-1.txt');
      assert.equal(sh.races(), 1, `stage ${mode}: the rival commit landed once`);
      assert.equal(locks.count(), 1, `${mode}: exactly one land attempt (land-lock acquisition) in the drive`);
      const stop = lastStop(drives[i].all);
      assert.ok(stop.includes(winner.slice(0, 12)), `${mode}: the stop line names the head that won (${winner}): ${stop}`);
      assert.match(stop, /\bmain\b/, `${mode}: the stop line names the base branch: ${stop}`);
      assert.match(stop, /nothing landed/i, `${mode}: the stop line says nothing landed: ${stop}`);
      assert.match(stop, /drive again/i, `${mode}: the stop line gives the continuation: ${stop}`);
      assert.ok(onMain(f, 'race-1.txt') && !onMain(f, 'feature.txt'), `${mode}: the winner is kept and the task did not land`);
      assert.equal(events(f).some((e) => /race/.test(e.kind)), false, `${mode}: no land-race event`);
      assert.equal(existsSync(path.join(f.root, 'records', 'proj', '.land.lock')), false, `${mode}: no land lock left`);
      const d2 = await hooked(f, locks.file, 'drive', 't1');
      assert.equal(d2.code, 0, `${mode}: the next drive merges the moved base and lands: ${d2.all.slice(-1500)}`);
      assert.ok(onMain(f, 'race-1.txt') && onMain(f, 'feature.txt'), `${mode}: both reach main`);
      assert.equal(locks.count(), 2, `${mode}: one land attempt in the second drive`);
    }
  });

  test('9. an interrupted budget write: event first, never replayed; status, drive, build and report stop naming task.json; the stale write.lock stops writers naming it; removing it and repeating jstack budget finishes', T, async () => {
    const f = fixture(['build-ok']);
    const taskFile = path.join(f.taskDir, 'task.json');
    const eventFile = path.join(f.taskDir, 'events.jsonl');
    const lockFile = path.join(f.taskDir, 'write.lock');
    const before = readJson(taskFile).budget;
    const want = before.maxBuilds + 2;
    const k = await hooked(f, killAtBudgetTransition(f), 'budget', 't1', '--max-builds', String(want), '--reason', 'owner 2026-12-09: two more builds');
    assert.equal(k.signal, 'SIGKILL', `stage: the budget command was killed at its first budget transition (publish task.json by rename, append the event): ${k.all}`);
    const taskAfterKill = readFileSync(taskFile, 'utf8');
    const eventsAfterKill = readFileSync(eventFile, 'utf8');
    const st = await run(f, 'status', 't1');
    assert.deepEqual({ task: readFileSync(taskFile, 'utf8') === taskAfterKill, events: readFileSync(eventFile, 'utf8') === eventsAfterKill },
      { task: true, events: true }, `a reader never replays the interrupted write (task.json and events.jsonl unchanged by status): ${st.all}`);
    const recorded = eventsAfterKill.trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.kind === 'budget');
    assert.deepEqual({ inForce: JSON.parse(taskAfterKill).budget.maxBuilds, lastEvent: recorded.at(-1)?.after?.maxBuilds ?? null },
      { inForce: before.maxBuilds, lastEvent: want }, 'the event is appended first: at the first transition, task.json still has the old budget and events.jsonl records the new one (never a budget in force that events.jsonl does not record)');
    const calls0 = f.calls().length;
    for (const [name, r] of [['status', st], ['drive', await run(f, 'drive', 't1')], ['build', await run(f, 'build', 't1')], ['report', await run(f, 'report', 't1')]]) {
      assert.notEqual(r.code, 0, `${name} stops on a budget event that task.json does not carry: ${r.all}`);
      assert.ok(r.all.includes(taskFile), `${name}'s stop names task.json: ${r.all}`);
      assert.ok(r.all.includes(`jstack budget ${TASK}`), `${name}'s stop gives the continuation \`jstack budget ${TASK} ...\`: ${r.all}`);
    }
    assert.deepEqual(runsOf(f, 'build'), [], 'no build run was created');
    assert.equal(f.calls().length, calls0, 'no builder was launched');
    const cc = await run(f, 'check-change', 't1', '--reason', 'owner 2026-12-09: replace the check');
    assert.notEqual(cc.code, 0, `check-change is refused while the dead writer's lock stands: ${cc.all}`);
    assert.ok(cc.all.includes(lockFile), `check-change names the lock: ${cc.all}`);
    assert.equal(events(f).some((e) => e.kind === 'check-change'), false, 'no check-change was recorded');
    const again = await run(f, 'budget', 't1', '--max-builds', String(want), '--reason', 'owner 2026-12-09: repeated after the interruption');
    assert.notEqual(again.code, 0, `a stale write.lock is not taken over automatically: ${again.all}`);
    assert.ok(again.all.includes(lockFile), `the refusal names the lock file: ${again.all}`);
    assert.equal(readFileSync(taskFile, 'utf8'), taskAfterKill, 'the refused budget wrote nothing');
    rmSync(lockFile, { recursive: true, force: true });
    const done = await run(f, 'budget', 't1', '--max-builds', String(want), '--reason', 'owner 2026-12-09: repeated after removing the lock');
    assert.equal(done.code, 0, `repeating jstack budget completes the change: ${done.all}`);
    const st2 = await run(f, 'status', 't1', '--json');
    assert.equal(st2.code, 0, st2.all);
    assert.equal(readJson(taskFile).budget.maxBuilds, want);
    assert.equal(events(f).filter((e) => e.kind === 'budget').at(-1).after.maxBuilds, want, 'the last budget event records the budget in force');
  });

  test('10. jstack budget publishes directly: no pending intent, no recovery-guard directory, the task directory listing is unchanged', T, async () => {
    const f = fixture(['build-ok']);
    const before = taskJson(f).budget;
    const want = before.maxBuilds + 2;
    const listing = readdirSync(f.taskDir).sort();
    const r = await run(f, 'budget', 't1', '--max-builds', String(want), '--reason', 'owner 2026-12-09: two more builds');
    assert.equal(r.code, 0, r.all);
    assert.deepEqual(readdirSync(f.taskDir).filter((n) => n.startsWith('budget.pending')), [], 'no budget.pending.json or budget.pending.json.recovery is written');
    assert.deepEqual(readdirSync(f.taskDir).sort(), listing, 'only task.json and events.jsonl change; no lock or other file is left');
    assert.equal(taskJson(f).budget.maxBuilds, want);
    const e = events(f).filter((x) => x.kind === 'budget');
    assert.equal(e.length, 1);
    assert.deepEqual([e[0].before.maxBuilds, e[0].after.maxBuilds], [before.maxBuilds, want]);
    assert.match((await statusJson(f)).budget.builds, new RegExp(`/${want}$`));
  });

  test('11. the triage module is deleted (lib/suite-triage.mjs is absent)', () => {
    assert.equal(existsSync(path.join(ROOT, 'lib', 'suite-triage.mjs')), false, 'lib/suite-triage.mjs still exists');
  });

  test('12. a legacy budget.pending.json (task.json updated, no event) is refused naming it, never replayed; removing it and repeating jstack budget finishes', T, async () => {
    const f = fixture(['build-ok']);
    const taskFile = path.join(f.taskDir, 'task.json');
    const eventFile = path.join(f.taskDir, 'events.jsonl');
    const pending = path.join(f.taskDir, 'budget.pending.json');
    const record = taskJson(f);
    const want = record.budget.maxBuilds + 2;
    const after = { ...record.budget, maxBuilds: want };
    // 0eea3ad's half publication: recoverBudgetLocked renamed task.json, then died before the append.
    writeFileSync(pending, `${JSON.stringify({ eventOffset: readFileSync(eventFile, 'utf8').length, event: { at: new Date().toISOString(), kind: 'budget', before: record.budget, after, reason: 'owner 2026-12-08: two more builds' } }, null, 2)}\n`);
    writeFileSync(taskFile, `${JSON.stringify({ ...record, budget: after }, null, 2)}\n`);
    const bytes = () => [taskFile, eventFile, pending].map((x) => (existsSync(x) ? readFileSync(x, 'utf8') : null));
    const b0 = bytes();
    const st = await run(f, 'status', 't1');
    assert.deepEqual({ refused: st.code !== 0, names: st.all.includes(pending), unchanged: JSON.stringify(bytes()) === JSON.stringify(b0) }, { refused: true, names: true, unchanged: true },
      `status refuses naming the legacy intent and replays nothing: ${st.all}`);
    assert.ok(st.all.includes(`jstack budget ${TASK}`), `the refusal gives the owner's continuation: ${st.all}`);
    const d = await run(f, 'drive', 't1');
    assert.notEqual(d.code, 0, d.all);
    assert.ok(d.all.includes(pending), d.all);
    assert.equal(f.calls().length, 0, 'no builder was launched');
    const bg = await run(f, 'budget', 't1', '--max-builds', String(want), '--reason', 'owner 2026-12-09: two more builds');
    assert.notEqual(bg.code, 0, `jstack budget is refused too while the legacy intent exists: ${bg.all}`);
    assert.deepEqual(bytes(), b0, 'nothing was written');
    unlinkSync(pending);
    const ok = await run(f, 'budget', 't1', '--max-builds', String(want), '--reason', 'owner 2026-12-09: recorded after removing the legacy intent');
    assert.equal(ok.code, 0, ok.all);
    assert.equal((await statusOf(f)).code, 0);
    assert.equal(events(f).filter((e) => e.kind === 'budget').at(-1).after.maxBuilds, want);
  });

  test('13. which records make a tip red-suite: a record with another checksHash or with problems does not; every eligible red record at the tip is shown (table)', T, async () => {
    const rows = ['hash', 'problems', 'two-reds'];
    const fx = await pool(rows, 2, async (row) => {
      const { f, s } = setup(row === 'two-reds' ? 'shift' : 'pass', ['build-ok', 'review-land'], { lead: ['park'] });
      assert.equal((await run(f, 'build', 't1', '--wait')).code, 0, `stage ${row}: build`);
      const tip = head(f);
      if (row === 'two-reds') {
        assert.equal((await run(f, 'check', 't1')).code, 1, 'stage: red (testB_Checkout, testZ_Relaunch)');
        assert.equal((await run(f, 'check', 't1')).code, 1, 'stage: red again (testC_Cart, testY_Yank)');
      } else {
        assert.equal((await run(f, 'check', 't1')).code, 0, `stage ${row}: green`);
        // An earlier red record at the tip that is not eligible evidence (another declaration, or checks
        // that left the worktree dirty). Its log is never read.
        const green = checkRecord(f, tip);
        const fake = { ...green, ranAt: new Date(Date.parse(green.ranAt) - 1000).toISOString(), pass: false,
          results: green.results.map((r) => (r.command === s.command ? { ...r, exit: 65 } : r)),
          ...(row === 'hash' ? { checksHash: '0'.repeat(64) } : { problems: ['checks left changes in the worktree: scratch.txt'] }) };
        writeFileSync(path.join(f.taskDir, 'checks', `${tip}.${randomUUID()}.record.json`), `${JSON.stringify(fake, null, 2)}\n`);
      }
      return { f, s, tip };
    });
    const states = await pool(fx, 2, ({ f }) => statusOf(f));
    assert.deepEqual(rows.map((row, i) => [row, states[i].code === 0 ? states[i].json.state : `exit ${states[i].code}`]), [['hash', 'ready-for-review'], ['problems', 'ready-for-review'], ['two-reds', 'changes-requested']],
      `only current-generation records with the current checksHash and no problems count:\n${states.map((x) => x.json?.next ?? x.all).join('\n')}`);
    const drives = await pool(fx, 2, ({ f }) => run(f, 'drive', 't1'));
    for (const [i, row] of rows.entries()) {
      const { f } = fx[i];
      if (row === 'two-reds') {
        const dirs = leadDirs(f);
        assert.equal(dirs.length, 1, `two-reds: one Lead stop: ${drives[i].all.slice(-800)}`);
        assert.deepEqual(leadHas(f, dirs[0], [...NAMES, ...ALT]).names, [...NAMES, ...ALT], 'two-reds: the stop output shows the failures of both red records at the tip');
        assert.ok(leadHas(f, dirs[0]).fixed);
        assert.equal(drives[i].code, 1);
      } else {
        assert.equal(drives[i].code, 0, `${row}: an ineligible red record does not stop the tip; drive reviews and lands: ${drives[i].all.slice(-1200)}`);
        assert.deepEqual(leadDirs(f), [], `${row}: no Lead call`);
        assert.equal((await statusJson(f)).state, 'integrated');
      }
    }
  });

  test('14. holds and continuation at the red-suite stop: a standing PARK/STOP holds before a base merge; an answer, an owner decision note or a check-change releases it; a late answer is not skipped (table)', T, async () => {
    const rows = {
      'base-moved': ['park', 'park'], stop: ['stop', 'park'], note: ['park', 'park'], 'check-change': ['park', 'park'], 'late-answer': ['answer-build', 'park'],
    };
    const names = Object.keys(rows);
    const fx = await pool(names, 2, async (row) => {
      const { f, s } = setup('red', ['build-ok', 'build-ok'], { lead: rows[row] });
      const d1 = await run(f, 'drive', 't1');
      return { f, s, d1, tip: head(f) };
    });
    assert.deepEqual(fx.map(({ f }) => { const d = leadDirs(f); return d.length ? leadHas(f, d[0]).fixed : false; }), names.map(() => true),
      `drive 1 of every row reaches the red-suite Lead stop:\n${names.map((n, i) => `${n}: ${JSON.stringify(leadDirs(fx[i].f))} ${stopLines(fx[i].d1.all).join(' | ')}`).join('\n')}`);
    await pool(names, 2, async (row, i) => {
      const { f, s, d1, tip } = fx[i];
      const answer = async () => { const a = await run(f, 'answer', 't1', 'OWNER-ANSWER: go ahead'); assert.equal(a.code, 0, a.all); };
      if (row === 'late-answer') {
        // The owner answered while Lead 1 ran: its BUILD is not carried out; a fresh Lead reads the answer.
        assert.equal(runsOf(f, 'build').length, 1, `${row}: no build from the Lead that the answer overtook: ${d1.all.slice(-800)}`);
        const dirs = leadDirs(f);
        assert.equal(dirs.length, 2, `${row}: a fresh Lead call after the late answer: ${JSON.stringify(dirs)}`);
        assert.ok(leadPrompt(f, dirs[1]).includes('OWNER-LATE-ANSWER'), `${row}: the fresh Lead reads the answer in its decision log`);
        assert.ok(leadHas(f, dirs[1]).fixed);
        assert.equal(d1.code, 1);
        return;
      }
      assert.equal(d1.code, 1, `${row}: drive 1 stops at the Lead's call`);
      if (row === 'base-moved') sibling(f);
      if (row === 'base-moved' || row === 'stop') {
        const d2 = await run(f, 'drive', 't1');
        assert.equal(d2.code, 1, d2.all);
        assert.deepEqual({ leads: leadDirs(f).length, tip: head(f), merged: events(f).some((e) => e.kind === 'base-merged'), builds: runsOf(f, 'build').length, runs: s.log().length },
          { leads: 1, tip, merged: false, builds: 1, runs: 1 }, `${row}: the standing call holds (no Lead call, no base merge, no build, no check): ${stopLines(d2.all).join(' | ')}`);
        assert.match(d2.all, /jstack answer/, `${row}: the hold says how to answer`);
        await answer();
      } else if (row === 'note') {
        const n = await run(f, 'note', 't1', '--kind', 'decision', '--source', 'owner 2026-12-09', 'OWNER-NOTE: the checkout test is ours; fix it');
        assert.equal(n.code, 0, n.all);
      } else if (row === 'check-change') {
        const c = await run(f, 'check-change', 't1', '--reason', 'owner 2026-12-09: the UI suite is replaced');
        assert.equal(c.code, 0, c.all);
      }
      const d3 = await run(f, 'drive', 't1');
      const dirs = leadDirs(f);
      assert.equal(dirs.length, 2, `${row}: released: the next drive makes one fresh Lead call: ${JSON.stringify(dirs)} ${stopLines(d3.all).join(' | ')}`);
      assert.ok(leadHas(f, dirs[1]).fixed, `${row}: the fresh call is the red-suite stop`);
      assert.equal(runsOf(f, 'build').length, 1, `${row}: no build`);
      assert.equal(d3.code, 1);
      if (row === 'base-moved') {
        assert.ok(events(f).some((e) => e.kind === 'base-merged'), 'base-moved: the answer releases the ordinary base-moved path: drive merges first');
        assert.notEqual(leadTip(f, dirs[1]), tip, 'base-moved: the fresh Lead is at the merged tip');
        assert.equal(leadTip(f, dirs[1]), head(f));
        assert.equal(s.log().length, 2, 'base-moved: the merged tip was checked once');
      } else if (row === 'check-change') {
        assert.equal(s.log().length, 2, 'check-change: the new generation re-checks the tip once; the old generation\'s PARK does not hold its stop');
        assert.equal(leadTip(f, dirs[1]), tip);
      } else {
        assert.equal(s.log().length, 1, `${row}: no re-check`);
        assert.equal(leadTip(f, dirs[1]), tip);
      }
    });
  });

  test('15. names and fields from the complete log: the swift form, an unnamed failure (the last five /fail/i lines), two failing suite commands; in the Lead stop output and in the BUILD instruction (table)', T, async () => {
    const rows = {
      swift: { cfg: { kind: 'red', form: 'swift', names: ['testS_Swift', 'testT_Tail'] }, want: ['testS_Swift', 'testT_Tail'], not: [] },
      noname: { cfg: { kind: 'red', form: 'noname' }, want: ['FAILMARK-5', 'FAILMARK-6', 'FAILMARK-7', 'FAILMARK-8'], not: ['FAILMARK-1', 'FAILMARK-2', 'FAILMARK-3', 'FAILMARK-4'] },
      'two-commands': { cfg: 'red', second: { kind: 'red', names: ALT }, want: [...NAMES, ...ALT], not: [] },
    };
    const names = Object.keys(rows);
    const fx = await pool(names, 2, async (row) => {
      const x = setup(rows[row].cfg, ['build-ok', 'build-ok'], { lead: ['build', 'park'], suites: rows[row].second ? [suite(rows[row].second)] : null });
      return { ...x, d: await run(x.f, 'drive', 't1') };
    });
    const seen = fx.map(({ f }) => { const d = leadDirs(f); return d.length ? leadHas(f, d[0]).fixed : false; });
    assert.deepEqual(seen, names.map(() => true), `every row reaches the red-suite Lead stop: ${names.map((n, i) => `${n}: ${JSON.stringify(leadDirs(fx[i].f))} ${stopLines(fx[i].d.all).join(' | ')}`).join('\n')}`);
    for (const [i, row] of names.entries()) {
      const { f } = fx[i];
      const tip1 = leadTip(f, leadDirs(f)[0]);
      const results = redResults(f, tip1);
      assert.equal(results.length, row === 'two-commands' ? 2 : 1, `stage ${row}: red suite results at the first tip`);
      if (row !== 'two-commands') assert.ok(!results[0].tail.includes(rows[row].want[0]), `stage ${row}: ${rows[row].want[0]} lies outside the stored tail`);
      const texts = { 'Lead stop output': stopOutput(leadPrompt(f, leadDirs(f)[0])), 'build 2 instruction': runsOf(f, 'build').length >= 2 ? instruction(f, build2(f)) : '' };
      for (const [where, text] of Object.entries(texts)) {
        assert.deepEqual(rows[row].want.filter((n) => !text.includes(n)), [], `${row}: ${where} names every failing test (or, with no name, the last five /fail/i lines of the complete log)`);
        assert.deepEqual(rows[row].not.filter((n) => text.includes(n)), [], `${row}: ${where} shows only the last five /fail/i lines`);
        assert.deepEqual(fieldProblems(text, results), [], `${row}: ${where} carries each red result's command, exit, log path and tail, without pasting the complete log`);
        assert.ok(text.includes(FIXED), `${row}: ${where} carries the fixed line`);
      }
    }
  });

  test('16. the red-suite stop reached through REVIEW is derived from the records: drive killed as that Lead starts; the next drive calls the red-suite Lead again at the same tip, with no check or build', T, async () => {
    const { f, s } = setup('red', ['build-partial', 'build-partial'], { lead: ['review', 'kill', 'park'] });
    const d1 = await run(f, 'drive', 't1');
    const dirs1 = leadDirs(f);
    assert.deepEqual({ signal: d1.signal, leads: dirs1.length, second: dirs1[1] ? leadHas(f, dirs1[1]).fixed : false }, { signal: 'SIGKILL', leads: 2, second: true },
      `drive 1 was killed as the red-suite Lead (its second call) started: ${JSON.stringify(dirs1)}\n${d1.all.slice(-800)}`);
    const tip = head(f);
    const d2 = await run(f, 'drive', 't1');
    const dirs = leadDirs(f);
    assert.equal(dirs.length, 3, `the next drive makes one Lead call: ${JSON.stringify(dirs)} ${stopLines(d2.all).join(' | ')}`);
    assert.ok(leadHas(f, dirs[2]).fixed && !/builder-stopped/.test(dirs[2]), `after a restart the stop is still the red-suite stop (records, not process memory): ${dirs[2]}`);
    assert.equal(leadTip(f, dirs[2]), tip);
    assert.deepEqual([runsOf(f, 'build').length, s.log().length], [1, 1], 'no further build or check');
    assert.equal(d2.code, 1);
  });

  // ---------- controls: pass at 0eea3ad and must keep passing ----------

  test('control A: a review still runs in a disposable detached checkout, with no hooks, and the checkout is removed', T, async () => {
    const f = fixture(['build-ok', 'review-land']);
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0);
    const marker = path.join(f.root, 'hook-ran.log');
    const hook = path.join(f.repo, '.git', 'hooks', 'post-checkout');
    writeFileSync(hook, `#!/bin/sh\npwd >> ${JSON.stringify(marker)}\n`); chmodSync(hook, 0o755);
    const r = await run(f, 'review', 't1', '--wait');
    assert.equal(r.code, 0, r.all);
    const name = runsOf(f, 'review')[0];
    const end = readJson(runFile(f, name, 'end.json'));
    const runRec = readJson(runFile(f, name, 'run.json'));
    assert.equal(end.outcome, 'completed', JSON.stringify(end));
    assert.equal(end.verdict, 'LAND');
    assert.equal(end.reviewCheckout?.matches, true);
    assert.equal(end.revision, head(f));
    const reviewer = f.calls().find((c) => c.role === 'reviewer');
    assert.equal(reviewer?.cwd, runRec.reviewTree, 'the reviewer ran in the recorded review checkout');
    assert.notEqual(runRec.reviewTree, f.worktree);
    assert.equal(existsSync(runRec.reviewTree), false, 'the review checkout is removed');
    assert.ok(!execFileSync('git', ['-C', f.repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).includes(runRec.reviewTree), 'and unregistered');
    assert.equal(existsSync(marker), false, `no repository hook ran for the review checkout: ${existsSync(marker) ? readFileSync(marker, 'utf8') : ''}`);
    assert.equal((await statusJson(f)).acceptance.reviewCovered, true);
  });

  test('control B: the laundering rule: a green re-check does not erase an earlier red suite record at the same revision (table: built tip, base revision, over-reach)', T, async () => {
    const t = setup('flakyOnce', ['build-ok', 'review-land'], { lead: ['park'] });
    const b = setup('flakyOnce', ['build-ok'], { lead: ['park'], done: 'test -f README.md' });
    assert.equal((await run(t.f, 'build', 't1', '--wait')).code, 0);
    assert.equal((await run(t.f, 'check', 't1')).code, 1, 'stage: red');
    assert.equal((await run(t.f, 'check', 't1')).code, 0, 'stage: green at the same tip');
    assert.equal((await run(t.f, 'review', 't1', '--wait')).code, 0);
    assert.equal((await run(b.f, 'check', 't1')).code, 1, 'stage: red at base');
    assert.equal((await run(b.f, 'check', 't1')).code, 0, 'stage: green at base');
    const main0 = mainHead(t.f);
    const st = await statusJson(t.f);
    assert.equal(st.acceptance.accepted, false, 'the earlier red record keeps the tip from acceptance');
    assert.notEqual(st.state, 'accepted');
    const i = await run(t.f, 'integrate', 't1');
    assert.notEqual(i.code, 0, `integrate refuses: ${i.all}`);
    const d = await run(t.f, 'drive', 't1');
    assert.notEqual(d.code, 0, `drive does not land the laundered tip: ${d.all.slice(-800)}`);
    assert.equal(mainHead(t.f), main0, 'main did not move');
    assert.notEqual((await statusJson(t.f)).state, 'integrated');
    const db = await run(b.f, 'drive', 't1');
    assert.notEqual(db.code, 0, `drive does not build past a red→green suite pair at baseRev: ${db.all.slice(-800)}`);
    assert.deepEqual(runsOf(b.f, 'build'), [], 'no build ran');
    assert.equal(b.f.calls().length, 0, 'no builder was launched');
    const mb = await run(b.f, 'build', 't1');
    assert.notEqual(mb.code, 0, `a manual build is refused too: ${mb.all}`);
    assert.equal(b.f.calls().length, 0);
    // Over-reach guard: a plain red suite record at baseRev (no later green, no playbook) does not block
    // the first build, as at 0eea3ad (tests/a5-review.test.mjs and f2-accept-manifests build past one).
    const p = setup('basered', ['build-ok'], { done: 'test -f README.md' });
    assert.equal((await run(p.f, 'check', 't1')).code, 1, 'stage: red at base');
    const pb = await run(p.f, 'build', 't1', '--wait');
    assert.equal(pb.code, 0, `a plain red suite record at the base (not laundered) does not refuse the first build: ${pb.all}`);
    assert.equal(runsOf(p.f, 'build').length, 1);
  });

  test('control C: the base gate: with a playbook, a suite red at the base stops gate and drive before any build', T, async () => {
    const { f } = setup('basered', ['build-ok'], { done: DONE_FIXED, extra: ['--playbook', 'feature'] });
    const g = await run(f, 'gate', 't1');
    assert.equal(g.code, 1, g.all);
    assert.match(g.all, /base is already red/, g.all);
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 1, d.all);
    assert.match(d.all, /base is already red/, d.all);
    assert.equal(f.calls().length, 0, 'no builder was launched');
    assert.equal((await statusJson(f)).state, 'base-gate');
  });

  test('control D: a failing done check (suite green) still goes straight to an automatic repair, with no Lead call and no red-suite line, and lands', T, async () => {
    const { f } = setup('pass', ['build-ok', 'build-fix', 'review-land'], { lead: ['park'], done: DONE_FIXED });
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 0, d.all.slice(-1500));
    assert.equal((await statusJson(f)).state, 'integrated');
    assert.deepEqual(leadDirs(f), [], 'no Lead call');
    assert.equal(runsOf(f, 'build').length, 2);
    assert.equal(readJson(runFile(f, build2(f), 'run.json')).repair?.kind, 'checks', 'build 2 is the checks repair');
    const ins = instruction(f, build2(f));
    assert.match(ins, /grep -q fixed feature\.txt/, 'the repair names the failing done check');
    assert.ok(!ins.includes(FIXED), 'a done-check repair carries no red-suite line');
  });

  test('control E: an ordinary sequential task builds, checks, reviews and lands in one drive with no Lead call', T, async () => {
    const { f, s } = setup('pass', ['build-ok', 'review-land']);
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 0, d.all.slice(-1500));
    assert.equal((await statusJson(f)).state, 'integrated');
    assert.deepEqual([runsOf(f, 'build').length, runsOf(f, 'review').length, leadDirs(f).length], [1, 1, 0]);
    assert.equal(s.log().length, 1, 'one suite run');
    assert.ok(onMain(f, 'feature.txt'));
    assert.ok(!instruction(f, '001-build').includes(FIXED), 'no red-suite line in an ordinary build');
  });

  test('control F: a base that moved before the land (not a race) is merged, re-checked and landed in one drive', T, async () => {
    const f = fixture(['build-ok', 'review-land']);
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0);
    assert.equal((await run(f, 'check', 't1')).code, 0);
    assert.equal((await run(f, 'review', 't1', '--wait')).code, 0);
    sibling(f);
    assert.equal((await statusJson(f)).state, 'base-moved', 'stage');
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 0, d.all.slice(-1500));
    assert.ok(onMain(f, 'sibling.txt') && onMain(f, 'feature.txt'));
    assert.equal((await statusJson(f)).state, 'integrated');
  });

  test('control G: strict reads (table): a torn events.jsonl stops status and drive naming the file; recovery-guard tombstones alone are harmless; a budget equal to its event in another key order is not a mismatch', T, async () => {
    const torn = fixture(['build-ok']);
    const eventFile = path.join(torn.taskDir, 'events.jsonl');
    writeFileSync(eventFile, `${readFileSync(eventFile, 'utf8')}{"at":"2026-12-09T00:00:00Z","kind":"bud`);
    const s1 = await run(torn, 'status', 't1');
    assert.equal(s1.code, 1, s1.all);
    assert.ok(s1.all.includes(eventFile), `status names the torn file: ${s1.all}`);
    const d1 = await run(torn, 'drive', 't1');
    assert.notEqual(d1.code, 0, d1.all);
    assert.ok(d1.all.includes(eventFile), `drive names the torn file: ${d1.all}`);
    assert.equal(torn.calls().length, 0, 'no builder was launched');
    const tomb = fixture(['build-ok']);
    const claims = path.join(tomb.taskDir, 'budget.pending.json.recovery');
    mkdirSync(claims);
    writeFileSync(path.join(claims, '0.json'), JSON.stringify({ pid: 1, command: 'gone' }));
    writeFileSync(path.join(claims, '0.json.released'), '');
    const s2 = await run(tomb, 'status', 't1', '--json');
    assert.equal(s2.code, 0, s2.all);
    assert.equal(JSON.parse(s2.out).state, 'ready-to-build');
    const order = fixture(['build-ok']);
    const want = taskJson(order).budget.maxBuilds + 2;
    assert.equal((await run(order, 'budget', 't1', '--max-builds', String(want), '--reason', 'owner 2026-12-09: two more builds')).code, 0);
    const rec = taskJson(order);
    const reversed = Object.fromEntries(Object.entries(rec.budget).reverse());
    writeFileSync(path.join(order.taskDir, 'task.json'), `${JSON.stringify({ ...rec, budget: reversed }, null, 2)}\n`);
    const s3 = await run(order, 'status', 't1', '--json');
    assert.equal(s3.code, 0, `the comparison is deep equality, not key order: ${s3.all}`);
  });

  test('control H: generation invalidation: a check-change retires the red record at the tip; an unfinished check-change names the command to finish it', T, async () => {
    const { f } = setup('red', ['build-ok']);
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0);
    assert.equal((await run(f, 'check', 't1')).code, 1, 'stage: red');
    assert.equal((await statusJson(f)).state, 'changes-requested', 'stage');
    const cc = await run(f, 'check-change', 't1', '--reason', 'owner 2026-12-09: the UI suite is replaced');
    assert.equal(cc.code, 0, cc.all);
    const st = await statusJson(f);
    assert.equal(st.acceptance.checks, null, 'the red record of the old generation is not current evidence');
    assert.equal(st.state, 'ready-for-review');
    const eventFile = path.join(f.taskDir, 'events.jsonl');
    writeFileSync(eventFile, `${readFileSync(eventFile, 'utf8')}${JSON.stringify({ at: new Date().toISOString(), kind: 'check-change', files: [], reason: 'interrupted', checkGeneration: randomUUID() })}\n`);
    const st2 = await statusJson(f);
    assert.match(st2.next, /check-change is unfinished; repeat `jstack check-change proj\/t1/, st2.next);
    const c = await run(f, 'check', 't1');
    assert.equal(c.code, 1, c.all);
    assert.match(c.all, /jstack check-change/, c.all);
  });

  test('control I: check pins: a pinned done-check file changed after acceptance stops drive naming it; nothing lands', T, async () => {
    const jdir = realpathSync(mkdtempSync(path.join(tmpdir(), 's3a-judge-')));
    const judge = path.join(jdir, 'judge.mjs');
    writeFileSync(judge, "import { existsSync } from 'node:fs';\nprocess.exit(existsSync('feature.txt') ? 0 : 1);\n");
    const { f } = setup('pass', ['build-ok', 'review-land'], { done: `node ${judge}` });
    assert.ok(taskJson(f).pins.some((p) => p.path === judge), 'stage: the judge is pinned');
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0);
    assert.equal((await run(f, 'check', 't1')).code, 0);
    assert.equal((await run(f, 'review', 't1', '--wait')).code, 0);
    assert.equal((await statusJson(f)).state, 'accepted', 'stage');
    writeFileSync(judge, `${readFileSync(judge, 'utf8')}// edited\n`);
    const main0 = mainHead(f);
    const d = await run(f, 'drive', 't1');
    assert.notEqual(d.code, 0, d.all.slice(-1500));
    assert.ok(d.all.includes(judge), `the stop names the changed pinned file: ${d.all.slice(-1500)}`);
    assert.equal(mainHead(f), main0, 'nothing landed');
  });

  test('control J: a stored suite log that is missing, truncated, replaced at the same length, or has no recorded size/digest stops drive naming the log, before any Lead call, check or build (table)', T, async () => {
    const rows = {
      missing: (log) => unlinkSync(log),
      truncated: (log) => truncateSync(log, 8000),
      'same-length': (log) => { const t = readFileSync(log, 'utf8'); writeFileSync(log, t.replace('testB_Checkout', 'testZ_Relaunch')); },
      'no-digest': null,
    };
    const names = Object.keys(rows);
    const got = await pool(names, 2, async (row) => {
      const { f, s } = setup('red', ['build-ok', 'build-fix'], { lead: ['park'] });
      assert.equal((await run(f, 'build', 't1', '--wait')).code, 0, `stage ${row}: build`);
      assert.equal((await run(f, 'check', 't1')).code, 1, `stage ${row}: red check`);
      const tip = head(f);
      const log = suiteResult(f, s, tip).log;
      if (rows[row]) rows[row](log);
      else for (const n of readdirSync(path.join(f.taskDir, 'checks')).filter((x) => x.startsWith(tip) && x.endsWith('.json'))) {
        const file = path.join(f.taskDir, 'checks', n);
        const rec = readJson(file);
        writeFileSync(file, `${JSON.stringify({ ...rec, results: rec.results.map((r) => { const { bytes, sha256, ...rest } = r; return r.command === s.command ? rest : r; }) }, null, 2)}\n`);
      }
      if (row === 'truncated') assert.ok(readFileSync(log, 'utf8').includes('testB_Checkout'), 'stage: the truncated log still names testB_Checkout');
      const runs0 = s.log().length;
      const d = await run(f, 'drive', 't1');
      const d2 = await run(f, 'drive', 't1');
      return { row, log, d, d2, leads: leadDirs(f).length, builds: runsOf(f, 'build').length, suiteRuns: s.log().length - runs0, calls: f.calls().filter((c) => c.role !== 'reviewer').length };
    });
    for (const g of got) {
      for (const [which, d] of [['drive', g.d], ['re-drive', g.d2]]) {
        assert.notEqual(d.code, 0, `${g.row}: ${which} stops: ${d.all.slice(-800)}`);
        assert.ok(d.all.includes(g.log), `${g.row}: ${which} names the log ${g.log}: ${d.all.slice(-800)}`);
      }
      assert.deepEqual({ leads: g.leads, builds: g.builds, suiteRuns: g.suiteRuns, calls: g.calls }, { leads: 0, builds: 1, suiteRuns: 0, calls: 1 }, `${g.row}: no Lead call, no build, no check`);
    }
  });

  test('control K: an ordinary SEND-BACK still goes to the send-back Lead; neither its stop output nor the repair instruction carries the red-suite line', T, async () => {
    const { f } = setup('pass', ['build-ok', 'review-sendback', 'build-fix', 'review-land'], { lead: ['build'] });
    const d = await run(f, 'drive', 't1');
    const dirs = leadDirs(f);
    assert.ok(dirs.length >= 1 && /send-back/.test(dirs[0]), `the first Lead call is the send-back stop: ${JSON.stringify(dirs)} ${d.all.slice(-800)}`);
    assert.equal(leadHas(f, dirs[0]).fixed, false, 'the send-back stop carries no red-suite line');
    const ins = instruction(f, build2(f));
    assert.ok(ins.includes(MARKER) && !ins.includes(FIXED), 'the Lead-ordered repair carries the Lead body and no red-suite line');
    assert.equal(d.code, 0, d.all.slice(-1500));
    assert.equal((await statusJson(f)).state, 'integrated');
  });

  test('control L: writers exclude each other: while jstack budget is between its read and its writes, check-change and another budget are refused and change nothing', T, async () => {
    const f = fixture(['build-ok']);
    const before = taskJson(f);
    const want = before.budget.maxBuilds + 2;
    const slow = hooked(f, pauseBeforeFirstWrite(f), 'budget', 't1', '--max-builds', String(want), '--reason', 'owner 2026-12-09: two more builds');
    await until(() => existsSync(path.join(f.root, 'paused')), 60000);
    const cc = await run(f, 'check-change', 't1', '--reason', 'owner 2026-12-09: replace the check');
    const b2 = await run(f, 'budget', 't1', '--max-reviews', String(before.budget.maxReviews + 1), '--reason', 'owner 2026-12-09: one more review');
    writeFileSync(path.join(f.root, 'go'), '');
    const r = await slow;
    assert.deepEqual({ checkChange: cc.code !== 0, budget: b2.code !== 0 }, { checkChange: true, budget: true }, `a concurrent writer is refused:\ncheck-change: ${cc.all}\nbudget: ${b2.all}`);
    assert.equal(r.code, 0, `the first budget completes: ${r.all}`);
    const after = taskJson(f);
    assert.deepEqual([after.budget.maxBuilds, after.budget.maxReviews], [want, before.budget.maxReviews], 'only the first budget change applies');
    assert.equal(after.checkGeneration ?? null, before.checkGeneration ?? null, 'the refused check-change published nothing');
    assert.deepEqual(events(f).filter((e) => ['budget', 'check-change'].includes(e.kind)).map((e) => e.kind), ['budget'], 'exactly one budget event, no check-change event');
    assert.equal((await statusOf(f)).code, 0);
  });

  test('control M: task.json is published atomically by jstack budget and jstack check-change: complete old bytes until one rename, complete new bytes after; never written in place (table)', T, async () => {
    const rows = ['budget', 'check-change'];
    const got = await pool(rows, 2, async (row) => {
      const f = fixture(['build-ok']);
      const obs = observeTaskWrites(f);
      const args = row === 'budget'
        ? ['budget', 't1', '--max-builds', String(taskJson(f).budget.maxBuilds + 2), '--reason', 'owner 2026-12-09: two more builds']
        : ['check-change', 't1', '--reason', 'owner 2026-12-09: replace the check'];
      const r = await hooked(f, obs.file, ...args);
      return { row, r, log: obs.log() };
    });
    for (const g of got) {
      assert.equal(g.r.code, 0, `${g.row}: ${g.r.all}`);
      assert.deepEqual(g.log.filter((x) => x.direct || x.torn), [], `${g.row}: task.json is never written in place and never seen incomplete`);
      const renames = g.log.filter((x) => x.rename);
      assert.ok(renames.length >= 1 && renames.every((x) => x.before && x.after), `${g.row}: task.json is replaced by rename, complete before and after: ${JSON.stringify(g.log)}`);
    }
  });
});

// A git shim on PATH that plays another lander: before the first fast-forward of main in the main checkout
// (mode ff), or the first compare-and-swap update of refs/heads/main (mode cas), a commit lands on main.
function raceShim(f, mode) {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const dir = path.join(f.root, 'shim'); mkdirSync(dir, { recursive: true });
  const counter = path.join(f.root, 'race-count');
  writeFileSync(path.join(dir, 'git'), `#!${process.execPath}
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const real = ${JSON.stringify(realGit)};
const repo = ${JSON.stringify(f.repo)};
const ci = args.indexOf('-C');
let where = ci >= 0 ? args[ci + 1] : process.cwd();
try { where = realpathSync(where); } catch {}
const sub = args.filter((a, i) => !(ci >= 0 && (i === ci || i === ci + 1)) && !a.startsWith('-c') && args[i - 1] !== '-c');
const git = (a, input) => spawnSync(real, a, { cwd: repo, encoding: 'utf8', input }).stdout.trim();
const count = () => (existsSync(${JSON.stringify(counter)}) ? Number(readFileSync(${JSON.stringify(counter)}, 'utf8')) : 0);
const ffMain = sub[0] === 'merge' && args.includes('--ff-only') && where === repo;
const casMain = sub[0] === 'update-ref' && args.includes('refs/heads/main') && !args.includes('-d');
if (${JSON.stringify(mode)} === 'ff' && ffMain && count() < 1) {
  writeFileSync(${JSON.stringify(counter)}, '1');
  writeFileSync(repo + '/race-1.txt', 'won the race\\n');
  spawnSync(real, ['add', 'race-1.txt'], { cwd: repo, stdio: 'ignore' });
  spawnSync(real, ['commit', '-q', '-m', 'sibling landed 1'], { cwd: repo, stdio: 'ignore' });
}
if (${JSON.stringify(mode)} === 'cas' && casMain && count() < 1) {
  writeFileSync(${JSON.stringify(counter)}, '1');
  const h = git(['rev-parse', 'refs/heads/main']);
  const blob = git(['hash-object', '-w', '--stdin'], 'won the race\\n');
  const tree = git(['mktree'], git(['ls-tree', h]) + '\\n100644 blob ' + blob + '\\trace-1.txt\\n');
  const commit = git(['commit-tree', tree, '-p', h, '-m', 'sibling landed 1']);
  git(['update-ref', 'refs/heads/main', commit, h]);
}
const r = spawnSync(real, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
`);
  chmodSync(path.join(dir, 'git'), 0o755);
  f.env.PATH = `${dir}${path.delimiter}${f.env.PATH}`;
  return { races: () => (existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0) };
}
