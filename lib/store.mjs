// Task records, atomic writes, the single-writer run lock and process identity.
// Records live privately under ~/jstack-records/<project>/<task>/ (override: JSTACK_RECORDS).
import { appendFileSync, closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import * as path from 'node:path';

export const SCHEMA = 1;
export const recordsRoot = () => process.env.JSTACK_RECORDS || path.join(homedir(), 'jstack-records');
export const worktreesRoot = () => process.env.JSTACK_WORKTREES || path.join(homedir(), 'jstack-worktrees');
export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const now = () => new Date().toISOString();

export function readJson(file, fallback = undefined) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (fallback !== undefined && (error.code === 'ENOENT')) return fallback; throw error; }
}
export function readJsonOrNull(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}
function writeTextAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}
export function writeJsonAtomic(file, value) {
  writeTextAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function git(cwd, args, { allowFail = false, input } = {}) {
  // GIT_OPTIONAL_LOCKS=0: status/observation calls never take the index lock a running builder may
  // need; required locks of real mutations (worktree add, merge, update-ref) are unaffected.
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', input, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 64 * 1024 * 1024 });
  if (!allowFail && (r.error || r.status !== 0)) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${(r.stderr || r.error?.message || '').trim()}`);
  }
  return allowFail ? r : r.stdout.trim();
}

/** Task directory handle. */
export function taskPaths(project, task) {
  const dir = path.join(recordsRoot(), project, task);
  return {
    dir,
    task: path.join(dir, 'task.json'),
    brief: path.join(dir, 'brief.md'),
    events: path.join(dir, 'events.jsonl'),
    budgetPending: path.join(dir, 'budget.pending.json'),
    notes: path.join(dir, 'notes.jsonl'),
    runs: path.join(dir, 'runs'),
    checks: path.join(dir, 'checks'),
    sessions: path.join(dir, 'sessions'),
    lock: path.join(dir, 'run.lock'),
    integrated: path.join(dir, 'integrated.json'),
  };
}

export function event(paths, kind, data = {}) {
  mkdirSync(paths.dir, { recursive: true });
  appendFileSync(paths.events, `${JSON.stringify({ at: now(), kind, ...data })}\n`);
}

export function readJsonl(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { out.push({ malformed: line.slice(0, 200) }); }
  }
  return out;
}

// A budget intent is durable before task.json changes. Readers finish it before exposing
// the task: first apply the budget, then save its event, then remove the intent. The event
// timestamp and log offset are fixed in the intent, so replay after the task rename
// or event append is safe. Never replace the log: supervisors append to it independently.
// No run.json is read or rewritten here; an already launched run keeps its snapshot.
function recoverBudget(paths) {
  if (!existsSync(paths.budgetPending)) return;
  let pendingText;
  try { pendingText = readFileSync(paths.budgetPending, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const pending = JSON.parse(pendingText);
  // Immutable claim generations avoid unlinking a stale lock: two readers replacing a
  // dead owner compete for the SAME next generation, never remove a new owner's lock.
  // Publish a complete identity atomically, so a crash cannot leave an empty claim.
  const claims = `${paths.budgetPending}.${sha256(pendingText)}.recovery`;
  mkdirSync(claims, { recursive: true });
  const candidate = path.join(claims, `${process.pid}-${randomUUID()}.tmp`);
  writeJsonAtomic(candidate, lockHolder());
  let owned = false;
  try {
    for (let generation = 0; ; generation++) {
      if (!existsSync(paths.budgetPending)) return;
      const claim = path.join(claims, `${generation}.json`);
      try { linkSync(candidate, claim); owned = true; break; }
      catch (error) {
        if (error.code === 'ENOENT' && !existsSync(paths.budgetPending)) return;
        if (error.code !== 'EEXIST') throw error;
      }
      if (holderAlive(readJsonOrNull(claim))) {
        // A reader must not wait on a live recoverer (which may itself be waiting
        // for this reader). Expose the durable intent's budget without replaying it.
        return pending.event.after;
      }
    }
  } finally { rmSync(candidate, { force: true }); }
  try {
    const record = readJson(paths.task);
    if (JSON.stringify(record.budget) !== JSON.stringify(pending.event.after)) {
      writeJsonAtomic(paths.task, { ...record, budget: pending.event.after });
    }
    const text = existsSync(paths.events) ? readFileSync(paths.events, 'utf8') : '';
    const line = JSON.stringify(pending.event);
    if (!text.slice(pending.eventOffset).split('\n').includes(line)) {
      appendFileSync(paths.events, `${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`);
    }
    rmSync(paths.budgetPending);
  } finally {
    // Retain claims on failure: a dead owner is superseded on the next read.
    if (owned && !existsSync(paths.budgetPending)) rmSync(claims, { recursive: true, force: true });
  }
}

function readTaskRecord(paths) {
  const recoveringBudget = recoverBudget(paths);
  const record = readJson(paths.task);
  return recoveringBudget ? { ...record, budget: recoveringBudget } : record;
}

export function recordBudgetChange(ctx, after, reason) {
  const { paths, record } = ctx;
  const text = existsSync(paths.events) ? readFileSync(paths.events, 'utf8') : '';
  writeJsonAtomic(paths.budgetPending, {
    eventOffset: text.length,
    event: { at: now(), kind: 'budget', before: record.budget, after, reason },
  });
  ctx.record = readTaskRecord(paths);
}

/** Locate a task by id: "<project>/<task>" or a bare task id unique across projects. */
export function findTask(ref) {
  if (!ref) throw new Error('task reference required');
  if (ref.includes('/')) {
    const [project, task] = ref.split('/');
    const p = taskPaths(project, task);
    if (!existsSync(p.task)) throw new Error(`no task ${ref} under ${recordsRoot()}`);
    return { project, task, paths: p, record: readTaskRecord(p) };
  }
  const hits = [];
  let projects = [];
  try { projects = readdirSync(recordsRoot()); } catch {}
  for (const project of projects) {
    const p = taskPaths(project, ref);
    if (existsSync(p.task)) hits.push({ project, task: ref, paths: p });
  }
  if (!hits.length) throw new Error(`no task ${ref} under ${recordsRoot()}`);
  if (hits.length > 1) throw new Error(`task ${ref} is ambiguous: ${hits.map((h) => `${h.project}/${h.task}`).join(', ')}`);
  return { ...hits[0], record: readTaskRecord(hits[0].paths) };
}

export function listRuns(paths) {
  let names = [];
  try { names = readdirSync(paths.runs).filter((n) => /^\d{3,}-(build|review)$/.test(n)).sort(); } catch {}
  return names.map((name) => {
    const dir = path.join(paths.runs, name);
    return { name, dir, run: readJsonOrNull(path.join(dir, 'run.json')), end: readJsonOrNull(path.join(dir, 'end.json')) };
  });
}
export function nextRunName(paths, kind) {
  const runs = listRuns(paths);
  const n = runs.length ? Number(runs.at(-1).name.split('-')[0]) + 1 : 1;
  return `${String(n).padStart(3, '0')}-${kind}`;
}

/** The recorded brief must still be the one the task was created with; a changed brief is not authority. */
export function briefIntegrity(ctx) {
  let current = null;
  try { current = sha256(readFileSync(ctx.paths.brief)); } catch {}
  return current === ctx.record.brief.sha256 ? null : 'the recorded brief no longer matches its creation hash; a changed brief grants nothing — restore it or start a new task';
}

/** Legacy records have no pins. Never fold pins into checksHash or gate reuse keys. */
export function pinProblems(record) {
  const problems = [];
  for (const pin of record.pins ?? []) {
    try {
      if (sha256(readFileSync(pin.path)) !== pin.sha256) problems.push(`pinned check file changed: ${pin.path}; restore it or record the owner's reason with jstack check-change`);
    } catch { problems.push(`pinned check file missing or unreadable: ${pin.path}`); }
  }
  return problems;
}

