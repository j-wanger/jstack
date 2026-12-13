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

test('pre-review: a PARK stops before review, is not re-asked, and an answer lets the next Lead run', T, () => {
  const f = fixture(['build-ok', 'review-land'], { brief: THREAT_BRIEF, lead: ['park', 'questions'] });
  const reviews = () => readdirSync(path.join(f.taskDir, 'runs')).filter((n) => n.endsWith('review'));
  const d = f.nana('drive', 't1');
  assert.match(d.out, /decided PARK at pre-review/, d.all);
  assert.equal(reviews().length, 0);
  const again = f.nana('drive', 't1');
  assert.match(again.out, /parked this run at pre-review/, again.all);
  assert.equal(f.leadCalls().length, 1);
  assert.equal(reviews().length, 0);
  assert.equal(f.nana('answer', 't1', 'yes').code, 0);
  const third = f.nana('drive', 't1');
  assert.equal(f.leadCalls().length, 2, third.all);
  assert.equal(f.status().state, 'integrated');
});

test('revision movement and foreign evidence refuse integration', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  const accepted = f.status();
  assert.equal(accepted.state, 'accepted');
  // tip moves after review
  writeFileSync(path.join(f.worktree, 'late.txt'), 'late\n');
  f.wg('add', 'late.txt'); f.wg('commit', '-q', '-m', 'late unreviewed');
  const moved = f.status();
  assert.notEqual(moved.state, 'accepted');
  // copying the old check record under the new tip name is detected
  copyFileSync(path.join(f.taskDir, 'checks', `${accepted.tip}.json`), path.join(f.taskDir, 'checks', `${moved.tip}.json`));
  const i = f.nana('integrate', 't1');
  assert.notEqual(i.code, 0);
  assert.match(i.all, /not accepted/);
  assert.equal(f.g('rev-parse', 'main'), accepted.baseRev);
  // reset to the reviewed tip; then the base moves
  f.wg('reset', '-q', '--hard', accepted.tip);
  assert.equal(f.status().state, 'accepted');
  writeFileSync(path.join(f.repo, 'other.txt'), 'x\n'); f.g('add', 'other.txt'); f.g('commit', '-q', '-m', 'main moved');
  assert.equal(f.status().state, 'base-moved');
  const i2 = f.nana('integrate', 't1');
  assert.notEqual(i2.code, 0);
  assert.match(i2.all, /moved/);
});

test('a background tool process left by a finished builder is stopped', T, async () => {
  const f = fixture(['build-leaves-background']);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const gpid = Number(readFileSync(path.join(f.state, 'grandchild.pid'), 'utf8'));
  await until(() => !alive(gpid), 5000);
  assert.equal(f.status().state, 'ready-for-review');
});

