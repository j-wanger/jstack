// D-1 done check: check results recorded before `jstack check-change` re-pinned the check files
// must never be used again (status/acceptance, integrate, drive incl. the Lead REVIEW path,
// cross-record check reuse, gate reuse). They stay on disk as evidence; jstack re-runs instead.
// Run from the checkout root: node --test <this file>
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 120000 };
const tmp = (p) => realpathSync(mkdtempSync(path.join(tmpdir(), p)));

// A done check that lives outside the worktree, so start pins it (source: command).
function judge(pass) {
  const file = path.join(tmp('d1-judge-'), 'judge.mjs');
  const set = (p) => writeFileSync(file, `// judge ${p ? 'accepts' : 'rejects'}\nprocess.exit(${p ? 0 : 1});\n`);
  set(pass);
  return { file, cmd: `node ${file}`, set };
}
const events = (f) => readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const after = (f, kind, mark) => { const all = events(f); const i = all.findLastIndex((e) => e.kind === mark); return all.slice(i + 1).filter((e) => e.kind === kind); };
const integrated = (f) => existsSync(path.join(f.taskDir, 'integrated.json'));
const ok = (r, what) => assert.equal(r.code, 0, `${what}:\n${r.all}`);
const checkRecords = (f) => readdirSync(path.join(f.taskDir, 'checks')).filter((n) => n.endsWith('.record.json'));
// Every top-level file under checks/ (tip pointers and records) with its bytes: records are evidence.
const checkFiles = (f) => {
  const dir = path.join(f.taskDir, 'checks');
  return Object.fromEntries(readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => [e.name, readFileSync(path.join(dir, e.name), 'utf8')]));
};

