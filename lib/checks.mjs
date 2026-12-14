// Run the task's declared project checks against one exact committed revision.
//
// Checks run in the task worktree only when it is clean and at the revision being checked, so the
// result binds to that commit (ignored files such as installed dependencies remain available).
// A check that moves HEAD or leaves tracked/untracked changes fails the record.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { acquireLock, releaseLock, lockHolder, holderAlive, event, git, now, readCurrentCheck, checkGeneration, readJsonl, readLock, sha256, writeJsonAtomic } from './store.mjs';
import { taskChecks } from './task-checks.mjs';
import { commandEnv, commandCounts } from './command-budget.mjs';
import { caseEvidence, sumCases, caseProblem } from './done-cases.mjs';
import { killProcessTree } from './process-tree.mjs';
import { childEnv } from './launch.mjs';
import { worktreeState } from './runs.mjs';

export const checksHash = (checks) => sha256(JSON.stringify(checks));
export const checksEnv = (record) => ({ ...childEnv('checks', record.worktree, record), CI: '1' });
// These name where, and from which shell, terminal or Claude Code session, jstack was
// invoked, not what a check computes. Ignore them only in the hash, not in child environments.
export const ENV_BOOKKEEPING = Object.freeze([
  'PWD', 'OLDPWD', '_', 'SHLVL',
  'TERM_SESSION_ID', 'TMUX', 'TMUX_PANE', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY',
  'CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'CLAUDE_CODE_HOST_SESSION_ID',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_CHILD_NOTES_DIR',
  'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED',
]);
const hashEnv = (env) => sha256(JSON.stringify(Object.entries(env).filter(([key]) => !['JSTACK_TASK', 'JSTACK_PROJECT', 'JSTACK_WORKTREE'].includes(key) && !ENV_BOOKKEEPING.includes(key)).sort(([a], [b]) => a.localeCompare(b))));
/** Hash of the environment the checks run in; part of every reuse key. */
export const checksEnvHash = (record) => hashEnv(checksEnv(record));
const TAIL = 4000;
export const REUSE_VERSION = 5; // Earlier results cannot distinguish repeated case labels.
export const passed = (r) => r?.exit === 0 && !r.skipped && !r.timedOut && !r.error && !r.signal && !r.caseFailure;

// Older case counts can include duplicated or failed labels. A resumed task
// must refresh a green record if it relied on those counts or contains a FAIL.
export function staleCasePass(record, result) {
  return result?.pass && result.reuseVersion !== REUSE_VERSION &&
    (Boolean(record.minCases) || result.results?.some(r => r.cases?.pos?.FAIL || r.cases?.neg?.FAIL));
}

// Both phases carry the same checksHash. Bind the actual command sequence too,
// including occurrence order. Only the base gate may run both phases together.
export function matchesCheckPhase(record, r, revision, land) {
  if (!r || (r.land ?? false) !== land || r.revision !== revision || r.checksHash !== checksHash(record.checks)) return false;
  if (!Array.isArray(r.results) || typeof r.pass !== 'boolean') return false;
  const gate = !land && revision === record.baseRev && r.results.length === record.checks.length;
  const commands = gate ? record.checks : record.checks.filter(c => Boolean(record.landChecks?.includes(c)) === land);
  if (!commands.length || r.results.length !== commands.length || !r.results.every((v, i) => v?.command === commands[i])) return false;
  // Older records may not have a separate hash of executed commands.
  if (r.executedChecksHash !== undefined && r.executedChecksHash !== checksHash(commands)) return false;
  if (r.checks !== undefined && checksHash(r.checks) !== checksHash(commands)) return false;
  return !r.pass || (!r.problems?.length && r.results.every(passed));
}

export function landChecksPassed(record, result, revision) {
  return Boolean(result?.pass && !staleCasePass(record, result) && matchesCheckPhase(record, result, revision, true));
}

