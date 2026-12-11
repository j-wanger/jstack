// Done check for jstack A-3: a harm case runs a declared done check on a known-bad output the Front made;
// the gate stops a task whose done check passes that bad output. Run from a jstack checkout.
// Fixture: tiny mask images as JSON; the Front made inner-ring.json (a dark ring just inside the mask edge,
// the run 6b halo pattern) and clean.json, and wrote three judges. Expected exits were checked by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const F = path.join(process.cwd(), 'tests', 'a3-fixture');
const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };
const judge = (name) => `node ${F}/judge-${name}.mjs`;
const BAD = path.join(F, 'inner-ring.json');
const start = (name, extra = []) => fixture(['build-ok', 'review-land'], { extra: ['--done', judge(name), '--harm', `${judge(name)} ${BAD}`, ...extra] });

test('a judge that passes everything is stopped at the gate, naming the harm case', T, () => {
  const f = start('always-pass');
  const g = f.nana('gate', 't1');
  assert.match(g.all, /cannot fail on harm/i, g.all);
  assert.ok(g.all.includes(BAD), 'the stop names the harm case');
  f.nana('drive', 't1');
  assert.equal(f.calls().length, 0, 'a build ran although the done check cannot fail on the harm');
});

test("a port of run 6b's outward-only halo metric passes the inner-ring image, so the gate refuses it", T, () => {
  const f = start('outward-only');
  const g = f.nana('gate', 't1');
  assert.match(g.all, /cannot fail on harm/i, g.all);
  assert.equal(existsSync(path.join(f.taskDir, 'integrated.json')), false);
});

test('a judge that measures both sides of the edge refuses the inner ring: the gate passes, the task lands, SUMMARY lists the harm result', T, () => {
  const f = start('both-sides');
  const g = f.nana('gate', 't1');
  assert.doesNotMatch(g.all, /cannot fail on harm/i, g.all);
  f.nana('drive', 't1');
  assert.equal(existsSync(path.join(f.taskDir, 'integrated.json')), true, 'the task did not land');
  const s = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  assert.ok(s.includes('inner-ring.json'), 'SUMMARY does not list the harm case');
  assert.match(s.slice(s.indexOf('inner-ring.json') - 300, s.indexOf('inner-ring.json') + 300), /harm/i);
});

test('start refuses shell suffixes that fake rejection of known-bad output', T, () => {
  for (const suffix of ['; exit 1', ' && false']) {
    assert.throws(() => fixture(['build-ok'], { extra: ['--done', judge('always-pass'), '--harm', `${judge('always-pass')} ${BAD}${suffix}`] }), /harm case must begin with a declared done-check command|shell operator/i);
  }
});

test('start refuses a harm case that does not begin with a declared done-check command', T, () => {
  assert.throws(() => fixture(['build-ok'], { extra: ['--done', judge('both-sides'), '--harm', `false ${BAD}`] }), /declared done-check command/i);
});

test('a feature start needs a harm case or a stated reason, and SUMMARY shows the reason', T, () => {
  // Called directly, not through the test helper, which may add a default exemption for older tests.
  const h = fixture(['build-ok'], { extra: ['--done', judge('both-sides'), '--harm', `${judge('both-sides')} ${BAD}`] });
  const r = h.nana('start', '--repo', h.repo, '--brief', h.brief, '--id', 't2', '--no-min-cases', 'existing harm fixture', '--no-data', 'fixture', '--done', judge('both-sides'), '--check', 'test -f feature.txt', '--playbook', 'feature');
  assert.notEqual(r.code, 0, 'a feature start with neither --harm nor --no-harm was accepted');
  assert.match(r.all, /harm/i);
  const f = fixture(['build-ok', 'review-land'], { extra: ['--done', judge('both-sides'), '--playbook', 'feature', '--no-harm', 'B3-NOHARM-REASON the output is a log line'] });
  f.nana('drive', 't1');
  assert.ok(readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8').includes('B3-NOHARM-REASON'), 'SUMMARY does not show the --no-harm reason');
});
