// Origin: I-2
// Done check for jstack I-2 (i-specs FINDINGS T1, T2).
// T1: the check-environment hash (lib/checks.mjs hashEnv, used by gate.json, check-record reuse and
// harm.json) excludes an exact, named set of shell, terminal and Claude Code session bookkeeping
// variables, so a Front that gated and re-gated and then drives from a cd'd shell, under nohup, from
// another terminal or from another Claude Code session in the same container reuses the gate record
// instead of re-running the flaky base suite unprotected. Every other variable of the effective check
// environment still invalidates stored evidence, and children still receive every variable.
// Drive's base-gate stop line gives the same next commands as gate's.
// T2: `jstack report` works on a superseded task, keeps its recorded evidence, and still throws
// naming a torn file; the other read-only commands keep working on superseded and H-1 lock states.
// Ported contract cases specified by the I-2 brief. Run from a jstack checkout:
//   node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repos, fake pi, fake claude).
import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const ROOT = process.cwd();
const HELPERS = pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href;
const { NANA, FAKE } = await import(HELPERS);
const NODE = process.execPath;
const T = { timeout: 180000 };
const NO_DATA = ['--no-data', 'the fixture change reads no surface it does not write'];
const NO_HARM_WHY = 'fixture tests existing behaviour, not judge sensitivity';
const NO_HARM = ['--no-harm', NO_HARM_WHY];
// Same rule as lib/status.mjs shellQuote: every generated path in a command string is quoted.
const q = (s) => (/^[A-Za-z0-9_./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

// ---------- temp dirs and subprocesses (process groups; killed and awaited before cleanup) ----------
const made = [];
const live = new Set();
after(async () => {
  for (const c of live) { try { process.kill(-c.pid, 'SIGKILL'); } catch {} }
  await Promise.all([...live].map((c) => c.done));
  // Supervisors and checks run in their own process groups; kill any left that name a fixture path.
  const ps = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout ?? '';
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && Number(m[1]) !== process.pid && made.some((d) => m[2].includes(d))) { try { process.kill(Number(m[1]), 'SIGKILL'); } catch {} }
  }
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix) => { const d = realpathSync(mkdtempSync(path.join(tmpdir(), prefix))); made.push(d); return d; };

function spawnTracked(file, args, opts, timeoutMs = 90000) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { ...opts, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const r = { out: '', err: '', get all() { return `${this.out}${this.err}`; } };
    const entry = { pid: child.pid };
    entry.done = new Promise((res) => child.on('close', res));
    live.add(entry);
    const timer = setTimeout(() => { r.killedByTimeout = true; try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, timeoutMs);
    child.stdout.on('data', (d) => { r.out += d; });
    child.stderr.on('data', (d) => { r.err += d; });
    child.on('error', (e) => { r.error = e.message; });
    child.on('close', (code, signal) => { clearTimeout(timer); live.delete(entry); Object.assign(r, { code, signal }); resolve(r); });
  });
}
const run = (args, env) => spawnTracked(NODE, [NANA, ...args], { env });
const describeRun = (r) => `exit=${r.code} signal=${r.signal ?? '-'}${r.killedByTimeout ? ' (killed: subprocess timeout)' : ''}${r.error ? ` error=${r.error}` : ''}\n${r.all}`;
async function stage(env, ...args) {
  const r = await run(args, env);
  assert.equal(r.code, 0, `stage: jstack ${args.join(' ')} failed: ${describeRun(r)}`);
  return r;
}
const readJsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// ---------- environments ----------
// The gate's environment A is built from an allowlist, so no host variable reaches jstack: the
// fixture's own JSTACK_/FAKE_/GIT_ identity variables, a fixed PATH, an isolated HOME and Git config,
// fixed locale and terminal, two project variables, and the bookkeeping values below.
// On macOS /usr/bin/git is an xcrun shim that honours DEVELOPER_DIR, so it must name a real developer
// directory; the "changed" value is another path (a symlink) to the same directory.
const REAL_DEV = (() => {
  if (process.platform !== 'darwin') return tmp('i2-dev-');
  const r = spawnSync('xcode-select', ['-p'], { encoding: 'utf8' });
  if (r.status !== 0 || !r.stdout.trim() || !existsSync(r.stdout.trim())) throw new Error('I-2 done check: macOS needs a developer directory (xcode-select -p failed); /usr/bin/git is an xcrun shim. Install the Command Line Tools.');
  return r.stdout.trim();
})();
const OTHER_DEV = (() => {
  const d = path.join(tmp('i2-beta-'), 'Xcode-beta.app', 'Contents');
  mkdirSync(d, { recursive: true });
  symlinkSync(REAL_DEV, path.join(d, 'Developer'));
  return path.join(d, 'Developer');
})();
const HOME_A = tmp('i2-home-');
// Builder/reviewer stand-in: logs its role and full environment, then runs the fixture's fake pi.
const PI_WRAP = (() => {
  const f = path.join(tmp('i2-pi-'), 'pi-wrap.mjs');
  writeFileSync(f, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync(process.env.FAKE_PI_STATE + '/env.jsonl', JSON.stringify({ role: process.env.JSTACK_ROLE, env: process.env }) + '\\n');\nawait import(${JSON.stringify(pathToFileURL(FAKE).href)});\n`);
  chmodSync(f, 0o755);
  return f;
})();


const KEEP = ['JSTACK_RECORDS', 'JSTACK_WORKTREES', 'JSTACK_CLAUDE', 'FAKE_LEAD_MODES', 'FAKE_PI_STATE', 'FAKE_PI_MODES', 'JSTACK_POLL_SECS', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
// The gate's shell: a Claude Code session's Bash tool in the container, in /workspace/app.
const BOOK_A = {
  PWD: '/workspace/app', OLDPWD: '/workspace', _: '/usr/local/bin/jstack', SHLVL: '2', TERM_SESSION_ID: 'w0t0p0:GATE-SESSION',
  CLAUDE_CODE_SESSION_ID: '11111111-gate-session', CLAUDE_PID: '4100', CLAUDE_CODE_HOST_SESSION_ID: 'local_gate-host',
  CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/claude-1000/gate.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'gate-msg-0001',
  CLAUDE_CODE_CHILD_NOTES_DIR: '/tmp/claude-1000/-workspace-app/11111111-gate-session/started', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ATTENDED: '1',
};
function envA(f) {
  const e = Object.fromEntries(KEEP.filter((k) => f.env[k] !== undefined).map((k) => [k, f.env[k]]));
  return {
    ...e, JSTACK_PI: PI_WRAP,
    PATH: `${path.dirname(NODE)}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: HOME_A, TMPDIR: tmpdir(), USER: userInfo().username, LOGNAME: userInfo().username,
    LANG: 'en_US.UTF-8', TERM: 'xterm-256color', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    DEVELOPER_DIR: REAL_DEV, APP_CONFIG: 'Debug', APP_TEST_DEVICE_ID: 'SIM-A',
    ...BOOK_A,
  };
}
const variant = (a, set = {}, unset = []) => { const e = { ...a, ...set }; for (const k of unset) delete e[k]; return e; };
// How the run-7 Front's drive shell differs from its gate shell (no computational variable changes).
const CD = { PWD: '/workspace/app/Sources', OLDPWD: '/workspace/app' };
// A one-shot `claude -p` inside the container launching `nohup jstack drive` from another directory,
// in a tmux pane over ssh: every bookkeeping variable differs, set or unset.
const RELAUNCH = {
  set: {
    PWD: '/workspace/jstack', _: '/usr/bin/nohup', SHLVL: '4',
    CLAUDE_CODE_SESSION_ID: '22222222-one-shot-claude-p', CLAUDE_PID: '5200', CLAUDE_CODE_HOST_SESSION_ID: 'local_oneshot-host',
    CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/claude-1000/oneshot.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'oneshot-msg-0002',
    CLAUDE_CODE_CHILD_NOTES_DIR: '/tmp/claude-1000/-workspace-jstack/22222222-one-shot-claude-p/started', CLAUDE_CODE_ENTRYPOINT: 'sdk-cli',
    TMUX: '/tmp/tmux-1000/default,4242,0', TMUX_PANE: '%3', SSH_CONNECTION: '10.0.0.2 52144 10.0.0.9 22', SSH_CLIENT: '10.0.0.2 52144 22', SSH_TTY: '/dev/pts/1',
  },
  unset: ['OLDPWD', 'TERM_SESSION_ID', 'CLAUDE_CODE_SESSION_ATTENDED'],
};
// /bin/sh resets these itself for every check and harm it runs, so they are not compared there.
const SH_RESETS = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);

