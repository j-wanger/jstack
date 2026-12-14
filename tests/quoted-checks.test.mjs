// Origin: historical review of the A-5 change, quoted external judge reproduction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { outsideCheckFiles } from '../lib/lead.mjs';
import { changedDoneChecks, harmKey } from '../lib/harm.mjs';
import { fixture } from './helpers.mjs';

function outside(t) {
  const dir = mkdtempSync(join(tmpdir(), 'external-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name, body = '{}') => { const p = join(dir, name); writeFileSync(p, body); return p; };
  return { dir, file };
}

test('literal command operands retain quoted and escaped path fragments, options and node IDs', (t) => {
  const { dir, file } = outside(t);
  const judge = file('check file.mjs'), spec = file('source data.json'), regular = file('ordinary');
  file('check'); // An unrelated existing filename at the first blank must not be pinned.
  const marker = join(dir, 'should-not-exist');
  const commands = [
    `node "${judge}" --spec='${spec}' ${regular}`,
    `node ${dir}/'check 'file.mjs --spec="${spec}"`,
    `node ${dir}/check\\ file.mjs '${spec}'::test_x`,
    `node '${judge}' && node "${judge}"`,
  ];
  const r = { worktree: join(dir, 'worktree') };
  assert.deepEqual(outsideCheckFiles(r, commands), [judge, spec, regular]);
  for (const cmd of commands) assert.ok(outsideCheckFiles(r, [cmd]).includes(judge), cmd);
  assert.deepEqual(outsideCheckFiles(r, [`echo "$(touch ${marker})" '${judge}'`]), [judge]);
  assert.equal(existsSync(marker), false);
  assert.deepEqual(outsideCheckFiles({ worktree: dir }, commands), []);
});

test('a quoted judge replacement invalidates a green gate and blocks landing', (t) => {
  const { file } = outside(t);
  const judge = file('check file.mjs', "import { existsSync } from 'node:fs';process.exit(process.argv[2] || !existsSync('feature.txt') ? 1 : 0)");
  const bad = file('bad sample.json');
  const cmd = `node "${judge}"`;
  const f = fixture(['build-ok', 'review-land'], { checks: ['true'], extra: ['--playbook', 'feature', '--done', cmd, '--harm', `${cmd} "${bad}"`] });
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const record = JSON.parse(readFileSync(join(f.taskDir, 'task.json')));
  const gate = f.nana('gate', 't1');
  assert.equal(gate.code, 0, gate.all);
  const original = harmKey(record);
  writeFileSync(judge, 'process.exit(0)');
  const drive = f.nana('drive', 't1');
  assert.notEqual(drive.code, 0, drive.all);
  assert.ok(!existsSync(join(f.taskDir, 'integrated.json')));
  assert.equal(f.calls().length, 0);
  assert.equal(record.pins.filter(p => p.path === judge).length, 1);
  assert.ok(record.pins.some(p => p.path === bad));
  assert.notDeepEqual(harmKey(record), original);
  assert.doesNotMatch(drive.all, /reused from `jstack gate`/);
});

test('re-pinning a quoted judge requires a base trial even when the judge then disappears', (t) => {
  const { file } = outside(t);
  const judge = file('check file.mjs', 'process.exit(1)');
  const cmd = `node '${judge}'`;
  const f = fixture([], { checks: ['true'], extra: ['--playbook', 'feature', '--done', cmd] });
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  writeFileSync(judge, 'process.exit(0)');
  const changed = f.nana('check-change', 't1', '--reason', 'owner: revise test');
  assert.equal(changed.code, 0, changed.all);
  const ctx = { record: JSON.parse(readFileSync(join(f.taskDir, 'task.json'))), paths: { events: join(f.taskDir, 'events.jsonl') } };
  assert.deepEqual(changedDoneChecks(ctx)?.commands, [cmd]);
  rmSync(judge);
  assert.deepEqual(changedDoneChecks(ctx)?.drift, [judge]);
});

test('quoted direct paths and sh -c programs keep existing pins', (t) => {
  const { file } = outside(t);
  const plain = file('regular.mjs'), spaced = file('with spaces.mjs');
  const r = { worktree: '/unused' };
  assert.deepEqual(outsideCheckFiles(r, [`sh -c 'node ${plain}'`]), [plain]);
  assert.deepEqual(outsideCheckFiles(r, [`/bin/bash -lc 'node "${spaced}"'`]), ['/bin/bash', spaced]);
  assert.deepEqual(outsideCheckFiles(r, [`node "${spaced}"; node ${plain}`]), [spaced, plain]);
});

test('manual integration rejects a quoted check edited after successful review', (t) => {
  const { file } = outside(t);
  const judge = file('check file.mjs', "import { existsSync } from 'node:fs';process.exit(existsSync('feature.txt') ? 0 : 1)");
  const f = fixture(['build-ok', 'review-land'], { checks: ['true'], extra: ['--done', `node "${judge}"`] });
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const ok = f.nana('drive', 't1', '--no-land');
  assert.equal(ok.code, 0, ok.all);
  assert.equal(f.status().state, 'accepted');
  writeFileSync(judge, 'process.exit(0)');
  const result = f.nana('integrate', 't1');
  assert.notEqual(result.code, 0, result.all);
  assert.ok(result.all.includes(judge), result.all);
  assert.ok(!existsSync(join(f.taskDir, 'integrated.json')));
});

// Origin: combined gate suite and independent review of 4bcd55f.
test('output redirection never turns the resulting log into a gate input', (t) => {
  const { dir, file } = outside(t);
  const judge = file('judge file.mjs');
  const log = file('runs and errors.log');
  const data = file('source data.json');
  const record = { worktree: join(dir, 'worktree') };
  for (const op of ['>', '>>', '2>', '2>>', '>|', '&>']) {
    for (const gap of ['', ' ']) {
      const command = `node "${judge}" ${op}${gap}'${log}' < "${data}"; true`;
      assert.deepEqual(outsideCheckFiles(record, [command]), [judge, data], command);
    }
  }
  assert.deepEqual(outsideCheckFiles(record, [`node "${judge}" >> '${log}' && cat '${log}'`]), [judge, log]);
});

test('an empty quoted fragment followed by # is a word, and shell flags may follow -c', (t) => {
  const { dir, file } = outside(t);
  const judge = file('judge file.mjs');
  const record = { worktree: join(dir, 'worktree') };
  for (const cmd of [
    `true ''#tag; node '${judge}'`, `true ""#tag && node "${judge}"`,
    `bash -cl 'node "${judge}"'`, `/bin/sh -ec 'node "${judge}"'`,
  ]) assert.deepEqual(outsideCheckFiles(record, [cmd]), cmd.startsWith('/bin/sh ') ? ['/bin/sh', judge] : [judge], cmd);
  assert.deepEqual(outsideCheckFiles(record, [`true # node "${judge}"`]), []);
});

test('a shell option terminator preserves the check path on discovery and re-pin', (t) => {
  const { dir, file } = outside(t);
  const judge = file('check file.mjs');
  const paths = { events: file('events.jsonl', JSON.stringify({
    kind: 'check-change', files: [{ path: judge, before: 'original', after: 'updated' }],
  }) + '\n') };
  for (const cmd of [`sh -c -- 'node "${judge}"'`, `bash -ec -- 'node "${judge}"'`]) {
    const record = { worktree: join(dir, 'worktree'), playbook: 'feature', checks: [cmd],
      pins: [{ path: judge, sha256: 'updated' }] };
    assert.deepEqual(outsideCheckFiles(record), [judge], cmd);
    assert.deepEqual(changedDoneChecks({ record, paths })?.commands, [cmd], cmd);
  }
});
