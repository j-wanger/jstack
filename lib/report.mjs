// Owner report derived from records and git, never an agent's memory. report() gathers the facts
// for --json and SUMMARY; ownerReport() prints five lines plus the SUMMARY path, relayed verbatim.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { git, listRuns, readJsonl, readJsonOrNull } from './store.mjs';
import { acceptance, budgetEvents, deriveStatus, landedAt, checkEvidence, revisionCases } from './status.mjs';
import { heldSuite, readDecisions, standingCall, stopFor } from './lead.mjs';
import { buildsUsed, reviewsUsed } from './runs.mjs';
import { caseText } from './done-cases.mjs';
import { doneChecks } from './task-checks.mjs';
import { buildFacts } from './build-class.mjs';
import { claimFacts, evidenceRevision, lookedAt } from './claims.mjs';
import { reviewDispositions } from './review-dispositions.mjs';
import { HARMS } from './continuity.mjs';

// Test paths across common layouts. A heuristic for a visible count, not a gate.
const TEST_PATH = /(^|\/)(tests?|__tests__|spec|specs)\/|(\.|_|-)(test|spec)s?\.[a-z0-9]+$|(^|\/)test_[^/]+\.py$/i;
// Xcode targets (`BBGeekTests/`) and files (`ParserTests.swift`). Case-sensitive, so `Contests/` is not one.
const XCODE_TEST_PATH = /(^|\/)[A-Za-z0-9_]*Tests\/|Tests\.swift$/;
export const isTestPath = (p) => TEST_PATH.test(p) || XCODE_TEST_PATH.test(p);

// Legacy syntax for readers of old logs. Neither marker is evidence of a waiver.
export const SET_ASIDE = /^[\s>*_-]*(?:\d+\.\s*)?\**\s*(DISPUTE|STRIKE)\b/;

/** Git-only facts remain available even when the status records cannot be read. */
function changeFacts(record, tip, from) {
  const changes = { from, commits: 0, files: [] };
  const tests = { added: [], deleted: [], modified: [], commitsAddingTests: 0, withOrigin: 0 };
  if (!tip || tip === from) return { changes, tests };
  const commits = (git(record.repo, ['rev-list', `${from}..${tip}`], { allowFail: true }).stdout ?? '').split('\n').filter(Boolean);
  changes.commits = commits.length;
  changes.files = (git(record.repo, ['diff', '--name-only', '--no-renames', `${from}..${tip}`], { allowFail: true }).stdout ?? '').split('\n').filter(Boolean);
  const r = git(record.repo, ['diff', '--name-status', '--no-renames', `${from}..${tip}`], { allowFail: true });
  for (const line of (r.stdout ?? '').split('\n').filter(Boolean)) {
    const [st, file] = line.split('\t');
    if (!isTestPath(file)) continue;
    (st === 'A' ? tests.added : st === 'D' ? tests.deleted : tests.modified).push(file);
  }
  for (const c of commits) {
    const files = (git(record.repo, ['diff-tree', '--no-commit-id', '--name-status', '-r', '--root', c], { allowFail: true }).stdout ?? '').split('\n');
    if (!files.some((l) => l.startsWith('A\t') && isTestPath(l.slice(2)))) continue;
    tests.commitsAddingTests++;
    if (/^Origin:\s*\S/m.test(git(record.repo, ['log', '-1', '--format=%B', c], { allowFail: true }).stdout ?? '')) tests.withOrigin++;
  }
  return { changes, tests };
}
const baseHeadOf = (record) => git(record.repo, ['rev-parse', `refs/heads/${record.base}`], { allowFail: true }).stdout?.trim();
const mergeBase = (record, tip, baseHead) => (tip && baseHead ? git(record.repo, ['merge-base', tip, baseHead], { allowFail: true }).stdout?.trim() : null) || record.baseRev;

