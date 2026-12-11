// Contract: T3's independent CLI assertions, with its self-contained throwaway fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeFileSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';

const tree = fileURLToPath(new URL('../', import.meta.url));
test('claim/report T3 contract', { timeout: 120000 }, () => {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./fixtures/claim-report.mjs', import.meta.url)), tree], {
    encoding: 'utf8', timeout: 110000,
  });
  assert.equal(r.status, 0, `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`);
  assert.match(r.stdout, /18 passed, 0 failed/);
});

// Origin: live 002-review probe at 900be24, partial corrupt claims reported next: none.
test('landed report asks to repair truncated claims instead of implying no work remains', { timeout: 30000 }, () => {
  const f = fixture([], {
    brief: '# Feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists.\n\n## Outcomes\n- O1: "Make the feature file."\n- O2: "Show it on the edit screen."\n',
    extra: ['--plan', path.join(tree, 'tests/fixtures/a4/plan.md'), '--row', 'P1'],
  });
  try {
    const tip = f.wg('rev-parse', 'HEAD');
    writeFileSync(path.join(f.taskDir, 'integrated.json'), JSON.stringify({ tip, base: 'main', previousBaseHead: tip }));
    const claims = path.join(f.taskDir, 'claims.jsonl');
    writeFileSync(claims, JSON.stringify({ outcome: 'O9', claim: 'unrelated claim', cite: f.brief, tip }) + '\n{"outcome":');

    const text = f.nana('report', 't1');
    assert.equal(text.code, 1, text.all);
    assert.match(text.out, /^outcome: .*landed/m);
    assert.match(text.out, /^evidence: not derived: .*claims\.jsonl line 2:/m);
    const next = text.out.split('\n').find((line) => line.startsWith('next:'));
    assert.match(next, /repair/i);
    assert.ok(next.includes(claims), next);
    assert.doesNotMatch(next, /^next: none\b/);
    assert.doesNotMatch(text.out, /no claim:/i, 'unreadable claims are not absent claims');

    const strict = f.nana('report', 't1', '--json');
    assert.equal(strict.code, 1, strict.all);
    assert.match(strict.all, /cannot parse .*claims\.jsonl line 2:/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
