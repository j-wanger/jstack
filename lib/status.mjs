// Derive task status from evidence. Nothing here trusts a stored state label: acceptance is
// recomputed from the review output file, the check record and the current git revisions.
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { homedir } from 'node:os';
import { readSuperseded, briefIntegrity, git, listRuns, readCurrentCheck, readJsonOrNull, readJsonl, sha256, pinProblems, checkGeneration, pidAlive, readJsonTolerant, taskPaths } from './store.mjs';
import { activeRun, buildsUsed, describeNotStarted, notStartedStage, repairInput, reviewNotStarted, reviewsUsed, worktreeState } from './runs.mjs';
import { caseText } from './done-cases.mjs';
import { matchesCheckPhase, redSuite, staleCasePass } from './checks.mjs';
import { readVerdict } from './verdict.mjs';
import { sessionProgress } from './launch.mjs';
import { buildFacts, buildInfraCause } from './build-class.mjs';
import { doneCheckProblems, doneCheckStop, harmProblems } from './harm.mjs';
import { commandFacts } from './command-budget.mjs';
import { heldSuite, ownerScope, readDecisions, suiteHoldText } from './lead.mjs';

// Locate integration evidence even for a plain record read by a process with a different
// JSTACK_RECORDS root. The pointer lives in repository metadata, never in task.json.
export function integrationPointer(record) {
  const common = git(record.repo, ['rev-parse', '--git-common-dir']);
  return path.join(path.resolve(record.repo, common), 'jstack', record.project, `${record.id}.integration.json`);
}

function landedEvidence(record, tip) {
  const pointer = readJsonOrNull(integrationPointer(record));
  const candidates = [
    pointer?.file,
    taskPaths(record.project, record.id).integrated,
    path.join(homedir(), 'jstack-records', record.project, record.id, 'integrated.json'),
  ];
  for (const file of new Set(candidates.filter(Boolean))) {
    const evidence = readJsonOrNull(file);
    if (evidence?.tip === tip && evidence.previousBaseHead) return evidence;
  }
  return null;
}

/** The task's own change, excluding base history imported since admission or landing. */
export function taskBase(record, tip) {
  const base = `refs/heads/${record.base}`;
  if (git(record.repo, ['merge-base', '--is-ancestor', tip, base], { allowFail: true }).status !== 0) {
    return git(record.repo, ['merge-base', tip, base]);
  }
  // After landing, the live base contains the task itself. Use the head observed under
  // the land lock, not that live ref, so historical task diffs do not become empty.
  const before = landedEvidence(record, tip)?.previousBaseHead;
  // Legacy records, and Lead stops before any task commit, have no landing snapshot.
  if (!before) return git(record.repo, ['merge-base', tip, base]);
  const result = git(record.repo, ['merge-base', tip, before]);
  if (result === git(record.repo, ['rev-parse', tip])) throw new Error(`pre-land base head contains task tip ${tip}; no task diff base`);
  return result;
}

export const landedAt = (record, integrated, tip, baseHead) => integrated && baseHead && integrated.tip === tip
  && git(record.repo, ['merge-base', '--is-ancestor', tip, baseHead], { allowFail: true }).status === 0;

export const landLockPath = (paths) => path.join(path.dirname(paths.dir), '.land.lock');
/** The continuation for an exhausted cap: raising it is the owner's call. */
export const raiseCap = (task, flag) => `raising it is the owner's call: \`jstack budget ${task} ${flag} N --reason "owner <date>: <their words>"\``;

export function staleLandLock(paths) {
  const file = landLockPath(paths);
  if (!existsSync(file)) return null;
  const lock = readJsonTolerant(file);
  if (lock && pidAlive(lock.pid)) return null;
  return `stale land lock ${file} from pid ${lock?.pid ?? 'unknown'} (task ${lock?.task ?? 'unknown'}, ${lock?.at ?? 'unknown'}); confirm no jstack integrate is running, then remove it`;
}

