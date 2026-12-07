// Done check for jstack B3-4: follow-ups from the independent review of batch 3.
// Run from a jstack checkout: node --test <this file>.
import { test } from 'node:test';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { findTask } from '../lib/store.mjs';
import { startReview, waitRun } from '../lib/runs.mjs';
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const lib = await import(pathToFileURL(path.join(process.cwd(), 'lib', 'trace.mjs')).href);
const T = { timeout: 180000 };
const N = Number(process.env.B34_N || 308); // at base 5e034e3, 308 calls fit only by shortening identity fields to empty previews
const runJson = (f, name) => JSON.parse(readFileSync(path.join(f.taskDir, 'runs', name, 'run.json'), 'utf8'));
const setBudget = (f, b) => {
  const file = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(rec.budget, b);
  writeFileSync(file, JSON.stringify(rec, null, 2));
};

test('must preserve: a failed probe of the unchanged probes.sh after the last reader leaves a passing trace passing', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'b34-'));
  process.env.JSTACK_RECORDS = mkdtempSync(path.join(tmpdir(), 'b34-rec-'));
  cpSync(path.join(process.cwd(), 'tests', 'fixture'), dir, { recursive: true });
  const trace = path.join(dir, 'trace.md');
  lib.seedAnchor(trace);
  const p = lib.probeTrace(trace, 'sh probes.sh no-such-data-dir');
  assert.equal(p.ok, false, 'the probe fails');
  const r = lib.checkTrace(trace, path.join(dir, 'plan.md'));
  assert.equal(r.ok, true, (r.problems ?? []).join('\n'));
});

test('SUMMARY.md names the Lead CLI diagnostics file when the Lead printed on stderr', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-land'], { lead: ['build'] });
  Object.assign(f.env, { JSTACK_CLAUDE: path.join(process.cwd(), 'tests', 'claude-warn.mjs'), B32_FAKE: path.join(process.cwd(), 'tests', 'fake-claude.mjs') });
  f.nana('drive', 't1');
  const s = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  assert.match(s, /lead\/[^\s]*stderr\.log/, 'SUMMARY.md names the stderr.log file');
  assert.ok(!s.includes('B32-SIGNIN-WARNING') || /diagnostic/i.test(s.slice(Math.max(0, s.indexOf('B32-SIGNIN-WARNING') - 300), s.indexOf('B32-SIGNIN-WARNING'))), 'any quoted warning sits under a diagnostics label, not as Lead text');
});

test('with hundreds of unknown effects the handoff still names the earlier handoff and session and keeps shortened arguments', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-sendback', 'build-fix']);
  setBudget(f, { sessionMaxBytes: 4000, maxBuilds: 5, maxReviews: 5 });
  const grow = (session, n) => {
    appendFileSync(session, `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(8000) }] } })}\n`);
    const calls = Array.from({ length: n }, (_, i) => ({ type: 'toolCall', id: `toolu_${i}`, name: 'bash', arguments: { command: `echo B34-ARG-${i}` } }));
    appendFileSync(session, `${JSON.stringify({ type: 'message', message: { role: 'assistant', content: calls } })}\n`);
  };
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  assert.equal(f.nana('review', 't1', '--wait').code, 0);
  grow(runJson(f, '001-build').sessionFile, 1);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const first = runJson(f, '003-build');
  assert.equal(f.nana('review', 't1', '--wait').code, 0);
  grow(first.sessionFile, N);
  const r = f.nana('build', 't1', '--wait');
  assert.equal(r.code, 0, r.all);
  const h2 = readFileSync(runJson(f, '005-build').handoff, 'utf8');
  assert.ok(Buffer.byteLength(h2) <= 64 * 1024, `handoff is ${Buffer.byteLength(h2)} bytes`);
  const d = JSON.parse(h2.slice(h2.indexOf('    {')));
  assert.equal(d.previousHandoff, first.handoff, 'the handoff names the earlier handoff file at top level, unshortened');
  assert.equal(d.previousSession, first.sessionFile, 'the handoff names the old session file at top level, unshortened');
  for (const i of [0, Math.floor(N / 2), N - 1]) assert.ok(h2.includes(`B34-ARG-${i}`), `call ${i} keeps a shortened argument`);
});

