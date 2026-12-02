// A disposable owner-facing view. Never read SUMMARY.md as evidence or as runner input.
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { git, listRuns, readJsonl, readJsonOrNull } from './store.mjs';
import { acceptance } from './status.mjs';
import { report, SET_ASIDE } from './report.mjs';
import { readDecisions } from './lead.mjs';
import { checksHash } from './checks.mjs';
import { reviewNotStarted } from './runs.mjs';
import { taskChecks } from './task-checks.mjs';

const text = (file) => { try { return readFileSync(file, 'utf8'); } catch { return '(missing or unreadable; not verified)'; } };
const observeGit = (repo, args) => git(repo, args, { allowFail: true }).stdout?.trim() || '';

// Build the shape before formatting; missing records remain explicit rather than implying success.
export function summaryFacts(ctx) {
  const { record, paths } = ctx;
  let facts;
  try { facts = report(ctx); }
  catch (error) {
    facts = { state: 'unknown', next: 'inspect task records', problems: [`report unavailable: ${error.message}`] };
  }
  const tip = facts.tip || observeGit(record.repo, ['rev-parse', `refs/heads/${record.branch}`]);
  let acc;
  try { acc = tip ? acceptance(ctx, tip) : null; }
  catch (error) { facts.problems = [...(facts.problems || []), `acceptance not verified: ${error.message}`]; }
  const baseHead = observeGit(record.repo, ['rev-parse', `refs/heads/${record.base}`]);
  const from = facts.integrated?.previousBaseHead || (tip && baseHead && observeGit(record.repo, ['merge-base', tip, baseHead])) || record.baseRev;
  const runs = listRuns(paths);
  const checks = tip ? readJsonOrNull(path.join(paths.checks, `${tip}.json`)) : null;
  const checksCurrent = checks?.revision === tip && checks?.checksHash === checksHash(record.checks);
  const review = acc?.reviewCovered ? runs.find((r) => r.name === acc.review?.run) : null;
  return {
    ...facts, tip, from, acc, checks, checksCurrent, review, runs,
    baseChecks: readJsonOrNull(path.join(paths.checks, `${record.baseRev}.json`)),
    recordedReview: runs.filter((r) => r.name.endsWith('review') && r.end?.revision === tip).at(-1),
    // Read these independently of report(): a partial report must not hide a parked call.
    waitingOnOwner: (() => {
      const last = readDecisions(paths).at(-1);
      return last?.by === 'lead' && ['PARK', 'STOP'].includes(last.decision) ? last : null;
    })(),
    commits: tip ? observeGit(record.repo, ['log', '--format=%H %s', `${from}..${tip}`]) : '',
    files: tip ? observeGit(record.repo, ['diff', '--name-status', '--no-renames', `${from}..${tip}`]) : '',
    decisions: readDecisions(paths), events: readJsonl(paths.events),
  };
}