// ---------- instruments (node scripts, JSONL logs, quoted paths) ----------
// UI-suite stand-in outside the worktree. Each run appends {n, head, env} to runs.jsonl. It fails
// when its run number is listed in <dir>/fails, when <dir>/basered exists and HEAD is <dir>/base,
// or when <dir>/tipred exists and feature.txt is committed. None of these files is named by the
// command, so none is pinned.
function suiteDir() {
  const dir = tmp('i2-suite-');
  writeFileSync(path.join(dir, 'fails'), '\n');
  writeFileSync(path.join(dir, 'suite.mjs'), `import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const d = ${JSON.stringify(dir)};
const f = (n) => d + '/' + n;
const n = (existsSync(f('count')) ? Number(readFileSync(f('count'), 'utf8')) : 0) + 1;
writeFileSync(f('count'), String(n));
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const tracked = execFileSync('git', ['ls-files', 'feature.txt'], { encoding: 'utf8' }).trim();
const red = readFileSync(f('fails'), 'utf8').split('\\n').includes(String(n))
  || (existsSync(f('basered')) && head === readFileSync(f('base'), 'utf8').trim())
  || (existsSync(f('tipred')) && tracked === 'feature.txt');
appendFileSync(f('runs.jsonl'), JSON.stringify({ n, head, red, env: process.env }) + '\\n');
console.log(red ? "Test Case '-[AppUITests testCameraTip]' failed (run " + n + ')' : "Test Suite 'All tests' passed (run " + n + ')');
process.exit(red ? 1 : 0);
`);
  const runs = () => readJsonl(path.join(dir, 'runs.jsonl'));
  return {
    dir, cmd: `${q(NODE)} ${q(path.join(dir, 'suite.mjs'))}`, runs, count: () => runs().length,
    at: (rev) => runs().filter((r) => r.head === rev).length,
    fails: (...n) => writeFileSync(path.join(dir, 'fails'), `${n.join('\n')}\n`),
    baseRed: (rev) => { writeFileSync(path.join(dir, 'base'), `${rev}\n`); writeFileSync(path.join(dir, 'basered'), ''); },
    tipRed: () => writeFileSync(path.join(dir, 'tipred'), ''),
  };
}
// Judge (done check and harm/accept cases). No argument: passes when feature.txt is in cwd. With a
// file: rejects (exit 1) when it contains BAD, hangs when it contains HANG, accepts otherwise.
// Logs {arg, head, env} to calls.jsonl.
function judgeDir() {
  const dir = tmp('i2-judge-');
  writeFileSync(path.join(dir, 'bad.txt'), 'BAD output\n');
  writeFileSync(path.join(dir, 'bad-alt.txt'), 'BAD but legitimate alternative\n');
  writeFileSync(path.join(dir, 'fine.txt'), 'plausible output\n');
  writeFileSync(path.join(dir, 'hang.txt'), 'HANG\n');
  writeFileSync(path.join(dir, 'judge.mjs'), `import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const arg = process.argv[2] ?? null;
appendFileSync(${JSON.stringify(path.join(dir, 'calls.jsonl'))}, JSON.stringify({ arg, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), env: process.env }) + '\\n');
if (arg === null) process.exit(existsSync('feature.txt') ? 0 : 1);
const text = readFileSync(arg, 'utf8');
if (text.includes('HANG')) setTimeout(() => {}, 600000);
else if (text.includes('BAD')) { console.log('judge: reject ' + arg); process.exit(1); }
else console.log('judge: accept ' + arg);
`);
  const calls = () => readJsonl(path.join(dir, 'calls.jsonl'));
  const done = `${q(NODE)} ${q(path.join(dir, 'judge.mjs'))}`;
  return { dir, done, cmd: (arg) => (arg ? `${done} ${q(path.join(dir, arg))}` : done), calls, cases: () => calls().filter((c) => c.arg !== null) };
}

