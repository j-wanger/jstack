// Origin: H-2 live review MUST 1, runs/002-review/evidence/jstack-repro/answers.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';

for (const mode of ['generation', 'missing']) {
  test(`answered suite-red with ${mode} triage after a sibling lands`, { timeout: 120000 }, () => {
    const command = `if test -f feature.txt; then echo "Test Case '-[AppUITests.CheckoutTests testA]' failed (12.345 seconds)."; exit 1; fi`;
    const f = fixture(['build-ok'], {
      checks: [command], extra: ['--done', 'test -f feature.txt', '--max-builds', '6'],
      lead: ['park', 'build', 'build', 'park'],
    });
    assert.equal(f.nana('drive', 't1').code, 1);
    const tip = f.status().tip;
    const triageFile = path.join(f.taskDir, 'checks', `${tip}.triage.json`);
    if (mode === 'missing') unlinkSync(triageFile);
    else assert.equal(f.nana('check-change', 't1', '--reason', 'owner: refresh suite pins').code, 0);
    assert.equal(f.nana('answer', 't1', 'Owner: repair the label only').code, 0);
    writeFileSync(path.join(f.repo, 'sibling.txt'), 'sibling');
    f.g('add', 'sibling.txt'); f.g('commit', '-qm', 'sibling');
    const result = f.nana('drive', 't1');
    assert.doesNotMatch(result.all, /Cannot read properties of null/);
    const events = readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    if (mode === 'missing') {
      assert.equal(result.code, 1);
      assert.ok(result.all.includes(triageFile), result.all);
      assert.ok(!events.some(e => e.kind === 'base-merged'));
    } else {
      assert.ok(events.some(e => e.kind === 'base-merged' && e.tip === tip), result.all);
      const leads = readdirSync(path.join(f.taskDir, 'lead')).map(name => JSON.parse(readFileSync(path.join(f.taskDir, 'lead', name, 'run.json'), 'utf8')));
      assert.equal(leads.filter(r => r.stop === 'suite-red' && r.tip === tip).length, 1, 'stale triage must not launch another suite-red Lead at the parked tip');
    }
  });
}
