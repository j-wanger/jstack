// Task records, atomic writes, the single-writer run lock and process identity.
// Records live privately under ~/jstack-records/<project>/<task>/ (override: JSTACK_RECORDS).
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
export function writeJsonAtomic(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * One object interpretation everywhere: replacement refs (`git replace`, any GIT_REPLACE_REF_BASE
 * namespace) are ignored, so the bytes checked and reviewed are the raw objects of the commit that
 * integration records. Legacy grafts are not covered by this switch; see objectIdentityProblem.
 */
export function rawObjectEnv(env = process.env) {
  const out = { ...env, GIT_NO_REPLACE_OBJECTS: '1' };
  delete out.GIT_REPLACE_REF_BASE;
  return out;
}

/** Refuse repositories with legacy grafts, which GIT_NO_REPLACE_OBJECTS does not disable. */
export function objectIdentityProblem(cwd) {
  const r = spawnSync('git', ['rev-parse', '--git-path', 'info/grafts'], { cwd, encoding: 'utf8', env: rawObjectEnv() });
  if (r.error || r.status !== 0) return `cannot locate the grafts file: ${(r.stderr || r.error?.message || '').trim()}`;
  const grafts = path.resolve(cwd, r.stdout.trim());
  return existsSync(grafts) ? `legacy grafts file ${grafts} rewrites commit ancestry; remove it (or convert with git replace --convert-graft-file and accept that replacements are ignored)` : null;
}

export function git(cwd, args, { allowFail = false, input } = {}) {
  // GIT_OPTIONAL_LOCKS=0: status/observation calls never take the index lock a running builder may
  // need; required locks of real mutations (worktree add, merge, update-ref) are unaffected.
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', input, env: { ...rawObjectEnv(), GIT_OPTIONAL_LOCKS: '0' }, maxBuffer: 64 * 1024 * 1024 });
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

/** Locate a task by id: "<project>/<task>" or a bare task id unique across projects. */
export function findTask(ref) {
  if (!ref) throw new Error('task reference required');
  if (ref.includes('/')) {
    const [project, task] = ref.split('/');
    const p = taskPaths(project, task);
    if (!existsSync(p.task)) throw new Error(`no task ${ref} under ${recordsRoot()}`);
    return { project, task, paths: p, record: readJson(p.task) };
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
  return { ...hits[0], record: readJson(hits[0].paths.task) };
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
