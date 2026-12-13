// Origin: Run 8 offline landing-check probe, 80bf1d6.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promptText, render } from '../lib/launch.mjs';
import { fixture } from './helpers.mjs';

function staged(land, suite) {
  const f = fixture([], { checks: [suite], extra: ['--done', 'test -f feature.txt', '--land-check', land] });
  const gate = f.nana('gate', 't1');
  assert.equal(gate.code, 0, gate.all);
  writeFileSync(join(f.worktree, 'feature.txt'), 'changed');
  f.wg('add', 'feature.txt');
  f.wg('commit', '-qm', 'feature');
  const tip = f.wg('rev-parse', 'HEAD');
  const file = join(f.taskDir, 'checks', tip + '.land.json');
  function report() {
    const r = f.nana('report', 't1');
    assert.equal(r.code, 0, r.all);
    return { cli: r.out, summary: readFileSync(join(f.taskDir, 'SUMMARY.md'), 'utf8'),
      json: JSON.parse(f.nana('report', 't1', '--json').out) };
  }
  return { f, report, file, tip };
}

test('a failing landing check cannot inherit a passing suite result', () => {
  const { f, report, file, tip } = staged('echo screen-failed && false', 'echo suite-ok');
  assert.equal(f.nana('check', 't1').code, 0);
  assert.equal(f.nana('check', 't1', '--land').code, 1);
  const { cli, summary, json } = report();
  assert.equal(json.landChecks.pass, false);
  assert.match(cli, /land checks FAIL/);
  assert.match(summary, /^- Check echo screen-failed && false — FAIL \(exit 1;/m);
  assert.match(summary, /^- Check echo suite-ok — pass;/m);
  assert.match(summary, /^- echo screen-failed && false — FAIL /m);
  assert.match(summary, /^- Check fails at tip: echo screen-failed && false /m);
  const result = JSON.parse(readFileSync(file, 'utf8'));
  assert.ok(summary.includes(result.results[0].log));
  assert.equal(result.revision, tip);
});

test('a current landing pass stays separate from a red suite and disappears when invalidated', () => {
  const { f, report, file } = staged('test -s feature.txt', 'test ! -f feature.txt');
  assert.equal(f.nana('check', 't1').code, 1);
  assert.match(report().summary, /^- Check test -s feature.txt — not verified;/m);
  assert.equal(f.nana('check', 't1', '--land').code, 0);
  const green = report();
  assert.match(green.summary, /^- Check test -s feature.txt — pass;/m);
  assert.match(green.summary, /^- Check test ! -f feature.txt — FAIL /m);
  assert.match(green.cli, /land checks pass/);
  const receipt = JSON.parse(readFileSync(file, 'utf8'));
  for (const change of [{ revision: f.g('rev-parse', 'main') }, { checkGeneration: 'obsolete' },
    { land: false }, { checksHash: 'obsolete' }, { results: [{...receipt.results[0],command:'another'}] }]) {
    writeFileSync(file, JSON.stringify({ ...receipt, ...change }));
    const missing = report();
    assert.equal(missing.json.landChecks, null);
    assert.match(missing.cli, /land checks none/);
    assert.match(missing.summary, /^- Check test -s feature.txt — not verified;/m);
  }
});

// Origin: Run 8 follow-up audit on d49a78f. Both receipt phases share the task checksHash.
function reviewed() {
  const f = fixture(['build-ok', 'review-land'], { checks: ['true'], extra: [
    '--done', "echo 'ok [pos] A'; test -f feature.txt", '--min-cases', 'pos=1,neg=0', '--land-check', 'test -s feature.txt',
  ] });
  const drive = f.nana('drive', 't1', '--no-land');
  assert.equal(drive.code, 0, drive.all);
  const file = join(f.taskDir, 'checks', f.wg('rev-parse', 'HEAD'));
  const read = ext => JSON.parse(readFileSync(file + ext, 'utf8'));
  const write = (ext, obj) => writeFileSync(file + ext, JSON.stringify(obj));
  const summary = () => readFileSync(join(f.taskDir, 'SUMMARY.md'), 'utf8');
  const report = () => JSON.parse(f.nana('report', 't1', '--json').out);
  return { f, read, write, report, summary };
}

test('a landing receipt in the regular slot cannot authorize integration or count as regular evidence', () => {
  const { f, read, write, report } = reviewed();
  const normal = read('.json');
  write('.json', read('.land.json'));
  assert.equal(f.nana('integrate', 't1').code, 1);
  assert.equal(report().checks, null);
  for (const patch of [{ revision: 'other' }, { checksHash: 'old' }, { results: normal.results.slice(1) },
    { results: normal.results.toReversed() }, { executedChecksHash: 'wrong-phase' }]) {
    write('.json', { ...normal, ...patch });
    assert.equal(f.status().acceptance.checks, null);
  }
  write('.json', normal);
  assert.equal(f.nana('integrate', 't1').code, 0);
});

test('an old case-counting pass needs refresh in every pending view but keeps both phases after landing', () => {
  const { f, read, write, report, summary } = reviewed();
  const normal = read('.json'), land = read('.land.json');
  const downgrade = () => {
    write('.json', { ...normal, reuseVersion: 4 });
    write('.land.json', { ...land, reuseVersion: 4 });
  };
  downgrade();
  assert.equal(report().checks, null);
  assert.equal(report().landChecks, null);
  assert.match(summary(), /^- Check true — not verified;/m);
  assert.equal(report().doneCases, null);
  write('.json', normal);
  write('.land.json', land);
  assert.equal(f.nana('integrate', 't1').code, 0);
  downgrade();
  const historical = report();
  assert.equal(historical.checks.pass, true);
  assert.equal(historical.landChecks.pass, true);
  assert.match(summary(), /^- Check test -s feature.txt — pass;/m);
});

test('an unchecked commit cannot borrow a previous case count', () => {
  const { f, report } = reviewed();
  assert.equal(report().doneCases.pos.ok, 1);
  f.wg('commit', '--allow-empty', '-qm', 'next revision');
  assert.equal(f.status().doneCases, null);
  assert.equal(report().doneCases, null);
  assert.doesNotMatch(f.nana('report', 't1').out, /done cases:/);
});

test('reviewers see the pending landing phase separately from the passing suite', () => {
  const { f } = reviewed();
  const prompt = readFileSync(join(f.taskDir, 'runs', '002-review', 'review-prompt.md'), 'utf8');
  const pending = render(promptText('reviewer-checks-pending.md'), { LISTED: '`test -s feature.txt`', BASE_LINE: '' });
  assert.ok(prompt.includes(pending), 'the landing check was not pending in the reviewer input');
  const regular = render(promptText('reviewer-checks-passed.md'), {
    LISTED: "`echo 'ok [pos] A'; test -f feature.txt`, `true`", BASE_LINE: '',
  });
  assert.ok(prompt.includes(regular), 'the regular suite was not separated from the landing check');
});
