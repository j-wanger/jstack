// Origin: E-1
// E-1 done check: clearer crashes. (a) a torn check/gate record still crashes, and the crash names the
// offending file; (b) the interrupted check-change error names the action that recovers it (repeat
// `jstack check-change <task> --reason ...`), not "reload the task"; (c) an unusable Lead's stop message
// carries the last few non-empty lines of its combined output (bounded), with terminal control
// characters removed. Run from the checkout root: node --test <this file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 90000 };
const TORN = '{"at":"2026-12-07T00:00:00Z","kind":';
const PARSE_REASON = 'Unexpected end of JSON input'; // JSON.parse's reason for every torn file below
const recordFiles = (f) => readdirSync(path.join(f.taskDir, 'checks')).filter((n) => n.endsWith('.record.json'));
// A crash, not a fallback: non-zero exit and no pass reported.
const crashed = (r, label, reason = PARSE_REASON) => {
  assert.notEqual(r.code, 0, `${label}: still crashes (no fallback):\n${r.all}`);
  assert.doesNotMatch(r.all, /checks PASS/, `${label}: no checks were reported as passing:\n${r.all}`);
  assert.ok(r.all.includes(reason), `${label}: the underlying reason is kept:\n${r.all}`);
};

// ---------- (a) strict parsing names the offending record ----------

test('a1. torn events.jsonl of this task: check crashes and names that file', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  const events = path.join(f.taskDir, 'events.jsonl');
  appendFileSync(events, TORN);
  const r = f.nana('check', 't1');
  crashed(r, 'own torn events');
  assert.ok(r.all.includes(events), `the crash names the torn file ${events}:\n${r.all}`);
});

test('a2. torn check record (.record.json): check crashes and names that file', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  const rec = path.join(f.taskDir, 'checks', recordFiles(f)[0]);
  writeFileSync(rec, '{"revision":');
  const r = f.nana('check', 't1');
  crashed(r, 'torn check record');
  assert.ok(r.all.includes(rec), `the crash names the torn file ${rec}:\n${r.all}`);
});

test('a3. torn gate.json: drive stops before building and names that file', T, () => {
  const f = fixture(['build-ok', 'review-land'], { extra: ['--playbook', 'feature'] });
  assert.equal(f.nana('gate', 't1').code, 0);
  const gate = path.join(f.taskDir, 'gate.json');
  writeFileSync(gate, '{"revision":');
  const d = f.nana('drive', 't1');
  assert.notEqual(d.code, 0, `still crashes:\n${d.all}`);
  assert.equal(f.calls().length, 0, `nothing was built on a torn gate record:\n${d.all}`);
  assert.ok(d.all.includes(PARSE_REASON), `the parser's reason is kept:\n${d.all}`);
  assert.ok(d.all.includes(gate), `the crash names the torn file ${gate}:\n${d.all}`);
});

test('a4. torn events.jsonl of another task in the project (reuse scan): check crashes and names that file', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  const foreign = path.join(f.root, 'records', 'proj', 'earlier');
  mkdirSync(path.join(foreign, 'checks'), { recursive: true });
  copyFileSync(path.join(f.taskDir, 'checks', recordFiles(f)[0]), path.join(foreign, 'checks', 'old.record.json'));
  const events = path.join(foreign, 'events.jsonl');
  writeFileSync(events, TORN);
  const r = f.nana('check', 't1');
  crashed(r, 'foreign torn events');
  assert.ok(r.all.includes(events), `the crash names the other task's torn file ${events}:\n${r.all}`);
});

test('a5. negative control (passes at base): a missing log in another task already crashes with its path; clean records check fine', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  const foreign = path.join(f.root, 'records', 'proj', 'earlier');
  mkdirSync(path.join(foreign, 'checks'), { recursive: true });
  copyFileSync(path.join(f.taskDir, 'checks', recordFiles(f)[0]), path.join(foreign, 'checks', 'old.record.json'));
  const r = f.nana('check', 't1');
  crashed(r, 'foreign missing events', 'ENOENT');
  assert.ok(r.all.includes(path.join(foreign, 'events.jsonl')), r.all);
  const g = fixture([], { checks: ['true'] });
  assert.equal(g.nana('check', 't1').code, 0);
  const again = g.nana('check', 't1');
  assert.equal(again.code, 0, again.all);
  assert.match(again.all, /checks PASS/, again.all);
});

