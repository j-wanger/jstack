// Origin: B2-3
// Done check for jstack B2-3: a builder session past its size limit is continued in a fresh session
// from a recorded handoff, with no work lost. Run from a jstack checkout: node --test <this file>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };
const LIMIT = 4000;
const UNKNOWN = 'B23-UNKNOWN-CALL sh scripts/submit-mac-job.sh --scheme App';

test('an oversized session is replaced by a fresh one with a handoff; worktree, uncommitted change and commits unchanged', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix']);
  const file = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  rec.budget.sessionMaxBytes = LIMIT;
  writeFileSync(file, JSON.stringify(rec, null, 2));

  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  assert.equal(f.nana('review', 't1', '--wait').code, 0);
  const run1 = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '001-build', 'run.json'), 'utf8'));
  const old = run1.sessionFile;
  // The old session grows past the limit and ends with a tool call that has no recorded result.
  const at = new Date().toISOString();
  appendFileSync(old, `${JSON.stringify({ type: 'message', timestamp: at, message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(LIMIT * 2) }] } })}\n`);
  appendFileSync(old, `${JSON.stringify({ type: 'message', timestamp: at, message: { role: 'assistant', content: [{ type: 'toolCall', id: 'call_b23', name: 'bash', arguments: { command: UNKNOWN } }] } })}\n`);
  const oldBytes = statSync(old).size;
  assert.ok(oldBytes > LIMIT);
  writeFileSync(path.join(f.worktree, 'keep.txt'), 'uncommitted work\n');
  const commitsBefore = f.wg('log', '--format=%H %s');

  const b = f.nana('build', 't1', '--wait');
  assert.equal(b.code, 0, b.all);
  const run2 = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '003-build', 'run.json'), 'utf8'));
  assert.notEqual(run2.sessionFile, old, 'the next build starts a new session file');
  assert.equal(run2.continuedSession, false);
  const recordText = JSON.stringify(run2) + (existsSync(path.join(f.taskDir, 'events.jsonl')) ? readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8') : '');
  assert.ok(recordText.includes(path.basename(old)), 'the record names the old session');
  assert.ok(recordText.includes(String(LIMIT)), 'the record names the limit');
  assert.ok(existsSync(old) && statSync(old).size === oldBytes, 'the old session is kept, unchanged');

  const call = f.calls().at(-1);
  const prompt = call.args.map((a, i) => (call.args[i - 1] === '--append-system-prompt' && existsSync(a) ? readFileSync(a, 'utf8') : a)).join('\n');
  assert.match(prompt, /handoff/i, 'the new session gets a handoff');
  assert.ok(prompt.includes(UNKNOWN), 'the call without a recorded result is named in the handoff');
  assert.match(prompt.slice(prompt.indexOf(UNKNOWN) - 400, prompt.indexOf(UNKNOWN) + 400), /unknown|no recorded result|may have/i, 'it is marked as an unknown effect');

  assert.equal(readFileSync(path.join(f.worktree, 'keep.txt'), 'utf8'), 'uncommitted work\n', 'the uncommitted change is kept');
  const commitsAfter = f.wg('log', '--format=%H %s');
  assert.ok(commitsAfter.endsWith(commitsBefore), 'earlier commits are unchanged');
});

test('a session under the limit is still continued', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix']);
  const file = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  rec.budget.sessionMaxBytes = 10 * 1024 * 1024;
  writeFileSync(file, JSON.stringify(rec, null, 2));
  f.nana('build', 't1', '--wait'); f.nana('review', 't1', '--wait');
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const run1 = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '001-build', 'run.json'), 'utf8'));
  const run2 = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '003-build', 'run.json'), 'utf8'));
  assert.equal(run2.sessionFile, run1.sessionFile);
  assert.equal(run2.continuedSession, true);
});
