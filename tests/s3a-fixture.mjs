// Origin: S-3a; trimmed fixture for the rewritten G-2, H-2 and I-1 contracts.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture, NANA, FAKE_CLAUDE } from './helpers.mjs';

export const T = { timeout: 240000 };
export const FIXED = "this failure may be pre-existing at base; if it is not this task's, stop with BLOCKED and the tail";
export const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const runsOf = (f, kind) => (existsSync(path.join(f.taskDir, 'runs')) ? readdirSync(path.join(f.taskDir, 'runs')).filter((n) => n.endsWith(kind)).sort() : []);
export const leadDirs = (f) => (existsSync(path.join(f.taskDir, 'lead')) ? readdirSync(path.join(f.taskDir, 'lead')).filter((n) => /^\d{3,}-/.test(n)).sort() : []);
export const leadRun = (f, name) => json(path.join(f.taskDir, 'lead', name, 'run.json'));
export const leadPrompt = (f, name) => readFileSync(path.join(f.taskDir, 'lead', name, 'prompt.md'), 'utf8');
export const instruction = (f, name) => readFileSync(path.join(f.taskDir, 'runs', name, 'instruction.md'), 'utf8');
export const endTip = (f, name) => json(path.join(f.taskDir, 'runs', name, 'end.json')).endTip;
export const events = (f) => readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
export function run(f, ...args) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [NANA, ...args], { env: f.env, detached: true });
    let out = '', err = '';
    p.stdout.on('data', (c) => { out += c; }); p.stderr.on('data', (c) => { err += c; });
    p.once('error', reject);
    p.once('close', (code, signal) => resolve({ code, signal, out, err, all: out + err }));
  });
}
export const status = async (f) => JSON.parse((await run(f, 'status', 't1', '--json')).out);
export const snapshot = (f, s) => ({ leads: leadDirs(f), builds: runsOf(f, 'build'), suite: s.log().length, checks: events(f).filter((e) => e.kind === 'checks').length });

export function setup(cfg, modes, { lead = [], done = 'test -f feature.txt', late = false } = {}) {
  // The suite lives outside the worktree; its own log is the source of record for executions.
  // fixture creates a private root before any checks run. Substitute its private suite path afterwards
  // by starting with a shell command whose script is supplied through a stable environment variable.
  const f = fixture(modes, { checks: ['node "$S3A_SUITE"'], extra: ['--done', done], lead });
  const file = path.join(f.root, 'suite.mjs'), log = path.join(f.root, 'suite-log.jsonl');
  f.env.S3A_SUITE = file;
  writeFileSync(file, `import {appendFileSync,existsSync,readFileSync} from 'node:fs';
const cfg=${JSON.stringify(cfg)};
const feature=existsSync('feature.txt') ? readFileSync('feature.txt','utf8') : null;
const fail=cfg.kind !== 'pass' && feature !== null && !feature.includes('fixed');
appendFileSync(${JSON.stringify(log)},JSON.stringify({cwd:process.cwd(),fail})+'\\n');
if(fail){
  console.log("Test Case '-[AppUITests testB_Checkout]' failed");
  console.log('Snapshot accessibility hierarchy '.repeat(400));
  console.log("Test case 'AppTests.testZ_Relaunch()' failed on 'iPhone 16 Pro'");
  console.log('** TEST FAILED **');
}
process.exitCode=fail ? 65 : 0;
`);
  const s = { command: 'node "$S3A_SUITE"', log: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [] };
  const wrap = path.join(f.root, 'lead-wrap.mjs');
  writeFileSync(wrap, `#!${process.execPath}
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const cf=${JSON.stringify(path.join(f.state, 'lead-counter'))};
const n=existsSync(cf)?Number(readFileSync(cf,'utf8')):0;
const modes=${JSON.stringify(lead)};
const mode=modes[n] ?? modes.at(-1) ?? 'park';
if(${late} && n===0) {
  const a=spawnSync(process.execPath,[${JSON.stringify(NANA)},'answer','t1','OWNER-LATE-ANSWER'],{env:process.env,encoding:'utf8'});
  if(a.status!==0)throw new Error(a.stderr);
}
if(mode==='kill') {writeFileSync(cf,String(n+1)); process.kill(Number(process.env.S3A_DRIVE_PID),'SIGKILL');process.exit(0);}
if(mode==='stop') {writeFileSync(cf,String(n+1));console.log('STOP: owner decision needed.\\nDECISION: STOP');process.exit(0);}
const r=spawnSync(process.execPath,[${JSON.stringify(FAKE_CLAUDE)},...process.argv.slice(2)],{stdio:'inherit'});process.exitCode=r.status ?? 1;
`);
  chmodSync(wrap, 0o755); f.env.JSTACK_CLAUDE = wrap;
  return { f, s, record: json(path.join(f.taskDir, 'task.json')) };
}

export function killedDrive(f) {
  return new Promise((resolve, reject) => {
    const launcher = path.join(f.root, 'drive-launcher.mjs');
    writeFileSync(launcher, `process.env.S3A_DRIVE_PID=String(process.pid);await import(${JSON.stringify(new URL('../bin/jstack.mjs', import.meta.url).href)});`);
    const p = spawn(process.execPath, [launcher, 'drive', 't1'], { env: f.env, detached: true });
    let all = ''; p.stdout.on('data', (c) => { all += c; }); p.stderr.on('data', (c) => { all += c; });
    p.once('error', reject); p.once('close', (code, signal) => resolve({ code, signal, all }));
  });
}
