// Origin: CAUSAL-RUN4.md rank 5 (L4, jstack D1). SUMMARY.md is a trust surface: it must not report a
// passing check as FAIL, and must show why a done check failed at base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';
import { formatSummary, summaryFacts } from '../lib/summary.mjs';
import { findTask } from '../lib/store.mjs';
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
  assert.match(s, new RegExp(`^- cat feature\\.txt — pass; .*; done check; at base ${base}: FAIL \\(exit 1; output: "cat: feature\\.txt: No such file or directory"\\)$`, 'm'), s);
  assert.equal(s.split('Open question: should feature.txt end without a newline?').length - 1, 1, s);
  const at = (h) => s.indexOf(h);
  assert.ok(at('## What is still risky') > 0 && at('## What is still risky') < at('## What changed') && at('## What changed') < at('## How it was checked'), s);
});

test('summary shows the failing test and its error for a node --test done check, not the runner footer', T, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'nana-done-'));
  const file = path.join(dir, 'feature.test.mjs');
  writeFileSync(file, "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync } from 'node:fs';\ntest('feature file exists', () => { assert.ok(existsSync('feature.txt'), 'feature.txt is missing'); });\n");
  // Under `node --test`, NODE_TEST_CONTEXT would make the check's runner report to this one instead.
  const check = `env -u NODE_TEST_CONTEXT node --test ${file}`;
  const f = fixture(['build-reported', 'review-probes'], { checks: [check], extra: ['--playbook', 'feature'] });
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  const s = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  const line = s.split('\n').find((l) => l.startsWith(`- ${check} — pass;`));
  assert.ok(line, s);
  assert.match(line, /at base [0-9a-f]{40}: FAIL \(exit 1; output: "not ok 1 - feature file exists \| .*feature\.txt is missing.* \| # fail 1"\)$/, line);
  assert.doesNotMatch(line, /duration_ms|# todo/, line);
});

// Origin: review of CAUSAL-RUN4 fixes. Records written before `infra-failed` existed store a failed
// review checkout as `failed` with the git error; no reviewer ran, so it must not read as "started".
test('a legacy failed review checkout record reads as not started and does not trigger the two-failure stop', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  f.nana('check', 't1');
  const tip = f.wg('rev-parse', 'HEAD');
  for (const name of ['002-review', '003-review']) {
    const dir = path.join(f.taskDir, 'runs', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'run.json'), JSON.stringify({ kind: 'review', revision: tip, state: 'running' }));
    writeFileSync(path.join(dir, 'end.json'), JSON.stringify({ outcome: 'failed', error: `git worktree add --detach /tmp/jstack-review-1-x ${tip} failed in ${f.worktree}: Preparing worktree (detached HEAD)\nerror: unable to open loose object d428df7b: Permission denied`, endedAt: new Date().toISOString() }));
    writeFileSync(path.join(dir, 'review.md'), '');
  }
  const s = f.status();
  assert.deepEqual(s.reviewAttempts.notStarted.map((r) => [r.run, r.stage]), [['002-review', 'checkout'], ['003-review', 'checkout']]);
  assert.equal(s.reviewAttempts.didNotComplete.length, 0);
  assert.equal(f.nana('report', 't1').code, 0);
  const summary = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  assert.match(summary, new RegExp(`^- 003-review: did not start \\(infrastructure: checkout failed\\); revision ${tip}; not counted`, 'm'), summary);
  assert.doesNotMatch(summary, /started and did not complete/, summary);
  const r = f.nana('review', 't1', '--wait');
  assert.doesNotMatch(r.all, /twice in a row/, r.all);
  assert.equal(r.code, 0, r.all);
});

test('summary says what was not verified when the task tip is unknown', T, () => {
  const f = fixture(['build-ok']);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  process.env.JSTACK_RECORDS = f.env.JSTACK_RECORDS;
  const ctx = findTask('proj/t1');
  // As when git is unavailable: the report breaks and no tip or acceptance can be read.
  const facts = { ...summaryFacts(ctx), state: 'broken', tip: '', acc: null, checksCurrent: false, commitsOutsideBuilds: [] };
  const s = formatSummary(ctx, facts);
  assert.match(s, /^- Not verified: the task tip is unknown/m, s);
  assert.match(s, /^- Commits outside builder runs: not verified$/m, s);
});
