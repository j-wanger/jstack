// Origin: Run 8 proof-round-3. Four repairs reported as set aside after explicit closure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';
import { listRuns, sha256 } from '../lib/store.mjs';
import { reviewDispositions } from '../lib/review-dispositions.mjs';

test('link each required repair to the applicable confirmation, independently of the Lead label', { timeout: 120000 }, () => {
  const f = fixture(['build-bug', 'review-four', 'build-fix', 'review-confirm-four'], { lead: ['repair-four'] });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  const file = (...parts) => path.join(f.taskDir, ...parts);
  const read = (...parts) => readFileSync(file(...parts), 'utf8');
  const json = () => JSON.parse(f.nana('report', 't1', '--json').out);
  const cli = () => f.nana('report', 't1').out;
  const summary = () => read('SUMMARY.md');
  const r = json();
  assert.deepEqual(r.leadSetAside, []);
  assert.deepEqual(r.reviewDispositions.map(x => [x.run, x.n, x.action, x.confirmation?.run, x.confirmation?.revision, x.confirmation?.kind]),
    [1, 2, 3, 4].map(n => ['002-review', n, 'FIX', '004-review', r.tip, 'fixed']));
  assert.match(cli(), /MUSTs confirmed fixed: 4/);
  assert.doesNotMatch(cli(), /MUSTs set aside/);
  assert.match(summary(), /002-review MUST 4.*FIX.*fixed.*004-review/);

  // Old runs lack the source run identifier. The archived wording distinguishes closure from a fix.
  const runFile = file('runs', '004-review', 'run.json');
  const run = JSON.parse(readFileSync(runFile, 'utf8'));
  assert.equal(run.confirmationRun, '002-review');
  const writeRun = fields => writeFileSync(runFile, JSON.stringify({ ...run, ...fields }));
  writeRun({ confirmationRun: undefined });
  const decisions = read('decisions.jsonl');
  const reviews = listRuns({ runs: file('runs') }).filter(x => x.name.endsWith('review'));
  const [source, latest] = reviews;
  const duplicate = { ...source, name: '003-review' };
  const rows = reviewDispositions([source, duplicate, latest], decisions.trim().split('\n').map(JSON.parse), r.tip, latest.name);
  assert.equal(rows.length, 8);
  assert.ok(rows.every(x => !x.confirmation), 'ambiguous historical source revision');
  assert.ok(rows.slice(4).every(x => x.action === 'unclear'), 'a Lead action belongs to exactly one run');
  writeFileSync(file('decisions.jsonl'), decisions.replaceAll('FIX MUST', 'STRIKE MUST'));
  const reviewer = read('runs', '004-review', 'review.md');
  const end = JSON.parse(read('runs', '004-review', 'end.json'));
  const changeReview = text => {
    writeFileSync(file('runs', '004-review', 'review.md'), text);
    writeFileSync(file('runs', '004-review', 'end.json'), JSON.stringify({ ...end, outputSha256: sha256(text) }));
  };
  changeReview(reviewer.replaceAll(' fixed:', ' closed:'));
  const legacy = json();
  assert.deepEqual(legacy.leadSetAside, []);
  assert.deepEqual(legacy.reviewDispositions.map(x => [x.action, x.confirmation?.kind]), Array(4).fill(['unclear', 'closed']));
  assert.match(summary(), /002-review MUST 1.*unclear.*closed.*004-review/);
  assert.match(summary(), /> STRIKE MUST 1: repair item 1/);
  assert.doesNotMatch(summary(), /MUSTs set aside/);
  assert.match(cli(), /MUSTs confirmed closed: 4/);
  assert.match(cli(), /MUSTs with unclear Lead action: 4/);

  // Even an explicit note cannot close another round's finding or survive changed evidence.
  const unconfirmed = () => assert.ok(json().reviewDispositions.every(x => !x.confirmation));
  writeRun({ confirmationRun: '001-review' });
  unconfirmed();
  writeRun({ confirmationOf: r.tip });
  unconfirmed();
  writeRun({});
  writeFileSync(file('runs', '004-review', 'review.md'), reviewer);
  unconfirmed();
  changeReview('NOTE 1: MUST 1 fixed: example.\nNOTE 2: MUST 1 closed: duplicate.\nVERDICT: LAND\n');
  unconfirmed();
  changeReview('VERDICT: LAND\n');
  unconfirmed();

  // A separate waiver and dispute, plus two pending repairs. Approval alone confirms none.
  writeFileSync(file('decisions.jsonl'), decisions.replace('FIX MUST 2', 'WAIVE MUST 2').replace('FIX MUST 3', 'DISPUTE MUST 3'));
  const mixed = json();
  assert.deepEqual(mixed.reviewDispositions.map(x => x.action), ['FIX', 'WAIVE', 'DISPUTE', 'FIX']);
  assert.deepEqual(mixed.leadSetAside.map(x => x.n), [2]);
  assert.match(cli(), /MUSTs set aside: 1.*disputed: 1.*unconfirmed: 2/);
  assert.match(summary(), /002-review MUST 2.*WAIVE/);
  assert.match(summary(), /002-review MUST 3.*DISPUTE/);
});
