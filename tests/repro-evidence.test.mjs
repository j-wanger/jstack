// D-3 done check: review evidence (jstack-repro/) committed on a task branch must stop the run.
// Run from the checkout root: node --test <this file>
// Drives the real CLI with the repository's fake pi (tests/fake-pi.mjs), wrapped so the builder
// can also commit, change or delete paths under jstack-repro/ before its ordinary build.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const BIN = path.join(ROOT, 'bin', 'jstack.mjs');
const FAKE_PI = path.join(ROOT, 'tests', 'fake-pi.mjs');
const FAKE_CLAUDE = path.join(ROOT, 'tests', 'fake-claude.mjs');
const lib = (f) => pathToFileURL(path.join(ROOT, 'lib', f)).href;
const T = { timeout: 60000 };
const BRIEF = '# Add feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists.\n';

// Builder wrapper: on the first builder call, apply D3_ACTIONS in the worktree and commit them,
// then hand the same arguments to the repository's fake pi (which writes the session file and,
// in mode build-ok, commits feature.txt and reports VERDICT: DONE).
const WRAPPER = `#!/usr/bin/env node
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
const actions = process.env.D3_ACTIONS ? JSON.parse(process.env.D3_ACTIONS) : [];
const marker = path.join(process.env.FAKE_PI_STATE, 'd3-applied');
if (process.env.JSTACK_ROLE === 'builder' && actions.length && !existsSync(marker)) {
  writeFileSync(marker, '');
  const g = (...a) => execFileSync('git', a, { encoding: 'utf8' });
  for (const a of actions) {
    if (a.write) { mkdirSync(path.dirname(a.write), { recursive: true }); writeFileSync(a.write, a.text ?? 'x'); g('add', '--', a.write); }
    if (a.rm) g('rm', '-q', '--', a.rm);
  }
  g('commit', '-q', '-m', 'builder: extra paths');
}
const r = spawnSync(process.execPath, [process.env.D3_FAKE_PI, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
`;

