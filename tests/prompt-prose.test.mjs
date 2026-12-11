// Origin: S-0 (DESIGN.md section 3: agent-facing prose lives in prompts/; the safety block reaches every role once;
// the comment-stripped eval install behaves as the checkout)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BRIEF, FAKE, FAKE_CLAUDE } from './helpers.mjs';
import { SLOT } from '../lib/launch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RUN = /[A-Za-z][A-Za-z'’-]*(?:[,;:]?[ \t]+[A-Za-z][A-Za-z'’-]*){4,}/g;
const squash = (s) => s.replace(/\s+/g, ' ');
const unhex = (s) => s.replace(/\b[0-9a-f]{7,64}\b/g, '#');
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };

test('a stripped install with prompts reduced to slots and playbooks to headings hands agents no prose but the safety block (once per role), and still drives a task to acceptance', () => {
  const tmp = realpathSync(mkdtempSync(path.join(tmpdir(), 'prose-')));
  try {
    const install = path.join(tmp, 'install');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'eval-install.mjs'), install]);
    for (const f of readdirSync(path.join(install, 'prompts')).filter((f) => f !== 'safety.md')) {
      const p = path.join(install, 'prompts', f);
      writeFileSync(p, [...read(p).matchAll(SLOT)].map((m) => m[0]).join('\n'));
    }
    // Playbooks keep their headings (code parses them) with a one-word body each.
    for (const f of readdirSync(path.join(install, 'playbooks')).filter((f) => f.endsWith('.md'))) {
      const p = path.join(install, 'playbooks', f);
      writeFileSync(p, read(p).split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => `${l}\n\nx\n`).join('\n'));
    }
    const safety = read(path.join(install, 'prompts', 'safety.md')).trim();
    const repo = path.join(tmp, 'proj'), state = path.join(tmp, 'fake');
    mkdirSync(repo); mkdirSync(state);
    const g = (...a) => execFileSync('git', a, { cwd: repo });
    g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@example.invalid'); g('config', 'user.name', 't');
    writeFileSync(path.join(repo, 'AGENTS.md'), 'Project rule: keep it small.\n'); g('add', '.'); g('commit', '-q', '-m', 'init');
    writeFileSync(path.join(tmp, 'brief.md'), DEFAULT_BRIEF);
    const env = { ...process.env, JSTACK_RECORDS: path.join(tmp, 'records'), JSTACK_WORKTREES: path.join(tmp, 'worktrees'), JSTACK_PI: FAKE, JSTACK_CLAUDE: FAKE_CLAUDE, FAKE_PI_STATE: state, FAKE_PI_MODES: 'build-bug,review-sendback,build-fix,review-land,review-land', FAKE_LEAD_MODES: 'build', JSTACK_POLL_SECS: '0.05' };
    delete env.NODE_TEST_CONTEXT;
    const outputs = [];
    const jstack = (...a) => { const r = spawnSync(process.execPath, [path.join(install, 'bin', 'jstack.mjs'), ...a], { env, encoding: 'utf8' }); outputs.push(r.stdout, r.stderr); return r; };
    assert.equal(jstack('start', '--repo', repo, '--brief', path.join(tmp, 'brief.md'), '--id', 't1', '--no-data', 'x', '--no-harm', 'x', '--check', 'test -f feature.txt', '--playbook', 'feature', '--no-min-cases', 'existing prose fixture').status, 0);
    const drive = jstack('drive', 't1', '--no-land');
    assert.equal(drive.status, 0, drive.stdout + drive.stderr);
    assert.equal(jstack('agent', '--model', 'fake/m', '--mode', 'read', '--prompt', 'List the files.').status, 0);
    const calls = read(path.join(state, 'calls.jsonl')).trim().split('\n').map((l) => JSON.parse(l));
    const leads = read(path.join(state, 'lead-calls.jsonl')).trim().split('\n').map((l) => JSON.parse(l));
    const brief = path.join(tmp, 'records', 'proj', 't1', 'brief.md');
    const inputs = [
      ...calls.map((c) => ({ role: c.role, text: [...c.args.flatMap((a, i) => c.args[i - 1] === '--append-system-prompt' && a !== brief ? [read(a)] : []), c.args[c.args.indexOf('-p') + 1]].join('\n') })),
      ...leads.map((c) => ({ role: 'lead', text: `${read(c.args[c.args.indexOf('--append-system-prompt-file') + 1])}\n${c.prompt}` })),
    ];
    const data = squash(unhex([DEFAULT_BRIEF, 'Project rule: keep it small.', safety, read(FAKE), read(FAKE_CLAUDE), ...outputs].join('\n').replace(/\\n/g, '\n')));
    const prose = [...new Set(inputs.flatMap(({ role, text }) => [...unhex(text.replace(/\\n/g, '\n')).matchAll(RUN)].map((m) => m[0]).filter((r) => !data.includes(squash(r))).map((r) => `${role}: ${r}`)))];
    assert.deepEqual(prose, [], 'agent-facing prose outside prompts/');
    assert.deepEqual(inputs.map(({ role, text }) => `${role}: ${text.split(safety).length - 1}`), inputs.map(({ role }) => `${role}: 1`), 'the safety block, once per role input');
    assert.deepEqual([calls.length, leads.length], [5, 1]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
