// Origin: owner request 2026-12-02: "when a run finishes, I still end up opening transcripts to find out
// whether I can trust it. I want to look in one place at the end and know what changed, how it was
// checked, and what's still risky."
// Done check for task run-summary: when drive returns, the task's records hold SUMMARY.md with those
// three parts, filled from the run records, and `jstack report` names it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fixture } from '../helpers.mjs';
const T = { timeout: 120000 };

test('a landed run leaves one summary: what changed, how it was checked, what is still risky', T, () => {
  const f = fixture(['build-reported', 'review-probes']);
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  assert.equal(f.status().state, 'integrated', d.all);
  const file = path.join(f.taskDir, 'SUMMARY.md');
  assert.ok(existsSync(file), `drive leaves ${file} without a separate report call:\n${d.all}`);
  const s = readFileSync(file, 'utf8');
  const tip = f.g('rev-parse', 'main');
  const has = (re, what) => assert.match(s, re, `summary shows ${what}:\n${s}`);
  // the outcome
  has(/landed/i, 'that it landed');
  has(new RegExp(tip.slice(0, 12)), 'the landed tip');
  // what changed
  has(/what changed/i, 'a "what changed" part');
  has(/Add feature\.txt for the summary repro/, 'the commit subject');
  has(/feature\.txt/, 'the changed file');
  // how it was checked
  has(/how it was checked/i, 'a "how it was checked" part');
  has(/test -f feature\.txt/, 'the declared check command');
  has(/pass/i, 'the check result');
  has(/LAND/, 'the review verdict');
  has(/Probe: node jstack-repro\/write\.mjs -> feature\.txt complete after SIGINT/, "the reviewer's probe line verbatim");
  has(/answered from reading code alone/, 'which answers came from reading code only');
  // what is still risky
  has(/still risky|risk/i, 'a risk part');
  has(/feature\.txt has no trailing context line/, 'the review SHOULD');
  has(/the fixture README is unrelated/, 'the review NOTE');
  has(/case-insensitive filesystem/, 'what the builder did not verify');
  has(/should feature\.txt end without a newline/, "the builder's open question");
  // reached from the report
  const r = f.nana('report', 't1');
  assert.equal(r.code, 0, r.all);
  assert.ok(r.out.includes(file), `report names the summary:\n${r.out}`);
});

test('a run that stops without landing still leaves a summary that says so and what waits on the owner', T, () => {
  const f = fixture(['build-partial'], { lead: ['park'] });
  const d = f.nana('drive', 't1');
  assert.match(d.out, /parked|decided PARK/, d.all);
  const file = path.join(f.taskDir, 'SUMMARY.md');
  assert.ok(existsSync(file), `a stopped drive leaves ${file}:\n${d.all}`);
  const s = readFileSync(file, 'utf8');
  assert.match(s, /not landed|did not land|landed: no/i, `summary says the run did not land:\n${s}`);
  assert.match(s, /PARK/, `summary names the stop:\n${s}`);
  assert.match(s, /may the change delete files outside the worktree/, `summary carries the call waiting on the owner:\n${s}`);
  assert.match(s, /no review|not reviewed|review: none/i, `summary says the tip was not reviewed:\n${s}`);
});
