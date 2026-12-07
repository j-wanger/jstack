// Harm evidence is separate from project checks: a judge must reject known-bad output.
import { mkdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { checksEnv, checksEnvHash, runOne } from './checks.mjs';
import { now, readLock, sha256, writeJsonAtomic } from './store.mjs';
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
export const harmKey = (record) => ({
  commands: harmCommands(record),
  files: Object.fromEntries([...new Set([...harmFiles(record), ...(record.pins ?? []).map((p) => p.path)])].sort().map((p) => {
    try { return [p, sha256(readFileSync(p))]; } catch { return [p, null]; }
  })),
});
export async function runHarms({ record, paths }) {
  if (readLock(paths)) throw new Error('task has an active or unrecovered run');
  const before = worktreeState(record);
  if (before.tip !== record.baseRev || before.dirty.length) throw new Error('harm cases require a clean base worktree');
  const key = harmKey(record);
  const dir = path.join(paths.dir, 'harm');
  mkdirSync(dir, { recursive: true });
  const results = [];
  const stop = new AbortController();
  const onSig = () => stop.abort();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, onSig);
  try {
    for (const [i, command] of harmCommands(record).entries()) {
      results.push(await runOne(command, record.worktree, checksEnv(record), record.budget.checkSecs, path.join(dir, `${i + 1}.log`), stop.signal));
      if (stop.signal.aborted) break;
    }
  } finally {
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.removeListener(s, onSig);
  }
  const after = worktreeState(record);
  const problems = [];
  if (after.tip !== before.tip || after.dirty.length) problems.push('harm cases changed the worktree');
  if (stop.signal.aborted) problems.push('harm cases interrupted');
  if (JSON.stringify(key) !== JSON.stringify(harmKey(record))) problems.push('harm inputs changed during execution');
  for (const r of results) if (r.timedOut || r.signal || r.error || r.exit === null) problems.push(`harm case did not finish: ${r.command}`);
  const result = { revision: before.tip, key, envHash: checksEnvHash(record), results, problems, ranAt: now() };
  writeJsonAtomic(path.join(paths.dir, 'harm.json'), result);
  return result;
}
