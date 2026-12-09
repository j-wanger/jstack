// Done check for jstack B3-3: a builder session handoff stays bounded and does not embed earlier
// handoffs; a no-progress build is stopped once and not retried. Run from a jstack checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };
const LIMIT = 4000;
const BOUND = 64 * 1024;
const setBudget = (f, b) => {
  const file = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(rec.budget, b);
  writeFileSync(file, JSON.stringify(rec, null, 2));
};
const runJson = (f, name) => JSON.parse(readFileSync(path.join(f.taskDir, 'runs', name, 'run.json'), 'utf8'));
const grow = (session, marker) => {
  const at = new Date().toISOString();
  appendFileSync(session, `${JSON.stringify({ type: 'message', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(LIMIT * 2) }] } })}\n`);
  appendFileSync(session, `${JSON.stringify({ type: 'message', timestamp: at, message: { role: 'assistant', content: [{ type: 'toolCall', id: `call_${marker}`, name: 'bash', arguments: { command: marker } }] } })}\n`);
};

test('a second session switch writes a bounded handoff that carries earlier unknown effects without embedding the earlier handoff', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-sendback', 'build-fix']);
  setBudget(f, { sessionMaxBytes: LIMIT, maxBuilds: 5, maxReviews: 5 });
  const BIG = `B33-BIG-NOTE ${'y'.repeat(300 * 1024)}`;
  assert.equal(f.nana('note', 't1', '--kind', 'observation', '--source', 'seat 2026-12-06', BIG).code, 0);

  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  assert.equal(f.nana('review', 't1', '--wait').code, 0);
  grow(runJson(f, '001-build').sessionFile, 'B33-UNKNOWN-ONE sh submit-job.sh');
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const first = runJson(f, '003-build');
  assert.ok(first.handoff && existsSync(first.handoff), 'the first switch wrote a handoff');

  assert.equal(f.nana('review', 't1', '--wait').code, 0);
  grow(first.sessionFile, 'B33-UNKNOWN-TWO sh submit-job.sh --again');
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const second = runJson(f, '005-build');
  assert.ok(second.handoff && existsSync(second.handoff), 'the second switch wrote a handoff');
  assert.notEqual(second.sessionFile, first.sessionFile);

  const h1 = readFileSync(first.handoff, 'utf8');
  const h2 = readFileSync(second.handoff, 'utf8');
  for (const [name, h] of [['first', h1], ['second', h2]]) {
    assert.ok(Buffer.byteLength(h) <= BOUND, `the ${name} handoff is ${Buffer.byteLength(h)} bytes, over ${BOUND}`);
    assert.ok(!h.includes('y'.repeat(70 * 1024)), `the ${name} handoff embeds the 300 KiB note whole`);
  }
  assert.equal(h2.split('Builder session handoff').length - 1, 1, 'the second handoff embeds the first handoff');
  assert.ok(h2.includes('B33-UNKNOWN-TWO'), 'the new unknown effect is named');
  assert.ok(h2.includes('B33-UNKNOWN-ONE'), 'the earlier unknown effect is carried forward');
  assert.ok(h2.includes(path.basename(first.handoff)) || h2.includes(first.handoff), 'the second handoff points to the first one');
});

test('a builder that makes no progress is stopped once as no-progress and not retried', T, () => {
  const f = fixture(['hang']);
  setBudget(f, { noProgressSecs: 2, commandWaitSecs: 3 });
  const b = f.nana('build', 't1', '--wait');
  assert.equal(b.code, 0, b.all);
  const s = f.status();
  assert.equal(s.lastBuild.outcome, 'no-progress', JSON.stringify(s.lastBuild));
  assert.equal(f.calls().length, 1, 'the build command ran the builder once');
});

test('a no-progress stop ends drive without a Lead; a re-drive re-runs it', T, () => {
  const f = fixture(['hang', 'build-ok', 'review-land'], { lead: ['park'] });
  setBudget(f, { noProgressSecs: 2, commandWaitSecs: 3 });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.match(d.out, /drive: stopped.*001-build.*no.progress.*jstack drive proj\/t1/);
  assert.equal(f.calls().length, 1, 'drive did not start a second build on its own');
  assert.equal(f.leadCalls().length, 0);
  assert.equal(f.nana('drive', 't1').code, 0);
  assert.equal(f.status().state, 'integrated');
  assert.equal(f.leadCalls().length, 0);
});
