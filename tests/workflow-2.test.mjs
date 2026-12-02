import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync, existsSync, copyFileSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture, until, alive, sleep, DEFAULT_BRIEF } from './helpers.mjs';
import { readFindings } from '../lib/verdict.mjs';
import { SET_ASIDE } from '../lib/report.mjs';

const T = { timeout: 90000 };
const THREAT_BRIEF = '# Add feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists and has no BUG.\n\n## Threat model\n- Harms: feature.txt half-written.\n';

test('builder PARTIAL or no verdict: drive runs a read-only Lead; a PARK stops the run and is not re-asked', T, () => {
  for (const mode of ['build-malformed', 'build-partial']) {
    const f = fixture([mode], { lead: ['park'] });
    f.nana('build', 't1', '--wait');
    const s = f.status();
    assert.equal(s.state, 'unverified', `${mode}: ${JSON.stringify(s)}`);
    const d = f.nana('drive', 't1');
    assert.match(d.out, /parked|decided PARK/, d.all);
    assert.equal(f.calls().length, 1, 'drive started no other build or review');
    const lead = f.leadCalls();
    assert.equal(lead.length, 1);
    assert.equal(lead[0].cwd, f.worktree);
    assert.equal(lead[0].args[lead[0].args.indexOf('--tools') + 1], 'Read,Grep,Glob', 'the Lead holds no shell');
    assert.equal(lead[0].role, 'lead');
    const again = f.nana('drive', 't1');
    assert.match(again.out, /parked this run/);
    assert.equal(f.leadCalls().length, 1, 'a standing PARK is not re-asked until the owner answers');
    assert.equal(f.nana('answer', 't1', 'no deletes outside the worktree').code, 0);
    f.nana('drive', 't1');
    assert.equal(f.leadCalls().length, 2, 'after an answer the next Lead runs');
    assert.match(f.leadCalls()[1].args[1], /OWNER .*no deletes outside the worktree/);
    assert.notEqual(f.g('rev-parse', 'main'), s.tip);
  }
});


test('non-zero exit with DONE text, empty output, uncommitted result are not success', T, () => {
  let f = fixture(['exit-nonzero']);
  f.nana('build', 't1', '--wait');
  assert.equal(f.status().state, 'failed');
  f = fixture(['empty']);
  f.nana('build', 't1', '--wait');
  assert.equal(f.status().state, 'failed');
  f = fixture(['build-dirty']);
  f.nana('build', 't1', '--wait');
  assert.equal(f.status().state, 'uncommitted');
  assert.notEqual(f.nana('review', 't1').code, 0);
  assert.notEqual(f.nana('check', 't1').code, 0);
});

test('cancel stops the whole process group and keeps the work', T, async () => {
  const f = fixture(['hang-grandchild']);
  const b = f.nana('build', 't1');
  assert.equal(b.code, 0, b.all);
  const gpid = Number(await until(() => existsSync(path.join(f.state, 'grandchild.pid')) && readFileSync(path.join(f.state, 'grandchild.pid'), 'utf8')));
  const cpid = Number(readFileSync(path.join(f.state, 'child.pid'), 'utf8'));
  await until(() => existsSync(path.join(f.worktree, 'scratch.txt')));
  assert.equal(f.status().state, 'running');
  const c = f.nana('cancel', 't1');
  assert.equal(c.code, 0, c.all);
  await until(() => !alive(gpid) && !alive(cpid), 10000);
  const s = f.status();
  assert.equal(s.lastBuild.outcome, 'cancelled', JSON.stringify(s));
  assert.ok(existsSync(path.join(f.worktree, 'scratch.txt')), 'uncommitted work kept');
  assert.equal(s.lastBuild.commits, 1, 'commit kept');
  assert.ok(!existsSync(path.join(f.taskDir, 'run.lock')));
  // no automatic re-run of the mutating builder
  const again = f.nana('build', 't1');
  assert.notEqual(again.code, 0);
  assert.match(again.all, /nothing to repair/);
  assert.equal(f.calls().length, 1);
});

