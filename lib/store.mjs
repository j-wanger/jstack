// Task records, atomic writes, the single-writer run lock and process identity.
// Records live privately under ~/jstack-records/<project>/<task>/ (override: JSTACK_RECORDS).
import { appendFileSync, closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { manifestFiles } from './task-checks.mjs';

export const SCHEMA = 1;
export const recordsRoot = () => process.env.JSTACK_RECORDS || path.join(homedir(), 'jstack-records');
export const worktreesRoot = () => process.env.JSTACK_WORKTREES || path.join(homedir(), 'jstack-worktrees');
export const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const now = () => new Date().toISOString();

export function readJson(file, fallback = undefined) {
  try { return parseEvidence(readFileSync(file, 'utf8'), file); }
  catch (error) { if (fallback !== undefined && error.code === 'ENOENT') return fallback; throw error; }
}
export function readJsonOrNull(file) {
  return readJson(file, null);
}
// Non-atomic, non-record files (notably run.lock) can still be in flight.
export function readJsonTolerant(file) {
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
    notes: path.join(dir, 'notes.jsonl'),
    runs: path.join(dir, 'runs'),
    checks: path.join(dir, 'checks'),
    sessions: path.join(dir, 'sessions'),
    lock: path.join(dir, 'run.lock'),
    integrated: path.join(dir, 'integrated.json'),
    superseded: path.join(dir, 'superseded.json'),
  };
}

export function event(paths, kind, data = {}) {
  mkdirSync(paths.dir, { recursive: true });
  appendFileSync(paths.events, `${JSON.stringify({ at: now(), kind, ...data })}\n`);
}

export function readJsonl(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return []; error.message = `${path.resolve(file)}: ${error.message}`; throw error; }
  return parseJsonl(text, file);
}

function parseJsonl(text, file) {
  return text.split('\n').flatMap((line, i) => line.trim() ? [parseEvidence(line, file, i + 1)] : []);
}

// Pi sessions are append-in-progress streams, not task records.
export function readJsonlTolerant(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { out.push({ malformed: line.slice(0, 200) }); }
  }
  return out;
}

// The event is the authority and is written first; task.json follows atomically. An interrupted
// change leaves an event that task.json does not carry; status stops on it (never replayed) and
// repeating the command finishes it.
// One writer of task.json at a time (budget, check-change). A lock left by a dead writer is never
// taken over: it stops the next writer naming the file.
function writeLock(paths, command) {
  const file = path.join(paths.dir, 'write.lock');
  let fd;
  try { fd = openSync(file, 'wx'); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`${file} exists: another jstack budget or check-change is writing this task, or one was interrupted (${readJsonTolerant(file)?.command ?? 'unknown'}); if none is running, remove ${file} and repeat the command`);
  }
  writeFileSync(fd, JSON.stringify({ pid: process.pid, command, at: now() }));
  closeSync(fd);
  return () => rmSync(file, { force: true });
}

export function recordBudgetChange(ctx, changes, reason) {
  const { paths, record } = ctx;
  const release = writeLock(paths, 'budget');
  try {
    const committed = readJson(paths.task);
    if (JSON.stringify(committed.budget) !== JSON.stringify(record.budget)) {
      throw new Error('budget changed since it was read; retry with the committed budget');
    }
    // Compute the publication from the record read under write.lock, not the caller's snapshot.
    const after = { ...committed.budget, ...changes };
    event(paths, 'budget', { before: committed.budget, after, reason });
    ctx.record = { ...committed, budget: after };
    writeJsonAtomic(paths.task, ctx.record);
  } finally { release(); }
}

function validMarkerTime(at) {
  if (typeof at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(at) || !Number.isFinite(Date.parse(at))) return false;
  // Date.parse rolls nonexistent days into the next month. Check the date
  // alone because 24:00:00Z legitimately rolls a valid day into tomorrow.
  const date = at.slice(0, 10);
  return new Date(date).toISOString().slice(0, 10) === date;
}

