// Done check for jstack A-4: SUMMARY shows each outcome's evidence and what was looked at, and claims cite
// files kept in the task's records (copying outside citations). Run from a jstack checkout. Fixture: tests/fixtures/a4 (a plan with two outcomes and a
// fake-pi wrapper whose reviewer keeps a fresh, a stale and an unhashed screenshot).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const F = path.join(process.cwd(), 'tests', 'fixtures', 'a4');
const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };
const BRIEF = '# Feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists.\n\n## Outcomes\n- O1: "Make the feature file."\n- O2: "Show it on the edit screen."\n';
const section = (s, name) => { const i = s.indexOf(name); assert.ok(i >= 0, `SUMMARY has no "${name}" section`); const j = s.indexOf('\n## ', i + 1); return s.slice(i, j < 0 ? undefined : j); };

test('SUMMARY shows evidence per outcome and what was looked at; outside citations are copied into the records', T, () => {
  const f = fixture(['build-ok', 'review-land'], { extra: ['--plan', path.join(F, 'plan.md'), '--row', 'P1', '--no-harm', 'fixture'], brief: BRIEF });
  Object.assign(f.env, { JSTACK_PI: path.join(F, 'pi-shots.mjs'), A4_FAKE: path.join(process.cwd(), 'tests', 'fake-pi.mjs') });
  f.nana('drive', 't1');
  const tip = f.status().tip;
  const logs = readdirSync(path.join(f.taskDir, 'checks'), { recursive: true }).filter((n) => String(n).endsWith('.log'));
  assert.ok(logs.length, 'no check log in the records');
  const cite = path.join(f.taskDir, 'checks', String(logs[0]));

  const copied = f.nana('claim', 't1', '--outcome', 'O1', '--cite', '/etc/hosts', 'A4-CLAIM-OUTSIDE feature exists');
  assert.equal(copied.code, 0, copied.all);
  const entry = JSON.parse(readFileSync(path.join(f.taskDir, 'claims.jsonl'), 'utf8').trim());
  assert.equal(entry.copiedFrom, '/etc/hosts');
  assert.ok(entry.cite.startsWith(path.join(f.taskDir, 'evidence', 'claims') + path.sep));
  assert.deepEqual(readFileSync(entry.cite), readFileSync('/etc/hosts'));
  const ok = f.nana('claim', 't1', '--outcome', 'O1', '--cite', cite, 'A4-CLAIM feature exists');
  assert.equal(ok.code, 0, ok.all);

  const s = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  const out = section(s, 'Outcomes and evidence');
  const o1Start = out.search(/^### O1: /m);
  const o2Start = out.search(/^### O2: /m);
  assert.ok(o1Start >= 0 && o2Start > o1Start, 'SUMMARY must contain ordered O1 and O2 outcome headings');
  const o1 = out.slice(o1Start, o2Start);
  const o2 = out.slice(o2Start);
  assert.ok(o1.includes('test -f feature.txt'), 'O1 does not show the check its evidence names');
  assert.match(o1, /pass/i, 'O1 does not show the check result');
  assert.ok(o1.includes('A4-CLAIM feature exists') && o1.includes(cite), 'O1 does not show the claim with its cited path');
  assert.match(o2, /no evidence cited/i, 'O2 without a claim does not say "no evidence cited"');
  assert.ok(s.includes('A4-CLAIM-OUTSIDE') && s.includes(entry.cite), 'the copied citation is missing from SUMMARY');

  const looked = section(s, 'What was looked at');
  const line = (name) => looked.split('\n').find((l) => l.includes(name)) ?? '';
  assert.match(line(`edit-${tip.slice(0, 7)}.png`), /fresh/i, 'the screenshot named with the reviewed revision is not marked fresh');
  assert.match(line('edit-0badc0d.png'), /stale/i, 'the screenshot named with another revision is not marked stale');
  assert.match(line('notes.png'), /unknown/i, 'the screenshot with no hash is not marked unknown');
});