/** Strict for JSON and SUMMARY; only the text view may retain per-line read errors. */
export function report(ctx, { partial = false } = {}) {
  const { record, paths } = ctx;
  const errors = {};
  let decisions = null;
  try { decisions = readDecisions(paths); } catch (error) { if (!partial) throw error; errors.decisions = error.message; }
  let s;
  // The text report derives the hold itself, inside its partial boundary below.
  try { s = deriveStatus(ctx, { holds: !partial && !errors.decisions }); } catch (error) {
    if (!partial) throw error;
    errors.status = error.message;
    const out = { task: `${record.project}/${record.id}`, errors };
    try {
      const tip = evidenceRevision(ctx);
      const baseHead = baseHeadOf(record);
      // Landing evidence is independent of events.jsonl; the live base already contains the tip.
      const integrated = readJsonOrNull(paths.integrated);
      const landed = landedAt(record, integrated, tip, baseHead);
      if (landed && !integrated.previousBaseHead) throw new Error(`${paths.integrated} has no pre-land base head`);
      const from = landed ? integrated.previousBaseHead : mergeBase(record, tip, baseHead);
      git(record.repo, ['rev-parse', '--verify', `${from}^{commit}`]);
      Object.assign(out, changeFacts(record, tip, from));
    }
    catch (e) { errors.changed = e.message; }
    return out;
  }
  const tip = evidenceRevision(ctx);
  // Status stops early once integrated; the report still shows the evidence the land rested on.
  let acc = null;
  let landChecks = null;
  let doneCases = null;
  try {
    acc = (s.tip === tip && s.acceptance) || (tip ? acceptance(ctx, tip) : null);
    landChecks = s.tip === tip ? s.landChecks ?? null : checkEvidence(ctx, tip, true);
    doneCases = s.tip === tip ? s.doneCases : revisionCases(ctx, tip, landChecks);
  } catch (error) {
    if (!partial) throw error;
    errors.checks = error.message;
  }
  const runs = listRuns(paths);
  const { used } = buildsUsed(runs);
  const budget = s.budget ?? { builds: `${used}/${record.budget.maxBuilds}`, reviews: `${reviewsUsed(runs)}/${record.budget.maxReviews}` };
  const out = {
    task: s.task, state: s.state, next: s.next, tip, base: record.base, baseRev: record.baseRev, activeRun: s.activeRun?.name ?? null,
    ...(!partial ? { title: (readFileSync(paths.brief, 'utf8').split('\n').find((l) => l.trim()) ?? '').replace(/^#+\s*/, '') } : {}),
    playbook: record.playbook ? `${record.playbook.name} @ ${record.playbook.sha256.slice(0, 12)}${record.playbook.uncommitted ? ' (uncommitted)' : ''}` : null,
    harmCases: record.harmCases ?? [], acceptCases: record.acceptCases ?? [],
    harms: readJsonOrNull(path.join(paths.dir, 'harm.json')), noHarm: record.noHarm,
    ...(s.commands ? { commands: s.commands } : {}), ...(record.landChecks?.length ? { landCheckCommands: record.landChecks, landChecks } : {}),
    doneCases,
    review: acc?.review ?? null, checks: acc?.checks ?? null, doneChecks: doneChecks(record),
    integrated: s.integrated ?? null, notes: s.notes, problems: acc?.problems ?? [],
    records: paths.dir, sessionSwitches: s.sessionSwitches ?? [],
    outcomes: record.outcomes ?? [],
    promises: (record.promises ?? []).map((p) => ({ ...p, claims: [] })),
    lookedAt: lookedAt(acc?.reviewCovered ? runs.find((r) => r.name === acc.review?.run) : null),
    builds: buildFacts(runs, record),
  };
  try { out.claims = claimFacts(paths, tip); } catch (error) {
    if (!partial) throw error;
    errors.claims = error.message;
  }
  if (out.claims) {
    // Keep the historical absence fields. A citation covers this revision only if its bytes still match.
    out.noClaim = out.outcomes.filter((o) => !out.claims.some((c) => c.outcome === o.id)).map((o) => o.id);
    for (const p of out.promises) p.claims = out.claims.filter((c) => c.promise === p.text);
    out.noPromiseClaim = out.promises.filter((p) => !p.cut && !p.claims.length).map((p) => p.text);
    const outcomes = out.outcomes.filter((o) => !out.claims.some((c) => c.outcome === o.id && c.current)).map((o) => o.id);
    const promises = out.promises.filter((p) => !p.cut && !p.claims.some((c) => c.current)).map((p) => p.text);
    out.needsCitation = { outcomes, promises };
    if ((outcomes.length || promises.length) && (out.integrated || /^none\b/.test(out.next))) {
      const kinds = [outcomes.length && 'outcome', promises.length && 'promise'].filter(Boolean).join(' and ');
      out.next = `record ${kinds} claims with \`jstack claim ${out.task}\``;
    }
  }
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
  const log = decisions ?? [];
  const leads = log.filter((d) => d.by === 'lead');
  const stopLeads = leads.filter((d) => d.stop !== 'pre-review');
  const preReview = leads.filter((d) => d.stop === 'pre-review');
  out.lead = { calls: leads.length, byDecision: Object.fromEntries(['BUILD', 'REVIEW', 'PARK', 'STOP'].map((k) => [k, stopLeads.filter((d) => d.decision === k).length])), preReview: preReview.length };
  const seen = new Set();
  out.reviewNotes = runs.filter((r) => r.name.endsWith('review') && r.end?.outcome === 'completed')
    .flatMap((r) => (r.end.findings ?? []).filter((f) => f.cls !== 'MUST').map((f) => ({ run: r.name, ...f })))
    .filter((f) => { const k = `${f.cls}:${f.text.toLowerCase().replace(/\W+/g, ' ').trim()}`; if (seen.has(k)) return false; seen.add(k); return true; });
  out.reviewDispositions = reviewDispositions(runs, leads, tip, acc?.reviewCovered ? acc.review.run : null);
  out.leadSetAside = out.reviewDispositions.filter(f => f.action === 'WAIVE')
    .map(f => ({ run: f.run, n: f.n, tip: f.revision.slice(0, 12), text: f.instructions[0] }));
  // Match the stop drive reaches now, not merely the last call's historical stop.
  let standing = null;
  if (!errors.decisions && s.tip && !s.activeRun && !['accepted', 'integrated'].includes(s.state)) try {
    standing = heldSuite(ctx, s.tip, s.baseHead);
    if (!standing && s.state === 'base-moved') {
      // A standing base-conflict call binds both immutable heads, so its conflict remains valid.
      // Do not invoke stopFor's merge-tree --write-tree path from this read-only report.
      standing = standingCall(paths, s.tip, 'pre-review', s.baseHead)
        ?? standingCall(paths, s.tip, 'base-conflict', s.baseHead);
    } else if (!standing && s.state === 'ready-for-review') {
      const firstRound = !runs.some((r) => r.name.endsWith('review') && r.end?.outcome === 'completed');
      if (s.acceptance?.checks && firstRound) {
        let brief = '';
        try { brief = readFileSync(paths.brief, 'utf8'); } catch (error) {
          if (!partial) throw error;
          errors.brief = error.code ? `${paths.brief}: ${error.message}` : error.message;
        }
        if (HARMS.test(brief)) standing = standingCall(paths, s.tip, 'pre-review', s.baseHead);
      }
    } else if (!standing) {
      // Classify without reading payload-only logs or bounding kept images.
      const stop = stopFor(ctx, s, { payload: false });
      if (stop) standing = standingCall(paths, s.tip, stop.kind, s.baseHead);
    }
  } catch (error) {
    // The hold is the outcome and next lines' business; other lines stay derived.
    if (!partial) throw error;
    errors.hold = error.message;
  }
  out.waitingOnOwner = standing ? { decision: standing.decision, stop: standing.stop, body: standing.body } : null;
  out.ownerAnswers = log.filter((d) => d.by === 'owner').map((d) => ({ at: d.at, text: d.text }));
  // Lower bound: the base this task's commits sit on now (after a rebase or a land), not the start base.
  const from = s.integrated?.previousBaseHead || mergeBase(record, tip, baseHeadOf(record));
  const builds = runs.filter((r) => r.name.endsWith('build'));
  const lastBuild = builds.at(-1);
  if (['no-progress', 'ceiling', 'stalled'].includes(lastBuild?.end?.outcome)) out.buildStop = { outcome: 'no-progress', reason: lastBuild.end.reason ?? null };
  out.lastBuildReport = lastBuild ? `${lastBuild.dir}/report.md` : null;
  // Calls migrating to whoever holds a shell: commits no builder run made (design failure mode 4).
  // A build without an end record (running, interrupted, failed in supervise) owns startTip..endTip or the current tip.
  const byBuilder = new Set(builds.flatMap((r) => r.end?.commits ?? (r.run?.startTip ? (git(record.repo, ['rev-list', `${r.run.startTip}..${r.end?.endTip ?? tip}`], { allowFail: true }).stdout ?? '').split('\n').filter(Boolean) : [])));
  const inRange = tip && tip !== from ? (git(record.repo, ['rev-list', `${from}..${tip}`], { allowFail: true }).stdout ?? '').split('\n').filter(Boolean) : [];
  const byDrive = new Set(readJsonl(paths.events).filter((e) => e.kind === 'base-merged').map((e) => e.merge));
  out.commitsOutsideBuilds = inRange.filter((c) => !byBuilder.has(c) && !byDrive.has(c));
  Object.assign(out, changeFacts(record, tip, from));
  out.budgetEvents = budgetEvents(paths);
  out.budget = budget;
  const finished = s.state === 'integrated' || s.state === 'accepted';
  if (partial) out.errors = errors;
  out.reflect = !finished || out.ownerAnswers.length > 0 || out.commitsOutsideBuilds.length > 0 || out.lead.byDecision.PARK > 0 || out.lead.byDecision.STOP > 0 || preReview.some((d) => d.decision === 'PARK' || d.decision === 'STOP');
  return out;
}

const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function changedLine(r) {
  const c = r.changes;
  const t = r.tests;
  const files = c.files.slice(0, 3).join(', ') + (c.files.length > 3 ? ', …' : '');
  const tests = t.added.length || t.deleted.length || t.modified.length || t.commitsAddingTests
    ? `; test files +${t.added.length} -${t.deleted.length} ~${t.modified.length}; commits adding tests: ${t.commitsAddingTests}, with Origin: ${t.withOrigin}` : '';
  return c.commits ? `${plural(c.commits, 'commit')}, ${plural(c.files.length, 'file')} since ${String(c.from).slice(0, 12)}: ${files}${tests}` : `nothing (no commit since ${String(c.from).slice(0, 12)})`;
}

/** Five lines, never cut, plus the SUMMARY path. The full facts remain in JSON and SUMMARY. */
export function ownerReport(r, summary) {
  const e = r.errors ?? {};
  const lost = e.status ?? e.decisions;
  if (e.status) {
    const not = `not derived: ${e.status}`;
    return [`outcome: ${not}`, `changed: ${e.changed ? `not derived: ${e.changed}` : changedLine(r)}`, `evidence: ${not}`, `risky: ${not}`, `next: ${not}`]
      .map(oneLine).concat(`summary: ${summary ?? 'not written (see warning)'}`).join('\n');
  }
  const tip12 = r.tip?.slice(0, 12) ?? '?';
  const wait = r.waitingOnOwner;
  const firstLine = (body) => String(body ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  const outcome = r.integrated ? `${r.task} landed ${r.integrated.tip.slice(0, 12)} into ${r.base}`
    : r.state === 'accepted' ? `${r.task} accepted at ${tip12}, not landed`
    : ['running', 'starting'].includes(r.state) ? `${r.task} running ${r.activeRun ?? '(run starting)'}`
    : wait ? `${r.task} ${wait.decision} by the Lead at ${wait.stop}: ${firstLine(wait.body)}`
    : `${r.task} not landed (${r.state})`;
  const changed = changedLine(r);
  const gaps = r.needsCitation ?? { outcomes: [], promises: [] };
  const refresh = gaps.outcomes.filter((id) => !r.noClaim.includes(id));
  const activePromises = (r.promises ?? []).filter((p) => !p.cut);
  const cutPromises = (r.promises ?? []).filter((p) => p.cut).length;
  const musts = r.reviewDispositions ?? [];
  const fixed = musts.filter(f => f.confirmation?.kind === 'fixed').length;
  const closed = musts.filter(f => f.confirmation?.kind === 'closed').length;
  const disputed = musts.filter(f => !f.confirmation && f.action === 'DISPUTE').length;
  const pending = musts.filter(f => !f.confirmation && f.action === 'FIX').length;
  const unclear = musts.filter(f => f.action === 'unclear').length;
  const evidence = `checks ${r.checks ? (r.checks.pass ? 'pass' : 'FAIL') : 'none'} at ${tip12}; review ${r.review ? `${r.review.verdict} (${r.review.run})` : 'none'}`
    + (fixed ? `; MUSTs confirmed fixed: ${fixed}` : '')
    + (closed ? `; MUSTs confirmed closed: ${closed}` : '')
    + (r.outcomes?.length || activePromises.length ? '; counting current citations only' : '')
    + (r.outcomes?.length ? `; outcomes with a cited claim ${r.outcomes.length - gaps.outcomes.length}/${r.outcomes.length}` : '')
    + (r.noClaim?.length ? `; no claim: ${r.noClaim.join(', ')}` : '')
    + (refresh.length ? `; refresh claim: ${refresh.join(', ')}` : '')
    + `; promises with a cited claim ${activePromises.length - gaps.promises.length}/${activePromises.length}`
    + (cutPromises ? `; cut: ${cutPromises}` : '')
    + gaps.promises.map((p) => `; ${r.noPromiseClaim.includes(p) ? 'no' : 'refresh'} claim: promise "${p}"`).join('')
    + (r.landCheckCommands?.length ? `; land checks ${r.landChecks ? (r.landChecks.pass ? 'pass' : 'FAIL') : 'none'} at ${tip12}` : '')
    + (r.commands ? `; commands: ${Object.entries(r.commands.totals).map(([name, c]) => `${name} ${c.total} (builds ${c.builds}, checks ${c.checks})`).join(', ')}` : '')
    + `; budget used: builds ${r.budget?.builds ?? '?'}, reviews ${r.budget?.reviews ?? '?'}`;
  const risks = [
    r.noHarm ? `no-harm: ${r.noHarm}` : null,
    r.reviewNotes?.length ? `review notes: ${r.reviewNotes.length}` : null,
    r.leadSetAside?.length ? `MUSTs set aside: ${r.leadSetAside.length}` : null,
    disputed ? `MUSTs disputed: ${disputed}` : null,
    pending ? `MUST fixes unconfirmed: ${pending}` : null,
    unclear ? `MUSTs with unclear Lead action: ${unclear}` : null,
    r.state !== 'integrated' && r.problems.length ? `not verified: ${r.problems.length}` : null,
    r.commitsOutsideBuilds.length ? `commits outside builds: ${r.commitsOutsideBuilds.length}` : null,
    r.budgetEvents.length ? `budget changes: ${r.budgetEvents.length}` : null,
  ].filter(Boolean);
  const action = e.claims && (r.outcomes?.length || r.promises?.length) ? `repair unreadable claims log ${path.join(r.records, 'claims.jsonl')}`
    : wait ? `answer the Lead: \`jstack answer ${r.task} "<your words>"\`, then \`jstack drive ${r.task}\``
    : r.integrated ? (gaps.outcomes.length || gaps.promises.length ? r.next : r.reviewNotes?.length ? 'none; the review notes are in SUMMARY.md' : 'none')
    : r.next;
  const next = action + (/`jstack drive /.test(action) ? '; drive lands the task once accepted unless run with --no-land' : '') + (r.reflect ? '; reflect?' : '');
  const riskCause = lost ?? (r.state !== 'integrated' ? e.checks : null);
  const not = riskCause ? `not derived: ${riskCause}` : null;
  const holdCause = e.brief ?? e.hold;
  const holdError = holdCause ? `not derived: ${holdCause}` : lost ? `not derived: ${lost}` : null;
  const evidenceCause = e.checks ?? e.claims;
  return [`outcome: ${holdError ?? outcome}`, `changed: ${changed}`, `evidence: ${evidenceCause ? `not derived: ${evidenceCause}` : evidence}${r.doneCases ? `; ${caseText(r.doneCases)}` : ''}`, `risky: ${not ?? (risks.join('; ') || 'none recorded')}`, `next: ${holdError ?? next}`]
    .map(oneLine).concat(`summary: ${summary ?? 'not written (see warning)'}`).join('\n');
}