export function readSuperseded({ paths, record }) {
  const file = paths.superseded;
  if (!existsSync(file)) return null;
  const m = readJson(file);
  const invalid = (why) => { throw new Error(`invalid superseded.json ${file}: ${why}`); };
  if (!m || typeof m !== 'object' || Array.isArray(m) || Object.keys(m).sort().join(',') !== 'at,baseRev,by') invalid('expected by, at and baseRev');
  if (typeof m.by !== 'string' || !m.by.startsWith(`${record.project}/`) || !NAME.test(m.by.slice(record.project.length + 1))) invalid('by must name a task in the same project');
  if (!validMarkerTime(m.at)) invalid('at must be an ISO-8601 UTC time');
  if (m.baseRev !== record.baseRev) invalid('baseRev does not match task');
  return m;
}

export function refuseSuperseded(ctx) {
  const m = readSuperseded(ctx);
  if (m) throw new Error(`${ctx.record.project}/${ctx.record.id} is superseded by ${m.by}; use ${m.by}`);
}

export function neverBuilt({ paths, record }) {
  if (existsSync(paths.runs) && readdirSync(paths.runs, { withFileTypes: true }).some(e => e.isDirectory() && /^\d{3,}-build$/.test(e.name))) return false;
  const ref = `refs/heads/${record.branch}`;
  const tip = git(record.repo, ['rev-parse', '--verify', ref], { allowFail: true });
  if (tip.status !== 0) throw new Error(`cannot resolve ${ref} for task ${record.project}/${record.id}`);
  return tip.stdout.trim() === record.baseRev;
}

/** Called under the twin's run lock, after its successor is published. Never force removal. */
export function removeEmptyTwin({ record, paths }) {
  const ref = `refs/heads/${record.branch}`;
  const kept = (why) => `kept ${record.project}/${record.id}: ${why}`;
  const tip = git(record.repo, ['rev-parse', '--verify', ref], { allowFail: true });
  if (tip.status !== 0 || tip.stdout.trim() !== record.baseRev) return kept('branch changed or has commits beyond baseRev');
  const branch = git(record.worktree, ['symbolic-ref', '--quiet', 'HEAD'], { allowFail: true });
  if (branch.status !== 0 || branch.stdout.trim() !== ref) return kept('worktree HEAD changed');
  // Include ignored files: Git can otherwise remove an ignored-only worktree.
  const status = git(record.worktree, ['status', '--porcelain', '--untracked-files=all', '--ignored'], { allowFail: true });
  if (status.status !== 0) return kept('could not inspect worktree changes');
  if (status.stdout.trim()) return kept('uncommitted, untracked or ignored changes in worktree');
  const checkedTip = git(record.repo, ['rev-parse', '--verify', ref], { allowFail: true });
  if (checkedTip.status !== 0 || checkedTip.stdout.trim() !== record.baseRev) return kept('branch changed during cleanup; worktree and branch kept');
  const removed = git(record.repo, ['worktree', 'remove', record.worktree], { allowFail: true });
  if (removed.status !== 0) return kept(`worktree removal refused: ${removed.stderr.trim().replace(/\s+/g, ' ')}`);
  // Compare-and-delete: a concurrent commit must keep its branch and history.
  const deleted = git(record.repo, ['update-ref', '-d', ref, record.baseRev], { allowFail: true });
  if (deleted.status !== 0) {
    // Removal raced a commit/ref update. Recreate the checkout without moving the branch.
    const restored = git(record.repo, ['worktree', 'add', record.worktree, record.branch], { allowFail: true });
    return kept(restored.status === 0
      ? 'branch changed during cleanup; branch kept and worktree restored'
      : `branch kept; worktree could not be restored after cleanup: ${restored.stderr.trim().replace(/\s+/g, ' ')}`);
  }
  event(paths, 'empty-twin-removed', { branch: record.branch, baseRev: record.baseRev, worktree: record.worktree });
  return `removed empty twin ${record.project}/${record.id}: worktree and branch ${record.branch}`;
}

