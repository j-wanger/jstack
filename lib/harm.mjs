// Harm evidence is separate from project checks: a judge must reject known-bad output.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { checksEnv, checksEnvHash, runOne } from './checks.mjs';
import { git, now, readJsonOrNull, readLock, sha256, writeJsonAtomic } from './store.mjs';
import { doneChecks, validateHarmInputs } from './task-checks.mjs';
import { worktreeState } from './runs.mjs';
import { outsideCheckFiles } from './lead.mjs';

export const harmCommands = (record) => record.harmCases ?? [];
export function harmFiles(record) {
  // Preserve quoted paths containing spaces before using A-2's file discovery.
  const commands = harmCommands(record).map((c) => (c.match(/(?:[^\s'"\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+/g) ?? []).join('\n'));
  const files = outsideCheckFiles(record, harmCommands(record));
  for (const command of commands) {
    for (let token of command.split('\n')) {
      token = token.replace(/^--?[\w-]+=/, '').replace(/^(['"])(.*)\1$/, '$2').replace(/\\ /g, ' ');
      if (!path.isAbsolute(token) || token.startsWith(`${record.worktree}${path.sep}`)) continue;
      try { readFileSync(token); if (!files.includes(token)) files.push(token); } catch {}
    }
  }
  return files.sort();
}
// Checkout-local inputs (including ignored files) are immutable task evidence, not build output.
export function captureHarmInputs(record, dir) {
  if (!harmCommands(record).length) return [];
  const inputs = validateHarmInputs(doneChecks(record), harmCommands(record), record.worktree)
    .filter((input) => input.path.startsWith(`${record.worktree}${path.sep}`));
  if (inputs.length) mkdirSync(dir, { recursive: true });
  return inputs.map((input, i) => {
    const snapshot = path.join(dir, `${i + 1}-${path.basename(input.path)}`);
    const bytes = readFileSync(input.path);
    writeFileSync(snapshot, bytes);
    return { ...input, snapshot, sha256: sha256(bytes) };
  });
}

// Start uses the same judge trial as the gate, but only diagnoses execution problems.
// An exit 0 is still handled by the normal harm gate, preserving existing start behaviour.
export async function validateHarmStart(record) {
  if (!harmCommands(record).length) return;
  const dir = mkdtempSync(path.join(tmpdir(), 'jstack-harm-start-'));
  try {
    const harmInputs = captureHarmInputs(record, path.join(dir, 'inputs'));
    const result = await runHarms({ record: { ...record, harmInputs }, paths: { dir, lock: path.join(dir, 'run.lock') }, isolated: true });
    const missing = result.problems.filter((p) => p.startsWith('harm case read a missing input'));
    if (missing.length) throw new Error(`start refused: ${missing.join('; ')}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function inputCommand(command, record) {
  let result = command;
  for (const input of (record.harmInputs ?? []).filter((i) => i.command === command).sort((a, b) => b.start - a.start)) {
    const bytes = readFileSync(input.snapshot);
    if (sha256(bytes) !== input.sha256) throw new Error(`harm input snapshot changed: ${input.path}`);
    result = result.slice(0, input.start) + `'${input.snapshot.replace(/'/g, `'\\''`)}'` + result.slice(input.end);
  }
  return result;
}

export const harmKey = (record) => ({
  commands: harmCommands(record),
  inputs: record.harmInputs ?? [],
  files: Object.fromEntries([...new Set([...harmFiles(record), ...(record.pins ?? []).map((p) => p.path), ...(record.harmInputs ?? []).map((i) => i.snapshot)])].sort().map((p) => {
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
  const { record, paths } = ctx;
  if (readLock(paths)) throw new Error('task has an active or unrecovered run');
  if (!ctx.isolated && worktreeState(record).tip === record.baseRev) return runHarmsAtBase(ctx, record);
  // A manual build or re-pin must not bypass the base harm trial. Never rewind the task.
  const dir = mkdtempSync(path.join(tmpdir(), 'jstack-harm-'));
  const worktree = path.join(dir, 'base');
  try {
    git(record.repo, ['worktree', 'add', '--detach', worktree, record.baseRev]);
    return await runHarmsAtBase({ record: { ...record, worktree }, paths }, record);
  } finally {
    git(record.repo, ['worktree', 'remove', '--force', worktree], { allowFail: true });
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runHarmsAtBase({ record, paths }, source) {
  if (readLock(paths)) throw new Error('task has an active or unrecovered run');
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
      let execution;
      try { execution = inputCommand(command, source); }
      catch (error) {
        results.push({ command, exit: null, error: error.message, tail: error.message });
        continue;
      }
      const result = await runOne(execution, record.worktree, checksEnv(source), record.budget.checkSecs, path.join(dir, `${i + 1}.log`), stop.signal);
      results.push({ ...result, command });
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
  for (const r of results) {
    if (r.timedOut || r.signal || r.error || r.exit === null) problems.push(`harm case did not finish: ${r.command}${r.error ? `: ${r.error}` : ''}`);
    if (r.exit !== 0 && /(?:ENOENT[:,]|FileNotFoundError:|: No such file or directory)/i.test(r.tail ?? '')) problems.push(`harm case read a missing input, not a rejection: ${r.command}\n${r.tail}`);
  }
  const result = { revision: before.tip, key, envHash: checksEnvHash(source), results, problems, ranAt: now() };
  writeJsonAtomic(path.join(paths.dir, 'harm.json'), result);
  return result;
}
