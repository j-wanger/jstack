// Origin: P brief, Changes 1–4 and threat model (plan promises survive to the final report).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { checkPlanText, rowPromises } from '../lib/plan.mjs';
import { fixture } from './helpers.mjs';

const A = 'line-based horizon fallback';
const B = 'undo history for edits';
const plan = `| id | goal | rests on | promises |
|---|---|---|---|
| P1 | feature | no external data | ${A}; ${B} |

## Outcomes
| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Keep edits. | edit; reopen | reopen test | reviewer | P1 |
`;
const dir = mkdtempSync(path.join(tmpdir(), 'promises-'));
const file = path.join(dir, 'plan.md');
writeFileSync(file, plan);
const brief = `# Feature\n\n## Outcomes\nO1: Keep edits.\n\n## Promises\n${A}\n${B}\n`;

test('plan requires a nonempty promises cell, including on legacy tables', () => {
  assert.deepEqual(checkPlanText(plan).problems, []);
  for (const text of [plan.replace(' | promises', ''), plan.replace(`${A}; ${B}`, '')]) {
    assert.ok(checkPlanText(text).problems.some((p) => p.kind === 'missing-promises' && p.id === 'P1'));
  }
  assert.equal(checkPlanText(plan.replace(`${A}; ${B}`, 'none')).ok, true);
});

test('brief carries complete phrases only in binding Promises subsections; cuts require owner reason', () => {
  assert.equal(rowPromises(file, 'P1', brief).length, 2);
  for (const body of ['', `${A}\n### Not in scope\n${B}`, 'line horizon fallback; undo edits']) {
    assert.throws(() => rowPromises(file, 'P1', `## Promises\n${body}`), /missing promises.*--cut/);
  }
  assert.throws(() => rowPromises(file, 'P1', brief, ['unplanned'], 'owner today: cut'), /names no promise/);
  assert.throws(() => rowPromises(file, 'P1', brief, [B], 'builder: cut'), /owner/);
  const cuts = rowPromises(file, 'P1', '', [A, B], 'owner today: defer');
  assert.ok(cuts.every((p) => p.cut && p.reason === 'owner today: defer'));
  // Presence, not a commitment classifier: do not drop words like "not" or "may" from phrases.
  assert.throws(() => rowPromises(file, 'P1', `## Promises\nline-based horizon may fallback\n${B}`), /missing promises/);
});

test('start, citations, JSON and final report retain non-cut and cut promises independently of outcomes', () => {
  const f = fixture([], { checks: ['true'], brief, extra: ['--plan', file, '--row', 'P1', '--cut', B, '--reason', 'owner today: defer undo'] });
  const record = JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
  assert.equal(record.promises[1].cut, true);
  const cite = path.join(f.root, 'proof.txt');
  writeFileSync(cite, 'evidence\n');
  const claim = (flag, text) => f.nana('claim', 't1', flag, text, '--cite', cite, 'verified');
  assert.equal(claim('--promise', B).code, 1);
  assert.match(claim('--promise', 'unknown').all, /task promises/);
  assert.equal(claim('--outcome', 'O1').code, 0);
  const tip = f.wg('rev-parse', 'HEAD');
  writeFileSync(path.join(f.taskDir, 'integrated.json'), JSON.stringify({ tip, previousBaseHead: tip }));
  let report = f.nana('report', 't1');
  assert.equal(report.code, 0, report.all);
  assert.match(report.out, /promises with a cited claim 0\/1; cut: 1/);
  assert.match(report.out, /no claim: promise "line-based horizon fallback"/);
  assert.doesNotMatch(report.out, /next: none/);
  assert.equal(claim('--promise', A.toUpperCase()).code, 0);
  const json = f.nana('report', 't1', '--json');
  assert.equal(json.code, 0, json.all);
  const promises = JSON.parse(json.out).promises;
  assert.equal(promises[0].text, A);
  assert.equal(promises[0].claims.length, 1);
  assert.equal(promises[1].cut, true);
  report = f.nana('report', 't1');
  assert.match(report.out, /promises with a cited claim 1\/1/);
  assert.match(report.out, /next: none/);
});

// Origin: Run 8 plan probe. A repeated ID let start silently select the first set of promises.
const anotherTask = '| id | rests on | promises | depends on |\n|---|---|---|---|\n| **P1** | no external data | recover after crash | P1 |';
const anotherOutcome = "| id | owner's words | journey | evidence | by | plan rows |\n|---|---|---|---|---|---|\n| `O1` | Keep edits. | undo | undo test | reviewer | P1 |";
for (const [name, extra, kind, id] of [
  ['plan rows', anotherTask, 'duplicate-plan-id', 'P1'],
  ['outcomes', anotherOutcome, 'duplicate-outcome-id', 'O1'],
  ['outcomes under separate headings', '## Outcomes\n' + anotherOutcome, 'duplicate-outcome-id', 'O1'],
]) {
  test(`duplicate ${name} across tables fail before dependency or promise selection`, () => {
    const text = plan + '\n' + extra + '\n';
    const bad = path.join(dir, kind + '.md');
    writeFileSync(bad, text);
    assert.deepEqual(checkPlanText(text), { ok: false, problems: [{ kind, id }] });
    const error = new RegExp(kind + ' ' + id);
    assert.throws(() => rowPromises(bad, 'P1', brief), error);
    assert.throws(() => fixture([], { brief, extra: ['--plan', bad, '--row', 'P1'] }), error);
  });
}