// ---------- (b) interrupted check-change names its recovery ----------

// Kill check-change after its event is appended but before task.json is published (D-1 review probe).
function interruptCheckChange(f) {
  const file = path.join(f.root, 'e1-interrupt.mjs');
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

// Origin: E-1 review run 002, MUST 1: live still-locked check-change probe.
test('b0. interrupted check-change with its lock held names recover and the follow-up check-change', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  interruptCheckChange(f);
  const r = f.nana('check', 't1');
  assert.notEqual(r.code, 0, `check still refuses:\n${r.all}`);
  assert.match(r.all, /jstack recover proj\/t1\b/, r.all);
  assert.match(r.all, /jstack check-change proj\/t1\b[^\n]*--reason/, r.all);
});

test('b1. interrupted check-change: the check error names repeating check-change, not "reload the task"', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  interruptCheckChange(f);
  f.nana('recover', 't1');
  const r = f.nana('check', 't1');
  assert.notEqual(r.code, 0, `check still refuses:\n${r.all}`);
  assert.doesNotMatch(r.all, /reload the task/i, `the misleading instruction is gone:\n${r.all}`);
  assert.match(r.all, /jstack check-change \S*t1\b[^\n]*--reason/, `the error names the recovery command (jstack check-change <task> --reason ...):\n${r.all}`);
});

test('b2. negative control (passes at base): recover, repeat check-change, then check succeeds', T, () => {
  const f = fixture([], { checks: ['true'] });
  assert.equal(f.nana('check', 't1').code, 0);
  interruptCheckChange(f);
  assert.equal(f.nana('recover', 't1').code, 0);
  assert.equal(f.nana('check-change', 't1', '--reason', 'finish interrupted approval').code, 0);
  const r = f.nana('check', 't1');
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /checks PASS/, r.all);
});

// ---------- (c) Lead stop message: last lines, sanitized, bounded ----------

const NOT_LOGGED_IN = 'Not logged in · Please run /login';
// c4's last line is arbitrary text, so a fix that picks lines by a known phrase instead of position fails.
const LAST_LINE = 'fatal: e1-sentinel-7f3a quota for this org is spent';
// E1_LEAD modes: warn (stdout warning, then ANSI-colored message, exit 1); split (warning on stdout,
// message on stderr only); ansi (one line with ESC, BEL and a bare CR); noise (40 long lines, then LAST_LINE).
const BROKEN = `#!/usr/bin/env node
const mode = process.env.E1_LEAD;
const RED = '\\u001b[31m', OFF = '\\u001b[0m', MSG = ${JSON.stringify(NOT_LOGGED_IN)}, LAST = ${JSON.stringify(LAST_LINE)};
if (mode === 'warn') process.stdout.write('warning: something harmless\\n' + RED + MSG + OFF + '\\n');
if (mode === 'split') { process.stdout.write('warning: something harmless\\n'); process.stderr.write(RED + MSG + OFF + '\\n'); }
if (mode === 'ansi') process.stdout.write('\\u001b[1;31m' + MSG + '\\u0007 progress 10%\\rprogress 100%' + OFF + '\\n');
if (mode === 'noise') { for (let i = 1; i <= 40; i++) process.stdout.write('noise-' + String(i).padStart(2, '0') + ' ' + 'x'.repeat(100) + '\\n'); process.stdout.write(LAST + '\\n'); }
process.exit(1);
`;
function broken(f, mode) {
  const file = path.join(f.root, 'e1-fake-claude.mjs');
  writeFileSync(file, BROKEN); chmodSync(file, 0o755);
  Object.assign(f.env, { JSTACK_CLAUDE: file, E1_LEAD: mode });
}
// The stop message: from "drive: stopped" up to the summary line drive prints after it.
const stopMessage = (d) => {
  const at = d.all.indexOf('drive: stopped');
  assert.ok(at >= 0, `drive stopped:\n${d.all}`);
  const rest = d.all.slice(at);
  const end = rest.indexOf('\nsummary:');
  return end >= 0 ? rest.slice(0, end) : rest;
};
const leadDir = (f) => { const p = path.join(f.taskDir, 'lead'); return existsSync(p) ? path.join(p, readdirSync(p).sort().at(-1)) : null; };
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f]/; // C0 controls (and DEL) except newline

