// D-4 done check: `jstack drive` exits 0 only when it finished its job (landed, or accepted under
// --no-land); every other end (stopped for any reason, Lead PARK/STOP/failure, base gate, budget,
// timeout) exits 1, with its stop line still printed. Run from the checkout root: node --test <file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 90000 };
const expectStop = (d, re, label) => {
  assert.equal(d.code, 1, `${label}: drive must exit 1 when it stops (got ${d.code}):\n${d.all}`);
  assert.match(d.all, re, `${label}: the stop line is still printed:\n${d.all}`);
};

test('1. success: drive that lands exits 0', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(d.code, 0, d.all);
});

test('2. success: drive --no-land that reaches accepted exits 0', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  const d = f.nana('drive', 't1', '--no-land');
  assert.equal(f.status().state, 'accepted', d.all);
  assert.equal(d.code, 0, d.all);
});

test('3. base gate: a done check that already passes at base stops drive with exit 1', T, () => {
  const f = fixture(['build-ok', 'review-land'], { checks: ['test -f README.md'], extra: ['--playbook', 'feature'] });
  const d = f.nana('drive', 't1');
  assert.equal(f.calls().length, 0, 'nothing was built');
  expectStop(d, /already passes at base/, 'base gate');
});

test('4. Lead PARK at builder-stopped exits 1', T, () => {
  const f = fixture(['build-partial', 'build-ok', 'review-land'], { lead: ['park'] });
  const d = f.nana('drive', 't1');
  assert.notEqual(f.status().state, 'integrated', d.all);
  expectStop(d, /drive: stopped/, 'Lead PARK');
});

test('5. a Lead that is not logged in exits 1', T, () => {
  const f = fixture(['build-partial', 'build-ok', 'review-land']);
  const fake = path.join(f.root, 'd4-claude.mjs');
  writeFileSync(fake, "#!/usr/bin/env node\nprocess.stdout.write('Not logged in · Please run /login\\n'); process.exit(1);\n"); chmodSync(fake, 0o755);
  f.env.JSTACK_CLAUDE = fake;
  const d = f.nana('drive', 't1');
  expectStop(d, /Not logged in/, 'Lead failure');
});

test('6. repair budget exhausted exits 1', T, () => {
  const f = fixture(['build-bug', 'review-sendback'], { lead: ['build'], extra: ['--max-builds', '1'] });
  const d = f.nana('drive', 't1');
  assert.notEqual(f.status().state, 'integrated', d.all);
  assert.equal(f.calls().filter((c) => c.role === 'builder' || /build/.test(c.mode ?? '')).length >= 1, true);
  assert.equal(d.code, 1, `budget exhausted: drive must exit 1 (got ${d.code}):\n${d.all}`);
  assert.match(d.all, /budget/i, d.all);
});

test('7. --timeout-secs reached exits 1 (work continues in its run)', T, () => {
  const f = fixture(['hang']);
  const d = f.nana('drive', 't1', '--timeout-secs', '2');
  try {
    assert.equal(d.code, 1, `timeout: drive must exit 1 (got ${d.code}):\n${d.all}`);
    assert.match(d.all, /timeout/, d.all);
  } finally { f.nana('cancel', 't1'); }
});

test('a land that finishes after the drive deadline exits 0', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  const accepted = f.nana('drive', 't1', '--no-land');
  assert.equal(accepted.code, 0, accepted.all);
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const dir = path.join(f.root, 'slow-bin');
  mkdirSync(dir);
  const shim = path.join(dir, 'git');
  writeFileSync(shim, `#!/bin/sh\nif [ "$1" = merge ] && [ "$2" = --ff-only ]; then sleep 2; fi\nexec '${git}' "$@"\n`);
  chmodSync(shim, 0o755);
  f.env.PATH = dir + path.delimiter + f.env.PATH;
  const d = f.nana('drive', 't1', '--timeout-secs', '1');
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(d.code, 0, d.all);
  assert.match(d.out, /drive: landed/);
  assert.match(d.out, /drive: integrated/);
  assert.doesNotMatch(d.out, /drive: timeout/);
});

test('8. negative control: other commands keep their exit codes (status 0)', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  assert.equal(f.nana('status', 't1').code, 0);
});
