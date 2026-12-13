// Origin: Run 8 offline landing-check probe, 80bf1d6.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
