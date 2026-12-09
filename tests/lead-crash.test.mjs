// D-2 done check: an unusable Lead (not logged in, exit 1; timeout; no DECISION line) stops drive at
// ANY stop, pre-review included, with the Lead's own reason and its record dir; nothing is reviewed,
// built or landed after it. Driving again with a working Lead makes a fresh call at the same stop.
// Run from the checkout root: node --test <this file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture, FAKE_CLAUDE } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 90000 };
const THREAT_BRIEF = '# Add feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists and has no BUG.\n\n## Threat model\n- Harms: feature.txt half-written.\n';
const NOT_LOGGED_IN = 'Not logged in · Please run /login';

// A fake `claude` that fails like the real one in a headless container that is not logged in.
// D2_LEAD: stdout (default; message on stdout, exit 1), stderr (message on stderr only, exit 1), hang.
const BROKEN = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
const mode = process.env.D2_LEAD || 'stdout';
const prompt = readFileSync(0, 'utf8');
appendFileSync(path.join(process.env.FAKE_PI_STATE, 'd2-lead-calls.jsonl'), JSON.stringify({ mode, stop: (/^Stop: (\\S+)/m.exec(prompt) ?? [])[1] ?? null }) + '\\n');
const MSG = ${JSON.stringify(NOT_LOGGED_IN)};
if (mode === 'hang') await new Promise((r) => setTimeout(r, 1e9));
if (mode === 'stderr') process.stderr.write('\\n' + MSG + '\\n'); else process.stdout.write('\\n' + MSG + '\\n');
process.exit(1);
`;

function broken(f, mode = 'stdout') {
  const file = path.join(f.root, 'd2-fake-claude.mjs');
  writeFileSync(file, BROKEN); chmodSync(file, 0o755);
  Object.assign(f.env, { JSTACK_CLAUDE: file, D2_LEAD: mode });
}
const brokenCalls = (f) => { const p = path.join(f.state, 'd2-lead-calls.jsonl'); return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; };
const runNames = (f) => (existsSync(path.join(f.taskDir, 'runs')) ? readdirSync(path.join(f.taskDir, 'runs')) : []);
const reviews = (f) => runNames(f).filter((n) => n.endsWith('review'));
const builds = (f) => runNames(f).filter((n) => n.endsWith('build'));
const leadDirs = (f) => (existsSync(path.join(f.taskDir, 'lead')) ? readdirSync(path.join(f.taskDir, 'lead')).sort() : []);

test('1. pre-review: a Lead that is not logged in stops drive with its reason; nothing is reviewed', T, () => {
  const f = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF });
  broken(f);
  const d = f.nana('drive', 't1');
  assert.equal(brokenCalls(f).length, 1, `one Lead call: ${d.all}`);
  assert.equal(brokenCalls(f)[0].stop, 'pre-review');
  assert.equal(reviews(f).length, 0, `no review was started after an unusable pre-review Lead:\n${d.all}`);
  assert.equal(builds(f).length, 1, 'no further build');
  assert.match(d.all, /drive: stopped/, d.all);
  assert.ok(d.all.includes(NOT_LOGGED_IN), `the stop message carries the Lead's own reason:\n${d.all}`);
  assert.ok(d.all.includes(path.join(f.taskDir, 'lead', leadDirs(f).at(-1))), `the stop message names the Lead record dir:\n${d.all}`);
  assert.equal(f.status().state, 'ready-for-review', 'the task waits at the same stop');
});

test('2. send-back and builder-stopped: the stop message carries the Lead reason (stdout or stderr) and its record dir', T, () => {
  for (const [label, modes, stop, mode] of [
    ['send-back', ['build-bug', 'review-sendback', 'build-fix', 'review-land'], 'send-back', 'stdout'],
    ['builder-stopped', ['build-partial', 'build-ok', 'review-land'], 'builder-stopped', 'stderr'],
  ]) {
    const f = fixture(modes);
    broken(f, mode);
    const d = f.nana('drive', 't1');
    const calls = brokenCalls(f);
    assert.equal(calls.length, 1, `${label}: one Lead call:\n${d.all}`);
    assert.equal(calls[0].stop, stop, label);
    assert.match(d.all, /drive: stopped/, `${label}:\n${d.all}`);
    assert.ok(d.all.includes(NOT_LOGGED_IN), `${label}: the stop message carries the Lead's own reason (${mode}):\n${d.all}`);
    assert.ok(d.all.includes(path.join(f.taskDir, 'lead', leadDirs(f).at(-1))), `${label}: names the Lead record dir:\n${d.all}`);
    assert.equal(builds(f).length, 1, `${label}: no repair build after an unusable Lead`);
  }
});