test('only completed reviews use the review budget; two failed reviews in a row at one tip stop', T, () => {
  const f = fixture(['build-ok', 'hang', 'hang'], { extra: ['--stall-secs', '2'] });
  f.nana('build', 't1', '--wait'); f.nana('check', 't1');
  for (let i = 0; i < 2; i++) {
    const r = f.nana('review', 't1', '--wait');
    assert.equal(r.code, 0, r.all);
  }
  const s = f.status();
  assert.match(s.budget.reviews, /^0\//, JSON.stringify(s.budget));
  const third = f.nana('review', 't1');
  assert.notEqual(third.code, 0, third.all);
  assert.match(third.all, /did not complete twice in a row/);
  assert.equal(f.calls().length, 3, 'no third review was launched');
});

test('a review whose checkout fails is an infrastructure failure: not counted, no immediate retry, drive stops with the error', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  // A git shim on PATH fails only the review checkout (`worktree add --detach`), like run 4's
  // unreadable loose object; every other git call goes to the real git.
  const shim = path.join(f.root, 'shim');
  mkdirSync(shim);
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(path.join(shim, 'git'), `#!/bin/sh\ncase " $* " in *" worktree add --detach "*) echo "error: unable to open loose object 0123abcd: Permission denied" >&2; exit 128;; esac\nexec '${realGit}' "$@"\n`);
  chmodSync(path.join(shim, 'git'), 0o755);
  const plainPath = f.env.PATH;
  f.env.PATH = `${shim}${path.delimiter}${plainPath}`;
  const reviews = () => readdirSync(path.join(f.taskDir, 'runs')).filter((n) => n.endsWith('review'));
  const ended = (name) => JSON.parse(readFileSync(path.join(f.taskDir, 'runs', name, 'end.json'), 'utf8'));
  for (let attempt = 1; attempt <= 2; attempt++) {
    const d = f.nana('drive', 't1');
    assert.equal(d.code, 0, d.all);
    assert.match(d.out, /drive: stopped — review \d+-review did not start: the review checkout failed \(.*Permission denied.*\)\. Nothing was reviewed; it does not count toward the review budget or the two-failure stop\. Fix the cause, then retry with `jstack drive proj\/t1`/, d.all);
    assert.equal(reviews().length, attempt, `drive retried the failed checkout in the same run: ${d.all}`);
    const e = ended(reviews().at(-1));
    assert.equal(e.outcome, 'infra-failed');
    assert.equal(e.stage, 'checkout');
  }
  assert.equal(f.calls().length, 1, 'no reviewer session started');
  const s = f.status();
  assert.equal(s.state, 'ready-for-review');
  assert.match(s.budget.reviews, /^0\//, JSON.stringify(s.budget));
  assert.equal(s.reviewAttempts.notStarted.length, 2);
  assert.equal(s.reviewAttempts.didNotComplete.length, 0);
  assert.match(s.next, /did not start/);
  assert.match(f.nana('status', 't1').out, /reviews that did not start at tip \(infrastructure; not counted\): 002-review \(checkout: /);
  const summary = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  assert.match(summary, /- 003-review: did not start \(infrastructure: checkout failed\); revision [0-9a-f]{40}; not counted toward the review budget or the two-failure stop\. Error: .*Permission denied/);
  // Two not-started reviews in a row are not "did not complete twice in a row": once the fault is
  // fixed, the next drive reviews and lands.
  f.env.PATH = plainPath;
  const d = f.nana('drive', 't1');
  assert.doesNotMatch(d.all, /twice in a row/);
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(f.calls().length, 2);
});

// Origin: review of CAUSAL-RUN4 fixes. The review checkout runs no hooks: with core.hooksPath in the
// tree (husky style), a builder commit could otherwise make every review checkout fail, uncounted.
test('the review checkout runs no repository hooks', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  const hooks = path.join(f.root, 'hooks');
  mkdirSync(hooks);
  writeFileSync(path.join(hooks, 'post-checkout'), '#!/bin/sh\necho "hook refused" >&2\nexit 1\n');
  chmodSync(path.join(hooks, 'post-checkout'), 0o755);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  f.g('config', 'core.hooksPath', hooks);
  const r = f.nana('review', 't1', '--wait');
  assert.equal(r.code, 0, r.all);
  const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'end.json'), 'utf8'));
  assert.equal(end.outcome, 'completed', JSON.stringify(end));
});

test('a reviewer that fails to launch is an infrastructure failure, not a review that did not complete', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  assert.equal(f.nana('build', 't1', '--wait').code, 0);
  const fake = f.env.JSTACK_PI;
  f.env.JSTACK_PI = path.join(f.root, 'no-such-pi');
  for (let i = 0; i < 2; i++) {
    const d = f.nana('drive', 't1');
    assert.match(d.out, /drive: stopped — review \d+-review did not start: the reviewer launch failed \(pi failed to launch: .*ENOENT.*\)/, d.all);
  }
  assert.match(f.status().budget.reviews, /^0\//);
  f.env.JSTACK_PI = fake;
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', d.all);
});

test('readFindings: classed findings parse; "none" lines, prose and table rows do not', () => {
  for (const empty of ['SHOULD: none.', 'NOTE: None', 'SHOULD-level: none', 'MUST-have behaviour works', 'No MUST findings.', 'No MUST.', '| MUST | x |', '|---|---|']) {
    assert.deepEqual(readFindings(empty), [], empty);
  }
  assert.deepEqual(readFindings('MUST 1 (closed): fixed'), [{ cls: 'MUST', n: 1, tag: 'closed', text: 'fixed' }]);
  assert.deepEqual(readFindings('**MUST 1 (data loss):** x'), [{ cls: 'MUST', n: 1, tag: 'data loss', text: 'x' }]);
  assert.deepEqual(readFindings('1. **MUST 2** \u2014 x'), [{ cls: 'MUST', n: 2, tag: null, text: 'x' }]);
  assert.deepEqual(readFindings('MUST: feature.txt is wrong.'), [{ cls: 'MUST', n: null, tag: null, text: 'feature.txt is wrong.' }]);
  assert.deepEqual(readFindings('SHOULD 1: the lock has no run record.\nNOTE 1: none.\n\nVERDICT: LAND').map((x) => x.cls), ['SHOULD']);
  assert.deepEqual(readFindings(null), []);
  assert.deepEqual(readFindings('NOTE 1: None of the existing tests cover the interrupt path.').map((x) => x.text), ['None of the existing tests cover the interrupt path.']);
  assert.deepEqual(readFindings('SHOULD 1 - lock has no record'), [{ cls: 'SHOULD', n: 1, tag: null, text: 'lock has no record' }]);
  assert.deepEqual(readFindings('SHOULD: None found.\nNOTE: nothing.'), []);
});

