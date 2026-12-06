// Origin: B2-3 review 002 MUST 1
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';
import { findTask } from '../lib/store.mjs';
import { startBuild } from '../lib/runs.mjs';
import { deriveStatus } from '../lib/status.mjs';
import { report, formatReport } from '../lib/report.mjs';

test('a prepared successor whose lock acquisition fails is not reported as a session switch', () => {
  const f = fixture(['build-bug']);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const env = { ...process.env };
  const originalOpen = fs.openSync;
  try {
    Object.assign(process.env, f.env);
    const ctx = findTask('t1');
    ctx.record.budget.sessionMaxBytes = 1;
    const old = JSON.parse(fs.readFileSync(path.join(ctx.paths.runs, '001-build/run.json'))).sessionFile;
    const oldBytes = fs.readFileSync(old);
    fs.openSync = function (file, ...args) {
      if (file === ctx.paths.lock && args[0] === 'wx') {
        throw Object.assign(new Error('injected lock I/O failure'), { code: 'EACCES' });
      }
      return originalOpen(file, ...args);
    };
    syncBuiltinESMExports();
    assert.throws(() => startBuild(ctx, { message: 'Continue the work' }), /injected lock I\/O failure/);
    fs.openSync = originalOpen;
    syncBuiltinESMExports();
    const dir = path.join(ctx.paths.runs, '002-build');
    const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json')));
    assert.equal(run.supervisorPid, undefined);
    assert.equal(f.calls().length, 1);
    assert.equal(run.previousSession, old);
    assert.ok(fs.existsSync(run.handoff));
    assert.deepEqual(fs.readFileSync(old), oldBytes);
    // Isolate presentation from the pre-existing missing-end recovery problem.
    fs.writeFileSync(path.join(dir, 'end.json'), JSON.stringify({ outcome: 'interrupted' }));
    const status = deriveStatus(ctx);
    assert.deepEqual(status.sessionSwitches, []);
    assert.ok(!status.notes.some((n) => n.includes('session switched')));
    const facts = report(ctx);
    assert.deepEqual(facts.sessionSwitches, []);
    assert.doesNotMatch(formatReport(facts), /session switched/);
  } finally {
    fs.openSync = originalOpen;
    syncBuiltinESMExports();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  }
});
