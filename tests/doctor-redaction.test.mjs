// Origin: F-3 review 002: colored credentials leaked; short session values corrupted diagnostics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { NANA } from './helpers.mjs';

const SECRET = 'sk-review-secret-987654321';
const URL = 'https://review.invalid/sign-in';
function probe(run) {
  const dir = mkdtempSync(path.join(tmpdir(), 'doctor-redaction-'));
  const fake = path.join(dir, 'cli-1.mjs');
  writeFileSync(fake, `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
if (process.env.PROBE === 'echo') console.log(readFileSync(0, 'utf8').match(/JSTACK-DOCTOR-[a-z0-9]+/)[0]);
else {
  const secret = process.env.ANTHROPIC_AUTH_TOKEN;
  console.log('Not logged in · Please run /login');
  console.log('Configuration: 1 cli opus');
  console.log(process.env.PROBE === 'color' ? secret.slice(0, 10) + '\\u001b[31m' + secret.slice(10) + '\\u001b[0m' : secret);
  console.log(process.env.ANTHROPIC_BASE_URL);
  process.exitCode = 1;
}
`);
  chmodSync(fake, 0o755);
  const env = { ...process.env, JSTACK_CLAUDE: fake };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE_CODE_)/.test(k)) delete env[k];
  const call = (extra) => {
    const r = spawnSync(process.execPath, [NANA, 'doctor', 'lead'], { env: { ...env, ...extra }, encoding: 'utf8', timeout: 30000 });
    return { code: r.status, text: r.stdout + r.stderr };
  };
  try { run(call, fake); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('doctor redacts colored and plain credential values after removing controls, before cutting the tail', () => {
  probe((call) => {
    for (const mode of ['color', 'plain']) {
      const r = call({ PROBE: mode, ANTHROPIC_AUTH_TOKEN: SECRET, ANTHROPIC_BASE_URL: URL });
      assert.equal(r.code, 1);
      assert.ok(!r.text.includes(SECRET), 'credential must not be reconstructed by stripping ANSI');
      assert.ok(!r.text.includes(URL));
      assert.ok(!r.text.includes('\u001b'));
      assert.match(r.text, /Not logged in/);
      assert.match(r.text, /ANTHROPIC_AUTH_TOKEN, ANTHROPIC_BASE_URL/);
      assert.match(r.text, /\[redacted\]/);
    }
  });
});

test('doctor preserves its heading and failure line and short configuration words in child diagnostics', () => {
  probe((call, fake) => {
    const control = call({ PROBE: 'echo' });
    assert.equal(control.code, 0);
    assert.ok(control.text.includes(`binary ${fake}; model opus`));
    const r = call({ CLAUDE_CODE_ENABLE_TELEMETRY: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_MODEL: 'opus', ANTHROPIC_AUTH_TOKEN: SECRET, ANTHROPIC_BASE_URL: URL });
    assert.equal(r.code, 1);
    assert.ok(r.text.includes(`binary ${fake}; model opus`));
    assert.match(r.text, /FAIL: exit 1\n/);
    assert.match(r.text, /Configuration: 1 cli opus/);
    assert.ok(!r.text.includes(SECRET) && !r.text.includes(URL));
  });
});