test('3. pre-review: a Lead that times out or ends with no DECISION line also stops drive before review', T, () => {
  // Timeout: the Lead wall-clock ceiling ends it.
  const h = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF });
  broken(h, 'hang'); h.env.JSTACK_LEAD_SECS = '2';
  const dh = h.nana('drive', 't1');
  assert.equal(brokenCalls(h).length, 1, dh.all);
  assert.equal(reviews(h).length, 0, `timeout: no review was started:\n${dh.all}`);
  assert.match(dh.all, /drive: stopped/, dh.all);
  assert.ok(dh.all.includes(path.join(h.taskDir, 'lead', leadDirs(h).at(-1))), `timeout: names the Lead record dir:\n${dh.all}`);
  // Exit 0 with no DECISION line (the real fake's `garbage` mode prints "Looks fine to me.").
  const g = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF, lead: ['garbage'] });
  const dg = g.nana('drive', 't1');
  assert.equal(g.leadCalls().length, 1, dg.all);
  assert.equal(reviews(g).length, 0, `no DECISION line: no review was started:\n${dg.all}`);
  assert.match(dg.all, /drive: stopped/, dg.all);
  assert.ok(dg.all.includes('Looks fine to me.'), `no DECISION line: the message carries the Lead's first line:\n${dg.all}`);
  assert.ok(dg.all.includes(path.join(g.taskDir, 'lead', leadDirs(g).at(-1))), dg.all);
});

test('4. recovery: after the Lead is fixed, drive makes a fresh pre-review call at the same stop, then reviews', T, () => {
  const f = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF, lead: ['questions'] });
  broken(f);
  f.nana('drive', 't1');
  // The owner logs the Lead in: the working fake replaces the broken one.
  f.env.JSTACK_CLAUDE = FAKE_CLAUDE;
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  const lead = f.leadCalls();
  assert.equal(lead.length, 1, `a fresh pre-review Lead ran after the fix:\n${d.all}`);
  assert.match(lead[0].prompt, /Stop: pre-review/);
  const first = reviews(f)[0];
  assert.ok(first, d.all);
  assert.match(readFileSync(path.join(f.taskDir, 'runs', first, 'review-prompt.md'), 'utf8'), /Questions from the Lead[\s\S]*Q1:/, 'the first review got the pre-review questions');
  assert.equal(f.status().state, 'integrated', d.all);
});

// Origin: D-2, review 002 MUST 1.
test('pre-review BUILD is reused after a failed reviewer launch is repaired', T, () => {
  const f = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF, lead: ['build', 'garbage'] });
  f.nana('build', 't1', '--wait');
  const pi = f.env.JSTACK_PI;
  f.env.JSTACK_PI = path.join(f.root, 'missing-pi');
  const first = f.nana('drive', 't1');
  assert.match(first.all, /reviewer launch failed/, first.all);
  assert.equal(f.leadCalls().length, 1, first.all);
  assert.equal(f.status().state, 'ready-for-review', first.all);
  f.env.JSTACK_PI = pi;
  const retry = f.nana('drive', 't1');
  assert.equal(f.leadCalls().length, 1, `reuse the valid pre-review BUILD:\n${retry.all}`);
  assert.equal(retry.code, 0, retry.all);
  assert.equal(builds(f).length, 1, 'pre-review BUILD is not carried out');
  assert.equal(f.status().state, 'integrated', retry.all);
});

test('5. negative control (passes at base): a working pre-review Lead behaves as today', T, () => {
  // REVIEW with questions: the questions reach the first review and the run lands.
  const q = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF, lead: ['questions'] });
  const dq = q.nana('drive', 't1');
  assert.equal(dq.code, 0, dq.all);
  assert.equal(q.leadCalls().length, 1, dq.all);
  assert.match(readFileSync(path.join(q.taskDir, 'runs', reviews(q)[0], 'review-prompt.md'), 'utf8'), /Questions from the Lead/);
  assert.equal(q.status().state, 'integrated', dq.all);
  // A valid decision this stop does not carry out (BUILD) is logged and review goes on without questions, as today.
  const b = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF, lead: ['build'] });
  const db = b.nana('drive', 't1');
  assert.equal(db.code, 0, db.all);
  assert.equal(b.leadCalls().length, 1, db.all);
  assert.match(db.all, /decided BUILD/, db.all);
  assert.doesNotMatch(db.all, /drive: stopped/, db.all);
  assert.equal(builds(b).length, 1, 'BUILD at pre-review is not carried out');
  assert.equal(b.status().state, 'integrated', db.all);
});
