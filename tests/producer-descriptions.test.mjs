// Origin: the historical plan review exposed descriptions parsed as independent producers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkPlanText } from '../lib/plan.mjs';

const fixture = name => readFileSync(new URL('./fixtures/outcomes/' + name, import.meta.url), 'utf8');
const plan = fixture('plan-complete.md'), request = fixture('request.md');
function problems(by) {
  const changed = plan.replace('| front | P2 |', `| ${by} | P2 |`);
  return checkPlanText(changed, request).problems;
}

test('a builder description or its own tools cannot establish independence', () => {
  for (const by of [
    'builder — screenshots and logs', 'the builder – checks and screenshots',
    'builder and its automated tests', 'builder, their own checks', 'builder and its tests and its logs', "builder's script and its results",
    'builder (screenshots and logs)', 'builder, builder-run checks',
  ]) assert.deepEqual(problems(by), [{kind: 'no-independent-evidence', id: 'O2'}], by);
});

test('a separate producer counts, including after a description', () => {
  for (const by of [
    'builder and reviewer', 'builder, CI', 'builder, QA team', 'builder, testing team',
    'builder — screenshots and logs, reviewer', 'builder and its tests; CI',
    'CI (runs the builder’s suite)', 'build service', 'image-builder CI job',
    'reviewer and builder', 'builder and peer review', 'builder and their tests and reviewer',
  ]) assert.deepEqual(problems(by), [], by);
});

test('a description naming the builder remains part of the producer', () => {
  for (const by of [
    'local run — builder screenshots', 'self-check — by the builder',
    'local run — builder screenshots and logs', 'builder - screenshots and logs',
  ]) assert.deepEqual(problems(by), [{kind: 'no-independent-evidence', id: 'O2'}], by);
  for (const by of ['QA and self-check — by the builder', 'self-check — by the builder; QA']) {
    assert.deepEqual(problems(by), [], by);
  }
});
