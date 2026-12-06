// Origin: B2-5 review 002-review evidence/jstack-repro/probe.mjs (auth DONE repeats)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { classifyBuilds } from '../lib/build-class.mjs';

test('DONE reports discussing expected infrastructure errors cannot make no-work repetitions free', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'b25-report-regression-'));
  try {
    writeFileSync(path.join(dir, 'report.md'), 'VERDICT: DONE\nThe 401 path returns an auth error as expected; handles rate limit.\n');
    const build = (name) => ({ name, dir,
      run: { startTip: 'tip', startFingerprint: 'content' },
      end: { outcome: 'completed', reportVerdict: 'DONE', endTip: 'tip', dirtyFingerprint: 'content', commits: [] },
    });
    const builds = classifyBuilds([build('001-build'), build('002-build')]);
    assert.deepEqual(builds.map((b) => [b.class, b.charge]), [['evidence-only', 1], ['repetition', 1]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