// Deliberately conservative: never reuse across checkouts containing local dependencies,
// config, artifacts, symlinks or submodules. Their contents are not vouched for by a tree ID.
function reusableTree(record) {
  if (worktreeState(record).dirty.length) return null;
  if (git(record.worktree, ['ls-files', '--others', '-z']).split('\0').some((p) => p && !p.startsWith('jstack-repro/'))) return null;
  if (/^(120000|160000) /m.test(git(record.worktree, ['ls-files', '--stage']))) return null;
  const tree = git(record.worktree, ['rev-parse', 'HEAD^{tree}']);
  // Git's untracked-file listing omits empty directories. Compare every filesystem
  // entry with the committed files and their parent directories, excluding only
  // the checkout's own Git metadata.
  const files = new Set(git(record.worktree, ['ls-tree', '-r', '--name-only', '-z', tree]).split('\0').filter(Boolean));
  const directories = new Set();
  for (const file of files) {
    for (let parent = path.posix.dirname(file); parent !== '.'; parent = path.posix.dirname(parent)) directories.add(parent);
  }
  function matches(relative = '') {
    for (const entry of readdirSync(path.join(record.worktree, relative), { withFileTypes: true })) {
      if (!relative && entry.name === '.git') continue;
      if (!relative && entry.name === 'jstack-repro' && entry.isDirectory() && !directories.has('jstack-repro')) continue;
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!directories.has(name) || !matches(name)) return false;
      } else if (!entry.isFile() || !files.has(name)) return false;
    }
    return true;
  }
  try { return matches() ? tree : null; }
  catch { return null; } // Unreadable or concurrently removed entries cannot vouch for reuse.
}

function previousResults(ctx, tree, envHash) {
  if (!tree) return [];
  const found = [];
  const project = path.dirname(ctx.paths.dir);
  for (const task of readdirSync(project, { withFileTypes: true })) {
    if (!task.isDirectory()) continue;
    const dir = path.join(project, task.name, 'checks');
    let files;
    try { files = readdirSync(dir); } catch { continue; }
    for (const file of files.filter((f) => f.endsWith('.record.json') && !f.includes('.triage.'))) {
      const source = path.join(dir, file);
      const r = readCurrentCheck({ events: path.join(project, task.name, 'events.jsonl') }, source);
      if (r?.reuseVersion !== REUSE_VERSION || r.tree !== tree || r.repo !== ctx.record.repo || r.envHash !== envHash || !r.reusable || r.problems?.length || (r.executedChecksHash ?? r.checksHash) !== checksHash(r.checks)) continue;
      if (r.results?.length !== r.checks.length || r.results.some((x, i) => x.command !== r.checks[i])) continue;
      found.push({ ...r, source });
    }
  }
  return found.sort((a, b) => b.ranAt.localeCompare(a.ranAt));
}

export function runOne(command, cwd, env, timeoutSecs, logFile, signal, role = 'suite') {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const chunks = [];
    const child = spawn('/bin/sh', ['-c', command], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => chunks.push(c));
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killProcessTree(child.pid, { signal: 'SIGKILL' }); }, timeoutSecs * 1000);
    const onAbort = () => killProcessTree(child.pid, { signal: 'SIGKILL' });
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (exit, sig, error) => {
      try {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        killProcessTree(child.pid, { signal: 'SIGKILL' }); // no orphaned check processes
        const bytes = Buffer.concat(chunks);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        try { writeFileSync(logFile, bytes); }
        catch (e) {
          reject(Object.assign(new Error(`check log ${logFile} could not be written (${e.code ?? e.message})`, { cause: e }), { code: e.code }));
          return;
        }
        // Never decode the whole log: it can exceed V8's maximum string length.
        // A UTF-16 unit needs at most three UTF-8 bytes; allow three more for a cut sequence.
        const tail = bytes.subarray(-(TAIL * 3 + 3)).toString('utf8').slice(-TAIL);
        resolve({ command, ...(role === 'done' ? caseEvidence(bytes) : {}), exit, signal: sig, timedOut, error: error ?? null, durationMs: Date.now() - started, log: logFile, bytes: bytes.length, sha256, tail });
      } catch (e) {
        reject(Object.assign(new Error(`finishing check log ${logFile} failed (${e.code ?? 'no code'}): ${e.message}`, { cause: e }), { code: e.code }));
      }
    };
    child.once('error', (e) => finish(null, null, e.message));
    child.once('close', (code, sig) => finish(code, sig));
  });
}

