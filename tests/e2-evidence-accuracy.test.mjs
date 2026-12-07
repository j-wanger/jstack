// E-2 done check: evidence accuracy (open SHOULDs from the A-4 and A-1 reviews).
// Origin: E-2
// (a) SUMMARY "What was looked at": any 7-40 hex hash in a screenshot's file name is compared by prefix
//     against the reviewed revision's full hash; fresh if the revision starts with it, stale otherwise,
//     unknown only when no hash is present.
// (b) A claim recorded at a revision other than the current/landed tip is marked stale, with its revision,
//     in SUMMARY and in `jstack report`.
// (c) `jstack plan check --request` does not split a sentence after "e.g." / "i.e." / "vs." / "etc." mid-sentence;
//     a real sentence end still splits.
// Run from the checkout root: node --test <this file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixture, FAKE, NANA } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const A4 = path.join(process.cwd(), 'tests', 'fixtures', 'a4');
const T = { timeout: 120000 };
const BRIEF = '# Feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists.\n\n## Outcomes\n- O1: "Make the feature file."\n- O2: "Show it on the edit screen."\n';
const section = (s, name) => { const i = s.indexOf(`## ${name}`); assert.ok(i >= 0, `SUMMARY has no "${name}" section`); const j = s.indexOf('\n## ', i + 1); return s.slice(i, j < 0 ? undefined : j); };

// ---------- (a) screenshot freshness ----------
// Wraps the checkout's fake pi. For a review, leaves screenshots in jstack-repro/ named with hashes of several lengths.
// "prev" is the reviewed revision's parent (a real, different commit).
const SHOTS = `#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
if (process.env.JSTACK_ROLE === 'reviewer') {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const prev = execFileSync('git', ['rev-parse', 'HEAD~1'], { encoding: 'utf8' }).trim();
  mkdirSync('jstack-repro', { recursive: true });
  const shots = {
    'c7fresh': 'shot-' + head.slice(0, 7), 'c7stale': 'shot-0badc0d', 'cnone': 'notes',
    'h8': 'shot-' + head.slice(0, 8), 'h12': 'shot-' + head.slice(0, 12), 'h40': 'shot-' + head,
    'p10': 'prev-' + prev.slice(0, 10), 'p40': 'prev-' + prev,
    // Same first 7 chars as the reviewed revision, different after: a 7-char-only comparison would call it fresh.
    'h12x': 'near-' + head.slice(0, 7) + (head[7] === '0' ? '1' : '0') + head.slice(8, 12),
  };
  for (const name of Object.values(shots)) writeFileSync('jstack-repro/' + name + '.png', 'png');
}
const r = spawnSync(process.execPath, [process.env.E2_FAKE, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
`;

let shotsRun = null;
function shots() {
  if (shotsRun) return shotsRun;
  const f = fixture(['build-ok', 'review-land'], { extra: ['--plan', path.join(A4, 'plan.md'), '--row', 'P1', '--no-harm', 'fixture'], brief: BRIEF });
  const wrapper = path.join(f.root, 'e2-pi-shots.mjs');
  writeFileSync(wrapper, SHOTS); chmodSync(wrapper, 0o755);
  Object.assign(f.env, { JSTACK_PI: wrapper, E2_FAKE: FAKE });
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  const st = f.status();
  assert.equal(st.state, 'integrated', d.all);
  const head = st.tip;
  const prev = f.g('rev-parse', `${head}~1`);
  const summary = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  const looked = section(summary, 'What was looked at');
  const rep = f.nana('report', 't1');
  const line = (name) => {
    const l = looked.split('\n').find((x) => x.includes(`/${name}.png`));
    assert.ok(l, `SUMMARY "What was looked at" has no line for ${name}.png:\n${looked}`);
    return l;
  };
  const repLine = (name) => rep.out.split('\n').find((x) => x.includes('looked at:') && x.includes(`/${name}.png`)) ?? '';
  const freshness = (l) => (/\b(fresh|stale|unknown)\b/i.exec(l.split(' — ').slice(1).join(' — ')) ?? [])[1]?.toLowerCase() ?? null;
  shotsRun = { f, head, prev, looked, rep, line, repLine, freshness };
  return shotsRun;
}

test('a-control. 7-char matching, 7-char other and no-hash screenshots keep fresh / stale / unknown (passes at base)', T, () => {
  const s = shots();
  assert.equal(s.freshness(s.line(`shot-${s.head.slice(0, 7)}`)), 'fresh');
  assert.equal(s.freshness(s.line('shot-0badc0d')), 'stale');
  assert.equal(s.freshness(s.line('notes')), 'unknown');
});

test('a1. a longer abbreviated or full hash of the reviewed revision is fresh', T, () => {
  const s = shots();
  for (const n of [8, 12, 40]) {
    const name = `shot-${s.head.slice(0, n)}`;
    assert.equal(s.freshness(s.line(name)), 'fresh', `${n}-char hash of the reviewed revision: ${s.line(name)}`);
    assert.match(s.repLine(name), /\bfresh\b/, `report line for the ${n}-char hash: ${s.repLine(name)}`);
  }
});

