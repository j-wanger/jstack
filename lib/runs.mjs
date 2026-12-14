// Build and review runs: a detached supervisor per run, honest end records, cancel and recover.
//
// A run's lifecycle is evidence, not a label: run.json is written before launch, end.json only by
// the supervisor (or by an explicit recover after the supervisor is gone). A missing end.json with
// a dead supervisor is "interrupted, outcome unknown" — never success. A mutating build is never
// retried automatically.
import { spawn } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { findTask, refuseSuperseded, acquireLock, briefIntegrity, event, git, groupAlive, holderAlive, listRuns, lockHolder, nextRunName, now, pidAlive, readCurrentCheck, readJsonOrNull, readLock, recordsRoot, releaseLock, sha256, supervisorAlive, writeJsonAtomic } from './store.mjs';
import { BUILDER_TOOLS, REVIEWER_TOOLS, childEnv, piArgs, piCommand, promptText, render, safetyBlock, sessionResources } from './launch.mjs';
import { runWatched } from './watchdog.mjs';
import { killOwnedProcesses, killProcessTree, killTree } from './process-tree.mjs';
import { killRemembered } from './tree.mjs';
import { readFindings, readVerdict, unreadVerdictDetail } from './verdict.mjs';
import { heldSuite, keptFiles, leadMessageFor, ownerScope, readDecisions, suiteHoldText } from './lead.mjs';
import { assertBudgetRecorded, checkEvidence, raiseCap } from './status.mjs';
import { builderSections } from './playbooks.mjs';
import { builderHandoff } from './continuity.mjs';
import { taskBase } from './status.mjs';
import { passed, redSuite } from './checks.mjs';
import { taskChecks } from './task-checks.mjs';
import { baseHead } from './build-class.mjs';

import { commandEnv } from './command-budget.mjs';

const JSTACK_BIN = fileURLToPath(new URL('../bin/jstack.mjs', import.meta.url));
// Size limits for a reviewer's kept files: small repros, and screenshots of a changed screen.
const KEPT_BYTES = 1024 * 1024;
const KEPT_IMAGE_BYTES = 16 * 1024 * 1024;
const keptLimit = (rel) => (/\.(png|jpe?g|gif|webp|heic)$/i.test(rel) ? KEPT_IMAGE_BYTES : KEPT_BYTES);

// A detached checkout with hooks disabled: a builder commit must not run code or fail the review checkout.
export function detachedCheckout(record, checkout, revision) {
  git(record.worktree, ['-c', `core.hooksPath=${devNull}`, 'worktree', 'add', '--detach', checkout, revision]);
}

export function worktreeState(task) {
  const tip = git(task.worktree, ['rev-parse', 'HEAD']);
  const branch = git(task.worktree, ['branch', '--show-current']);
  const porcelain = git(task.worktree, ['status', '--porcelain', '--untracked-files=all']);
  const dirty = porcelain ? porcelain.split('\n').filter((l) => !/^\?\? "?jstack-repro\//.test(l)) : [];
  return { tip, branch, dirty };
}

/** Strict builder self-report: first non-blank line `VERDICT: DONE|PARTIAL|BLOCKED`. */
export function readBuildReport(text) {
  const first = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/).find((l) => l.trim() !== '');
  const m = first && /^\s*\**VERDICT:\**\s*\**(DONE|PARTIAL|BLOCKED)\**\s*$/.exec(first);
  return m ? m[1] : null;
}

function latestEnded(paths, kind) {
  return listRuns(paths).filter((r) => r.name.endsWith(kind) && r.end).at(-1) ?? null;
}

/** Spawn the detached supervisor for a prepared run and record its identity. */
function launchSupervisor(ctx, runName, run, admission = null) {
  if (admission) {
    writeJsonAtomic(ctx.paths.lock, { run: runName, token: run.token, holder: lockHolder(), at: now() });
    admission.lockRun = runName;
  }
  const runDir = path.join(ctx.paths.runs, runName);
  mkdirSync(runDir, { recursive: true });
  writeJsonAtomic(path.join(runDir, 'run.json'), run);
  if (!admission) acquireLock(ctx.paths, { run: runName, token: run.token });
  let child;
  try {
    const log = openSync(path.join(runDir, 'supervisor.log'), 'a');
    child = spawn(process.execPath, [JSTACK_BIN, '_supervise', ctx.paths.dir, runName, run.token], {
      detached: true, stdio: ['ignore', log, log], env: process.env, cwd: ctx.record.worktree,
    });
    if (admission) admission.launched = true;
    closeSync(log);
    child.unref();
  } catch (error) {
    releaseLock(ctx.paths, runName);
    throw error;
  }
  const withPid = { ...run, supervisorPid: child.pid };
  writeJsonAtomic(path.join(runDir, 'run.json'), withPid);
  writeJsonAtomic(ctx.paths.lock, { run: runName, token: run.token, supervisorPid: child.pid, at: now() });
  event(ctx.paths, `${run.kind}-started`, { run: runName, supervisorPid: child.pid, startTip: run.startTip });
  return { runName, runDir, supervisorPid: child.pid };
}

