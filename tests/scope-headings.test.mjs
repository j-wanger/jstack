// Origin: archived review replay of 60a23f3. A formatted exclusion let the task
// pass even though the required outcome was explicitly deferred.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bindPlanRow } from '../lib/plan.mjs';
import { fixture } from './helpers.mjs';

const dir = mkdtempSync(path.join(tmpdir(), 'scope-'));
const plan = path.join(dir, 'plan.md');
writeFileSync(plan, `| id | goal | rests on | promises |
|---|---|---|---|
| P1 | editor | no external data | reopen an edit |

## Outcomes
| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Preserve edits. | edit and reopen | UI check | reviewer | P1 |
`);
test.after(() => rmSync(dir, { recursive: true, force: true }));
const brief = (outcome, promise) =>
  `## Outcomes\nIntroduction\n${outcome}\nO1 Preserve edits.\n## Promises\nIntroduction\n${promise}\nreopen an edit\n`;
const bind = (outcome, promise) => bindPlanRow(plan, 'P1', brief(outcome, promise));

test('Markdown decorations cannot make an excluded outcome or promise count', () => {
  for (const h of [
    '### **Not in scope**', '### _Out of scope_', '### `Not in scope`',
    '### Out-of-scope', '### **Not** in scope for now', '### Out - of - scope', '### 2. Not in scope', '### **2)** Not in this task',
    '   ### Not   in scope:', '### _Not in scope_\n#### Must not block',
    '### **Not in scope**\n#### More\n##### Detail\n#### Notes',
  ]) {
    assert.throws(() => bind(h, ''), /missing outcomes O1/, h);
    assert.throws(() => bind('', h), /missing promises/, h);
  }
});

test('binding headings, siblings and ordinary prose still carry both commitments', () => {
  for (const h of [
    '### Out of scope for v1 but **must** not block', '### _Not in scope_ but shall not **block**',
    '### Not in scope\n#### Other items\n### Delivery', '### Not in scope\n###',
    '### O1 Future imports', '### Not in scope\n### Not in scope but must not block',
    'A label in a sentence is **not in scope** here.', '### Out of scopeish',
  ]) assert.doesNotThrow(() => bind(h, h), h);
});

test('start refuses a brief carrying its only outcome inside a formatted exclusion', () => {
  assert.throws(() => fixture([], { brief: brief('### **Not in scope**', ''), extra: ['--plan', plan, '--row', 'P1'] }), /missing outcomes O1/);
});
