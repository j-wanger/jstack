// Origin: owner request 2026-12-02: "The last real task was five small related fixes to one code path, and it
// took 75 minutes ... Small batches of related fixes should be fast." Recorded: the five base-merge fixes ran
// as five tasks (~64 min of runs, ~25 full suite runs). Done check for task batch-done-checks: one task
// carries several done checks (`--done`, repeatable), each must fail at base, and the batch is built and
// reviewed once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from '../helpers.mjs';
const T = { timeout: 120000 };

const ok = (x) => x.exit === 0 && !x.timedOut;

test('a task with three done checks lands after one build and one review, every done check checked at base and tip', T, () => {
  const done = ['test -f feature.txt', 'grep -q feature feature.txt', 'test -s feature.txt'];
  for (const playbook of ['bug-fix', 'feature']) {
    const f = fixture(['build-ok', 'review-land'], { checks: ['test -f README.md'], extra: ['--playbook', playbook, ...done.flatMap((c) => ['--done', c])] });
    const rec = JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
    const d = f.nana('drive', 't1');
    assert.equal(d.code, 0, d.all);
    assert.equal(f.status().state, 'integrated', `${playbook}: ${d.all}`);
    assert.deepEqual(f.calls().map((c) => c.role), ['builder', 'reviewer'], `${playbook}: one build, one review`);
    const base = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${rec.baseRev}.json`), 'utf8'));
    for (const c of done) {
      const r = base.results.find((x) => x.command === c);
      assert.ok(r, `${playbook}: done check \`${c}\` ran at base: ${JSON.stringify(base.results.map((x) => x.command))}`);
      assert.ok(!ok(r), `${playbook}: done check \`${c}\` failed at base`);
    }
    const tip = f.g('rev-parse', 'main');
    const atTip = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
    for (const c of [...done, 'test -f README.md']) assert.ok(atTip.results.some((x) => x.command === c && ok(x)), `${playbook}: \`${c}\` passed at the landed tip`);
  }
});

test('a batch whose done check already passes at base is refused before any build, naming that check', T, () => {
  for (const [playbook, reason] of [['bug-fix', /`test -f README\.md`.*passes at base/], ['feature', /`test -f README\.md`.*already passes at base/]]) {
    const f = fixture(['build-ok', 'review-land'], { checks: ['true'], extra: ['--playbook', playbook, '--done', 'test -f feature.txt', '--done', 'test -f README.md', '--done', 'test -s feature.txt'] });
    const d = f.nana('drive', 't1');
    assert.match(d.out, reason, `${playbook}: ${d.all}`);
    assert.doesNotMatch(d.out, /`test -f feature\.txt`.*passes at base/, `${playbook}: the failing done checks are not named as passing`);
    assert.equal(f.calls().length, 0, `${playbook}: nothing built`);
    assert.equal(f.status().state, 'base-gate', playbook);
  }
});

test('a refactor batch needs every pin green at base, and names the red one', T, () => {
  const f = fixture(['build-ok', 'review-land'], { checks: ['true'], extra: ['--playbook', 'refactor', '--done', 'test -f README.md', '--done', 'test -f missing.txt'] });
  const d = f.nana('drive', 't1');
  assert.match(d.out, /`test -f missing\.txt`.*fails at base/, d.all);
  assert.equal(f.calls().length, 0);
});
