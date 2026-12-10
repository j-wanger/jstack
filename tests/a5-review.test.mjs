// Done check for jstack A-5: fixes for the acceptance batch's independent review (A-1 plan check and
// row briefs; A-3 harm cases enforced at acceptance). Run from a jstack checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { runHarms, harmProblems } from '../lib/harm.mjs';
import { validateHarmInputs } from '../lib/task-checks.mjs';
import { rowOutcomes } from '../lib/plan.mjs';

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

// Origin: A-5, review 002. The review probe's five MUSTs and their negative cases.
test('review 002: missing bare input is refused at start and is not a runtime rejection', T, async () => {
  const j = tmp('judge.mjs', `import { readFileSync } from 'node:fs'; readFileSync(process.argv[2]); process.exit(1);`);
  assert.throws(() => fixture(['build-ok'], { extra: ['--done', `node ${j}`, '--harm', `node ${j} BAD_INPUT`] }), /BAD_INPUT/);
  const f = fixture(['build-ok']);
  const record = JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
  record.checks = [`node ${j}`]; record.doneChecks = record.checks; record.harmCases = [`node ${j} BAD_INPUT`];
  const paths = { dir: f.taskDir, lock: path.join(f.taskDir, 'lock') };
  await runHarms({ record, paths });
  assert.ok(harmProblems({ record, paths }).length, 'ENOENT must not count as rejection');
});

test('review 004: only the first non-option operand declares the input', () => {
  const bad = tmp('bad-input', '{}');
  for (const arg of ['https://example.invalid/bad', '--out=result.json', 'v1.2']) {
    assert.doesNotThrow(() => validateHarmInputs(['node judge.mjs'], [`node judge.mjs ${bad} ${arg}`], tmpdir()), arg);
  }
  assert.doesNotThrow(() => validateHarmInputs(['node judge.mjs'], ['node judge.mjs https://example.invalid/bad'], tmpdir()));
});

test('review 002: ignored input present at start survives later detached base trials', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  writeFileSync(path.join(f.repo, '.gitignore'), 'BAD_INPUT\n');
  writeFileSync(path.join(f.repo, 'BAD_INPUT'), 'known bad');
  f.g('add', '.gitignore'); f.g('commit', '-qm', 'ignore fixture input');
  const j = tmp('judge.mjs', `import { readFileSync } from 'node:fs'; if (!process.argv[2]) process.exit(0); console.log(readFileSync(process.argv[2], 'utf8')); process.exit(1);`);
  const started = f.nana('start', '--playbook', 'none', '--repo', f.repo, '--brief', f.brief, '--id', 't2', '--no-data', 'fixture', '--done', `node ${j}`, '--check', 'test -f feature.txt', '--harm', `node ${j} BAD_INPUT`);
  assert.equal(started.code, 0, started.all);
  const gate = f.nana('gate', 't2');
  assert.match(gate.all, /known bad/, gate.all);
  assert.doesNotMatch(gate.all, /ENOENT/);
  assert.equal(f.nana('build', 't2', '--wait').code, 0);
  assert.equal(f.nana('check-change', 't2', '--reason', 'review 002 rerun').code, 0);
  f.nana('drive', 't2');
  assert.equal(existsSync(path.join(f.root, 'records', 'proj', 't2', 'integrated.json')), true);
});

test('review 002: binding future constraints and outermost exclusion boundaries', () => {
  const p = tmp('plan.md', COMPLETE);
  const checkBrief = (heading) => rowOutcomes(p, 'P1', BRIEF(O1 + heading + `- O4: ${O4W}\n`));
  assert.doesNotThrow(() => checkBrief('### Out of scope for v1 but must not block\n'));
  assert.throws(() => checkBrief('### Not in scope\n#### Not in scope for this release\nexcluded\n#### Future ideas\n'), /O4/);
  assert.throws(() => checkBrief('### Not in scope\n'), /O4/);
  for (const heading of ['', '### O4 Future imports\n', '### Scope\n#### Not in scope\nexcluded\n#### Constraint\n']) assert.doesNotThrow(() => checkBrief(heading));
});

