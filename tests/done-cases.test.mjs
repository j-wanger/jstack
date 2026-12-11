import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { caseDecision, countCases, countBufferCases, sumCases, caseProblem } from '../lib/done-cases.mjs';
import { fixture } from './helpers.mjs';

// Origin: C brief, Declare minimums and threat model.
test('case decisions reject omissions, conflicts and malformed counts', () => {
  for (const p of ['feature', 'bug-fix']) assert.throws(() => caseDecision(undefined, undefined, p), /--min-cases.*--no-min-cases/);
  for (const min of ['pos=0,neg=0', 'pos=-1,neg=2', 'pos=1.5,neg=2', 'pos=3', 'pos=9007199254740992,neg=1']) assert.throws(() => caseDecision(min, undefined, 'none'));
  assert.throws(() => caseDecision('pos=1,neg=0', 'why', 'none'));
  assert.throws(() => caseDecision(undefined, ' ', 'none'));
  assert.deepEqual(caseDecision('pos=0,neg=2', undefined, 'feature'), { pos: 0, neg: 2 });
  assert.equal(caseDecision(undefined, undefined, 'refactor'), null);
});

test('anchored case lines retain outcomes, exclude suite entries, and sum one run', () => {
  const cases = countCases(' ok [pos] acts\nFAIL [neg] refuses\nnot ok [pos]\nOK [pos]\nok [positive]\nFAIL [pos] acts\n');
  assert.deepEqual(cases, { pos: { ok: 1, FAIL: 1 }, neg: { ok: 0, FAIL: 1 } });
  const total = sumCases([{ cases }, { cases }], [{ role: 'done' }, { role: 'suite' }]);
  assert.deepEqual(total, cases);
  assert.equal(caseProblem(total, { pos: 2, neg: 1 }), null);
  assert.match(caseProblem(total, { pos: 3, neg: 2 }), /2 \[pos\].*1 \[neg\].*pos=3, neg=2/);
});

// Origin: review 003 MUST 1 and Lead build 3 instruction: bounded Buffer decoding.
test('Buffer counting matches string counting across line endings and long non-case lines', () => {
  for (const log of [
    '', 'ok [pos] final', 'FAIL [neg] final\r\n',
    '\t ok [pos] first\r\nFAIL [neg] second\r\nok [neg] final',
    `${'x'.repeat(200000)}\nok [pos] after long line\nFAIL [neg] final`,
    `ok [pos] ${'x'.repeat(200000)}\nFAIL [neg] final`,
  ]) assert.deepEqual(countBufferCases(Buffer.from(log)), countCases(log));
});

test('Buffer counter decodes only bounded line views, never the whole buffer', () => {
  const bytes = Buffer.from(`ok [pos] first\n${'x'.repeat(200000)}\nFAIL [neg] last`);
  const expected = countCases(bytes.toString('utf8'));
  bytes.toString = () => { throw new Error('whole-buffer decoding forbidden'); };
  const subarray = bytes.subarray.bind(bytes);
  let decodes = 0;
  bytes.subarray = (start, end) => {
    const view = subarray(start, end);
    const decode = view.toString.bind(view);
    view.toString = (...args) => {
      assert.ok(view.length <= 64 * 1024, 'each decoded view is bounded');
      assert.ok(view.length < bytes.length, 'not a whole-buffer view');
      decodes++;
      return decode(...args);
    };
    return view;
  };
  assert.deepEqual(countBufferCases(bytes), expected);
  assert.equal(decodes, 3);
});

test('full logs satisfy base gate; a short exit-zero tip fails; reruns never double counts', { timeout: 60000 }, () => {
  const f = fixture([], { extra: ['--min-cases', 'pos=2,neg=1'], checks: ["printf 'FAIL [pos] a\\nFAIL [pos] b\\nok [neg] c\\n'; test ! -f feature.txt"] });
  assert.equal(f.nana('gate', 't1').code, 0);
  const check = "if test ! -f short; then printf 'ok [pos] a\\nok [pos] b\\n'; fi; printf 'ok [neg] c\\n'; head -c 5000 /dev/zero | tr '\\0' x";
  // A separate task uses an external flag so check output cannot dirty its checkout.
  const flag = path.join(f.root, 'short');
  const command = check.replace('! -f short', `! -f '${flag}'`);
  const r = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't2', '--playbook', 'none', '--no-data', 'fixture', '--no-harm', 'fixture', '--min-cases', 'pos=2,neg=1', '--done', command, '--check', "printf 'ok [pos] suite\\n'");
  assert.equal(r.code, 0, r.all);
  mkdirSync(path.join(f.root, 'worktrees/proj/t2/node_modules'));
  assert.equal(f.nana('check', 't2').code, 0);
  writeFileSync(flag, 'short');
  for (let i = 0; i < 2; i++) {
    const run = f.nana('check', 't2');
    assert.equal(run.code, 1, run.all);
    const task = JSON.parse(readFileSync(path.join(f.root, 'records/proj/t2/task.json'), 'utf8'));
    const record = JSON.parse(readFileSync(path.join(f.root, 'records/proj/t2/checks', `${task.baseRev}.json`), 'utf8'));
    assert.equal(record.pass, false);
    assert.equal(record.results[1].cases, undefined, 'suite output is not case-counted');
    assert.deepEqual(record.results[0].cases, { pos: { ok: 0, FAIL: 0 }, neg: { ok: 1, FAIL: 0 } });
    assert.deepEqual(record.doneCases, { pos: { ok: 0, FAIL: 0 }, neg: { ok: 1, FAIL: 0 } });
    assert.match(f.nana('status', 't2').all, /done cases: 0 pos \/ 1 neg/);
    assert.match(f.nana('report', 't2').all, /done cases: 0 pos \/ 1 neg/);
  }
});
