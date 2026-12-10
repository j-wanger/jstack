// E-3 done check: a torn task record makes the reader crash, naming the file and the parser's reason.
// `jstack status` (text and --json), `jstack report`, SUMMARY.md and `jstack handoff` must not invent a
// state from a task whose own records do not parse. Absence (ENOENT) of an optional record, and a run
// whose end.json is not written yet, stay valid states. After an interrupted check-change has been
// recovered, status says the check-change is unfinished and names the command that finishes it.
// Run from the checkout root: node --test <this file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture, until } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 120000 };
const PARSE_REASON = 'Unexpected end of JSON input'; // JSON.parse's reason for every torn text below
const TORN_LINE = '{"at":"2026-12-07T00:00:00Z","kind":'; // a truncated JSONL line (no newline)
const TORN_JSON = '{"outcome":'; // a truncated JSON object
// A state line as status/report print it: "proj/t1: READY-TO-BUILD" or "proj/t1: INTEGRATED — title".
// Anchored at line start so a crash message that mentions the task (e.g. "jstack: proj/t1: JSON ...") is not a state.
const STATE_LINE = /^proj\/t1: [A-Z][A-Z-]+/m;

// A crash at the torn record: non-zero exit, the file's absolute path, the parser's reason, no state.
function crashedOn(r, file, label) {
  assert.notEqual(r.code, 0, `${label}: exits non-zero on a torn record:\n${r.all}`);
  assert.doesNotMatch(r.all, STATE_LINE, `${label}: prints no state for a task whose records do not parse:\n${r.all}`);
  assert.doesNotMatch(r.out, /"state"\s*:/, `${label}: --json output carries no state:\n${r.all}`);
  assert.ok(r.all.includes(file), `${label}: the crash names the torn file ${file}:\n${r.all}`);
  assert.ok(r.all.includes(PARSE_REASON), `${label}: the parser's reason is kept:\n${r.all}`);
}
const summaryOf = (f) => { const p = path.join(f.taskDir, 'SUMMARY.md'); return existsSync(p) ? readFileSync(p, 'utf8') : null; };
// SUMMARY.md is not (re)written from torn records: absent, or byte-identical to the one before the tear.
function summaryNotRewritten(f, before, label) {
  const after = summaryOf(f);
  assert.ok(after === null || after === before, `${label}: SUMMARY.md was rewritten from torn records:\n${after}`);
}

// One integrated task (drive: build, check, review LAND, integrate), restored from a snapshot per test.
let landed = null;
function integrated() {
  if (!landed) {
    const f = fixture(['build-ok', 'review-land']);
    const d = f.nana('drive', 't1');
    assert.equal(f.status().state, 'integrated', `fixture: drive lands the task:\n${d.all}`);
    assert.ok(existsSync(path.join(f.taskDir, 'runs', '001-build', 'end.json')) && existsSync(path.join(f.taskDir, 'runs', '002-review', 'end.json')), 'fixture: one build and one review');
    const snap = path.join(f.root, 'records-snapshot');
    cpSync(f.taskDir, snap, { recursive: true });
    landed = { f, snap };
  }
  const { f, snap } = landed;
  rmSync(f.taskDir, { recursive: true, force: true });
  cpSync(snap, f.taskDir, { recursive: true });
  return f;
}

// ---------- (a) status on a freshly started task with a torn events.jsonl ----------

test('a1. fresh task, torn last line of events.jsonl: status crashes and names that file', T, () => {
  const f = fixture([]);
  const events = path.join(f.taskDir, 'events.jsonl');
  appendFileSync(events, TORN_LINE);
  crashedOn(f.nana('status', 't1'), events, 'status');
});

test('a2. fresh task, torn last line of events.jsonl: status --json crashes and names that file', T, () => {
  const f = fixture([]);
  const events = path.join(f.taskDir, 'events.jsonl');
  appendFileSync(events, TORN_LINE);
  crashedOn(f.nana('status', 't1', '--json'), events, 'status --json');
  crashedOn(f.nana('report', 't1'), events, 'report'); // already crashes this way at base; must stay
});

// ---------- (b) an integrated task with one torn record ----------

