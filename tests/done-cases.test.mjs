import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { caseDecision, caseEvidence, countCases, countBufferCases, sumCases, caseProblem } from '../lib/done-cases.mjs';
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
  const result = caseEvidence(Buffer.from(' ok [pos] acts\nFAIL [neg] refuses\nnot ok [pos]\nOK [pos]\nok [positive]\nFAIL [pos] other\n'));
  const { cases } = result;
  assert.deepEqual(cases, { pos: { ok: 1, FAIL: 1 }, neg: { ok: 0, FAIL: 1 } });
  const total = sumCases([result, caseEvidence(Buffer.from('ok [pos] suite'))], [{ role: 'done' }, { role: 'suite' }]);
  assert.deepEqual(total, cases);
  assert.equal(caseProblem(total, { pos: 2, neg: 1 }), null);
  assert.match(caseProblem(total, { pos: 3, neg: 2 }), /2 \[pos\].*1 \[neg\].*pos=3, neg=2/);
});

// Origin: T brief, optional TAP comments and over-matching/double-counting threats.
test('both counters accept one TAP marker and reject near misses and TAP results', () => {
  const valid = ['ok [pos] raw', 'FAIL [neg] raw', '# ok [pos] comment',
    '  # FAIL [pos] another', '\t#\tok\t[neg] comment', '# FAIL [neg] another'];
  const invalid = ['## ok [pos]', '# # ok [pos]', '#ok[pos]', '#ok [pos]',
    '# ok[pos]', 'ok 3 - [pos] name', '# ok 3 - [pos] name',
    'not ok [pos]', '# not ok [neg]', '# OK [pos]', '# ok [positive]'];
  for (const count of [countCases, (log) => countBufferCases(Buffer.from(log))]) {
    for (const line of invalid) {
      assert.deepEqual(count(line), { pos: { ok: 0, FAIL: 0 }, neg: { ok: 0, FAIL: 0 } }, line);
    }
    assert.deepEqual(count([...valid, ...invalid].join('\r\n')),
      { pos: { ok: 2, FAIL: 1 }, neg: { ok: 1, FAIL: 2 } });
  }
});

// Origin: T brief, node --test done checks must meet their minimums.
test('gate counts node --test stdout comments exactly once', { timeout: 60000 }, (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jstack-tap-cases-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'cases.test.mjs');
  writeFileSync(file, `import { test } from 'node:test';
test('[pos] TAP result is not a case', () => {
  console.log('ok [pos] acts');
  console.log('FAIL [pos] declares failure');
  console.log('ok [neg] refuses');
  console.log('## ok [pos] near miss');
  console.log('#ok[pos] near miss');
});
`);
  // A nested node:test runner otherwise inherits the parent's recursion guard.
  const f = fixture([], { checks: ['true'], extra: ['--min-cases', 'pos=2,neg=1', '--done', `env -u NODE_TEST_CONTEXT node --test '${file}'`] });
  const gate = f.nana('gate', 't1');
  assert.equal(gate.code, 0, gate.all);
  const task = JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
  const record = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${task.baseRev}.json`), 'utf8'));
  assert.equal(record.pass, true);
  assert.deepEqual(record.doneCases, { pos: { ok: 1, FAIL: 1 }, neg: { ok: 1, FAIL: 0 } });
});

// Origin: review 003 MUST 1 and Lead build 3 instruction: bounded Buffer decoding.
test('Buffer counting matches string counting across line endings and long non-case lines', () => {
  for (const log of [
    '', 'ok [pos] final', 'FAIL [neg] final\r\n',
    '\t ok [pos] first\r\nFAIL [neg] second\r\nok [neg] final',
    `${'x'.repeat(200000)}\nok [pos] after long line\nFAIL [neg] final`,
    `ok [pos] ${'x'.repeat(200000)}\nFAIL [neg] final`,
    `# ok [pos] ${'x'.repeat(200000)}\n  # FAIL [neg] final`,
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

// Origin: Run 8 follow-up probes for check phases, duplicate declarations and exit-zero failures.
const latest = (f, suffix = '') => JSON.parse(readFileSync(path.join(f.taskDir, 'checks', f.wg('rev-parse', 'HEAD') + suffix + '.json'), 'utf8'));
const addChange = (f) => {
  writeFileSync(path.join(f.worktree, 'ready'), 'ready');
  f.wg('add', 'ready');
  f.wg('commit', '-qm', 'ready');
};

test('labels count once per kind, FAIL wins, and TAP comments do not create a second case', () => {
  const long = 'a'.repeat(80000);
  const log = ['ok [pos] A', '# ok [pos] A  ', 'FAIL [pos] A', 'ok [pos] A', 'ok [neg] A',
    'ok [pos]   ', 'FAIL [neg]   ', 'ok [neg] ' + long, 'ok [neg] ' + long + 'b'].join('\r\n');
  assert.equal(caseEvidence(Buffer.from(log)).unlabeledFailure, true);
  assert.deepEqual(countBufferCases(Buffer.from(log)), { pos: { ok: 0, FAIL: 1 }, neg: { ok: 3, FAIL: 0 } });
});

test('base cannot pool repeated case labels across commands or borrow a landing case', () => {
  const f = fixture([], { checks: ['true'], extra: ['--min-cases', 'pos=2,neg=0',
    '--done', "echo 'FAIL [pos] A'; false", '--done', "echo '# ok [pos] A'; false",
    '--land-check', "echo 'FAIL [pos] B'; false"] });
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 1, g.all);
  assert.match(g.all, /1 \[pos\].*pos=2/);
});

