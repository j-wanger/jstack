// Origin: S-3a held red suites after REVIEW of a stopped or failed builder.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { events, leadPrompt, leadRun, run, runsOf, setup, snapshot, status, T } from './s3a-fixture.mjs';

// Simulate another task landing between drive's first merge and its next step.
function landAgain(f) {
  f.env.SIBLING_REPO = f.repo;
  f.g('config', 'core.hooksPath', f.root);
  writeFileSync(join(f.root, 'post-merge'), `#!/bin/sh
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
if ! test -f "$SIBLING_REPO/second.txt"; then
  echo second > "$SIBLING_REPO/second.txt"
  git -C "$SIBLING_REPO" add second.txt
  git -C "$SIBLING_REPO" commit -qm second
fi
`, { mode: 0o755 });
}

describe('Owner releases a red suite after Lead REVIEW', { concurrency: 3 }, () => {
  for (const [mode, stop] of [['build-partial', 'builder-stopped'], ['commit-crash', 'build-failed']]) {
    for (const [release, moves, hold] of [
      ['answer', 0, 'park'], ['scope', 0, 'stop'],
      ['answer', 1, 'park'], ['scope', 1, 'stop'], ['note', 1, 'park'], ['answer', 2, 'park'],
    ]) {
      test(`${stop} then ${hold}, ${release} with ${moves} sibling commits`, T, async t => {
        const { f, s } = setup({ kind: 'notfixed' }, [mode], { lead: ['review', hold, 'park'] });
        t.after(() => rmSync(f.root, { recursive: true, force: true }));
        const first = await run(f, 'drive', 't1');
        assert.equal(first.code, 1, first.all);
        const before = snapshot(f, s);
        assert.deepEqual(before.leads, [`001-${stop}`, '002-suite-red']);
        const tip = leadRun(f, '002-suite-red').tip;
        if (moves) {
          writeFileSync(join(f.repo, 'sibling.txt'), 'sibling\n');
          f.g('add', 'sibling.txt'); f.g('commit', '-qm', 'sibling');
        }
        const held = await run(f, 'drive', 't1');
        assert.equal(held.code, 1, held.all);
        assert.match(held.all, /jstack answer/);
        assert.deepEqual(snapshot(f, s), before);
        assert.equal(f.wg('rev-parse', 'HEAD'), tip);

        const args = release === 'note' ? ['note', 't1', '--kind', 'decision', '--source', 'owner 2026-12-14']
          : release === 'scope' ? ['answer', 't1', '--scope'] : ['answer', 't1'];
        const text = 'Preserve the existing checkout label.';
        const answer = await run(f, ...args, text);
        assert.equal(answer.code, 0, answer.all);
        if (moves) assert.equal((await status(f)).state, 'base-moved');
        if (moves === 2) landAgain(f);
        const drive = await run(f, 'drive', 't1');
        assert.equal(drive.code, 1, drive.all);
        const after = await status(f);
        const log = events(f);
        const merges = log.filter(e => e.kind === 'base-merged');
        assert.equal(merges.length, moves, drive.all);
        if (moves) {
          assert.equal(merges[0].tip, tip);
          if (moves === 2) assert.equal(merges[1].tip, merges[0].merge);
          assert.equal(merges.at(-1).merge, after.tip);
          assert.notEqual(after.tip, tip);
        } else assert.equal(after.tip, tip);
        assert.equal(after.baseContained, true);
        assert.deepEqual(log.filter(e => e.kind === 'checks').map(e => e.revision), moves ? [tip, after.tip] : [tip]);
        assert.deepEqual(snapshot(f, s), {
          ...before, leads: [...before.leads, '003-suite-red'], checks: before.checks + Number(moves > 0), suite: before.suite + Number(moves > 0),
        });
        assert.equal(leadRun(f, '003-suite-red').tip, after.tip);
        assert.ok(leadPrompt(f, '003-suite-red').includes(text));
        assert.deepEqual(runsOf(f, 'review'), []);
        assert.match(after.next, /jstack answer/);
      });
    }

    test(`${stop} still needs a fresh decision if the merged suite passes`, T, async t => {
      const { f } = setup({}, [mode], { lead: ['review', 'park', 'park'] });
      t.after(() => rmSync(f.root, { recursive: true, force: true }));
      writeFileSync(f.env.S3A_SUITE, "import { existsSync } from 'node:fs'; process.exitCode = existsSync('sibling.txt') ? 0 : 1;");
      assert.equal((await run(f, 'drive', 't1')).code, 1);
      writeFileSync(join(f.repo, 'sibling.txt'), 'sibling\n');
      f.g('add', 'sibling.txt'); f.g('commit', '-qm', 'sibling');
      assert.equal((await run(f, 'answer', 't1', 'Reconsider with the sibling.')).code, 0);
      const drive = await run(f, 'drive', 't1');
      assert.equal(drive.code, 1, drive.all);
      const after = await status(f);
      assert.equal(after.baseContained, true);
      assert.deepEqual(events(f).filter(e => e.kind === 'checks').map(e => e.pass), [false, true]);
      assert.equal(leadRun(f, `003-${stop}`).tip, after.tip);
      assert.deepEqual(runsOf(f, 'review'), []);
    });
  }
});
