#!/usr/bin/env node
// jstack — build tool: brief -> pi builder -> project checks -> independent review -> local integration.
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { NAME, removeEmptyTwin, neverBuilt, readSuperseded, refuseSuperseded, acquireRowLock, acquireLock, lockHolder, releaseLock, event, findTask, rowDependencies, git, listRuns, now, pinProblems, readJsonl, readCurrentCheck, readJsonOrNull, recordsRoot, recordBudgetChange, recordCheckChange, sha256, taskPaths, worktreesRoot, writeJsonAtomic, SCHEMA } from '../lib/store.mjs';
import { DEFAULT_BUILDER, DEFAULT_REVIEWER, parseModel } from '../lib/launch.mjs';
import { cancel, describeNotStarted, recover, reviewNotStarted, startBuild, startReview, supervise, waitRun, worktreeState } from '../lib/runs.mjs';
import { REUSE_VERSION, checksEnvHash, checksHash, landChecksPassed, passed, redSuite, runChecks } from '../lib/checks.mjs';
import { baseRuleText, captureHarmInputs, changedBaseText, hasBaseCases, harmFiles, harmKey, harmProblems, offendsAtBase, runChangedAtBase, runHarms, validateHarmStart } from '../lib/harm.mjs';
import { parseCommandBudgets } from '../lib/command-budget.mjs';
import { caseDecision, caseProblem } from '../lib/done-cases.mjs';
import { taskChecks, validateHarms } from '../lib/task-checks.mjs';
import { baseGateNext, replacementHint, deriveStatus, formatStatus, raiseCap, reviewEvidenceProblems, taskBase } from '../lib/status.mjs';
import { integrate, withLandLock } from '../lib/integrate.mjs';
import { buildInfraCause } from '../lib/build-class.mjs';
import { HARMS, addNote, briefWarnings, handoff, search } from '../lib/continuity.mjs';
import { DEFAULT_LEAD, answer, doctorLead, heldSuite, outsideCheckFiles, readDecisions, runLead, standingCall, stopFor, suiteHoldText } from '../lib/lead.mjs';
import { playbookConfig, playbookNames, playbookRecord } from '../lib/playbooks.mjs';
import { report, ownerReport } from '../lib/report.mjs';
import { writeSummary } from '../lib/summary.mjs';
import { recordClaim } from '../lib/claims.mjs';
import { runAgent } from '../lib/agent.mjs';
import { DEFAULT_READER, planRows, checkTrace, commitTrace, logFile, logReader, logReaderFailure, probeTrace, readerFile, readerProblems, readersDir, seedAnchor } from '../lib/trace.mjs';

import { bindPlanRow, checkPlan } from '../lib/plan.mjs';
import { ArtifactTransportError, decodeArtifact, emitArtifact } from '../lib/artifact.mjs';

const USAGE = `usage: jstack <command> [options]

  artifact emit <file> --tag T
                              emit a checked, sent-twice file transport to stdout
  artifact decode <log> --tag T --out <file>
                              recover and verify an artifact; transport errors exit 2 and keep the log

  plan check <plan.md> [--request <file>] [--json]
                              check outcome journeys, evidence and request sentence coverage
  start --repo <path> --brief <file> (--trace <dir> | --no-data "<why>") [--id <task>] [--base <branch>]
        [--plan <plan.md>] [--row <id>] (plan defaults to <trace dir>/plan.md; row plans require --row)
        [--landed <depRow>=<commit>]... [--cut "<promise>"]... [--reason "owner <date>: <words>"]
        [--done "<cmd>"]... [--land-check "<cmd>"]... [--command-budget <name>=<n>]... (--harm "<cmd>"... | --no-harm "<why>") [--accept "<cmd>"]... [--pin <file>]... --check "<suite>" [--check "<suite>"]...
        --playbook ${[...playbookNames(), 'none'].join('|')} [--lead opus|sonnet|fable]
        [--min-cases pos=N,neg=M | --no-min-cases "<why>"]
                              feature/bug-fix require exactly one; whole numbers, at least one above 0.
                              Done logs use ok|FAIL [pos] <label> (act) or [neg] <label> (refuse), with optional TAP '# '.
                              Count each label once per kind on regular done checks, or at landing if all done checks run there.
                              A FAIL marker blocks the candidate even with exit 0.
        [--builder provider/model[:thinking]] [--reviewer provider/model[:thinking]]
        [--max-builds N] [--max-reviews N] [--no-progress-secs N] [--command-wait-secs N]
        [--session-max-bytes N] (builder session limit; default 10485760)
        [--review-secs N] [--stall-secs N]
                              create the task record, copy the brief, create the task worktree;
                              --trace refuses unless \`trace check\` passes on <dir>/trace.md and
                              <dir>/plan.md, then copies the trace files into the record;
                              --no-data records why no output reads data and adds it to the brief;
                              --landed records an owner-accepted dependency already on the base branch
  build <task> [--message "..."] [--wait]
                              launch the pi builder (first build, or a repair from review/check evidence)
  gate <task>                 run the base checks once before the first build; print each done
                              check's and harm case's exit and log tail; drive reuses unchanged base evidence
  check <task> [--land]       run checks fail-fast at the exact committed tip; --land runs only land checks
                              --land-check declares gate/landing-only done checks; --command-budget
                              limits named commands per build (positive whole n); checks only count
  check-change <task> --reason "owner <date>: <words>"
                              re-pin check files with the owner's reason; refuses missing files or an active run
  review <task> [--again] [--wait]
                              independent pi review of the exact tip in a disposable detached checkout
  drive <task> [--no-land] [--timeout-secs N]
                              build -> checks -> review; at each judgment stop a fresh read-only Lead
                              decides; lands the accepted tip locally unless --no-land
                              exit 0: integrated, or accepted with --no-land; exit 1: any other end
                              (including timeout); read the stdout stop line for what to do
  doctor lead [<task>] [--timeout-secs N]
                              explicitly test Lead sign-in (default 180 seconds); writes no task records
  answer <task> [--scope] "<text>"
                              the next Lead reads the answer. --scope also updates the brief
                              for future builders and reviewers and requires a fresh approval
  claim <task> --outcome O<n> --cite <path> "<claim>"
  claim <task> --promise "<promise>" --cite <path> "<claim>"
                              cite a file; outside files are copied into records (max 50 MiB)
                              SUMMARY.md is a view: cite the file it summarises instead
  report <task> [--json]      owner report: five lines and the SUMMARY path, relayed verbatim
                              (--json: the full facts from records)
  status <task> [--json]      evidence-derived state and the next action
  wait <task> [--timeout-secs N]
  cancel <task>               stop the task's active run (its process group only); work is kept
  recover <task>              finalize a run whose supervisor died; stops leftovers, re-runs nothing
  integrate <task>            fast-forward the base branch to the accepted tip
  note <task> --kind decision|observation|proposal|question --source "<who, when>" "<text>"
                              all four kinds reach each Lead, with kind and source; only a new
                              owner-sourced decision (source starts with owner) gets a standing
                              PARK/STOP a fresh Lead; it does not itself lift the PARK
  handoff <task>              sourced continuation summary for a fresh session
  search <query> [--project P]
  tasks [--project P]
  budget <task> [--max-builds N] [--max-reviews N]
         [--no-progress-secs N] [--command-wait-secs N] [--session-max-bytes N]
         [--review-secs N] [--stall-secs N] --reason "<why>"
                              set at least one limit; positive whole numbers only (seconds <= 2147483).
                              Recorded before/after with the reason; applies from the next run,
                              never to an active run. --stall-secs is for reviews only;
                              builds use --no-progress-secs. There is no build-seconds limit.
                              Every build counts; reviews count when completed.
  trace commit <trace.md>     freeze the H and M rows' predictions (cost, predicted) in <trace.md>.jsonl
  trace probe <trace.md> --run "sh probes.sh <data dir>"
                              run the trace's probes.sh once every H and M prediction is committed and
                              unchanged; log its time and script hash and keep its output beside the trace
  trace read <trace.md> --prompt-file f [--cwd <data copy>] [--model provider/model[:thinking]]
  trace read <trace.md> --fallback "<why>" --from <reader output>
                              run the trace reader (prompts/trace-reader.md, default ${DEFAULT_READER})
                              after the rows are measured; only after that reader failed, log a
                              same-family fallback's output
  trace check <trace.md> --plan <plan.md>
                              the gate before a plan reaches the owner: every plan line rests on
                              trace rows or says "no external data", measured rows quote what a
                              logged probe printed, predictions were committed before the probe
                              that measures them, and a logged reader's rows and gaps reach the trace
  agent --model provider/model[:thinking] [--mode read|review|write] [--cwd dir]
        [--prompt-file f | --prompt "..."] [--system-file f] [--out f] [--max-secs N]
                              one headless pi agent on any model family (panels, second opinions)

  <task> is <project>/<id> or a unique <id>. Records: ${recordsRoot()}
`;

