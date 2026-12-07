// Harm evidence is separate from project checks: a judge must reject known-bad output.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { checksEnv, checksEnvHash, runOne } from './checks.mjs';
import { acquireLock, git, lockHolder, now, readJson, readJsonOrNull, releaseLock, sha256, writeJsonAtomic } from './store.mjs';
import { doneChecks, harmInputOperands, validateHarmInputs } from './task-checks.mjs';
import { worktreeState } from './runs.mjs';
import { outsideCheckFiles } from './lead.mjs';

export const harmCommands = (record) => record.harmCases ?? [];

// Record only the documented bad-output operand, in place, with its start bytes.
// The name is retained for callers; no snapshot or operand relocation is performed.
export function captureHarmInputs(record) {
  if (!harmCommands(record).length) return [];
  return harmInputOperands(doneChecks(record), harmCommands(record), record.worktree).map((input) => {
    let hash = null;
    try { hash = sha256(readFileSync(input.path)); } catch {}
    return { ...input, sha256: hash };
  });
}

export async function validateHarmStart(record) {
  if (!harmCommands(record).length) return;
  validateHarmInputs(doneChecks(record), harmCommands(record), record.worktree);
}

const inputsOf = (record) => record.harmInputs ?? captureHarmInputs(record);
export function harmFiles(record) {
  return [...new Set([
    ...outsideCheckFiles(record, doneChecks(record)),
    ...inputsOf(record).map((input) => input.path),
  ])].sort();
}
export const harmKey = (record) => ({
  commands: harmCommands(record),
  inputs: inputsOf(record),
  files: Object.fromEntries([...new Set([...harmFiles(record), ...(record.pins ?? []).map((p) => p.path)])].sort().map((p) => {
    try { return [p, sha256(readFileSync(p))]; } catch { return [p, null]; }
  })),
});
export function harmProblems({ record, paths }) {
  if (!harmCommands(record).length) return [];
  const h = readJsonOrNull(path.join(paths.dir, 'harm.json'));
  if (!h || h.stale || h.revision !== record.baseRev || h.envHash !== checksEnvHash(record)
    || JSON.stringify(h.key) !== JSON.stringify(harmKey(record))) return ['harm evidence missing or stale for the current base and pins'];
  const problems = [...(h.problems ?? [])];
  if (h.results?.length !== harmCommands(record).length || harmCommands(record).some((c, i) => h.results[i]?.command !== c)) problems.push('harm evidence does not cover every declared case');
  for (const r of h.results ?? []) {
    if (r.exit === 0) problems.push(`the done check cannot fail on harm ${r.command}`);
    else if (!Number.isInteger(r.exit) || r.timedOut || r.signal || r.error) problems.push(`harm case did not finish: ${r.command}`);
  }
  return problems;
}

export async function runHarms(ctx) {
  acquireLock(ctx.paths, { run: 'harm', holder: lockHolder() });
  try {
    // A context obtained before check-change must not restore old input digests.
    if (ctx.paths.task) ctx.record = readJson(ctx.paths.task);
    return await runHarmsLocked(ctx);
  } finally { releaseLock(ctx.paths, 'harm'); }
}

async function runHarmsLocked(ctx) {
  const { record, paths } = ctx;
  const source = { ...record, harmInputs: inputsOf(record) };
  const state = worktreeState(record);
  if (!ctx.isolated && state.tip === record.baseRev && !state.dirty.length) return runHarmsAtBase(ctx, source);
  // A manual build or re-pin must not bypass the base harm trial. Never rewind the task.
  const dir = mkdtempSync(path.join(tmpdir(), 'jstack-harm-'));
  const worktree = path.join(dir, 'base');
  try {
    git(record.repo, ['worktree', 'add', '--detach', worktree, record.baseRev]);
    return await runHarmsAtBase({ record: { ...record, worktree }, paths }, source);
  } finally {
    git(record.repo, ['worktree', 'remove', '--force', worktree], { allowFail: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

function inputBytes(input, file) {
  let bytes;
  try { bytes = readFileSync(file); }
  catch { throw new Error(`missing or unreadable harm input file: ${input.argument} (${file})`); }
  if (sha256(bytes) !== input.sha256) throw new Error(`harm input bytes differ from start: ${input.argument} (${file})`);
  return bytes;
}

// Supply only a missing declared output, at the path the unchanged command reads.
// Never move a manifest away from the siblings already present in the base checkout.
function prepareInput(input, worktree) {
  if (!input) return { verify() {}, cleanup() {} };
  const bytes = inputBytes(input, input.path);
  const target = path.resolve(worktree, input.argument);
  let supplied = false;
  try { readFileSync(target); }
  catch {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: 'wx' });
    supplied = true;
  }
  try { inputBytes(input, target); }
  catch (error) { if (supplied) rmSync(target); throw error; }
  return {
    verify() { inputBytes(input, target); },
    cleanup() { if (supplied) rmSync(target, { force: true }); },
  };
}

async function runHarmsAtBase({ record, paths }, source) {
  const before = worktreeState(record);
  if (before.tip !== record.baseRev || before.dirty.length) throw new Error('harm cases require a clean base worktree');
  const key = harmKey(source);
  const dir = path.join(paths.dir, 'harm');
  mkdirSync(dir, { recursive: true });
  const results = [];
  const stop = new AbortController();
  const onSig = () => stop.abort();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, onSig);
  try {
    for (const [i, command] of harmCommands(record).entries()) {
      let input;
      let result;
      try {
        input = prepareInput(source.harmInputs.find((input) => input.command === command), record.worktree);
        result = await runOne(command, record.worktree, checksEnv(source), record.budget.checkSecs, path.join(dir, `${i + 1}.log`), stop.signal);
        input.verify();
        // Harm results carry an error only when the trial could not finish.
        if (result.error === null) delete result.error;
      } catch (error) {
        result = { ...result, command, exit: null, error: error.message, tail: error.message };
      } finally { input?.cleanup(); }
      results.push(result);
      if (stop.signal.aborted) break;
    }
  } finally {
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(s, onSig);
  }
  const after = worktreeState(record);
  const problems = [];
  if (after.tip !== before.tip || after.dirty.length) problems.push('harm cases changed the worktree');
  if (stop.signal.aborted) problems.push('harm cases interrupted');
  if (JSON.stringify(key) !== JSON.stringify(harmKey(source))) problems.push('harm inputs changed during execution');
  for (const r of results) if (r.timedOut || r.signal || r.error || r.exit === null) problems.push(`harm case did not finish: ${r.command}${r.error ? `: ${r.error}` : ''}`);
  const result = { revision: before.tip, key, envHash: checksEnvHash(source), results, problems, ranAt: now() };
  writeJsonAtomic(path.join(paths.dir, 'harm.json'), result);
  return result;
}
