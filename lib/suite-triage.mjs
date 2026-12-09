// Fresh, sequential trials. Stored passes are deliberately not evidence about a flaky suite.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { devNull } from 'node:os';
import { acquireLock, releaseLock, lockHolder, git, event, now, readCurrentCheck, readJsonl, writeJsonAtomic, checkGeneration } from './store.mjs';
import { checksEnv, checksHash, passed, runOne } from './checks.mjs';
import { worktreeState } from './runs.mjs';
import { taskBase } from './status.mjs';
import { taskChecks } from './task-checks.mjs';

// Exact XCTest identities, not fallback log lines or fuzzy method matches.
function testPairs(log) {
  return [...new Set([
    ...log.matchAll(/Test Case '-\[(\S+) (\S+)\]' failed/g),
    ...log.matchAll(/Test case '(\S+)\.([^\s.]+)\(\)' failed on /g),
  ].map(m => JSON.stringify([m[1], m[2]])))];
}

function readLog(result) {
  let bytes;
  const fail = cause => { throw new Error(`triage inconclusive: check log ${result.log} ${cause}`); };
  try { bytes = readFileSync(result.log); }
  catch (error) { fail(error.code === 'ENOENT' ? 'missing' : `could not be read (${error.code})`); }
  if (result.bytes == null || !result.sha256) fail('does not match its record (no size or sha256 recorded)');
  if (bytes.length !== result.bytes || createHash('sha256').update(bytes).digest('hex') !== result.sha256) fail('does not match its record');
  return bytes.toString('utf8');
}

