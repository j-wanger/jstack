// Origin: G-1b
// Done check for jstack G-1b (depends on G-1a): with several unintegrated tasks in one repository, a
// moved base is merged before checks and review (not only after LAND, never over a pending SEND-BACK),
// the task's change is measured from the merge-base, a lost land race re-merges instead of exiting 1
// (capped at 3 per drive), landing is serialised by a short per-project land lock that is never
// cleared silently, and checks/builders see their task identity without it entering the reuse key.
// Run from a jstack checkout root:
//   node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repos, fake pi, fake claude). A second task in the same repo uses
// a wrapper around the fake pi whose builder works in a subdirectory, so the two tasks touch
// disjoint files (t1: feature.txt, t2: t2/feature.txt). A git shim on PATH plays the other lander.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const { fixture, FAKE, NANA, DEFAULT_BRIEF } = await import(pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href);
const T = { timeout: 240000 };
const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
const NO_DATA = ['--no-data', 'the fixture change reads no surface it does not write'];
const NO_HARM = ['--no-harm', 'fixture tests existing behaviour, not judge sensitivity'];

// The fake pi, but a builder works (and commits) inside FAKE_SUBDIR. Logs the identity it saw.
function wrapper(root) {
  const file = path.join(root, 'sub-pi.mjs');
  if (!existsSync(file)) {
    writeFileSync(file, `#!${process.execPath}
import { appendFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
appendFileSync(path.join(process.env.FAKE_PI_STATE, 'env.jsonl'), JSON.stringify({ role: process.env.JSTACK_ROLE, task: process.env.JSTACK_TASK ?? null, project: process.env.JSTACK_PROJECT ?? null, worktree: process.env.JSTACK_WORKTREE ?? null, cwd: process.cwd() }) + '\\n');
let cwd = process.cwd();
if (process.env.FAKE_SUBDIR && process.env.JSTACK_ROLE === 'builder') { cwd = path.join(cwd, process.env.FAKE_SUBDIR); mkdirSync(cwd, { recursive: true }); }
const r = spawnSync(process.execPath, [${JSON.stringify(FAKE)}, ...process.argv.slice(2)], { cwd, stdio: 'inherit' });
process.exit(r.status ?? 1);
`);
    chmodSync(file, 0o755);
  }
  return file;
}

