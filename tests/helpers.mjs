import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';


export const NANA =fileURLToPath(new URL('../bin/jstack.mjs', import.meta.url));
export const FAKE = fileURLToPath(new URL('./fake-pi.mjs', import.meta.url));
export const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));
chmodSync(FAKE, 0o755);
chmodSync(FAKE_CLAUDE, 0o755);

export const DEFAULT_BRIEF = '# Add feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists and has no BUG.\n';

export function fixture(modes, { checks = ['test -f feature.txt'], extra = [], lead = [], brief: briefText = DEFAULT_BRIEF } = {}) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'nana-test-')));
  const repo = path.join(root, 'proj');
  const state = path.join(root, 'fake');
  mkdirSync(repo); mkdirSync(state);
  const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.invalid'); g('config', 'user.name', 'nana test');
  writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  writeFileSync(path.join(repo, 'AGENTS.md'), 'Project rule: keep it small.\n');
  g('add', '.'); g('commit', '-q', '-m', 'init');
  const brief = path.join(root, 'brief.md');
  writeFileSync(brief, briefText);
  const env = {
    ...process.env, JSTACK_RECORDS: path.join(root, 'records'), JSTACK_WORKTREES: path.join(root, 'worktrees'),
    JSTACK_PI: FAKE, JSTACK_CLAUDE: FAKE_CLAUDE, FAKE_LEAD_MODES: lead.join(','), FAKE_PI_STATE: state, FAKE_PI_MODES: modes.join(','), JSTACK_POLL_SECS: '0.05',
    GIT_AUTHOR_NAME: 'nana test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'nana test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  const nana = (...a) => {
    const r = spawnSync(process.execPath, [NANA, ...a], { env, encoding: 'utf8', timeout: 120000 });
    return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
  };
  const trace = extra.includes('--trace') || extra.includes('--no-data') ? [] : ['--no-data', 'the fixture change reads no surface it does not write'];
  const cases = extra.includes('--min-cases') || extra.includes('--no-min-cases') ? [] : ['--no-min-cases', 'fixture tests existing behaviour, not case coverage'];
  const start = nana('start', ...cases, ...(extra.includes('--playbook') ? [] : ['--playbook', 'none']), '--repo', repo, '--brief', brief, '--id', 't1', ...trace, ...(extra.includes('--harm') || extra.includes('--no-harm') ? [] : ['--no-harm', 'fixture tests existing behaviour, not judge sensitivity']), ...checks.flatMap((c) => ['--check', c]), ...extra);
  if (start.code !== 0) throw new Error(`start failed: ${start.all}`);
  const taskDir = path.join(root, 'records', 'proj', 't1');
  const worktree = path.join(root, 'worktrees', 'proj', 't1');
  const status = () => JSON.parse(nana('status', 't1', '--json').out);
  const calls = () => (existsSync(path.join(state, 'calls.jsonl')) ? readFileSync(path.join(state, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const leadCalls = () => (existsSync(path.join(state, 'lead-calls.jsonl')) ? readFileSync(path.join(state, 'lead-calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  const wg = (...a) => execFileSync('git', a, { cwd: worktree, encoding: 'utf8', env }).trim();
  return { root, repo, state, env, nana, start, taskDir, worktree, status, calls, leadCalls, g, wg, brief };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(200); }
  throw new Error('condition not met in time');
}
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
