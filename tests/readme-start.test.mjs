import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
const fakePi = fileURLToPath(new URL('./fake-pi.mjs', import.meta.url));
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;

// Origin: R brief, Tests: run each README Use start line with temporary inputs and fake pi.
test('README Use start examples create tasks with the current CLI', () => {
  const readme = readFileSync(path.join(project, 'README.md'), 'utf8');
  const use = readme.match(/^## Use\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1];
  assert.ok(use, 'README has a Use section');
  const block = use.match(/^```[^\n]*\n([\s\S]*?)^```/m)?.[1];
  assert.ok(block, 'Use has a fenced command block');
  const starts = block.split('\n').filter((line) => /^\s*node bin\/jstack\.mjs start(?:\s|$)/.test(line));
  assert.ok(starts.length > 0, 'Use includes a start command');

  for (const [index, line] of starts.entries()) {
    const root = mkdtempSync(path.join(tmpdir(), 'jstack-readme-'));
    try {
      const repo = path.join(root, 'example-repo');
      const brief = path.join(root, 'brief.md');
      const records = path.join(root, 'records');
      const state = path.join(root, 'fake');
      mkdirSync(repo);
      mkdirSync(state);
      const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'README test');
      git('config', 'user.email', 'readme@example.invalid');
      writeFileSync(path.join(repo, 'README.md'), 'Example repository\n');
      git('add', '.');
      git('commit', '-q', '-m', 'Initial fixture');
      writeFileSync(brief, '# Example feature\n\n## Purpose\nAdd a greeting.\n\n## Acceptance\n- A greeting exists.\n');
      chmodSync(fakePi, 0o755);
      const values = { repo, 'brief.md': brief, why: 'This example needs no additional coverage or data/harm analysis', cmd: 'test -f README.md', suite: 'git diff --exit-code' };
      // Quoted placeholders already occupy one shell argument; quote bare paths too.
      const command = line.replace(/"<([^>]+)>"|<([^>]+)>/g, (_, quoted, bare) => {
        const key = quoted ?? bare;
        assert.ok(Object.hasOwn(values, key), `unknown README placeholder: ${key}`);
        return quote(values[key]);
      }).replace(/^\s*node\b/, quote(process.execPath));
      const result = spawnSync('/bin/sh', ['-c', command], {
        cwd: project,
        env: { ...process.env, JSTACK_RECORDS: records, JSTACK_WORKTREES: path.join(root, 'worktrees'), JSTACK_PI: fakePi, FAKE_PI_STATE: state, FAKE_PI_MODES: '' },
        encoding: 'utf8', timeout: 30000,
      });
      assert.equal(result.status, 0, `Use start line ${index + 1}: ${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
      const tasks = readdirSync(records, { recursive: true }).filter((file) => path.basename(file) === 'task.json');
      assert.equal(tasks.length, 1, 'start creates one task record');
      const task = JSON.parse(readFileSync(path.join(records, tasks[0]), 'utf8'));
      assert.ok(existsSync(path.join(root, 'worktrees')), 'start creates temporary worktrees');
      assert.ok(task.id, 'created task has an id');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
