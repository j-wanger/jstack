// Origin: A-1
// Done check for jstack A-1: owner outcomes become journeys with evidence, every request sentence is
// covered or cut, and a brief carries its plan row's outcomes. Run from a jstack checkout.
// Fixture: a request and plans rewritten into run 6b's shape (not the owner's words). The expected
// problems are written by hand from the fixture, not computed by jstack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const F = path.join(process.cwd(), 'tests', 'fixtures', 'outcomes');
const BIN = path.join(process.cwd(), 'bin', 'jstack.mjs');
const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 120000 };
const REQ = path.join(F, 'request.md');
const COMPLETE = readFileSync(path.join(F, 'plan-complete.md'), 'utf8');

function check(planText, request = REQ) {
  const dir = mkdtempSync(path.join(tmpdir(), 'a1-'));
  const plan = path.join(dir, 'plan.md');
  writeFileSync(plan, planText);
  const r = spawnSync(process.execPath, [BIN, 'plan', 'check', plan, '--request', request, '--json'], { encoding: 'utf8' });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* reported below */ }
  assert.ok(j && Array.isArray(j.problems), `stage: plan check --json gave no problems list (exit ${r.status}): ${r.stdout}${r.stderr}`);
  assert.equal(r.status, j.ok ? 0 : 1, 'exit code follows ok');
  return j;
}
const kinds = (j) => j.problems.map((p) => p.kind).sort();

test('a run-6b-shaped plan: reports exactly the hand-listed uncovered sentences and the missing Outcomes table', () => {
  const j = check(readFileSync(path.join(F, 'plan-run6b-shaped.md'), 'utf8'));
  assert.equal(j.ok, false);
  const uncovered = j.problems.filter((p) => p.kind === 'uncovered-sentence').map((p) => p.text).sort();
  assert.deepEqual(uncovered, ["Later I want to plug in a Canon or Sony camera, so don't block that.", 'Save my edits and let me reopen them later.'].sort());
  assert.ok(j.problems.some((p) => p.kind === 'missing-outcomes'), 'the missing Outcomes table is reported');
});

test('a complete plan passes, and a sentence marked cut with a reason counts as covered', () => {
  assert.deepEqual(check(COMPLETE).problems, []);
  const cut = COMPLETE.replace('"Start with the iPhone camera." -> P1', '"Start with the iPhone camera." -> cut: the owner moved it to the next plan');
  assert.deepEqual(check(cut).problems, []);
});

const MUTANTS = [
  ['a coverage line removed', (s) => s.replace('- "Start with the iPhone camera." -> P1\n', ''), 'uncovered-sentence', (p) => p.text === 'Start with the iPhone camera.'],
  ['a journey emptied', (s) => s.replace(/\| O2 \| (.*?) \| launch;[^|]*\|/, '| O2 | $1 |  |'), 'no-journey', (p) => p.id === 'O2'],
  ['an evidence cell emptied', (s) => s.replace('| step 4: `sh /checks/tips.sh` |', '|  |'), 'no-evidence', (p) => p.id === 'O1'],
  ['the only evidence producer is the builder', (s) => s.replace('| `sh /checks/seam.sh` | front | P1 |', '| `sh /checks/seam.sh` | builder | P1 |'), 'no-independent-evidence', (p) => p.id === 'O4'],
  ['a coverage line names a row that does not exist', (s) => s.replace('"Start with the iPhone camera." -> P1', '"Start with the iPhone camera." -> P9'), 'unknown-id', (p) => p.id === 'P9'],
  ["an outcome's words are not the owner's", (s) => s.replace('| O3 | Let me save a look as a style and apply it to another photo. |', '| O3 | Let me save a look and apply it to any photo. |'), 'not-verbatim', (p) => p.id === 'O3'],
];
for (const [name, mutate, kind, which] of MUTANTS) {
  test(`one-element mutant gives exactly its own problem: ${name}`, () => {
    const text = mutate(COMPLETE);
    assert.notEqual(text, COMPLETE, 'stage: fixture mutation did not apply');
    const j = check(text);
    assert.deepEqual(kinds(j), [kind], JSON.stringify(j.problems));
    assert.ok(which(j.problems[0]), JSON.stringify(j.problems[0]));
  });
}

const BRIEF = (extra) => `# Editing\n\n## Purpose\nEdit photos.\n\n## Acceptance\n- feature.txt exists and has no BUG.\n${extra}`;
test('start refuses a brief that drops an outcome its plan row serves, and accepts one that carries it verbatim', T, () => {
  const plan = path.join(mkdtempSync(path.join(tmpdir(), 'a1p-')), 'plan.md');
  // This case isolates outcome carrying, not dependency readiness (covered by G-1a).
  writeFileSync(plan, COMPLETE.replace('| edit test | P1 |', '| edit test | none |'));
  assert.throws(() => fixture(['build-ok'], { extra: ['--plan', plan, '--row', 'P2'], brief: BRIEF('') }), /O2/, 'a brief without O2 started');
  const ok = fixture(['build-ok'], { extra: ['--plan', plan, '--row', 'P2'], brief: BRIEF('\n## Outcomes\n- O2: "Save my edits and let me reopen them later." Journey: launch; open a photo; edit; save; quit; relaunch; reopen.\n') });
  assert.equal(ok.start.code, 0, ok.start.all);
});
