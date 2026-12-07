// Done check for jstack A-2: done-check files outside the worktree (named by the command, or declared
// with --pin) are fingerprinted at start; a changed file blocks acceptance until check-change re-pins it
// with the owner's reason. Run from a jstack checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };

function outside() {
  const dir = mkdtempSync(path.join(tmpdir(), 'a2-check-'));
  const data = path.join(dir, 'expected.txt');
  const script = path.join(dir, 'check.sh');
  writeFileSync(data, 'feature\n');
  // The check reads expected.txt indirectly: its command line names only check.sh.
  writeFileSync(script, `#!/bin/sh\ntest -f feature.txt && grep -q "$(cat ${data})" feature.txt\n`);
  return { dir, data, script, done: `sh ${script}` };
}
const integrated = (f) => existsSync(path.join(f.taskDir, 'integrated.json'));
const events = (f) => readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('a --pin file changed after start blocks landing until check-change re-pins it with a reason', T, () => {
  const o = outside();
  const f = fixture(['build-ok', 'review-land', 'review-land'], { extra: ['--done', o.done, '--pin', o.data] });
  const st0 = f.nana('status', 't1');
  assert.ok(st0.all.includes(o.data) && st0.all.includes(o.script), 'status lists every pinned file');
  writeFileSync(o.data, 'feat\n'); // still passes, but is not the check the owner approved
  f.nana('drive', 't1');
  assert.equal(integrated(f), false, 'the task landed on a changed check file');
  const st = f.nana('status', 't1');
  assert.ok(st.all.includes(o.data), `status does not name the changed file:\n${st.all}`);

  const r = f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: "shorter expected text is fine"');
  assert.equal(r.code, 0, r.all);
  const ev = events(f).filter((e) => e.kind === 'check-change').at(-1);
  assert.ok(ev, 'no check-change event');
  assert.match(JSON.stringify(ev), /shorter expected text is fine/);
  const file = (ev.files ?? []).find((x) => x.path === o.data);
  assert.ok(file && file.before && file.after && file.before !== file.after, `event lacks before/after digests for ${o.data}: ${JSON.stringify(ev)}`);
  f.nana('drive', 't1');
  assert.equal(integrated(f), true, 'the re-pinned task did not land');
});

test('a done-check script named by the command is pinned without --pin', T, () => {
  const o = outside();
  const f = fixture(['build-ok', 'review-land'], { extra: ['--done', o.done] });
  writeFileSync(o.script, `#!/bin/sh\ntrue\n`);
  f.nana('drive', 't1');
  assert.equal(integrated(f), false, 'a changed done-check script did not block landing');
  assert.ok(f.nana('status', 't1').all.includes(o.script));
});

test('must preserve: a task with unchanged pins lands, and an old record without pins loads and lands as before', T, () => {
  const o = outside();
  const f = fixture(['build-ok', 'review-land'], { extra: ['--done', o.done, '--pin', o.data] });
  f.nana('drive', 't1');
  assert.equal(integrated(f), true, 'unchanged pins blocked landing');

  const o2 = outside();
  const g = fixture(['build-ok', 'review-land'], { extra: ['--done', o2.done] });
  const file = path.join(g.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(file, 'utf8'));
  for (const k of Object.keys(rec)) if (/pin/i.test(k)) delete rec[k];
  writeFileSync(file, JSON.stringify(rec, null, 2));
  assert.equal(g.nana('status', 't1').code, 0);
  g.nana('drive', 't1');
  assert.equal(integrated(g), true, 'an old record without pins did not land');
});