test('b1. integrated task, torn last line of events.jsonl: status and status --json crash', T, () => {
  const f = integrated();
  const events = path.join(f.taskDir, 'events.jsonl');
  appendFileSync(events, TORN_LINE);
  crashedOn(f.nana('status', 't1'), events, 'status');
  crashedOn(f.nana('status', 't1', '--json'), events, 'status --json');
});

test('b2. torn integrated.json: status does not fall back to ACCEPTED; it crashes', T, () => {
  const f = integrated();
  const file = path.join(f.taskDir, 'integrated.json');
  writeFileSync(file, '{"tip":');
  crashedOn(f.nana('status', 't1'), file, 'status');
  crashedOn(f.nana('status', 't1', '--json'), file, 'status --json');
  const before = summaryOf(f);
  crashedOn(f.nana('report', 't1'), file, 'report');
  summaryNotRewritten(f, before, 'report');
});

test('b3. torn runs/001-build/end.json: status and report crash', T, () => {
  const f = integrated();
  const file = path.join(f.taskDir, 'runs', '001-build', 'end.json');
  writeFileSync(file, TORN_JSON);
  crashedOn(f.nana('status', 't1'), file, 'status');
  const before = summaryOf(f);
  crashedOn(f.nana('report', 't1'), file, 'report');
  summaryNotRewritten(f, before, 'report');
});

test('b4. torn runs/002-review/end.json: status and report crash', T, () => {
  const f = integrated();
  const file = path.join(f.taskDir, 'runs', '002-review', 'end.json');
  writeFileSync(file, TORN_JSON);
  crashedOn(f.nana('status', 't1', '--json'), file, 'status --json');
  crashedOn(f.nana('report', 't1'), file, 'report');
});

test('b5. torn runs/001-build/run.json: status crashes naming the file, not a null-property TypeError', T, () => {
  const f = integrated();
  const file = path.join(f.taskDir, 'runs', '001-build', 'run.json');
  writeFileSync(file, '{"kind":');
  const r = f.nana('status', 't1');
  crashedOn(r, file, 'status');
  assert.doesNotMatch(r.all, /Cannot read properties of null/, `the crash is the parse error, not a later TypeError:\n${r.all}`);
});

test('b6. torn task.json: status crashes naming the file', T, () => {
  const f = integrated();
  const file = path.join(f.taskDir, 'task.json');
  writeFileSync(file, '{"id":');
  crashedOn(f.nana('status', 't1'), file, 'status');
});

test('b7. torn decisions.jsonl: report crashes and SUMMARY.md is not rewritten', T, () => {
  const f = integrated();
  const file = path.join(f.taskDir, 'decisions.jsonl');
  writeFileSync(file, '{"by":"owner","text":');
  const before = summaryOf(f);
  crashedOn(f.nana('report', 't1'), file, 'report');
  summaryNotRewritten(f, before, 'report');
});

test('b8. torn claims.jsonl: report crashes and SUMMARY.md is not rewritten', T, () => {
  const f = integrated();
  const file = path.join(f.taskDir, 'claims.jsonl');
  writeFileSync(file, '{"outcome":"O1","claim":');
  const before = summaryOf(f);
  crashedOn(f.nana('report', 't1', '--json'), file, 'report --json');
  summaryNotRewritten(f, before, 'report');
});

// ---------- (c) other records and readers ----------

test('c1. torn harm.json: status does not show the harm case as "not recorded"; it crashes', T, () => {
  const F = path.join(process.cwd(), 'tests', 'a3-fixture');
  const judge = `node ${F}/judge-both-sides.mjs`;
  const f = fixture([], { extra: ['--done', judge, '--harm', `${judge} ${path.join(F, 'inner-ring.json')}`] });
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 0, `fixture: gate records harm.json:\n${g.all}`);
  const file = path.join(f.taskDir, 'harm.json');
  writeFileSync(file, '{"results":');
  crashedOn(f.nana('status', 't1'), file, 'status');
  crashedOn(f.nana('report', 't1'), file, 'report');
});

