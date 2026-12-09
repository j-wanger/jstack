// Facts for the owner's report, read from records and git, never from an agent's memory. The Front
// turns these into at most five lines: verdict, level-A calls, what was not verified, test-file and
// budget changes, and a link plus "reflect?".
import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { git, listRuns, readJsonl, readJsonOrNull } from './store.mjs';
import { acceptance, budgetEvents, deriveStatus, nudgeNote } from './status.mjs';
import { readDecisions } from './lead.mjs';
import { buildsUsed, reviewsUsed } from './runs.mjs';
import { doneChecks } from './task-checks.mjs';
import { classifyBuilds } from './build-class.mjs';
import { claimFacts, evidenceRevision, lookedAt } from './claims.mjs';

// Test paths across common layouts. A heuristic for a visible count, not a gate.
const TEST_PATH = /(^|\/)(tests?|__tests__|spec|specs)\/|(\.|_|-)(test|spec)s?\.[a-z0-9]+$|(^|\/)test_[^/]+\.py$/i;
// Xcode targets (`BBGeekTests/`) and files (`ParserTests.swift`). Case-sensitive, so `Contests/` is not one.
const XCODE_TEST_PATH = /(^|\/)[A-Za-z0-9_]*Tests\/|Tests\.swift$/;
export const isTestPath = (p) => TEST_PATH.test(p) || XCODE_TEST_PATH.test(p);

// A Lead line that sets a MUST aside; tolerates the bullet, numbering and bold a Lead copies from lead.md.
export const SET_ASIDE = /^[\s>*_-]*(?:\d+\.\s*)?\**\s*(DISPUTE|STRIKE)\b/;
const SET_ASIDE_LEAD = /^[\s>*_-]*(?:\d+\.\s*)?\**\s*/;