const present = (file) => Boolean(lstatSync(file, { throwIfNoEntry: false }));
// Message-only inspection: unknown must never be mistaken for absent.
const inspect = (file) => { try { return present(file); } catch { return null; } };
// Poll once after the current check phase to deliver signals queued during spawnSync.
const signalsDelivered = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
function restoreCommand(repro, aside, dir) {
  const found = inspect(repro);
  if (found === null) return `if [ -e ${quote(repro)} ] || [ -L ${quote(repro)} ]; then mkdir -p ${quote(dir)} && mv ${quote(repro)} ${quote(dir)}/; fi && mv ${quote(aside)} ${quote(repro)}`;
  return found
    ? `mkdir -p ${quote(dir)} && mv ${quote(repro)} ${quote(dir)}/ && mv ${quote(aside)} ${quote(repro)}`
    : `mv ${quote(aside)} ${quote(repro)}`;
}

export async function runChecks(ctx, options = {}) {
  const { record, paths } = ctx;
  const { via = 'check' } = options;
  if (readLock(paths)) {
    const task = `${record.project}/${record.id}`;
    const followUp = checkGeneration(paths) !== (record.checkGeneration ?? null)
      ? `; then run jstack check-change ${task} --reason "..."`
      : '';
    throw new Error(`task has an active or unrecovered run; checks would race it — confirm with jstack status that the run is stale (dead), not live, before running jstack recover ${task}${followUp}`);
  }
  const generation = checkGeneration(paths);
  if (generation !== (record.checkGeneration ?? null) && !generation?.startsWith('legacy:')) {
    throw new Error(`a check-change was recorded but the task's pins were not published; run jstack check-change ${record.project}/${record.id} --reason "..." before checking`);
  }
  const repro = path.join(record.worktree, 'jstack-repro');
  const aside = path.join(path.dirname(record.worktree), `.${path.basename(record.worktree)}.jstack-repro-aside`);
  const runId = randomUUID();
  const lockPaths = { dir: paths.dir, lock: path.join(paths.dir, 'checks.lock') };
  // An interrupted run has no published record. Its output can be kept in a fresh run directory.
  const recoveryDir = path.join(paths.checks, git(record.worktree, ['rev-parse', 'HEAD']), runId);
  const refuse = (held) => {
    if (holderAlive(held.holder)) throw new Error(`checks are already running for ${record.project}/${record.id} (pid ${held.holder.pid}, since ${held.at}); wait for them to finish, then repeat`);
    const asidePresence = inspect(aside);
    const hasAside = asidePresence !== false;
    const restore = asidePresence === null
      ? `if [ -e ${quote(aside)} ] || [ -L ${quote(aside)} ]; then ${restoreCommand(repro, aside, recoveryDir)}; fi`
      : hasAside ? restoreCommand(repro, aside, recoveryDir) : '';
    throw new Error(`${lockPaths.lock} is left by checks that did not finish (${held.unreadable ? 'unreadable' : `pid ${held.holder?.pid} is gone`}${hasAside ? `; ${aside} holds jstack-repro/ moved aside` : ''}); if no jstack check or drive is running for ${record.project}/${record.id}, continue with \`rm -f ${quote(lockPaths.lock)}${hasAside ? ` && ${restore}` : ''}\`, then repeat`);
  };
  const name = `checks ${runId}`;
  const release = () => {
    try { releaseLock(lockPaths, name); }
    catch (error) { console.error(`jstack: checks lock ${lockPaths.lock} could not be released (${error.code ?? error.message}); once no jstack check or drive runs for ${record.project}/${record.id}, remove it with \`rm -f ${quote(lockPaths.lock)}\``); }
  };
  const stop = new AbortController();
  const state = { phase: 'setup', locked: false, moved: false };
  const signals = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };
  const removeListeners = () => { for (const s of Object.keys(signals)) process.removeListener(s, onSig); };
  const onSig = (signal) => {
    if (state.phase === 'commands') {
      if (via === 'drive') state.endBy = signal;
      stop.abort('signal');
      return;
    }
    removeListeners();
    if (state.locked) {
      try {
        if (state.moved && inspect(aside) === true && inspect(repro) === false) renameSync(aside, repro);
      } catch { /* Leave evidence for the explicit restore command. */ }
      state.locked = false;
      release();
    }
    process.kill(process.pid, signal);
    process.exit(128 + signals[signal]);
  };
  for (const s of Object.keys(signals)) process.on(s, onSig);
  try {
    const held = readLock(lockPaths);
    if (held) refuse(held);
    try { acquireLock(lockPaths, { run: name, holder: lockHolder() }); }
    catch (error) {
      if (error.code === 'EEXIST') refuse(readLock(lockPaths) ?? { unreadable: true });
      throw error;
    }
    state.locked = true;
    return await runChecksLocked(ctx, options, { repro, aside, runId, recoveryDir, stop, state });
  } catch (error) {
    // A signal still wins, but cleanup failures must leave their continuation visible.
    if (state.endBy) console.error(`jstack: ${error.message}`);
    throw error;
  } finally {
    if (state.locked) {
      state.locked = false;
      release();
    }
    await signalsDelivered();
    removeListeners();
    if (state.endBy) {
      process.kill(process.pid, state.endBy);
      process.exit(128 + signals[state.endBy]);
    }
  }
}