test('c2. torn notes.jsonl: handoff crashes naming the file', T, () => {
  const f = fixture([]);
  const n = f.nana('note', 't1', '--kind', 'observation', '--source', 'owner, 2026-12-07', 'E3 note');
  assert.equal(n.code, 0, `fixture: note recorded:\n${n.all}`);
  const file = path.join(f.taskDir, 'notes.jsonl');
  appendFileSync(file, '{"kind":');
  const r = f.nana('handoff', 't1');
  assert.notEqual(r.code, 0, `handoff exits non-zero on a torn notes.jsonl:\n${r.all}`);
  assert.ok(r.all.includes(file), `the crash names ${file}:\n${r.all}`);
  assert.ok(r.all.includes(PARSE_REASON), `the parser's reason is kept:\n${r.all}`);
});

test('c3. a run whose build end.json is torn on a not-yet-reviewed task: report crashes and does not write a "state unknown" SUMMARY', T, () => {
  const f = fixture(['build-ok'], { checks: ['true'] });
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  assert.equal(f.nana('check', 't1').code, 0);
  const before = summaryOf(f);
  const file = path.join(f.taskDir, 'runs', '001-build', 'end.json');
  writeFileSync(file, TORN_JSON);
  const r = f.nana('report', 't1');
  crashedOn(r, file, 'report');
  summaryNotRewritten(f, before, 'report');
  assert.doesNotMatch(summaryOf(f) ?? '', /state unknown/, 'no fallback SUMMARY');
});

// ---------- (d) interrupted check-change shows as unfinished ----------