export function report(ctx) {
  const { record, paths } = ctx;
  const s = deriveStatus(ctx);
  const tip = evidenceRevision(ctx);
  // Status stops early once integrated; the report still shows the evidence the land rested on.
  const acc = s.acceptance ?? (tip ? acceptance(ctx, tip) : null);
  const runs = listRuns(paths);
  const { used, nudgeExempt } = buildsUsed(runs, record);
  const budget = s.budget ?? { builds: `${used}/${record.budget.maxBuilds}`, reviews: `${reviewsUsed(runs)}/${record.budget.maxReviews}`, nudgeExempt };
  const out = {
    task: s.task, state: s.state, next: s.next, tip, base: record.base, baseRev: record.baseRev,
    title: (readFileSync(paths.brief, 'utf8').split('\n').find((l) => l.trim()) ?? '').replace(/^#+\s*/, ''),
    playbook: record.playbook ? `${record.playbook.name} @ ${record.playbook.sha256.slice(0, 12)}${record.playbook.uncommitted ? ' (uncommitted)' : ''}` : null,
    harmCases: record.harmCases ?? [], acceptCases: record.acceptCases ?? [],
    harms: readJsonOrNull(path.join(paths.dir, 'harm.json')), noHarm: record.noHarm,
    review: acc?.review ?? null, checks: acc?.checks ?? null, doneChecks: doneChecks(record),
    integrated: s.integrated ?? null, notes: s.notes, problems: acc?.problems ?? [],
    records: paths.dir, sessionSwitches: s.sessionSwitches ?? [],
    outcomes: record.outcomes ?? [], claims: claimFacts(paths, tip),
    lookedAt: lookedAt(acc?.reviewCovered ? runs.find((r) => r.name === acc.review?.run) : null),
    builds: classifyBuilds(runs, record).map(({ builderCommitShas, nudgeExempt, ...b }) => b),
  };
  // CLI diagnostics are not Lead reasoning. Surface their record paths separately, even
  // for unusable calls that never entered decisions.jsonl. Do not quote stderr as agent text.
  out.leadDiagnostics = [];
  const leadRoot = path.join(paths.dir, 'lead');
  let leadDirs = [];
  try { leadDirs = readdirSync(leadRoot).sort(); } catch { /* no Lead calls yet */ }
  for (const dir of leadDirs) {
    const file = path.join(leadRoot, dir, 'stderr.log');
    try { if (statSync(file).size) out.leadDiagnostics.push(file); } catch { /* older record */ }
  }
  const log = readDecisions(paths);
  const leads = log.filter((d) => d.by === 'lead');
  const stopLeads = leads.filter((d) => d.stop !== 'pre-review');
  const preReview = leads.filter((d) => d.stop === 'pre-review');
  out.lead = { calls: leads.length, byDecision: Object.fromEntries(['BUILD', 'REVIEW', 'PARK', 'STOP'].map((k) => [k, stopLeads.filter((d) => d.decision === k).length])), preReview: preReview.length };
  const seen = new Set();
  out.reviewNotes = runs.filter((r) => r.name.endsWith('review') && r.end?.outcome === 'completed')
    .flatMap((r) => (r.end.findings ?? []).filter((f) => f.cls !== 'MUST').map((f) => ({ run: r.name, ...f })))
    .filter((f) => { const k = `${f.cls}:${f.text.toLowerCase().replace(/\W+/g, ' ').trim()}`; if (seen.has(k)) return false; seen.add(k); return true; });
  out.leadSetAside = leads.filter((d) => d.stop === 'send-back').flatMap((d) => d.body.split('\n').filter((l) => SET_ASIDE.test(l)).map((l) => ({ tip: String(d.tip).slice(0, 12), text: l.replace(SET_ASIDE_LEAD, '').trim().slice(0, 300) })));
  const last = log.at(-1);
  out.waitingOnOwner = last?.by === 'lead' && (last.decision === 'PARK' || last.decision === 'STOP') ? { decision: last.decision, stop: last.stop, body: last.body } : null;
  out.ownerAnswers = log.filter((d) => d.by === 'owner').map((d) => ({ at: d.at, text: d.text }));
  // Lower bound: the base this task's commits sit on now (after a rebase or a land), not the start base.
  const baseHead = git(record.repo, ['rev-parse', `refs/heads/${record.base}`], { allowFail: true }).stdout?.trim();
  const from = s.integrated?.previousBaseHead || (tip && baseHead ? git(record.repo, ['merge-base', tip, baseHead], { allowFail: true }).stdout?.trim() : null) || record.baseRev;
  const builds = runs.filter((r) => r.name.endsWith('build'));
  const lastBuild = builds.at(-1);
  if (lastBuild?.end?.outcome === 'no-progress' || (out.builds.find((b) => b.name === lastBuild?.name)?.class === 'partial-progress' && ['ceiling', 'stalled'].includes(lastBuild?.end?.outcome))) out.buildStop = { outcome: 'no-progress', reason: lastBuild.end.reason ?? null };
  out.lastBuildReport = lastBuild ? `${lastBuild.dir}/report.md` : null;
  // Calls migrating to whoever holds a shell: commits no builder run made (design failure mode 4).
  // A build without an end record (running, interrupted, failed in supervise) owns startTip..endTip or the current tip.
  const byBuilder = new Set(builds.flatMap((r) => r.end?.commits ?? (r.run?.startTip ? (git(record.repo, ['rev-list', `${r.run.startTip}..${r.end?.endTip ?? tip}`], { allowFail: true }).stdout ?? '').split('\n').filter(Boolean) : [])));
  const inRange = tip && tip !== from ? (git(record.repo, ['rev-list', `${from}..${tip}`], { allowFail: true }).stdout ?? '').split('\n').filter(Boolean) : [];
  const byDrive = new Set(readJsonl(paths.events).filter((e) => e.kind === 'base-merged').map((e) => e.merge));
  out.commitsOutsideBuilds = inRange.filter((c) => !byBuilder.has(c) && !byDrive.has(c));
  out.tests = { added: [], deleted: [], modified: [], commitsAddingTests: 0, withOrigin: 0 };
  if (tip && tip !== from) {
    const r = git(record.repo, ['diff', '--name-status', '--no-renames', `${from}..${tip}`], { allowFail: true });
    for (const line of (r.stdout ?? '').split('\n').filter(Boolean)) {
      const [st, file] = line.split('\t');
      if (!isTestPath(file)) continue;
      (st === 'A' ? out.tests.added : st === 'D' ? out.tests.deleted : out.tests.modified).push(file);
    }
    const commits = (git(record.repo, ['rev-list', `${from}..${tip}`], { allowFail: true }).stdout ?? '').split('\n').filter(Boolean);
    for (const c of commits) {
      const files = (git(record.repo, ['diff-tree', '--no-commit-id', '--name-status', '-r', '--root', c], { allowFail: true }).stdout ?? '').split('\n');
      if (!files.some((l) => l.startsWith('A\t') && isTestPath(l.slice(2)))) continue;
      out.tests.commitsAddingTests++;
      if (/^Origin:\s*\S/m.test(git(record.repo, ['log', '-1', '--format=%B', c], { allowFail: true }).stdout ?? '')) out.tests.withOrigin++;
    }
  }
  out.budgetEvents = budgetEvents(paths);
  out.budget = budget;
  const finished = s.state === 'integrated' || s.state === 'accepted';
  out.reflect = !finished || out.ownerAnswers.length > 0 || out.commitsOutsideBuilds.length > 0 || out.lead.byDecision.PARK > 0 || out.lead.byDecision.STOP > 0 || preReview.some((d) => d.decision === 'PARK' || d.decision === 'STOP');
  return out;
}

export function formatReport(r) {
  const L = [];
  L.push(`${r.task}: ${r.state.toUpperCase()} — ${r.title}`);
  if (r.integrated) L.push(`  landed ${r.integrated.tip.slice(0, 12)} into ${r.base}`);
  else L.push(`  tip ${r.tip?.slice(0, 12) ?? '?'}; next: ${r.next}`);
  L.push(`  review: ${r.review ? `${r.review.verdict} (${r.review.run})` : 'none at tip'}; checks: ${r.checks ? (r.checks.pass ? 'pass' : 'FAIL') : 'none at tip'}${r.playbook ? `; playbook ${r.playbook}` : ''}`);
  if (r.noHarm) L.push(`  no-harm (still risky): ${r.noHarm}`);
  for (const [role, commands, results] of [['harm', r.harmCases, r.harms?.results], ['accept', r.acceptCases, r.harms?.acceptResults]]) for (const [i, command] of (commands ?? []).entries()) {
    const h = results?.[i]?.command === command ? results[i] : null;
    L.push(`  ${role}: ${command} — ${h ? `exit ${h.exit}; ${h.log}\n${String(h.tail ?? '').split('\n').map((line) => `      | ${line}`).join('\n')}` : 'not recorded'}`);
  }
  for (const o of r.outcomes ?? []) {
    const claims = (r.claims ?? []).filter((c) => c.outcome === o.id);
    L.push(`  outcome ${o.id}: ${o.words}${claims.length ? '' : ' — not verified (no evidence cited)'}`);
    for (const c of claims) L.push(`    claim: ${c.claim} — ${c.cite}${c.changed ? ' (cited file changed since the claim)' : ''}; ${c.tip ? `tip ${c.tip}` : 'revision unknown'}${c.stale ? '; stale' : ''}; ${c.at}`);
  }
  for (const e of r.lookedAt ?? []) L.push(`  looked at: ${e.path} — ${e.freshness} (names only; ${e.review}, revision ${e.revision})`);
  L.push(`  done checks: ${r.doneChecks.map((c) => `\`${c}\``).join(', ')}`);
  L.push(`  Lead calls: ${r.lead.calls} (${Object.entries(r.lead.byDecision).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(', ') || 'none'}${r.lead.preReview ? `; pre-review ${r.lead.preReview}` : ''}); owner answers: ${r.ownerAnswers.length}`);
  for (const file of r.leadDiagnostics ?? []) L.push(`  Lead CLI diagnostics (stderr; not a decision; check for sign-in warnings): ${file}`);
  for (const a of r.ownerAnswers) L.push(`    owner ${a.at}: ${a.text}`);
  if (r.waitingOnOwner) L.push(`  WAITING ON YOU (${r.waitingOnOwner.decision} at ${r.waitingOnOwner.stop}):\n${r.waitingOnOwner.body.split('\n').map((l) => `    ${l}`).join('\n')}`);
  L.push(`  test files: +${r.tests.added.length} -${r.tests.deleted.length} ~${r.tests.modified.length}; commits adding tests: ${r.tests.commitsAddingTests}, with Origin: ${r.tests.withOrigin}`);
  if (r.tests.added.length) L.push(`    added: ${r.tests.added.join(', ')}`);
  if (r.tests.deleted.length) L.push(`    deleted: ${r.tests.deleted.join(', ')}`);
  if (r.tests.modified.length) L.push(`    modified: ${r.tests.modified.join(', ')}`);
  L.push(`  budget used: builds ${r.budget?.builds ?? '?'}${nudgeNote(r.budget)}, reviews ${r.budget?.reviews ?? '?'}; budget changes (next run only): ${r.budgetEvents.length ? r.budgetEvents.map((e) => `${JSON.stringify(e.before)}→${JSON.stringify(e.after)} "${e.reason}"`).join('; ') : 'none'}`);
  for (const b of r.builds ?? []) L.push(`  build ${b.name}: ${b.class}, charge ${b.charge}, ${b.builderCommits} builder commit(s)`);
  L.push(`  commits outside builder runs: ${r.commitsOutsideBuilds.length}${r.commitsOutsideBuilds.length ? ` (${r.commitsOutsideBuilds.map((c) => c.slice(0, 12)).join(', ')})` : ''}`);
  if (r.reviewNotes?.length) { L.push(`  review notes (SHOULD/NOTE, not sent to the builder): ${r.reviewNotes.length}`); for (const f of r.reviewNotes.slice(0, 10)) L.push(`    ${f.run} ${f.cls}${f.n ? ` ${f.n}` : ''}: ${f.text}`); }
  if (r.leadSetAside?.length) { L.push(`  MUSTs the Lead disputed or struck: ${r.leadSetAside.length}`); for (const d of r.leadSetAside.slice(0, 10)) L.push(`    ${d.tip} ${d.text}`); }
  if (r.buildStop) L.push(`  last build: ${r.buildStop.outcome}${r.buildStop.reason ? ` (${r.buildStop.reason})` : ''}`);
  if (r.lastBuildReport) L.push(`  last build report (its choices and open questions): ${r.lastBuildReport}`);
  for (const p of r.problems) if (r.state !== 'integrated') L.push(`  not verified: ${p}`);
  for (const n of r.notes) L.push(`  note: ${n}`);
  L.push(`  records: ${r.records}${r.reflect ? '\n  reflect? yes (corrected, parked, or stopped without acceptance)' : ''}`);
  return L.join('\n');
}