const PLAN = `# Plan

| id | repository | goal line | done check | depends on | rests on |
|---|---|---|---|---|---|
| A | /repo | a | a test | none | no external data |
| B | /repo | b | b test | none | no external data |

## Outcomes

| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Do a. | launch; a | sh a | front | A |
| O2 | Do b. | launch; b | sh b | front | B |
`;
const ROW_BRIEF = '# Row A\n\n## Purpose\nAdd feature.txt.\n\n## Outcomes\n- O1: "Do a." Journey: launch.\n';

// tests/helpers.mjs fixture() is synchronous (it runs `jstack start` with spawnSync). Run it in a
// worker thread so one case's setup does not block the other cases' subprocess timers and pipes.
function fixture(modes, opts) {
  return new Promise((resolve, reject) => {
    const w = new Worker(`const { workerData, parentPort } = require('node:worker_threads');
import(workerData.helpers).then(({ fixture }) => { const f = fixture(workerData.modes, workerData.opts); parentPort.postMessage({ root: f.root, repo: f.repo, state: f.state, env: f.env, brief: f.brief }); });`,
    { eval: true, workerData: { helpers: HELPERS, modes, opts } });
    w.once('message', (f) => { made.push(f.root); resolve(f); });
    w.once('error', reject);
    w.once('exit', (code) => { if (code) reject(new Error(`fixture worker exited ${code}`)); });
  });
}
function withRecords(x) {
  const dir = (id = 't1') => path.join(x.f.root, 'records', 'proj', id);
  x.dir = dir;
  x.baseRev = JSON.parse(readFileSync(path.join(dir(), 'task.json'), 'utf8')).baseRev;
  x.events = (id = 't1') => readJsonl(path.join(dir(id), 'events.jsonl'));
  x.builds = (id = 't1') => { try { return readdirSync(path.join(dir(id), 'runs')).filter((n) => /^\d{3,}-build$/.test(n)); } catch { return []; } };
  x.statusOf = async (env, id = 't1') => JSON.parse((await stage(env, 'status', id, '--json')).out);
  x.gateJson = () => readFileSync(path.join(dir(), 'gate.json'), 'utf8');
  x.piEnv = () => readJsonl(path.join(x.f.state, 'env.jsonl'));
  return x;
}
// t1 = plan row A (playbook feature, the suite as --check). The plan directory name has a space, so
// a replacement hint must quote it. Default done check `test -f feature.txt` with --no-harm.
async function rowTask({ done = ['--done', 'test -f feature.txt'], cases = [], j = null, extra = [] } = {}) {
  const suite = suiteDir();
  const plan = path.join(tmp('i2 plan-'), 'plan.md');
  writeFileSync(plan, PLAN);
  const f = await fixture(['build-ok', 'review-land'], { checks: [suite.cmd], brief: ROW_BRIEF, extra: ['--plan', plan, '--row', 'A', '--playbook', 'feature', ...done, ...cases, ...extra] });
  return withRecords({ f, suite, plan, j, A: envA(f) });
}
// A plain (no plan row) feature task whose done check is the judge, with harm/accept cases.
async function harmTask(cases, extra = []) {
  const j = judgeDir();
  const suite = suiteDir();
  const f = await fixture(['build-ok', 'review-land'], { checks: [suite.cmd], extra: ['--playbook', 'feature', '--done', j.done, ...cases.flatMap(([flag, arg]) => [flag, j.cmd(arg)]), ...extra] });
  return withRecords({ f, suite, j, A: envA(f) });
}
async function plainTask() {
  const suite = suiteDir();
  const f = await fixture(['build-ok', 'review-land'], { checks: [suite.cmd] });
  return withRecords({ f, suite, A: envA(f) });
}
const REUSED = /^drive: base checks at [0-9a-f]{12} reused from `jstack gate`/m;

// Gate (run 1 red: a flake), re-gate (run 2 green: cleared), then the base turns red for good so any
// further base run by drive stops it. Returns the gate.json bytes after the re-gate.
async function gatedAfterFlake(x) {
  x.suite.fails(1);
  const g1 = await run(['gate', 't1'], x.A);
  assert.equal(g1.code, 1, `stage: gate 1 should stop on the flake: ${describeRun(g1)}`);
  const g2 = await run(['gate', 't1'], x.A);
  assert.equal(g2.code, 0, `stage: re-gate should pass: ${describeRun(g2)}`);
  assert.match(g2.out, /gate: pass/, 'stage: re-gate pass line');
  assert.equal((await x.statusOf(x.A)).state, 'ready-to-build', 'stage: re-gate cleared the stop');
  assert.equal(x.suite.at(x.baseRev), 2, 'stage: two base runs (gate, re-gate)');
  assert.ok(x.events().some((e) => e.kind === 'base-gate-cleared'), 'stage: base-gate-cleared recorded');
  x.suite.baseRed(x.baseRev);
  return x.gateJson();
}