// A first start has no twin to lock. Publish a complete owner record by
// exclusive link, as for land.lock, but never wait for or take over a start.
export function acquireRowLock({ project, repo, planRealpath, row, id }) {
  const dir = path.join(recordsRoot(), project);
  const key = sha256(JSON.stringify([realpathSync(repo), planRealpath, row]));
  const file = path.join(dir, `.row-${key}.lock`);
  const holder = { task: `${project}/${id}`, pid: process.pid, at: now(), token: randomUUID() };
  const prepared = `${file}.${holder.token}`;
  const release = () => {
    if (readJsonTolerant(file)?.token === holder.token) rmSync(file, { force: true });
  };
  mkdirSync(dir, { recursive: true });
  const fd = openSync(prepared, 'wx');
  try {
    try { writeFileSync(fd, JSON.stringify(holder)); }
    finally { closeSync(fd); }
    try { linkSync(prepared, file); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = readJsonTolerant(file);
      throw new Error(`Row ${row} start lock ${file} held by ${owner?.task ?? 'unknown task'} (pid ${owner?.pid ?? 'unknown'}) since ${owner?.at ?? 'unknown'}. Retry after it finishes. Remove the lock only after confirming the owner has stopped.`);
    }
  } finally {
    try { rmSync(prepared, { force: true }); }
    catch (error) { release(); throw error; }
  }
  return release;
}

