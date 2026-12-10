import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../lib/launch.mjs';

test('render refuses mismatches and treats values as data', () => {
  assert.throws(() => render('{{KEPT}}', { KEPT: 1, EXTRA: 2 }), /EXTRA/);
  assert.throws(() => render('{{MISSING}}', {}), /MISSING/);
  assert.equal(render('{{KEPT}}', { KEPT: '{{DATA}} and {{CHECKS}}' }), '{{DATA}} and {{CHECKS}}');
});
