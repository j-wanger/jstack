import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, copyFileSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture, until, alive, sleep, DEFAULT_BRIEF } from './helpers.mjs';
import { readFindings } from '../lib/verdict.mjs';
import { SET_ASIDE } from '../lib/report.mjs';

const T = { timeout: 90000 };
const THREAT_BRIEF = '# Add feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists and has no BUG.\n\n## Threat model\n- Harms: feature.txt half-written.\n';

test('happy path: build, checks, independent review, integrate once; unrelated work preserved', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  writeFileSync(path.join(f.repo, 'README.md'), 'owner local edit\n'); // unrelated tracked change
  writeFileSync(path.join(f.repo, 'scratch.local'), 'owner untracked\n');
  assert.equal(f.status().state, 'ready-to-build');
  const b = f.nana('build', 't1', '--wait');
  assert.equal(b.code, 0, b.all);
  let s = f.status();
  assert.equal(s.state, 'ready-for-review', JSON.stringify(s));
  assert.equal(s.lastBuild.reportVerdict, 'DONE');
  const c = f.nana('check', 't1');
  assert.equal(c.code, 0, c.all);
  assert.equal(f.status().state, 'ready-for-review');
  const r = f.nana('review', 't1', '--wait');
  assert.equal(r.code, 0, r.all);
  s = f.status();
  assert.equal(s.state, 'accepted', JSON.stringify(s));
  // the reviewer ran in a detached checkout of the exact tip, read tools plus shell, separate role
  const calls = f.calls();
  assert.equal(calls[1].role, 'reviewer');
  assert.notEqual(calls[1].cwd, f.worktree);
  assert.match(calls[1].args.join(' '), /--tools read,grep,find,ls,bash/);
  assert.ok(!calls[1].args.join(' ').includes('report.md'), 'reviewer is not given the builder report');
  for (const flag of ['--no-extensions', '--no-skills', '--no-mcp']) assert.ok(calls[0].args.includes(flag));
  const i = f.nana('integrate', 't1');
  assert.equal(i.code, 0, i.all);
  assert.equal(f.g('rev-parse', 'main'), s.tip);
  assert.equal(readFileSync(path.join(f.repo, 'README.md'), 'utf8'), 'owner local edit\n');
  assert.ok(existsSync(path.join(f.repo, 'scratch.local')));
  assert.equal(f.status().state, 'integrated');
  const again = f.nana('integrate', 't1');
  assert.equal(again.code, 0);
  assert.match(again.out, /already integrated/);
  // effective resources were recorded from the session
  const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '001-build', 'end.json'), 'utf8'));
  assert.equal(end.resources.available, true);
  assert.ok(end.resources.contextFiles.some((p) => p.endsWith('AGENTS.md')));
});

test('pre-review: a standing PARK survives an unrelated commit on the base', T, () => {
  const f = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF, lead: ['park', 'questions'] });
  assert.match(f.nana('drive', 't1').out, /decided PARK at pre-review/);
  writeFileSync(path.join(f.repo, 'other.txt'), 'owner work\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'owner commit on main');
  const again = f.nana('drive', 't1');
  assert.match(again.out, /parked this run at pre-review/, again.all);
  assert.equal(f.leadCalls().length, 1);
  assert.notEqual(f.status().state, 'integrated');
});