/** Resolve row gates only after reading every task record in the project strictly. */
export function rowDependencies({ project, repo, plan, planRealpath, row, dependencies, base, landedDependencies = [] }) {
  const dir = path.join(recordsRoot(), project);
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; entries = []; }
  const tasks = entries.filter((e) => e.isDirectory()).flatMap((e) => {
    const paths = taskPaths(project, e.name);
    let text;
    try { text = readFileSync(paths.task, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const record = parseEvidence(text, paths.task);
    if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error(`invalid task record ${paths.task}`);
    return [{ task: e.name, record, paths }];
  });
  const canonicalPlan = planRealpath ?? realpathSync(plan);
  const resolvedPlan = path.resolve(plan);
  const samePlan = (record) => {
    if (record.repo !== repo || !record.plan) return false;
    // New records preserve identity even after a scratch plan or its symlink disappears.
    if (record.planRealpath) return record.planRealpath === canonicalPlan;
    try { return realpathSync(record.plan) === canonicalPlan; }
    catch (error) {
      if (error.code === 'ENOENT') return record.plan === resolvedPlan || record.plan === canonicalPlan;
      throw new Error(`cannot resolve plan ${record.plan}: ${error.message}`, { cause: error });
    }
  };
  const matches = tasks.filter(({ record }) => samePlan(record)).map((task) => {
    const integrated = readJsonOrNull(task.paths.integrated);
    const tip = integrated?.tip;
    const landed = Boolean(tip) && git(repo, ['merge-base', '--is-ancestor', tip, `refs/heads/${base}`], { allowFail: true }).status === 0;
    return { ...task, integratedTip: tip, landed };
  });
  const dependsOn = [];
  const refusals = [];
  for (const dependency of dependencies) {
    const accepted = landedDependencies.find((d) => d.row === dependency);
    if (accepted) {
      dependsOn.push({ row: dependency, integratedTip: accepted.commit });
      continue;
    }
    const candidates = matches.filter(({ record }) => record.row === dependency);
    const landed = candidates.find((t) => t.landed);
    if (landed) dependsOn.push({ row: dependency, task: landed.task, integratedTip: landed.integratedTip });
    else refusals.push(`depends-on ${dependency} has not landed: ${candidates.map((t) => `task ${t.task} (${t.landed ? 'integrated' : 'unintegrated'})`).join(', ') || 'no task'}`);
  }
  const supersedable = [];
  const readTasks = new Set(tasks.map((t) => t.paths.task));
  for (const twin of matches.filter((t) => t.record.row === row && !t.landed)) {
    const marker = readSuperseded(twin);
    if (marker) {
      const successor = taskPaths(...marker.by.split('/')).task;
      if (!existsSync(successor)) throw new Error(`${twin.paths.superseded} names missing task ${marker.by}`);
      // A concurrent replacement can publish after the scan. Skipping its
      // predecessor is safe only if this lookup also read the successor.
      if (!readTasks.has(successor)) throw new Error(`task ${marker.by} appeared during row lookup. Start again.`);
      continue;
    }
    if (existsSync(twin.paths.lock)) refusals.push(`task ${twin.task} has an active or unrecovered run (${readLock(twin.paths)?.run})`);
    else if (neverBuilt(twin)) supersedable.push(twin);
    else refusals.push(`task ${twin.task} for ${plan} ${row} has not landed; drive it again, or report it stopped to the owner`);
  }
  if (refusals.length) throw new Error(`start refused: ${refusals.join('; ')}`);
  return { dependsOn, supersedable: supersedable.sort((a, b) => a.task.localeCompare(b.task)) };
}

function readTask(paths) {
  const legacy = path.join(paths.dir, 'budget.pending.json');
  if (existsSync(legacy)) {
    const record = readJson(paths.task);
    throw new Error(`${legacy} is an interrupted budget change from an older jstack; it is not applied. Compare it with ${paths.task} and ${paths.events}, remove it, then repeat \`jstack budget ${record.project}/${record.id} ... --reason "..."\` if the change is still wanted`);
  }
  return readJson(paths.task);
}

/** Locate a task by id: "<project>/<task>" or a bare task id unique across projects. */
export function findTask(ref) {
  if (!ref) throw new Error('task reference required');
  if (ref.includes('/')) {
    const [project, task] = ref.split('/');
    const p = taskPaths(project, task);
    if (!existsSync(p.task)) throw new Error(`no task ${ref} under ${recordsRoot()}`);
    return { project, task, paths: p, record: readTask(p) };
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
  return { ...hits[0], record: readTask(hits[0].paths) };
}

export function listRuns(paths) {
  let names = [];
  try { names = readdirSync(paths.runs).filter((n) => /^\d{3,}-(build|review)$/.test(n)).sort(); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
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
      if (sha256(readFileSync(pin.path)) !== pin.sha256) problems.push(`pinned check file changed: ${pin.path}; restore it, or record the owner's change with \`jstack check-change ${record.project}/${record.id} --reason "owner <date>: <their words>"\``);
    } catch { problems.push(`pinned check file missing or unreadable: ${pin.path}; restore it (a missing file cannot be re-pinned)`); }
  }
  return problems;
}

// Generations are authority, not wall-clock time. Read the log strictly: corruption
// must not turn a replaced judge into current evidence. Legacy evidence is current
// only when no check-change exists.
function parseEvidence(text, file, line) {
  try { return JSON.parse(text); }
  catch (error) { throw new Error(`cannot parse ${path.resolve(file)}${line ? ` line ${line}` : ''}: ${error.message}`, { cause: error }); }
}

export function checkGeneration(paths) {
  const text = readFileSync(paths.events, 'utf8');
  const changes = parseJsonl(text, paths.events).filter((e) => e.kind === 'check-change');
  const latest = changes.at(-1);
  return latest ? latest.checkGeneration ?? `legacy:${sha256(JSON.stringify(latest))}` : null;
}

export function readCurrentCheck(paths, file) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') { error.message = `${path.resolve(file)}: ${error.message}`; throw error; } }
  const result = text === undefined ? null : parseEvidence(text, file);
  const generation = checkGeneration(paths);
  return result && (result.checkGeneration ?? null) === generation ? result : null;
}