// Quote source text without truncation, including unknown report formats and multiline risk items.
const quote = (s) => String(s).split('\n').map((l) => `> ${l}`).join('\n');
export function formatSummary(ctx, f) {
  const L = [`# ${ctx.record.project}/${ctx.record.id}`, '',
    f.integrated && f.integrated.tip === f.tip ? `Outcome: landed ${f.tip} into ${ctx.record.base}.` : `Outcome: not landed; state ${f.state}. Next: ${f.next}.`,
  ];
  if (f.waitingOnOwner) L.push('', `Waiting on owner: ${f.waitingOnOwner.decision} at ${f.waitingOnOwner.stop}`, quote(f.waitingOnOwner.body));
  L.push('', '## What changed', '', `Range: ${f.from}..${f.tip || '(unknown)'}`, '', f.commits || '(no commits recorded in range)', '', 'Files changed:', f.files || '(none available)', '', 'Builder summaries (self-reports, not verification):');
  for (const r of f.runs.filter((r) => r.name.endsWith('build'))) L.push('', `### ${r.name} (${r.end?.outcome || 'no end record'})`, quote(text(path.join(r.dir, 'report.md'))));
  L.push('', '## How it was checked', '', `Verification target: ${f.tip || '(unknown)'}`);
  for (const [index, { command, role }] of taskChecks(ctx.record).entries()) {
    const result = f.checksCurrent ? f.checks.results?.[index] : null;
    const status = !result ? 'not verified' : result.exit === 0 && !result.timedOut && f.checks.pass && !f.checks.problems?.length ? 'pass' : 'FAIL';
    L.push(`- ${command} — ${status}; revision ${f.tip || '?'}; duration ${result?.durationMs ?? '?'} ms; ${role === 'done' ? 'done check' : 'suite check'}${result?.reusedFrom ? `; reused from ${result.reusedFrom.record} (revision ${result.reusedFrom.revision}, tree ${result.reusedFrom.tree}, ran ${result.reusedFrom.ranAt})` : ''}`);
  }
  for (const r of f.baseChecks?.results ?? []) {
    if (r.reusedFrom) L.push(`- Base check ${r.command} — reused pass at ${f.baseChecks.revision}; duration ${r.durationMs} ms; from ${r.reusedFrom.record} (revision ${r.reusedFrom.revision}, tree ${r.reusedFrom.tree}, ran ${r.reusedFrom.ranAt}).`);
  }
  if (f.review) L.push(`Review: ${f.acc.review.verdict} (${f.review.name}); reviewed revision ${f.review.end.revision}; ${f.review.end.revision === f.tip ? 'at target tip' : 'computed-merge coverage only, not a review of the target tip'}.`, '', quote(text(path.join(f.review.dir, 'review.md'))));
  else {
    L.push('Review: none verified at tip (no review coverage).');
    if (f.recordedReview) L.push(`Recorded verdict: ${f.recordedReview.end.verdict || 'unreadable'} (${f.recordedReview.name}); revision ${f.tip}; NOT verified acceptance evidence (see problems below).`);
  }
  const attempts = f.runs.filter((r) => r.name.endsWith('review') && r.end && r.end.outcome !== 'completed');
  if (attempts.length) {
    L.push('', 'Review attempts without a verdict:');
    for (const r of attempts) {
      L.push(reviewNotStarted(r)
        ? `- ${r.name}: did not start (infrastructure: ${r.end.stage} failed); revision ${r.end.revision || '?'}; not counted toward the review budget or the two-failure stop. Error: ${r.end.error}`
        : `- ${r.name}: started and did not complete (${r.end.outcome}); revision ${r.end.revision || r.run?.revision || '?'}; counts toward the two-failure stop.`);
    }
  }
  L.push('', '### Lead calls and owner answers');
  for (const d of f.decisions) L.push('', `${d.by}: ${d.decision || 'answer'}; stop ${d.stop || '-'}; revision ${d.tip || '-'}; ${d.at || ''}`, quote(d.body ?? d.text ?? JSON.stringify(d)));
  if (!f.decisions.length) L.push('(none)');
  L.push('', '## What is still risky', '', '### Builder omissions and open questions', '', 'Complete self-reports are repeated here to preserve multiline risks and unknown report formats; they are not independent verification.');
  for (const r of f.runs.filter((r) => r.name.endsWith('build'))) L.push('', `#### ${r.name}`, quote(text(path.join(r.dir, 'report.md'))));
  if (f.waitingOnOwner) L.push('', `Waiting on owner: ${f.waitingOnOwner.decision} at ${f.waitingOnOwner.stop}`, quote(f.waitingOnOwner.body));
  for (const p of new Set([...(f.problems || []), ...(f.acc?.problems || []), ...(f.notes || [])])) L.push(`- Not verified: ${p}`);
  for (const r of f.runs.filter((r) => r.name.endsWith('review'))) {
    for (const n of r.end?.findings || []) if (n.cls === 'SHOULD' || n.cls === 'NOTE') L.push(`- ${r.name} ${n.cls}: ${n.text}`);
  }
  // Preserve the full call, not a truncated matching line: its rationale or MUST may span lines.
  for (const d of f.decisions.filter((d) => d.by === 'lead' && String(d.body || '').split('\n').some((l) => SET_ASIDE.test(l)))) L.push('', `MUSTs set aside by Lead at ${d.stop}; revision ${d.tip}:`, quote(d.body));
  L.push(`Commits outside builder runs: ${(f.commitsOutsideBuilds || []).join(', ') || (f.state === 'unknown' ? 'not verified' : 'none')}`);
  L.push('', 'Budget changes:');
  const budgets = f.events.filter((e) => e.kind === 'budget');
  for (const e of budgets) L.push(quote(JSON.stringify(e)));
  if (!budgets.length) L.push('(none)');
  // Keep historical evidence explicitly separate from current verification, preserving Probe lines,
  // code-only answers, and SHOULD/NOTE/MUST details even when a later repair supersedes the review.
  for (const r of f.runs.filter((r) => r.name.endsWith('review') && r.name !== f.review?.name)) L.push('', `### Historical review ${r.name}; revision ${r.end?.revision || '?'} — NOT current verification`, quote(text(path.join(r.dir, 'review.md'))));
  for (const e of f.events.filter((e) => e.problem || e.kind === 'base-gate')) L.push('', quote(JSON.stringify(e)));
  L.push('', `Records: ${ctx.paths.dir}`, '');
  return L.join('\n');
}

export function writeSummary(ctx) {
  // Check all registered checkouts (including disposable reviews), resolving record symlinks.
  // An unrelated version-controlled records directory is fine; it cannot affect this task's checks.
  const dir = realpathSync(ctx.paths.dir);
  const checkouts = observeGit(ctx.record.repo, ['worktree', 'list', '--porcelain', '-z']).split('\0').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
  for (const root of [ctx.record.repo, ctx.record.worktree, ...checkouts]) {
    let resolved;
    try { resolved = realpathSync(root); } catch { resolved = path.resolve(root); }
    const relative = path.relative(resolved, dir);
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) throw new Error('SUMMARY.md must be outside the repository and worktree');
  }
  const file = path.join(dir, 'SUMMARY.md');
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, formatSummary(ctx, summaryFacts(ctx)), { flag: 'wx' });
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
  return file;
}