async function runChecksLocked(ctx, { timeoutSecs, fresh = false, via = 'check', repeat, land = false, all = false }, { repro, aside, runId, recoveryDir, stop, state }) {
  const { record, paths } = ctx;
  const generation = checkGeneration(paths);
  // A file left at jstack-repro can itself make the worktree dirty and hide the recovery command.
  if (present(aside)) throw new Error(`${aside} holds jstack-repro/ moved aside by checks that did not finish; restore to ${repro} with \`${restoreCommand(repro, aside, recoveryDir)}\`, then repeat`);
  const before = worktreeState(record);
  if (before.dirty.length) throw new Error(`worktree has uncommitted changes; checks bind to a commit:\n  ${before.dirty.slice(0, 10).join('\n  ')}`);
  const revision = before.tip;
  const tree = reusableTree(record);
  // Hide pre-existing probes from recursive test discovery, without losing ignored dependencies.
  const moved = Boolean(lstatSync(repro, { throwIfNoEntry: false })?.isDirectory() && !git(record.worktree, ['ls-files', '--', 'jstack-repro']));
  const checks = taskChecks(record);
  const atLanding = ({ command }) => record.landChecks?.includes(command) ?? false;
  const entries = checks.filter(entry => all || land === atLanding(entry));
  // The base runs both phases. Its floor must use exactly the phase the tip uses.
  const floorAtLanding = !checks.some(entry => entry.role === 'done' && !atLanding(entry));
  const casePhase = all || land === floorAtLanding;
  const declared = entries.map(({ command }) => command);
  let env = checksEnv(record);
  const envHash = hashEnv(env);
  const previous = fresh || land ? [] : previousResults(ctx, tree, envHash);
  const effectiveTimeoutSecs = timeoutSecs ?? record.budget.checkSecs;
  let reuseSafe = Boolean(tree);
  const recordFile = path.join(paths.checks, `${revision}.${runId}.record.json`);
  const dir = path.join(paths.checks, revision, runId);
  mkdirSync(dir, { recursive: true });
  env = commandEnv(record, dir, env, false);
  const results = [];
  await signalsDelivered();
  if (moved) { renameSync(repro, aside); state.moved = true; }
  state.phase = 'commands';
  try {
    for (const [i, command] of declared.entries()) {
      if (!all && results.some(r => !passed(r))) {
        results.push({ command, skipped: 'an earlier check failed' });
        continue;
      }
      // Match each command independently, not by index or by the old task's check list.
      // Even a changed list must obtain evidence for every one of its entries.
      reuseSafe = reuseSafe && reusableTree(record) === tree;
      const matches = x => x.command === command && !x.reusedFrom && Boolean(x.cases) === (entries[i].role === 'done');
      const source = reuseSafe ? previous.find(r => r.results.some(matches)) : null;
      let old = source?.results.find(matches);
      if (!passed(old) || !Number.isFinite(old.durationMs) || old.durationMs < 0 || old.durationMs >= effectiveTimeoutSecs * 1000) old = null;
      if (old?.cases) {
        // Never serialize one hash per case into every record and Lead prompt.
        // Rebuild the label set from the verified log or execute the command.
        try { old = { ...old, ...caseEvidence(logBytes(old)) }; }
        catch { old = null; }
      }
      const r = old
        ? { ...old, reusedFrom: { record: source.source, revision: source.revision, tree, ranAt: source.ranAt } }
        : await runOne(command, record.worktree, env, effectiveTimeoutSecs, path.join(dir, `${i + 1}.log`), stop.signal, entries[i].role).catch((error) => {
          throw new Error(`${error.message}; no check record was written; fix the cause, then repeat \`${repeat ?? `jstack ${via} ${record.project}/${record.id}`}\``);
        });
      // The gate expects red assertions. A candidate cannot hide them behind exit 0.
      if (!all && r.unlabeledFailure) r.caseFailure = `FAIL marker without a case label in ${r.log}`;
      else if (!all && r.cases && (r.cases.pos.FAIL || r.cases.neg.FAIL)) {
        r.caseFailure = `FAIL markers in ${r.log}: ${r.cases.pos.FAIL} [pos], ${r.cases.neg.FAIL} [neg]`;
      }
      results.push(r);
      if (i === declared.length - 1) state.phase = 'post-run';
      // Check output here can feed later commands, so neither they nor this record can reuse.
      reuseSafe = reuseSafe && reusableTree(record) === tree && !existsSync(repro);
      if (stop.signal.aborted) break;
    }
  } finally {
    state.phase = 'post-run';
    if (moved) {
      try {
        if (present(repro)) renameSync(repro, path.join(dir, 'jstack-repro'));
        renameSync(aside, repro);
        state.moved = false;
      } catch (error) {
        throw new Error(`could not restore ${aside} to ${repro} (${error.code}); no check record was written; fix the cause, then continue with \`${restoreCommand(repro, aside, dir)}\`, then repeat`);
      }
    }
  }
  if (state.endBy) return;
  const after = worktreeState(record);
  const problems = [];
  if (after.tip !== revision) problems.push(`HEAD moved during checks: ${revision} -> ${after.tip}`);
  if (after.dirty.length) problems.push(`checks left changes in the worktree: ${after.dirty.slice(0, 10).join(', ')}`);
  if (stop.signal.aborted) problems.push('checks interrupted');
  if (!declared.length) problems.push('no project checks declared');
  for (const r of results) if (r.caseFailure) problems.push(r.caseFailure);
  const doneCases = sumCases(results, entries, entry => !all || atLanding(entry) === floorAtLanding);
  for (const r of results) delete r.caseIds;
  const shortage = casePhase && caseProblem(doneCases, record.minCases);
  if (shortage) problems.push(shortage);
  const pass = problems.length === 0 && results.length === declared.length && results.every(passed);
  // A fresh trial must not seed the reuse cache: in particular a re-gate's green
  // flake trial is authority for gate reuse, not for later independent checks.
  const reusable = Boolean(!fresh && !land && !results.some(r => r.skipped) && reuseSafe && reusableTree(record) === tree && !problems.length);
  const result = { ...(land ? { land: true } : {}), ...(Object.keys(record.commandBudgets ?? {}).length ? { commandCounts: commandCounts(path.join(dir, 'commands.jsonl')) } : {}), checkGeneration: generation, revision, tree, reuseVersion: REUSE_VERSION, repo: record.repo, envHash, reusable, checks: declared, executedChecksHash: checksHash(declared), checksHash: checksHash(record.checks), casePhase, doneCases, pass, problems, results, ranAt: now() };
  // Immutable source evidence survives subsequent checks at the same revision, including
  // reused records. Publish only after the complete run and post-run validation.
  await signalsDelivered();
  writeJsonAtomic(recordFile, result);
  writeJsonAtomic(path.join(paths.checks, `${revision}${land ? '.land' : ''}.json`), result);
  event(paths, 'checks', { revision, pass });
  if (checkGeneration(paths) !== generation) throw new Error('check-change occurred during checks; results are stale, run checks under the current pins');
  return { ...result, recordFile };
}