function parse(argv, spec) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { opts._.push(a); continue; }
    const name = a.slice(2);
    if (!(name in spec)) throw new Error(`unknown option ${a}`);
    if (spec[name] === 'bool') { opts[name] = true; continue; }
    const v = argv[++i];
    if (v === undefined) throw new Error(`${a} needs a value`);
    if (spec[name] === 'list') (opts[name] ??= []).push(v); else opts[name] = v;
  }
  return opts;
}
const int = (v, name, def) => {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`--${name} must be a positive whole number`);
  return n;
};
const out = (s) => process.stdout.write(`${s}\n`);

async function cmdStart(argv) {
  const o = parse(argv, { plan: 'str', row: 'str', landed: 'list', cut: 'list', reason: 'str', trace: 'str', 'no-data': 'str', repo: 'str', brief: 'str', id: 'str', base: 'str', 'land-check': 'list', 'command-budget': 'list', done: 'list', harm: 'list', accept: 'list', 'no-harm': 'str', pin: 'list', check: 'list', builder: 'str', reviewer: 'str', lead: 'str', playbook: 'str', 'min-cases': 'str', 'no-min-cases': 'str', 'max-builds': 'str', 'max-reviews': 'str', 'session-max-bytes': 'str', 'build-secs': 'str', 'no-progress-secs': 'str', 'command-wait-secs': 'str', 'review-secs': 'str', 'check-secs': 'str', 'stall-secs': 'str' });
  if (!o.repo || !o.brief) throw new Error('start needs --repo and --brief');
  const choices = [...playbookNames(), 'none'];
  if (!choices.includes(o.playbook)) throw new Error(`start needs --playbook ${choices.join('|')}${o.playbook === undefined ? '' : `; unknown playbook ${JSON.stringify(o.playbook)}`}; none keeps read-only, no-base-gate behaviour`);
  if (o.playbook !== 'none') playbookConfig(o.playbook);
  const minCases = caseDecision(o['min-cases'], o['no-min-cases'], o.playbook);
  if (o['build-secs'] !== undefined) {
    int(o['build-secs'], 'build-secs');
    process.stderr.write('warning: --build-secs is deprecated and ignored; use --no-progress-secs and --command-wait-secs\n');
  }
  if (Boolean(o.trace) === Boolean(o['no-data']?.trim())) throw new Error('start needs exactly one of --trace <dir> (a data trace that passes `jstack trace check`) or --no-data "<why no output reads a surface the change does not write>"');
  let traceCheck = null;
  if (o.trace) {
    const dir = path.resolve(o.trace);
    traceCheck = checkTrace(path.join(dir, 'trace.md'), path.join(dir, 'plan.md'));
    if (!traceCheck.ok) throw new Error(`the data trace in ${dir} does not pass \`jstack trace check\`; start refused:\n${traceCheck.problems.map((p) => `  ${p}`).join('\n')}`);
  }
  const suite = o.check ?? [];
  const landChecks = [...new Set(o['land-check'] ?? [])];
  const commandBudgets = parseCommandBudgets(o['command-budget']);
  const declaredDone = [...new Set([...(o.done ?? suite.slice(0, 1)), ...landChecks])];
  const harmCases = o.harm ?? [];
  const acceptCases = o.accept ?? [];
  validateHarms(declaredDone, harmCases, o['no-harm'], o.playbook);
  validateHarms(declaredDone, acceptCases, undefined, undefined);
  // One execution satisfies both declarations when a command is repeated; its done role wins.
  const checks = o.done || landChecks.length ? [...new Set([...declaredDone, ...suite])] : suite;
  if (!suite.length) throw new Error('declare the project checks with --check "<cmd>" (repeatable); acceptance needs passing project checks at the reviewed revision');
  const top = realpathSync(git(path.resolve(o.repo), ['rev-parse', '--show-toplevel']));
  const common = realpathSync(path.resolve(top, git(top, ['rev-parse', '--git-common-dir'])));
  const mainCheckout = path.basename(common) === '.git' ? path.dirname(common) : top;
  const project = path.basename(mainCheckout);
  const base = o.base ?? git(top, ['branch', '--show-current']);
  if (!base) throw new Error('repository is on a detached HEAD; pass --base <branch>');
  if (base.startsWith('jstack/')) throw new Error(`${base} is another task's branch; depend on that task and wait for it to land, or pass --base <real branch>`);
  const baseRev = git(top, ['rev-parse', '--verify', `refs/heads/${base}^{commit}`]);
  await validateHarmStart({ repo: mainCheckout, worktree: top, baseRev, checks, doneChecks: declaredDone, harmCases, acceptCases, budget: { checkSecs: int(o['check-secs'], 'check-secs', 1800) } });
  const selectedPlan = o.plan ? path.resolve(o.plan) : o.trace ? path.resolve(o.trace, 'plan.md') : null;
  if (selectedPlan && o.row === undefined) {
    const rows = planRows(readFileSync(selectedPlan, 'utf8')).map((r) => r.id).filter(Boolean);
    if (rows.length || o.plan !== undefined) throw new Error(`start needs --row <id> for ${selectedPlan}; row ids: ${rows.join(', ') || '(none)'}`);
  }
  if (o.landed?.length && o.row === undefined) throw new Error('--landed needs --row and a plan');
  const briefText = readFileSync(path.resolve(o.brief), 'utf8');
  if (o.cut?.length && o.row === undefined) throw new Error('--cut needs --row and a plan');
  let servedPromises;
  let servedOutcomes;
  let outcomePlan;
  let dependsOn;
  let dependencies;
  let supersedable = [];
  const landedDependencies = [];
  if (o.row !== undefined) {
    outcomePlan = selectedPlan;
    if (!outcomePlan) throw new Error('--row needs --plan <plan.md> or --trace <dir>');
    ({ servedOutcomes, servedPromises, dependencies } = bindPlanRow(outcomePlan, o.row, briefText, o.cut, o.reason));
  }
  for (const value of o.landed ?? []) {
    const match = /^([^=]+)=(.+)$/.exec(value);
    if (!match) throw new Error(`invalid --landed ${value}; expected <depRow>=<commit>`);
    const [, row, revision] = match;
    if (!dependencies?.includes(row)) throw new Error(`--landed row ${row} is not in ${o.row}'s depends-on`);
    if (landedDependencies.some((d) => d.row === row)) throw new Error(`duplicate --landed row ${row}`);
    if (!/^owner\b/.test(o.reason ?? '')) throw new Error('--landed needs --reason "owner <date>: <words>"');
    // Resolve in the selected repository, not the CLI's cwd or a task worktree's HEAD.
    const resolved = git(mainCheckout, ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`], { allowFail: true });
    if (resolved.status !== 0) throw new Error(`--landed commit ${revision} does not resolve in ${mainCheckout}`);
    const commit = resolved.stdout.trim();
    if (git(mainCheckout, ['merge-base', '--is-ancestor', commit, baseRev], { allowFail: true }).status !== 0) throw new Error(`--landed commit ${revision} is not on base ${base}`);
    landedDependencies.push({ row, commit, reason: o.reason });
  }
  const title = briefText.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '') ?? 'task';
  const id = o.id ?? `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task'}-${now().slice(0, 10)}`;
  if (!NAME.test(id) || !NAME.test(project)) throw new Error(`invalid task or project name: ${project}/${id}`);
  const paths = taskPaths(project, id);
  if (existsSync(paths.task)) throw new Error(`task ${project}/${id} already exists; use \`jstack status ${project}/${id}\``);
  const branch = `jstack/${id}`;
  if (git(top, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true }).status === 0) throw new Error(`branch ${branch} already exists`);
  const worktree = path.join(worktreesRoot(), project, id);
  if (existsSync(worktree)) throw new Error(`worktree path ${worktree} already exists`);
  // Discover command-named files exactly as the Lead does; indirect inputs are explicit.
  // Hash before creating records/worktrees, so an invalid --pin leaves no partial task.
  const pinSources = new Map(outsideCheckFiles({ worktree, checks, doneChecks: declaredDone }).map((p) => [p, 'command']));
  for (const p of harmFiles({ worktree: top, checks, doneChecks: declaredDone, harmCases })) pinSources.set(p, 'harm');
  if (acceptCases.length) for (const p of harmFiles({ worktree: top, checks, doneChecks: declaredDone, acceptCases })) pinSources.set(p, 'accept');
  for (const p of o.pin ?? []) {
    const absolute = path.resolve(p);
    pinSources.set(absolute, pinSources.has(absolute) ? 'command,--pin' : '--pin');
  }
  const pins = [...pinSources].map(([p, source]) => {
    try { return { path: p, sha256: sha256(readFileSync(p)), source }; }
    catch { throw new Error(`cannot pin missing or unreadable check file: ${p}`); }
  });
  const warnings = briefWarnings(briefText);
  const playbook = o.playbook === 'none' ? null : playbookRecord(o.playbook);
  const builder = parseModel(o.builder, DEFAULT_BUILDER);
  const reviewer = parseModel(o.reviewer, DEFAULT_REVIEWER);
  const budget = {
    maxBuilds: int(o['max-builds'], 'max-builds', 8), maxReviews: int(o['max-reviews'], 'max-reviews', 4),
    sessionMaxBytes: int(o['session-max-bytes'], 'session-max-bytes', 10485760),
    noProgressSecs: int(o['no-progress-secs'], 'no-progress-secs', 1800),
    commandWaitSecs: int(o['command-wait-secs'], 'command-wait-secs', 2700), reviewSecs: int(o['review-secs'], 'review-secs', 1800),
    checkSecs: int(o['check-secs'], 'check-secs', 1800), stallSecs: int(o['stall-secs'], 'stall-secs', 300),
  };
  const harmInputs = captureHarmInputs({ worktree: top, checks, doneChecks: declaredDone, harmCases, acceptCases });
  const planRealpath = outcomePlan ? realpathSync(outcomePlan) : undefined;
  const releaseRow = outcomePlan && acquireRowLock({ project, repo: mainCheckout, planRealpath, row: o.row, id });
  const locked = [], marked = [];
  let record;
  try {
    if (outcomePlan) ({ dependsOn, supersedable } = rowDependencies({ project, repo: mainCheckout, plan: outcomePlan, planRealpath, row: o.row, dependencies, base, landedDependencies }));
    for (const twin of supersedable) {
      try { acquireLock(twin.paths, { run: 'supersede', holder: lockHolder() }); }
      catch (error) { throw new Error(`task ${twin.task} has an active or unrecovered run: ${error.message}`); }
      locked.push(twin);
    }
    for (const twin of locked) {
      if (readSuperseded(twin) || !neverBuilt(twin)) throw new Error(`task ${twin.task} changed while this start ran; start again`);
    }
    try {
      for (const twin of locked) {
        writeJsonAtomic(twin.paths.superseded, { by: `${project}/${id}`, at: now(), baseRev: twin.record.baseRev });
        marked.push(twin);
      }
  mkdirSync(paths.dir, { recursive: true });
  copyFileSync(path.resolve(o.brief), paths.brief);
  let dataTrace;
  if (o.trace) {
    const dir = path.resolve(o.trace); const dest = path.join(paths.dir, 'trace');
    const t = path.join(dir, 'trace.md');
    const files = [t, logFile(t), `${t}.probes`, readersDir(t), readerFile(t), path.join(dir, 'probes.sh'), path.join(dir, 'plan.md')].filter((f) => existsSync(f));
    mkdirSync(dest, { recursive: true });
    for (const f of files) cpSync(f, path.join(dest, path.basename(f)), { recursive: true });
    seedAnchor(path.join(dest, 'trace.md'));
    dataTrace = { source: dir, copied: dest, sha256: sha256(readFileSync(t)), counts: traceCheck.counts };
  } else {
    dataTrace = { empty: o['no-data'].trim() };
    const DATA_FILE = /\.(csv|tsv|jsonl|ndjson|parquet|xlsx|xls|sqlite3?|db)\b/i;
    const named = [readFileSync(paths.brief, 'utf8'), ...checks].join('\n').match(DATA_FILE);
    if (named) process.stderr.write(`warning: --no-data, but the brief or a check names a data file (${named[0]}); if an output reads it, run the data trace instead\n`);
    appendFileSync(paths.brief, `\n## Data trace\nEmpty: ${dataTrace.empty}\n`);
  }
  mkdirSync(path.dirname(worktree), { recursive: true });
  git(top, ['worktree', 'add', '-b', branch, worktree, baseRev]);
  record = {
    schema: SCHEMA, id, project, repo: mainCheckout, base, baseRev, branch, worktree: realpathSync(worktree),
    brief: { source: path.resolve(o.brief), sha256: sha256(readFileSync(paths.brief)) },
    checks, ...(landChecks.length ? { landChecks } : {}), ...(Object.keys(commandBudgets).length ? { commandBudgets } : {}), pins, harmCases, ...(acceptCases.length ? { acceptCases } : {}), ...(harmInputs.length ? { harmInputs } : {}), ...(o['no-harm'] ? { noHarm: o['no-harm'].trim() } : {}), ...((o.done || landChecks.length) ? { doneChecks: [...new Set(declaredDone)] } : {}),
    builder, reviewer,
    lead: { ...DEFAULT_LEAD, ...(o.lead ? { model: o.lead } : {}) },
    playbook, dataTrace, minCases, noMinCases: o['no-min-cases'] ?? null,
    ...(servedOutcomes ? { plan: outcomePlan, planRealpath, row: o.row, outcomes: servedOutcomes, dependsOn } : {}),
    ...(landedDependencies.length ? { landedDependencies } : {}),
    ...(servedPromises ? { promises: servedPromises } : {}),
    budget,
    createdAt: now(),
  };
  if (record.builder.provider === record.reviewer.provider && record.builder.model === record.reviewer.model) {
    warnings.push('builder and reviewer use the same model; review is still a separate session without the builder\'s reasoning, but model variety is lost');
  }
  writeJsonAtomic(paths.task, record);
  event(paths, 'created', { base, baseRev, worktree: record.worktree, brief: record.brief });
  for (const dependency of landedDependencies) event(paths, 'dependency-landed', dependency);
    } catch (error) {
      // Once the successor is published it can build: keep its predecessors
      // superseded even if a later creation step (such as the event append) fails.
      if (!existsSync(paths.task)) {
        for (const twin of marked) rmSync(twin.paths.superseded, { force: true });
      }
      throw error;
    }
    for (const twin of marked) {
      event(twin.paths, 'superseded', { by: `${project}/${id}` });
      out(removeEmptyTwin(twin));
    }
    out(`created ${project}/${id}\n  brief ${paths.brief}\n  worktree ${record.worktree} (${branch} from ${base} @ ${baseRev.slice(0, 12)})\n  checks: ${checks.join(' ; ')}`);
    for (const w of warnings) out(`  warning: ${w}`);
    out(`next: jstack build ${project}/${id}`);
    for (const twin of marked) out(`supersedes ${project}/${twin.task} (never built)`);
  } finally {
    try { for (const twin of locked.reverse()) releaseLock(twin.paths, 'supersede'); }
    finally { releaseRow?.(); }
  }
}

const ctxOf = (ref) => findTask(ref);

// The record `jstack gate` wrote, if it still covers this base, check list, check environment,
// the content of each file outside the worktree a check names, and a clean worktree. It keeps
// failures, so any input the verdict depends on must be in this key.
const gateFile = (paths) => path.join(paths.dir, 'gate.json');
const checkFileHashes = (record) => Object.fromEntries(outsideCheckFiles(record, record.checks).map((p) => {
  try { return [p, sha256(readFileSync(p))]; } catch { return [p, null]; }
}));
function gateRecord({ record, paths }) {
  const g = readCurrentCheck(paths, gateFile(paths));
  if (g?.reuseVersion !== REUSE_VERSION || !g.doneCases || g.revision !== record.baseRev || g.checksHash !== checksHash(record.checks) || g.problems?.length) return null;
  if (!g.envHash || g.envHash !== checksEnvHash(record)) return null;
  if (hasBaseCases(record) && (!g.harms || g.harms.stale || g.harms.problems.length || JSON.stringify(g.harms.key) !== JSON.stringify(harmKey(record)))) return null;
  for (const [commands, results] of [[record.harmCases ?? [], g.harms?.results ?? []], [record.acceptCases ?? [], g.harms?.acceptResults ?? []]]) {
    if (commands.length !== results.length || commands.some((c, i) => results[i]?.command !== c)) return null;
  }
  if (!g.files || JSON.stringify(g.files) !== JSON.stringify(checkFileHashes(record))) return null;
  if (g.results?.length !== record.checks.length || g.results.some((x, i) => x.command !== record.checks[i])) return null;
  const wt = worktreeState(record);
  return wt.tip === record.baseRev && !wt.dirty.length ? g : null;
}

/**
 * Playbook prerequisites, checked in code at the base before the first build. Explicit done checks
 * (or the first check in legacy records) are repros/pins; remaining checks are the project suite.
 * - feature, bug-fix: every done check must fail at base, or it proves nothing;
 * - refactor: every pin must pass at base;
 * - every playbook: the suite must pass at base, so a failure the builder did not cause is never
 *   sent to it (nana-pi's red-on-base).
 * Returns a reason to stop, or null.
 *
 * `jstack gate` runs it once after start and prints each done check's exit and log tail, so the
 * Front can see a done check fail for the wrong reason. drive reuses that record (gate.json) while
 * the worktree is still clean at baseRev and the check list, check environment and outside check
 * files are the same.
 */
async function baseGate(ctx, { gate = false, fresh = false, repeat } = {}) {
  const { record, paths } = ctx;
  if (!record.playbook && !record.minCases && !gate && !hasBaseCases(record)) return null;
  const reused = gate ? null : gateRecord(ctx);
  const files = gate ? checkFileHashes(record) : null;
  let r;
  try { r = reused ?? await runChecks(ctx, { fresh, all: true, via: gate ? 'gate' : 'drive', repeat }); }
  catch (error) { refuseSuperseded(ctx); throw error; }
  refuseSuperseded(ctx);
  const entries = taskChecks(record);
  const harms = reused?.harms ?? await runHarms(ctx);
  for (const x of [...harms.results, ...(harms.acceptResults ?? [])]) {
    out(`  ${(harms.acceptResults ?? []).includes(x) ? 'accept' : 'harm'} (exit ${x.exit}${x.timedOut ? ', timed out' : ''}) ${x.command} — ${x.log}`);
    out(x.tail.trimEnd().split('\n').slice(-15).map((l) => `      | ${l}`).join('\n'));
  }
  if (gate) {
    writeJsonAtomic(gateFile(paths), { reuseVersion: REUSE_VERSION, doneCases: r.doneCases, recordFile: r.recordFile, checkGeneration: r.checkGeneration, revision: r.revision, checksHash: r.checksHash, envHash: r.envHash, files, harms, problems: r.problems, results: r.results, ranAt: r.ranAt });
    out(`gate: base checks at ${r.revision.slice(0, 12)}`);
    for (const [i, x] of r.results.entries()) {
      out(`  ${entries[i].role} ${x.exit === 0 && !x.timedOut ? 'pass' : 'FAIL'} (exit ${x.exit}${x.timedOut ? ', timed out' : ''}, ${Math.round(x.durationMs / 1000)}s) ${x.command} — ${x.log}`);
      // Every done check's tail, so a wrong-reason failure is visible; a suite check's only when it fails.
      if (entries[i].role === 'done' || x.exit !== 0 || x.timedOut) out(x.tail.trimEnd().split('\n').slice(-15).map((l) => `      | ${l}`).join('\n'));
    }
  } else {
    out(`drive: base checks at ${record.baseRev.slice(0, 12)}${reused ? ` reused from \`jstack gate\` (ran ${reused.ranAt})` : ''}: ${r.results.map((x) => `${x.exit === 0 && !x.timedOut ? 'pass' : 'FAIL'} ${x.command}${x.reusedFrom ? ` (reused from ${x.reusedFrom.record})` : ''}`).join('; ')}`);
  }
  const shortage = caseProblem(r.doneCases, record.minCases);
  if (shortage) {
    out(shortage);
    event(paths, 'base-gate', { revision: record.baseRev, reason: shortage });
    return shortage;
  }
  if (r.problems.length) return `base checks could not run cleanly: ${r.problems.join('; ')}; ${gate ? 'gate' : 'drive'} again to re-run them`;
  const acceptedHarm = harms.results.find((x) => x.exit === 0 && !x.timedOut && !x.signal && !x.error);
  const rejectedAccept = (harms.acceptResults ?? []).find((x) => Number.isInteger(x.exit) && x.exit !== 0 && !x.timedOut && !x.signal && !x.error);
  const harmStop = harms.problems.length ? `harm/accept cases could not run cleanly: ${harms.problems.join('; ')}`
    : acceptedHarm ? `the done check cannot fail on harm ${acceptedHarm.command}`
    : rejectedAccept ? `the done check rejects a legitimate alternative ${rejectedAccept.command}` : null;
  if (harmStop) {
    event(paths, 'base-gate', { revision: record.baseRev, reason: harmStop });
    return harmStop;
  }
  const greenLand = r.results.filter(x => record.landChecks?.includes(x.command) && passed(x));
  if (greenLand.length) {
    const why = greenLand.map(x => `land check \`${x.command}\` already passes at base; it must fail before the change`).join('; ');
    event(paths, 'base-gate', { revision: record.baseRev, reason: why });
    return why;
  }
  if (!record.playbook) return null;
  const ok = (x) => x.exit === 0 && !x.timedOut;
  const suite = r.results.filter((x, i) => entries[i].role === 'suite');
  const name = record.playbook.name;
  const offending = r.results.filter((x, i) => entries[i].role === 'done' && !record.landChecks?.includes(x.command) && offendsAtBase(name, x));
  let why = null;
  if (offending.length) why = offending.map((x) => changedBaseText(ctx, x.command) ?? baseRuleText(name, x.command)).join('; ');
  const red = suite.filter((x) => !ok(x));
  if (!why && red.length) why = `the base is already red: ${red.map((x) => `\`${x.command}\``).join(', ')} fail before any change; fix the base or drop the check`;
  if (why) event(paths, 'base-gate', { playbook: name, revision: record.baseRev, reason: why });
  return why;
}

function requireGatePins(record) {
  const problems = pinProblems(record);
  if (problems.length) throw new Error(`gate: STOP — ${problems.join('; ')}`);
}

async function cmdGate(ctx) {
  refuseSuperseded(ctx);
  const s = deriveStatus(ctx);
  if (!['ready-to-build', 'base-gate'].includes(s.state)) throw new Error(`gate runs at the base before the first build; ${s.task} is ${s.state}`);
  const fresh = s.state === 'base-gate' || readJsonl(ctx.paths.events).some(e => e.kind === 'base-gate-cleared' && e.revision === ctx.record.baseRev);
  // A re-gate may retire red evidence. Check its pins before running any
  // commands and again before clearing, since the checks can change files.
  if (s.state === 'base-gate') requireGatePins(ctx.record);
  const why = await baseGate(ctx, { gate: true, fresh });
  refuseSuperseded(ctx);
  if (why) { out(`gate: STOP — ${why}. ${baseGateNext(ctx.record, why)}`); process.exitCode = 1; return; }
  if (s.state === 'base-gate') {
    const { record, paths } = ctx;
    const green = readCurrentCheck(paths, gateFile(paths));
    const suite = new Set(taskChecks(record).filter(x => x.role === 'suite').map(x => x.command));
    const cleared = readdirSync(paths.checks).filter(f => f.startsWith(`${record.baseRev}.`) && f.endsWith('.record.json') && !f.includes('.triage.'))
      .map(f => path.join(paths.checks, f)).filter(file => readCurrentCheck(paths, file)?.results.some(r => suite.has(r.command) && !passed(r)));
    requireGatePins(record);
    event(paths, 'base-gate-cleared', { revision: record.baseRev, checkGeneration: green.checkGeneration, record: green.recordFile, cleared });
  }
  out(ctx.record.playbook
    ? `gate: pass. Read each done check's tail: it must fail (a refactor pin: pass) for the reason you expect. If not, ${ctx.record.row ? replacementHint(ctx.record).replace('brief or the check', 'check') : 'fix the check and start a new task'}. next: jstack drive ${s.task}`
    : hasBaseCases(ctx.record) ? 'gate: harm cases rejected; read each tail to verify the reason. Drive reuses this base evidence.' : 'gate: no playbook or harm cases; the record is for reading only');
}