// Review coverage is separate from checks: only the review can cross a computed base merge.
function reviewCoverage(ctx, revision) {
  const { record, paths } = ctx;
  const problems = [];
  const reviews = listRuns(paths).filter((r) => r.name.endsWith('review') && r.end?.revision === revision && r.end.outcome === 'completed');
  const latest = reviews.at(-1) ?? null;
  let review = null;
  let scopeChanged = false;
  if (!latest) {
    const parents = git(record.repo, ['rev-list', '--parents', '-n', '1', revision]).split(' ').slice(1);
    if (parents.length === 2 && git(record.repo, ['merge-base', '--is-ancestor', parents[1], `refs/heads/${record.base}`], { allowFail: true }).status === 0) {
      const inherited = reviewCoverage(ctx, parents[0]);
      if (inherited.covered) {
        const merged = git(record.repo, ['merge-tree', '--write-tree', ...parents], { allowFail: true });
        if (merged.status === 0 && merged.stdout.trim() === git(record.repo, ['rev-parse', `${revision}^{tree}`])) return inherited;
      }
    }
    problems.push(`no completed review of ${revision}`);
  }
  else {
    let text = null;
    try { text = readFileSync(path.join(latest.dir, 'review.md'), 'utf8'); } catch { problems.push(`review output ${latest.name}/review.md is missing`); }
    if (text !== null) {
      const reparsed = readVerdict(text).verdict;
      if (sha256(text) !== latest.end.outputSha256) problems.push(`review output ${latest.name}/review.md changed after it was recorded`);
      else if (reparsed !== latest.end.verdict) problems.push(`review record verdict ${latest.end.verdict} disagrees with its output (${reparsed})`);
      else if (latest.end.verdict === 'LAND' && latest.end.reviewCheckout?.matches !== true) problems.push(`review ${latest.name} has no record that its checkout still matched ${revision} (${latest.end.reviewCheckout?.problems?.join('; ') ?? 'recorded before this check existed'})`);
      else if (latest.end.verdict !== 'LAND') problems.push(latest.end.verdict ? `latest review of ${revision} is ${latest.end.verdict}` : `latest review of ${revision} has no readable verdict: ${latest.end.verdictProblem}`);
      else {
        // An unreadable decision log cannot grant approval. Preserve the observed
        // checks and verdict for the partial report even when scope is unknown.
        try {
          scopeChanged = latest.run?.scopeSha256 !== ownerScope(paths)?.sha256;
          if (scopeChanged) problems.push(`owner scope changed since ${latest.name}. Run jstack review ${record.project}/${record.id} --again`);
        } catch (error) {
          problems.push(`cannot verify owner scope: ${error.message}`);
        }
      }
      review = { run: latest.name, verdict: latest.end.verdict, reviewer: latest.run?.entry };
    }
  }
  return { covered: problems.length === 0, problems, review, scopeChanged };
}

// Attribute the task graph since baseRev, excluding only recorded or identifiable base imports.
// A base-import merge owns only changes differing from every parent (its own resolutions).
// Disable renames so moving evidence out is a deletion and moving it in an addition.
export function reviewEvidenceProblems(ctx, revision) {
  const { record } = ctx;
  // Task records always have baseRev; direct git-only callers may supply just a base ref.
  const base = record.baseRev ?? `refs/heads/${record.base}`;
  const tip = git(record.repo, ['rev-parse', revision]);
  const graph = new Map(git(record.repo, ['rev-list', '--parents', `${base}..${tip}`]).split('\n').filter(Boolean).map((line) => {
    const [commit, ...parents] = line.split(' ');
    return [commit, parents];
  }));
  const baseHistory = new Set(git(record.repo, ['rev-list', `refs/heads/${record.base}`]).split('\n'));
  const baseMerges = ctx.paths ? readJsonl(ctx.paths.events).filter((e) => e.kind === 'base-merged') : [];
  const owned = new Set(), visited = new Set(), pending = [tip];
  while (pending.length) {
    const commit = pending.pop();
    if (visited.has(commit) || !graph.has(commit)) continue;
    visited.add(commit);
    const parents = graph.get(commit);
    const imports = new Set(parents.slice(1).filter((parent) =>
      baseMerges.some((e) => e.merge === commit && e.baseHead === parent)
      || (!baseHistory.has(tip) && baseHistory.has(parent))));
    pending.push(...parents.filter((parent) => !imports.has(parent)));
    let changed;
    // Ordinary merges and their side branches belong to the task. Only base-import merges
    // need the all-parent intersection to omit content inherited from the base side.
    for (const parent of imports.size ? parents : parents.slice(0, 1)) {
      const entries = git(record.repo, ['diff', '--name-status', '-z', '--no-renames', '--diff-filter=AMT', parent, commit, '--', 'jstack-repro/']).split('\0');
      const paths = new Set();
      for (let i = 0; i + 1 < entries.length; i += 2) paths.add(entries[i + 1]);
      changed = changed === undefined ? paths : new Set([...changed].filter((p) => paths.has(p)));
    }
    for (const p of changed ?? []) owned.add(p);
  }
  const present = git(record.repo, ['ls-tree', '-r', '--name-only', '-z', revision, '--', 'jstack-repro/']).split('\0');
  return present.filter((p) => owned.has(p)).map((p) => `${p} is review evidence; it stays in the task records (runs/<n>-review/evidence/) and must not be committed`);
}