export function recordCheckChange(ctx, reason) {
  if (!reason?.trim()) throw new Error('--reason is required: record the owner\'s words for this check change');
  const { paths } = ctx;
  acquireLock(paths, { run: 'check-change', holder: lockHolder() });
  try {
    // Re-read under the lock so concurrent re-pins cannot overwrite one another.
    const record = readTaskRecord(paths);
    const files = [];
    const pins = (record.pins ?? []).map((pin) => {
      let after;
      try { after = sha256(readFileSync(pin.path)); }
      catch { throw new Error(`cannot re-pin missing or unreadable check file: ${pin.path}`); }
      files.push({ path: pin.path, before: pin.sha256, after });
      return { ...pin, sha256: after };
    });
    const harmInputs = record.harmInputs?.map((input) => {
      let after;
      try { after = sha256(readFileSync(input.path)); }
      catch { throw new Error(`cannot re-pin missing or unreadable harm input file: ${input.path}`); }
      // Inputs may also be pinned check files; keep one audit entry per path.
      if (!files.some((file) => file.path === input.path && file.before === input.sha256 && file.after === after)) {
        files.push({ path: input.path, before: input.sha256, after });
      }
      return { ...input, sha256: after };
    });
    // Record authority first: an interrupt must never expose updated pins without a reason.
    event(paths, 'check-change', { files, reason });
    const harm = readJsonOrNull(path.join(paths.dir, 'harm.json'));
    if (harm) writeJsonAtomic(path.join(paths.dir, 'harm.json'), { ...harm, stale: true });
    // Invalidate gate reuse even if the re-pin ultimately restored identical bytes.
    const gate = readJsonOrNull(path.join(paths.dir, 'gate.json'));
    if (gate?.harms) writeJsonAtomic(path.join(paths.dir, 'gate.json'), { ...gate, harms: { ...gate.harms, stale: true } });
    ctx.record = { ...record, ...(record.pins ? { pins } : {}), ...(harmInputs ? { harmInputs } : {}) };
    if (record.pins || harmInputs) writeJsonAtomic(paths.task, ctx.record);
    return files;
  } finally { releaseLock(paths, 'check-change'); }
}

