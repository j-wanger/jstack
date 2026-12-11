#!/usr/bin/env node
// Done check for T3 (claim and report). Usage: node done-T3.mjs [<jstack tree root>]
// Runs <root>/bin/jstack.mjs against throwaway repos and a throwaway records root (JSTACK_RECORDS,
// JSTACK_WORKTREES and HOME all point into a temp dir this script creates and removes).
// Prints "ok|FAIL <what>: <measured>" per sub-check and a count line.
// Exit 0: all pass. Exit 1: any FAIL. Exit 2: this script's own setup error.
// Never builds, drives or reviews. The "landed" state is a hand-written integrated.json whose tip
// is already contained in the base branch (the state `jstack integrate` leaves), so no review is needed.
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const setupError = (msg) => { console.log(`SETUP ERROR: ${msg}`); process.exit(2); };
if (process.argv.length > 3) setupError(`expected at most one argument (tree root), got ${process.argv.length - 2}`);
const rootArg = process.argv[2] ?? process.cwd();
if (!existsSync(rootArg) || !statSync(rootArg).isDirectory()) setupError(`tree root ${rootArg} is not a directory`);
const TREE = realpathSync(rootArg);
const CLI = path.join(TREE, 'bin', 'jstack.mjs');
if (!existsSync(CLI)) setupError(`${CLI} not found`);
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { setupError('git not runnable'); }

const CAP = 50 * 1024 * 1024; // the size cap the brief fixes: 50 MiB; a file over it is refused
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const W = realpathSync(mkdtempSync(path.join(tmpdir(), 'done-t3-')));
const cleanup = () => { try { rmSync(W, { recursive: true, force: true }); } catch { /* best effort */ } };
process.on('exit', cleanup);
// An exception in this script (not a sub-check verdict) is a setup error: exit 2, never a normal fail.
process.on('uncaughtException', (e) => setupError(`unexpected error in the done check: ${e?.stack ?? e}`));

let pass = 0, fail = 0;
const check = (ok, what, measured) => { if (ok) pass++; else fail++; console.log(`${ok ? 'ok' : 'FAIL'} ${what}: ${String(measured).replace(/\s+/g, ' ').trim().slice(0, 400)}`); };

