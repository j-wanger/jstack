import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';
import { builderSections, leadText } from '../lib/playbooks.mjs';

const T = { timeout: 90000 };

test('the Lead gets read access to done-check files outside the worktree, and their text inline', T, () => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'jstack-checks-')));
  const doneDir = path.join(outside, 'done'); const suiteDir = path.join(outside, 'suite');
  mkdirSync(doneDir); mkdirSync(suiteDir);
  writeFileSync(path.join(doneDir, 'check_feature.sh'), '# oracle: counts feature lines in feature.txt\ntest -f feature.txt\n');
  writeFileSync(path.join(suiteDir, 'suite.sh'), '# suite marker\ntrue\n');
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-land'], {
    lead: ['build'],
    checks: [`sh ${path.join(doneDir, 'check_feature.sh')} README.md`, `sh '${path.join(suiteDir, 'suite.sh')}'`],
  });
  f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated');
  const [call] = f.leadCalls();
  const dirs = call.args.flatMap((a, i) => (call.args[i - 1] === '--add-dir' ? [a] : []));
  assert.deepEqual(dirs, [doneDir], 'one directory per outside done-check file; none for suite checks or worktree files');
  assert.match(call.prompt, /oracle: counts feature lines in feature\.txt/, 'the file text is in the prompt as a fallback');
  assert.ok(call.prompt.includes(path.join(doneDir, 'check_feature.sh')));
  assert.doesNotMatch(call.prompt, /suite marker/);
  assert.equal(call.cwd, f.worktree);
});

test('a path inside an option or a pytest node id counts; an absolute path inside the worktree does not', T, () => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'jstack-checks-')));
  const nodeDir = path.join(outside, 'node'); const optDir = path.join(outside, 'opt');
  mkdirSync(nodeDir); mkdirSync(optDir);
  writeFileSync(path.join(nodeDir, 'check_p.py'), '# node-id oracle\n');
  writeFileSync(path.join(optDir, 'spec.json'), '{"oracle": "option form"}\n');
  const done = `true ${path.join(nodeDir, 'check_p.py')}::test_a --spec=${path.join(optDir, 'spec.json')}`;
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-land'], { lead: ['build'], checks: [done] });
  // The worktree path is known only after start: add a done check naming a file inside it.
  const taskFile = path.join(f.taskDir, 'task.json');
  const rec = JSON.parse(readFileSync(taskFile, 'utf8'));
  const inside = `test -f ${path.join(f.worktree, 'README.md')}`;
  rec.checks.push(inside); rec.doneChecks = [done, inside];
  writeFileSync(taskFile, JSON.stringify(rec, null, 2));
  f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated');
  const [call] = f.leadCalls();
  const dirs = call.args.flatMap((a, i) => (call.args[i - 1] === '--add-dir' ? [a] : []));
  assert.deepEqual(dirs, [nodeDir, optDir], 'no --add-dir for the worktree file');
  assert.match(call.prompt, /node-id oracle/);
  assert.match(call.prompt, /option form/);
});

test('a feature Lead gets the remaining playbook verbatim, without the configured Front span', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-land'], { lead: ['build'], extra: ['--playbook', 'feature'] });
  f.nana('drive', 't1');
  const [call] = f.leadCalls();
  const text = readFileSync(new URL('../playbooks/feature.md', import.meta.url), 'utf8');
  const start = text.indexOf('## Front steps');
  const end = text.indexOf('## Builder steps', start);
  const expected = (text.slice(0, start) + text.slice(end)).trim();
  assert.ok(expected.length > 0);
  assert.equal(leadText({ name: 'feature', text }), expected);
  assert.ok(call.prompt.includes(expected), 'all remaining sections reach the Lead verbatim');
  assert.doesNotMatch(call.prompt, /## Front steps/);
  const synthetic = '# fixture\n\n## Front steps\nfront-only marker\n\n## Builder steps\nbuilder marker\n\n## Check changes\ncheck marker\n';
  assert.equal(leadText({ name: 'feature', text: synthetic }), '# fixture\n\n## Builder steps\nbuilder marker\n\n## Check changes\ncheck marker');
});

test('a bug-fix Lead sees its Check changes rule word for word', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-land'], { lead: ['build'], extra: ['--playbook', 'bug-fix'] });
  f.nana('drive', 't1');
  const [call] = f.leadCalls();
  const rule = readFileSync(new URL('../playbooks/bug-fix.md', import.meta.url), 'utf8').match(/^## Check changes\n[\s\S]*?(?=^## |(?![\s\S]))/m)[0].trim();
  assert.ok(call.prompt.includes(rule), 'the whole section reaches the Lead verbatim');
});

test('configured non-empty builder sections reach the preamble in order; empty sections are skipped', T, () => {
  for (const checkText of ['', 'synthetic check marker']) {
    const f = fixture(['build-ok'], { extra: ['--playbook', 'feature'] });
    const file = path.join(f.taskDir, 'task.json');
    const record = JSON.parse(readFileSync(file, 'utf8'));
    record.playbook.text = `# fixture\n\n## Front steps\nfront-only marker\n\n## Builder steps\nsynthetic builder marker\n\n## Check changes\n${checkText}\n\n## Unconfigured\nunconfigured marker\n`;
    assert.deepEqual(builderSections(record.playbook), [
      { name: 'Builder steps', text: 'synthetic builder marker' },
      { name: 'Check changes', text: checkText },
    ]);
    writeFileSync(file, JSON.stringify(record));
    const result = f.nana('build', 't1', '--wait');
    assert.equal(result.code, 0, result.all);
    const preamble = readFileSync(path.join(f.taskDir, 'runs', '001-build', 'builder-preamble.md'), 'utf8');
    assert.ok(preamble.includes('synthetic builder marker'));
    assert.doesNotMatch(preamble, /front-only marker|unconfigured marker/);
    if (checkText) {
      assert.ok(preamble.includes(`## Check changes\n\n${checkText}`));
      assert.ok(preamble.indexOf('synthetic builder marker') < preamble.indexOf(checkText));
    } else {
      assert.ok(!preamble.includes('## Check changes'));
    }
  }
});