test('SEND-BACK stops at the Lead; its message replaces the review text; the confirmed tip lands', T, () => {
  const f = fixture(['build-bug', 'review-detect', 'build-fix', 'review-detect'], { lead: ['build'] });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  const s = f.status();
  assert.equal(s.state, 'integrated', `${d.all}\n${JSON.stringify(s)}`);
  assert.equal(readFileSync(path.join(f.repo, 'feature.txt'), 'utf8'), 'feature fixed\n');
  const calls = f.calls();
  assert.deepEqual(calls.map((c) => c.mode), ['build-bug', 'review-detect', 'build-fix', 'review-detect']);
  assert.equal(f.leadCalls().length, 1);
  assert.match(f.leadCalls()[0].prompt, /Stop: send-back/);
  // The kept repro survives the test output, names its checkout path, and precedes the capped review text.
  const stopOut = f.leadCalls()[0].prompt.split('## Stop output')[1];
  const kept = path.join(f.taskDir, 'runs', '002-review', 'evidence', 'jstack-repro', 'check.mjs');
  assert.ok(stopOut.includes(`${kept} -> \`jstack-repro/check.mjs\``), stopOut);
  assert.ok(stopOut.indexOf('Reviewer files kept') < stopOut.indexOf('MUST: feature.txt contains BUG'));
  const repair = calls[2].args.at(-1);
  // The Lead may name only the relative repro path. The next checkout is fresh.
  assert.ok(repair.includes(kept + ' -> `jstack-repro/check.mjs`'), 'repair is missing the retained review file');
  const leadBody = readFileSync(path.join(f.taskDir, 'decisions.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).find((x) => x.decision === 'BUILD').body;
  assert.ok(leadBody?.length > 0);
  assert.ok(repair.includes(leadBody), 'the Lead body reaches the builder verbatim');
  assert.match(repair, /STRIKE: the suggested regression suite/);
  assert.ok(!repair.includes('VERDICT: SEND-BACK'), 'the builder does not see the review text');
  const confirm = readFileSync(path.join(f.taskDir, 'runs', '004-review', 'review-prompt.md'), 'utf8');
  assert.match(confirm, /confirmation round/);
  assert.match(confirm, /The Lead's response/);
  assert.ok(confirm.includes(`${kept} -> \`jstack-repro/check.mjs\``), 'kept evidence retains its source and checkout path');
  const findings = readFileSync(path.join(f.taskDir, 'runs', '002-review', 'review.md'), 'utf8');
  assert.ok(findings.length > 0);
  assert.ok(confirm.includes(findings), 'the prior findings reach the confirmation reviewer verbatim');
  const prevRev = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'end.json'), 'utf8')).revision;
  const tipRev = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '004-review', 'end.json'), 'utf8')).revision;
  assert.ok(confirm.includes(`git diff ${prevRev}..${tipRev}`), 'the confirmation round carries the repair diff');
  const log = readFileSync(path.join(f.taskDir, 'decisions.jsonl'), 'utf8');
  assert.match(log, /"decision":"BUILD"/);
  const r = JSON.parse(f.nana('report', 't1', '--json').out);
  assert.equal(r.state, 'integrated');
  assert.equal(r.lead.byDecision.BUILD, 1);
  assert.equal(r.review.verdict, 'LAND', 'the report shows the evidence an integrated tip rested on');
  assert.equal(r.checks.pass, true);
  assert.equal(r.budget.builds, '2/8');
  assert.equal(r.reflect, false);
  assert.deepEqual(r.leadSetAside, [], 'an unnumbered legacy strike is ambiguous');
  assert.equal(r.reviewDispositions[0].action, 'unclear');
  assert.match(f.nana('report', 't1').out, /^risky: .*MUSTs with unclear Lead action: 1/m);
  assert.match(readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8'), /^> STRIKE: the suggested regression suite/m);
});

test('a Lead REVIEW disputes findings: the same tip is re-reviewed with its reasons, then lands', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'review-land'], { lead: ['review'] });
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
  assert.deepEqual(f.calls().map((c) => c.mode), ['build-bug', 'review-sendback', 'review-land']);
  const confirm = readFileSync(path.join(f.taskDir, 'runs', '003-review', 'review-prompt.md'), 'utf8');
  assert.match(confirm, /DISPUTE MUST 1/);
});

test('budget exhaustion stops repair honestly', T, () => {
  const f = fixture(['build-bug', 'review-detect'], { extra: ['--max-builds', '1'] });
  f.nana('drive', 't1', '--integrate');
  const s = f.status();
  assert.equal(s.state, 'changes-requested');
  assert.match(s.next, /budget exhausted/);
  assert.notEqual(f.nana('build', 't1').code, 0);
  assert.notEqual(f.g('rev-parse', 'main'), s.tip);
});

test('a LAND from a reviewer that added a worktree at the reviewed revision is not accepted', T, () => {
  const f = fixture(['build-ok', 'review-worktree']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'end.json'), 'utf8'));
  assert.equal(end.verdict, null);
  assert.match(end.verdictProblem, /shared repository \(worktrees\)/);
});

test('reviewer edits stay in its disposable checkout', T, () => {
  const f = fixture(['build-ok', 'review-mutate']);
  f.nana('build', 't1', '--wait');
  const tip = f.status().tip;
  f.nana('review', 't1', '--wait');
  assert.equal(readFileSync(path.join(f.worktree, 'feature.txt'), 'utf8'), 'feature 0\n');
  assert.equal(f.status().tip, tip);
  assert.equal(f.wg('worktree', 'list').split('\n').length, 2, 'review worktree removed');
  const run = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'run.json'), 'utf8'));
  assert.ok(run.reviewTree && run.childPid, 'review checkout and child identity both recorded');
  assert.deepEqual(f.status().notes, []);
});

test('effective resources replay later system messages of a continued session (review finding 3)', T, async () => {
  const { sessionResources } = await import('../lib/launch.mjs');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'nana-sess-')), 's.jsonl');
  const sys = (sections) => JSON.stringify({ type: 'message', message: { role: 'system', sections } });
  writeFileSync(file, [sys({ project_context: '<project_instructions path="/repo/OLD.md">', tools: '- read: r' }), sys({ project_context: '<project_instructions path="/repo/NEW.md">', extra: null })].join('\n'));
  const r = sessionResources(file);
  assert.deepEqual(r.contextFiles, ['/repo/NEW.md']);
  assert.deepEqual(r.tools, ['read']);
  assert.equal(r.systemMessages, 2);
});
