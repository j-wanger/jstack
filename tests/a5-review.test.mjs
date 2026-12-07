// Done check for jstack A-5: fixes for the acceptance batch's independent review (A-1 plan check and
// row briefs; A-3 harm cases enforced at acceptance). Run from a jstack checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const P = path.join(process.cwd(), 'tests', 'fixtures', 'outcomes');
const H = path.join(process.cwd(), 'tests', 'a3-fixture');
const BIN = path.join(process.cwd(), 'bin', 'jstack.mjs');
const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };
const COMPLETE = readFileSync(path.join(P, 'plan-complete.md'), 'utf8');
const tmp = (name, text) => { const f = path.join(mkdtempSync(path.join(tmpdir(), 'a5-')), name); writeFileSync(f, text); return f; };
function check(planText) {
  const r = spawnSync(process.execPath, [BIN, 'plan', 'check', tmp('plan.md', planText), '--request', path.join(P, 'request.md'), '--json'], { encoding: 'utf8' });
  const j = JSON.parse(r.stdout);
  return j.problems;
}
const about = (problems, id) => problems.filter((p) => p.id === id || (p.text ?? '').includes(id));

test('an outcome served by no plan row is reported (empty cell, or only outcome ids)', () => {
  const row = '| `sh /checks/seam.sh` | front | P1 |';
  for (const cell of ['', 'O4', 'O1']) {
    const ps = check(COMPLETE.replace(row, `| \`sh /checks/seam.sh\` | front | ${cell} |`));
    assert.ok(about(ps, 'O4').length >= 1, `plan-rows "${cell}": no problem names O4: ${JSON.stringify(ps)}`);
  }
});

test('builder-only evidence is caught however the builder is named', () => {
  for (const by of ['the builder', "builder's test", 'builder-run']) {
    const ps = check(COMPLETE.replace('| `sh /checks/seam.sh` | front | P1 |', `| \`sh /checks/seam.sh\` | ${by} | P1 |`));
    assert.ok(ps.some((p) => p.kind === 'no-independent-evidence' && p.id === 'O4'), `by "${by}" passed: ${JSON.stringify(ps)}`);
  }
});

test('a cut needs a real reason, not a placeholder', () => {
  for (const reason of ['-', 'tbd', 'n/a']) {
    const ps = check(COMPLETE.replace('"Start with the iPhone camera." -> P1', `"Start with the iPhone camera." -> cut: ${reason}`));
    assert.ok(ps.some((p) => p.kind === 'uncovered-sentence' && p.text === 'Start with the iPhone camera.'), `cut "${reason}" counted as covered`);
  }
});

test('a malformed outcome id is reported, not dropped', () => {
  const ps = check(COMPLETE.replace('| O4 |', '| O4a |').replace('-> O4', '-> P1'));
  assert.ok(about(ps, 'O4a').length >= 1, JSON.stringify(ps));
});

const BRIEF = (outcomes) => `# Camera\n\n## Purpose\nCamera.\n\n## Acceptance\n- feature.txt exists.\n\n## Outcomes\n${outcomes}`;
const O1 = '- O1: "Show live tips while I frame a shot." Journey: launch; open the camera; a tip appears.\n';
const O4W = '"Later I want to plug in a Canon or Sony camera, so don\'t block that."';
test('start refuses a brief that carries an outcome only under a not-in-scope subsection, and --plan without --row', T, () => {
  const plan = tmp('plan.md', COMPLETE);
  assert.throws(() => fixture(['build-ok'], { extra: ['--plan', plan, '--row', 'P1'], brief: BRIEF(O1 + `\n### Not in scope\n- O4 ${O4W} is not in scope for this task.\n`) }), /O4/);
  assert.throws(() => fixture(['build-ok'], { extra: ['--plan', plan], brief: BRIEF(O1) }), /--row/);
  const ok = fixture(['build-ok'], { extra: ['--plan', plan, '--row', 'P1'], brief: BRIEF(O1 + `- O4: ${O4W} Journey: the camera source sits behind one interface.\n`) });
  assert.equal(ok.start.code, 0, ok.start.all);
});

const judge = (dir, name) => { const f = path.join(dir, `judge-${name}.mjs`); copyFileSync(path.join(H, `judge-${name}.mjs`), f); copyFileSync(path.join(H, 'clean.json'), path.join(dir, 'clean.json')); return f; };
const landed = (f) => existsSync(path.join(f.taskDir, 'integrated.json'));

test('a harm case that was never run blocks landing, even when the build is started by hand', T, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'a5-h-'));
  const j = judge(dir, 'always-pass');
  const f = fixture(['build-ok', 'review-land'], { extra: ['--done', `node ${j}`, '--harm', `node ${j} ${H}/inner-ring.json`] });
  f.nana('build', 't1', '--wait');
  f.nana('drive', 't1');
  assert.equal(landed(f), false, 'landed although its harm case never ran');
});

test('check-change re-runs the harm cases: a judge swapped for one that cannot fail does not land', T, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'a5-h-'));
  const j = judge(dir, 'both-sides');
  const f = fixture(['build-ok', 'review-land'], { extra: ['--done', `node ${j}`, '--harm', `node ${j} ${H}/inner-ring.json`] });
  assert.doesNotMatch(f.nana('gate', 't1').all, /cannot fail on harm/i);
  assert.equal(f.nana('build', 't1', '--wait').code, 0); // the harm gate already passed; the build is done
  copyFileSync(path.join(H, 'judge-always-pass.mjs'), j);
  assert.equal(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: "swap"').code, 0);
  f.nana('drive', 't1');
  assert.equal(landed(f), false, 'landed on a re-pinned judge that cannot fail on the harm');
  assert.match(f.nana('status', 't1').all, /cannot fail on harm/i);
});

test('start refuses a harm case whose known-bad input file does not exist', T, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'a5-h-'));
  const j = judge(dir, 'both-sides');
  assert.throws(() => fixture(['build-ok'], { extra: ['--done', `node ${j}`, '--harm', `node ${j} ${dir}/missing-bad.json`] }), /missing-bad\.json/);
});