function setup({ modes, baseFiles = {}, actions = [] }) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'd3-')));
  const repo = path.join(root, 'proj'), state = path.join(root, 'fake');
  mkdirSync(repo); mkdirSync(state);
  const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 'd3@example.invalid'); g('config', 'user.name', 'd3');
  writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  for (const [rel, text] of Object.entries(baseFiles)) { mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true }); writeFileSync(path.join(repo, rel), text); }
  g('add', '.'); g('commit', '-q', '-m', 'init');
  const brief = path.join(root, 'brief.md'); writeFileSync(brief, BRIEF);
  const wrapper = path.join(root, 'pi-wrapper.mjs'); writeFileSync(wrapper, WRAPPER); chmodSync(wrapper, 0o755);
  chmodSync(FAKE_PI, 0o755); chmodSync(FAKE_CLAUDE, 0o755);
  const env = {
    ...process.env, JSTACK_RECORDS: path.join(root, 'records'), JSTACK_WORKTREES: path.join(root, 'worktrees'),
    JSTACK_PI: wrapper, D3_FAKE_PI: FAKE_PI, D3_ACTIONS: JSON.stringify(actions), JSTACK_CLAUDE: FAKE_CLAUDE,
    FAKE_LEAD_MODES: 'park', FAKE_PI_STATE: state, FAKE_PI_MODES: modes.join(','), JSTACK_POLL_SECS: '0.05',
    GIT_AUTHOR_NAME: 'd3', GIT_AUTHOR_EMAIL: 'd3@example.invalid', GIT_COMMITTER_NAME: 'd3', GIT_COMMITTER_EMAIL: 'd3@example.invalid',
  };
  const jstack = (...a) => {
    const r = spawnSync(process.execPath, [BIN, ...a], { env, encoding: 'utf8', timeout: 50000 });
    return { code: r.status, all: `${r.stdout}${r.stderr}` };
  };
  const start = jstack('start', '--playbook', 'none', '--repo', repo, '--brief', brief, '--id', 't1', '--no-data', 'fixture reads nothing it does not write',
    '--no-harm', 'fixture tests the landing path, not judge sensitivity', '--check', 'test -f feature.txt');
  assert.equal(start.code, 0, start.all);
  const taskDir = path.join(root, 'records', 'proj', 't1');
  const calls = () => (existsSync(path.join(state, 'calls.jsonl')) ? readFileSync(path.join(state, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const status = () => JSON.parse(jstack('status', 't1', '--json').all);
  const runs = () => (existsSync(path.join(taskDir, 'runs')) ? readdirSync(path.join(taskDir, 'runs')) : []);
  const tip = () => execFileSync('git', ['rev-parse', 'refs/heads/jstack/t1'], { cwd: repo, encoding: 'utf8' }).trim();
  // acceptance() from lib/status.mjs, called on the current tip in a separate process.
  const accept = () => {
    const script = `import { findTask } from ${JSON.stringify(lib('store.mjs'))}; import { acceptance } from ${JSON.stringify(lib('status.mjs'))}; import { execFileSync } from 'node:child_process';
      const ctx = findTask('proj/t1'); const tip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ctx.record.worktree, encoding: 'utf8' }).trim();
      console.log(JSON.stringify(acceptance(ctx, tip)));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout.trim().split('\n').at(-1));
  };
  const baseHead = () => g('rev-parse', 'main');
  // Fixture sanity: the branch really carries the change the test is about (so a base failure is not a no-op fixture).
  const branchChanges = () => g('diff', '--name-status', '--no-renames', `${base0}...refs/heads/jstack/t1`);
  const base0 = baseHead();
  return { root, repo, env, g, jstack, taskDir, calls, status, runs, tip, accept, baseHead, branchChanges, base0, done: () => rmSync(root, { recursive: true, force: true }) };
}

// The manual path: build, check and review, each as the owner would run it. Their exit codes are
// not asserted: after the fix a step may refuse; what matters is that nothing can land.
function manual(f) {
  const b = f.jstack('build', 't1', '--wait'); assert.equal(b.code, 0, b.all);
  f.jstack('check', 't1');
  f.jstack('review', 't1', '--wait');
}

test('1. drive stops right after a build that commits jstack-repro/x.cjs, before any check, review or land', T, () => {
  const f = setup({ modes: ['build-ok', 'review-land'], actions: [{ write: 'jstack-repro/x.cjs', text: "console.log('probe')\n" }] });
  try {
    const d = f.jstack('drive', 't1');
    assert.match(f.branchChanges(), /^A\tjstack-repro\/x\.cjs$/m, 'fixture: the builder committed jstack-repro/x.cjs');
    assert.match(d.all, /jstack-repro\/x\.cjs/, `drive output names the committed path:\n${d.all}`);
    // One line names the path and says the evidence stays in the task records (the summary-path line does not count).
    const lines = d.all.split('\n').filter((l) => !l.startsWith('summary:'));
    assert.ok(lines.some((l) => /jstack-repro\/x\.cjs/.test(l) && /record/i.test(l)), `a drive line names the path and the task records:\n${d.all}`);
    assert.equal(f.baseHead(), f.base0, 'main did not move');
    assert.deepEqual(f.calls().map((c) => c.role), ['builder'], 'no reviewer was launched');
    assert.deepEqual(f.runs().filter((r) => r.endsWith('review')), [], 'no review run was recorded');
    assert.equal(existsSync(path.join(f.taskDir, 'checks', `${f.tip()}.json`)), false, 'no checks ran at the tip');
    assert.notEqual(f.status().state, 'integrated');
  } finally { f.done(); }
});

test('2. a manually built, checked and reviewed tip that adds jstack-repro/x.cjs is not accepted, and integrate refuses', T, () => {
  const f = setup({ modes: ['build-ok', 'review-land'], actions: [{ write: 'jstack-repro/x.cjs', text: "console.log('probe')\n" }] });
  try {
    manual(f);
    assert.match(f.branchChanges(), /^A\tjstack-repro\/x\.cjs$/m, 'fixture: the builder committed jstack-repro/x.cjs');
    const acc = f.accept();
    assert.equal(acc.accepted, false, `acceptance() accepted a tip carrying review evidence: ${JSON.stringify(acc)}`);
    assert.ok(acc.problems.some((p) => /jstack-repro\/x\.cjs/.test(p) && /record/i.test(p)), `an acceptance problem names the path and the task records: ${JSON.stringify(acc.problems)}`);
    const s = f.status();
    assert.notEqual(s.state, 'accepted', JSON.stringify(s));
    assert.match(JSON.stringify(s), /jstack-repro\/x\.cjs/, 'status reports the path');
    const i = f.jstack('integrate', 't1');
    assert.notEqual(i.code, 0, `integrate must refuse:\n${i.all}`);
    assert.match(i.all, /jstack-repro\/x\.cjs/, i.all);
    assert.equal(f.baseHead(), f.base0, 'main did not move');
  } finally { f.done(); }
});

test('3. modifying a jstack-repro file the base already tracks is refused the same way', T, () => {
  const f = setup({ modes: ['build-ok', 'review-land'], baseFiles: { 'jstack-repro/old.txt': 'old\n' }, actions: [{ write: 'jstack-repro/old.txt', text: 'changed\n' }] });
  try {
    manual(f);
    assert.match(f.branchChanges(), /^M\tjstack-repro\/old\.txt$/m, 'fixture: the builder modified jstack-repro/old.txt');
    const acc = f.accept();
    assert.equal(acc.accepted, false, `acceptance() accepted a tip that modifies jstack-repro/old.txt: ${JSON.stringify(acc)}`);
    assert.ok(acc.problems.some((p) => /jstack-repro\/old\.txt/.test(p)), JSON.stringify(acc.problems));
    const i = f.jstack('integrate', 't1');
    assert.notEqual(i.code, 0, `integrate must refuse:\n${i.all}`);
    assert.match(i.all, /jstack-repro\/old\.txt/, i.all);
    assert.equal(f.baseHead(), f.base0, 'main did not move');
  } finally { f.done(); }
});

test('4. the builder preamble tells the builder not to commit review evidence', T, () => {
  const f = setup({ modes: ['build-ok'] });
  try {
    const b = f.jstack('build', 't1', '--wait'); assert.equal(b.code, 0, b.all);
    const call = f.calls().find((c) => c.role === 'builder');
    const files = call.args.filter((a, i) => call.args[i - 1] === '--append-system-prompt');
    const text = [call.args.join(' '), ...files.filter((p) => existsSync(p)).map((p) => readFileSync(p, 'utf8'))].join('\n');
    assert.match(text, /jstack-repro/, 'the builder is told about jstack-repro/ review evidence');
  } finally { f.done(); }
});

test('5. negative control (passes at base): a base that tracks jstack-repro/ lands when the branch only deletes there, and reviewer evidence is still kept', T, () => {
  const f = setup({ modes: ['build-ok', 'review-screenshot'], baseFiles: { 'jstack-repro/old.txt': 'old\n', 'jstack-repro/keep.txt': 'keep\n' }, actions: [{ rm: 'jstack-repro/old.txt' }] });
  try {
    const d = f.jstack('drive', 't1');
    assert.equal(f.status().state, 'integrated', d.all);
    assert.equal(f.baseHead(), f.tip());
    assert.equal(existsSync(path.join(f.repo, 'jstack-repro', 'old.txt')), false);
    assert.equal(readFileSync(path.join(f.repo, 'jstack-repro', 'keep.txt'), 'utf8'), 'keep\n');
    // The reviewer's jstack-repro/ output in its disposable checkout is still kept in the task records.
    const review = f.runs().find((r) => r.endsWith('review'));
    const end = JSON.parse(readFileSync(path.join(f.taskDir, 'runs', review, 'end.json'), 'utf8'));
    assert.ok(end.evidence.includes('jstack-repro/screen.png'), JSON.stringify(end.evidence));
  } finally { f.done(); }
});

test('6. negative control (passes at base): a branch that never touches jstack-repro/ lands through drive', T, () => {
  const f = setup({ modes: ['build-ok', 'review-land'], baseFiles: { 'jstack-repro/old.txt': 'old\n' } });
  try {
    const d = f.jstack('drive', 't1');
    assert.equal(f.status().state, 'integrated', d.all);
    assert.equal(f.baseHead(), f.tip());
  } finally { f.done(); }
});

test('7. negative control (passes at base): a jstack-repro/ file the owner commits on main reaches the branch only through drive\'s base merge, and the task still lands', T, () => {
  const f = setup({ modes: ['build-ok', 'review-land'] });
  try {
    manual(f);
    assert.equal(f.status().state, 'accepted', JSON.stringify(f.status()));
    mkdirSync(path.join(f.repo, 'jstack-repro'), { recursive: true });
    writeFileSync(path.join(f.repo, 'jstack-repro', 'owner.txt'), 'owner\n');
    f.g('add', 'jstack-repro/owner.txt'); f.g('commit', '-q', '-m', 'owner commits under jstack-repro');
    const newBase = f.baseHead();
    assert.equal(f.status().state, 'base-moved');
    const d = f.jstack('drive', 't1');
    const s = f.status();
    assert.equal(s.state, 'integrated', `a base-merged task was blocked for the owner's own jstack-repro/ file:\n${d.all}\n${JSON.stringify(s)}`);
    assert.equal(f.g('rev-parse', `${f.baseHead()}^2`), newBase, 'landed through the base merge');
  } finally { f.done(); }
});

for (const forkAtBase of [false, true]) {
  test(`side-branch evidence is refused (fork at ${forkAtBase ? 'baseRev, then fast-forward main' : 'task tip'})`, T, () => {
    const evidence = 'jstack-repro/connectivity.cjs';
    const f = setup({ modes: ['build-ok', 'review-land'] });
    try {
      const b = f.jstack('build', 't1', '--wait');
      assert.equal(b.code, 0, b.all);
      const wt = f.status().worktree;
      const g = (...args) => execFileSync('git', args, { cwd: wt, encoding: 'utf8' }).trim();
      g('checkout', '-qb', 'task-subwork', forkAtBase ? f.base0 : 'HEAD');
      mkdirSync(path.join(wt, 'jstack-repro'));
      writeFileSync(path.join(wt, evidence), "console.log('probe')\n");
      g('add', '--', evidence);
      g('commit', '-qm', 'subtask evidence');
      g('checkout', 'jstack/t1');
      g('merge', '--no-ff', '--no-edit', 'task-subwork');
      const tip = f.tip();
      assert.equal(g('show', `${tip}:${evidence}`), "console.log('probe')", 'source commit carries evidence');
      if (forkAtBase) {
        f.g('merge', '--ff-only', 'jstack/t1');
        assert.equal(f.baseHead(), tip);
      }
      f.jstack('check', 't1');
      f.jstack('review', 't1', '--wait');
      const acc = f.accept();
      assert.equal(acc.accepted, false, 'side-branch evidence belongs to the task');
      assert.ok(acc.problems.some((p) => p.includes(evidence) && /record/i.test(p)), JSON.stringify(acc));
      const i = f.jstack('integrate', 't1');
      assert.notEqual(i.code, 0, i.all);
      assert.ok(i.all.includes(evidence) && /record/i.test(i.all), i.all);
      const d = f.jstack('drive', 't1');
      assert.ok(d.all.split('\n').some((l) => l.includes('drive: stopped') && l.includes(evidence) && /record/i.test(l)), d.all);
    } finally { f.done(); }
  });
}

test('8. externally fast-forwarding main to the task tip does not erase task-owned review evidence', T, () => {
  const evidence = 'jstack-repro/connectivity.cjs';
  const f = setup({ modes: ['build-ok', 'review-land'], actions: [{ write: evidence, text: "console.log('probe')\n" }] });
  try {
    manual(f);
    assert.equal(f.accept().accepted, false, 'evidence is refused before main moves');
    const tip = f.tip();
    f.g('merge', '--ff-only', 'jstack/t1');
    assert.equal(f.baseHead(), tip, 'owner fast-forwarded main outside jstack');
    assert.equal(f.g('show', `${tip}:${evidence}`), "console.log('probe')", 'source commit still carries the evidence');
    const acc = f.accept();
    assert.equal(acc.accepted, false, 'moving main must not erase task-owned evidence');
    assert.ok(acc.problems.some((p) => p.includes(evidence) && /record/i.test(p)), JSON.stringify(acc));
    const s = f.status();
    assert.notEqual(s.state, 'accepted');
    assert.ok(JSON.stringify(s).includes(evidence));
    const i = f.jstack('integrate', 't1');
    assert.notEqual(i.code, 0, i.all);
    assert.ok(i.all.includes(evidence) && /record/i.test(i.all), i.all);
    const d = f.jstack('drive', 't1');
    assert.ok(d.all.split('\n').some((l) => l.includes('drive: stopped') && l.includes(evidence) && /record/i.test(l)), d.all);
  } finally { f.done(); }
});