// ---- process identity ---------------------------------------------------------------------

export function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}
export function pidCommand(pid) {
  try { return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim(); } catch { return null; }
}
/** A recorded supervisor is ours only when alive AND its command line names this run's token. */
export function supervisorAlive(run) {
  if (!run?.supervisorPid || !run.token) return false;
  if (!pidAlive(run.supervisorPid)) return false;
  const cmd = pidCommand(run.supervisorPid);
  return cmd !== null && cmd.includes(run.token);
}
/** Identity of a process that holds the task lock itself, with no run record (drive's base merge). */
export function lockHolder(pid = process.pid) {
  return { pid, command: pidCommand(pid) };
}
/** A lock holder is alive only when its pid is alive AND still runs the recorded command line. */
export function holderAlive(holder) {
  if (!holder?.pid || !holder.command) return false;
  return pidAlive(holder.pid) && pidCommand(holder.pid) === holder.command;
}
/** Whether any process remains in a recorded process group. */
export function groupAlive(pgid) {
  if (!Number.isSafeInteger(pgid) || pgid <= 1 || process.platform === 'win32') return false;
  try { process.kill(-pgid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// ---- single-writer lock ---------------------------------------------------------------------

export function acquireLock(paths, data) {
  mkdirSync(paths.dir, { recursive: true });
  let fd;
  try { fd = openSync(paths.lock, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const held = readJsonOrNull(paths.lock);
    throw new Error(`task has an active or unrecovered run (${held?.run ?? 'unreadable lock'}); run \`jstack status\` then \`jstack recover\` if it is stale`);
  }
  writeFileSync(fd, JSON.stringify({ ...data, at: now() }));
  closeSync(fd);
}
export function releaseLock(paths, runName) {
  const held = readJsonOrNull(paths.lock);
  if (held && held.run !== runName) return false;
  rmSync(paths.lock, { force: true });
  return true;
}
export const readLock = (paths) => (existsSync(paths.lock) ? (readJsonOrNull(paths.lock) ?? { unreadable: true }) : null);
