// A disposable owner-facing view. Never read SUMMARY.md as evidence or as runner input.
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { git, listRuns, readJsonl, readCurrentCheck, readJsonOrNull } from './store.mjs';
import { acceptance } from './status.mjs';
import { report, SET_ASIDE } from './report.mjs';
import { readDecisions } from './lead.mjs';
import { checksHash, passed } from './checks.mjs';
import { notStartedStage, reviewNotStarted } from './runs.mjs';
import { taskChecks } from './task-checks.mjs';
import { evidenceRevision, lookedAt } from './claims.mjs';

const text = (file) => { try { return readFileSync(file, 'utf8'); } catch { return '(missing or unreadable; not verified)'; } };
const observeGit = (repo, args) => git(repo, args, { allowFail: true }).stdout?.trim() || '';

// Build the shape before formatting; missing records remain explicit rather than implying success.
export function summaryFacts(ctx) {
  const { record, paths } = ctx;
  const facts = report(ctx);
  const tip = facts.tip || evidenceRevision(ctx);
  const acc = tip ? acceptance(ctx, tip) : null;
  const baseHead = observeGit(record.repo, ['rev-parse', `refs/heads/${record.base}`]);
  const from = facts.integrated?.previousBaseHead || (tip && baseHead && observeGit(record.repo, ['merge-base', tip, baseHead])) || record.baseRev;
  const runs = listRuns(paths);
  const checks = tip ? readCurrentCheck(paths, path.join(paths.checks, `${tip}.json`)) : null;
  const checksCurrent = !checks?.land && checks?.revision === tip && checks?.checksHash === checksHash(record.checks);
  const review = acc?.reviewCovered ? runs.find((r) => r.name === acc.review?.run) : null;
  return {
    ...facts, tip, from, acc, checks, checksCurrent, review, runs,
    lookedAt: lookedAt(review),
    baseChecks: readCurrentCheck(paths, path.join(paths.checks, `${record.baseRev}.json`)),
    recordedReview: runs.filter((r) => r.name.endsWith('review') && r.end?.revision === tip).at(-1),
    commits: tip ? observeGit(record.repo, ['log', '--format=%H %s', `${from}..${tip}`]) : '',
    files: tip ? observeGit(record.repo, ['diff', '--name-status', '--no-renames', `${from}..${tip}`]) : '',
    decisions: readDecisions(paths), events: readJsonl(paths.events),
  };
}