// A failed check is evidence too. Refresh obsolete successes on pending work,
// while retaining the original evidence for an already landed revision.
export function checkEvidence({ record, paths }, revision, land = false) {
  if (!revision || (land && !record.landChecks?.length)) return null;
  const r = readCurrentCheck(paths, path.join(paths.checks, revision + (land ? '.land.json' : '.json')));
  if (!matchesCheckPhase(record, r, revision, land)) return null;
  if (staleCasePass(record, r) && !landedAt(record, readJsonOrNull(paths.integrated), revision, `refs/heads/${record.base}`)) return null;
  return r;
}

export function revisionCases(ctx, revision, landing) {
  const regular = checkEvidence(ctx, revision);
  return [regular, landing].find(r => r?.doneCases && r.casePhase !== false)?.doneCases ?? null;
}

/** A verified LAND review (direct or computed-merge coverage), and checks at this exact revision. */
export function acceptance(ctx, revision) {
  const { record, paths } = ctx;
  const red = redSuite(ctx, revision);
  const coverage = reviewCoverage(ctx, revision);
  const { review } = coverage;
  const problems = [...reviewEvidenceProblems(ctx, revision), ...coverage.problems, ...pinProblems(record), ...harmProblems(ctx), ...doneCheckProblems(ctx)];
  for (const entry of red?.records ?? []) problems.push(`red suite check at ${revision}: ${entry.failing.map((r) => r.command).join('; ')}; ${entry.file}`);
  const briefProblem = briefIntegrity(ctx);
  if (briefProblem) problems.push(briefProblem);
  const checks = checkEvidence(ctx, revision);
  if (!checks) problems.push(`no check record for ${revision}`);
  else if (!checks.pass) problems.push(`checks failed at ${revision}${checks.problems?.length ? `: ${checks.problems.join('; ')}` : ''}`);
  return { ...(coverage.scopeChanged ? { scopeChanged: true } : {}), accepted: problems.length === 0, reviewCovered: coverage.covered && !briefProblem, problems, review, checks: checks ? { pass: checks.pass, ranAt: checks.ranAt } : null };
}

const shellQuote = (s) => /^[A-Za-z0-9_./-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`;
export function replacementHint(record) {
  return record.row ? `fix the brief or the check and start a replacement with \`--plan ${shellQuote(record.plan)} --row ${shellQuote(record.row)}\` (it supersedes this unbuilt task)` : 'fix the brief or the check and start a new task';
}
export function baseGateNext(record, reason) {
  const retry = /the base is already red|harm\/accept cases could not run cleanly/.test(reason)
    ? `if it was a flake, re-run the base checks once with \`jstack gate ${record.project}/${record.id}\`; if it stops again, report the stop. Otherwise ` : '';
  return `${retry}${replacementHint(record)}`;
}

export const budgetEvents = (paths) => readJsonl(paths.events).filter((e) => e.kind === 'budget').map((e) => ({ at: e.at, before: e.before, after: e.after, reason: e.reason }));