// Keep admission evidence outside listRuns' namespace; never clear a launched,
// corrupt, or ended run. A supervisor always has run.json before it can spawn.
function archiveAdmission(paths, dir) {
  const root = path.join(paths.dir, 'admission-failures');
  mkdirSync(root, { recursive: true });
  const destination = path.join(root, `${path.basename(dir)}-${randomUUID()}`);
  renameSync(dir, destination);
  event(paths, 'admission-archived', { source: dir, evidence: destination });
  return destination;
}

function archiveUnstarted(paths) {
  const archived = [];
  for (const r of listRuns(paths)) {
    if (['run.json', 'end.json', 'supervisor.log'].some((file) => existsSync(path.join(r.dir, file)))) continue;
    archived.push(archiveAdmission(paths, r.dir));
  }
  return archived;
}

// ---- build ----------------------------------------------------------------------------------

export function startBuild(ctx, { message = null, lead = null, leadStop = null, rerun = null } = {}) {
  refuseSuperseded(ctx);
  const { record, paths } = ctx;
  if (readLock(paths)) throw new Error('task has an active or unrecovered run; see `jstack status`');
  { const bad = briefIntegrity(ctx); if (bad) throw new Error(bad); }
  if (!existsSync(record.worktree)) throw new Error(`worktree ${record.worktree} is missing`);
  const wt = worktreeState(record);
  if (wt.branch !== record.branch) throw new Error(`worktree is on ${wt.branch || '(detached)'}, expected ${record.branch}`);
  const admission = { lockRun: 'build-admission', launched: false };
  acquireLock(paths, { run: admission.lockRun, holder: lockHolder() });
  try {
    // Drive may have awaited a Lead while the owner changed task.json's budget.
    return admitBuild(findTask(`${ctx.project}/${ctx.task}`), { message, lead, leadStop, rerun }, wt, admission);
  } catch (error) {
    if (!admission.launched) {
      try { if (admission.runDir && existsSync(admission.runDir)) archiveAdmission(paths, admission.runDir); }
      finally { releaseLock(paths, admission.lockRun); }
    }
    throw error;
  }
}

/** The input admitting a plain repair build; shared with status's next-command advice. */
export function repairInput(ctx, tip) {
  const { record, paths } = ctx;
  const review = latestEnded(paths, 'review');
  const projectChecks = readCurrentCheck(paths, path.join(paths.checks, `${tip}.json`));
  const landChecks = record.landChecks?.length ? readCurrentCheck(paths, path.join(paths.checks, `${tip}.land.json`)) : null;
  const checks = projectChecks && !projectChecks.pass ? projectChecks : landChecks && !landChecks.pass ? landChecks : projectChecks;
  if (review?.end?.revision === tip && review.end.verdict === 'SEND-BACK') {
    return { kind: 'review', revision: tip, sourceReview: review, text: readFileSync(path.join(review.dir, 'review.md'), 'utf8') };
  }
  if (checks && !checks.pass && tip !== record.baseRev) { // base checks are the playbook gate's, expected red
    return { kind: 'checks', revision: tip, text: [...(checks.problems ?? []), ...checks.results.filter(r => !passed(r)).map((r) => `$ ${r.command}\nrole: ${taskChecks(record).find(x => x.command === r.command)?.role}\nexit ${r.exit}\n${r.skipped ?? r.tail}`)].join('\n\n') };
  }
  return null;
}