// Quote source text without truncation, including unknown report formats and multiline risk items.
const quote = (s) => String(s).split('\n').map((l) => `> ${l}`).join('\n');
// Lines that say why a check failed. The last lines of a test runner are its footer (TAP counts,
// `1..N`, a Node version), so prefer the first failing test and its error, or the first error line.
const FOOTER = /^(# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\b.*|1\.\.\d+|Node\.js v\S+|[{}])$/;
export function failureLines(tail) {
  const all = String(tail ?? '').split('\n');
  const notOk = all.findIndex((l) => /^\s*not ok \d+/.test(l));
  if (notOk >= 0) {
    const out = [all[notOk].trim()];
    for (let j = notOk + 1; j < all.length && !/^\s*(not )?ok \d+/.test(all[j]); j++) {
      const m = all[j].match(/^\s*error:\s*(.*)$/);
      if (m) { out.push((/^[|>][-+]?$/.test(m[1].trim()) ? all[j + 1] ?? '' : m[1]).trim()); break; }
    }
    const fails = all.find((l) => /^# fail \d+/.test(l));
    if (fails) out.push(fails.trim());
    return out.filter(Boolean);
  }
  const lines = all.map((l) => l.trim()).filter((l) => l && !FOOTER.test(l));
  const cause = lines.find((l) => /^(\w+)?(Error|Exception)\b.*:|^error:/i.test(l));
  return cause ? [cause, ...lines.slice(-2).filter((l) => l !== cause)] : lines.slice(-3);
}
// Why one check did not pass: its own exit, timeout, signal or error, plus the lines that say why.
function failure(r) {
  const how = [r.timedOut ? 'timed out' : null, r.signal ? `signal ${r.signal}` : null, r.error ? `error ${r.error}` : null].filter(Boolean);
  const tail = failureLines(r.tail).map((l) => (l.length > 160 ? `${l.slice(0, 160)}…` : l)).join(' | ');
  return `exit ${r.exit ?? '?'}${how.length ? `, ${how.join(', ')}` : ''}; ${tail ? `output: ${JSON.stringify(tail)}` : 'no output'}`;
}
// Each check's status comes from its own result; one failing check never marks the others.
const status = (r) => (!r ? 'not verified' : passed(r) ? 'pass' : `FAIL (${failure(r)})`);

export function formatSummary(ctx, f) {
  const { record } = ctx;
  const builds = f.runs.filter((r) => r.name.endsWith('build'));
  const entries = taskChecks(record);
  // The base gate runs all checks together. At the candidate, each phase has its own
  // result list. Use the command and occurrence within its phase, never a shared index.
  const seen = new Map();
  const rows = entries.map(({ command }) => {
    const n = seen.get(command) ?? 0;
    seen.set(command, n + 1);
    const landing = record.landChecks?.includes(command);
    const candidate = landing ? f.landChecks : f.checksCurrent ? f.checks : null;
    const find = (r) => r?.results?.filter((v) => v.command === command)[n] ?? null;
    return { tip: f.tip && candidate?.revision === f.tip ? find(candidate) : null, base: find(f.baseChecks) };
  });
  const tipResults = rows.map((r) => r.tip);
  const baseResults = rows.map((r) => r.base);
  const L = [`# ${record.project}/${record.id}`, '',
    f.integrated && f.integrated.tip === f.tip ? `Outcome: landed ${f.tip} into ${record.base}.` : `Outcome: not landed; state ${f.state}. Next: ${f.next}.`,
  ];
  if (f.waitingOnOwner) L.push('', `Waiting on owner: ${f.waitingOnOwner.decision} at ${f.waitingOnOwner.stop}`, quote(f.waitingOnOwner.body));

  L.push('', '## What is still risky', '');
  if (record.noHarm) L.push(`- No harm case: ${record.noHarm}`);
  tipResults.forEach((r, i) => { if (r && !passed(r)) L.push(`- Check fails at tip: ${entries[i].command} (${failure(r)})`); });
  if (f.checksCurrent && f.checks.problems?.length) L.push(`- Check record at tip is not clean: ${f.checks.problems.join('; ')}`);
  if (f.landChecks?.problems?.length) L.push(`- Land check record at tip is not clean: ${f.landChecks.problems.join('; ')}`);
  if (!f.tip) L.push('- Not verified: the task tip is unknown, so acceptance, checks and review at the tip were not computed.');
  else if (!f.acc) L.push(`- Not verified: acceptance at ${f.tip} was not computed.`);
  for (const p of new Set([...(f.problems || []), ...(f.acc?.problems || []), ...(f.notes || [])])) L.push(`- Not verified: ${p}`);
  const attempts = f.runs.filter((r) => r.name.endsWith('review') && r.end && r.end.outcome !== 'completed');
  if (attempts.length) L.push(`- Review attempts without a verdict: ${attempts.map((r) => `${r.name} (${reviewNotStarted(r) ? 'did not start' : r.end.outcome})`).join(', ')}; see How it was checked.`);
  for (const r of f.runs.filter((r) => r.name.endsWith('review'))) {
    for (const n of r.end?.findings || []) if (n.cls === 'SHOULD' || n.cls === 'NOTE') L.push(`- ${r.name} ${n.cls}: ${n.text}`);
  }
  // Preserve the full call, not a truncated matching line: its rationale or MUST may span lines.
  for (const d of f.decisions.filter((d) => d.by === 'lead' && String(d.body || '').split('\n').some((l) => SET_ASIDE.test(l)))) L.push('', `MUSTs set aside by Lead at ${d.stop}; revision ${d.tip}:`, quote(d.body));
  L.push(`- Commits outside builder runs: ${(f.commitsOutsideBuilds || []).join(', ') || (!f.tip || f.state === 'unknown' ? 'not verified' : 'none')}`);
  const budgets = f.events.filter((e) => e.kind === 'budget');
  L.push(`- Budget changes: ${budgets.length ? `${budgets.length}, quoted below` : 'none'}`);
  for (const e of budgets) L.push(quote(JSON.stringify(e)));
  for (const e of f.events.filter((e) => e.problem || e.kind === 'base-gate')) L.push('', quote(JSON.stringify(e)));

  if (f.leadDiagnostics?.length) {
    L.push('', '### Lead CLI diagnostics (stderr, not Lead text or decisions; check for sign-in warnings)');
    for (const file of f.leadDiagnostics) L.push(`- ${file}`);
  }

  L.push('', '## What changed', '', `Range: ${f.from}..${f.tip || '(unknown)'}`, '', f.commits || '(no commits recorded in range)', '', 'Files changed:', f.files || '(none available)');

  L.push('', '## Outcomes and evidence', '', `Check results at tip: ${f.tip || '(unknown)'}. Harm cases are base-gate evidence, not tip runs.`);
  const outcomes = record.outcomes ?? [];
  // A reference is a complete command, not a prefix or a word in another command.
  const references = (o) => {
    const cell = String(o.evidence ?? '').trim();
    return new Set([cell, ...Array.from(cell.matchAll(/(`+)([^`]*?)\1/g), (m) => m[2].trim())]);
  };
  const bound = (o, command) => references(o).has(command);
  const checkLine = (i) => `- Check ${entries[i].command} — ${status(tipResults[i])}; revision ${f.tip || '?'}${tipResults[i]?.log ? `; ${tipResults[i].log}` : ''}`;
  const harmLine = (command) => {
    const h = f.harms?.results?.find((r) => r.command === command);
    return `- Harm ${command} — ${h ? `exit ${h.exit}${h.timedOut ? ', timed out' : ''}; ${h.log}` : 'not recorded'}; base ${record.baseRev}`;
  };
  function showClaims(claims, required = true) {
    for (const c of claims) L.push(`- Claim: ${c.claim} — ${c.cite}${c.copiedFrom ? `; copiedFrom ${c.copiedFrom}` : ''}; sha256 ${c.sha256}; ${c.tip ? `tip ${c.tip}` : 'revision unknown'}${c.stale ? '; stale' : ''}; ${c.at}${c.unavailable ? '; cited file missing or unreadable' : c.changed ? '; cited file changed since the claim' : ''}`);
    if (!required) return;
    if (!claims.length) L.push('- no evidence cited — not verified');
    else if (!claims.some((c) => c.current)) L.push('- No current citation. Refresh the evidence for this revision.');
  }
  if (outcomes.length || f.promises?.length) L.push('Citation coverage checks the revision and file hash. Assess each claim against the cited contents.');
  for (const o of outcomes) {
    L.push('', `### ${o.id}: ${o.words}`);
    const checkIds = entries.flatMap((e, i) => bound(o, e.command) ? [i] : []);
    const harms = (record.harmCases ?? []).filter((c) => bound(o, c));
    for (const i of checkIds) L.push(checkLine(i));
    for (const c of harms) L.push(harmLine(c));
    if (!checkIds.length && !harms.length) L.push('- No declared checks or harm cases bound to this outcome.');
    showClaims((f.claims ?? []).filter((c) => c.outcome === o.id));
  }
  if (f.noClaim?.length) L.push('', `no claim: ${f.noClaim.join(', ')}`);
  if (!outcomes.length) L.push('', '(no outcomes recorded)');
  for (const p of f.promises ?? []) {
    L.push('', `### Promise: ${p.text}`);
    if (p.cut) L.push(`- Cut: ${p.reason}`);
    showClaims(p.claims, !p.cut);
  }
  L.push('', '### Checks not bound to an outcome');
  const unboundChecks = entries.flatMap((e, i) => outcomes.some((o) => bound(o, e.command)) ? [] : [i]);
  const unboundHarms = (record.harmCases ?? []).filter((c) => !outcomes.some((o) => bound(o, c)));
  for (const i of unboundChecks) L.push(checkLine(i));
  for (const c of unboundHarms) L.push(harmLine(c));
  if (!unboundChecks.length && !unboundHarms.length) L.push('(none)');

  L.push('', '## What was looked at', '');
  if (f.lookedAt?.length) L.push('Freshness comes from file names only, not file contents or whether a file supports a claim.');
  for (const e of f.lookedAt ?? []) L.push(`- ${e.path} — ${e.freshness}; ${e.review}; reviewed revision ${e.revision}`);
  if (!f.lookedAt?.length) L.push('(no kept evidence from an acceptance-covered review)');

  L.push('', '## How it was checked', '', `Verification target: ${f.tip || '(unknown)'}`);
  for (const [i, { command, role }] of entries.entries()) {
    const result = tipResults[i];
    const base = baseResults[i];
    let line = `- ${command} — ${status(result)}; revision ${f.tip || '?'}; duration ${result?.durationMs ?? '?'} ms; ${role === 'done' ? 'done check' : 'suite check'}${result?.reusedFrom ? `; reused from ${result.reusedFrom.record} (revision ${result.reusedFrom.revision}, tree ${result.reusedFrom.tree}, ran ${result.reusedFrom.ranAt})` : ''}`;
    // A done check proves something only if it failed at base for the right reason; show that reason.
    if (role === 'done') line += `; at base ${f.baseChecks?.revision || record.baseRev}: ${base ? status(base) : 'not recorded'}`;
    L.push(line);
    if (base?.reusedFrom) L.push(`- Base check ${base.command} — reused pass at ${f.baseChecks.revision}; duration ${base.durationMs} ms; from ${base.reusedFrom.record} (revision ${base.reusedFrom.revision}, tree ${base.reusedFrom.tree}, ran ${base.reusedFrom.ranAt}).`);
  }
  if (record.harmCases?.length || record.acceptCases?.length) L.push('', '### Harm cases (base gate)');
  for (const [role, commands, results] of [['Harm', record.harmCases, f.harms?.results], ['Accept', record.acceptCases, f.harms?.acceptResults]]) for (const [i, command] of (commands ?? []).entries()) {
    const h = results?.[i]?.command === command ? results[i] : null;
    L.push(`- ${role} ${command} — ${h ? `exit ${h.exit}${h.timedOut ? ', timed out' : ''}; ${h.log}` : 'not recorded'}`);
    if (h) L.push(quote(h.tail));
  }
  if (record.pins) {
    L.push('', '### Pinned check files');
    for (const pin of record.pins) L.push(`- ${pin.path} — sha256 ${pin.sha256}; ${pin.source}`);
    for (const e of f.events.filter((e) => e.kind === 'check-change')) L.push('', 'Check change:', quote(JSON.stringify(e)));
  }
  if (f.review) L.push(`Review: ${f.acc.review.verdict} (${f.review.name}); reviewed revision ${f.review.end.revision}; ${f.review.end.revision === f.tip ? 'at target tip' : 'computed-merge coverage only, not a review of the target tip'}.`, '', quote(text(path.join(f.review.dir, 'review.md'))));
  else {
    L.push('Review: none verified at tip (no review coverage).');
    if (f.recordedReview) L.push(`Recorded verdict: ${f.recordedReview.end.verdict || 'unreadable'} (${f.recordedReview.name}); revision ${f.tip}; NOT verified acceptance evidence (see What is still risky).`);
  }
  if (attempts.length) {
    L.push('', 'Review attempts without a verdict:');
    for (const r of attempts) {
      L.push(reviewNotStarted(r)
        ? `- ${r.name}: did not start (infrastructure: ${notStartedStage(r)} failed); revision ${r.end.revision || r.run?.revision || '?'}; not counted toward the review budget or the two-failure stop. Error: ${r.end.error}`
        : `- ${r.name}: started and did not complete (${r.end.outcome}); revision ${r.end.revision || r.run?.revision || '?'}; counts toward the two-failure stop.`);
    }
  }
  L.push('', '### Lead calls and owner answers');
  for (const d of f.decisions) L.push('', `${d.by}: ${d.decision || 'answer'}; stop ${d.stop || '-'}; revision ${d.tip || '-'}; ${d.at || ''}`, quote(d.body ?? d.text ?? JSON.stringify(d)));
  if (!f.decisions.length) L.push('(none)');
  // Keep historical evidence explicitly separate from current verification, preserving Probe lines,
  // code-only answers, and SHOULD/NOTE/MUST details even when a later repair supersedes the review.
  for (const r of f.runs.filter((r) => r.name.endsWith('review') && r.name !== f.review?.name)) L.push('', `### Historical review ${r.name}; revision ${r.end?.revision || r.run?.revision || '?'} — NOT current verification`, quote(text(path.join(r.dir, 'review.md'))));
  // Quoted once and whole, so unknown report formats and multiline omissions or open questions
  // survive; last, because self-report is not verification and must not crowd the risk section.
  L.push('', '## Builder reports (self-reports, not verification)');
  for (const r of builds) {
    const b = f.builds?.find((b) => b.name === r.name);
    L.push('', `### build ${r.name}: ${r.end?.outcome || 'no end record'}, ${b?.builderCommits ?? 'unknown'} builder commit(s)`, quote(text(path.join(r.dir, 'report.md'))));
  }
  if (!builds.length) L.push('', '(none)');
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
