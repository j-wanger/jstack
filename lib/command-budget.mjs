// Per-run PATH wrappers. Resolve once against the original PATH, never against our shims.
import { accessSync, constants, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { readJsonl } from './store.mjs';

const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`;

export function parseCommandBudgets(values = []) {
  const budgets = Object.create(null);
  for (const value of values) {
    const match = /^([A-Za-z0-9_][A-Za-z0-9_.+-]*)=([1-9]\d*)$/.exec(value);
    if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error(`invalid --command-budget ${value}; expected <name>=<positive whole number>`);
    if (Object.hasOwn(budgets, match[1])) throw new Error(`duplicate --command-budget ${match[1]}`);
    budgets[match[1]] = Number(match[2]);
  }
  return budgets;
}

export function commandEnv(record, dir, env, limited) {
  if (!Object.keys(record.commandBudgets ?? {}).length) return env;
  const shims = path.join(dir, 'command-shims');
  mkdirSync(shims, { recursive: true });
  const counters = path.join(dir, 'command-counters');
  mkdirSync(counters, { recursive: true });
  for (const [name, limit] of Object.entries(record.commandBudgets)) {
    let real;
    for (const part of (env.PATH ?? '').split(path.delimiter)) {
      const candidate = path.resolve(record.worktree, part || '.', name);
      try { accessSync(candidate, constants.X_OK); if (!statSync(candidate).isFile()) continue; real = candidate; break; } catch { /* next PATH entry */ }
    }
    const config = { name, limit: limited ? limit : null, real, log: path.join(dir, 'commands.jsonl'), counter: path.join(counters, `${name}.count`) };
    // mkdir is an atomic cross-process mutex; only the tiny counter update holds it.
    const source = `const { mkdirSync, rmdirSync, readFileSync, writeFileSync, appendFileSync } = require('node:fs');
const { spawn } = require('node:child_process');
const c = ${JSON.stringify(config)};
const lock = c.counter + '.lock';
for (;;) { try { mkdirSync(lock); break; } catch (e) { if (e.code !== 'EEXIST') throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } }
let count;
try {
  try { count = Number(readFileSync(c.counter, 'utf8')); } catch { count = 0; }
  count++;
  writeFileSync(c.counter, String(count));
  appendFileSync(c.log, JSON.stringify({ time: new Date().toISOString(), name: c.name, argv: process.argv.slice(2), refused: c.limit !== null && count > c.limit }) + '\\n');
} finally { rmdirSync(lock); }
if (c.limit !== null && count > c.limit) {
  console.error('jstack: ' + c.name + ' budget for this build is used (' + c.limit + ' of ' + c.limit + '); commit and finish your report');
  process.exit(2);
}
if (!c.real) { console.error('jstack: command not found: ' + c.name); process.exit(127); }
const child = spawn(c.real, process.argv.slice(2), { stdio: 'inherit', env: process.env });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
child.on('error', e => { console.error(e.message); process.exit(126); });
child.on('exit', (code, signal) => { if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); } else process.exit(code); });
`;
    const impl = path.join(counters, `${name}.shim.cjs`);
    writeFileSync(impl, source);
    writeFileSync(path.join(shims, name), `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(impl)} "$@"\n`, { mode: 0o755 });
  }
  return { ...env, PATH: `${shims}${path.delimiter}${env.PATH ?? ''}` };
}

export function commandCounts(file) {
  const counts = Object.create(null);
  for (const row of readJsonl(file)) if (!row.refused) counts[row.name] = (counts[row.name] ?? 0) + 1;
  return counts;
}

export function commandFacts(record, paths, runs) {
  if (!Object.keys(record.commandBudgets ?? {}).length) return {};
  const builds = runs.filter(r => r.name.endsWith('build')).map(r => ({ run: r.name, counts: commandCounts(path.join(r.dir, 'commands.jsonl')) }));
  let files = [];
  try { files = readdirSync(paths.checks).filter(f => f.endsWith('.record.json')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const checks = files.map(f => { const r = JSON.parse(readFileSync(path.join(paths.checks, f), 'utf8')); return { run: f, land: Boolean(r.land), counts: r.commandCounts ?? {} }; });
  const totals = Object.fromEntries(Object.keys(record.commandBudgets).map(name => {
    const sum = rows => rows.reduce((n, r) => n + (r.counts[name] ?? 0), 0);
    return [name, { total: sum(builds) + sum(checks), builds: sum(builds), checks: sum(checks) }];
  }));
  return { commands: { builds, checks, totals } };
}