// Kill check-change after its event is appended but before task.json is published (D-1 review probe).
function interruptCheckChange(f) {
  const file = path.join(f.root, 'e3-interrupt.mjs');
  const store = pathToFileURL(path.join(process.cwd(), 'lib', 'store.mjs')).href;
  writeFileSync(file, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.renameSync;
fs.renameSync = (a, b) => { if (b.endsWith('/task.json')) process.kill(process.pid, 'SIGKILL'); return rename(a, b); };
syncBuiltinESMExports();
const { recordCheckChange, taskPaths, readJson } = await import(${JSON.stringify(store)});
const paths = taskPaths('proj', 't1');
recordCheckChange({ paths, record: readJson(paths.task) }, 'interruption probe');
`);
  const k = spawnSync(process.execPath, [file], { env: f.env, encoding: 'utf8' });
  assert.equal(k.signal, 'SIGKILL', `the probe was killed mid check-change: ${k.stdout}${k.stderr}`);
}
const UNFINISHED = '(unfinished|not finished|incomplete|not complete|did not (finish|complete)|interrupted|not published)';
const FINISH = /jstack check-change \S*t1\b[^\n]*--reason/;

test('d1. interrupted check-change, then recover: status names the unfinished check-change and the command to finish it', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  interruptCheckChange(f);
  assert.equal(f.nana('recover', 't1').code, 0);
  const r = f.nana('status', 't1');
  assert.match(r.all, new RegExp(`check-change[^\\n]*${UNFINISHED}|${UNFINISHED}[^\\n]*check-change`, 'i'), `status says the check-change is unfinished:\n${r.all}`);
  assert.match(r.all, FINISH, `status names jstack check-change <task> --reason "...":\n${r.all}`);
  const s = JSON.parse(f.nana('status', 't1', '--json').out);
  assert.match(s.next, FINISH, `status --json next action finishes the check-change: ${JSON.stringify(s.next)}`);
});

// ---------- negative controls (pass at base; must keep passing) ----------

test('n1. control: a freshly started task (only its created event; no runs, checks, decisions, notes, claims, harm, gate or integrated records) is READY-TO-BUILD', T, () => {
  const f = fixture([]);
  for (const name of ['decisions.jsonl', 'notes.jsonl', 'claims.jsonl', 'harm.json', 'gate.json', 'integrated.json', 'runs', 'checks']) {
    assert.equal(existsSync(path.join(f.taskDir, name)), false, `fixture: ${name} absent`);
  }
  assert.equal(readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').length, 1, 'fixture: only the created event');
  const r = f.nana('status', 't1');
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /proj\/t1: READY-TO-BUILD/, r.all);
  assert.equal(f.status().state, 'ready-to-build');
  const rep = f.nana('report', 't1');
  assert.equal(rep.code, 0, rep.all);
  assert.match(summaryOf(f) ?? '', /state ready-to-build/, 'SUMMARY.md is written');
  assert.equal(f.nana('handoff', 't1').code, 0);
});

test('n2. control: an active run whose end.json is not written yet is RUNNING; status and report succeed', T, async () => {
  const f = fixture(['hang']);
  assert.equal(f.nana('build', 't1').code, 0);
  try {
    await until(() => f.status().state === 'running');
    assert.equal(existsSync(path.join(f.taskDir, 'runs', '001-build', 'end.json')), false, 'fixture: end.json not written yet');
    const r = f.nana('status', 't1');
    assert.equal(r.code, 0, r.all);
    assert.match(r.all, /proj\/t1: RUNNING/, r.all);
    const rep = f.nana('report', 't1');
    assert.equal(rep.code, 0, rep.all);
    assert.match(rep.out, /^outcome: proj\/t1 running 001-build$/m, rep.all);
  } finally {
    f.nana('cancel', 't1');
  }
});

test('n3. control: a clean integrated task reports INTEGRATED and SUMMARY says landed', T, () => {
  const f = integrated();
  const r = f.nana('status', 't1');
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /proj\/t1: INTEGRATED/, r.all);
  assert.equal(f.status().state, 'integrated');
  const rep = f.nana('report', 't1');
  assert.equal(rep.code, 0, rep.all);
  assert.match(summaryOf(f) ?? '', /Outcome: landed/, 'SUMMARY.md says landed');
});

test('n4. control: torn events.jsonl or check record after a build already crashes naming the file (E-1 strict reads)', T, () => {
  const f = fixture(['build-ok'], { checks: ['true'] });
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  assert.equal(f.nana('check', 't1').code, 0);
  const tip = f.status().tip;
  const snap = path.join(f.root, 'records-snapshot');
  cpSync(f.taskDir, snap, { recursive: true });
  const events = path.join(f.taskDir, 'events.jsonl');
  appendFileSync(events, TORN_LINE);
  crashedOn(f.nana('status', 't1'), events, 'status (torn events)');
  rmSync(f.taskDir, { recursive: true, force: true });
  cpSync(snap, f.taskDir, { recursive: true });
  const rec = path.join(f.taskDir, 'checks', `${tip}.json`);
  writeFileSync(rec, '{"revision":');
  crashedOn(f.nana('status', 't1'), rec, 'status (torn check record)');
});

test('n6. control: a failed build whose pi session file ends in a torn line still has a status and a report (session files are not task records)', T, () => {
  const f = fixture(['build-commit-fail'], { checks: ['true'] });
  f.nana('build', 't1', '--wait');
  const run = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '001-build', 'run.json'), 'utf8'));
  const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '001-build', 'end.json'), 'utf8'));
  assert.notEqual(end.outcome, 'completed', 'fixture: the build did not complete, so classifyBuilds reads its session file');
  assert.ok(run.sessionFile && existsSync(run.sessionFile), `fixture: the session file exists: ${run.sessionFile}`);
  appendFileSync(run.sessionFile, '{"type":"message","timestamp":');
  const r = f.nana('status', 't1');
  assert.equal(r.code, 0, `status tolerates a torn pi session line:\n${r.all}`);
  assert.match(r.all, STATE_LINE, r.all);
  const rep = f.nana('report', 't1');
  assert.equal(rep.code, 0, `report tolerates a torn pi session line:\n${rep.all}`);
});

test('n5. control: a finished check-change (interrupted, recovered, repeated) leaves status with no unfinished hint', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  interruptCheckChange(f);
  assert.equal(f.nana('recover', 't1').code, 0);
  assert.equal(f.nana('check-change', 't1', '--reason', 'finish interrupted approval').code, 0);
  const r = f.nana('status', 't1');
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /proj\/t1: READY-TO-BUILD/, r.all);
  assert.doesNotMatch(r.all, FINISH, `no check-change instruction once it finished:\n${r.all}`);
  const g = fixture([], { checks: ['true'] });
  assert.equal(g.nana('check-change', 't1', '--reason', 'owner approved').code, 0);
  assert.doesNotMatch(g.nana('status', 't1').all, FINISH, 'an uninterrupted check-change leaves no hint');
});