test('a2. a 10-char or full hash of another commit, or a long hash that only shares the first 7 chars, is stale, not unknown', T, () => {
  const s = shots();
  for (const n of [10, 40]) {
    const name = `prev-${s.prev.slice(0, n)}`;
    assert.equal(s.freshness(s.line(name)), 'stale', `${n}-char hash of another commit: ${s.line(name)}`);
    assert.match(s.repLine(name), /\bstale\b/, `report line for the ${n}-char hash of another commit: ${s.repLine(name)}`);
  }
  const near = `near-${s.head.slice(0, 7)}${s.head[7] === '0' ? '1' : '0'}${s.head.slice(8, 12)}`;
  assert.equal(s.freshness(s.line(near)), 'stale', `12-char hash matching the reviewed revision only in its first 7 chars: ${s.line(near)}`);
});

// ---------- (b) claims recorded at an older tip ----------
let claimRun = null;
function claims() {
  if (claimRun) return claimRun;
  const f = fixture(['build-ok', 'build-ok', 'review-land'], { extra: ['--plan', path.join(A4, 'plan.md'), '--row', 'P1', '--no-harm', 'fixture'], brief: BRIEF });
  const cite = path.join(f.taskDir, 'e2-evidence.txt');
  writeFileSync(cite, 'evidence\n');
  const b1 = f.nana('build', 't1', '--wait');
  assert.equal(b1.code, 0, b1.all);
  const old = f.status().tip;
  const c1 = f.nana('claim', 't1', '--outcome', 'O1', '--cite', cite, 'E2-OLD-CLAIM feature exists');
  assert.equal(c1.code, 0, c1.all);
  const b2 = f.nana('build', 't1', '--message', 'one more change', '--wait');
  assert.equal(b2.code, 0, b2.all);
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  const st = f.status();
  assert.equal(st.state, 'integrated', d.all);
  const landed = st.tip;
  assert.notEqual(old, landed, 'fixture: the claim tip and the landed tip must differ');
  const c2 = f.nana('claim', 't1', '--outcome', 'O2', '--cite', cite, 'E2-NEW-CLAIM shown on the edit screen');
  assert.equal(c2.code, 0, c2.all);
  const summary = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  const out = section(summary, 'Outcomes and evidence');
  const rep = f.nana('report', 't1');
  const find = (text, marker) => text.split('\n').find((l) => l.includes(marker)) ?? '';
  claimRun = { f, old, landed, out, rep, find };
  return claimRun;
}

test('b1. a claim recorded at an older tip is marked stale with its revision in SUMMARY and report', T, () => {
  const c = claims();
  const s = c.find(c.out, 'E2-OLD-CLAIM');
  assert.ok(s, `SUMMARY shows the old claim:\n${c.out}`);
  assert.match(s, /\bstale\b/i, `SUMMARY: a claim recorded at ${c.old.slice(0, 12)} (landed ${c.landed.slice(0, 12)}) is not marked stale:\n${s}`);
  assert.ok(s.includes(c.old.slice(0, 7)), `SUMMARY: the stale claim names its revision:\n${s}`);
  const r = c.find(c.rep.out, 'E2-OLD-CLAIM');
  assert.match(r, /\bstale\b/i, `report: the old claim is not marked stale:\n${r}`);
  assert.ok(r.includes(c.old.slice(0, 7)), `report: the stale claim names its revision:\n${r}`);
});

test('b-control. a claim recorded at the landed tip is not marked stale (passes at base)', T, () => {
  const c = claims();
  const s = c.find(c.out, 'E2-NEW-CLAIM');
  assert.ok(s, `SUMMARY shows the current claim:\n${c.out}`);
  assert.doesNotMatch(s, /\bstale\b/i, s);
  assert.ok(s.includes(c.landed.slice(0, 7)), s);
  assert.doesNotMatch(c.find(c.rep.out, 'E2-NEW-CLAIM'), /\bstale\b/i);
});

