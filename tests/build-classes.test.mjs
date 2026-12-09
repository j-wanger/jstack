// Origin: B2-5
// S-3b: every build counts; attribution still excludes imported base history.
// Run from a jstack checkout: node --test <this file>. Uses the checkout's tests/helpers.mjs and fake-builder.mjs beside this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-build-classes.mjs');
chmodSync(FAKE, 0o755);
const T = { timeout: 180000 };

function task(modes) {
  const f = fixture([]);
  Object.assign(f.env, { JSTACK_PI: FAKE, B25_MODES: modes.join(','), B25_STATE: f.state, JSTACK_POLL_SECS: '0.2' });
  const file = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  Object.assign(rec.budget, { noProgressSecs: 2, commandWaitSecs: 5, maxBuilds: 6 });
  writeFileSync(file, JSON.stringify(rec, null, 2));
  for (const [i] of modes.entries()) {
    const b = i === 0 ? f.nana('build', 't1', '--wait') : f.nana('build', 't1', '--wait', '--message', `attempt ${i + 1}`);
    assert.equal(b.code, 0, b.all);
  }
  return { f, s: f.status(), text: f.nana('status', 't1').out + f.nana('report', 't1').out };
}
const builds = (s) => s.runs.filter((r) => r.name.endsWith('build'));
test('every build counts, including infrastructure failure and a no-progress stop', T, () => {
  const { s, text } = task(['infra', 'partial', 'repair']);
  assert.equal(s.budget.builds, '3/6');
  assert.deepEqual(builds(s).map((r) => r.outcome), ['failed', 'no-progress', 'completed']);
  for (const b of builds(s)) assert.ok(text.includes(`build ${b.name}: ${b.outcome}, ${b.builderCommits} builder commit(s)`), text);
  assert.doesNotMatch(text, /charge|class:/);
});

test('commits brought in from the base are not builder progress', T, () => {
  const f = fixture([]);
  Object.assign(f.env, { JSTACK_PI: FAKE, B25_MODES: 'ff-base-then-infra', B25_STATE: f.state, JSTACK_POLL_SECS: '0.2' });
  for (const i of [1, 2, 3]) f.g('commit', '--allow-empty', '-q', '-m', `base moved ${i}`);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const s = f.status();
  const b = builds(s)[0];
  assert.equal(b.builderCommits, 0, `the 3 base commits the build fast-forwarded are not builder commits: ${JSON.stringify(b)}`);
  assert.match(f.nana('status', 't1').out, /build 001-build: failed, 0 builder commit\(s\)/);
});
