// Origin: B3-3 review 002 — realistic pending calls refused; failed handoff blocks admission.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fixture } from './helpers.mjs';

const run = (f, name) => JSON.parse(readFileSync(path.join(f.taskDir, 'runs', name, 'run.json'), 'utf8'));
function setup() {
  const f = fixture(['build-bug', 'build-fix', 'build-fix']);
  const file = path.join(f.taskDir, 'task.json');
  const task = JSON.parse(readFileSync(file, 'utf8'));
  task.budget.sessionMaxBytes = 4000;
  writeFileSync(file, JSON.stringify(task));
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  return f;
}
function pending(file, calls) {
  appendFileSync(file, JSON.stringify({ message: { role: 'assistant', content: calls } }) + '\n');
}

test('245 realistic unknown calls fit without repeated absolute-path markers', () => {
  const f = setup();
  const old = run(f, '001-build').sessionFile;
  const calls = Array.from({ length: 245 }, (_, i) => ({
    type: 'toolCall', id: `toolu_pending_edit_${i}`, name: i % 2 ? 'edit' : 'write',
    arguments: { path: 'src/feature.mjs', content: 'replacement text\n'.repeat(1500) },
  }));
  pending(old, calls);
  const result = f.nana('build', 't1', '--message', 'continue', '--wait');
  assert.equal(result.code, 0, result.all);
  const next = run(f, '002-build');
  const text = readFileSync(next.handoff, 'utf8');
  assert.ok(Buffer.byteLength(text) <= 65536);
  const data = JSON.parse(text.slice(text.indexOf('    {')));
  // Count and compare against the original input, not the handoff's full-record sidecar.
  assert.equal(data.unknownEffects.calls.length, calls.length);
  assert.deepEqual(data.unknownEffects.calls.map(c => [c.id, c.name, c.sessionFile]), calls.map(c => [c.id, c.name, old]));
});

test('failed handoffs leave no unfinished run and the corrected build is admitted', () => {
  const f = setup();
  const old = run(f, '001-build').sessionFile;
  const original = readFileSync(old, 'utf8');
  pending(old, [{ type: 'toolCall', id: 'x'.repeat(70000), name: 'bash', arguments: { command: 'submit-job' } }]);
  const refused = f.nana('build', 't1', '--message', 'continue', '--wait');
  assert.notEqual(refused.code, 0);
  assert.match(refused.all, /64 KiB/);
  assert.equal(existsSync(path.join(f.taskDir, 'runs', '002-build')), false);
  writeFileSync(old, original + '\n' + ' '.repeat(5000));
  assert.equal(f.nana('build', 't1', '--message', 'continue', '--wait').code, 0);
  const second = run(f, '002-build');
  const full = readFileSync(second.handoff + '.json', 'utf8');
  writeFileSync(second.handoff + '.json', '{');
  appendFileSync(second.sessionFile, '\n' + ' '.repeat(5000));
  const malformed = f.nana('build', 't1', '--message', 'continue', '--wait');
  assert.notEqual(malformed.code, 0);
  assert.equal(existsSync(path.join(f.taskDir, 'runs', '003-build')), false);
  writeFileSync(second.handoff + '.json', full);
  const corrected = f.nana('build', 't1', '--message', 'continue', '--wait');
  assert.equal(corrected.code, 0, corrected.all);
  assert.ok(existsSync(path.join(f.taskDir, 'runs', '003-build', 'end.json')));
});