// Drive must reuse the gate record and land: no third base run, no new base-gate event, gate.json
// untouched, and the suite actually ran (green) at the integrated tip, which is not the base.
async function assertReusedAndLanded(x, d, gateBytes, where) {
  assert.match(d.out, REUSED, `${where}: drive did not reuse the \`jstack gate\` record (it re-ran the base suite): ${describeRun(d)}`);
  assert.equal(x.suite.at(x.baseRev), 2, `${where}: drive ran the suite at the base again (${x.suite.at(x.baseRev)} base runs): ${describeRun(d)}`);
  assert.equal(d.code, 0, `${where}: drive did not finish: ${describeRun(d)}`);
  const s = await x.statusOf(x.A);
  assert.equal(s.state, 'integrated', `${where}: not integrated: ${s.state} ${s.next}`);
  assert.equal(x.builds().length, 1, `${where}: expected exactly one build`);
  const tip = s.integrated?.tip;
  assert.ok(tip && tip !== x.baseRev, `${where}: no integrated tip distinct from the base`);
  const atTip = x.suite.runs().filter((r) => r.head === tip);
  assert.ok(atTip.length >= 1 && atTip.every((r) => !r.red), `${where}: the suite did not run green at the integrated tip ${tip} (runs: ${JSON.stringify(x.suite.runs().map(({ n, head, red }) => ({ n, head, red })))})`);
  const ev = x.events();
  const cleared = ev.findLastIndex((e) => e.kind === 'base-gate-cleared');
  assert.equal(ev.slice(cleared + 1).filter((e) => e.kind === 'base-gate').length, 0, `${where}: a base-gate event after the clearance`);
  assert.equal(x.gateJson(), gateBytes, `${where}: drive rewrote gate.json`);
}
// Every variable of `expected` (set or deliberately absent) reached the child unchanged.
function assertDelivered(seen, expected, absent, skip, where) {
  for (const [k, v] of Object.entries(expected)) if (!skip.has(k)) assert.equal(seen[k], v, `${where}: the child did not receive ${k}=${JSON.stringify(v)} (got ${JSON.stringify(seen[k])}); bookkeeping must leave the hash, not the child environment`);
  for (const k of absent) if (!skip.has(k)) assert.equal(seen[k], undefined, `${where}: the child received ${k}, which the launch environment did not have`);
}

// Probe the shared reuse key without a drive: `jstack check` at the base reuses a passing,
// problem-free record of the identical tree only when the check-environment hash matches.
async function checkReuse(x, env, id = 't1') {
  const before = x.suite.count();
  const r = await run(['check', id], env);
  assert.equal(r.code, 0, `stage: jstack check ${id} failed: ${describeRun(r)}`);
  const rec = JSON.parse(readFileSync(path.join(x.dir(id), 'checks', `${x.baseRev}.json`), 'utf8'));
  return { ran: x.suite.count() - before, reusedFrom: rec.results[0].reusedFrom?.record ?? null, rec };
}
async function seeded(x) {
  const s = await checkReuse(x, x.A);
  assert.equal(s.ran, 1, 'stage: the seed check ran the suite');
  assert.equal(s.reusedFrom, null, 'stage: the seed check is fresh');
  assert.equal(s.rec.reusable, true, 'stage: the seed record is reusable');
  const files = readdirSync(path.join(x.dir(), 'checks')).filter((n) => n.endsWith('.record.json'));
  assert.equal(files.length, 1, 'stage: one seed record');
  return path.join(x.dir(), 'checks', files[0]);
}
// A second, unrelated task t2 in the same project and repository, at the same base tree.
async function secondTask(x) {
  await stage(x.A, 'start', '--repo', x.f.repo, '--brief', x.f.brief, '--id', 't2', ...NO_DATA, ...NO_HARM, '--check', x.suite.cmd);
}

// The envHash a 695184c jstack writes for a process environment: the full effective check
// environment minus the task identity. It calls lib/launch.mjs childEnv, which this change keeps.
function legacyEnvHash(env) {
  const script = `const { childEnv } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'lib/launch.mjs')).href)});
const { createHash } = await import('node:crypto');
const e = { ...childEnv('checks', '/w', { id: 't', project: 'p' }), CI: '1' };
const entries = Object.entries(e).filter(([k]) => !['JSTACK_TASK', 'JSTACK_PROJECT', 'JSTACK_WORKTREE'].includes(k)).sort(([a], [b]) => a.localeCompare(b));
process.stdout.write(createHash('sha256').update(JSON.stringify(entries)).digest('hex'));`;
  const r = spawnSync(NODE, ['--input-type=module', '-e', script], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, `stage: legacy hash: ${r.stderr}`);
  return r.stdout;
}
const setJson = (file, edit) => { const v = JSON.parse(readFileSync(file, 'utf8')); edit(v); writeFileSync(file, JSON.stringify(v)); };

