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

test('pre-review: with a Threat model, a fresh Lead reads the diff and its questions reach the first review', T, () => {
  const f = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF, lead: ['questions'] });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  const lead = f.leadCalls();
  assert.equal(lead.length, 1, d.all);
  assert.match(lead[0].args[1], /pre-review/);
  const prompt = readFileSync(path.join(f.taskDir, 'runs', '002-review', 'review-prompt.md'), 'utf8');
  assert.match(prompt, /Questions from the Lead/);
  assert.match(prompt, /Q1:/);
  // Probes use off-fixture inputs (real records, a varied env and session) and a negative case.
  assert.ok(prompt.includes(`under \`${path.join(f.root, 'records')}\``), 'the reviewer is pointed at the real records root');
  assert.match(prompt, /a different environment and session/);
  assert.match(prompt, /at least one negative case: a realistic input the change must not alter/);
  const args = lead[0].args;
  const system = readFileSync(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8');
  assert.match(system, /tie it to a realistic, off-fixture input/);
  assert.match(system, /For each FIX, also name at least one negative case/);
  // A negative case is an input; a frozen output over a set the fix changes cost a build in run 5 (J2-03).
  assert.match(system, /A negative case is an input, not an output/);
  assert.match(system, /do not freeze an output computed over a set the fix changes/);
  assert.equal(f.status().state, 'integrated');
  const rep = f.nana('report', 't1');
  assert.match(rep.out, /pre-review 1/);
});

test('malformed or conflicting review verdicts never accept', T, () => {
  for (const mode of ['review-malformed', 'review-conflict']) {
    const f = fixture(['build-ok', mode]);
    f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
    const s = f.status();
    assert.notEqual(s.state, 'accepted', mode);
    assert.notEqual(f.nana('integrate', 't1').code, 0);
  }
});

test('a killed supervisor reads as interrupted; recover stops leftovers without re-running', T, async () => {
  const f = fixture(['hang-grandchild']);
  f.nana('build', 't1');
  const gpid = Number(await until(() => existsSync(path.join(f.state, 'grandchild.pid')) && readFileSync(path.join(f.state, 'grandchild.pid'), 'utf8')));
  const run = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '001-build', 'run.json'), 'utf8'));
  process.kill(run.supervisorPid, 'SIGKILL');
  await until(() => !alive(run.supervisorPid));
  const s = f.status();
  assert.equal(s.state, 'interrupted', JSON.stringify(s));
  assert.notEqual(f.nana('build', 't1').code, 0, 'lock blocks a duplicate builder');
  assert.ok(alive(gpid), 'orphaned grandchild is still running before recover');
  const r = f.nana('recover', 't1');
  assert.equal(r.code, 0, r.all);
  await until(() => !alive(gpid), 10000);
  const after = f.status();
  assert.equal(after.lastBuild.outcome, 'interrupted');
  assert.match(after.next, /unknown/);
  assert.ok(existsSync(path.join(f.worktree, 'scratch.txt')));
  assert.equal(f.calls().length, 1, 'recover re-ran nothing');
});

test('a second concurrent build is refused; a repeat build needs a reason', T, async () => {
  const f = fixture(['hang', 'build-ok']);
  assert.equal(f.nana('build', 't1').code, 0);
  const second = f.nana('build', 't1');
  assert.notEqual(second.code, 0);
  assert.match(second.all, /active or unrecovered run/);
  f.nana('cancel', 't1');
  const g = fixture(['build-ok', 'build-ok']);
  g.nana('build', 't1', '--wait');
  assert.match(g.nana('build', 't1').all, /nothing to repair/);
  assert.equal(g.nana('build', 't1', '--message', 'also add docs', '--wait').code, 0);
  assert.equal(g.calls().length, 2);
});

test('SET_ASIDE: Lead STRIKE/DISPUTE lines match with bullets, numbering or bold', () => {
  for (const l of ['STRIKE: x', '- STRIKE: x', '1. DISPUTE MUST 1: y', '**DISPUTE MUST 1**: y', '  * STRIKE MUST 2: z']) assert.ok(SET_ASIDE.test(l), l);
  for (const l of ['FIX: x', 'The reviewer would DISPUTE this', '- FIX: STRIKE later']) assert.ok(!SET_ASIDE.test(l), l);
});

test('a build that leaves uncommitted work is sent back once to commit; the report shows outside commits and answers', T, () => {
  const f = fixture(['build-dirty', 'build-ok', 'review-land']);
  f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated');
  assert.match(f.calls()[1].args.at(-1), /left uncommitted changes/);
  // on a bug-fix task the base gate's expected red record is not handed to the builder as a repair
  const b = fixture(['build-dirty', 'build-ok', 'review-land'], { extra: ['--playbook', 'bug-fix'] });
  b.nana('drive', 't1');
  assert.equal(b.status().state, 'integrated');
  assert.doesNotMatch(b.calls()[1].args.at(-1), /declared project checks failed/);
  const g = fixture(['build-ok', 'review-land']);
  g.nana('build', 't1', '--wait');
  writeFileSync(path.join(g.worktree, 'extra.txt'), 'by hand\n');
  g.wg('add', 'extra.txt'); g.wg('commit', '-q', '-m', 'front repaired it');
  g.nana('answer', 't1', 'ship it');
  const r = JSON.parse(g.nana('report', 't1', '--json').out);
  assert.equal(r.commitsOutsideBuilds.length, 1);
  assert.equal(r.ownerAnswers[0].text, 'ship it');
  assert.equal(r.reflect, true);
});

test('a LAND from a reviewer that changed the shared repository (stash) is not accepted', T, () => {
  const f = fixture(['build-ok', 'review-stash']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'end.json'), 'utf8'));
  assert.equal(end.verdict, null);
  assert.match(end.verdictProblem, /shared repository \(stash\)/);
  assert.equal(end.reviewCheckout.matches, false);
  assert.notEqual(f.status().state, 'accepted');
});

test('status observation never writes the task index or needs its lock (regression: raced a builder git add)', T, () => {
  const f = fixture(['build-ok']);
  f.nana('build', 't1', '--wait');
  const gitDir = f.wg('rev-parse', '--absolute-git-dir');
  const index = path.join(gitDir, 'index');
  // Stale stat data: a plain `git status` would refresh and rewrite the index.
  const later = new Date(Date.now() + 60000);
  utimesSync(path.join(f.worktree, 'feature.txt'), later, later);
  const before = readFileSync(index);
  // Without a lock: an observer that refreshes would take index.lock and rewrite the index.
  assert.equal(f.status().state, 'ready-for-review');
  assert.deepEqual(readFileSync(index), before, 'observation did not rewrite the index');
  const lock = path.join(gitDir, 'index.lock');
  writeFileSync(lock, ''); // a builder mid-`git add` holds this
  const s = f.status();
  assert.equal(s.state, 'ready-for-review', JSON.stringify(s));
  assert.ok(existsSync(lock), 'observer left the builder lock alone');
  assert.deepEqual(readFileSync(index), before, 'index bytes unchanged');
  rmSync(lock);
});

test('a task without declared checks is refused at creation (review finding 2)', T, () => {
  assert.throws(() => fixture(['build-ok'], { checks: [] }), /declare the project checks/);
});