export const SUITE_LINE = "this failure may be pre-existing at base; if it is not this task's, stop with BLOCKED and the tail";

// Laundering rule: a current-generation check record at this revision in which a suite check failed
// keeps the revision red; a later green record never erases it. Red base records a re-gate cleared do not count.
export function redSuite(ctx, revision) {
  const { record, paths } = ctx;
  if (!revision) return null;
  const suite = new Set(taskChecks(record).filter((x) => x.role === 'suite').map((x) => x.command));
  const files = existsSync(paths.checks) ? readdirSync(paths.checks) : [];
  const generation = checkGeneration(paths);
  const cleared = new Set(revision === record.baseRev ? readJsonl(paths.events)
    .filter((e) => e.kind === 'base-gate-cleared' && e.revision === revision && e.checkGeneration === generation).flatMap((e) => e.cleared) : []);
  const eligible = files.filter((f) => f.startsWith(`${revision}.`) && f.endsWith('.record.json') && !f.includes('.triage.'))
    .map((f) => path.join(paths.checks, f)).filter((file) => !cleared.has(file))
    .map((file) => ({ file, value: readCurrentCheck(paths, file) }))
    .filter((x) => x.value && x.value.checksHash === checksHash(record.checks) && !x.value.problems?.length)
    .sort((a, b) => a.value.ranAt.localeCompare(b.value.ranAt));
  const red = eligible.map((entry) => ({
    ...entry,
    failing: entry.value.results.filter((result) => suite.has(result.command) && !result.skipped && !passed(result) &&
      // At the base only laundering counts; a plain red base belongs to the gate.
      (revision !== record.baseRev || eligible.some((later) => later.value.ranAt > entry.value.ranAt &&
        later.value.results.some((r) => r.command === result.command && passed(r))))),
  })).filter((entry) => entry.failing.length);
  return red.length ? { file: red.at(-1).file, records: red, failing: red.flatMap((entry) => entry.failing) } : null;
}