test('an unstarted build directory (no run.json) left by a failed admission does not block later builds', T, () => {
  const f = fixture(['build-bug', 'build-fix']);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const d = path.join(f.taskDir, 'runs', '002-build');
  mkdirSync(d);
  writeFileSync(path.join(d, 'session-handoff.md'), 'x');
  f.nana('recover', 't1');
  const b = f.nana('build', 't1', '--message', 'continue', '--wait');
  assert.equal(b.code, 0, b.all);
  assert.equal(f.calls().length, 2, 'the second build ran');
});

// Origin: B3-4 review 002 MUST 1
// Interleave a separate CLI exactly where the review directory has been created,
// as in the kept admission.mjs probe. Inspect files directly, not the archival helper.
test('live review preparation owns admission; failed preparation does not strand a run', T, async () => {
  for (const concurrent of ['recover', 'build', 'normal', 'failure']) {
    const f = fixture(['build-bug', 'review-sendback', 'build-fix']);
    assert.equal(f.nana('build', 't1', '--wait').code, 0);
    const env = { ...process.env };
    const mkdir = fs.mkdirSync;
    const write = fs.writeFileSync;
    const buildDir = path.join(f.taskDir, 'runs', '001-build');
    const before = ['run.json', 'end.json'].map((name) => readFileSync(path.join(buildDir, name), 'utf8'));
    let interleaved = false;
    let rival;
    try {
      Object.assign(process.env, f.env);
      const ctx = findTask('t1');
      fs.mkdirSync = function (dir, ...args) {
        const result = mkdir(dir, ...args);
        if (!interleaved && String(dir).endsWith('002-review')) {
          interleaved = true;
          if (concurrent === 'recover') rival = f.nana('recover', 't1');
          if (concurrent === 'build') rival = f.nana('build', 't1', '--message', 'continue', '--wait');
        }
        return result;
      };
      fs.writeFileSync = function (file, ...args) {
        if (concurrent === 'failure' && String(file).endsWith('review-prompt.md')) throw new Error('injected review preparation failure');
        return write(file, ...args);
      };
      syncBuiltinESMExports();
      if (concurrent === 'failure') {
        assert.throws(() => startReview(ctx), /injected review preparation failure/);
      } else {
        const launched = startReview(ctx);
        assert.equal(launched.runName, '002-review');
      }
      fs.mkdirSync = mkdir;
      fs.writeFileSync = write;
      syncBuiltinESMExports();
      assert.equal(interleaved, true);
      if (rival) assert.notEqual(rival.code, 0, `${concurrent} must refuse live admission: ${rival.all}`);
      if (concurrent === 'failure') {
        assert.equal(existsSync(path.join(f.taskDir, 'run.lock')), false);
        assert.equal(existsSync(path.join(f.taskDir, 'runs', '002-review')), false);
        const retry = f.nana('review', 't1', '--wait');
        assert.equal(retry.code, 0, retry.all);
      } else {
        assert.equal((await waitRun(ctx.paths, { timeoutSecs: 30 })).done, true);
      }
      const reviewDir = path.join(f.taskDir, 'runs', '002-review');
      assert.ok(readFileSync(path.join(reviewDir, 'review-prompt.md'), 'utf8').length > 0);
      const end = JSON.parse(readFileSync(path.join(reviewDir, 'end.json'), 'utf8'));
      assert.equal(end.outcome, 'completed');
      assert.equal(end.verdict, 'SEND-BACK');
      assert.deepEqual(['run.json', 'end.json'].map((name) => readFileSync(path.join(buildDir, name), 'utf8')), before);
      if (concurrent === 'failure') {
        const next = f.nana('build', 't1', '--message', 'continue', '--wait');
        assert.equal(next.code, 0, next.all);
      }
    } finally {
      fs.mkdirSync = mkdir;
      fs.writeFileSync = write;
      syncBuiltinESMExports();
      for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
      Object.assign(process.env, env);
    }
  }
});
