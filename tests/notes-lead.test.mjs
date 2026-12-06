// Done check for jstack B2-1: a note recorded with `jstack note` reaches the next Lead.
// Origin: B2-1
// Run from a jstack checkout: node --test <this file>. Uses that checkout's own test fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };
const count = (hay, needle) => hay.split(needle).length - 1;

test('decision and observation notes reach every Lead prompt once, with kind and source, kept apart', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-sendback', 'build-fix', 'review-land'], { lead: ['build', 'build'] });
  const DEC = 'B21-DECISION-TEXT owner approves amending the done check wording';
  const OBS = 'B21-OBSERVATION-TEXT the Mac job service was slow at 18:00';
  assert.equal(f.nana('note', 't1', '--kind', 'decision', '--source', 'owner 2026-12-06', DEC).code, 0);
  assert.equal(f.nana('note', 't1', '--kind', 'observation', '--source', 'seat 2026-12-06', OBS).code, 0);
  f.nana('drive', 't1');
  const calls = f.leadCalls();
  assert.ok(calls.length >= 2, `expected at least 2 Lead stops (a repeat stop), got ${calls.length}`);
  for (const [i, c] of calls.entries()) {
    const p = c.args[1];
    assert.equal(count(p, DEC), 1, `Lead ${i + 1}: the decision note appears exactly once`);
    assert.equal(count(p, OBS), 1, `Lead ${i + 1}: the observation note appears exactly once`);
    const decLine = p.split('\n').find((l) => l.includes(DEC));
    const obsLine = p.split('\n').find((l) => l.includes(OBS));
    assert.match(decLine, /owner 2026-12-06/, 'decision keeps its source');
    assert.match(obsLine, /seat 2026-12-06/, 'observation keeps its source');
    const before = (needle) => p.slice(0, p.indexOf(needle));
    const lastHeading = (s) => (s.match(/^#{1,6} .*$/gm) ?? []).pop() ?? '';
    assert.notEqual(lastHeading(before(DEC)), lastHeading(before(OBS)), 'decisions and observations sit under different headings');
    assert.match(lastHeading(before(DEC)) + decLine, /decision|approv/i, 'the decision is labelled as a decision');
    assert.match(lastHeading(before(OBS)) + obsLine, /observation/i, 'the observation is labelled as an observation');
  }
});

test('the help text says which note kinds reach the Lead', T, () => {
  const r = spawnSync(process.execPath, [path.join(process.cwd(), 'bin', 'jstack.mjs'), 'help'], { encoding: 'utf8' });
  const text = `${r.stdout}${r.stderr}`;
  const i = text.indexOf('note <task>');
  assert.ok(i >= 0, 'help lists the note command');
  assert.match(text.slice(i, i + 600), /Lead/, 'the note entry says which kinds reach the Lead');
});

test('a decision note recorded after a standing PARK reaches a fresh Lead instead of the PARK being reused', T, () => {
  const f = fixture(['build-bug', 'review-sendback', 'build-fix', 'review-land'], { lead: ['park', 'build'] });
  f.nana('drive', 't1');
  assert.equal(f.leadCalls().length, 1, 'first drive stops on the Lead PARK');
  const DEC = 'B21-PARK-ANSWER owner: no, keep the change inside the worktree';
  assert.equal(f.nana('note', 't1', '--kind', 'decision', '--source', 'owner 2026-12-06', DEC).code, 0);
  f.nana('drive', 't1');
  const calls = f.leadCalls();
  assert.equal(calls.length, 2, 'the note gets a fresh Lead at the same stop');
  assert.equal(count(calls[1].args[1], DEC), 1, 'that Lead sees the note once');
});