/** The budget in force must be the one the last budget event records (event first, then task.json). */
export function assertBudgetRecorded({ record, paths }) {
  const lastBudget = readJsonl(paths.events).filter((e) => e.kind === 'budget').at(-1);
  if (lastBudget && !isDeepStrictEqual(lastBudget.after, record.budget)) {
    throw new Error(`the last budget event in ${paths.events} is not the budget in ${paths.task} (an interrupted \`jstack budget\`); repeat \`jstack budget ${record.project}/${record.id} ... --reason "..."\``);
  }
}

/** A partial text report skips hold enrichment if decisions.jsonl could not be read. */
export function deriveStatus(ctx, { holds = true } = {}) {
  const { record, paths } = ctx;
  assertBudgetRecorded(ctx);
  const s = { task: `${record.project}/${record.id}`, worktree: record.worktree, branch: record.branch, base: record.base, baseRev: record.baseRev, notes: [] };
  s.doneCases = null;
  const superseded = readSuperseded(ctx);
  if (superseded) return { ...s, state: 'superseded', next: `use ${superseded.by}` };
  if (record.pins) s.pins = record.pins;
  const stale = staleLandLock(paths);
  if (stale) s.notes.push(stale);
  s.harms = readJsonOrNull(path.join(paths.dir, 'harm.json'));
  s.harmCases = record.harmCases ?? [];
  s.acceptCases = record.acceptCases ?? [];
  s.noHarm = record.noHarm;
  s.budgetEvents = budgetEvents(paths);
  if (briefIntegrity(ctx)) s.notes.push('WARNING: the recorded brief changed after task creation; the original hash no longer matches');
  const runs = listRuns(paths);
  Object.assign(s, commandFacts(record, paths, runs));
  const facts = new Map(buildFacts(runs, record).map((b) => [b.name, b]));
  s.runs = runs.map((r) => {
    const b = facts.get(r.name);
    return { name: r.name, outcome: r.end?.outcome ?? (r.run?.state ?? 'prepared'), verdict: r.end?.verdict ?? r.end?.reportVerdict ?? null, tip: r.end?.endTip ?? r.end?.revision ?? null,
      ...(b ? { builderCommits: b.builderCommits } : {}) };
  });
  const { used } = buildsUsed(runs);
  s.budget = { builds: `${used}/${record.budget.maxBuilds}`, reviews: `${reviewsUsed(runs)}/${record.budget.maxReviews}` };
  // A prepared handoff is intent, not a switch: the successor must have launched.
  // Use run.json evidence so a crash before the session-switched event cannot hide it.
  s.sessionSwitches = runs.filter((r) => r.run?.supervisorPid && r.run?.handoff && r.run?.previousSession).map((r) => ({
    run: r.name, sessionFile: r.run.sessionFile, previousSession: r.run.previousSession,
    previousSessionBytes: r.run.previousSessionBytes, sessionMaxBytes: r.run.sessionMaxBytes, handoff: r.run.handoff,
  }));
  for (const sw of s.sessionSwitches) s.notes.push(`${sw.run}: builder session switched from ${sw.previousSession} (${sw.previousSessionBytes ?? 'missing'} bytes; limit ${sw.sessionMaxBytes}); handoff ${sw.handoff}`);
  // Context admission evidence: pi discovers AGENTS.md/CLAUDE.md in ancestor directories too, so a
  // worktree placed under another tree inherits that tree's instructions. Surface it.
  for (const r of runs) {
    const files = r.end?.resources?.contextFiles ?? [];
    const root = r.run?.reviewTree ?? record.worktree;
    const outside = files.filter((f) => !f.startsWith(`${root}${path.sep}`));
    if (outside.length) s.notes.push(`${r.name} loaded context from outside its checkout: ${outside.join(', ')}`);
    if (r.end?.resources && !r.end.resources.available) s.notes.push(`${r.name}: effective resources unavailable (${r.end.resources.reason})`);
  }
  const active = activeRun(paths);
  try {
    const wt = worktreeState(record);
    s.tip = wt.tip;
    if (record.landChecks?.length) s.landCheckCommands = record.landChecks;
    s.dirty = wt.dirty; s.onBranch = wt.branch === record.branch;
  } catch (error) { s.tip = null; s.worktreeError = error.message; }
  if (record.landChecks?.length) s.landChecks = checkEvidence(ctx, s.tip, true);
  s.doneCases = revisionCases(ctx, s.tip, s.landChecks);
  try {
    s.baseHead = git(record.repo, ['rev-parse', `refs/heads/${record.base}`]);
    s.ahead = s.tip ? Number(git(record.repo, ['rev-list', '--count', `${s.baseHead}..${s.tip}`])) : null;
    s.baseContained = s.tip ? git(record.repo, ['merge-base', '--is-ancestor', s.baseHead, s.tip], { allowFail: true }).status === 0 : null;
  } catch (error) { s.baseError = error.message; }
  const integrated = readJsonOrNull(paths.integrated);

  const generation = existsSync(paths.events) ? checkGeneration(paths) : null;
  const unfinished = generation !== (record.checkGeneration ?? null) && !generation?.startsWith('legacy:');
  const changedStop = generation ? doneCheckStop(ctx) : null;
  const set = (state, next) => {
    s.state = state;
    const held = holds && ['changes-requested', 'base-moved', 'unverified', 'failed'].includes(state) && s.tip && heldSuite(ctx, s.tip, s.baseHead);
    if (held) next = suiteHoldText(held, s.task);
    if (changedStop && !active && !['integrated', 'uncommitted', 'broken'].includes(state)) next = changedStop;
    s.next = !active && unfinished ? `check-change is unfinished; repeat \`jstack check-change ${s.task} --reason "..."\`` : next;
    return s;
  };
  if (active) {
    const run = active.entry?.run;
    s.activeRun = { name: active.lock.run, kind: run?.kind ?? (active.holder ? active.lock.run : undefined), supervisorPid: run?.supervisorPid ?? active.holder?.pid ?? null, alive: active.alive, startedAt: run?.startedAt ?? null, progress: run?.sessionFile ? sessionProgress(run.sessionFile) : null };
    if (active.alive) return set('running', `wait: \`jstack wait ${s.task}\` (or \`jstack cancel ${s.task}\`)`);
    const fresh = run && !run.supervisorPid && Date.now() - Date.parse(active.lock.at ?? 0) < 15000;
    if (fresh) return set('starting', `wait: \`jstack wait ${s.task}\``);
    return set('interrupted', `the supervisor is gone without an end record (outcome unknown); inspect with \`jstack recover ${s.task}\`, which stops leftovers and records the state without re-running anything`);
  }
  if (landedAt(record, integrated, s.tip, s.baseHead)) {
    s.integrated = integrated;
    return set('integrated', 'done; report the result and evidence');
  }
  if (s.worktreeError) return set('broken', `worktree problem: ${s.worktreeError}`);
  const builds = runs.filter((r) => r.name.endsWith('build'));
  const lastBuild = builds.at(-1);
  const buildsLeft = record.budget.maxBuilds - used;
  if (!lastBuild && s.tip === record.baseRev) {
    const gate = readJsonl(paths.events).filter((e) => ['base-gate', 'base-gate-cleared'].includes(e.kind) && e.revision === record.baseRev).at(-1);
    if (gate?.kind === 'base-gate') return set('base-gate', `drive stopped before building: ${gate.reason}. ${baseGateNext(record, gate.reason)}`);
    return set('ready-to-build', `\`jstack build ${s.task}\``);
  }
  let newer = false, refreshSuite = false;
  if (lastBuild) {
    const e = lastBuild.end;
    s.lastBuild = { run: lastBuild.name, outcome: e.outcome, ...(e.outcome === 'no-progress' ? { reason: e.reason ?? null } : {}), reportVerdict: e.reportVerdict ?? null, commits: facts.get(lastBuild.name)?.builderCommits ?? 'unknown', progress: e.progress ?? null };
    // A failed build that left the tip and worktree as they were does not hide checks and a
    // completed review recorded after it at this exact tip; status derives from that evidence.
    const ended = Date.parse(e.endedAt ?? e.recoveredAt ?? '');
    const after = (at) => Date.parse(at ?? '') > ended;
    // The tip counts as unchanged when it is the build's start tip, or drive's own clean base merge of it.
    // After such a merge, checks from the start tip open the way; acceptance still needs checks at the merge.
    const start = lastBuild.run?.startTip;
    // Follow only drive's recorded base merges (from -> M -> M2 ...), ending at this tip.
    const merges = readJsonl(paths.events).filter((x) => x.kind === 'base-merged');
    const mergedFrom = (from) => {
      if (!from || from === s.tip) return false;
      let link = from;
      for (const m of merges) {
        if (m.tip !== link) continue;
        link = m.merge;
        if (link === s.tip) return true;
      }
      return false;
    };
    const merged = mergedFrom(start);
    const tipCheck = readCurrentCheck(paths, path.join(paths.checks, `${s.tip}.json`));
    const startCheck = merged ? readCurrentCheck(paths, path.join(paths.checks, `${start}.json`)) : null;
    newer = e.outcome !== 'completed' && !s.dirty?.length && Boolean(s.tip) && (start === s.tip || merged) && (e.endTip ?? start) === start
      && (((after(tipCheck?.ranAt) || (merged && after(startCheck?.ranAt)))
      && runs.some((r) => r.name.endsWith('review') && r.end?.outcome === 'completed' && (r.end.revision === s.tip || r.end.revision === start) && after(r.end.endedAt)))
      || (start === s.tip && after(tipCheck?.ranAt) && tipCheck.pass)
      || (merged && after(startCheck?.ranAt) && startCheck.pass));
    // A released red-suite hold takes the ordinary base-merge path even when
    // REVIEW ran the checks after a stopped or failed builder. A recorded merge
    // still needs its own checks after a restart. Never carry REVIEW to that tip.
    const pendingMerge = !tipCheck && merges.some(m => m.merge === s.tip);
    const stopped = e.outcome !== 'completed' || e.reportVerdict !== 'DONE';
    if (holds && stopped && !newer && !s.dirty?.length && s.tip !== record.baseRev
      && (pendingMerge || s.baseContained === false) && !buildInfraCause(lastBuild)) {
      // A conflict can park the merge itself. Keep routing it to the conflict stop.
      const call = readDecisions(paths).findLast(d => d.by === 'lead' && d.stop !== 'base-conflict');
      refreshSuite = call?.stop === 'suite-red' && ['PARK', 'STOP'].includes(call.decision)
        && (call.checkGeneration ?? null) === generation && after(call.at)
        && ((s.baseContained === false && call.tip === s.tip) || (pendingMerge && mergedFrom(call.tip)))
        && Boolean(redSuite(ctx, call.tip)) && !heldSuite(ctx, call.tip, s.baseHead);
    }
    if (newer) s.notes.push(`build ${lastBuild.name} ${e.outcome} without changing the tip; status is from the newer check/review evidence`);
    else if (e.outcome !== 'completed' && !refreshSuite) {
      if (buildInfraCause(lastBuild)) return set('failed', `build ${lastBuild.name} ${buildInfraCause(lastBuild)}; drive again re-runs its instruction (every build counts; cap ${record.budget.maxBuilds}): \`jstack drive ${s.task}\``);
      return set('failed', `build ${lastBuild.name} ${s.lastBuild.outcome}${e.outcome === 'interrupted' ? ' (outcome unknown)' : ''}; inspect ${path.join(lastBuild.dir, 'report.md')} and the worktree (${s.dirty?.length ?? 0} uncommitted), then \`jstack build ${s.task} --message "..."\`${buildsLeft > 0 ? '' : `; build budget exhausted: replan, or ${raiseCap(s.task, '--max-builds')}`}`);
    }
    else if (e.reportVerdict !== 'DONE') s.notes.push(`builder self-report is ${e.reportVerdict ? `VERDICT: ${e.reportVerdict}` : 'missing or malformed'}; the build is unverified`);
    if (e.progress === false) s.notes.push(`build ${lastBuild.name} made no new commit or change`);
  }
  if (s.dirty?.length) return set('uncommitted', `the worktree has ${s.dirty.length} uncommitted path(s); have the builder commit (\`jstack build ${s.task} --message "commit the intended changes"\`) or inspect them`);
  if (s.tip === record.baseRev) return set('failed', `no commit since the base; inspect the build report${lastBuild ? ` at ${path.join(lastBuild.dir, 'report.md')}` : ''}`);
  const acc = acceptance(ctx, s.tip);
  s.acceptance = acc;
  // Review attempts at this tip, split by whether a reviewer session ever started.
  const atTip = runs.filter((r) => r.name.endsWith('review') && r.end && (r.end.revision ?? r.run?.revision) === s.tip);
  s.reviewAttempts = {
    notStarted: atTip.filter(reviewNotStarted).map((r) => ({ run: r.name, stage: notStartedStage(r), error: r.end.error })),
    didNotComplete: atTip.filter((r) => !reviewNotStarted(r) && r.end.outcome !== 'completed').map((r) => ({ run: r.name, outcome: r.end.outcome })),
  };
  const lastReview = runs.filter((r) => r.name.endsWith('review')).at(-1);
  const notStarted = lastReview && reviewNotStarted(lastReview) && atTip.at(-1) === lastReview ? lastReview : null;
  const retryReview = notStarted ? `${describeNotStarted(notStarted)}. Nothing was reviewed; it does not count toward the review budget or the two-failure stop. Fix the cause, then retry with \`jstack drive ${s.task}\` (or \`jstack review ${s.task}\`)` : null;
  const red = redSuite(ctx, s.tip);
  if (lastBuild && lastBuild.end.reportVerdict !== 'DONE' && !acc.review && !newer && !refreshSuite) {
    return set('unverified', `the builder reported ${lastBuild.end.reportVerdict ?? 'no verdict'}; read the report, then repair with \`jstack build ${s.task} --message "..."\` or review anyway with \`jstack review ${s.task}\``);
  }
  if (!s.baseContained && (acc.reviewCovered || acc.review?.verdict !== 'SEND-BACK')) return set('base-moved', `${refreshSuite ? 'red suite' : 'reviewed'} at ${s.tip.slice(0, 12)}, but ${record.base} moved to ${s.baseHead.slice(0, 12)}; \`jstack drive ${s.task}\` merges the base and re-runs checks, or calls the Lead on conflict`);
  if (acc.accepted) {
    return set('accepted', `\`jstack integrate ${s.task}\``);
  }
  const reviewSentBack = acc.review?.verdict === 'SEND-BACK';
  const checksFailed = (acc.checks && !acc.checks.pass) || Boolean(red);
  if (reviewSentBack || checksFailed) {
    // A red suite belongs to the Lead. Otherwise advertise only repairs admission accepts.
    const repair = red && !reviewSentBack ? null : repairInput(ctx, s.tip);
    return set('changes-requested', buildsLeft <= 0 ? `repair budget exhausted: preserve the work, diagnose and replan, or report the blocker; ${raiseCap(s.task, '--max-builds')}`
      : red && !reviewSentBack ? `\`jstack drive ${s.task}\` (a suite check is red at ${s.tip.slice(0, 12)}; drive calls the Lead)`
      : repair ? `\`jstack build ${s.task}\` (repair from the ${repair.kind === 'review' ? 'review findings' : 'failed checks'})`
      : `no repair input at ${s.tip.slice(0, 12)}; \`jstack build ${s.task} --message "..."\``);
  }
  if (acc.scopeChanged) return set('ready-for-review', retryReview ?? `owner scope changed. Run \`jstack drive ${s.task}\` or \`jstack review ${s.task} --again\``);
  if (!acc.checks) return set('ready-for-review', retryReview ?? `\`jstack check ${s.task}\` and \`jstack review ${s.task}\``);
  if (!acc.review) return set('ready-for-review', retryReview ?? `\`jstack review ${s.task}\``);
  return set('unverified', `review evidence is not usable: ${acc.problems.join('; ')}`);
}