// Verify the complete stored log before using its case labels or failing test names.
function logBytes(result) {
  let bytes;
  try { bytes = readFileSync(result.log); }
  catch (error) { throw new Error(`check log ${result.log} ${error.code === 'ENOENT' ? 'is missing' : `could not be read (${error.code})`}`); }
  if (result.bytes == null || !result.sha256) throw new Error(`check log ${result.log} has no recorded size or sha256`);
  if (bytes.length !== result.bytes || createHash('sha256').update(bytes).digest('hex') !== result.sha256) throw new Error(`check log ${result.log} does not match its record`);
  return bytes;
}
export function failingTests(result) {
  const log = logBytes(result).toString('utf8');
  const names = [...new Set([...log.matchAll(/Test Case '-\[(\S+) (\S+)\]' failed/g), ...log.matchAll(/Test case '(\S+)\.([^\s.]+)\(\)' failed on /g)].map((m) => `${m[1]}.${m[2]}`))];
  return names.length ? names : log.split('\n').filter((l) => /fail/i.test(l)).slice(-5);
}
export function redSuiteText(red) {
  return `${red.failing.map((r) => `$ ${r.command}\nexit ${r.exit}${r.timedOut ? ' (timed out)' : ''}; log ${r.log}\nfailing tests: ${failingTests(r).join(', ')}\n${r.tail}`).join('\n\n')}\n\n${SUITE_LINE}`;
}