test('same-table duplicates are rejected, distinct rows can still share a reference', () => {
  const both = plan.replace('\n## Outcomes', '| P1 | second | no external data | recover after crash |\n\n## Outcomes')
    + '| O1 | Keep edits. | undo | undo test | reviewer | P1 |\n';
  assert.deepEqual(checkPlanText(both).problems, [
    { kind: 'duplicate-plan-id', id: 'P1' }, { kind: 'duplicate-outcome-id', id: 'O1' },
  ]);
  const unique = both.replace('| P1 | second', '| P2 | second').replace('| O1 | Keep edits. | undo', '| O2 | Keep edits. | undo');
  assert.equal(checkPlanText(unique).ok, true);
});

test('plan and outcome references must be unambiguous within the active headings', () => {
  const conflict = plan.replaceAll('P1', 'O1');
  assert.deepEqual(checkPlanText(conflict).problems, [{ kind: 'duplicate-outcome-id', id: 'O1' }]);
  const nested = plan + '\n### Outcomes by stage\n### Later\n' + anotherOutcome;
  assert.deepEqual(checkPlanText(nested).problems, [{ kind: 'duplicate-outcome-id', id: 'O1' }]);
  assert.equal(checkPlanText(plan + '\n## Examples\n' + anotherOutcome).ok, true);
});

// Origin: Run 8 follow-up. The owner needs a citation at the tested revision with unchanged evidence.
test('old, edited and missing citations stay visible without clearing the follow-up', () => {
  const f = fixture([], { checks: ['true'], brief, extra: ['--plan', file, '--row', 'P1', '--cut', B, '--reason', 'owner today: defer undo'] });
  const proof = path.join(f.taskDir, 'proof.txt');
  const claim = (flag, target, label) => {
    const r = f.nana('claim', 't1', flag, target, '--cite', proof, label);
    assert.equal(r.code, 0, r.all);
  };
  const report = () => JSON.parse(f.nana('report', 't1', '--json').out);
  const summary = () => readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  writeFileSync(proof, 'old evidence');
  claim('--outcome', 'O1', 'before edit');
  claim('--promise', A, 'before promise');
  const prev = f.wg('rev-parse', 'HEAD');
  f.wg('commit', '--allow-empty', '-qm', 'move tip');
  const tip = f.wg('rev-parse', 'HEAD');
  f.g('merge', '--ff-only', tip);
  writeFileSync(path.join(f.taskDir, 'integrated.json'), JSON.stringify({ tip, previousBaseHead: prev }));
  const gaps = { outcomes: ['O1'], promises: [A] };
  assert.deepEqual(report().needsCitation, gaps);
  const old = f.nana('report', 't1');
  assert.match(old.out, /outcomes with a cited claim 0\/1/);
  assert.match(old.out, /promises with a cited claim 0\/1; cut: 1/);
  assert.ok(old.out.includes(`refresh claim: promise "${A}"`), old.out);
  assert.match(old.out, /^next: .*jstack claim/m);
  assert.match(summary(), /before promise.*stale/);
  assert.match(summary(), /before edit.*stale/);
  claim('--promise', A, 'tip promise');
  assert.deepEqual(report().needsCitation, { outcomes: ['O1'], promises: [] });
  claim('--outcome', 'O1', 'after edit');
  assert.deepEqual(report().needsCitation, { outcomes: [], promises: [] });
  assert.match(f.nana('report', 't1').out, /^next: none\b/m);

  writeFileSync(proof, 'changed');
  const edited = report();
  assert.deepEqual(edited.needsCitation, gaps);
  assert.equal(edited.claims.length, 4);
  assert.equal(edited.promises[0].claims.length, 2);
  assert.match(f.nana('report', 't1').out, /^next: .*jstack claim/m);
  assert.match(summary(), /tip promise.*cited file changed/);
  unlinkSync(proof);
  assert.deepEqual(report().needsCitation, gaps);
  assert.match(f.nana('report', 't1').out, /^next: .*jstack claim/m);
  assert.match(summary(), /after edit.*missing or unreadable/);
  // Removing the original outside file does not remove the copy in task records.
  const outside = path.join(f.root, 'copy.txt');
  writeFileSync(outside, 'new proof');
  const added = f.nana('claim', 't1', '--outcome', 'O1', '--cite', outside, 'new snapshot');
  assert.equal(added.code, 0, added.all);
  unlinkSync(outside);
  const refreshed = report();
  assert.deepEqual(refreshed.needsCitation, { outcomes: [], promises: [A] });
  assert.match(refreshed.next, /promise/);
  assert.equal(refreshed.claims.at(-1).current, true);
});
