import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';

const T = { timeout: 90000 };

test('a reviewer screenshot over 1 MiB is kept; other large files and huge images are not', T, () => {
  const f = fixture(['build-ok', 'review-screenshot']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'end.json'), 'utf8'));
  assert.equal(end.verdict, 'LAND');
  assert.ok(end.evidence.includes('jstack-repro/screen.png'), JSON.stringify(end.evidence));
  const kept = path.join(f.taskDir, 'runs', '002-review', 'evidence', 'jstack-repro', 'screen.png');
  assert.equal(statSync(kept).size, 3 * 1024 * 1024);
  assert.ok(!end.evidence.includes('jstack-repro/big.log'), 'a large non-image file is still skipped');
  assert.ok(!end.evidence.includes('jstack-repro/huge.png'), 'an image over the image limit is skipped');
  assert.ok(!existsSync(path.join(f.taskDir, 'runs', '002-review', 'evidence', 'jstack-repro', 'big.log')));
});
