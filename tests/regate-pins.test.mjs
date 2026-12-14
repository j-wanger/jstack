// Origin: H-1 full-review replay. A fresh suite pass cleared the original
// base stop despite an edited or missing --pin file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './helpers.mjs';

function stopped(t, suite = 'true') {
  const dir = mkdtempSync(join(tmpdir(), 'regate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pin = join(dir, 'external input');
  writeFileSync(pin, 'original');
  const f = fixture([], {
    checks: [`test -f "$FAKE_PI_STATE/green" && { ${suite}; }`],
    extra: ['--playbook', 'feature', '--done', 'test -f feature.txt', '--pin', pin],
  });
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  f.env.EXTERNAL_INPUT = pin;
  const gate = () => f.nana('gate', 't1');
  const clears = () => readFileSync(join(f.taskDir, 'events.jsonl'), 'utf8').trim()
    .split('\n').map(JSON.parse).filter(e => e.kind === 'base-gate-cleared');
  const red = gate();
  assert.equal(red.code, 1, red.all);
  assert.equal(f.status().state, 'base-gate');
  writeFileSync(join(f.state, 'green'), '');
  function blocked() {
    const result = gate();
    assert.equal(result.code, 1, result.all);
    assert.ok(result.all.includes(pin), result.all);
    assert.doesNotMatch(result.all, /gate: pass/);
    assert.equal(clears().length, 0);
    assert.equal(f.status().state, 'base-gate');
    return result.all;
  }
  return { f, pin, gate, clears, blocked };
}

test('a changed pin cannot clear a red base gate until an authorized check-change', t => {
  const { f, pin, gate, clears, blocked } = stopped(t, 'touch "$FAKE_PI_STATE/ran"');
  writeFileSync(pin, 'updated');
  assert.match(blocked(), /check-change proj\/t1/);
  assert.equal(existsSync(join(f.state, 'ran')), false);
  const change = f.nana('check-change', 't1', '--reason', 'owner approved the updated input');
  assert.equal(change.code, 0, change.all);
  const green = gate();
  assert.equal(green.code, 0, green.all);
  assert.equal(f.status().state, 'ready-to-build');
  assert.equal(existsSync(join(f.state, 'ran')), true);
  const generation = JSON.parse(readFileSync(join(f.taskDir, 'task.json'))).checkGeneration;
  assert.ok(generation);
  assert.deepEqual(clears().map(e => [e.checkGeneration, e.cleared]), [[generation, []]]);
});

test('a missing pin cannot clear the base gate; restoring the original bytes permits re-gating', t => {
  const { f, pin, gate, clears, blocked } = stopped(t);
  rmSync(pin);
  assert.match(blocked(), /restore/);
  writeFileSync(pin, 'original');
  const result = gate();
  assert.equal(result.code, 0, result.all);
  assert.equal(f.status().state, 'ready-to-build');
  assert.deepEqual(clears().map(e => e.cleared.length), [1]);
});

test('pin drift during a passing re-gate blocks publication of the clear', t => {
  const { pin, blocked } = stopped(t, 'printf changed > "$EXTERNAL_INPUT"');
  blocked();
  assert.equal(readFileSync(pin, 'utf8'), 'changed');
});
