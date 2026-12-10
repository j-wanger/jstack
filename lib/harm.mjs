// Harm evidence is separate from project checks: a judge must reject known-bad output.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checksEnv, checksEnvHash, runOne } from './checks.mjs';
import { acquireLock, checkGeneration, event, git, lockHolder, now, readJson, readJsonOrNull, readJsonl, releaseLock, sha256, writeJsonAtomic } from './store.mjs';
import { doneChecks, harmInputOperands, manifestFiles, validateHarmInputs } from './task-checks.mjs';
import { detachedCheckout, worktreeState } from './runs.mjs';
import { outsideCheckFiles } from './lead.mjs';
import { playbookConfig } from './playbooks.mjs';

export const harmCommands = (record) => record.harmCases ?? [];
export const acceptCommands = (record) => record.acceptCases ?? [];
export const hasBaseCases = (record) => harmCommands(record).length + acceptCommands(record).length;
const casesOf = (record) => [
  ...harmCommands(record).map((command) => ({ command, role: 'harm' })),
  ...acceptCommands(record).map((command) => ({ command, role: 'accept' })),
];

// Record only the documented bad-output operand, in place, with its start bytes.
// The name is retained for callers; no snapshot or operand relocation is performed.
export function captureHarmInputs(record) {
  return casesOf(record).flatMap(({ command, role }) =>
    harmInputOperands(doneChecks(record), [command], record.worktree).map((input) => {
      let hash = null;
      try { hash = sha256(readFileSync(input.path)); } catch {}
      const members = manifestFiles(input);
      const files = members?.map((file) => ({ ...file, sha256: sha256(readFileSync(file.path)) }));
      return { ...input, sha256: hash, ...(role === 'accept' ? { role } : {}), ...(members !== null ? { manifest: true, files } : {}) };
    }));
}

export async function validateHarmStart(record) {
  validateHarmInputs(doneChecks(record), [...harmCommands(record), ...acceptCommands(record)], record.worktree);
}

