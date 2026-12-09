// Origin: S-3a; I-1 verified logs and REVIEW re-derivation, without triage trials or verdicts.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { accessSync, chmodSync, constants, existsSync, readFileSync, readdirSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { setup, T, FIXED, run, killedDrive, status, snapshot, json, runsOf, leadDirs, leadRun, leadPrompt, instruction, endTip, events } from './s3a-fixture.mjs';

describe('I-1 red-suite evidence', { concurrency: 4 }, () => {
  for (const decision of ['park', 'stop']) {
    test(`1a-${decision}: builder-stopped REVIEW reaches the first red-suite stop; ${decision} holds`, T, async () => {
      const { f, s } = setup({ kind: 'notfixed' }, ['build-partial'], { lead: ['review', decision] });
      const d = await run(f, 'drive', 't1');
      assert.equal(d.code, 1, d.all);
      assert.deepEqual(leadDirs(f), ['001-builder-stopped', '002-suite-red']);
      assert.equal(runsOf(f, 'build').length, 1);
      assert.equal(leadRun(f, '002-suite-red').tip, endTip(f, runsOf(f, 'build')[0]));
      assert.ok(leadPrompt(f, '002-suite-red').includes(FIXED));
      assert.ok(!leadPrompt(f, '001-builder-stopped').includes(FIXED));
      const before = snapshot(f, s);
      const again = await run(f, 'drive', 't1');
      assert.equal(again.code, 1, again.all);
      assert.deepEqual(snapshot(f, s), before);
      assert.match(again.all, /jstack answer/);
      assert.match((await status(f)).next, /jstack answer/);
    });
  }
  test('1b: REVIEW at a red-suite stop is refused without a third call', T, async () => {
    const { f, s } = setup({ kind: 'notfixed' }, ['build-partial'], { lead: ['review', 'review', 'park'] });
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 1, d.all);
    assert.match(d.all, /REVIEW cannot change a red suite check/);
    assert.deepEqual(leadDirs(f), ['001-builder-stopped', '002-suite-red']);
    assert.equal(runsOf(f, 'build').length, 1);
    assert.equal(runsOf(f, 'review').length, 0);
    assert.equal(s.log().length, 1);
  });
  test('1c: build-failed REVIEW re-derives the red-suite stop', T, async () => {
    // S-3b will substitute its non-infrastructure failure mode when the packages combine.
    const { f } = setup({ kind: 'notfixed' }, ['build-commit-fail'], { lead: ['review', 'park'] });
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 1, d.all);
    assert.deepEqual(leadDirs(f), ['001-build-failed', '002-suite-red']);
    assert.equal(runsOf(f, 'build').length, 1);
    assert.equal(leadRun(f, '002-suite-red').tip, endTip(f, runsOf(f, 'build')[0]));
    assert.ok(leadPrompt(f, '002-suite-red').includes(FIXED));
  });
  test('1d: a fresh drive after SIGKILL re-derives the red-suite stop with no build or check', T, async () => {
    const { f, s } = setup({ kind: 'notfixed' }, ['build-partial'], { lead: ['review', 'kill', 'park'] });
    const d = await killedDrive(f);
    assert.equal(d.signal, 'SIGKILL', d.all);
    assert.deepEqual(leadDirs(f), ['001-builder-stopped', '002-suite-red']);
    const before = snapshot(f, s);
    const again = await run(f, 'drive', 't1');
    assert.equal(again.code, 1, again.all);
    assert.deepEqual(leadDirs(f), [...before.leads, '003-suite-red']);
    assert.equal(leadRun(f, '003-suite-red').tip, leadRun(f, '002-suite-red').tip);
    assert.equal(s.log().length, before.suite);
    assert.deepEqual(runsOf(f, 'build'), before.builds);
    assert.equal(snapshot(f, s).checks, before.checks);
  });
  test('1e: after an answer, Lead BUILD carries its body followed by the same stop output', T, async () => {
    const { f } = setup({ kind: 'notfixed' }, ['build-partial', 'build-fix', 'review-land'], { lead: ['review', 'park', 'build'] });
    const first = await run(f, 'drive', 't1');
    assert.equal(first.code, 1, first.all);
    assert.equal((await run(f, 'answer', 't1', 'Owner: keep the checkout button label as it is')).code, 0);
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 0, d.all);
    assert.equal((await status(f)).state, 'integrated');
    const prompt = leadPrompt(f, '003-suite-red');
    assert.ok(prompt.includes('Owner: keep the checkout button label as it is'));
    const stop = prompt.split(/## Stop output[^\n]*\n\n/)[1].split('\nDecide.')[0].trim();
    const text = instruction(f, runsOf(f, 'build')[1]);
    assert.ok(text.includes(stop));
    assert.ok(text.indexOf('FIX: remove BUG') < text.indexOf(FIXED));
  });

  const DAMAGE = [
    ['missing', (file) => unlinkSync(file), /is missing/],
    ['unreadable', (file) => chmodSync(file, 0), /could not be read/],
    ['truncated', (file) => truncateSync(file, 10), /does not match its record/],
    ['8000 bytes', (file) => truncateSync(file, 8000), /does not match its record/],
    ['prefix deleted', (file) => { const text = readFileSync(file, 'utf8'); writeFileSync(file, text.slice(text.indexOf('\n') + 1)); }, /does not match its record/],
    ['middle deleted', (file) => { const text = readFileSync(file, 'utf8'); writeFileSync(file, text.slice(0, 200) + text.slice(300)); }, /does not match its record/],
    ['same length', (file) => { const size = statSync(file).size; writeFileSync(file, readFileSync(file, 'utf8').replace('testB_Checkout', 'testQ_Replaced')); assert.equal(statSync(file).size, size); }, /does not match its record/],
    ['no digest', null, /no recorded size or sha256/],
  ];
  test('5: missing, unreadable, damaged or unverified logs stop before any Lead, check or build, repeatedly', T, async (t) => {
    for (const [name, damage, cause] of DAMAGE) {
      if (name === 'unreadable' && process.getuid?.() === 0) { t.diagnostic('unreadable skipped as root'); continue; }
      const { f, s } = setup({ kind: 'notfixed' }, ['build-ok']);
      assert.equal((await run(f, 'build', 't1', '--wait')).code, 0);
      assert.equal((await run(f, 'check', 't1')).code, 1);
      const tip = (await status(f)).tip;
      const record = json(path.join(f.taskDir, 'checks', `${tip}.json`));
      const result = record.results.find((r) => r.command === s.command);
      assert.ok(readFileSync(result.log, 'utf8').endsWith(result.tail));
      if (damage) damage(result.log);
      else {
        for (const file of readdirSync(path.join(f.taskDir, 'checks')).filter((n) => n.startsWith(tip) && n.endsWith('.json'))) {
          const full = path.join(f.taskDir, 'checks', file), value = json(full);
          for (const r of value.results) { delete r.bytes; delete r.sha256; }
          writeFileSync(full, JSON.stringify(value));
        }
      }
      if (name === 'unreadable') assert.throws(() => accessSync(result.log, constants.R_OK));
      if (name === '8000 bytes') assert.ok(readFileSync(result.log, 'utf8').includes('testB_Checkout'));
      const before = snapshot(f, s);
      for (let n = 0; n < 2; n++) {
        const d = await run(f, 'drive', 't1');
        assert.equal(d.code, 1, `${name}: ${d.all}`);
        assert.ok(d.all.includes(result.log), d.all);
        assert.match(d.all, cause);
        assert.deepEqual(snapshot(f, s), before);
      }
      if (name === 'unreadable') chmodSync(result.log, 0o600);
    }
  });
  test('control G: torn run or check evidence on the re-derived path throws naming the file', T, async () => {
    for (const row of ['run', 'check']) {
      const { f, s } = setup({ kind: 'notfixed' }, ['build-partial'], { lead: ['review', 'park'] });
      assert.equal((await run(f, 'drive', 't1')).code, 1);
      assert.equal((await run(f, 'answer', 't1', 'Owner: reconsider')).code, 0);
      const tip = (await status(f)).tip;
      const file = row === 'run' ? path.join(f.taskDir, 'runs', runsOf(f, 'build')[0], 'run.json') :
        path.join(f.taskDir, 'checks', readdirSync(path.join(f.taskDir, 'checks')).find((n) => n.startsWith(tip) && n.endsWith('.record.json')));
      writeFileSync(file, '{"torn');
      const before = snapshot(f, s);
      const d = await run(f, 'drive', 't1');
      assert.equal(d.code, 1, d.all);
      assert.ok(d.all.includes(file), d.all);
      assert.deepEqual(snapshot(f, s), before);
    }
  });

  test('control F (passes at 695184c): a PARTIAL build whose base moved, with no triage at its tip, still gets the builder-stopped Lead first; no merge', T, async () => {
    const { f } = setup({ kind: 'notfixed' }, ['build-partial'], { lead: ['park'] });
    const b = await run(f, 'build', 't1', '--wait');
    writeFileSync(path.join(f.repo, 'sibling.txt'), 'sibling\n');
    f.g('add', 'sibling.txt'); f.g('commit', '-qm', 'sibling');
    const d = await run(f, 'drive', 't1');
    assert.deepEqual(leadDirs(f), ['001-builder-stopped'], `${b.all}\n${d.all}`);
    assert.ok(!events(f).some((e) => e.kind === 'base-merged'), 'no merge before the Lead decides');
    assert.equal((await status(f)).state, 'unverified');
    assert.equal(d.code, 1);
  });
});