test('c1. builder-stopped: a warning line before the ANSI-colored "Not logged in" does not hide it; no ESC', T, () => {
  const f = fixture(['build-partial', 'build-ok', 'review-land']);
  broken(f, 'warn');
  const d = f.nana('drive', 't1');
  const m = stopMessage(d);
  assert.ok(m.includes('Not logged in'), `the actionable line is in the stop message:\n${m}`);
  assert.ok(!m.includes('\u001b'), `no ESC in the stop message: ${JSON.stringify(m)}`);
  assert.ok(m.includes(leadDir(f)), `still names the Lead record dir:\n${m}`);
  assert.notEqual(d.code, 0, d.all);
});

test('c2. builder-stopped: message on stderr only, after a stdout warning, still reaches the stop message', T, () => {
  const f = fixture(['build-partial', 'build-ok', 'review-land']);
  broken(f, 'split');
  const d = f.nana('drive', 't1');
  const m = stopMessage(d);
  assert.ok(m.includes('Not logged in'), `the stderr line is in the stop message:\n${m}`);
  assert.ok(!m.includes('\u001b'), `no ESC in the stop message: ${JSON.stringify(m)}`);
});

test('c3. terminal control characters (ESC, BEL, bare CR) are removed from the stop message', T, () => {
  const f = fixture(['build-partial', 'build-ok', 'review-land']);
  broken(f, 'ansi');
  const d = f.nana('drive', 't1');
  const m = stopMessage(d);
  assert.ok(m.includes('Not logged in'), m);
  assert.doesNotMatch(m, CONTROL, `no control characters in the stop message: ${JSON.stringify(m)}`);
});

test('c4. long output: the last lines are shown, the first are not, and the message stays bounded', T, () => {
  const f = fixture(['build-partial', 'build-ok', 'review-land']);
  broken(f, 'noise');
  const d = f.nana('drive', 't1');
  const m = stopMessage(d);
  assert.ok(m.includes(LAST_LINE), `the last line is shown:\n${m}`);
  assert.ok(!m.includes('noise-01'), `the first line of a long output is not shown:\n${m}`);
  assert.ok(m.length - leadDir(f).length < 1500, `the stop message is bounded (${m.length} chars):\n${m}`);
});

test('c5. negative control (passes at base): a single-line reason and a no-DECISION output still appear', T, () => {
  const f = fixture(['build-partial', 'build-ok', 'review-land']);
  const file = path.join(f.root, 'e1-plain.mjs');
  writeFileSync(file, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(NOT_LOGGED_IN + '\n')}); process.exit(1);\n`); chmodSync(file, 0o755);
  f.env.JSTACK_CLAUDE = file;
  const d = f.nana('drive', 't1');
  assert.ok(stopMessage(d).includes(NOT_LOGGED_IN), d.all);
  assert.equal(d.code, 1, d.all);
  const g = fixture(['build-partial', 'build-ok', 'review-land'], { lead: ['garbage'] });
  const dg = g.nana('drive', 't1');
  assert.ok(stopMessage(dg).includes('Looks fine to me.'), dg.all);
  // Sanitizing is for display only: the Lead's recorded output keeps its bytes.
  const a = fixture(['build-partial', 'build-ok', 'review-land']);
  broken(a, 'ansi');
  a.nana('drive', 't1');
  const raw = readFileSync(path.join(leadDir(a), 'output.md'), 'utf8');
  assert.ok(raw.includes('\u001b[1;31m') && raw.includes('\u0007'), `output.md keeps the raw text: ${JSON.stringify(raw)}`);
});