// The backticked span carrying --plan, split as /bin/sh would split it.
function planArgs(text, plan, where) {
  const span = [...text.matchAll(/`([^`]*--plan[^`]*)`/g)].map((m) => m[1]).find((s) => /--row/.test(s));
  assert.ok(span, `${where}: no backticked \`--plan <plan> --row <row>\` replacement hint: ${text}`);
  const r = spawnSync('/bin/sh', ['-c', `set -- ${span}\nfor a do printf '%s\\0' "$a"; done`], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${where}: the shell cannot parse ${span}`);
  const args = r.stdout.split('\0').slice(0, -1);
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at('--plan'), plan, `${where}: --plan is not this task's plan as one shell word: ${JSON.stringify(args)}`);
  assert.equal(at('--row'), 'A', `${where}: --row is not A: ${JSON.stringify(args)}`);
}
const lineOf = (text, prefix) => text.split('\n').find((l) => l.startsWith(prefix));
// The next commands, written out independently of lib/status.mjs.
const RETRY = (task) => `if it was a flake, re-run the base checks once with \`jstack gate ${task}\`; if it stops again, report the stop. Otherwise `;
const PLAIN_NEXT = 'fix the brief or the check and start a new task';
const ROW_NEXT = (plan) => `fix the brief or the check and start a replacement with \`--plan ${q(plan)} --row A\` (it supersedes this unbuilt task)`;

// Drive with no gate on a task whose base gate stops; returns the stop line and the recorded reason.
async function driveStop(x) {
  const d = await run(['drive', 't1'], x.A);
  const why = x.events().filter((e) => e.kind === 'base-gate').at(-1)?.reason;
  return { d, why, line: lineOf(d.out, 'drive: stopped — ') };
}
async function gateNext(x, why, where) {
  const g = await run(['gate', 't1'], x.A);
  assert.equal(g.code, 1, `${where}: stage: gate should stop again: ${describeRun(g)}`);
  const gl = lineOf(g.out, `gate: STOP — ${why}. `);
  assert.ok(gl, `${where}: stage: gate stop line with the same reason: ${g.out}`);
  return gl.slice(`gate: STOP — ${why}. `.length);
}

describe('I-2', { concurrency: 32 }, () => {
  // ===================== T1: bookkeeping does not invalidate stored evidence =====================

  // Each bookkeeping change alone must keep t1's passing base record reusable (the suite does not run).
  async function assertAllReused(x, seed, cases) {
    for (const [name, set, unset] of cases) {
      const r = await checkReuse(x, variant(x.A, set, unset));
      assert.equal(r.reusedFrom, seed, `${name}: a passing base record of the identical tree was not reused (the suite ran ${r.ran} time(s)); the check-environment hash still covers this bookkeeping`);
      assert.equal(r.ran, 0, `${name}: the suite ran although the record was reused`);
    }
  }
  test('1a. reuse key: each shell/terminal bookkeeping change keeps a passing base record reusable', T, async () => {
    const x = await plainTask();
    const seed = await seeded(x);
    await assertAllReused(x, seed, [
      ['cd (PWD, OLDPWD)', CD, []],
      ['fresh shell (OLDPWD unset)', {}, ['OLDPWD']],
      ['nohup (_)', { _: '/usr/bin/nohup' }, []],
      ['subshell (SHLVL)', { SHLVL: '3' }, []],
      ['other terminal (TERM_SESSION_ID)', { TERM_SESSION_ID: 'w1t2p0:OTHER' }, []],
      ['no terminal (TERM_SESSION_ID unset)', {}, ['TERM_SESSION_ID']],
      ['tmux (TMUX, TMUX_PANE)', { TMUX: '/tmp/tmux-1000/default,999,1', TMUX_PANE: '%7' }, []],
      ['ssh login (SSH_CONNECTION, SSH_CLIENT, SSH_TTY)', { SSH_CONNECTION: '10.0.0.3 50000 10.0.0.9 22', SSH_CLIENT: '10.0.0.3 50000 22', SSH_TTY: '/dev/pts/4' }, []],
    ]);
  });

  test('1b. reuse key: each Claude Code session bookkeeping change, and all of them at once, keeps a passing base record reusable, also for another task', T, async () => {
    const x = await plainTask();
    const seed = await seeded(x);
    await secondTask(x);
    await assertAllReused(x, seed, [
      ['another Claude Code session (CLAUDE_CODE_SESSION_ID)', { CLAUDE_CODE_SESSION_ID: '33333333-other-session' }, []],
      ['another Claude Code process (CLAUDE_PID)', { CLAUDE_PID: '7777' }, []],
      ['another Claude host session (CLAUDE_CODE_HOST_SESSION_ID)', { CLAUDE_CODE_HOST_SESSION_ID: 'local_other-host' }, []],
      ['another session messaging channel (CLAUDE_CODE_MESSAGING_SOCKET, _TOKEN)', { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/claude-1000/other.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'other-msg-0003' }, []],
      ['another session notes dir (CLAUDE_CODE_CHILD_NOTES_DIR)', { CLAUDE_CODE_CHILD_NOTES_DIR: '/tmp/claude-1000/-workspace-app/33333333-other-session/started' }, []],
      ['one-shot claude -p (CLAUDE_CODE_ENTRYPOINT)', { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, []],
      ['unattended session (CLAUDE_CODE_SESSION_ATTENDED unset)', {}, ['CLAUDE_CODE_SESSION_ATTENDED']],
      ['all at once (nohup from a one-shot claude -p in another dir, in tmux over ssh)', RELAUNCH.set, RELAUNCH.unset],
    ]);
    const t2 = await checkReuse(x, variant(x.A, RELAUNCH.set, RELAUNCH.unset), 't2');
    assert.equal(t2.reusedFrom, seed, `another task (t2) in the same project, relaunched: t1's passing base record of the identical tree was not reused (the suite ran ${t2.ran} time(s))`);
    assert.equal(t2.ran, 0, 't2: the suite ran although the record was reused');
  });





  test('3s. T1 repro, real launch chain: gate in A, then `/bin/sh -c "cd <dir> && nohup jstack drive"` reuses the gate record', T, async () => {
    const x = await rowTask();
    const gateBytes = await gatedAfterFlake(x);
    const d = await spawnTracked('/bin/sh', ['-c', `cd ${q(x.f.root)} && nohup ${q(NODE)} ${q(NANA)} drive t1`], { env: x.A, cwd: x.f.repo });
    await assertReusedAndLanded(x, d, gateBytes, 'sh + cd + nohup drive');
  });



  // ===================== T1: drive's base-gate stop line =====================

  test('5. drive\'s base-gate stop (red base, row task) gives gate\'s next commands: re-gate and the --plan/--row replacement', T, async () => {
    const x = await rowTask();
    x.suite.baseRed(x.baseRev);
    const { d, why, line } = await driveStop(x);
    assert.equal(d.code, 1, `stage: drive should stop at the base: ${describeRun(d)}`);
    assert.match(why ?? '', /^the base is already red/, 'stage: base-gate event reason');
    assert.ok(line, `no drive stop line: ${d.out}`);
    assert.ok(line.includes('`jstack gate proj/t1`'), `the drive stop line gives no re-gate command: ${line}`);
    assert.equal(line, `drive: stopped — ${why}. ${RETRY('proj/t1')}${ROW_NEXT(x.plan)}`, 'the drive stop line is not <reason>. <re-gate advice> <row replacement>');
    planArgs(line, x.plan, 'drive stop line');
    const next = await gateNext(x, why, 'red base');
    assert.ok(line.endsWith(`. ${next}`), `drive's next commands differ from gate's.\n drive: ${line}\n gate next: ${next}`);
    assert.equal(x.builds().length, 0, 'a build started');
  });

  test('6. drive\'s base-gate stop for every other recorded reason gives gate\'s next commands (re-gate only where gate offers it)', T, async () => {
    const [accepted, hung, rejected, passes] = await Promise.all([
      harmTask([['--harm', 'fine.txt']]),
      harmTask([['--harm', 'hang.txt']], ['--check-secs', '3']),
      harmTask([['--harm', 'bad.txt'], ['--accept', 'bad-alt.txt']]),
      rowTask({ done: ['--done', 'test -f README.md'] }),
    ]);
    const cases = [
      ['harm case accepted (plain task)', accepted, /^the done check cannot fail on harm /, PLAIN_NEXT, false],
      ['harm case did not finish (plain task)', hung, /^harm\/accept cases could not run cleanly: harm case did not finish: /, `${RETRY('proj/t1')}${PLAIN_NEXT}`, true],
      ['legitimate alternative rejected (plain task)', rejected, /^the done check rejects a legitimate alternative /, PLAIN_NEXT, false],
      ['done check passes at base (row task)', passes, /^the done check `test -f README\.md` already passes at base/, ROW_NEXT(passes.plan), false],
    ];
    const stops = await Promise.all(cases.map(([, x]) => driveStop(x)));
    for (const [i, [name, x, reason, next, retry]] of cases.entries()) {
      const { d, why, line } = stops[i];
      assert.equal(d.code, 1, `${name}: stage: drive should stop at the base: ${describeRun(d)}`);
      assert.match(why ?? '', reason, `${name}: stage: base-gate event reason`);
      assert.ok(line, `${name}: no drive stop line: ${d.out}`);
      assert.equal(line, `drive: stopped — ${why}. ${next}`, `${name}: the drive stop line gives no (or the wrong) next command`);
      assert.equal(line.includes('jstack gate'), retry, `${name}: re-gate offered ${retry ? 'not ' : ''}as gate does`);
      assert.equal(x.builds().length, 0, `${name}: a build started`);
    }
    planArgs(stops[3].line, passes.plan, 'row task stop line');
    for (const [i, [name, x]] of cases.entries()) {
      const next = await gateNext(x, stops[i].why, name);
      assert.ok(stops[i].line.endsWith(`. ${next}`), `${name}: drive's next commands differ from gate's: ${stops[i].line} | ${next}`);
    }
  });

  // ===================== T2 =====================

  // t1 (row A) stops at a red base; then t1b supersedes it. `before` runs between the gate and t1b.
  async function supersededPair(x, before = async () => {}) {
    x.suite.baseRed(x.baseRev);
    const g = await run(['gate', 't1'], x.A);
    assert.equal(g.code, 1, `stage: gate should stop: ${describeRun(g)}`);
    await before();
    const brief = path.join(x.f.root, 'brief-A.md');
    writeFileSync(brief, ROW_BRIEF);
    const s = await stage(x.A, 'start', '--repo', x.f.repo, '--brief', brief, '--id', 't1b', ...NO_DATA, ...NO_HARM, '--check', x.suite.cmd,
      '--playbook', 'feature', '--done', 'test -f feature.txt', '--plan', x.plan, '--row', 'A');
    assert.match(s.out, /supersedes proj\/t1 \(never built\)/, `stage: t1b supersedes t1: ${s.all}`);
    assert.equal((await x.statusOf(x.A)).state, 'superseded', 'stage: t1 superseded');
    return x;
  }
  const harmRowTask = async () => { const j = judgeDir(); return rowTask({ done: ['--done', j.done], cases: ['--harm', j.cmd('bad.txt'), '--accept', j.cmd('fine.txt')], j }); };

  test('7. T2 repro: jstack report on a superseded task (no-harm) shows SUPERSEDED with the successor and the full report', T, async () => {
    const x = await supersededPair(await rowTask());
    const r = await run(['report', 'proj/t1'], x.A);
    assert.equal(r.code, 0, `report crashed on a superseded task: ${describeRun(r)}`);
    assert.doesNotMatch(r.all, /Cannot read properties|TypeError/, 'report printed a TypeError');
    const lines = r.out.split('\n');
    assert.equal(lines[0], 'proj/t1: SUPERSEDED — Row A', `first line: ${r.out}`);
    assert.match(r.out, /next: use proj\/t1b$/m, `report does not name the successor: ${r.out}`);
    assert.ok(lines.includes(`  records: ${x.dir()}`), `report has no records line: ${r.out}`);
    const summaryFile = path.join(x.dir(), 'SUMMARY.md');
    assert.ok(lines.includes(`  summary: ${summaryFile}`), `report has no summary line naming ${summaryFile}: ${r.out}`);
    assert.ok(lines.includes('  done checks: `test -f feature.txt`'), `report is not the full report (fallback text?): ${r.out}`);
    assert.ok(lines.includes(`  no-harm (still risky): ${NO_HARM_WHY}`), `report lost the recorded no-harm reason: ${r.out}`);
    assert.match(r.out, /budget changes \(next run only\): none$/m, `report is not the full report (fallback text?): ${r.out}`);
    assert.match(readFileSync(summaryFile, 'utf8'), /state superseded\. Next: use proj\/t1b\./, 'SUMMARY.md does not show the supersession');
    const j = await run(['report', 'proj/t1', '--json'], x.A);
    assert.equal(j.code, 0, `report --json: ${describeRun(j)}`);
    const v = JSON.parse(j.out);
    assert.equal(v.state, 'superseded');
    assert.equal(v.next, 'use proj/t1b');
    assert.equal(v.summary, summaryFile);
    assert.equal(v.noHarm, NO_HARM_WHY, 'report --json lost the no-harm reason');
    assert.deepEqual([v.harmCases, v.acceptCases, v.budgetEvents], [[], [], []], 'report --json: harm/accept cases and budget events');
    const st = await stage(x.A, 'status', 'proj/t1');
    assert.match(st.out, /^proj\/t1: SUPERSEDED\n {2}next: use proj\/t1b$/m, `status: ${st.out}`);
  });

  test('8. T2: the report of a superseded task keeps its harm/accept evidence and budget change (text and JSON)', T, async () => {
    const x = await harmRowTask();
    const REASON = 'owner 2026-12-08: allow 7 builds';
    await supersededPair(x, async () => { await stage(x.A, 'budget', 'proj/t1', '--max-builds', '7', '--reason', REASON); });
    const harm = JSON.parse(readFileSync(path.join(x.dir(), 'harm.json'), 'utf8'));
    const budget = x.events().filter((e) => e.kind === 'budget');
    assert.equal(budget.length, 1, 'stage: one budget event');
    assert.equal(harm.results?.[0]?.exit, 1, 'stage: the harm case was rejected at the gate');
    const r = await run(['report', 'proj/t1'], x.A);
    assert.equal(r.code, 0, `report crashed on a superseded task: ${describeRun(r)}`);
    const budgetLine = r.out.split('\n').find((l) => l.includes('budget changes (next run only): '));
    assert.ok(budgetLine?.includes(`"${REASON}"`) && budgetLine.includes('"maxBuilds":7'), `report lost the budget change: ${budgetLine}`);
    assert.ok(r.out.includes(`  harm: ${x.j.cmd('bad.txt')} — exit 1; ${harm.results[0].log}`), `report lost the harm result: ${r.out}`);
    assert.ok(r.out.includes(`  accept: ${x.j.cmd('fine.txt')} — exit 0; ${harm.acceptResults[0].log}`), `report lost the accept result: ${r.out}`);
    const v = JSON.parse((await stage(x.A, 'report', 'proj/t1', '--json')).out);
    assert.deepEqual(v.harmCases, [x.j.cmd('bad.txt')]);
    assert.deepEqual(v.acceptCases, [x.j.cmd('fine.txt')]);
    assert.deepEqual(v.harms, harm, 'report --json harms is not harm.json');
    assert.deepEqual(v.budgetEvents, budget.map(({ at, before, after, reason }) => ({ at, before, after, reason })), 'report --json budget events are not the recorded ones');
  });

  // ===================== Controls (pass at 695184c) =====================

  test('C1 control: drive in the gate\'s own environment reuses the gate record and lands; checks, builder and reviewer receive every launch variable', T, async () => {
    const x = await rowTask();
    const gateBytes = await gatedAfterFlake(x);
    const d = await run(['drive', 't1'], x.A);
    await assertReusedAndLanded(x, d, gateBytes, 'same-environment drive');
    for (const r of x.suite.runs()) assertDelivered(r.env, { ...x.A, CI: '1' }, [], SH_RESETS, `suite run ${r.n}`);
    for (const role of ['builder', 'reviewer']) {
      const call = x.piEnv().find((c) => c.role === role);
      assert.ok(call, `no ${role} call recorded`);
      assertDelivered(call.env, x.A, [], new Set(), role);
    }
  });



  // Each change must make t1's check run afresh (no reuse).
  async function assertNoneReused(x, cases) {
    for (const [name, set, unset] of cases) {
      const r = await checkReuse(x, variant(x.A, set, unset));
      assert.equal(r.reusedFrom, null, `${name}: stored evidence was reused across a computational environment change`);
      assert.equal(r.ran, 1, `${name}: the suite did not run`);
    }
  }
  test('C3a control: toolchain, simulator and project variables still invalidate the reuse key (added, changed or removed), also across tasks', T, async () => {
    const x = await plainTask();
    const seed = await seeded(x);
    await secondTask(x);
    const same = await checkReuse(x, x.A);
    assert.equal(same.reusedFrom, seed, 'identical environment: the record was not reused');
    await assertNoneReused(x, [
      ['PATH prefixed', { PATH: `/opt/homebrew/opt/xcbeautify/bin:${x.A.PATH}` }, []],
      ['DEVELOPER_DIR changed', { DEVELOPER_DIR: OTHER_DEV }, []],
      ['DEVELOPER_DIR unset', {}, ['DEVELOPER_DIR']],
      ['SIMCTL_CHILD_UITEST_MODE added', { SIMCTL_CHILD_UITEST_MODE: '1' }, []],
      ['SIMCTL_CHILD_OS_ACTIVITY_MODE added', { SIMCTL_CHILD_OS_ACTIVITY_MODE: 'disable' }, []],
      ['APP_TEST_DEVICE_ID changed (another simulator)', { APP_TEST_DEVICE_ID: 'SIM-B' }, []],
      ['APP_CONFIG changed', { APP_CONFIG: 'Release' }, []],
      ['APP_CONFIG unset', {}, ['APP_CONFIG']],
      ['unknown project variable added', { ZQX_FEATURE_FLAGS: 'camera-tip' }, []],
    ]);
    const t2 = await checkReuse(x, variant(x.A, { APP_TEST_DEVICE_ID: 'SIM-T2' }), 't2');
    assert.equal(t2.reusedFrom, null, 'another task on another simulator (APP_TEST_DEVICE_ID) reused t1\'s record');
    assert.equal(t2.ran, 1, 't2 on another simulator: the suite did not run');
  });

  test('C3b control: HOME, locale, terminal type and other CLAUDE_CODE_ variables still invalidate the reuse key, with or without bookkeeping changes', T, async () => {
    const x = await plainTask();
    const seed = await seeded(x);
    const same = await checkReuse(x, x.A);
    assert.equal(same.reusedFrom, seed, 'identical environment: the record was not reused');
    await assertNoneReused(x, [
      ['HOME changed', { HOME: tmp('i2-home2-') }, []],
      ['LANG changed', { LANG: 'ja_JP.UTF-8' }, []],
      ['LC_ALL added', { LC_ALL: 'C' }, []],
      ['TERM changed', { TERM: 'dumb' }, []],
      ['another CLAUDE_CODE_ variable added (CLAUDE_CODE_USE_BEDROCK)', { CLAUDE_CODE_USE_BEDROCK: '1' }, []],
      ['CLAUDE_CODE_EXECPATH added', { CLAUDE_CODE_EXECPATH: '/opt/claude/2.1.334/claude' }, []],
      ['APP_UI_TEST_PLAN added, with all bookkeeping changed', { ...RELAUNCH.set, APP_UI_TEST_PLAN: 'Smoke' }, RELAUNCH.unset],
    ]);
  });

  test('C4 control: gate, check and harm records with a missing, foreign or 695184c-format envHash are not reused by a drive from another shell, and do not crash it', T, async () => {
    const modes = ['missing', 'foreign', 'legacy'];
    const xs = await Promise.all(modes.map(() => harmTask([['--harm', 'bad.txt']])));
    await Promise.all(xs.map(async (x, i) => {
      await stage(x.A, 'gate', 't1');
      x.suite.baseRed(x.baseRev);
      const value = { missing: undefined, foreign: 'f'.repeat(64), legacy: legacyEnvHash(x.A) }[modes[i]];
      const put = (v) => { if (value === undefined) delete v.envHash; else v.envHash = value; };
      setJson(path.join(x.dir(), 'gate.json'), (g) => { put(g); put(g.harms); });
      setJson(path.join(x.dir(), 'harm.json'), put);
      for (const f of readdirSync(path.join(x.dir(), 'checks')).filter((n) => n.endsWith('.record.json'))) setJson(path.join(x.dir(), 'checks', f), put);
      x.d = await run(['drive', 't1'], modes[i] === 'legacy' ? variant(x.A, CD) : x.A);
    }));
    for (const [i, x] of xs.entries()) {
      const mode = modes[i];
      assert.doesNotMatch(x.d.out, REUSED, `${mode}: drive reused a gate record whose envHash is ${mode}`);
      assert.doesNotMatch(x.d.all, /TypeError|Cannot read properties/, `${mode}: drive crashed: ${x.d.all}`);
      assert.equal(x.suite.at(x.baseRev), 2, `${mode}: drive did not re-run the base suite`);
      assert.equal(x.j.cases().length, 2, `${mode}: drive did not re-run the harm case`);
      assert.equal(x.d.code, 1, `${mode}: drive should stop on the red base: ${describeRun(x.d)}`);
      assert.match(x.d.out, /^drive: stopped — the base is already red/m, `${mode}: drive stop reason`);
    }
  });





  test('C7 control: harm evidence goes stale on a computational change, a missing or a foreign envHash, and is refreshed with the new hash', T, async () => {
    const x = await harmTask([['--harm', 'bad.txt']]);
    await stage(x.A, 'gate', 't1');
    const gateCall = x.j.cases()[0];
    assertDelivered(gateCall.env, { ...x.A, CI: '1' }, [], SH_RESETS, 'harm case');
    const d = await run(['drive', 't1', '--no-land'], x.A);
    assert.equal(d.code, 0, `stage: drive --no-land: ${describeRun(d)}`);
    assert.equal((await x.statusOf(x.A)).state, 'accepted', 'stage: accepted in A');
    assert.equal(x.j.cases().length, 1, 'stage: one harm run');
    const STALE = 'harm evidence missing or stale for the current base and pins';
    const P = variant(x.A, { PATH: `/opt/xcode-tools/bin:${x.A.PATH}` });
    for (const [name, env] of [['PATH', P], ['DEVELOPER_DIR', variant(x.A, { DEVELOPER_DIR: OTHER_DEV })], ['APP_CONFIG', variant(x.A, { APP_CONFIG: 'Release' })]]) {
      const s = await x.statusOf(env);
      assert.notEqual(s.state, 'accepted', `${name} changed: harm evidence from another environment still accepts the task`);
      assert.ok(s.acceptance?.problems?.includes(STALE), `${name} changed: no stale-harm problem: ${JSON.stringify(s.acceptance?.problems)}`);
    }
    const harmFile = path.join(x.dir(), 'harm.json');
    const original = readFileSync(harmFile, 'utf8');
    for (const [name, edit] of [['missing', (h) => { delete h.envHash; }], ['foreign', (h) => { h.envHash = 'e'.repeat(64); }]]) {
      setJson(harmFile, edit);
      const s = await x.statusOf(x.A);
      assert.ok(s.acceptance?.problems?.includes(STALE), `${name} harm envHash: no stale-harm problem: ${JSON.stringify(s.acceptance?.problems)}`);
      writeFileSync(harmFile, original);
    }
    const r = await run(['drive', 't1', '--no-land'], P);
    assert.equal(r.code, 0, `drive --no-land under the changed PATH: ${describeRun(r)}`);
    assert.equal(x.j.cases().length, 2, 'drive did not refresh the stale harm evidence');
    assert.notEqual(JSON.parse(readFileSync(harmFile, 'utf8')).envHash, JSON.parse(original).envHash, 'refreshed harm.json kept the old envHash');
    assert.equal((await x.statusOf(P)).state, 'accepted', 'not accepted under the refreshed evidence');
    assert.ok((await x.statusOf(x.A)).acceptance?.problems?.includes(STALE), 'refreshed evidence also matches the old environment');
  });



  test('C9 control: a "could not run cleanly" base stop keeps its own next step (drive again), with no replacement or re-gate appended', T, async () => {
    const x = await rowTask({ extra: ['--check', 'touch dirt.txt'] });
    const d = await run(['drive', 't1'], x.A);
    assert.equal(d.code, 1, `stage: drive should stop: ${describeRun(d)}`);
    const line = lineOf(d.out, 'drive: stopped — ');
    assert.ok(line, `no drive stop line: ${d.out}`);
    assert.match(line, /^drive: stopped — base checks could not run cleanly: .*; drive again to re-run them$/, `the stop line changed: ${line}`);
    assert.equal(x.builds().length, 0, 'a build started');
  });


});
