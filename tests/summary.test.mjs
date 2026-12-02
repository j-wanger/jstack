// Origin: CAUSAL-RUN4.md rank 5 (L4, jstack D1). SUMMARY.md is a trust surface: it must not report a
// passing check as FAIL, and must show why a done check failed at base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';
const T = { timeout: 120000 };

test('summary gives each check its own status when one passes and one fails', T, () => {
  const f = fixture(['build-ok'], { checks: ['test -f feature.txt', 'test -f nonexistent.txt'] });
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  f.nana('check', 't1');
  assert.equal(f.nana('report', 't1').code, 0);
  const s = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  assert.match(s, /^- test -f feature\.txt — pass; /m, s);
  assert.match(s, /^- test -f nonexistent\.txt — FAIL \(exit 1; no output\); /m, s);
  assert.match(s, /^- Check fails at tip: test -f nonexistent\.txt \(exit 1; no output\)$/m, s);
});

test('summary shows why each done check failed at base, quotes builder reports once, risk first', T, () => {
  const f = fixture(['build-reported', 'review-probes'], { checks: ['cat feature.txt'], extra: ['--playbook', 'feature'] });
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  const s = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  const base = f.g('rev-list', '--max-parents=0', 'main');
  assert.match(s, new RegExp(`^- cat feature\\.txt — pass; .*; done check; at base ${base}: FAIL \\(exit 1; output tail: "cat: feature\\.txt: No such file or directory"\\)$`, 'm'), s);
  assert.equal(s.split('Open question: should feature.txt end without a newline?').length - 1, 1, s);
  const at = (h) => s.indexOf(h);
  assert.ok(at('## What is still risky') > 0 && at('## What is still risky') < at('## What changed') && at('## What changed') < at('## How it was checked'), s);
});
