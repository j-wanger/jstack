// F-3 done check: `jstack doctor lead [<task>] [--timeout-secs N]`, an explicit check the Front runs (never a
// pre-flight inside start/gate/drive) that launches the Lead exactly as drive does (same binary, same
// sign-in-relevant flags, same child environment) with a one-line prompt carrying a token, and passes only
// if the answer contains that token. It names the ANTHROPIC_* / CLAUDE_CODE_* variables the Lead child gets
// (names only, never values) and the Lead's own last lines on failure. Plus README/SKILL text for launching
// drive in a container with the Lead signed in. Run from the checkout root: node --test <this file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture, NANA, alive } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 90000 };
const TOKEN = /JSTACK-DOCTOR-[A-Za-z0-9]{8,}/;
const SECRET = 'sk-f3-secret-value-0123456789';
const URL_VALUE = 'http://127.0.0.1:9/f3-gateway';

// Fake `claude`. F3_MODE: echo (answers with the token found in stdin), login (a warning, then an
// ANSI "Not logged in" on stdout, exit 1), vague (exit 0 without the token), hang (sleeps). Every call
// appends {args, env subset, pid} to $F3_STATE/calls.jsonl.
const FAKE = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
const prompt = readFileSync(0, 'utf8');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(ANTHROPIC_|CLAUDE_CODE_|JSTACK_ROLE$|GIT_SSH_COMMAND$)/.test(k)));
appendFileSync(process.env.F3_STATE + '/calls.jsonl', JSON.stringify({ args, prompt, env, pid: process.pid, cwd: process.cwd() }) + '\\n');
const mode = process.env.F3_MODE;
if (mode === 'echo') { const m = /JSTACK-DOCTOR-[A-Za-z0-9]{8,}/.exec(prompt); console.log(m ? 'Here it is: ' + m[0] : 'no token in the prompt'); }
if (mode === 'login') { process.stdout.write('warning: something harmless\\n\\u001b[31mNot logged in · Please run /login\\u001b[0m\\n'); process.exit(1); }
if (mode === 'vague') console.log('Looks fine to me.');
if (mode === 'hang') await new Promise((r) => setTimeout(r, 10 ** 8));
`;
function setup(f, mode, extraEnv = {}) {
  const state = realpathSync(mkdtempSync(path.join(tmpdir(), 'f3-state-')));
  const fake = path.join(state, 'claude.mjs'); writeFileSync(fake, FAKE); chmodSync(fake, 0o755);
  for (const k of Object.keys(f.env)) if (/^(ANTHROPIC_|CLAUDE_CODE_)/.test(k)) delete f.env[k];
  Object.assign(f.env, { JSTACK_CLAUDE: fake, F3_STATE: state, F3_MODE: mode }, extraEnv);
  return { fake, calls: () => (existsSync(path.join(state, 'calls.jsonl')) ? readFileSync(path.join(state, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}
const flag = (args, name) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
const has = (args, name) => args.includes(name);
const tree = (dir) => readdirSync(dir, { recursive: true }).sort().map((n) => { const p = path.join(dir, n); return statSync(p).isFile() ? `${n}:${readFileSync(p, 'utf8').length}` : n; });

test('d1. a signed-in Lead: doctor passes, launching the Lead exactly as drive does (binary, sign-in flags, child env, task model)', T, () => {
  const f = fixture(['build-partial'], { extra: ['--lead', 'sonnet'] });
  const fake = setup(f, 'echo', { ANTHROPIC_BASE_URL: URL_VALUE });
  f.nana('drive', 't1'); // the builder stops PARTIAL, so drive runs one real Lead (its answer is unusable here)
  const lead = fake.calls();
  assert.equal(lead.length, 1, 'drive ran one Lead');
  const r = f.nana('doctor', 'lead', 't1');
  assert.equal(r.code, 0, `doctor passes:\n${r.all}`);
  const calls = fake.calls();
  assert.equal(calls.length, 2, 'doctor made exactly one Lead call');
  const [l, d] = [lead[0], calls[1]];
  assert.match(d.prompt, TOKEN, 'stdin carries a token');
  assert.doesNotMatch(d.args.join(' '), TOKEN, 'argv carries no token');
  for (const name of ['--setting-sources', '--model']) assert.equal(flag(d.args, name), flag(l.args, name), `${name} as drive's Lead uses it`);
  assert.equal(flag(d.args, '--setting-sources'), '', "--setting-sources ''");
  assert.equal(flag(d.args, '--model'), 'sonnet', "the task's Lead model");
  for (const name of ['--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(has(d.args, name) && has(l.args, name), `${name} as drive's Lead`);
  assert.deepEqual(d.env, l.env, "the Lead child's environment (names checked here) is drive's");
  assert.equal(d.env.JSTACK_ROLE, 'lead');
  assert.ok(r.all.includes(fake.fake), `doctor names the binary it ran:\n${r.all}`);
  assert.ok(r.all.includes('ANTHROPIC_BASE_URL') && !r.all.includes(URL_VALUE), `names, never values:\n${r.all}`);
});

test('d2. without a task: the default Lead model, exit 0', T, () => {
  const f = fixture([]);
  const fake = setup(f, 'echo');
  const r = f.nana('doctor', 'lead');
  assert.equal(r.code, 0, r.all);
  assert.equal(flag(fake.calls()[0].args, '--model'), 'opus');
  assert.equal(flag(fake.calls()[0].args, '--setting-sources'), '');
});

test('d3. not logged in: exit 1 with the Lead\'s own line (no ESC), the variable names it had, and no secret value', T, () => {
  const f = fixture([]);
  setup(f, 'login', { ANTHROPIC_AUTH_TOKEN: SECRET, ANTHROPIC_BASE_URL: URL_VALUE });
  const r = f.nana('doctor', 'lead', 't1');
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /Not logged in/, r.all);
  assert.ok(!r.all.includes('\u001b'), `no ESC: ${JSON.stringify(r.all)}`);
  for (const name of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL']) assert.ok(r.all.includes(name), `names ${name}:\n${r.all}`);
  assert.ok(!r.all.includes(SECRET) && !r.all.includes(URL_VALUE), `never prints a value:\n${r.all}`);
});

test('d4. no ANTHROPIC_ variables at all: the failure says so', T, () => {
  const f = fixture([]);
  setup(f, 'login');
  const r = f.nana('doctor', 'lead');
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /no ANTHROPIC_/i, r.all);
});

test('d5. an answer without the token is a failure, shown verbatim', T, () => {
  const f = fixture([]);
  setup(f, 'vague');
  const r = f.nana('doctor', 'lead');
  assert.equal(r.code, 1, r.all);
  assert.ok(r.all.includes('Looks fine to me.'), r.all);
});

test('d6. a Lead that never answers: doctor ends at --timeout-secs, exit 1, and stops it', T, () => {
  const f = fixture([]);
  const fake = setup(f, 'hang');
  const t0 = Date.now();
  const r = f.nana('doctor', 'lead', '--timeout-secs', '2');
  assert.ok(Date.now() - t0 < 30000, `ended near the limit (${Date.now() - t0} ms)`);
  assert.equal(r.code, 1, r.all);
  assert.match(r.all, /time/i, r.all);
  assert.equal(fake.calls().length, 1, 'doctor launched the Lead once');
  const pid = fake.calls()[0].pid;
  const end = Date.now() + 5000; while (alive(pid) && Date.now() < end) spawnSync('sleep', ['0.2']);
  assert.equal(alive(pid), false, 'the hung Lead was stopped');
});

test('d7. doctor writes nothing into the task records', T, () => {
  const f = fixture(['build-ok', 'review-land']);
  setup(f, 'echo');
  const before = tree(f.taskDir);
  assert.equal(f.nana('doctor', 'lead', 't1').code, 0);
  setup(f, 'login');
  assert.equal(f.nana('doctor', 'lead', 't1').code, 1);
  assert.deepEqual(tree(f.taskDir), before);
});

test('d8. docs: usage, README and the build skill describe doctor and the container launch with the Lead signed in', T, () => {
  const usage = spawnSync(process.execPath, [NANA, 'no-such-command'], { encoding: 'utf8' }).stderr;
  assert.match(usage, /doctor lead/, usage);
  const readme = readFileSync(path.join(process.cwd(), 'README.md'), 'utf8');
  for (const needle of ['jstack doctor lead', '--setting-sources', 'ANTHROPIC_', 'docker exec']) assert.ok(readme.includes(needle), `README mentions ${needle}`);
  assert.match(readme, /^#+ .*container/im, 'README has a container section');
  assert.ok(readFileSync(path.join(process.cwd(), 'skills', 'build', 'SKILL.md'), 'utf8').includes('jstack doctor lead'), 'SKILL.md names jstack doctor lead');
});

test('c1. negative control (passes at base): drive passes ANTHROPIC_* to the Lead child and makes no claude call when no stop needs a Lead', T, () => {
  const f = fixture(['build-partial']);
  const fake = setup(f, 'echo', { ANTHROPIC_AUTH_TOKEN: SECRET });
  f.nana('drive', 't1');
  assert.equal(fake.calls()[0].env.ANTHROPIC_AUTH_TOKEN, SECRET);
  const g = fixture(['build-ok', 'review-land']);
  const quiet = setup(g, 'echo');
  const d = g.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  assert.equal(quiet.calls().length, 0, 'no pre-flight Lead call');
});
