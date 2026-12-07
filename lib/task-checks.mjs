import { statSync } from 'node:fs';
import * as path from 'node:path';

// Roles belong to entries, not command strings. Without explicit --done, only position zero
// is a done check, including in old records; a repeated command can still be a suite entry.
export const taskChecks = (record) => record.checks.map((command, index) => ({
  command,
  role: (record.doneChecks ? record.doneChecks.includes(command) : index === 0) ? 'done' : 'suite',
}));
// Only arguments may follow the trusted judge, never more shell program text.
function plainArguments(text) {
  if (/[;&|`$<>\r\n*?\[\]\\]/.test(text)) return false;
  let quote = null;
  for (const c of text) {
    if (quote) { if (c === quote) quote = null; }
    else if (c === "'" || c === '"') quote = c;
    else if (/[(){}~#]/.test(c)) return false;
  }
  return !quote && Boolean(text.trim());
}

// Literal prefix is intentional: no shell normalisation may turn a different judge into a match.
export function validateHarms(done, harms, noHarm, playbook) {
  if (harms.length && noHarm !== undefined) throw new Error('use --harm or --no-harm, not both');
  if (noHarm !== undefined && !noHarm.trim()) throw new Error('--no-harm needs a reason');
  for (const command of harms) {
    if (!done.some((d) => d.trim() && command.startsWith(`${d} `) && plainArguments(command.slice(d.length + 1)))) {
      throw new Error('harm case must begin with a declared done-check command followed by plain arguments (no shell operator or expansion)');
    }
  }
  if (['feature', 'bug-fix'].includes(playbook) && !harms.length && !noHarm?.trim()) throw new Error('start needs --harm "<cmd>" or --no-harm "<why>"');
}

// Discover existing file operands, never infer a file declaration from punctuation.
// Missing reads are diagnosed by the judge trial (at start and on every later run).
export function validateHarmInputs(done, harms, cwd) {
  const inputs = [];
  for (const command of harms) {
    const prefix = done.find((d) => command.startsWith(`${d} `));
    if (!prefix) throw new Error('harm case must begin with a declared done-check command');
    const offset = prefix.length + 1;
    for (const m of command.slice(offset).matchAll(/(?:[^\s'"]|"[^"]*"|'[^']*')+/g)) {
      const option = /^(--?[\w-]+=)/.exec(m[0])?.[0] ?? '';
      const arg = m[0].slice(option.length).replace(/^(['"])(.*)\1$/, '$2');
      if (!option && arg.startsWith('-')) continue;
      const file = path.resolve(cwd, arg);
      try {
        if (statSync(file).isFile()) inputs.push({ command, start: offset + m.index + option.length, end: offset + m.index + m[0].length, path: file });
      } catch { /* Not a file operand: the judge, not an extension heuristic, interprets it. */ }
    }
  }
  return inputs;
}

export const doneChecks = (record) => taskChecks(record).filter((x) => x.role === 'done').map((x) => x.command);
