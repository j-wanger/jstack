// Origin: S-3a; H-2 holds rewritten without triage. Deleted verdict/repeat controls and owner-heading 3a.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { setup, T, FIXED, run, status, snapshot, leadDirs, leadRun, leadPrompt, events } from './s3a-fixture.mjs';

describe('H-2 red-suite holds', { concurrency: 4 }, () => {
  for (const decision of ['park', 'stop']) {
    for (const moved of [false, true]) {
      test(`${moved ? '2' : '1'}-${decision}: ${decision.toUpperCase()} holds before merge and manual build`, T, async () => {
        const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-fix'], { lead: [decision] });
        const d = await run(f, 'drive', 't1');
        assert.equal(d.code, 1, d.all);
        assert.deepEqual(leadDirs(f), ['001-suite-red']);
        assert.ok(leadPrompt(f, '001-suite-red').includes(FIXED));
        const tip = (await status(f)).tip;
        if (moved) {
          writeFileSync(path.join(f.repo, 'sibling.txt'), 'sibling\n');
          f.g('add', 'sibling.txt'); f.g('commit', '-qm', 'sibling');
        }
        const before = snapshot(f, s);
        const again = await run(f, 'drive', 't1');
        assert.equal(again.code, 1, again.all);
        assert.match(again.all, /jstack answer/);
        assert.deepEqual(snapshot(f, s), before);
        assert.equal((await status(f)).tip, tip);
        assert.match((await status(f)).next, /jstack answer/);
        assert.equal(events(f).some((e) => e.kind === 'base-merged'), false);
        const build = await run(f, 'build', 't1', '--wait');
        assert.notEqual(build.code, 0, build.all);
        assert.match(build.all, /jstack answer/);
        assert.deepEqual(snapshot(f, s), before);
      });
    }
  }
  test('3b: answering after a sibling lands merges first, checks once, then calls the Lead at the merge', T, async () => {
    const { f, s } = setup({ kind: 'notfixed' }, ['build-ok'], { lead: ['park', 'park'] });
    assert.equal((await run(f, 'drive', 't1')).code, 1);
    const tip = (await status(f)).tip;
    writeFileSync(path.join(f.repo, 'sibling.txt'), 'sibling\n'); f.g('add', 'sibling.txt'); f.g('commit', '-qm', 'sibling');
    assert.equal((await run(f, 'answer', 't1', 'Owner: reconsider after merging')).code, 0);
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 1, d.all);
    assert.deepEqual(leadDirs(f), ['001-suite-red', '002-suite-red']);
    const merged = events(f).find((e) => e.kind === 'base-merged');
    assert.ok(merged, d.all);
    assert.equal(merged.tip, tip);
    assert.equal(leadRun(f, '002-suite-red').tip, merged.merge);
    assert.ok(leadPrompt(f, '002-suite-red').includes('Owner: reconsider after merging'));
    assert.equal(s.log().length, 2);
  });
  test('3c: an answer arriving during a Lead BUILD overtakes it and reaches a fresh Lead', T, async () => {
    const { f, s } = setup({ kind: 'notfixed' }, ['build-ok', 'build-fix'], { lead: ['build', 'park'], late: true });
    const d = await run(f, 'drive', 't1');
    assert.equal(d.code, 1, d.all);
    assert.deepEqual(leadDirs(f), ['001-suite-red', '002-suite-red']);
    assert.ok(leadPrompt(f, '002-suite-red').includes('OWNER-LATE-ANSWER'));
    assert.equal(snapshot(f, s).builds.length, 1);
    assert.equal(s.log().length, 1);
  });
});