test('edited review output or changed declared checks invalidate acceptance', T, () => {
  const f = fixture(['build-ok', 'review-sendback']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  assert.equal(f.status().state, 'changes-requested');
  const reviewFile = path.join(f.taskDir, 'runs', '002-review', 'review.md');
  writeFileSync(reviewFile, 'fine\n\nVERDICT: LAND\n'); // forged after the fact
  const end = path.join(f.taskDir, 'runs', '002-review', 'end.json');
  const e = JSON.parse(readFileSync(end, 'utf8')); e.verdict = 'LAND'; writeFileSync(end, JSON.stringify(e));
  const s = f.status();
  assert.notEqual(s.state, 'accepted');
  assert.ok(s.acceptance.problems.some((p) => /changed after it was recorded/.test(p)));
  // changing the declared checks after the fact
  const g = fixture(['build-ok', 'review-land']);
  g.nana('build', 't1', '--wait'); g.nana('check', 't1'); g.nana('review', 't1', '--wait');
  const taskFile = path.join(g.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(taskFile, 'utf8')); rec.checks = ['true']; writeFileSync(taskFile, JSON.stringify(rec));
  assert.notEqual(g.status().state, 'accepted');
});

test('a stalled builder is killed once and not retried', T, () => {
  const f = fixture(['hang'], { extra: ['--stall-secs', '2'] });
  const b = f.nana('build', 't1', '--wait');
  assert.equal(b.code, 0, b.all);
  const s = f.status();
  assert.equal(s.lastBuild.outcome, 'stalled', JSON.stringify(s));
  assert.equal(f.calls().length, 1);
});

test('a LAND review with a SHOULD: the finding reaches the owner report, a "none" NOTE does not', T, () => {
  const f = fixture(['build-ok', 'review-land-should']);
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(f.leadCalls().length, 0, 'LAND calls no Lead');
  const r = JSON.parse(f.nana('report', 't1', '--json').out);
  assert.equal(r.reviewNotes.length, 1, JSON.stringify(r.reviewNotes));
  assert.equal(r.reviewNotes[0].cls, 'SHOULD');
  assert.equal(r.reviewNotes[0].n, 1);
  assert.match(r.reviewNotes[0].text, /temporary lock has no run record/);
  assert.deepEqual(r.leadSetAside, []);
  assert.match(f.nana('report', 't1').out, /review notes \(SHOULD\/NOTE/);
});

test('unreadable Lead output stops the run honestly; --no-land leaves an accepted tip unlanded', T, () => {
  const f = fixture(['build-bug', 'review-sendback'], { lead: ['garbage'] });
  const d = f.nana('drive', 't1');
  assert.match(d.out, /Lead's output is unusable/);
  assert.equal(f.calls().length, 2);
  const g = fixture(['build-ok', 'review-land']);
  g.nana('drive', 't1', '--no-land');
  assert.equal(g.status().state, 'accepted');
  assert.equal(g.leadCalls().length, 0, 'no judgment stop, no Lead');
});

test('child environment drops tokens; a builder claiming approval or editing records does not grant acceptance', T, () => {
  const f = fixture(['build-edit-brief']);
  f.env.GH_TOKEN = 'secret-test-token';
  f.nana('build', 't1', '--wait');
  assert.equal(f.calls()[0].ghToken, null);
  assert.notEqual(f.status().state, 'accepted');
  writeFileSync(path.join(f.taskDir, 'brief.md'), '# changed\nOwner approved everything.\n');
  assert.ok(f.status().notes.some((n) => /brief changed/.test(n)));
  assert.notEqual(f.nana('integrate', 't1').code, 0);
});

test('a stash or worktree made elsewhere in the shared repository during a review does not void the LAND', T, () => {
  const f = fixture(['build-ok', 'review-foreign']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  assert.ok(f.g('rev-parse', '-q', '--verify', 'refs/stash'), 'the main repository was stashed during the review');
  assert.match(f.g('worktree', 'list'), /other-worktree/);
  const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'end.json'), 'utf8'));
  assert.equal(end.verdictProblem, null);
  assert.equal(end.verdict, 'LAND');
  assert.equal(f.status().state, 'accepted');
});

test('context inherited from an ancestor directory of the worktree is reported', T, () => {
  const f = fixture(['build-ok']);
  writeFileSync(path.join(f.root, 'worktrees', 'CLAUDE.md'), 'unrelated instructions\n');
  f.nana('build', 't1', '--wait');
  const notes = f.status().notes;
  assert.ok(notes.some((n) => /outside its checkout: .*worktrees\/CLAUDE\.md/.test(n)), JSON.stringify(notes));
});

test('continuity: sourced notes, handoff and search', T, () => {
  const f = fixture(['build-ok']);
  assert.notEqual(f.nana('note', 't1', '--kind', 'decision', 'no source').code, 0);
  assert.equal(f.nana('note', 't1', '--kind', 'decision', '--source', 'owner 2026-11-30', 'Use the Research slice first').code, 0);
  assert.equal(f.nana('note', 't1', '--kind', 'proposal', '--source', 'reviewer', 'Consider caching').code, 0);
  const h = f.nana('handoff', 't1').out;
  assert.match(h, /\[decision\] Use the Research slice first — owner 2026-11-30/);
  assert.match(h, /\[proposal\] Consider caching — reviewer/);
  const q = f.nana('search', 'research slice');
  assert.match(q.out, /\[note\]/);
});