export function formatStatus(s) {
  const lines = [`${s.task}: ${s.state.toUpperCase()}`];
  lines.push(`  next: ${s.next}`);
  if (s.doneCases) lines.push(`  ${caseText(s.doneCases)}`);
  for (const pin of s.pins ?? []) lines.push(`  pin: ${pin.path} sha256 ${pin.sha256} (${pin.source})`);
  if (s.noHarm) lines.push(`  no-harm (still risky): ${s.noHarm}`);
  for (const [role, commands, results] of [['harm', s.harmCases, s.harms?.results], ['accept', s.acceptCases, s.harms?.acceptResults]]) for (const [i, command] of (commands ?? []).entries()) {
    const r = results?.[i]?.command === command ? results[i] : null;
    lines.push(`  ${role}: ${command} — ${r ? `exit ${r.exit}${r.timedOut ? ', timed out' : ''}; ${r.log}\n${String(r.tail ?? '').split('\n').map((line) => `      | ${line}`).join('\n')}` : 'not recorded'}`);
  }
  if (s.tip) lines.push(`  tip ${s.tip.slice(0, 12)} on ${s.branch}; base ${s.base} ${s.baseHead?.slice(0, 12) ?? '?'}; ahead ${s.ahead ?? '?'}${s.baseContained === false ? ' (base moved)' : ''}`);
  if (s.dirty?.length) lines.push(`  uncommitted: ${s.dirty.slice(0, 8).join(' | ')}${s.dirty.length > 8 ? ' …' : ''}`);
  if (s.activeRun) {
    const p = s.activeRun.progress;
    lines.push(`  active: ${s.activeRun.name} supervisor ${s.activeRun.supervisorPid ?? '?'} ${s.activeRun.alive ? 'alive' : 'NOT alive'}${p ? `; ${p.assistantMessages} model turns, ${p.toolResults} tool results, last activity ${p.lastActivity}` : ''}`);
  }
  if (s.lastBuild) lines.push(`  last build: ${s.lastBuild.run} ${s.lastBuild.outcome}${s.lastBuild.reason ? ` (${s.lastBuild.reason})` : ''}, report ${s.lastBuild.reportVerdict ?? 'unreadable'}, ${s.lastBuild.commits ?? '?'} commit(s)`);
  if (s.acceptance) {
    lines.push(`  review: ${s.acceptance.review ? `${s.acceptance.review.verdict ?? 'unread'} (${s.acceptance.review.run})` : 'none at tip'}; checks: ${s.acceptance.checks ? (s.acceptance.checks.pass ? 'pass' : 'FAIL') : 'none at tip'}`);
    if (!s.acceptance.accepted) for (const p of s.acceptance.problems) lines.push(`    - ${p}`);
  }
  if (s.landCheckCommands?.length) lines.push(`  land checks: ${s.landChecks ? (s.landChecks.pass ? 'pass' : 'FAIL') : 'none at tip'}`);
  const ra = s.reviewAttempts;
  if (ra?.notStarted.length) lines.push(`  reviews that did not start at tip (infrastructure; not counted): ${ra.notStarted.map((r) => `${r.run} (${r.stage}: ${r.error})`).join('; ')}`);
  if (ra?.didNotComplete.length) lines.push(`  reviews that started and did not complete at tip (two in a row stop): ${ra.didNotComplete.map((r) => `${r.run} ${r.outcome}`).join('; ')}`);
  for (const b of s.runs ?? []) if (b.name.endsWith('build')) lines.push(`  build ${b.name}: ${b.outcome}, ${b.builderCommits} builder commit(s)`);
  if (s.budget) lines.push(`  budget used: builds ${s.budget.builds}, reviews ${s.budget.reviews}`);
  for (const e of s.budgetEvents ?? []) lines.push(`  budget change (${e.at}; next run only): ${JSON.stringify(e.before)}→${JSON.stringify(e.after)} "${e.reason}"`);
  for (const n of s.notes) lines.push(`  note: ${n}`);
  if (s.integrated) lines.push(`  integrated ${s.integrated.tip.slice(0, 12)} into ${s.base} at ${s.integrated.at}`);
  return lines.join('\n');
}