// Origin: A-5, review 004. Missing-input diagnostics are not evidence of rejection.
test('review 004: missing named inputs cannot pass via a custom ENOENT message', T, async () => {
  const j = tmp('judge.mjs', `import { readFileSync } from 'node:fs'; try { readFileSync(process.argv[2]); } catch { console.error('Cannot load test input ENOENT'); process.exit(2); } process.exit(1);`);
  const f = fixture(['build-ok']);
  const paths = { dir: f.taskDir, lock: path.join(f.taskDir, 'run.lock') };
  for (const arg of ['missing-export.json', 'MISSING_EXPORT']) {
    assert.throws(() => fixture(['build-ok'], { extra: ['--done', `node ${j}`, '--harm', `node ${j} ${arg}`] }), new RegExp(arg));
    const record = { ...JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8')), checks: [`node ${j}`], doneChecks: [`node ${j}`], harmCases: [`node ${j} ${arg}`] };
    const h = await runHarms({ record, paths });
    assert.equal(h.results[0].exit, null);
    assert.ok(harmProblems({ record, paths }).length);
  }
});

// Origin: A-5, review 004. A manifest must retain its sibling-path meaning.
test('review 004: manifest operands stay in place through detached trials and input changes change the key', T, async () => {
  const f = fixture(['build-ok']);
  const j = tmp('judge.mjs', `import { readFileSync } from 'node:fs'; import path from 'node:path'; const arg=process.argv[2]; const data=JSON.parse(readFileSync(arg)); console.log(readFileSync(path.resolve(path.dirname(arg),data.companion),'utf8')); process.exit(1);`);
  writeFileSync(path.join(f.repo, 'manifest.json'), '{"companion":"payload.txt"}');
  writeFileSync(path.join(f.repo, 'payload.txt'), 'bad payload');
  f.g('add', 'manifest.json', 'payload.txt'); f.g('commit', '-qm', 'manifest and companion');
  const started = f.nana('start', '--playbook', 'none', '--repo', f.repo, '--brief', f.brief, '--id', 't2', '--no-data', 'fixture', '--done', `node ${j}`, '--check', 'test -f feature.txt', '--harm', `node ${j} manifest.json`);
  assert.equal(started.code, 0, started.all);
  const dir = path.join(f.root, 'records', 'proj', 't2');
  const record = JSON.parse(readFileSync(path.join(dir, 'task.json'), 'utf8'));
  const paths = { dir, lock: path.join(dir, 'run.lock') };
  const base = await runHarms({ record, paths });
  assert.equal(base.results[0].command, `node ${j} manifest.json`);
  assert.match(base.results[0].tail, /bad payload/);
  assert.deepEqual(harmProblems({ record, paths }), []);
  const detached = await runHarms({ record, paths, isolated: true });
  assert.match(detached.results[0].tail, /bad payload/);
  assert.deepEqual(harmProblems({ record, paths }), []);
  writeFileSync(path.join(f.repo, 'manifest.json'), '{}');
  const changed = await runHarms({ record, paths, isolated: true });
  assert.notDeepEqual(changed.key, base.key);
  assert.equal(changed.results[0].exit, null);
  assert.ok(harmProblems({ record, paths }).length);
});

test('review 002: compound producer names are not the task builder', () => {
  for (const by of ['front', 'reviewer', "CI (runs builder's suite)", 'build service', 'rebuild script', 'image-builder CI job']) {
    assert.deepEqual(check(COMPLETE.replace('| `sh /checks/seam.sh` | front | P1 |', `| \`sh /checks/seam.sh\` | ${by} | P1 |`)), [], by);
  }
  for (const by of ['builder', 'the builder', "builder's test", 'builder-run']) {
    assert.ok(check(COMPLETE.replace('| `sh /checks/seam.sh` | front | P1 |', `| \`sh /checks/seam.sh\` | ${by} | P1 |`)).some(p => p.kind === 'no-independent-evidence' && p.id === 'O4'), by);
  }
});
