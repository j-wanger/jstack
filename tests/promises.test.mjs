// Origin: P brief, Changes 1–4 and threat model (plan promises survive to the final report).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