// A second task in f's repository with its own fake-pi state and modes.
function sibling(f, id, { modes, lead = ['park'], sub = id, checks = [`test -f ${id}/feature.txt`] }) {
  const state = path.join(f.root, `fake-${id}`); mkdirSync(state, { recursive: true });
  const env = { ...f.env, JSTACK_PI: wrapper(f.root), FAKE_PI_STATE: state, FAKE_PI_MODES: modes.join(','), FAKE_LEAD_MODES: lead.join(','), FAKE_SUBDIR: sub };
  const nana = (...a) => {
    const r = spawnSync(process.execPath, [NANA, ...a], { env, encoding: 'utf8', timeout: 180000 });
    return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
  };
  const start = nana('start', '--repo', f.repo, '--brief', f.brief, '--id', id, ...NO_DATA, ...NO_HARM, ...checks.flatMap((c) => ['--check', c]));
  assert.equal(start.code, 0, `stage: second task ${id} did not start: ${start.all}`);
  const taskDir = path.join(f.root, 'records', 'proj', id);
  return {
    env, nana, taskDir, state,
    status: () => JSON.parse(nana('status', id, '--json').out),
    record: () => JSON.parse(readFileSync(path.join(taskDir, 'task.json'), 'utf8')),
    envLog: () => (existsSync(path.join(state, 'env.jsonl')) ? readFileSync(path.join(state, 'env.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

const runsOf = (taskDir, kind) => (existsSync(path.join(taskDir, 'runs')) ? readdirSync(path.join(taskDir, 'runs')).filter((n) => n.endsWith(kind)).sort() : [])
  .map((name) => {
    const dir = path.join(taskDir, 'runs', name);
    const read = (f) => (existsSync(path.join(dir, f)) ? readFileSync(path.join(dir, f), 'utf8') : null);
    return { name, dir, run: JSON.parse(read('run.json') ?? 'null'), end: JSON.parse(read('end.json') ?? 'null'), prompt: read('review-prompt.md') };
  });
const events = (taskDir) => readFileSync(path.join(taskDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const raced = (taskDir) => events(taskDir).filter((e) => e.kind === 'land-raced');
const parents = (f, rev) => f.g('rev-list', '--parents', '-n', '1', rev).split(' ').slice(1);
const onMain = (f, file) => spawnSync('git', ['cat-file', '-e', `refs/heads/main:${file}`], { cwd: f.repo }).status === 0;
const LOCK = (f) => path.join(f.root, 'records', 'proj', '.land.lock');

// Accepted t1 (reviewed LAND, checks pass) in a fresh fixture.
function acceptedT1() {
  const f = fixture(['build-ok', 'review-land']);
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  assert.equal(f.status().state, 'accepted', 'stage: t1 not accepted');
  return f;
}

// A git shim on PATH that plays another lander. Its behaviour comes from shim.json in f.root:
//   { mode: 'ff', limit }   before each of the first `limit` fast-forwards of main in the main
//                           checkout, a commit lands on main there (another task wins the race);
//   { mode: 'cas', limit }  before each of the first `limit` ref updates of refs/heads/main, a commit
//                           lands on main by plumbing (main not checked out), so a CAS update loses;
//   { mode: 'barrier' }     each fast-forward of main first logs {pid, land lock content or null, at}
//                           to ff-log.jsonl, then waits until two have arrived (or 4 s), so two
//                           concurrent landers without a lock reach git together.
function shim(f, cfg) {
  const dir = path.join(f.root, 'shim'); mkdirSync(dir, { recursive: true });
  const cfgFile = path.join(f.root, 'shim.json');
  const counter = path.join(f.root, 'race-count');
  const arrivals = path.join(f.root, 'arrivals');
  const ffLog = path.join(f.root, 'ff-log.jsonl');
  writeFileSync(cfgFile, JSON.stringify(cfg));
  writeFileSync(path.join(dir, 'git'), `#!${process.execPath}
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const real = ${JSON.stringify(realGit)};
const repo = ${JSON.stringify(f.repo)};
const cfg = JSON.parse(readFileSync(${JSON.stringify(cfgFile)}, 'utf8'));
const ci = args.indexOf('-C');
let where = ci >= 0 ? args[ci + 1] : process.cwd();
try { where = realpathSync(where); } catch {}
const sub = args.filter((a, i) => !(ci >= 0 && (i === ci || i === ci + 1)) && !a.startsWith('-c') && args[i - 1] !== '-c');
const git = (a, input) => spawnSync(real, a, { cwd: repo, encoding: 'utf8', input }).stdout.trim();
const count = () => (existsSync(${JSON.stringify(counter)}) ? Number(readFileSync(${JSON.stringify(counter)}, 'utf8')) : 0);
const ffMain = sub[0] === 'merge' && args.includes('--ff-only') && where === repo;
const casMain = sub[0] === 'update-ref' && args.includes('refs/heads/main') && !args.includes('-d');
if (cfg.mode === 'ff' && ffMain && count() < cfg.limit) {
  const n = count() + 1; writeFileSync(${JSON.stringify(counter)}, String(n));
  writeFileSync(repo + '/race-' + n + '.txt', 'won the race\\n');
  spawnSync(real, ['add', 'race-' + n + '.txt'], { cwd: repo, stdio: 'ignore' });
  spawnSync(real, ['commit', '-q', '-m', 'sibling landed ' + n], { cwd: repo, stdio: 'ignore' });
}
if (cfg.mode === 'cas' && casMain && count() < cfg.limit) {
  const n = count() + 1; writeFileSync(${JSON.stringify(counter)}, String(n));
  const head = git(['rev-parse', 'refs/heads/main']);
  const blob = git(['hash-object', '-w', '--stdin'], 'won the race\\n');
  const tree = git(['mktree'], git(['ls-tree', head]) + '\\n100644 blob ' + blob + '\\trace-' + n + '.txt\\n');
  const commit = git(['commit-tree', tree, '-p', head, '-m', 'sibling landed ' + n]);
  git(['update-ref', 'refs/heads/main', commit, head]);
}
if (cfg.mode === 'barrier' && ffMain) {
  const lockFile = ${JSON.stringify(path.join(f.root, 'records', 'proj', '.land.lock'))};
  appendFileSync(${JSON.stringify(ffLog)}, JSON.stringify({ pid: process.pid, lock: existsSync(lockFile) ? readFileSync(lockFile, 'utf8') : null, at: Date.now() }) + '\\n');
  mkdirSync(${JSON.stringify(arrivals)}, { recursive: true });
  writeFileSync(${JSON.stringify(arrivals)} + '/' + process.pid, '');
  const end = Date.now() + 4000;
  while (readdirSync(${JSON.stringify(arrivals)}).length < 2 && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
}
const r = spawnSync(real, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
`);
  chmodSync(path.join(dir, 'git'), 0o755);
  const plain = f.env.PATH;
  f.env.PATH = `${dir}${path.delimiter}${plain}`;
  return {
    ffLog: () => (existsSync(ffLog) ? readFileSync(ffLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    races: () => (existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0),
    set: (next) => writeFileSync(cfgFile, JSON.stringify(next)),
    off: () => { f.env.PATH = plain; },
    path: `${dir}${path.delimiter}`,
  };
}

const driveAsync = (env, id) => new Promise((resolve) => {
  const child = spawn(process.execPath, [NANA, 'drive', id], { env });
  let all = '';
  child.stdout.on('data', (c) => { all += c; });
  child.stderr.on('data', (c) => { all += c; });
  child.on('close', (code) => resolve({ code, all }));
});

test('1. a sibling lands before t2 is reviewed: drive merges first, checks and reviews only the merge, the review diff starts at the merge-base, t2 lands', T, async () => {
  const f = fixture(['build-ok', 'review-land']);
  const t2 = sibling(f, 't2', { modes: ['build-ok', 'review-land'] });
  f.nana('build', 't1', '--wait');
  t2.nana('build', 't2', '--wait');
  const built = t2.status().tip;
  assert.notEqual(built, t2.record().baseRev, 'stage: t2 build committed nothing');
  const d1 = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', `stage: t1 did not land: ${d1.all}`);
  const landed = f.g('rev-parse', 'main');
  assert.equal(t2.status().state, 'base-moved', 'a built, unreviewed task whose base moved must merge before checks and review');
  const d2 = t2.nana('drive', 't2');
  assert.equal(d2.code, 0, d2.all);
  assert.equal(t2.status().state, 'integrated', d2.all);
  assert.equal(existsSync(path.join(t2.taskDir, 'checks', `${built}.json`)), false, 'no check run was spent on the unmerged built tip');
  const reviews = runsOf(t2.taskDir, 'review');
  assert.equal(reviews.length, 1, 'one review, spent on the merged tree');
  const reviewed = reviews[0].end.revision;
  assert.deepEqual(parents(f, reviewed), [built, landed], 'the reviewed revision is the merge of the landed base into the built tip');
  assert.equal(JSON.parse(readFileSync(path.join(t2.taskDir, 'checks', `${reviewed}.json`), 'utf8')).pass, true, 'passing checks at the reviewed merge');
  assert.ok(reviews[0].prompt.includes(`${landed}..${reviewed}`), 'the reviewer diff starts at the merge-base (the landed base), so t1\'s change is not shown as t2\'s');
  assert.ok(!reviews[0].prompt.includes(`${t2.record().baseRev}..`), 'the start sha is not the reviewer diff base after a merge');
  assert.ok(existsSync(path.join(f.repo, 'feature.txt')) && existsSync(path.join(f.repo, 't2', 'feature.txt')), 'the base holds both tasks');
  const status = await import(pathToFileURL(path.resolve(ROOT, 'lib/status.mjs')).href);
  assert.equal(status.taskBase(t2.record(), reviewed), landed, 'taskBase of the merged tip is the landed base');
  const builder = t2.envLog().filter((e) => e.role === 'builder');
  assert.ok(builder.length && builder.every((e) => e.task === 't2' && e.project === 'proj' && e.worktree === t2.record().worktree), `builder env JSTACK_TASK/JSTACK_PROJECT/JSTACK_WORKTREE: ${JSON.stringify(builder)}`);
  const reviewer = t2.envLog().filter((e) => e.role === 'reviewer');
  assert.ok(reviewer.length && reviewer.every((e) => e.task === 't2' && e.project === 'proj' && e.worktree === e.cwd && e.worktree !== t2.record().worktree), `reviewer env: JSTACK_TASK=t2 and JSTACK_WORKTREE=its own review checkout (its cwd), not the builder worktree: ${JSON.stringify(reviewer)}`);
});

test('2. taskBase is the merge-base of the tip with the base, not the base head: a review of an unmerged tip after the base moved diffs from the start', T, async () => {
  const f = fixture(['build-ok', 'review-land']);
  const t2 = sibling(f, 't2', { modes: ['build-ok', 'review-land'] });
  f.nana('build', 't1', '--wait');
  t2.nana('build', 't2', '--wait');
  const built = t2.status().tip;
  f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', 'stage: t1 did not land');
  const landed = f.g('rev-parse', 'main');
  const status = await import(pathToFileURL(path.resolve(ROOT, 'lib/status.mjs')).href);
  assert.equal(typeof status.taskBase, 'function', 'lib/status.mjs exports taskBase(record, tip)');
  assert.equal(status.taskBase(t2.record(), built), t2.record().baseRev, 'merge-base(built tip, main) is t2\'s start, not the landed head');
  const r = t2.nana('review', 't2', '--wait');
  const prompt = runsOf(t2.taskDir, 'review')[0]?.prompt ?? '';
  assert.ok(prompt.includes(`${t2.record().baseRev}..${built}`), `the diff of an unmerged tip starts at its merge-base:\n${r.all}`);
  assert.ok(!prompt.includes(`${landed}..`), 'the current base head is never the diff base of an unmerged tip');
});

test('3. a sibling lands while t2 has a pending SEND-BACK: the repair runs at the unmerged tip, then drive merges and reviews the merge', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  const t2 = sibling(f, 't2', { modes: ['build-ok', 'review-sendback', 'build-ok', 'review-land'], lead: ['build'] });
  f.nana('build', 't1', '--wait');
  t2.nana('build', 't2', '--wait'); t2.nana('review', 't2', '--wait');
  const sentBack = t2.status().tip;
  assert.equal(t2.status().state, 'changes-requested', 'stage: t2 review did not send back');
  f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', 'stage: t1 did not land');
  const landed = f.g('rev-parse', 'main');
  assert.equal(t2.status().state, 'changes-requested', 'a pending SEND-BACK is repaired before any base merge');
  const d2 = t2.nana('drive', 't2');
  assert.equal(t2.status().state, 'integrated', d2.all);
  const builds = runsOf(t2.taskDir, 'build');
  assert.equal(builds.length, 2);
  assert.equal(builds[1].run.startTip, sentBack, 'the repair build started at the sent-back tip, with the findings as input');
  // In drive a SEND-BACK goes to a Lead, whose BUILD body replaces the review text in the repair instruction.
  const leadRoot = path.join(t2.taskDir, 'lead');
  const leadSaw = (existsSync(leadRoot) ? readdirSync(leadRoot) : []).some((n) => {
    const d = path.join(leadRoot, n);
    return existsSync(path.join(d, 'run.json')) && JSON.parse(readFileSync(path.join(d, 'run.json'), 'utf8')).tip === sentBack
      && readFileSync(path.join(d, 'prompt.md'), 'utf8').includes('MUST: feature.txt is wrong.');
  });
  assert.ok(leadSaw, 'the Lead called at the sent-back tip read the SEND-BACK finding');
  assert.ok(readFileSync(path.join(builds[1].dir, 'instruction.md'), 'utf8').includes('FIX: remove BUG from feature.txt'), 'the repair build got the Lead\'s call on the findings');
  const reviews = runsOf(t2.taskDir, 'review');
  assert.equal(reviews.length, 2, 'the sent-back review plus one review of the merged repair');
  const last = reviews[1].end.revision;
  assert.deepEqual(parents(f, last), [builds[1].end.endTip, landed], 'the second review covers the merge of the landed base into the repaired tip');
});

test('4. a lost fast-forward race re-merges and lands (exit 0) with one land-raced event and checks at the landed merge', T, () => {
  const f = acceptedT1();
  const s = shim(f, { mode: 'ff', limit: 1 });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, `drive must re-merge after losing the land race, not exit 1: ${d.all}`);
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(s.races(), 1, 'stage: the race did not happen');
  assert.equal(raced(f.taskDir).length, 1, 'the lost race is a land-raced event');
  assert.ok(onMain(f, 'race-1.txt') && onMain(f, 'feature.txt'), 'the winner\'s commit and the task both reach the base');
  const ev = raced(f.taskDir)[0];
  const winner = f.g('log', '--format=%H', '-n', '1', 'main', '--', 'race-1.txt');
  assert.notEqual(ev.baseHeadSeen, ev.baseHeadNow, `land-raced records the head it read and the moved head: ${JSON.stringify(ev)}`);
  assert.equal(ev.baseHeadNow, winner, 'baseHeadNow is the winner\'s commit');
  assert.match(d.all, /main moved during land to [0-9a-f]+; merging/, 'drive prints the race and that it is merging');
  const tip = f.g('rev-parse', 'main');
  const landedCheck = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
  assert.equal(landedCheck.pass, true, 'checks re-ran at the merge that landed');
  assert.ok(Date.parse(landedCheck.ranAt) > Date.parse(ev.at), `the check at the landed merge ran after the race (${landedCheck.ranAt} vs ${ev.at}), not a stale pass`);
  assert.equal(existsSync(LOCK(f)), false, 'the land lock is released after landing');
});

test('5. three lost races stop one drive with the reason; the cap counts per drive, so the next drive retries and lands', T, () => {
  const f = acceptedT1();
  const s = shim(f, { mode: 'ff', limit: 99 });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.match(d.all.split('\n').filter((l) => l.startsWith('drive: stopped')).at(-1) ?? '', /lost the land race 3 times/, `the last stop line names the repeated land race: ${d.all}`);
  assert.equal(s.races(), 3, 'three land attempts, then stop');
  assert.equal(raced(f.taskDir).length, 3);
  assert.notEqual(f.status().state, 'integrated');
  assert.equal(existsSync(LOCK(f)), false, 'a stop releases the land lock');
  s.set({ mode: 'ff', limit: 4 });
  const d2 = f.nana('drive', 't1');
  assert.equal(d2.code, 0, `a new drive starts its own count of 3 (one more race, then it lands): ${d2.all}`);
  assert.equal(f.status().state, 'integrated', d2.all);
  assert.equal(raced(f.taskDir).length, 4);
});

test('6. with the base branch not checked out, a lost compare-and-swap ref update is a land race too: drive re-merges and lands', T, () => {
  const f = acceptedT1();
  f.g('checkout', '-q', '-b', 'owner-work');
  const s = shim(f, { mode: 'cas', limit: 1 });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, `a refused CAS update after the base moved must re-merge, not exit 1: ${d.all}`);
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(s.races(), 1, 'stage: the CAS race did not happen');
  assert.equal(raced(f.taskDir).length, 1);
  assert.ok(onMain(f, 'race-1.txt') && onMain(f, 'feature.txt'), 'the winner\'s commit is kept (CAS, not overwrite) and the task lands');
  assert.equal(f.g('branch', '--show-current'), 'owner-work', 'the owner\'s checkout is untouched');
});

test('7. two accepted tasks driven at the same moment both land, and main holds both', T, async () => {
  const f = fixture(['build-ok', 'review-land']);
  const s = shim(f, { mode: 'barrier' });
  const t2 = sibling(f, 't2', { modes: ['build-ok', 'review-land'] });
  f.nana('build', 't1', '--wait'); f.nana('check', 't1'); f.nana('review', 't1', '--wait');
  t2.nana('build', 't2', '--wait'); t2.nana('check', 't2'); t2.nana('review', 't2', '--wait');
  assert.equal(f.status().state, 'accepted', 'stage: t1 not accepted');
  assert.equal(t2.status().state, 'accepted', 'stage: t2 not accepted');
  assert.ok(t2.env.PATH.startsWith(s.path), 'stage: the sibling does not use the shim');
  const [a, b] = await Promise.all([driveAsync(f.env, 't1'), driveAsync(t2.env, 't2')]);
  assert.equal(a.code, 0, `t1:\n${a.all}`);
  assert.equal(b.code, 0, `t2:\n${b.all}`);
  assert.equal(f.status().state, 'integrated');
  assert.equal(t2.status().state, 'integrated');
  assert.ok(onMain(f, 'feature.txt') && onMain(f, 't2/feature.txt'), 'main holds both tasks');
  assert.equal(existsSync(LOCK(f)), false, 'no land lock is left behind');
  const ff = s.ffLog();
  assert.equal(ff.length, 2, `two fast-forwards of main, one per lander: ${JSON.stringify(ff)}`);
  assert.ok(ff.every((e) => e.lock !== null), `each fast-forward ran while a land lock was held: ${JSON.stringify(ff)}`);
  assert.deepEqual(ff.map((e) => JSON.parse(e.lock).task).sort(), ['t1', 't2'], 'each lander held the lock in its own name');
  assert.ok(ff[1].at - ff[0].at >= 3500, `the second fast-forward waited for the first lander's (barrier-held) land to finish: ${ff[1].at - ff[0].at} ms`);
  assert.equal(raced(f.taskDir).length + raced(t2.taskDir).length, 1, 'exactly one lander saw the base move and re-merged');
});

test('8. a land lock left by a dead process stops the land with its pid; it is never cleared silently', T, () => {
  const f = acceptedT1();
  const dead = spawnSync(process.execPath, ['-e', '0']).pid;
  writeFileSync(LOCK(f), JSON.stringify({ pid: dead, task: 'ghost', at: new Date().toISOString() }));
  const before = f.g('rev-parse', 'main');
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, `drive landed past a stale land lock: ${d.all}`);
  assert.ok(d.all.includes(String(dead)), `the stop names the dead pid ${dead}: ${d.all}`);
  assert.ok(d.all.includes(LOCK(f)), 'the stop names the lock file');
  assert.equal(f.g('rev-parse', 'main'), before, 'the base did not move');
  assert.equal(existsSync(LOCK(f)), true, 'the stale lock is left for a person to remove');
  assert.equal(raced(f.taskDir).length, 0);
  const st = f.nana('status', 't1').all;
  assert.ok(st.includes(LOCK(f)) && st.includes(String(dead)), `status notes the stale land lock with its pid and path: ${st}`);
  writeFileSync(LOCK(f), '{');
  const d2 = f.nana('drive', 't1');
  assert.equal(d2.code, 1, `drive landed past an unreadable land lock: ${d2.all}`);
  assert.ok(d2.all.includes(LOCK(f)), `the stop names the unreadable lock file: ${d2.all}`);
  assert.equal(f.g('rev-parse', 'main'), before, 'the base did not move');
  assert.equal(readFileSync(LOCK(f), 'utf8'), '{', 'the unreadable lock is left as it was');
  assert.equal(raced(f.taskDir).length, 0);
});

test('9. checks run with JSTACK_TASK, JSTACK_PROJECT and JSTACK_WORKTREE; the identity is not part of the reuse key', T, () => {
  const check = 'test "$JSTACK_TASK" = "$(basename "$(pwd -P)")" && test "$JSTACK_WORKTREE" = "$(pwd -P)" && test "$JSTACK_PROJECT" = "$(basename "$(dirname "$(pwd -P)")")"';
  const f = fixture(['build-ok'], { checks: [check] });
  const c1 = f.nana('check', 't1');
  assert.equal(c1.code, 0, `the check did not see JSTACK_TASK=t1, JSTACK_WORKTREE=<t1 worktree> and JSTACK_PROJECT=proj: ${c1.all}`);
  const s = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't2', ...NO_DATA, ...NO_HARM, '--check', check);
  assert.equal(s.code, 0, s.all);
  const c2 = f.nana('check', 't2');
  assert.equal(c2.code, 0, c2.all);
  const base = f.g('rev-parse', 'main');
  const r2 = JSON.parse(readFileSync(path.join(f.root, 'records', 'proj', 't2', 'checks', `${base}.json`), 'utf8'));
  assert.ok(r2.results[0].reusedFrom?.record?.includes(`${path.sep}t1${path.sep}`), `t2 at the same tree reuses t1's pass (identity kept out of envHash): ${JSON.stringify(r2.results[0])}`);
});

test('10. the Front text says drive merges a moved base before checks and review, and check scripts pick devices and ports from $JSTACK_TASK (prose)', () => {
  const skill = readFileSync(path.resolve(ROOT, 'skills/build/SKILL.md'), 'utf8');
  const i = skill.indexOf('## 3.'); const s3 = skill.slice(i, skill.indexOf('\n## ', i + 1));
  assert.match(s3, /\$JSTACK_TASK/, 'section 3 tells check scripts to use $JSTACK_TASK for a device, simulator or port');
  assert.match(s3, /\$JSTACK_PROJECT/, 'section 3 tells check scripts to key shared resources on $JSTACK_PROJECT-$JSTACK_TASK, since task ids repeat across repositories');
  assert.match(s3, /merges[^.]*base[^.]*before[^.]*checks[^.]*review/i, 'section 3 says drive merges the new base into the others before their checks and review');
  assert.match(readFileSync(path.resolve(ROOT, 'README.md'), 'utf8'), /\.land\.lock/, 'README names the land lock and how to clear a stale one');
});

test('11. a land lock held by a live process is waited on (not stolen, not stale); drive lands once it is released', T, async () => {
  const f = acceptedT1();
  const holder = spawn('sleep', ['30'], { stdio: 'ignore' });
  writeFileSync(LOCK(f), JSON.stringify({ pid: holder.pid, task: 'other', token: 'held-by-test', at: new Date().toISOString() }));
  const before = f.g('rev-parse', 'main');
  let done = false;
  const run = driveAsync(f.env, 't1').then((r) => { done = true; return r; });
  // Watch until drive exits or 8 s pass (a correct drive polls the live holder for up to 60 s).
  const end = Date.now() + 8000;
  while (!done && Date.now() < end) await sleep(100);
  try {
    assert.equal(f.g('rev-parse', 'main'), before, 'main moved while a live process held the land lock');
    assert.equal(done, false, `drive stopped instead of waiting on a live holder: ${done ? (await run).all : ''}`);
    assert.ok(existsSync(LOCK(f)) && readFileSync(LOCK(f), 'utf8').includes('held-by-test'), 'the live holder\'s lock is untouched');
  } finally {
    rmSync(LOCK(f), { force: true });
    holder.kill();
  }
  const d = await run;
  assert.equal(d.code, 0, `drive lands once the live holder releases the lock: ${d.all}`);
  assert.equal(f.status().state, 'integrated', d.all);
  assert.equal(raced(f.taskDir).length, 0, 'waiting on the lock is not a land race');
  assert.equal(existsSync(LOCK(f)), false, 'drive released its own lock');
});

test('12. the pre-review diff and the Lead diffstat start at the merge-base; after a second base move, taskBase and the review diff use the first landed head', T, async () => {
  const brief = `${DEFAULT_BRIEF}\n## Threat model\n- x\n`;
  const f = fixture(['build-ok', 'review-land'], { brief, lead: ['questions'] });
  const t2 = sibling(f, 't2', { modes: ['build-ok', 'review-land'], lead: ['park'] });
  f.nana('build', 't1', '--wait');
  t2.nana('build', 't2', '--wait');
  const built = t2.status().tip;
  const d1 = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', `stage: t1 did not land: ${d1.all}`);
  const landed = f.g('rev-parse', 'main');
  const d2 = t2.nana('drive', 't2');
  const leadRoot = path.join(t2.taskDir, 'lead');
  const pre = (existsSync(leadRoot) ? readdirSync(leadRoot) : []).filter((n) => n.endsWith('pre-review')).sort();
  assert.equal(pre.length, 1, `stage: one pre-review Lead for t2: ${pre} ${d2.all}`);
  const prompt = readFileSync(path.join(leadRoot, pre[0], 'prompt.md'), 'utf8');
  assert.ok(prompt.includes(`git diff --stat ${landed.slice(0, 12)}..`), `the Lead diffstat starts at the merge-base (the landed head), not t2's start:\n${prompt.split('\n').filter((l) => l.includes('git diff')).join('\n')}`);
  assert.doesNotMatch(prompt, /^\s*feature\.txt\s+\|/m, 't1\'s feature.txt is not in t2\'s diffstat');
  assert.ok(!prompt.includes('diff --git a/feature.txt'), 't1\'s feature.txt is not in t2\'s pre-review diff');
  assert.ok(prompt.includes('diff --git a/t2/feature.txt'), 't2\'s own change is in its pre-review diff');
  assert.equal(d2.code, 1, `stage: the parking Lead stops drive at pre-review: ${d2.all}`);
  const merged = t2.status().tip;
  assert.deepEqual(parents(f, merged), [built, landed], 'stage: drive merged the landed base before the pre-review stop');
  writeFileSync(path.join(f.repo, 'later.txt'), 'second landing\n');
  f.g('add', 'later.txt'); f.g('commit', '-q', '-m', 'second landing');
  const later = f.g('rev-parse', 'main');
  const status = await import(pathToFileURL(path.resolve(ROOT, 'lib/status.mjs')).href);
  assert.equal(status.taskBase(t2.record(), merged), landed, 'taskBase is the merge-base (first landed head), neither the start nor the current base head');
  const r = t2.nana('review', 't2', '--wait');
  const rp = runsOf(t2.taskDir, 'review').at(-1)?.prompt ?? '';
  assert.ok(rp.includes(`${landed}..${merged}`), `the review diff starts at the merge-base: ${r.all}`);
  assert.ok(!rp.includes(`${later}..`) && !rp.includes(`${t2.record().baseRev}..`), 'neither the current base head nor the start sha is the diff base');
});

test('13. a manual jstack integrate that loses the race prints that the base moved and exits 1, releasing the land lock', T, () => {
  const f = acceptedT1();
  const s = shim(f, { mode: 'ff', limit: 1 });
  const r = f.nana('integrate', 't1');
  assert.equal(s.races(), 1, 'stage: the race did not happen');
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /main moved to [0-9a-f]{7,}/, `a lost race is reported as BASE_MOVED, not as git's refusal: ${r.all}`);
  assert.equal(existsSync(LOCK(f)), false, 'the land lock is released');
  assert.ok(onMain(f, 'race-1.txt') && !onMain(f, 'feature.txt'), 'the winner is kept and the task did not land');
  assert.notEqual(f.status().state, 'integrated');
});

test('control (passes at base): a fast-forward refused by the owner\'s index.lock or untracked file stops with git\'s reason, no retry, base and files untouched, no land lock left', T, () => {
  const f = acceptedT1();
  const before = f.g('rev-parse', 'main');
  const indexLock = path.join(f.repo, '.git', 'index.lock');
  writeFileSync(indexLock, '');
  const d1 = f.nana('drive', 't1');
  assert.equal(d1.code, 1, d1.all);
  assert.match(d1.all, /refused by git/);
  assert.match(d1.all, /index\.lock/, 'git\'s own reason is shown');
  assert.equal(existsSync(indexLock), true, 'the owner\'s index.lock is not removed');
  rmSync(indexLock);
  writeFileSync(path.join(f.repo, 'feature.txt'), 'owner local file\n');
  const d2 = f.nana('drive', 't1');
  assert.equal(d2.code, 1, d2.all);
  assert.match(d2.all, /refused by git/);
  assert.equal(f.g('rev-parse', 'main'), before, 'the base did not move');
  assert.equal(readFileSync(path.join(f.repo, 'feature.txt'), 'utf8'), 'owner local file\n', 'the owner\'s file is untouched');
  assert.equal(raced(f.taskDir).length, 0, 'a refusal with the base unchanged is not a land race');
  assert.equal(existsSync(LOCK(f)), false, 'no land lock is left after a stop');
});