function admitBuild(ctx, { message, lead, leadStop, rerun }, wt, admission) {
  refuseSuperseded(ctx);
  const { record, paths } = ctx;
  assertBudgetRecorded(ctx);
  const held = heldSuite(ctx, wt.tip, null);
  if (!message && held) throw new Error(suiteHoldText(held, `${ctx.project}/${ctx.task}`));
  // Laundering rule at the base: a red suite record there is a red base, whatever a later re-check said.
  const baseRed = wt.tip === record.baseRev ? redSuite(ctx, wt.tip) : null;
  if (baseRed) throw new Error(`the base is already red: ${baseRed.failing.map((r) => `\`${r.command}\``).join(', ')} failed at ${wt.tip.slice(0, 12)} (${baseRed.file}); a later green check does not clear it. Fix the base or re-gate with \`jstack gate ${ctx.project}/${ctx.task}\``);
  archiveUnstarted(paths);
  const builds = listRuns(paths).filter((r) => r.name.endsWith('build'));
  if (builds.some((r) => !r.run)) throw new Error('build record is missing or unreadable; inspect the preserved run evidence before continuing');
  const { used } = buildsUsed(builds);
  if (used >= record.budget.maxBuilds) {
    throw new Error(`build budget exhausted (${used}/${record.budget.maxBuilds}); preserve the work and replan; ${raiseCap(`${record.project}/${record.id}`, '--max-builds')}`);
  }
  const unended = builds.find((r) => !r.end);
  if (unended) throw new Error(`build ${unended.name} has no end record; run \`jstack recover\` first`);
  // Repair input: the latest review findings or failed checks at the current tip, or the coordinator's message.
  let repair = null;
  if (builds.length) {
    repair = repairInput(ctx, wt.tip);
    if (!repair && !message && !lead && !rerun) {
      throw new Error('a build already ran; nothing to repair at the current tip (no SEND-BACK review or failed checks). Pass --message to give the builder an explicit new instruction.');
    }
  }
  const runName = nextRunName(paths, 'build');
  const runDir = path.join(paths.runs, runName);
  admission.runDir = runDir;
  mkdirSync(runDir, { recursive: true });
  // Check only at build admission: never switch an active build or modify its old evidence.
  const prev = builds.at(-1);
  const previousSession = prev?.run?.sessionFile ?? null;
  const sessionMaxBytes = record.budget.sessionMaxBytes ?? 10485760;
  let previousSessionBytes = null;
  if (previousSession) {
    try { previousSessionBytes = statSync(previousSession).size; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const switched = previousSession && (previousSessionBytes === null || previousSessionBytes > sessionMaxBytes);
  const prevSession = !switched ? previousSession : null;
  const sessionFile = prevSession ?? path.join(paths.sessions, `${runName}.jsonl`);
  const switchRecord = switched ? {
    previousSession, previousSessionBytes, sessionMaxBytes,
    handoff: path.join(runDir, 'session-handoff.md'),
    switchReason: previousSessionBytes === null ? 'missing' : 'size-limit',
  } : null;
  const log = readDecisions(paths);
  const scope = ownerScope(paths, log);
  if (switchRecord) writeFileSync(switchRecord.handoff, builderHandoff(ctx, prev, switchRecord, wt, log));
  const baseChecks = readCurrentCheck(paths, path.join(paths.checks, `${record.baseRev}.json`));
  const measured = baseChecks?.checksHash === sha256(JSON.stringify(record.checks)) ? baseChecks.results ?? [] : [];
  const baseDurations = measured.length
    ? measured.map((r) => `- \`${r.command}\`: ${r.durationMs} ms${r.reusedFrom ? ` (reused from ${r.reusedFrom.record})` : ''}`).join('\n')
    : promptText('base-durations-none.md');
  const fullCheckSecs = Math.ceil(measured.reduce((sum, r) => sum + (r.durationMs || 0), 0) / 1000) + 60;
  const preamble = render(promptText('builder.md'), {
    WORKTREE: record.worktree, BRANCH: record.branch, BASE: record.base, BASE_REV: record.baseRev,
    CHECKS: record.checks.length ? record.checks.map((c) => `\`${c}\``).join(', ') : '(none declared)',
    BASE_DURATIONS: baseDurations, CHECK_TIMEOUT_SECS: fullCheckSecs, SAFETY: safetyBlock(),
  });
  const [steps, ...more] = builderSections(record.playbook);
  const preambleFile = path.join(runDir, 'builder-preamble.md');
  writeFileSync(preambleFile, steps?.text ? `${preamble}\n${render(promptText('builder-playbook.md'), { NAME: record.playbook.name, STEPS: steps.text })}\n${more.filter((x) => x.text).map((x) => `\n## ${x.name}\n\n${x.text}\n`).join('')}` : preamble);
  let instruction = promptText('builder-instruction.md');
  if (repair || message || lead) {
    const parts = [];
    if (lead) parts.push(render(promptText('builder-lead.md'), { SUBJECT: repair?.kind === 'review' ? 'independent review' : repair?.kind === 'checks' ? 'failed checks' : 'last build', TIP: wt.tip, LEAD: lead }));
    else if (repair?.kind === 'review') parts.push(render(promptText('builder-review-repair.md'), { REVISION: repair.revision, TEXT: repair.text }));
    else if (repair?.kind === 'checks') parts.push(render(promptText('builder-checks-repair.md'), { REVISION: repair.revision, TEXT: repair.text }));
    // Keep the Lead's instruction intact. A saved repro lives in records, not in this worktree.
    if (repair?.sourceReview?.end?.evidence?.length) parts.push(keptFiles(repair.sourceReview));
    if (message) parts.push(render(promptText('builder-message.md'), { MESSAGE: message }));
    instruction = render(promptText('builder-finish.md'), { PARTS: parts.join('\n\n') });
  }
  if (rerun) instruction = readFileSync(path.join(paths.runs, rerun, 'instruction.md'), 'utf8');
  writeFileSync(path.join(runDir, 'instruction.md'), instruction);
  const token = `jstack-run-${randomUUID()}`;
  const promptFiles = [preambleFile, paths.brief, ...(switchRecord ? [switchRecord.handoff] : [])];
  if (scope) {
    const file = path.join(runDir, 'owner-scope.md');
    writeFileSync(file, render(promptText('owner-scope.md'), { ENTRIES: scope.body }));
    promptFiles.push(file);
  }
  const run = {
    ...(scope ? { scopeSha256: scope.sha256 } : {}),
    kind: 'build', token, createdAt: now(), startTip: wt.tip, startDirty: wt.dirty,
    entry: record.builder, tools: BUILDER_TOOLS, sessionFile, continuedSession: Boolean(prevSession),
    sessionMaxBytes, ...(switchRecord ?? {}),
    promptFiles: promptFiles.map((f) => ({ file: f, sha256: sha256(readFileSync(f)) })),
    repair: repair ? { kind: repair.kind, revision: repair.revision } : null, lead: Boolean(lead), leadStop,
    noProgressSecs: record.budget.noProgressSecs ?? 1800, commandWaitSecs: record.budget.commandWaitSecs ?? 2700,
    args: piArgs({ entry: record.builder, tools: BUILDER_TOOLS, promptFiles, sessionFile, name: `${record.id}-${runName}`, instruction }),
  };
  const launched = launchSupervisor(ctx, runName, run, admission);
  if (switchRecord) event(paths, 'session-switched', { run: runName, sessionFile, ...switchRecord });
  return launched;
}

// ---- review ---------------------------------------------------------------------------------

/** Reviews that count against the budget: completed ones only. */
export const reviewsUsed = (runs) => runs.filter((r) => r.name.endsWith('review') && r.end?.outcome === 'completed').length;
// Every build run counts, whatever its outcome or effect.
export function buildsUsed(runs) {
  return { used: runs.filter((r) => r.name.endsWith('build')).length };
}

/**
 * A review whose reviewer session never started: its checkout (`git worktree add`) or the pi launch
 * failed. Nothing was reviewed, so it uses no review round and does not count toward the
 * two-failure stop; drive stops and hands the error to the caller instead of retrying at once.
 */
export const INFRA_FAILED = 'infra-failed';
// Records written before infra-failed existed store a failed checkout as `failed` with the git
// error; no reviewer ran (no exit code), so they are read as not started too.
const legacyCheckoutFailure = (e) => e?.outcome === 'failed' && e.exitCode === undefined && /^git (-c \S+ )?worktree add /.test(String(e.error || ''));
export const reviewNotStarted = (r) => r.name.endsWith('review') && (r.end?.outcome === INFRA_FAILED || legacyCheckoutFailure(r.end));
export const notStartedStage = (r) => r.end?.stage ?? (legacyCheckoutFailure(r.end) ? 'checkout' : 'launch');
export const describeNotStarted = (r) => `review ${r.name} did not start: the ${notStartedStage(r) === 'checkout' ? 'review checkout' : 'reviewer launch'} failed (${r.end.error})`;

export function startReview(ctx, { again = false, maxSecs } = {}) {
  const { record, paths } = ctx;
  if (readLock(paths)) throw new Error('task has an active or unrecovered run; see `jstack status`');
  { const bad = briefIntegrity(ctx); if (bad) throw new Error(bad); }
  const wt = worktreeState(record);
  if (wt.dirty.length) throw new Error(`worktree has uncommitted changes; a review binds to a commit:\n  ${wt.dirty.slice(0, 10).join('\n  ')}`);
  if (wt.tip === record.baseRev) throw new Error('no change to review: the worktree tip equals the base revision');
  const admission = { lockRun: 'review-admission', launched: false };
  acquireLock(paths, { run: admission.lockRun, holder: lockHolder() });
  try {
    return admitReview(findTask(`${ctx.project}/${ctx.task}`), { again, maxSecs }, wt, admission);
  } catch (error) {
    if (!admission.launched) {
      try { if (admission.runDir && existsSync(admission.runDir)) archiveAdmission(paths, admission.runDir); }
      finally { releaseLock(paths, admission.lockRun); }
    }
    throw error;
  }
}

function admitReview(ctx, { again, maxSecs }, wt, admission) {
  const { record, paths } = ctx;
  const reviews = listRuns(paths).filter((r) => r.name.endsWith('review'));
  const sameRev = reviews.filter((r) => r.end?.revision === wt.tip && r.end.verdict);
  if (sameRev.length && !again) throw new Error(`revision ${wt.tip.slice(0, 12)} already has a ${sameRev.at(-1).end.verdict} review (${sameRev.at(-1).name}); pass --again for another opinion`);
  // Only a completed review uses a round (nana-pi review-round: a stall or failure returns the
  // reservation). Two failed reviews in a row at one tip stop the loop instead of retrying forever.
  // A review that never started (infra-failed) counts toward neither.
  const used = reviewsUsed(reviews);
  if (used >= record.budget.maxReviews) throw new Error(`review budget exhausted (${used}/${record.budget.maxReviews}); ${raiseCap(`${record.project}/${record.id}`, '--max-reviews')}`);
  const runName = nextRunName(paths, 'review');
  const runDir = path.join(paths.runs, runName);
  admission.runDir = runDir;
  mkdirSync(runDir, { recursive: true });
  const lastSendBack = reviews.filter((r) => r.end?.verdict === 'SEND-BACK').at(-1);
  const log = readDecisions(paths);
  const scope = ownerScope(paths, log);
  const leadCall = lastSendBack ? leadMessageFor(log, lastSendBack) : null;
  // A confirmation round follows a SEND-BACK at an earlier tip, or a Lead's REVIEW call that disputes findings at this tip.
  const previous = lastSendBack && (lastSendBack.end.revision !== wt.tip || leadCall?.decision === 'REVIEW') ? lastSendBack : null;
  const leadPart = leadCall ? render(promptText('reviewer-lead-part.md'), { BODY: leadCall.body.slice(0, 20000) }) : '';
  const findings = previous ? readFileSync(path.join(previous.dir, 'review.md'), 'utf8').slice(0, 20000) : '';
  const kept = (previous?.end?.evidence?.length || previous?.end?.evidenceSkipped?.length) ? `\n\n${keptFiles(previous)}` : '';
  const confirmation = !previous ? '' : previous.end.revision !== wt.tip
    ? render(promptText('reviewer-scope-since.md'), {
      PREVIOUS: previous.end.revision, TIP: wt.tip,
      KEPT_NOTE: previous.end?.evidence?.length ? promptText('reviewer-kept-note.md') : '',
      FINDINGS: findings, KEPT: kept, LEAD_PART: leadPart,
    })
    : render(promptText('reviewer-scope-same.md'), {
      PREVIOUS: previous.end.revision, FINDINGS: findings, KEPT: kept, LEAD_PART: leadPart,
    });
  // The reviewer normally sees the tip before landing checks have run. Keep the
  // phases separate even when one of them has a passing record at this tip.
  const baseRec = checkEvidence(ctx, record.baseRev);
  const CHECKS = [false, true].flatMap(land => {
    const commands = record.checks.filter(c => Boolean(record.landChecks?.includes(c)) === land);
    if (!commands.length) return [];
    const tipRec = checkEvidence(ctx, wt.tip, land);
    const base = baseRec?.results.filter(x => commands.includes(x.command)) ?? [];
    const baseLine = base.length ? render(promptText('reviewer-base-line.md'), {
      BASE: record.baseRev.slice(0, 12),
      RESULTS: base.map(x => `\`${x.command}\` ${x.timedOut ? 'timed out' : `exit ${x.exit}`}`).join(', '),
    }) : '';
    return render(promptText(tipRec?.pass ? 'reviewer-checks-passed.md' : 'reviewer-checks-pending.md'), {
      LISTED: commands.map(c => `\`${c}\``).join(', '), BASE_LINE: baseLine,
    });
  }).join('\n') || promptText('reviewer-checks-none.md');
  // Questions a pre-review Lead wrote after reading the diff; left out of confirmation rounds.
  const q = previous ? null : log.filter((d) => d.by === 'lead' && d.stop === 'pre-review' && d.tip === wt.tip && d.decision === 'REVIEW').at(-1);
  const standard = render(promptText('reviewer.md'), {
    REVISION: wt.tip, BASE_REV: taskBase(record, wt.tip), CONFIRMATION: confirmation, CHECKS, RECORDS_ROOT: recordsRoot(),
    LEAD_QUESTIONS: q ? render(promptText('reviewer-lead-questions.md'), { BODY: q.body.slice(0, 8000) }) : '', SAFETY: safetyBlock(),
  });
  const promptFile = path.join(runDir, 'review-prompt.md');
  const amendment = scope ? '\n\n' + render(promptText('owner-scope.md'), { ENTRIES: scope.body }) : '';
  writeFileSync(promptFile, `${standard}\n${readFileSync(paths.brief, 'utf8')}${amendment}`);
  const token = `jstack-run-${randomUUID()}`;
  const sessionFile = path.join(paths.sessions, `${runName}.jsonl`);
  const instruction = render(promptText('reviewer-instruction.md'), { REVISION: wt.tip });
  const run = {
    ...(scope ? { scopeSha256: scope.sha256 } : {}),
    kind: 'review', token, createdAt: now(), startTip: wt.tip, revision: wt.tip, baseRev: record.baseRev,
    entry: record.reviewer, tools: REVIEWER_TOOLS, sessionFile, confirmationOf: previous?.end?.revision ?? null, confirmationRun: previous?.name ?? null,
    promptFiles: [{ file: promptFile, sha256: sha256(readFileSync(promptFile)) }],
    maxSecs: maxSecs ?? record.budget.reviewSecs, stallSecs: record.budget.stallSecs,
    args: piArgs({ entry: record.reviewer, tools: REVIEWER_TOOLS, promptFiles: [promptFile], sessionFile, name: `${record.id}-${runName}`, instruction }),
  };
  return launchSupervisor(ctx, runName, run, admission);
}

// ---- supervisor (runs detached) -------------------------------------------------------------

export async function supervise(taskDir, runName, token) {
  const record = readJsonOrNull(path.join(taskDir, 'task.json'));
  const runDir = path.join(taskDir, 'runs', runName);
  const runFile = path.join(runDir, 'run.json');
  let run = readJsonOrNull(runFile);
  const paths = { dir: taskDir, lock: path.join(taskDir, 'run.lock'), events: path.join(taskDir, 'events.jsonl') };
  const log = (line) => process.stdout.write(`${now()} ${line}\n`);
  if (!record || !run || run.token !== token) { log('refused: run record missing or token mismatch'); process.exit(2); }
  const stop = new AbortController();
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { log(`received ${sig}`); if (!stop.signal.aborted) stop.abort(sig); });
  run = { ...run, supervisorPid: process.pid, state: 'running', startedAt: now() };
  writeJsonAtomic(runFile, run);
  mkdirSync(path.dirname(run.sessionFile), { recursive: true });
  const outFile = path.join(runDir, run.kind === 'build' ? 'report.md' : 'review.md');
  writeFileSync(outFile, '');
  let cwd = record.worktree, reviewTree = null, end, before = null;
  // The review checkout shares refs, the stash and the worktree list with the task worktree;
  // reviewCheckoutState sees only HEAD and tracked files, so these are compared separately. The
  // stash and the worktree list belong to the whole repository, which the owner and other tasks
  // use during a review, so only changes the reviewer could have made from its checkout count.
  const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
  const repoState = () => {
    const stash = git(record.worktree, ['rev-parse', '-q', '--verify', 'refs/stash'], { allowFail: true }).stdout?.trim() ?? '';
    const worktrees = new Map();
    let cur = null;
    for (const l of (git(record.worktree, ['worktree', 'list', '--porcelain'], { allowFail: true }).stdout ?? '').split('\n')) {
      if (l.startsWith('worktree ')) { cur = real(l.slice(9)); worktrees.set(cur, null); } else if (l.startsWith('HEAD ') && cur) worktrees.set(cur, l.slice(5));
    }
    return {
      branch: git(record.worktree, ['rev-parse', '-q', '--verify', `refs/heads/${record.branch}`], { allowFail: true }).stdout?.trim() ?? null,
      stash, stashParent: stash ? git(record.worktree, ['rev-parse', '-q', '--verify', 'refs/stash^1'], { allowFail: true }).stdout?.trim() ?? '' : '',
      worktrees,
    };
  };
  const repoChanges = (b, a) => {
    const out = [];
    if (b.branch !== a.branch) out.push('branch');
    // A stash made in the detached review checkout has the reviewed revision as its first parent.
    if (a.stash && a.stash !== b.stash && a.stashParent === run.revision) out.push('stash');
    const gone = [record.worktree, cwd].some((p) => !a.worktrees.has(real(p)));
    const added = [...a.worktrees].some(([p, head]) => !b.worktrees.has(p) && head === run.revision);
    if (gone || added) out.push('worktrees');
    return out;
  };
  try {
    if (run.kind === 'review') {
      reviewTree = mkdtempSync(path.join(tmpdir(), `jstack-review-${process.pid}-`));
      rmSync(reviewTree, { recursive: true, force: true });
      // No hooks: a builder commit must not be able to make the review checkout fail (or run code here).
      try { detachedCheckout(record, reviewTree, run.revision); }
      catch (error) { throw Object.assign(error, { infraStage: 'checkout' }); }
      before = repoState();
      cwd = realpathSync(reviewTree);
      run = { ...run, reviewTree: cwd };
      writeJsonAtomic(runFile, run);
    }
    const result = await runWatched({
      command: piCommand(), args: run.args, cwd, env: run.kind === 'build' ? commandEnv(record, runDir, childEnv('builder', cwd, record), true) : childEnv('reviewer', cwd, record), outFile,
      activityFile: () => run.sessionFile, stallSecs: run.stallSecs, pollSecs: Number(process.env.JSTACK_POLL_SECS || 15), maxSecs: run.maxSecs,
      ...(run.kind === 'build' ? { noProgressSecs: run.noProgressSecs ?? 1800, commandWaitSecs: run.commandWaitSecs ?? 2700, ownerToken: run.token } : {}),
      signal: stop.signal, log,
      onSpawn: (child) => { run = { ...run, childPid: child.pid, childPgid: child.pid }; writeJsonAtomic(runFile, run); },
      onIdentity: (identity) => { run = { ...run, ...identity }; writeJsonAtomic(runFile, run); },
      onGroups: (groups) => { run = { ...run, groups: groups.map((g) => ({ pgid: g.pgid, commands: [...g.commands] })) }; writeJsonAtomic(runFile, run); },
    });
    const text = result.text ?? '';
    // A reviewer that never started is an infrastructure failure, not a review that did not complete.
    if (result.spawnError && run.kind === 'review') throw Object.assign(new Error(`pi failed to launch: ${result.spawnError}`), { infraStage: 'launch' });
    const outcome = result.cancelled ? 'cancelled' : result.spawnError ? 'spawn-failed' : result.noProgress ? 'no-progress' : result.stalled ? 'stalled' : result.ceiling ? 'ceiling' : result.ok ? 'completed' : 'failed';
    end = { outcome, exitCode: result.exitCode ?? null, signal: result.signal ?? null, spawnError: result.spawnError ?? null, endedAt: now(), outputChars: text.length, outputSha256: sha256(text) };
    if (result.reason) end.reason = result.reason;
    end.resources = sessionResources(run.sessionFile);
    if (run.kind === 'build') {
      let wt = null;
      try { wt = worktreeState(record); } catch (error) { end.tipError = error.message; }
      end.endTip = wt?.tip ?? null;
      end.dirty = wt?.dirty ?? null;
      end.baseHead = baseHead(record);
      end.commits = wt ? git(record.worktree, ['rev-list', '--reverse', `${run.startTip}..${wt.tip}`]).split('\n').filter(Boolean) : null;
      end.reportVerdict = readBuildReport(text);
      end.progress = end.commits ? end.commits.length > 0 || (end.dirty?.length ?? 0) > (run.startDirty?.length ?? 0) : null;
    } else {
      const parsed = readVerdict(text);
      end.findings = readFindings(text);
      end.revision = run.revision;
      end.verdict = outcome === 'completed' && parsed.verdict && ['LAND', 'SEND-BACK'].includes(parsed.verdict) ? parsed.verdict : null;
      end.verdictProblem = end.verdict ? null : (outcome !== 'completed' ? `reviewer ${outcome}` : parsed.verdict ? `unexpected verdict ${parsed.verdict}` : unreadVerdictDetail(parsed));
      // The reviewer has a shell in a writable checkout. Before cleanup, confirm the checkout still
      // holds exactly the identified revision; otherwise the verdict may describe other bytes.
      end.reviewCheckout = reviewCheckoutState(cwd, run.revision);
      end.reviewedHead = end.reviewCheckout.head;
      const after = repoState();
      for (const k of repoChanges(before, after)) end.reviewCheckout.problems.push(`reviewer changed the shared repository (${k})`);
      end.reviewCheckout.matches = end.reviewCheckout.problems.length === 0;
      if (!end.reviewCheckout.matches) { end.verdict = null; end.verdictProblem = `review checkout no longer matches ${run.revision}: ${end.reviewCheckout.problems.join('; ')}`; }
      // The checkout is removed below. Keep the reviewer's small repro files so the Lead, the
      // builder and the next reviewer can read or re-run them by absolute path. Screenshots get a
      // higher limit, so the next reviewer can see each changed screen.
      end.evidence = [];
      for (const rel of end.reviewCheckout.untracked) {
        try {
          const src = path.join(cwd, rel); const st = lstatSync(src);
          if (st.isFile() && st.size > keptLimit(rel) && /\.(png|jpe?g|gif|webp|heic)$/i.test(rel)) (end.evidenceSkipped ??= []).push(rel);
          if (!st.isFile() || st.size > keptLimit(rel)) continue;
          const dst = path.join(runDir, 'evidence', rel); mkdirSync(path.dirname(dst), { recursive: true }); copyFileSync(src, dst); end.evidence.push(rel);
        } catch {}
      }
    }
  } catch (error) {
    end = error.infraStage
      ? { outcome: INFRA_FAILED, stage: error.infraStage, error: error.message, revision: run.revision, endedAt: now() }
      : { outcome: 'failed', error: error.message, endedAt: now() };
  } finally {
    if (reviewTree) {
      const removed = git(record.worktree, ['worktree', 'remove', '--force', reviewTree], { allowFail: true });
      if (removed.status !== 0) rmSync(reviewTree, { recursive: true, force: true });
      git(record.worktree, ['worktree', 'prune'], { allowFail: true });
    }
    writeJsonAtomic(path.join(runDir, 'end.json'), end ?? { outcome: 'failed', error: 'no result', endedAt: now() });
    releaseLock(paths, runName);
    try { endEvent(paths, run, runName, end); } catch {}
    log(`ended: ${end?.outcome}`);
  }
}
/**
 * A review counts only if its checkout still holds the reviewed revision: HEAD equals it and git
 * sees no tracked change. Untracked files (test caches, build output) are listed, not refused.
 * Plain git status, no content hashing: deliberate tampering is out of scope (design, 2026-12-01).
 */
export function reviewCheckoutState(cwd, revision) {
  const problems = [];
  const h = git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'], { allowFail: true });
  const head = h.status === 0 ? h.stdout.trim() : null;
  if (head === null) problems.push(`cannot read HEAD: ${(h.stderr || h.error?.message || '').trim()}`);
  else if (head !== revision) problems.push(`HEAD is ${head}`);
  const st = git(cwd, ['status', '--porcelain', '--untracked-files=no'], { allowFail: true });
  if (st.status !== 0) problems.push(`git status failed: ${(st.stderr || st.error?.message || '').trim()}`);
  else if (st.stdout.trim()) problems.push(`tracked files modified: ${st.stdout.split('\n').filter(Boolean).map((l) => l.slice(3)).slice(0, 10).join(', ')}`);
  // -z: names come raw, not quoted by core.quotePath.
  const u = git(cwd, ['ls-files', '-z', '--others', '--exclude-standard'], { allowFail: true });
  // The reviewer's repro folder first, so test output cannot crowd it out of the kept files.
  const untracked = u.status === 0 ? u.stdout.split('\0').filter(Boolean).sort((a, b) => b.startsWith('jstack-repro/') - a.startsWith('jstack-repro/')).slice(0, 50) : [];
  return { head, matches: problems.length === 0, problems, untracked };
}

function endEvent(paths, run, runName, end) {
  event(paths, `${run.kind}-ended`, { run: runName, outcome: end?.outcome, verdict: end?.verdict ?? end?.reportVerdict ?? null, endTip: end?.endTip ?? end?.revision ?? null, ...(end?.outcome === INFRA_FAILED ? { stage: end.stage, error: end.error } : {}) });
}

// ---- wait / cancel / recover ----------------------------------------------------------------

export function activeRun(paths) {
  const lock = readLock(paths);
  if (!lock) return null;
  const runs = listRuns(paths);
  const entry = runs.find((r) => r.name === lock.run) ?? null;
  // Admission (including run.json preparation) and drive's base merge hold the
  // lock themselves until a supervisor takes over. Verify the holder's command.
  const holder = !entry?.run?.supervisorPid && lock.holder ? lock.holder : null;
  const alive = holder ? holderAlive(holder) : entry?.run ? supervisorAlive(entry.run) : false;
  return { lock, entry, alive, holder };
}

export async function waitRun(paths, { timeoutSecs = 0, pollMs = 100 } = {}) {
  const started = Date.now();
  while (true) {
    const active = activeRun(paths);
    if (!active) return { done: true };
    if (!active.alive && !(active.entry && !active.entry.run?.supervisorPid)) {
      // give a just-spawned supervisor a moment to appear
      if (Date.now() - started > 5000) return { done: false, interrupted: true, run: active.lock.run };
    }
    if (timeoutSecs && Date.now() - started > timeoutSecs * 1000) return { done: false, timeout: true, run: active.lock.run };
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/** Finalize a run whose supervisor is gone: stop any leftover child group, write an honest end. */
export function recover(ctx) {
  const active = activeRun(ctx.paths);
  if (!active) {
    acquireLock(ctx.paths, { run: 'admission-recovery', holder: lockHolder() });
    try {
      const evidence = archiveUnstarted(ctx.paths);
      return evidence.length ? { recovered: true, evidence } : { recovered: false, message: 'no active or stale run' };
    } finally { releaseLock(ctx.paths, 'admission-recovery'); }
  }
  if (active.alive && active.holder) throw new Error(`${active.lock.run} is in progress (pid ${active.holder.pid}); wait and retry`);
  if (active.alive) throw new Error(`run ${active.lock.run} is still running (supervisor ${active.entry.run.supervisorPid}); use \`jstack cancel\``);
  const entry = active.entry;
  if (!entry?.run && (!entry || !['run.json', 'end.json', 'supervisor.log'].some((file) => existsSync(path.join(entry.dir, file))))) {
    const evidence = entry ? [archiveAdmission(ctx.paths, entry.dir)] : [];
    // Explicit recovery of a dead check-change also releases its writer lock.
    // Budget has no run.lock: its interrupted writer lock is never cleared here.
    if (active.lock.run === 'check-change') {
      const writer = path.join(ctx.paths.dir, 'write.lock');
      if (readJsonOrNull(writer)?.command === 'check-change') {
        rmSync(writer);
        evidence.push(`removed interrupted check-change writer lock: ${writer}`);
      }
    }
    releaseLock(ctx.paths, active.lock.run);
    return { recovered: true, evidence };
  }
  const lockAgeMs = Date.now() - Date.parse(active.lock.at ?? 0);
  if (entry?.run && !entry.run.supervisorPid && lockAgeMs < 15000) throw new Error('run is still starting; retry in a few seconds');
  // Stop what the dead supervisor left: the pi tree if pi still runs, its group, and every
  // descendant group the run recorded (pi puts each tool command in its own group).
  const fresh = readJsonOrNull(path.join(entry?.dir ?? '', 'run.json')) ?? entry?.run ?? {};
  let killedGroup = false;
  const pgid = fresh.childPgid;
  if (fresh.kind === 'build' && fresh.token && killOwnedProcesses(fresh.token, fresh.ownerPid ?? fresh.childPid).length) killedGroup = true;
  if (fresh.childPid && pidAlive(fresh.childPid)) { try { killTree(fresh.childPid); } catch {} }
  if (pgid && groupAlive(pgid)) { killProcessTree(pgid, { signal: 'SIGKILL' }); killedGroup = true; }
  const killedGroups = killRemembered(fresh.groups ?? []);
  if (killedGroups.length) killedGroup = true;
  const reviewTree = readJsonOrNull(path.join(entry?.dir ?? '', 'run.json'))?.reviewTree;
  if (reviewTree) {
    const removed = git(ctx.record.worktree, ['worktree', 'remove', '--force', reviewTree], { allowFail: true });
    if (removed.status !== 0) rmSync(reviewTree, { recursive: true, force: true });
    git(ctx.record.worktree, ['worktree', 'prune'], { allowFail: true });
  }
  let wt = null;
  try { wt = worktreeState(ctx.record); } catch {}
  if (entry && !entry.end) {
    writeJsonAtomic(path.join(entry.dir, 'end.json'), {
      outcome: 'interrupted', recoveredAt: now(), endedAt: null, note: 'supervisor ended without an end record; outcome unknown',
      killedLeftoverGroup: killedGroup, endTip: wt?.tip ?? null, dirty: wt?.dirty ?? null,
      baseHead: baseHead(ctx.record),
      commits: wt && entry.run?.startTip ? git(ctx.record.worktree, ['rev-list', '--reverse', `${entry.run.startTip}..${wt.tip}`]).split('\n').filter(Boolean) : null,
    });
  }
  const evidence = [];
  releaseLock(ctx.paths, active.lock.run);
  event(ctx.paths, 'recovered', { run: active.lock.run, killedLeftoverGroup: killedGroup });
  return { recovered: true, run: active.lock.run, killedGroup, tip: wt?.tip, dirty: wt?.dirty ?? [], evidence };
}

export async function cancel(ctx, { graceMs = 15000 } = {}) {
  const active = activeRun(ctx.paths);
  if (!active) return { cancelled: false, message: 'no active run' };
  if (!active.alive) return { cancelled: false, ...recover(ctx) };
  if (active.holder) throw new Error(`${active.lock.run} is in progress (pid ${active.holder.pid}); it holds the lock only while merging, so wait and retry`);
  const pid = active.entry.run.supervisorPid;
  process.kill(pid, 'SIGTERM');
  event(ctx.paths, 'cancel-requested', { run: active.lock.run, supervisorPid: pid });
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  if (pidAlive(pid)) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  const after = activeRun(ctx.paths);
  const rec = after ? recover(ctx) : null;
  return { cancelled: true, run: active.lock.run, forced: Boolean(rec) };
}