test('b2. a missing worktree does not make a branch-tip claim stale in either view', T, () => {
  const f = fixture(['build-ok'], { extra: ['--plan', path.join(A4, 'plan.md'), '--row', 'P1', '--no-harm', 'fixture'], brief: BRIEF });
  const build = f.nana('build', 't1', '--wait');
  assert.equal(build.code, 0, build.all);
  const record = JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
  const tip = f.g('rev-parse', `refs/heads/${record.branch}`);
  const cite = path.join(f.taskDir, 'missing-worktree-evidence.txt');
  writeFileSync(cite, 'evidence\n');
  const claim = f.nana('claim', 't1', '--outcome', 'O1', '--cite', cite, 'E2-BRANCH-TIP-CLAIM');
  assert.equal(claim.code, 0, claim.all);
  renameSync(f.worktree, `${f.worktree}-missing`);
  try {
    const result = f.nana('report', 't1', '--json');
    assert.equal(result.code, 0, result.all);
    const report = JSON.parse(result.out);
    assert.equal(report.claims[0].stale, false, `report tip ${report.tip}; branch tip ${tip}`);
    assert.equal(report.tip, tip);
    assert.equal(report.state, 'broken');
    assert.match(report.next, /worktree problem/);
    const text = f.nana('report', 't1');
    const line = text.out.split('\n').find((l) => l.includes('E2-BRANCH-TIP-CLAIM'));
    assert.ok(line, text.all);
    assert.doesNotMatch(line, /\bstale\b/);
    const summary = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
    const summaryLine = summary.split('\n').find((l) => l.includes('E2-BRANCH-TIP-CLAIM'));
    assert.ok(summaryLine, summary);
    assert.doesNotMatch(summaryLine, /\bstale\b/);
    assert.ok(summaryLine.includes(tip));
    assert.match(summary, /worktree problem/);
  } finally {
    renameSync(`${f.worktree}-missing`, f.worktree);
  }
});

// ---------- (c) plan check sentence splitting ----------
const PLAN = (o1, o2, lines) => `# Plan

| id | repository | goal line | done check | depends on | rests on |
|---|---|---|---|---|---|
| P1 | /repo | the sky | sky test | none | no external data |

## Outcomes

| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | ${o1} | open the photo; the sky is darker | look at the photo | reviewer | P1 |
${o2 ? `| O2 | ${o2} | open the photo; it is saved | look at the photo | reviewer | P1 |\n` : ''}
## Not in this plan

${lines.map((l) => `- "${l[0]}" -> ${l[1]}`).join('\n')}
`;
function planCheck(plan, request) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'e2-plan-')));
  writeFileSync(path.join(dir, 'plan.md'), plan);
  writeFileSync(path.join(dir, 'request.md'), request);
  const r = spawnSync(process.execPath, [NANA, 'plan', 'check', path.join(dir, 'plan.md'), '--request', path.join(dir, 'request.md'), '--json'], { encoding: 'utf8', timeout: 30000 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* reported below */ }
  assert.ok(json, `plan check printed no JSON (exit ${r.status}):\n${r.stdout}${r.stderr}`);
  return { code: r.status, ...json, all: `${r.stdout}${r.stderr}` };
}

test('c1. "e.g." mid-sentence does not split: a request sentence covered verbatim by one outcome passes', T, () => {
  const S = 'Find the sky, e.g. above a lake, and darken it.';
  const r = planCheck(PLAN(S, null, [[S, 'O1']]), `${S}\n`);
  assert.equal(r.ok, true, `plan check refused a request covered verbatim:\n${r.all}`);
  assert.equal(r.code, 0, r.all);
});

test('c2. "i.e.", "vs." and "etc." mid-sentence do not split either', T, () => {
  const S = 'Compare light vs. dark skies, i.e. the contrast, clouds, etc. in every photo.';
  const r = planCheck(PLAN(S, null, [[S, 'O1']]), `${S}\n`);
  assert.equal(r.ok, true, `plan check refused a request covered verbatim:\n${r.all}`);
});

test('c-control-1. two real sentences are still both required (passes at base)', T, () => {
  const A = 'Find the sky and darken it.';
  const r = planCheck(PLAN(A, null, [[A, 'O1']]), `${A} Save the photo.\n`);
  assert.equal(r.ok, false, r.all);
  assert.ok(r.problems.some((p) => p.kind === 'uncovered-sentence' && p.text === 'Save the photo.'), `the second sentence is not reported uncovered:\n${r.all}`);
  const both = planCheck(PLAN(A, 'Save the photo.', [[A, 'O1'], ['Save the photo.', 'O2']]), `${A} Save the photo.\n`);
  assert.equal(both.ok, true, both.all);
});

test('c-control-2. a real sentence end after an abbreviation sentence still splits; a fragment does not cover the sentence (passes at base)', T, () => {
  const S = 'Darken the sky, e.g. at dusk.';
  // Only the first sentence is covered: the second must still be reported.
  const r = planCheck(PLAN(S, null, [[S, 'O1']]), `${S} Save the photo.\n`);
  assert.equal(r.ok, false, r.all);
  assert.ok(r.problems.some((p) => p.kind === 'uncovered-sentence' && p.text === 'Save the photo.'), `"Save the photo." is not reported uncovered:\n${r.all}`);
  // Covering only the fragment before the abbreviation does not cover the request.
  const F = 'Darken the sky, e.g.';
  const g = planCheck(PLAN(F, null, [[F, 'O1']]), `${S}\n`);
  assert.equal(g.ok, false, `a fragment covered the whole sentence:\n${g.all}`);
});