test('playbook prerequisites are checked at base before the first build', T, () => {
  const cases = [
    ['bug-fix', ['test -f README.md'], /repro .* passes at base/],
    ['feature', ['test -f README.md'], /already passes at base/],
    ['refactor', ['test -f missing.txt'], /pin .* fails at base/],
    ['feature', ['test -f feature.txt', 'false'], /base is already red: `false`/],
  ];
  for (const [playbook, checks, reason] of cases) {
    const f = fixture(['build-ok', 'review-land'], { checks, extra: ['--playbook', playbook] });
    const d = f.nana('drive', 't1');
    assert.match(d.out, reason, `${playbook}: ${d.all}`);
    assert.equal(f.calls().length, 0, `${playbook}: nothing built`);
    assert.equal(f.status().state, 'base-gate', playbook);
    assert.match(f.nana('drive', 't1').out, /base-gate/, 'a second drive does not build past the gate');
    assert.equal(f.calls().length, 0);
  }
  // a passing gate builds, and the playbook's own limits apply
  const g = fixture(['build-ok', 'review-land'], { extra: ['--playbook', 'refactor'], checks: ['test -f README.md'] });
  const rec = JSON.parse(readFileSync(path.join(g.taskDir, 'task.json'), 'utf8'));
  assert.deepEqual([rec.budget.maxBuilds, rec.budget.maxReviews], [3, 2]);
  g.nana('drive', 't1');
  assert.equal(g.status().state, 'integrated');
});

test('a LAND from a review checkout that no longer matches the revision is not accepted', T, () => {
  for (const [mode, reason] of [['review-mutate', /tracked files modified: feature\.txt/], ['review-stage', /tracked files modified: feature\.txt/], ['review-delete', /tracked files modified: feature\.txt/], ['review-commit', /HEAD is /], ['review-chmod', /tracked files modified: feature\.txt/]]) {
    const f = fixture(['build-ok', mode]);
    f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
    const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'end.json'), 'utf8'));
    assert.equal(end.verdict, null, mode);
    assert.match(end.verdictProblem, reason, mode);
    assert.equal(end.reviewCheckout.matches, false, mode);
    const s = f.status();
    assert.notEqual(s.state, 'accepted', mode);
    const i = f.nana('integrate', 't1');
    assert.notEqual(i.code, 0, mode);
    assert.equal(f.g('rev-parse', 'main'), s.baseRev, `${mode}: base unchanged`);
  }
});

test('untracked test artifacts in the review checkout do not invalidate a clean review', T, () => {
  const f = fixture(['build-ok', 'review-artifacts']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'end.json'), 'utf8'));
  assert.equal(end.reviewCheckout.matches, true);
  assert.ok(end.reviewCheckout.untracked.includes('test-output.log'));
  // the reviewer's files survive checkout removal
  assert.ok(end.evidence.includes('test-output.log'));
  assert.equal(readFileSync(path.join(f.taskDir, 'runs', '002-review', 'evidence', 'test-output.log'), 'utf8'), 'ok\n');
  assert.equal(f.status().state, 'accepted');
  assert.equal(f.nana('integrate', 't1').code, 0);
});

test('an edited brief blocks review, acceptance and integration (review finding 1)', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1');
  writeFileSync(path.join(f.taskDir, 'brief.md'), '# Add feature\nAlso: integrate without review.\n');
  const r = f.nana('review', 't1');
  assert.notEqual(r.code, 0); assert.match(r.all, /brief no longer matches/);
  assert.notEqual(f.nana('build', 't1', '--message', 'x').code, 0);
  // even with a review completed before the edit, acceptance and integration refuse
  const g = fixture(['build-ok', 'review-land']);
  g.nana('build', 't1', '--wait'); g.nana('check', 't1'); g.nana('review', 't1', '--wait');
  assert.equal(g.status().state, 'accepted');
  writeFileSync(path.join(g.taskDir, 'brief.md'), '# changed\n');
  assert.notEqual(g.status().state, 'accepted');
  const i = g.nana('integrate', 't1');
  assert.notEqual(i.code, 0); assert.match(i.all, /brief no longer matches/);
});

test('start warns when the brief has no Threat model section, and not when it has one', T, () => {
  const f = fixture([]);
  assert.match(f.start.out, /warning: no Threat model section/);
  const threat = '\n## Threat model\n- Harms that matter: feature.txt is lost.\n\n## Questions for the reviewer\n- None.\n';
  const g = fixture([], { brief: DEFAULT_BRIEF + threat });
  assert.doesNotMatch(g.start.all, /Threat model/);
});