export function recordCheckChange(ctx, reason) {
  if (!reason?.trim()) throw new Error('--reason is required: record the owner\'s words for this check change');
  const { paths } = ctx;
  acquireLock(paths, { run: 'check-change', holder: lockHolder() });
  let releaseWrite;
  try {
    releaseWrite = writeLock(paths, 'check-change');
    // Re-read under the lock: no re-pin can be overwritten.
    const record = readJson(paths.task);
    const files = [];
    const pins = (record.pins ?? []).map((pin) => {
      let after;
      try { after = sha256(readFileSync(pin.path)); }
      catch { throw new Error(`cannot re-pin missing or unreadable check file: ${pin.path}`); }
      files.push({ path: pin.path, before: pin.sha256, after });
      return { ...pin, sha256: after };
    });
    const repinInput = (input) => {
      let after;
      try { after = sha256(readFileSync(input.path)); }
      catch { throw new Error(`cannot re-pin missing or unreadable harm input file: ${input.path}`); }
      // Inputs may also be pinned check files; keep one audit entry per path.
      if (!files.some((file) => file.path === input.path && file.before === input.sha256 && file.after === after)) {
        files.push({ path: input.path, before: input.sha256, after });
      }
      return { ...input, sha256: after, ...(input.files ? { files: input.files.map(repinInput) } : {}) };
    };
    const harmInputs = record.harmInputs?.map((input) => {
      // Stored plain inputs (including legacy records) must never acquire manifest semantics.
      // Earlier F-2 captures used the presence of files as the identity record.
      if (input.manifest !== true && !Object.hasOwn(input, 'files')) return repinInput(input);
      const listed = (manifestFiles(input) ?? []).map((file) => {
        const previous = input.files?.find((old) => old.path === file.path);
        const updated = repinInput({ ...file, sha256: previous?.sha256 ?? null });
        if (!pins.some((pin) => pin.path === file.path)) pins.push({ path: file.path, sha256: updated.sha256, source: input.role === 'accept' ? 'accept' : 'harm' });
        return updated;
      });
      const { files: oldFiles, ...plain } = input;
      return { ...repinInput(plain), manifest: true, files: listed };
    });
    // Record authority first: an interrupt must never expose updated pins without a reason.
    const checkGeneration = randomUUID();
    event(paths, 'check-change', { files, reason, checkGeneration });
    const harm = readJsonOrNull(path.join(paths.dir, 'harm.json'));
    if (harm) writeJsonAtomic(path.join(paths.dir, 'harm.json'), { ...harm, stale: true });
    // Invalidate gate reuse even if the re-pin ultimately restored identical bytes.
    const gate = readJsonOrNull(path.join(paths.dir, 'gate.json'));
    if (gate?.harms) writeJsonAtomic(path.join(paths.dir, 'gate.json'), { ...gate, harms: { ...gate.harms, stale: true } });
    ctx.record = { ...record, checkGeneration, ...(record.pins ? { pins } : {}), ...(harmInputs ? { harmInputs } : {}) };
    writeJsonAtomic(paths.task, ctx.record);
    return files;
  } finally {
    try { releaseWrite?.(); } finally { releaseLock(paths, 'check-change'); }
  }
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
    const held = readJsonTolerant(paths.lock);
    throw Object.assign(new Error(`task has an active or unrecovered run (${held?.run ?? 'unreadable lock'}); run \`jstack status\` then \`jstack recover\` if it is stale`), { code: error.code });
  }
  try {
    writeFileSync(fd, JSON.stringify({ ...data, at: now() }));
    closeSync(fd);
  } catch (error) {
    // Exclusive create succeeded: clean up only our file, preserving the original failure.
    try { closeSync(fd); } catch {}
    try { rmSync(paths.lock, { force: true }); } catch {}
    throw error;
  }
}
export function releaseLock(paths, runName) {
  const held = readJsonTolerant(paths.lock);
  if (held && held.run !== runName) return false;
  rmSync(paths.lock, { force: true });
  return true;
}
export const readLock = (paths) => (existsSync(paths.lock) ? (readJsonTolerant(paths.lock) ?? { unreadable: true }) : null);