async function cmdDrive(ctx, o) {
  refuseSuperseded(ctx);
  // Runner: takes only steps whose evidence is unambiguous. At a judgment stop it runs a fresh
  // read-only Lead and carries out its call. Failed checks go straight back to the builder.
  const deadline = o['timeout-secs'] ? Date.now() + Number(o['timeout-secs']) * 1000 : 0;
  const land = !o['no-land'];
  const again = `jstack drive ${ctx.project}/${ctx.task}${o['no-land'] ? ' --no-land' : ''}${o['timeout-secs'] ? ` --timeout-secs ${o['timeout-secs']}` : ''}`;
  // Repair guard. Progress is not only a new commit: a new completed review or check record at the
  // tip, or a new owner decision, also counts, and so does a repair build that reported DONE (it may
  // have gathered evidence only). A repair at the same tip with nothing new since the last repair
  // started stops, so no path repeats without bound.
  const evidenceAt = (c, tip) => JSON.stringify([tip,
    listRuns(c.paths).filter((r) => r.name.endsWith('review') && r.end?.outcome === 'completed' && r.end.revision === tip).length,
    readCurrentCheck(c.paths, path.join(c.paths.checks, `${tip}.json`))?.ranAt ?? null,
    readDecisions(c.paths).filter((d) => d.by === 'owner').length]);
  let lastRepair = null; // { mark, run } for the last repair build this drive started
  const repair = (c, s, opts) => {
    const mark = evidenceAt(c, s.tip);
    if (lastRepair?.mark === mark) return `two repairs in a row at ${s.tip.slice(0, 12)} with nothing new in between (no new commit, review, check result or owner decision); diagnose or replan`;
    lastRepair = { mark, run: build(c, opts).runName };
    return null;
  };
  // The last repair changed nothing drive can see and did not report DONE.
  const repairStalled = (c, s) => {
    if (lastRepair?.mark !== evidenceAt(c, s.tip)) return false;
    const e = listRuns(c.paths).find((r) => r.name === lastRepair.run)?.end;
    return !(e?.outcome === 'completed' && e.reportVerdict === 'DONE');
  };
  const NO_PROGRESS = 'the last repair made no new commit, review, check result or owner decision, and did not report DONE; diagnose or replan';
  const failed = (message) => { process.exitCode = 1; return out(message); };
  const stopped = (why) => failed(`drive: stopped — ${why}`);
  // Reviews this drive launched. One that never started (its checkout or launch failed) is not
  // retried here: the same fault usually persists for seconds to minutes, so drive returns control.
  const launched = new Set();
  // Track launches, not just observed running states: a supervisor may finish before the next poll.
  const pending = new Set();
  const build = (c, opts) => {
    const run = startBuild(c, opts);
    pending.add(run.runName);
    return run;
  };
  const review = (c, opts) => {
    const tip = git(c.record.worktree, ['rev-parse', 'HEAD']);
    const atTip = listRuns(c.paths).filter((r) => r.name.endsWith('review') && r.end && !reviewNotStarted(r) && (r.end.revision ?? r.run?.revision) === tip);
    const last2 = atTip.slice(-2);
    if (last2.length === 2 && last2.every((r) => r.end.outcome !== 'completed') && last2.some((r) => launched.has(r.name))) {
      throw new Error(`review did not complete twice in a row at ${tip.slice(0, 12)}; see ${last2[1].name}; drive again for one fresh review: \`${again}\``);
    }
    const run = startReview(c, opts);
    launched.add(run.runName);
    pending.add(run.runName);
  };
  for (let step = 0; step < 50; step++) {
    const fresh = findTask(`${ctx.project}/${ctx.task}`);
    const s = deriveStatus(fresh);
    if (deadline && Date.now() > deadline && s.state !== 'integrated' && !(s.state === 'accepted' && !land)) return failed('drive: timeout; work continues in its run if one is active');
    const runs = listRuns(fresh.paths);
    if (s.activeRun) pending.add(s.activeRun.name); // Adopt an already-running build or review.
    for (const name of pending) {
      const ended = runs.find((r) => r.name === name);
      if (!ended?.end) continue;
      pending.delete(name);
      if (ended.end.outcome === 'cancelled') return stopped(`${name} was cancelled; drive again to continue: \`${again}\``);
      const cause = name.endsWith('build') ? buildInfraCause(ended) : null;
      if (cause) return stopped(`build ${name} ${cause}; drive again to re-run it (counts against the build cap): \`${again}\``);
    }
    const lastRun = runs.at(-1);
    if (lastRun && launched.has(lastRun.name) && reviewNotStarted(lastRun)) {
      return stopped(`${describeNotStarted(lastRun)}. Nothing was reviewed; it does not count toward the review budget or the two-failure stop. Fix the cause, then retry with \`${again}\``);
    }
    out(`drive: ${s.state} — ${s.next}`);
    let mergeLocked = false;
    try {
      const held = heldSuite(fresh, s.tip, s.baseHead);
      if (held && !s.activeRun) { stopped(suiteHoldText(held, s.task, again)); return out(held.body); }
      if (s.state === 'base-moved') {
        // Importing a sibling must not silently dissolve a parked pre-review call.
        const standing = standingCall(fresh.paths, s.tip, 'pre-review', s.baseHead);
        if (standing) {
          stopped(`the Lead ${standing.decision === 'PARK' ? 'parked' : 'stopped'} this run at pre-review; answer with \`jstack answer ${s.task} "..."\`, then \`${again}\``);
          return out(standing.body);
        }
      }
      if (s.state === 'running' || s.state === 'starting') {
        await waitRun(fresh.paths, { timeoutSecs: deadline ? Math.max(1, (deadline - Date.now()) / 1000) : 0 });
        continue;
      }
      // Wait for active runs first; judge changed done checks before any review, repair or merge.
      if (!s.activeRun && !['ready-to-build', 'base-gate', 'integrated', 'interrupted', 'uncommitted', 'broken'].includes(s.state)) {
        let trial;
        try { trial = await runChangedAtBase(fresh, { again, out }); }
        catch (error) { return stopped(error.message.includes(again) ? error.message : `${error.message}; fix the cause, then \`${again}\``); }
        if (trial.stop) return stopped(trial.stop);
        // A recorded verdict changes acceptance; derive status again before acting.
        if (trial.ran) continue;
      }
      if (s.state === 'failed') {
        const last = listRuns(fresh.paths).filter((r) => r.name.endsWith('build')).at(-1);
        if (last && buildInfraCause(last)) { build(fresh, { rerun: last.name }); continue; }
      }
      if (s.tip && !s.activeRun) {
        const problems = reviewEvidenceProblems(fresh, s.tip);
        if (problems.length) return stopped(problems.join('; '));
      }
      if (!['ready-to-build', 'integrated', 'interrupted', 'uncommitted', 'broken'].includes(s.state) && harmProblems(fresh).length) {
        await runHarms(fresh);
        const problems = harmProblems(fresh);
        if (problems.length) return stopped(problems.join('; '));
        continue;
      }
      if (s.state === 'base-moved') {
        acquireLock(fresh.paths, { run: 'base-merge', holder: lockHolder() });
        mergeLocked = true;
      }
      if (s.state === 'ready-to-build') {
        const gate = await baseGate(fresh, { repeat: again });
        refuseSuperseded(fresh);
        if (gate) return stopped(/^base checks could not run cleanly: /.test(gate) ? gate : `${gate}. ${baseGateNext(fresh.record, gate)}`);
        build(fresh); continue;
      }
      if (s.state === 'ready-for-review') {
        if (!s.acceptance?.checks) { const r = await runChecks(fresh, { via: 'drive', repeat: again }); out(`drive: checks ${r.pass ? 'pass' : 'FAIL'} at ${r.revision.slice(0, 12)}`); continue; }
        // Pre-review stop: before the first review, a fresh Lead reads the diff and writes questions
        // for the reviewer about the mechanisms the builder chose. Only when the brief has a Threat
        // model to tie them to. A first review reached through a Lead REVIEW at builder-stopped
        // goes through the stop branch below and gets no pre-review questions; that is accepted.
        // mergeLocked is never set on this path (only in base-moved).
        const firstRound = !listRuns(fresh.paths).some((r) => r.name.endsWith('review') && r.end?.outcome === 'completed');
        if (firstRound && HARMS.test(readFileSync(fresh.paths.brief, 'utf8'))) {
          const standing = standingCall(fresh.paths, s.tip, 'pre-review', s.baseHead);
          if (standing) {
            stopped(`the Lead ${standing.decision === 'PARK' ? 'parked' : 'stopped'} this run at pre-review; answer with \`jstack answer ${s.task} "..."\`, then \`${again}\``);
            return out(standing.body);
          }
          const asked = readDecisions(fresh.paths).some((d) => d.by === 'lead' && d.stop === 'pre-review' && d.tip === s.tip && (d.decision === 'REVIEW' || d.decision === 'BUILD'));
          // Reuse completed calls, not PARK/STOP or old skip events; failures must be called afresh.
          if (!asked) {
            out(`drive: pre-review at ${s.tip.slice(0, 12)} — running a fresh Lead for reviewer questions`);
            const diff = git(fresh.record.worktree, ['diff', `${taskBase(fresh.record, s.tip)}..${s.tip}`]).slice(0, 40000);
            const r = await runLead(fresh, { kind: 'pre-review', run: s.tip, output: diff }, s);
            if (!r.decision) return stopped(`the Lead's output is unusable (${r.problem})${r.reason ? `: ${r.reason}` : ''}; see ${r.dir}`);
            if (r.decision === 'PARK' || r.decision === 'STOP') { stopped(`the Lead decided ${r.decision} at pre-review; answer with \`jstack answer ${s.task} "..."\`, then \`${again}\``); return out(r.body); }
            if (r.decision !== 'REVIEW') {
              out(`drive: pre-review Lead decided ${r.decision}, which this stop does not carry out (its body is logged, not acted on); reviewing without questions`);
            }
          }
        }
        review(fresh, { again: s.acceptance?.scopeChanged }); continue;
      }
      // A red suite check is never repaired automatically: it is a judgment stop (stopFor).
      const checksOnly = s.state === 'changes-requested' && s.acceptance?.review?.verdict !== 'SEND-BACK' && !s.next.startsWith('repair budget') && !redSuite(fresh, s.tip);
      if (checksOnly) {
        if (repairStalled(fresh, s)) return stopped(NO_PROGRESS);
        const why = repair(fresh, s);
        if (why) return stopped(why);
        continue;
      }
      const stop = stopFor(fresh, s);
      if (stop) {
        // The conflict computation is locked, but Lead/build runs acquire their own locks.
        if (mergeLocked) { releaseLock(fresh.paths, 'base-merge'); mergeLocked = false; }
        if (repairStalled(fresh, s)) return stopped(NO_PROGRESS);
        const standing = stop.kind === 'suite-red' ? heldSuite(fresh, s.tip, s.baseHead) : standingCall(fresh.paths, s.tip, stop.kind, s.baseHead);
        if (standing) {
          stopped(`the Lead ${standing.decision === 'PARK' ? 'parked' : 'stopped'} this run at ${stop.kind}; answer with \`jstack answer ${s.task} "..."\`, then \`${again}\``);
          return out(standing.body);
        }
        if (stop.kind === 'suite-red') {
          const [used, max] = s.budget.builds.split('/').map(Number);
          if (used >= max) return stopped(`build budget exhausted (${used}/${max}) at a red suite check at ${s.tip.slice(0, 12)}; no Lead call. Replan, or ${raiseCap(s.task, '--max-builds')}`);
        }
        out(`drive: ${stop.kind} at ${s.tip.slice(0, 12)} — running a fresh Lead`);
        const ownerSnapshot = readDecisions(fresh.paths).filter((d) => d.by === 'owner').length;
        const r = await runLead(fresh, stop, s);
        if (!r.decision) return stopped(`the Lead's output is unusable (${r.problem})${r.reason ? `: ${r.reason}` : ''}; see ${r.dir}`);
        out(`drive: Lead decided ${r.decision} (${r.dir})`);
        if (r.decision === 'BUILD') {
          // An owner answer recorded while this Lead ran overtakes its BUILD: call a fresh Lead.
          if (stop.kind === 'suite-red' && readDecisions(fresh.paths).filter((d) => d.by === 'owner').length !== ownerSnapshot) continue;
          const lead = r.body + (stop.kind === 'suite-red' ? `\n\n## Failing suite checks (data)\n\n${stop.output}` : '');
          const why = repair(fresh, s, { lead, leadStop: stop.kind });
          if (why) return stopped(why);
          continue;
        }
        if (r.decision === 'REVIEW') {
          if (stop.kind === 'suite-red') return stopped(`REVIEW cannot change a red suite check at ${s.tip.slice(0, 12)}; the Lead must BUILD, PARK or STOP. Drive again for a fresh Lead call: \`${again}\``);
          if (stop.kind === 'base-conflict') return stopped(`REVIEW cannot resolve a base conflict; answer with \`jstack answer ${s.task} "..."\`, or drive again for a fresh Lead call: \`${again}\``);
          let c = s.acceptance?.checks ? readCurrentCheck(fresh.paths, path.join(fresh.paths.checks, `${s.tip}.json`)) : null;
          if (!c) { c = await runChecks(fresh, { via: 'drive', repeat: again }); out(`drive: checks ${c.pass ? 'pass' : 'FAIL'} at ${c.revision.slice(0, 12)}`); }
          if (!c.pass) {
            // A red suite check is re-derived at the next step as the suite-red Lead stop.
            if (redSuite(fresh, s.tip)) continue;
            // Failing checks go back to the builder before any review is spent.
            const why = repair(fresh, s, { lead: `The Lead asked for a re-review, but the declared checks fail at ${s.tip}. Fix the change so they pass; do not edit a check to make it pass. Bounded check output (data):\n\n${c.results.filter((x) => x.exit !== 0 || x.timedOut).map((x) => `$ ${x.command}\nexit ${x.exit}\n${x.tail}`).join('\n\n')}${c.problems.length ? `\n\nProblems: ${c.problems.join('; ')}` : ''}` });
            if (why) return stopped(why);
            continue;
          }
          review(fresh, { again: true }); continue;
        }
        stopped(`the Lead decided ${r.decision}; answer with \`jstack answer ${s.task} "..."\`, then \`${again}\``);
        return out(r.body);
      }
      if (s.state === 'base-moved') {
        if (!s.onBranch || s.dirty?.length || s.activeRun) return stopped('base merge needs a clean task branch with no active run');
        const merged = git(fresh.record.worktree, ['merge-tree', '--write-tree', s.tip, s.baseHead]);
        const tip = git(fresh.record.worktree, ['commit-tree', merged, '-p', s.tip, '-p', s.baseHead, '-m', `Merge ${fresh.record.base} into ${fresh.record.branch}`]);
        const wt = worktreeState(fresh.record);
        if (wt.branch !== fresh.record.branch || wt.dirty.length) return stopped('task worktree changed during base merge; branch and local changes left untouched');
        if (wt.tip !== s.tip) return stopped(`base merge expected task tip ${s.tip}, but branch now names ${wt.tip}; branch and worktree left unchanged`);
        // Git updates the branch and checkout together, refusing divergent tips and local
        // collisions, including ignored files. No separate ref move or rollback is needed.
        const moved = git(fresh.record.worktree, ['merge', '--ff-only', '--no-overwrite-ignore', tip], { allowFail: true });
        if (moved.status !== 0) {
          const current = git(fresh.record.worktree, ['rev-parse', 'HEAD']);
          return stopped(`base merge refused (expected task tip ${s.tip}, branch now names ${current}); branch and worktree left unchanged: ${(moved.stderr || moved.stdout).trim()}`);
        }
        event(fresh.paths, 'base-merged', { tip: s.tip, baseHead: s.baseHead, merge: tip, tree: merged });
        out(`drive: merged ${s.baseHead.slice(0, 12)} into task at ${tip.slice(0, 12)}`);
        continue;
      }
      if (s.state === 'accepted' && fresh.record.landChecks?.length) {
        const existing = readCurrentCheck(fresh.paths, path.join(fresh.paths.checks, `${s.tip}.land.json`));
        const cached = landChecksPassed(fresh.record, existing, s.tip);
        const c = cached ? existing : await runChecks(fresh, { land: true, via: 'drive', repeat: again });
        // A scope answer may have arrived during the check. Recompute approval
        // before reporting success or integrating. Reuse the pass on the same tip.
        if (!cached && c.pass) continue;
        s.landChecks = c;
        out(`drive: land checks ${c.pass ? 'pass' : 'FAIL'} at ${c.revision.slice(0, 12)}`);
        if (!c.pass) {
          const why = repair(fresh, s, { lead: `Land checks failed. Repair the change without weakening checks.${c.problems.length ? `\nProblems: ${c.problems.join('; ')}` : ''}\n\n${c.results.filter(x => !passed(x)).map(x => `$ ${x.command}\n${x.skipped ?? `exit ${x.exit}${x.timedOut ? ' (timed out)' : ''}; log ${x.log}\n${x.tail}`}`).join('\n\n')}` });
          if (why) return stopped(why);
          continue;
        }
      }
      if (s.state === 'accepted' && land) { const r = integrate(fresh); out(`drive: landed ${r.tip.slice(0, 12)} into ${r.base} (${r.method})`); continue; }
    } catch (error) {
      if (error.code === 'BASE_MOVED') return stopped(`${fresh.record.base} moved during land to ${error.baseHeadNow}; nothing landed; drive again (\`${again}\`)`);
      return stopped(error.keptImageOriginal
        ? `${error.message}; restore the kept original, then continue: \`${again}\``
        : error.message);
    } finally {
      if (mergeLocked) releaseLock(fresh.paths, 'base-merge');
    }
    if (s.state !== 'integrated' && !(s.state === 'accepted' && !land)) process.exitCode = 1;
    out(formatStatus(s));
    return;
  }
  failed('drive: step limit reached');
}

