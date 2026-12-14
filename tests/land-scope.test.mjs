// Origin: --scope validation at 3b66e6d. A passing landing check must not
// publish an acceptance decision made before a concurrent scope change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, NANA, until } from './helpers.mjs';

for (const land of [false, true]) {
  test(`drive${land ? '' : ' --no-land'} refreshes approval after scope changes during a landing check`, async t => {
    // Fail immediately at base. At the built tip the check records every
    // execution and waits for the answer before it can return success.
    const check = 'test -f feature.txt || exit 1; echo run >> "$FAKE_PI_STATE/started"; while [ ! -f "$FAKE_PI_STATE/resume" ]; do sleep 0.05; done';
    const f = fixture(['build-ok', 'review-land', 'review-land'], {
      checks: ['true'], extra: ['--done', 'test -f feature.txt', '--land-check', check],
    });
    t.after(() => rmSync(f.root, { recursive: true, force: true }));
    const base = f.g('rev-parse', 'main');
    const started = join(f.state, 'started');
    const scope = 'Retain the original export when the destination is unavailable.';
    const args = [NANA, 'drive', 't1', ...(land ? [] : ['--no-land'])];
    const child = spawn(process.execPath, args, { env: f.env, timeout: 90000 });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    const done = once(child, 'close');
    try {
      await until(() => existsSync(started) || child.exitCode !== null, 60000);
      assert.ok(existsSync(started), output);
      const answer = f.nana('answer', 't1', '--scope', scope);
      assert.equal(answer.code, 0, answer.all);
    } finally {
      writeFileSync(join(f.state, 'resume'), '');
      await done;
    }

    assert.equal(child.exitCode, 0, output);
    const calls = f.calls();
    assert.deepEqual(calls.map(c => c.mode), ['build-ok', 'review-land', 'review-land'], output);
    const prompt = ({ args }) => readFileSync(args[args.indexOf('--append-system-prompt') + 1], 'utf8');
    assert.ok(!prompt(calls[1]).includes(scope));
    assert.ok(prompt(calls[2]).includes(scope));
    assert.equal(readFileSync(started, 'utf8'), 'run\n', 'a current landing pass should be reused');
    const state = f.status();
    assert.equal(state.state, land ? 'integrated' : 'accepted', output);
    assert.equal(f.g('rev-parse', 'main'), land ? state.tip : base);
    assert.equal(existsSync(join(f.taskDir, 'integrated.json')), land);
    if (!land) assert.match(output, /^proj\/t1: ACCEPTED$/m);
  });
}