export function detachedCheckout(record, checkout, revision) {
  git(record.worktree, ['-c', `core.hooksPath=${devNull}`, 'worktree', 'add', '--detach', checkout, revision]);
}
export function removeTrial(record, trial) {
  const removed = git(record.worktree, ['worktree', 'remove', '--force', trial], { allowFail: true });
  if (removed.status !== 0) rmSync(trial, { recursive: true, force: true });
  git(record.worktree, ['worktree', 'prune']);
}
export function recoverTrials(ctx, print = () => {}) {
  const dir = path.join(ctx.paths.dir, 'triage');
  if (!existsSync(dir)) return [];
  const removed = [];
  for (const name of readdirSync(dir)) {
    const trial = path.join(dir, name);
    removeTrial(ctx.record, trial);
    const message = `removed leftover triage checkout ${trial}`;
    print(message); removed.push(message);
  }
  return removed;
}
export function suiteEvidence(ctx, revision) {
  const { record, paths } = ctx;
  const base = taskBase(record, revision);
  const baseHead = git(record.repo, ['rev-parse', `refs/heads/${record.base}`]);
  const declared = new Set(taskChecks(record).filter(x => x.role === 'suite').map(x => x.command));
  const files = existsSync(paths.checks) ? readdirSync(paths.checks) : [];
  const triages = files.filter(f => f.endsWith('.triage.json')).map(f => ({ file: path.join(paths.checks, f), value: readCurrentCheck(paths, path.join(paths.checks, f)) })).filter(x => x.value?.taskBase === base && x.value.checksHash === checksHash(record.checks));
  const current = triages.find(x => x.value.revision === revision && x.value.baseHead === baseHead);
  const blocks = triages.flatMap(x => x.value.results.filter(r => declared.has(r.command) && ['flaky', 'base-red'].includes(r.verdict)).map(r => ({ ...r, file: x.file, triage: x.value })));
  const history = files.filter(f => f.startsWith(`${revision}.`) && f.endsWith('.record.json') && !f.includes('.triage.')).map(f => ({ file: path.join(paths.checks, f), value: readCurrentCheck(paths, path.join(paths.checks, f)) })).filter(x => x.value && !x.value.problems?.length).sort((a,b) => a.value.ranAt.localeCompare(b.value.ranAt));
  const latest = readCurrentCheck(paths, path.join(paths.checks, `${revision}.json`));
  const cleared = new Set(revision === record.baseRev ? readJsonl(paths.events)
    .filter(e => e.kind === 'base-gate-cleared' && e.revision === revision && e.checkGeneration === checkGeneration(paths))
    .flatMap(e => e.cleared) : []);
  const red = history.find(x => !cleared.has(x.file) && x.value.results.some(r => declared.has(r.command) && !passed(r) && history.some(y => y.value.ranAt > x.value.ranAt && y.value.results.some(s => s.command === r.command && passed(s)))));
  const laundering = !current && red;
  const inconclusive = readJsonl(paths.events).filter(e => e.kind === 'suite-triage-inconclusive' && e.revision === revision && e.taskBase === base && e.baseHead === baseHead && e.checkGeneration === checkGeneration(paths)).at(-1);
  return { current: current?.value, blocks, laundering, red: red?.value, latest, base, baseHead, inconclusive: inconclusive && (!current || inconclusive.at > current.value.ranAt) };
}
export function triageText(t, record) {
  const diff = git(record.worktree, ['diff', '--stat', `${t.taskBase}..${t.revision}`]);
  const parents = git(record.worktree, ['rev-list', '--parents', '-n', '1', t.revision]).split(' ');
  return t.results.map(r => `${r.verdict}: \`${r.command}\` (role: suite) ${r.verdict === 'task' ? `passes at base ${t.taskBase.slice(0,12)} and fails twice at your commit ${t.revision.slice(0,12)}` : `at tip ${t.revision.slice(0,12)} and base ${t.taskBase.slice(0,12)}`}; tip exit ${r.tipExit}, base exit ${r.baseExit}, rerun exit ${r.rerunExit}. The base trial ${r.baseExit === 0 ? 'passed' : 'failed'} once.\n${parents.length === 3 ? `the merge of base ${parents[2].slice(0,12)} into your tip ${parents[1].slice(0,12)} fails \`${r.command}\`; it passes at base ${t.taskBase.slice(0,12)}\n` : ''}${r.testsNotCompared ? 'the failing tests could not be compared with the base (no test names at the tip)\n' : ''}${r.testsNotCompared ? `names not found in the log: ${r.logs[0]}\n` : ''}${r.failingTests.join(', ')}\n${r.baseTail}\n${r.rerunTail ?? ''}`).join('\n\n') + `\n\nTask diffstat:\n${diff}`;
}
export function blockedText(e, record) {
  return e.blocks.map(r => triageText({ ...r.triage, results: [r] }, record)).join('\n') + '\nfix or quarantine this test in its own task, or change the check with the owner (`jstack check-change`); then drive again';
}
export async function triageSuite(ctx, revision, print = () => {}) {
  const { record, paths } = ctx;
  const evidence = suiteEvidence(ctx, revision);
  if (evidence.current) return evidence.current;
  const checks = evidence.laundering ? evidence.red : evidence.latest;
  const roles = taskChecks(record);
  const failing = checks?.results.filter(r => !passed(r)) ?? [];
  if (!failing.length || checks.problems?.length || failing.some(r => !roles.some(x => x.command === r.command && x.role === 'suite'))) return null;
  acquireLock(paths, { run: 'suite-triage', holder: lockHolder() });
  const trialPath = path.join(paths.dir, 'triage', revision);
  const generation = checkGeneration(paths);
  let command = failing[0].command, where = `base ${evidence.base.slice(0,12)} in ${trialPath}`;
  const stop = new AbortController();
  const onSignal = () => stop.abort();
  for (const s of ['SIGINT','SIGTERM','SIGHUP']) process.on(s, onSignal);
  try {
    if (existsSync(trialPath)) { removeTrial(record, trialPath); print(`removed leftover triage checkout ${trialPath}`); }
    const tipLogs = failing.map(readLog);
    mkdirSync(path.dirname(trialPath), { recursive: true });
    detachedCheckout(record, trialPath, evidence.base);
    const dir = path.join(paths.checks, revision); mkdirSync(dir, { recursive: true });
    const results = [];
    const validate = () => {
      const wt = worktreeState(record);
      if (wt.tip !== revision) throw new Error(`HEAD moved before or during tip re-run: expected ${revision}, got ${wt.tip}`);
      if (wt.dirty.length) throw new Error(`tip re-run worktree has uncommitted changes: ${wt.dirty.join(', ')}`);
    };
    const runnable = r => {
      if (r.timedOut || r.signal || r.error || stop.signal.aborted) throw new Error(`triage inconclusive: \`${command}\` ${r.timedOut ? 'timed out' : r.error || r.signal || 'interrupted'} at ${where}`);
    };
    for (const [i, tip] of failing.entries()) {
      command = tip.command; where = `base ${evidence.base.slice(0,12)} in ${trialPath}`;
      const base = await runOne(command, trialPath, { ...checksEnv(record), JSTACK_TASK: `${record.id}-base`, JSTACK_WORKTREE: trialPath }, record.budget.checkSecs, path.join(dir, `triage-${i}-base.log`), stop.signal);
      runnable(base);
      const baseLog = readLog(base);
      let rerun = null;
      if (passed(base)) {
        where = 'the tip re-run'; validate();
        rerun = await runOne(command, record.worktree, checksEnv(record), record.budget.checkSecs, path.join(dir, `triage-${i}-tip.log`), stop.signal);
        runnable(rerun); readLog(rerun); validate();
      }
      const tipLog = tipLogs[i];
      const tipPairs = testPairs(tipLog), basePairs = testPairs(baseLog);
      const names = tipPairs.map(p => JSON.parse(p)[1]);
      if (!passed(base) && tipPairs.length && !tipPairs.every(p => basePairs.includes(p))) {
        const display = pairs => pairs.map(p => JSON.parse(p).join('.')).join(', ') || 'none';
        throw new Error(`triage inconclusive: \`${command}\` failed at base ${evidence.base.slice(0,12)} on other tests or before any test ran; tip failed: ${display(tipPairs)}; base failed: ${display(basePairs)}; base exit ${base.exit}\n${base.tail}`);
      }
      results.push({ command, role: 'suite', tipExit: tip.exit, baseExit: base.exit, rerunExit: rerun?.exit ?? null, baseTail: base.tail, rerunTail: rerun?.tail ?? null, logs: [tip.log, base.log, rerun?.log].filter(Boolean), trialPath, testsNotCompared: !tipPairs.length, failingTests: names.length ? names : tipLog.split('\n').filter(l => /fail/i.test(l)).slice(-5), verdict: !passed(base) ? 'base-red' : passed(rerun) ? 'flaky' : 'task' });
    }
    if (checkGeneration(paths) !== generation) throw new Error('check-change occurred during suite triage; drive again under current pins');
    const result = { schema: 1, revision, taskBase: evidence.base, baseHead: evidence.baseHead, checkGeneration: generation, checksHash: checksHash(record.checks), results, ranAt: now() };
    writeJsonAtomic(path.join(paths.checks, `${revision}.${randomUUID()}.triage.record.json`), result);
    writeJsonAtomic(path.join(paths.checks, `${revision}.triage.json`), result);
    event(paths, 'suite-triage', { revision, verdicts: results.map(r => r.verdict) });
    return result;
  } catch (error) {
    event(paths, 'suite-triage-inconclusive', { revision, taskBase: evidence.base, baseHead: evidence.baseHead, checkGeneration: generation, command, where, reason: error.message });
    throw error;
  } finally {
    try { if (existsSync(trialPath)) removeTrial(record, trialPath); else git(record.worktree, ['worktree', 'prune']); }
    finally { for (const s of ['SIGINT','SIGTERM','SIGHUP']) process.removeListener(s, onSignal); releaseLock(paths, 'suite-triage'); }
  }
}