function publishSummary(ctx, print = true) {
  try {
    const file = writeSummary(ctxOf(`${ctx.record.project}/${ctx.record.id}`));
    if (print) out(`summary: ${file}`);
    return file;
  } catch (error) {
    process.stderr.write(`jstack: summary not written: ${error.message}\n`);
    return null;
  }
}

async function main() {
  const [cmd, ...argv] = process.argv.slice(2);
  switch (cmd) {
    case 'artifact': {
      const [action, ...args] = argv;
      if (action !== 'emit' && action !== 'decode') throw new Error('artifact needs emit or decode');
      const o = parse(args, action === 'emit' ? { tag: 'str' } : { tag: 'str', out: 'str' });
      if (o._.length !== 1 || !o.tag || (action === 'decode' && !o.out)) {
        throw new Error(`artifact ${action} needs <${action === 'emit' ? 'file' : 'log'}> --tag T${action === 'decode' ? ' --out <file>' : ''}`);
      }
      if (action === 'emit') return emitArtifact(o._[0], o.tag);
      return decodeArtifact(o._[0], o.tag, o.out);
    }
    case undefined: case 'help': case '--help': case '-h': return out(USAGE);
    case '_supervise': return supervise(argv[0], argv[1], argv[2]);
    case 'start': return cmdStart(argv);
    case 'plan': {
      const [sub, ...rest] = argv;
      const o = parse(rest, { request: 'str', json: 'bool' });
      if (sub !== 'check' || o._.length !== 1) throw new Error('usage: jstack plan check <plan.md> [--request <file>] [--json]');
      const r = checkPlan(o._[0], o.request);
      if (o.json) out(JSON.stringify(r));
      else if (r.ok) out('plan check: PASS');
      else for (const p of r.problems) out(`${p.kind}${p.id ? ` ${p.id}` : ''}${p.text ? `: ${p.text}` : ''}`);
      process.exitCode = r.ok ? 0 : 1;
      return;
    }
    case 'build': {
      const o = parse(argv, { message: 'str', wait: 'bool', 'max-secs': 'str' });
      const ctx = ctxOf(o._[0]);
      if (o['max-secs'] !== undefined) {
        int(o['max-secs'], 'max-secs');
        process.stderr.write('warning: build --max-secs is deprecated and ignored; builds use task no-progress and command-wait limits\n');
      }
      const r = startBuild(ctx, { message: o.message ?? null });
      out(`build ${r.runName} started (supervisor ${r.supervisorPid}); output ${path.join(r.runDir, 'report.md')}`);
      if (o.wait) { await waitRun(ctx.paths); out(formatStatus(deriveStatus(ctxOf(o._[0])))); }
      return;
    }
    case 'review': {
      const o = parse(argv, { again: 'bool', wait: 'bool', 'max-secs': 'str' });
      const ctx = ctxOf(o._[0]);
      const r = startReview(ctx, { again: Boolean(o.again), maxSecs: o['max-secs'] ? int(o['max-secs'], 'max-secs') : undefined });
      out(`review ${r.runName} started (supervisor ${r.supervisorPid}); output ${path.join(r.runDir, 'review.md')}`);
      if (o.wait) { await waitRun(ctx.paths); out(formatStatus(deriveStatus(ctxOf(o._[0])))); }
      return;
    }
    case 'gate': return cmdGate(ctxOf(parse(argv, {})._[0]));
    case 'check': {
      const o = parse(argv, { land: 'bool' });
      const r = await runChecks(ctxOf(o._[0]), { land: Boolean(o.land) });
      for (const x of r.results) out(x.skipped ? `  skipped (${x.skipped}) ${x.command}` : `  ${passed(x) ? 'pass' : 'FAIL'} (exit ${x.exit}${x.timedOut ? ', timed out' : ''}, ${Math.round(x.durationMs / 1000)}s) ${x.command} — ${x.log}`);
      for (const p of r.problems) out(`  problem: ${p}`);
      out(`checks ${r.pass ? 'PASS' : 'FAIL'} at ${r.revision}`);
      process.exitCode = r.pass ? 0 : 1;
      return;
    }
    case 'drive': {
      const o = parse(argv, { integrate: 'bool', 'no-land': 'bool', 'timeout-secs': 'str' });
      const ctx = ctxOf(o._[0]);
      refuseSuperseded(ctx);
      try { return await cmdDrive(ctx, o); }
      finally { publishSummary(ctx); }
    }
    case 'doctor': {
      const [sub, ...rest] = argv;
      const o = parse(rest, { 'timeout-secs': 'str' });
      if (sub !== 'lead' || o._.length > 1) throw new Error('usage: jstack doctor lead [<task>] [--timeout-secs N]');
      const timeoutSecs = int(o['timeout-secs'], 'timeout-secs', 180);
      if (timeoutSecs > 2147483) throw new Error('--timeout-secs must be at most 2147483 seconds');
      const r = await doctorLead(o._.length ? ctxOf(o._[0]) : null, { timeoutSecs });
      out(r.text);
      process.exitCode = r.ok ? 0 : 1;
      return;
    }
    case 'answer': {
      const o = parse(argv, { scope: 'bool' });
      const ctx = ctxOf(o._[0]);
      const text = o._.slice(1).join(' ');
      if (o.scope) {
        withLandLock(ctx, () => {
          refuseSuperseded(ctx);
          if (existsSync(ctx.paths.integrated)) throw new Error('cannot change scope after integration');
          answer(ctx, text, { scope: true });
        });
        return out('scope recorded for the next Lead, builder and reviewer. Run `jstack drive` for fresh approval before integration.');
      }
      answer(ctx, text);
      return out('answered; the next Lead reads it in the decision log. Run `jstack drive` to continue.');
    }
    case 'claim': {
      const o = parse(argv, { outcome: 'str', promise: 'str', cite: 'str' });
      const ctx = ctxOf(o._[0]);
      const c = recordClaim(ctx, { outcome: o.outcome, promise: o.promise, cite: o.cite, claim: o._.slice(1).join(' ') });
      writeSummary(ctx);
      return out(`recorded claim ${c.promise ?? c.outcome}: ${c.claim} — ${c.cite}`);
    }
    case 'report': {
      const o = parse(argv, { json: 'bool' });
      const ctx = ctxOf(o._[0]);
      const summary = publishSummary(ctx, false);
      if (o.json) return out(JSON.stringify({ ...report(ctx), summary }, null, 2));
      const r = report(ctx, { partial: true });
      if (Object.keys(r.errors).length) process.exitCode = 1;
      return out(ownerReport(r, summary));
    }
    case 'trace': {
      const [sub, ...rest] = argv;
      const o = parse(rest, { plan: 'str', run: 'str', 'prompt-file': 'str', cwd: 'str', model: 'str', fallback: 'str', from: 'str', 'max-secs': 'str' });
      const trace = o._[0];
      if (!trace) throw new Error('trace needs a trace file');
      const fail = (r) => { for (const p of r.problems) out(`  ${p}`); process.exitCode = 1; };
      if (sub === 'commit') {
        const r = commitTrace(trace);
        if (!r.ok) { out('trace commit: refused'); return fail(r); }
        return out(`trace commit: ${Object.keys(r.entry.predictions).length} measured predictions, sha256 ${r.entry.sha256.slice(0, 16)} at ${r.entry.at} -> ${logFile(trace)}`);
      }
      if (sub === 'probe') {
        if (!o.run) throw new Error('trace probe needs --run "<probe command>"');
        const r = probeTrace(trace, o.run);
        if (!r.entry) { out('trace probe: refused'); return fail(r); }
        process.stdout.write(r.text);
        out(`trace probe: exit ${r.entry.exit} at ${r.entry.at}; output kept in ${r.entry.output}`);
        process.exitCode = r.ok ? 0 : 1;
        return;
      }
      if (sub === 'read') {
        let r;
        if (o.fallback) {
          if (!o.from) throw new Error('trace read --fallback needs --from <the fallback reader\'s output>');
          r = logReader(trace, { text: readFileSync(path.resolve(o.from), 'utf8'), model: 'fallback', fallback: o.fallback });
        } else {
          if (!o['prompt-file']) throw new Error('trace read needs --prompt-file <paths-only prompt>, or --fallback "<why>" --from <file>');
          const model = o.model ?? DEFAULT_READER;
          const early = readerProblems(trace);
          if (early.length) { out('trace read: refused'); return fail({ problems: early }); }
          const a = await runAgent({ model, mode: 'review', cwd: o.cwd, promptFile: o['prompt-file'], systemFile: fileURLToPath(new URL('../prompts/trace-reader.md', import.meta.url)), maxSecs: o['max-secs'] ? int(o['max-secs'], 'max-secs') : undefined });
          if (!a.ok) {
            logReaderFailure(trace, { model, agentDir: a.dir, problem: a.problem, maxSecs: o['max-secs'] ? int(o['max-secs'], 'max-secs') : null });
            out(`trace read: the reader failed (${a.problem}); logged, record in ${a.dir}.${model === DEFAULT_READER && !o['max-secs'] ? ' Use a fresh read-only subagent and log it with --fallback.' : ` A fallback needs the default reader (${DEFAULT_READER}, no --max-secs) to fail first.`}`);
            process.exitCode = 1; return;
          }
          r = logReader(trace, { text: a.text, model, agentDir: a.dir });
        }
        if (!r.ok) { out('trace read: refused'); return fail(r); }
        return out(`trace read: ${r.entry.model} at ${r.entry.at}; output kept in ${r.entry.out} (latest copy: ${path.basename(readerFile(trace))})`);
      }
      if (sub === 'check') {
        if (!o.plan) throw new Error('trace check needs --plan <plan.md>');
        const r = checkTrace(trace, o.plan);
        const c = r.counts;
        out(`trace check: ${r.ok ? 'PASS' : 'FAIL'} (${c.rows} rows, ${c.weighted} measured, ${c.planLines} plan lines, ${c.commits} commits, ${c.probes} probes, ${c.readers} readers)`);
        for (const w of r.warnings) out(`  warning: ${w}`);
        if (!r.ok) fail(r);
        return;
      }
      throw new Error('usage: jstack trace commit|probe|read|check <trace.md> ...');
    }
    case 'agent': {
      const o = parse(argv, { model: 'str', mode: 'str', cwd: 'str', prompt: 'str', 'prompt-file': 'str', 'system-file': 'str', out: 'str', 'max-secs': 'str', 'stall-secs': 'str' });
      const r = await runAgent({ model: o.model, mode: o.mode, cwd: o.cwd, prompt: o.prompt, promptFile: o['prompt-file'], systemFile: o['system-file'], outFile: o.out, maxSecs: o['max-secs'] ? int(o['max-secs'], 'max-secs') : undefined, stallSecs: o['stall-secs'] ? int(o['stall-secs'], 'stall-secs') : undefined });
      if (!o.out) process.stdout.write(r.text);
      if (!r.ok) process.stderr.write(`jstack agent: ${r.problem} (record ${r.dir})\n`);
      process.exitCode = r.ok ? 0 : 1;
      return;
    }
    case 'check-change': {
      const o = parse(argv, { reason: 'str' });
      if (o._.length !== 1) throw new Error('check-change needs exactly one task');
      const files = recordCheckChange(ctxOf(o._[0]), o.reason);
      return out(`check-change: re-pinned ${files.length} file(s) (${o.reason})`);
    }
    case 'status': {
      const o = parse(argv, { json: 'bool' });
      const s = deriveStatus(ctxOf(o._[0]));
      return out(o.json ? JSON.stringify(s, null, 2) : formatStatus(s));
    }
    case 'wait': {
      const o = parse(argv, { 'timeout-secs': 'str' });
      const ctx = ctxOf(o._[0]);
      const r = await waitRun(ctx.paths, { timeoutSecs: o['timeout-secs'] ? Number(o['timeout-secs']) : 0 });
      out(formatStatus(deriveStatus(ctxOf(o._[0]))));
      process.exitCode = r.done ? 0 : 1;
      return;
    }
    case 'cancel': { const ctx = ctxOf(parse(argv, {})._[0]); const r = await cancel(ctx); out(JSON.stringify(r)); return out(formatStatus(deriveStatus(ctxOf(`${ctx.project}/${ctx.task}`)))); }
    case 'recover': { const ctx = ctxOf(parse(argv, {})._[0]); const r = recover(ctx); out(JSON.stringify(r)); return out(formatStatus(deriveStatus(ctxOf(`${ctx.project}/${ctx.task}`)))); }
    case 'integrate': {
      const r = integrate(ctxOf(parse(argv, {})._[0]));
      return out(r.already ? `already integrated: ${r.base} contains ${r.tip}` : `integrated ${r.tip} into ${r.base} (${r.method}); previous ${r.previousBaseHead.slice(0, 12)}`);
    }
    case 'note': {
      const o = parse(argv, { kind: 'str', source: 'str' });
      const n = addNote(ctxOf(o._[0]), { kind: o.kind, source: o.source, text: o._.slice(1).join(' ') });
      return out(`noted ${n.kind} (${n.source})`);
    }
    case 'handoff': return out(handoff(ctxOf(parse(argv, {})._[0])));
    case 'search': {
      const o = parse(argv, { project: 'str' });
      const hits = search(o._.join(' '), { project: o.project ?? null });
      for (const h of hits) out(`${h.file}:${h.line} [${h.kind}] ${h.text}`);
      if (!hits.length) out('no matches');
      return;
    }
    case 'tasks': {
      const o = parse(argv, { project: 'str' });
      const root = recordsRoot();
      const projects = o.project ? [o.project] : (existsSync(root) ? readdirSync(root) : []);
      for (const p of projects) {
        let ids = [];
        try { ids = readdirSync(path.join(root, p)); } catch {}
        for (const id of ids) {
          if (!existsSync(taskPaths(p, id).task)) continue;
          try { const s = deriveStatus(findTask(`${p}/${id}`)); out(`${p}/${id}: ${s.state} — ${s.next}`); }
          catch (error) { out(`${p}/${id}: unreadable (${error.message})`); }
        }
      }
      return;
    }
    case 'budget': {
      const limits = {
        'max-builds': 'maxBuilds', 'max-reviews': 'maxReviews',
        'no-progress-secs': 'noProgressSecs', 'command-wait-secs': 'commandWaitSecs',
        'session-max-bytes': 'sessionMaxBytes', 'review-secs': 'reviewSecs', 'stall-secs': 'stallSecs',
      };
      const o = parse(argv, Object.assign(Object.create(null), Object.fromEntries(Object.keys(limits).map((key) => [key, 'str'])), { reason: 'str' }));
      if (!o.reason?.trim()) throw new Error('--reason is required: a budget change is a recorded decision');
      if (o._.length !== 1) throw new Error('budget needs exactly one task');
      const changes = {};
      for (const [option, key] of Object.entries(limits)) {
        if (o[option] === undefined) continue;
        const value = int(o[option], option);
        // Keep seconds representable by a signed 32-bit millisecond timer, even if a
        // future consumer schedules the limit directly rather than polling it.
        if (option.endsWith('-secs') && value > Math.floor(2147483647 / 1000)) {
          throw new Error(`--${option} must be at most 2147483 seconds`);
        }
        changes[key] = value;
      }
      if (!Object.keys(changes).length) throw new Error('budget needs at least one limit');
      const ctx = ctxOf(o._[0]);
      const before = { ...ctx.record.budget };
      recordBudgetChange(ctx, changes, o.reason);
      return out(`budget: ${Object.entries(changes).map(([key, value]) => `${key} ${before[key] ?? 'default'}→${value}`).join(', ')} (${o.reason}); applies from the next run, not active runs`);
    }
    default: throw new Error(`unknown command ${cmd}\n${USAGE}`);
  }
}

main().catch((error) => { process.stderr.write(`jstack: ${error.message}\n`); process.exitCode = error instanceof ArtifactTransportError ? 2 : 1; });