test('unlabeled landing checks do not pay the regular case minimum again', () => {
  const f = fixture([], { checks: ['true'], extra: ['--min-cases', 'pos=1,neg=1',
    '--done', "echo 'ok [pos] A'; echo 'ok [neg] B'; test -e ready", '--land-check', 'test -f ready'] });
  assert.equal(f.nana('gate', 't1').code, 0);
  addChange(f);
  assert.equal(f.nana('check', 't1').code, 0);
  const r = f.nana('check', 't1', '--land');
  assert.equal(r.code, 0, r.all);
  assert.match(f.nana('report', 't1').all, /done cases: 1 pos \/ 1 neg/);
});

test('base failures can prove the bug but an explicit FAIL on a zero-exit tip blocks even with a waiver', () => {
  const f = fixture([], { checks: ['true'], extra: ['--playbook', 'feature', '--done', "echo '# FAIL [neg] B'; test -f ready"] });
  assert.equal(f.nana('gate', 't1').code, 0);
  addChange(f);
  const r = f.nana('check', 't1');
  assert.equal(r.code, 1, r.all);
  assert.equal(latest(f).results[0].exit, 0);
  assert.match(latest(f).problems.join(' '), /FAIL.*\[neg\]/);
});

test('all done checks at landing require cases only there and send the shortage to the repair', { timeout: 90000 }, () => {
  const land = "if test ! -f feature.txt; then echo 'FAIL [pos] A'; exit 1; fi; ! grep -q BUG feature.txt && echo 'ok [pos] A'; true";
  const f = fixture(['build-bug', 'review-land', 'build-fix', 'review-land'], {
    checks: ['true'], extra: ['--done', land, '--land-check', land, '--min-cases', 'pos=1,neg=0'] });
  const r = f.nana('drive', 't1');
  assert.equal(r.code, 0, r.all);
  assert.match(readFileSync(path.join(f.taskDir, 'runs', '003-build', 'instruction.md'), 'utf8'), /0 \[pos\].*pos=1/);
  assert.equal(latest(f, '.land').pass, true);
});

test('a cached suite cannot lend an unchecked pass when later run as a done command', () => {
  const cmd = "echo 'FAIL [pos] A'";
  const f = fixture([], { checks: ['true', cmd] });
  assert.equal(f.nana('check', 't1').code, 0);
  const start = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't2', '--playbook', 'none',
    '--no-data', 'fixture', '--no-harm', 'fixture', '--check', cmd);
  assert.equal(start.code, 0, start.all);
  const check = f.nana('check', 't2');
  assert.equal(check.code, 1, check.all);
  assert.match(check.all, /FAIL.*\[pos\]/);
});

test('reuse rechecks log integrity and counts a repeated label only once across done commands', () => {
  const cmd = "echo 'ok [pos] A'";
  const f = fixture([], { checks: [cmd] });
  assert.equal(f.nana('check', 't1').code, 0);
  const seed = latest(f).results[0];
  assert.equal(seed.caseIds, undefined);
  const start = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't2', '--playbook', 'none',
    '--no-data', 'fixture', '--no-harm', 'fixture', '--check', 'true', '--min-cases', 'pos=2,neg=0',
    '--done', cmd, '--done', "echo '# ok [pos] A'");
  assert.equal(start.code, 0, start.all);
  const run = () => {
    const r = f.nana('check', 't2');
    assert.equal(r.code, 1, r.all);
    assert.match(r.all, /1 \[pos\].*pos=2/);
    return latest({ ...f, taskDir: path.join(f.taskDir, '..', 't2') }).results[0];
  };
  assert.ok(run().reusedFrom);
  writeFileSync(seed.log, 'ok [pos] B\n');
  assert.equal(run().reusedFrom, undefined);
});

test('a pending green pass from old case rules is refreshed, a landed task keeps its history', () => {
  const f = fixture(['build-ok', 'review-land'], { checks: ["echo 'ok [pos] A'; test -f feature.txt"],
    extra: ['--min-cases', 'pos=1,neg=0', '--land-check', 'test -e feature.txt'] });
  const d = f.nana('drive', 't1', '--no-land');
  assert.equal(d.code, 0, d.all);
  const tip = f.wg('rev-parse', 'HEAD');
  function downgrade(suffix) {
    const file = path.join(f.taskDir, 'checks', tip + suffix + '.json');
    writeFileSync(file, JSON.stringify({ ...latest(f, suffix), reuseVersion: 4 }));
  }
  downgrade('.land');
  assert.equal(f.nana('integrate', 't1').code, 1);
  downgrade('');
  assert.equal(f.status().acceptance.checks, null);
  assert.equal(f.nana('drive', 't1').code, 0);
  assert.notEqual(latest(f).reuseVersion, 4);
  assert.notEqual(latest(f, '.land').reuseVersion, 4);
  downgrade('');
  const r = JSON.parse(f.nana('report', 't1', '--json').out);
  assert.equal(r.state, 'integrated');
  assert.equal(r.checks.pass, true);
});

test('regular repair instructions include the actual shortage even if every command exits zero', () => {
  const done = "if test ! -f feature.txt; then echo 'FAIL [pos] A'; exit 1; fi; ! grep -q BUG feature.txt && echo 'ok [pos] A'; true";
  const f = fixture(['build-bug', 'build-fix', 'review-land'], {
    checks: ['true'], extra: ['--done', done, '--min-cases', 'pos=1,neg=0'] });
  const r = f.nana('drive', 't1');
  assert.equal(r.code, 0, r.all);
  assert.match(readFileSync(path.join(f.taskDir, 'runs', '002-build', 'instruction.md'), 'utf8'), /0 \[pos\].*pos=1/);
});
