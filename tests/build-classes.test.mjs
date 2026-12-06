// Origin: B2-5
// Contract check for jstack B2-5: the build budget counts a build by what it left, and status shows each build's class.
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
const classes = (s) => builds(s).map((r) => r.class);

test('infrastructure failure with no change is free; a no-progress stop with a commit and a real repair count', T, () => {
  const { s, text } = task(['infra', 'partial', 'repair']);
  assert.equal(s.budget.builds.split('/')[0], '2', `builds used: ${s.budget.builds}`);
  assert.deepEqual(classes(s), ['infrastructure', 'partial-progress', 'repair']);
  assert.deepEqual(builds(s).map((r) => r.charge), [0, 1, 1]);
  for (const c of ['infrastructure', 'partial-progress', 'repair']) assert.ok(text.includes(c), `status or report text names class ${c}`);
});

test('an evidence-only build and a repeated no-change build are separate classes; the repetition is charged', T, () => {
  const { s, text } = task(['repair', 'evidence', 'evidence']);
  assert.deepEqual(classes(s), ['repair', 'evidence-only', 'repetition']);
  assert.equal(builds(s)[2].charge, 1, 'the repetition is charged');
  for (const c of ['evidence-only', 'repetition']) assert.ok(text.includes(c), `status or report text names class ${c}`);
});

test('commits brought in from the base are not builder progress', T, () => {
  const f = fixture([]);
  Object.assign(f.env, { JSTACK_PI: FAKE, B25_MODES: 'ff-base-then-infra', B25_STATE: f.state, JSTACK_POLL_SECS: '0.2' });
  for (const i of [1, 2, 3]) f.g('commit', '--allow-empty', '-q', '-m', `base moved ${i}`);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const s = f.status();
  const b = builds(s)[0];
  assert.equal(b.builderCommits, 0, `the 3 base commits the build fast-forwarded are not builder commits: ${JSON.stringify(b)}`);
  assert.equal(b.class, 'infrastructure', 'an infrastructure failure that only brought in base history is infrastructure');
});
