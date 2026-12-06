// Done check for jstack B3-2: CLI warnings the Lead's `claude` prints on stderr are kept apart
// from the Lead's text. Run from a jstack checkout: node --test <this file>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const WRAP = path.join(process.cwd(), 'tests', 'claude-warn.mjs');
const MARK = 'B32-SIGNIN-WARNING';
const T = { timeout: 180000 };
const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');

function warned(modes, lead, extraEnv = {}) {
  const f = fixture(modes, { lead });
  Object.assign(f.env, { JSTACK_CLAUDE: WRAP, B32_FAKE: path.join(process.cwd(), 'tests', 'fake-claude.mjs'), ...extraEnv });
  return f;
}

test('a stderr warning is not part of the Lead decision, its output text or the summary, and is kept in the record', T, () => {
  const f = warned(['build-bug', 'review-sendback', 'build-fix', 'review-land'], ['build']);
  f.nana('drive', 't1');
  const leadDir = path.join(f.taskDir, 'lead');
  const runs = readdirSync(leadDir);
  assert.ok(runs.length >= 1, 'a Lead ran');
  const decisions = read(path.join(f.taskDir, 'decisions.jsonl'));
  assert.match(decisions, /"decision":"BUILD"/, 'the Lead decision was parsed');
  assert.ok(!decisions.includes(MARK), 'the warning is not in the logged Lead body');
  for (const r of runs) assert.ok(!read(path.join(leadDir, r, 'output.md')).includes(MARK), `lead/${r}/output.md holds only the Lead's text`);
  f.nana('report', 't1');
  assert.ok(!read(path.join(f.taskDir, 'SUMMARY.md')).includes(MARK), 'SUMMARY.md does not carry the warning as Lead text');
  const kept = runs.some((r) => readdirSync(path.join(leadDir, r)).some((n) => read(path.join(leadDir, r, n)).includes(MARK)));
  assert.ok(kept, 'the warning is kept in the Lead run record');
});

test('must preserve: a Lead that prints only a warning and no decision is unusable, not parsed from stderr', T, () => {
  const f = warned(['build-bug', 'review-sendback'], ['build'], { B32_STDERR_ONLY: '1' });
  const d = f.nana('drive', 't1');
  assert.match(d.all, /unusable|no decision|DECISION/i, d.all);
  assert.ok(!read(path.join(f.taskDir, 'decisions.jsonl')).includes('"by":"lead"'), 'no Lead decision was logged');
});