const env = {
  ...process.env, HOME: path.join(W, 'home'), JSTACK_RECORDS: path.join(W, 'records'), JSTACK_WORKTREES: path.join(W, 'worktrees'),
  GIT_AUTHOR_NAME: 'done t3', GIT_AUTHOR_EMAIL: 't3@example.invalid', GIT_COMMITTER_NAME: 'done t3', GIT_COMMITTER_EMAIL: 't3@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
};
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[k];
mkdirSync(env.HOME);
const repo = path.join(W, 'proj');
mkdirSync(repo);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env }).trim();
const j = (...a) => {
  const r = spawnSync(process.execPath, [CLI, ...a], { env, encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: r.stdout ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const tail = (r) => `exit ${r.code}; ${r.all.trim().split('\n').slice(-3).join(' | ')}`;

try {
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-q', '-m', 'init');
  writeFileSync(path.join(W, 'plan.md'), `# Plan

| id | repository | goal line | done check | depends on | rests on | promises |
|---|---|---|---|---|---|---|
| P1 | /repo | the feature file | feature test | none | no external data | none |

## Outcomes

| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Make the feature file. | open the project; the feature file is there | \`test -f feature.txt\` | front | P1 |
| O2 | Show it on the edit screen. | launch; open the edit screen; the feature shows | look at the edit screen | reviewer | P1 |

## Not in this plan

- "Make the feature file." -> O1
- "Show it on the edit screen." -> O2
`);
  writeFileSync(path.join(W, 'brief.md'), '# Feature\n\n## Purpose\nAdd feature.txt.\n\n## Acceptance\n- feature.txt exists.\n\n## Outcomes\n- O1: "Make the feature file."\n- O2: "Show it on the edit screen."\n');
} catch (e) { setupError(`fixture repo: ${e.message}`); }

const start = (id) => {
  const r = j('start', '--playbook', 'none', '--repo', repo, '--brief', path.join(W, 'brief.md'), '--id', id, '--no-data', 'done-check fixture',
    '--no-harm', 'done-check fixture', '--check', 'true', '--plan', path.join(W, 'plan.md'), '--row', 'P1');
  if (r.code !== 0) setupError(`start ${id} with outcomes O1, O2 failed: ${tail(r)}`);
  return path.join(W, 'records', 'proj', id);
};
const claimsOf = (td) => (existsSync(path.join(td, 'claims.jsonl')) ? readFileSync(path.join(td, 'claims.jsonl'), 'utf8') : '');
const entries = (td) => claimsOf(td).split('\n').filter(Boolean).map((l) => JSON.parse(l));
// Regular files only (an empty directory is not a copy); the top-level SUMMARY.md is a regenerated view, so it is ignored.
const files = (td) => readdirSync(td, { recursive: true }).map(String)
  .filter((n) => (n !== 'SUMMARY.md') && statSync(path.join(td, n)).isFile()).sort();
const inside = (td, p) => { const rel = path.relative(realpathSync(td), p); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };

// A refused claim: nonzero, claims.jsonl byte-identical, no new file anywhere in the records.
const refused = (td, what, args, extra) => {
  const before = claimsOf(td); const listBefore = files(td).join('\n');
  const r = j('claim', 'claim', ...args);
  const after = claimsOf(td); const listAfter = files(td).join('\n');
  const ok = r.code !== 0 && r.code !== null && before === after && listBefore === listAfter && (!extra || extra.test(r.all));
  check(ok, what, `${tail(r)}; claims.jsonl ${before === after ? 'unchanged' : 'CHANGED'}; records files ${listBefore === listAfter ? 'unchanged' : 'CHANGED'}`);
};

// ---- (3) SUMMARY.md is a view, never evidence ----
const tc = start('claim');
j('report', 'claim'); // writes the task's own SUMMARY.md
if (!existsSync(path.join(tc, 'SUMMARY.md'))) setupError('report did not write the task SUMMARY.md');
const VIEW = /SUMMARY\.md[\s\S]*\bview\b|\bview\b[\s\S]*SUMMARY\.md/i;
refused(tc, '(3) claim citing the task\'s own SUMMARY.md refused, says it is a view, nothing recorded',
  ['--outcome', 'O1', '--cite', path.join(tc, 'SUMMARY.md'), 'summary as evidence'], VIEW);
mkdirSync(path.join(tc, 'notes'), { recursive: true });
writeFileSync(path.join(tc, 'notes', 'SUMMARY.md'), '# a copied summary\n');
refused(tc, '(3) claim citing another SUMMARY.md inside the records refused, says it is a view',
  ['--outcome', 'O1', '--cite', path.join(tc, 'notes', 'SUMMARY.md'), 'nested summary'], VIEW);
const outsideDir = path.join(W, 'outside'); mkdirSync(path.join(outsideDir, 'a'), { recursive: true }); mkdirSync(path.join(outsideDir, 'b'));
writeFileSync(path.join(outsideDir, 'SUMMARY.md'), '# summary outside the records\n');
refused(tc, '(3) claim citing a SUMMARY.md outside the records refused as a view (not copied)',
  ['--outcome', 'O1', '--cite', path.join(outsideDir, 'SUMMARY.md'), 'outside summary'], VIEW);

// ---- (4) outside citations are copied into the records ----
writeFileSync(path.join(outsideDir, 'a', 'run.log'), 'PASS 12/12 at a\n');
writeFileSync(path.join(outsideDir, 'b', 'run.log'), 'FAIL 3/12 at b\n');
const copied = (src, label) => {
  const before = entries(tc).length;
  const r = j('claim', 'claim', '--outcome', 'O1', '--cite', src, `${label} claim`);
  const e = entries(tc);
  const entry = e.length === before + 1 ? e.at(-1) : null;
  const srcReal = realpathSync(src);
  const cite = entry?.cite ?? '';
  const copyOk = !!entry && cite !== srcReal && existsSync(cite) && inside(tc, realpathSync(cite)) && path.basename(cite).endsWith(path.basename(src));
  const bytesOk = copyOk && readFileSync(cite).equals(readFileSync(src)) && entry.sha256 === sha(readFileSync(src));
  const fromOk = !!entry && [srcReal, path.resolve(src)].includes(entry.copiedFrom);
  const named = copyOk && r.all.includes(cite);
  check(r.code === 0 && copyOk && bytesOk && fromOk && named,
    `(4) ${label}: claim recorded citing a copy inside the records, sha256 matches, copiedFrom names the original, output names the copy`,
    `${tail(r)}; entry ${entry ? `cite=${cite} copiedFrom=${entry.copiedFrom} sha=${String(entry.sha256).slice(0, 12)}` : 'none appended'}; copy-in-records=${copyOk} bytes+sha=${bytesOk} copiedFrom=${fromOk} printed=${named}`);
  return copyOk ? cite : null;
};
const ca = copied(path.join(outsideDir, 'a', 'run.log'), 'outside file a/run.log');
const cb = copied(path.join(outsideDir, 'b', 'run.log'), 'outside file b/run.log (same basename)');
check(!!ca && !!cb && ca !== cb && readFileSync(ca, 'utf8').includes('at a') && readFileSync(cb, 'utf8').includes('at b'),
  '(4) two outside files with the same basename get distinct copies, neither overwritten', `a=${ca} b=${cb}`);

refused(tc, '(4) control: an outside directory is refused', ['--outcome', 'O1', '--cite', path.join(outsideDir, 'a'), 'a directory']);
refused(tc, '(4) control: a missing path is refused', ['--outcome', 'O1', '--cite', path.join(outsideDir, 'missing.log'), 'missing']);
symlinkSync(path.join(outsideDir, 'b'), path.join(outsideDir, 'dirlink'));
refused(tc, '(4) control: a symlink to a directory is refused', ['--outcome', 'O1', '--cite', path.join(outsideDir, 'dirlink'), 'dir link']);
const big = path.join(outsideDir, 'big.bin'); writeFileSync(big, ''); truncateSync(big, CAP + 1);
refused(tc, `(4) control: an outside file over the ${CAP}-byte cap is refused`, ['--outcome', 'O1', '--cite', big, 'too big']);

writeFileSync(path.join(tc, 'evidence-in.txt'), 'in-records evidence\n');
{
  const before = entries(tc).length; const listBefore = files(tc).join('\n');
  const r = j('claim', 'claim', '--outcome', 'O2', '--cite', path.join(tc, 'evidence-in.txt'), 'inside claim');
  const e = entries(tc); const entry = e.length === before + 1 ? e.at(-1) : null;
  const listAfter = files(tc).join('\n');
  const ok = r.code === 0 && entry && entry.cite === realpathSync(path.join(tc, 'evidence-in.txt')) && entry.copiedFrom === undefined
    && entry.sha256 === sha(readFileSync(path.join(tc, 'evidence-in.txt'))) && listBefore === listAfter;
  check(ok, '(4) control: an inside-records citation is recorded as today (cites the file itself, no copiedFrom, no copy)',
    `${tail(r)}; entry ${entry ? `cite=${entry.cite} copiedFrom=${entry.copiedFrom}` : 'none'}; records files ${listBefore === listAfter ? 'unchanged' : 'CHANGED'}`);
}

// ---- (5) report names outcomes with no claim ----
const land = (td, id) => {
  // the state integrate leaves: base contains the task tip; integrated.json names it
  const wt = path.join(W, 'worktrees', 'proj', id);
  const prev = git(repo, 'rev-parse', 'main');
  writeFileSync(path.join(wt, `${id}.txt`), `${id}\n`);
  git(wt, 'add', '.'); git(wt, 'commit', '-q', '-m', `${id} change`);
  const tip = git(wt, 'rev-parse', 'HEAD');
  git(repo, 'merge', '-q', '--ff-only', tip);
  writeFileSync(path.join(td, 'integrated.json'), JSON.stringify({ tip, base: 'main', previousBaseHead: prev, method: 'fast-forward (done-check fixture)', at: new Date().toISOString() }));
};
const noClaimIds = (text) => {
  const m = text.match(/\bno claim:\s*([^\n;]*)/i);
  return m ? (m[1].match(/\bO\d+\b/g) ?? []).sort() : null;
};

const tm = start('mixed');
writeFileSync(path.join(tm, 'o1.txt'), 'O1 evidence\n');
const cm = j('claim', 'mixed', '--outcome', 'O1', '--cite', path.join(tm, 'o1.txt'), 'O1 has evidence');
if (cm.code !== 0) setupError(`inside-records claim for the mixed case failed: ${tail(cm)}`);
{
  // before landing too: any state, an outcome with no claim is named
  const r = j('report', 'mixed');
  const ids = noClaimIds(r.out);
  check(r.code === 0 && !!ids && ids.join(',') === 'O2', '(5) mixed, not yet landed: report has "no claim:" naming O2 and not O1',
    ids ? `exit ${r.code}; no claim ids [${ids}]` : `exit ${r.code}; no "no claim:" in report: ${r.out.split('\n').filter((l) => /^(evidence|next):/.test(l)).join(' | ')}`);
}
try { land(tm, 'mixed'); } catch (e) { setupError(`landing fixture: ${e.message}`); }
{
  const r = j('report', 'mixed');
  const ids = noClaimIds(r.out);
  const nextNone = /^next: none\b/m.test(r.out);
  check(r.code === 0 && /^outcome: .*landed/m.test(r.out), '(5) setup: mixed task reports as landed (the state where next was "none")', tail(r));
  check(!!ids && ids.join(',') === 'O2', '(5) mixed (O1 claimed, O2 not): report has "no claim:" naming O2 and not O1', ids ? `no claim ids [${ids}]` : `no "no claim:" in report: ${r.out.split('\n').filter((l) => /^(evidence|next):/.test(l)).join(' | ')}`);
  check(!nextNone, '(5) mixed: report does not print "next: none" while O2 has no claim', (r.out.match(/^next: .*$/m) ?? ['(no next line)'])[0]);
  const jr = j('report', 'mixed', '--json');
  let json = null; try { json = JSON.parse(jr.out); } catch { /* reported below */ }
  check(!!json && Array.isArray(json.noClaim) && [...json.noClaim].sort().join(',') === 'O2', '(5) mixed: report --json has noClaim ["O2"]',
    json ? `noClaim=${JSON.stringify(json.noClaim)}` : `unparseable: ${tail(jr)}`);
}

const ta = start('all');
writeFileSync(path.join(ta, 'o1.txt'), 'O1 evidence\n');
writeFileSync(path.join(ta, 'o2.txt'), 'O2 evidence\n');
const a2 = j('claim', 'all', '--outcome', 'O2', '--cite', path.join(ta, 'o2.txt'), 'O2 evidence, made before the last commit (stale but present)');
if (a2.code !== 0) setupError(`O2 claim for the all-claimed case failed: ${tail(a2)}`);
appendFileSync(path.join(ta, 'o2.txt'), 'edited after the claim\n'); // O2's cited file changed too: still a claim
try { land(ta, 'all'); } catch (e) { setupError(`landing fixture: ${e.message}`); }
const a1 = j('claim', 'all', '--outcome', 'O1', '--cite', path.join(ta, 'o1.txt'), 'O1 evidence at the landed tip (fresh)');
if (a1.code !== 0) setupError(`O1 claim for the all-claimed case failed: ${tail(a1)}`);
{
  const r = j('report', 'all');
  const ids = noClaimIds(r.out);
  check(r.code === 0 && !ids && /^next: none\b/m.test(r.out) && /outcomes with a cited claim 2\/2/.test(r.out),
    '(5) control: every outcome claimed (O1 fresh, O2 stale with changed evidence) -> no "no claim:", next: none, 2/2 as today',
    `${ids ? `no claim ids [${ids}]` : 'no "no claim:"'}; ${r.out.split('\n').filter((l) => /^(evidence|next):/.test(l)).join(' | ')}`);
  const jr = j('report', 'all', '--json');
  let json = null; try { json = JSON.parse(jr.out); } catch { /* reported below */ }
  const o1 = json?.claims?.find((c) => c.outcome === 'O1');
  const o2 = json?.claims?.find((c) => c.outcome === 'O2');
  check(!!json && (json.noClaim === undefined || (Array.isArray(json.noClaim) && json.noClaim.length === 0)) && o1?.stale === false && o2?.stale === true && o2?.changed === true,
    '(5) control: report --json noClaim empty when every outcome is claimed; O2\'s stale, changed claim still counts',
    json ? `noClaim=${JSON.stringify(json.noClaim)}; O1 stale=${o1?.stale}; O2 stale=${o2?.stale} changed=${o2?.changed}` : `unparseable: ${tail(jr)}`);
}

console.log(`${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