const inputsOf = (record) => record.harmInputs ?? captureHarmInputs(record);
export function harmFiles(record) {
  return [...new Set([
    ...outsideCheckFiles(record, doneChecks(record)),
    ...inputsOf(record).flatMap((input) => [input.path, ...(input.files ?? []).map((file) => file.path)]),
  ])].sort();
}
export const harmKey = (record) => ({
  commands: harmCommands(record),
  ...(acceptCommands(record).length ? { acceptCommands: acceptCommands(record) } : {}),
  // Identity metadata must not invalidate evidence whose inputs and pins are unchanged.
  inputs: inputsOf(record).map(({ manifest, files, ...input }) => ({ ...input, ...(files?.length ? { files } : {}) })),
  files: Object.fromEntries([...new Set([...harmFiles(record), ...(record.pins ?? []).map((p) => p.path)])].sort().map((p) => {
    try { return [p, sha256(readFileSync(p))]; } catch { return [p, null]; }
  })),
});
export function harmProblems({ record, paths }) {
  if (!hasBaseCases(record)) return [];
  const h = readJsonOrNull(path.join(paths.dir, 'harm.json'));
  if (!h || h.stale || h.revision !== record.baseRev || h.envHash !== checksEnvHash(record)
    || JSON.stringify(h.key) !== JSON.stringify(harmKey(record))) return ['harm evidence missing or stale for the current base and pins'];
  const problems = [...(h.problems ?? [])];
  if (h.results?.length !== harmCommands(record).length || harmCommands(record).some((c, i) => h.results[i]?.command !== c)) problems.push('harm evidence does not cover every declared case');
  for (const r of h.results ?? []) {
    if (r.exit === 0) problems.push(`the done check cannot fail on harm ${r.command}`);
    else if (!Number.isInteger(r.exit) || r.timedOut || r.signal || r.error) problems.push(`harm case did not finish: ${r.command}`);
  }
  if ((h.acceptResults?.length ?? 0) !== acceptCommands(record).length || acceptCommands(record).some((c, i) => h.acceptResults[i]?.command !== c)) problems.push('accept evidence does not cover every declared case');
  for (const r of h.acceptResults ?? []) {
    if (!Number.isInteger(r.exit) || r.timedOut || r.signal || r.error) problems.push(`accept case did not finish: ${r.command}`);
    else if (r.exit !== 0) problems.push(`the done check rejects a legitimate alternative ${r.command}`);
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
  return atBase(record, (worktree) => runHarmsAtBase({ record: { ...record, worktree }, paths }, source));
}

/** A hook-disabled base checkout shared by both trials. Cleanup never replaces the trial's error. */
export async function atBase(record, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jstack-base-'));
  const worktree = path.join(dir, 'base');
  try {
    detachedCheckout(record, worktree, record.baseRev);
    return await fn(worktree);
  } finally {
    try { git(record.repo, ['worktree', 'remove', '--force', worktree]); }
    catch (error) { console.error(`jstack: base checkout ${worktree} could not be removed (${error.code ?? error.message}); remove it by hand`); }
    try { rmSync(dir, { recursive: true, force: true }); }
    catch (error) { console.error(`jstack: base directory ${dir} could not be removed (${error.code ?? error.message}); remove it by hand`); }
  }
}

// The base gate and changed-check trial use exactly the same playbook rule.
const okAtBase = (x) => x.exit === 0 && !x.timedOut;
// A pin must pass at base; a done check or repro must fail there. The kind is the playbook's config.
export const offendsAtBase = (playbook, x) => playbookConfig(playbook).doneCheck === 'pin' ? !okAtBase(x) : okAtBase(x);
const BASE_RULE = {
  pin: (command) => `the pin \`${command}\` fails at base; a refactor needs a green pin first (write it as its own task)`,
  repro: (command) => `the repro \`${command}\` passes at base: the bug does not reproduce, so nothing is built`,
  done: (command) => `the done check \`${command}\` already passes at base, so it proves nothing; rewrite it`,
};
export const baseRuleText = (playbook, command) => BASE_RULE[playbookConfig(playbook).doneCheck](command);

/** Derive start bytes from check-change history, not pin source labels (which harm can relabel). */
const diskSha = (p) => { try { return sha256(readFileSync(p)); } catch { return null; } };
export function changedDoneChecks({ record, paths }) {
  if (!record.playbook) return null;
  const changes = readJsonl(paths.events).filter((e) => e.kind === 'check-change');
  if (!changes.length) return null;
  const startSha = (p) => {
    for (const e of changes) { const f = e.files?.find((x) => x.path === p); if (f) return f.before; }
    return null;
  };
  const pinned = new Map((record.pins ?? []).map((p) => [p.path, p.sha256]));
  const differs = (p) => { const start = startSha(p); return start !== null && pinned.get(p) !== start; };
  const indirect = (record.pins ?? []).filter((p) => String(p.source).includes('--pin')).map((p) => p.path);
  // Pinned command operands remain members even when absent from disk.
  const named = (command) => {
    const operands = command.split(/\s+/).map((token) => token.replace(/^['"]|['"]$/g, '').replace(/^--?[\w-]+=/, '').replace(/^['"]|['"]$/g, '').replace(/::.*$/, ''));
    return [...pinned.keys()].filter((p) => operands.includes(p));
  };
  const checks = doneChecks(record).map((command) => ({ command, files: [...new Set([...named(command), ...indirect])].sort() }))
    .filter((c) => c.files.some(differs));
  if (!checks.length) return null;
  const files = [...new Set(checks.flatMap((c) => c.files))].sort().map((p) => ({ path: p, sha256: diskSha(p) }));
  const disk = new Map(files.map((f) => [f.path, f.sha256]));
  const drift = files.filter((f) => pinned.has(f.path) && (f.sha256 === null || f.sha256 !== pinned.get(f.path))).map((f) => f.path);
  const change = changes.filter((e) => (e.files ?? []).some((f) => f.before !== f.after && disk.has(f.path))).at(-1);
  const key = sha256(JSON.stringify({ checks: checks.map((c) => [c.command, c.files.map((p) => [p, disk.get(p)])]) }));
  const byCommand = new Map(checks.map((c) => [c.command, changes.filter((e) => (e.files ?? []).some((f) => f.before !== f.after && c.files.includes(f.path))).at(-1)]));
  return { commands: checks.map((c) => c.command), change, byCommand, key, files, drift };
}
// Older events without file digests are not evidence for the current bytes.
const verdictOf = (paths, c) => readJsonl(paths.events).filter((e) => e.kind === 'done-check-base' && e.key === c.key
  && Array.isArray(e.files) && isDeepStrictEqual(e.files, c.files)).at(-1) ?? null;
const stopText = (record, command, change) =>
  `${baseRuleText(record.playbook.name, command)} (changed by check-change "${change.reason}"; base ${record.baseRev.slice(0, 12)}); have the owner correct it and record it with \`jstack check-change ${record.project}/${record.id} --reason "..."\`, or start a new task`;
// Rebuild provenance from today's check-change history, never from stored prose.
const verdictReason = (record, c, v) => (v.results ?? []).filter((x) => offendsAtBase(record.playbook.name, x)).map((x) => stopText(record, x.command, c.byCommand.get(x.command))).join('; ') || null;
const driftText = (record, files) => `the done check file ${files.join(', ')} is missing or differs from its pinned bytes, so the base trial did not run; restore it, or record the owner's change with \`jstack check-change ${record.project}/${record.id} --reason "..."\``;
export function changedBaseText(ctx, command) {
  const c = changedDoneChecks(ctx);
  return c?.commands.includes(command) ? stopText(ctx.record, command, c.byCommand.get(command)) : null;
}
export function doneCheckStop(ctx) {
  const c = changedDoneChecks(ctx);
  if (!c || c.drift.length) return null;
  const v = verdictOf(ctx.paths, c);
  return v ? verdictReason(ctx.record, c, v) : null;
}
export function doneCheckProblems(ctx) {
  const c = changedDoneChecks(ctx);
  if (!c || c.drift.length) return []; // pinProblems already names drifted files
  const v = verdictOf(ctx.paths, c);
  if (!v) return [`changed done check not run at base ${ctx.record.baseRev.slice(0, 12)} (check-change "${c.change.reason}"): \`jstack drive ${ctx.record.project}/${ctx.record.id}\` runs it`];
  const reason = verdictReason(ctx.record, c, v);
  return reason ? [reason] : [];
}

/** One verdict per commands and disk bytes; `ran` means a new verdict was recorded. */
export async function runChangedAtBase(ctx, { again, out }) {
  const { paths } = ctx;
  let record = ctx.record;
  let c = changedDoneChecks(ctx);
  if (!c) return { stop: null, ran: false };
  if (c.drift.length) return { stop: driftText(record, c.drift), ran: false };
  const recorded = verdictOf(paths, c);
  if (recorded) return { stop: verdictReason(record, c, recorded), ran: false };
  const signals = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 };
  const stop = new AbortController();
  let endBy = null;
  const handlers = Object.keys(signals).map((s) => [s, () => { endBy ??= s; stop.abort(); }]);
  let logs = null;
  let current = { command: c.commands[0], log: null };
  let locked = false;
  try {
    // Install handlers before a lock can exist, and remove them even if acquisition fails.
    for (const [s, h] of handlers) process.on(s, h);
    acquireLock(paths, { run: 'done-check-base', holder: lockHolder() });
    locked = true;
    // A check-change or disk edit since the caller's snapshot must be seen under the lock.
    record = paths.task ? readJson(paths.task) : record;
    c = changedDoneChecks({ record, paths });
    if (!c) return { stop: null, ran: false };
    if (c.drift.length) return { stop: driftText(record, c.drift), ran: false };
    const reused = verdictOf(paths, c);
    if (reused) return { stop: verdictReason(record, c, reused), ran: false };
    logs = path.join(paths.dir, 'done-check-base', c.key.slice(0, 12));
    current = { command: c.commands[0], log: path.join(logs, '1.log') };
    mkdirSync(logs, { recursive: true });
    const results = await atBase(record, async (worktree) => {
      const done = [];
      for (const [i, command] of c.commands.entries()) {
        if (endBy) return null;
        const log = path.join(logs, `${i + 1}.log`);
        current = { command, log };
        const x = await runOne(command, worktree, checksEnv(record), record.budget.checkSecs, log, stop.signal).catch((error) => {
          throw new Error(`the changed done check \`${command}\` could not run at base: ${error.message}; see ${log}; nothing was recorded; fix the cause, then \`${again}\``);
        });
        if (endBy) return null;
        out(`drive: changed done check at base ${record.baseRev.slice(0, 12)} (exit ${x.exit}${x.signal ? `, ${x.signal}` : ''}${x.timedOut ? ', timed out' : ''}) ${command} — ${x.log}`);
        out(x.tail.trimEnd().split('\n').slice(-15).map((l) => `      | ${l}`).join('\n'));
        if (!Number.isInteger(x.exit) || x.timedOut || x.signal || x.error) {
          throw new Error(`the changed done check \`${command}\` did not finish at base ${record.baseRev.slice(0, 12)} (${x.timedOut ? 'timed out' : x.signal ? `killed by ${x.signal}` : x.error ?? `exit ${x.exit}`}); see ${x.log}; nothing was recorded; fix the cause, then \`${again}\``);
        }
        done.push(x);
      }
      return done;
    });
    // Deliver signals queued during synchronous checkout operations before publishing evidence.
    await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
    if (endBy) return { stop: null, ran: false };
    const moved = c.files.filter((f) => diskSha(f.path) !== f.sha256).map((f) => f.path);
    if (moved.length) return { stop: `the done check file ${moved.join(', ')} changed while it ran at base, so nothing was recorded; if the check writes to it, rewrite the check; then record the bytes you want with \`jstack check-change ${record.project}/${record.id} --reason "..."\``, ran: false };
    const v = { key: c.key, checkGeneration: checkGeneration(paths), change: c.change.reason, revision: record.baseRev, files: c.files, results: results.map(({ command, exit, log, sha256: digest }) => ({ command, exit, log, sha256: digest })) };
    const reason = verdictReason(record, c, v);
    event(paths, 'done-check-base', { ...v, reason });
    return { stop: reason, ran: true };
  } catch (error) {
    if (!locked || error.message.includes(again)) throw error;
    throw new Error(`the changed done check \`${current.command}\` could not run at base: ${error.message}; see ${current.log ?? paths.dir}; nothing was recorded; fix the cause, then \`${again}\``, { cause: error });
  } finally {
    if (locked) {
      try { releaseLock(paths, 'done-check-base'); }
      catch (error) { console.error(`jstack: run lock ${paths.lock} could not be released (${error.code ?? error.message}); see \`jstack status ${record.project}/${record.id}\``); }
    }
    await new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
    for (const [s, h] of handlers) process.removeListener(s, h);
    if (endBy) { process.kill(process.pid, endBy); process.exit(128 + signals[endBy]); }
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
  const target = path.resolve(worktree, input.argument);
  const verifyFiles = () => {
    for (const file of input.files ?? []) {
      inputBytes(file, file.path);
      // Relative entries are read beside the actual manifest, never supplied or relocated.
      inputBytes(file, path.resolve(path.dirname(target), file.argument));
    }
  };
  verifyFiles();
  const bytes = inputBytes(input, input.path);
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
    verify() { inputBytes(input, input.path); inputBytes(input, target); verifyFiles(); },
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
  const acceptResults = [];
  const stop = new AbortController();
  const onSig = () => stop.abort();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, onSig);
  try {
    for (const [i, { command, role }] of casesOf(record).entries()) {
      let input;
      let result;
      try {
        input = prepareInput(source.harmInputs.find((input) => input.command === command && (input.role ?? 'harm') === role), record.worktree);
        result = await runOne(command, record.worktree, checksEnv(source), record.budget.checkSecs, path.join(dir, `${i + 1}.log`), stop.signal);
        input.verify();
        // Harm results carry an error only when the trial could not finish.
        if (result.error === null) delete result.error;
      } catch (error) {
        result = { ...result, command, exit: null, error: error.message, tail: error.message };
      } finally { input?.cleanup(); }
      (role === 'accept' ? acceptResults : results).push(result);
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
  for (const [role, commands, runs] of [['harm', harmCommands(record), results], ['accept', acceptCommands(record), acceptResults]]) {
    if (runs.length !== commands.length) problems.push(`${role} evidence does not cover every declared case`);
    for (const r of runs) if (r.timedOut || r.signal || r.error || !Number.isInteger(r.exit)) problems.push(`${role} case did not finish: ${r.command}${r.error ? `: ${r.error}` : ''}`);
  }
  const result = { revision: before.tip, key, envHash: checksEnvHash(source), results, ...(acceptCommands(record).length ? { acceptResults } : {}), problems, ranAt: now() };
  writeJsonAtomic(path.join(paths.dir, 'harm.json'), result);
  return result;
}