test('1. status/acceptance/integrate: an old PASS from before check-change is not current (false pass)', T, () => {
  const j = judge(true);
  const f = fixture(['build-ok', 'review-land'], { extra: ['--done', j.cmd] });
  ok(f.nana('build', 't1', '--wait'), 'build');
  ok(f.nana('check', 't1'), 'check under the old judge');
  ok(f.nana('review', 't1', '--wait'), 'review');
  assert.equal(f.status().state, 'accepted', 'setup: accepted under the old judge');
  const recordsBefore = checkRecords(f);
  const filesBefore = checkFiles(f);

  j.set(false); // the owner approves a stricter judge, which the change does not pass
  ok(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: "stricter judge"'), 'check-change');
  const s = f.status();
  assert.equal(s.acceptance.checks, null, `the pre-check-change PASS is still reported as current: ${JSON.stringify(s.acceptance.checks)}`);
  assert.notEqual(s.state, 'accepted', 'task still accepted on checks produced by the old judge');
  const baseBefore = f.g('rev-parse', 'main');
  const r = f.nana('integrate', 't1');
  assert.notEqual(r.code, 0, `integrate landed on old check results:\n${r.all}`);
  assert.equal(f.g('rev-parse', 'main'), baseBefore, 'base moved');
  // Records are evidence: nothing is deleted.
  for (const n of recordsBefore) assert.ok(checkRecords(f).includes(n), `old check record ${n} was removed`);
  const filesAfter = checkFiles(f);
  for (const [n, text] of Object.entries(filesBefore)) assert.equal(filesAfter[n], text, `old check file ${n} was removed or rewritten`);
});

test('2. drive at changes-requested: an old FAIL from before check-change re-runs checks, not a build (false block)', T, () => {
  const j = judge(false);
  const f = fixture(['build-ok', 'review-land', 'build-ok'], { extra: ['--done', j.cmd] });
  ok(f.nana('build', 't1', '--wait'), 'build');
  assert.notEqual(f.nana('check', 't1').code, 0, 'setup: the old judge fails');
  assert.equal(f.status().state, 'changes-requested', 'setup: failed checks at tip');

  j.set(true); // the owner corrects a wrong judge
  ok(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: "judge was wrong"'), 'check-change');
  const s = f.status();
  assert.equal(s.acceptance.checks, null, `the pre-check-change FAIL is still reported as current: ${JSON.stringify(s.acceptance.checks)}`);
  assert.equal(s.state, 'ready-for-review', `state from the old FAIL: ${s.state} — ${s.next}`);

  const d = f.nana('drive', 't1');
  const roles = f.calls().map((c) => c.role);
  assert.deepEqual(roles, ['builder', 'reviewer'], `drive sent the task back to the builder on the old result:\n${d.all}`);
  const reran = after(f, 'checks', 'check-change');
  assert.ok(reran.length >= 1 && reran[0].pass === true, `checks not re-run after check-change: ${JSON.stringify(reran)}`);
  assert.equal(integrated(f), true, `did not land:\n${d.all}`);
});

test('3. drive at a Lead REVIEW (builder-stopped): an old FAIL from before check-change re-runs checks, not a build', T, () => {
  const j = judge(false);
  const f = fixture(['build-partial', 'review-land', 'build-ok'], { extra: ['--done', j.cmd], lead: ['review'] });
  ok(f.nana('build', 't1', '--wait'), 'build');
  assert.notEqual(f.nana('check', 't1').code, 0, 'setup: the old judge fails');
  assert.equal(f.status().state, 'unverified', 'setup: builder stopped (PARTIAL) with checks at tip');

  j.set(true);
  ok(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: "judge was wrong"'), 'check-change');
  const d = f.nana('drive', 't1');
  assert.match(d.all, /Lead decided REVIEW/, `setup: the Lead REVIEW path was not taken:\n${d.all}`);
  const roles = f.calls().map((c) => c.role);
  assert.deepEqual(roles, ['builder', 'reviewer'], `drive used the pre-check-change FAIL and started a build:\n${d.all}`);
  const reran = after(f, 'checks', 'check-change');
  assert.ok(reran.length >= 1 && reran[0].pass === true, `checks not re-run after check-change: ${JSON.stringify(reran)}`);
  assert.equal(integrated(f), true, `did not land:\n${d.all}`);
});

test('4. jstack check after check-change runs the new judge instead of reusing the old PASS', T, () => {
  const j = judge(true);
  const f = fixture(['build-ok'], { extra: ['--done', j.cmd] });
  ok(f.nana('build', 't1', '--wait'), 'build');
  ok(f.nana('check', 't1'), 'check under the old judge');
  j.set(false);
  ok(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: "stricter judge"'), 'check-change');
  const r = f.nana('check', 't1');
  assert.notEqual(r.code, 0, `the old judge's PASS was reused for the re-pinned check:\n${r.all}`);
  assert.match(r.out, /FAIL .*judge\.mjs/, r.all);
});

test('5. drive does not reuse a gate record from before check-change of a --pin file', T, () => {
  const dir = tmp('d1-pin-');
  const data = path.join(dir, 'mode.txt');
  const script = path.join(dir, 'check.sh');
  writeFileSync(data, 'strict\n');
  // The script reads mode.txt indirectly; only --pin covers it.
  writeFileSync(script, `#!/bin/sh\n[ "$(cat ${data})" = lax ] || test -f feature.txt\n`);
  const f = fixture(['build-ok', 'review-land'], { checks: ['true'], extra: ['--done', `sh ${script}`, '--pin', data, '--playbook', 'feature'] });
  const g = f.nana('gate', 't1');
  ok(g, 'gate (done check fails at base under the old mode)');
  writeFileSync(data, 'lax\n'); // now the done check passes at base: it proves nothing
  ok(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: "lax mode"'), 'check-change');
  const d = f.nana('drive', 't1');
  assert.equal(f.calls().length, 0, `drive built on a gate record from before check-change:\n${d.all}`);
  assert.doesNotMatch(d.all, /reused from `jstack gate`/, d.all);
  assert.match(d.all, /already passes at base/, d.all);
});

test('6. negative control: without check-change, the check result at the tip is reused (no needless re-run)', T, () => {
  const j = judge(true);
  const f = fixture(['build-partial', 'review-land'], { extra: ['--done', j.cmd], lead: ['review'] });
  ok(f.nana('build', 't1', '--wait'), 'build');
  ok(f.nana('check', 't1'), 'check');
  const d = f.nana('drive', 't1');
  assert.match(d.all, /Lead decided REVIEW/, `setup: the Lead REVIEW path was not taken:\n${d.all}`);
  assert.equal(events(f).filter((e) => e.kind === 'checks').length, 1, `checks re-ran needlessly:\n${d.all}`);
  assert.deepEqual(f.calls().map((c) => c.role), ['builder', 'reviewer']);
  assert.equal(integrated(f), true, `did not land:\n${d.all}`);
  // And at ready-for-review: a fresh task with checks at the tip goes straight to review.
  const g = fixture(['build-ok', 'review-land'], { extra: ['--done', j.cmd] });
  ok(g.nana('build', 't1', '--wait'), 'build');
  ok(g.nana('check', 't1'), 'check');
  const d2 = g.nana('drive', 't1');
  assert.equal(events(g).filter((e) => e.kind === 'checks').length, 1, `checks re-ran needlessly:\n${d2.all}`);
  assert.equal(integrated(g), true, `did not land:\n${d2.all}`);
  // And after a check-change: a check run under the new pins is current and is reused, not re-run.
  const k = judge(true);
  const h = fixture(['build-ok', 'review-land'], { extra: ['--done', k.cmd] });
  ok(h.nana('build', 't1', '--wait'), 'build');
  ok(h.nana('check', 't1'), 'check under the old judge');
  writeFileSync(k.file, '// judge accepts (revised)\nprocess.exit(0);\n');
  ok(h.nana('check-change', 't1', '--reason', 'owner 2026-12-07: "reworded judge"'), 'check-change');
  ok(h.nana('check', 't1'), 'check under the new judge');
  const hs = h.status();
  assert.equal(hs.acceptance.checks?.pass, true, `a check run after check-change is not current: ${JSON.stringify(hs.acceptance.checks)}`);
  const d3 = h.nana('drive', 't1');
  assert.equal(after(h, 'checks', 'check-change').length, 1, `checks re-ran needlessly after a post-check-change check:\n${d3.all}`);
  assert.deepEqual(h.calls().map((c) => c.role), ['builder', 'reviewer']);
  assert.equal(integrated(h), true, `did not land:\n${d3.all}`);
});
