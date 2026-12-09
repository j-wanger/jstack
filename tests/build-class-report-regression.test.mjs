// Origin: B2-5 review 002-review evidence/jstack-repro/probe.mjs (auth DONE repeats)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { infrastructureError } from '../lib/build-class.mjs';

test('a failed build with DONE first-line prose about expected infrastructure errors is not infrastructure', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'b25-report-regression-'));
  try {
    writeFileSync(path.join(dir, 'report.md'), 'VERDICT: DONE\nThe 401 path returns an auth error as expected; handles rate limit.\n');
    const build = (name) => ({ name, dir,
      run: { startTip: 'tip' },
      end: { outcome: 'failed', exitCode: 3, reportVerdict: 'DONE', endTip: 'tip', commits: [] },
    });
    assert.equal(infrastructureError(build('001-build')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
