// Contract: T3's independent CLI assertions, with its self-contained throwaway fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tree = fileURLToPath(new URL('../', import.meta.url));
test('claim/report T3 contract', { timeout: 120000 }, () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./fixtures/claim-report.mjs', import.meta.url)), tree], {
    encoding: 'utf8', timeout: 110000,
  });
  assert.equal(r.status, 0, `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`);
  assert.match(r.stdout, /18 passed, 0 failed/);
});
