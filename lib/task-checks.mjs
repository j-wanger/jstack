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

// Known-bad file arguments must exist before a judge can reject their contents.
export function validateHarmInputs(done, harms, cwd) {
  for (const command of harms) {
    const prefix = done.find((d) => command.startsWith(`${d} `));
    const args = command.slice(prefix.length + 1).match(/(?:[^\s'"]|"[^"]*"|'[^']*')+/g) ?? [];
    for (let arg of args) {
      arg = arg.replace(/^--?[\w-]+=/, '').replace(/^(['"])(.*)\1$/, '$2');
      if (arg.startsWith('-') || !(/[\\/]|\.[a-z\d]+$/i.test(arg))) continue;
      try { if (!statSync(path.resolve(cwd, arg)).isFile()) throw new Error('not a file'); }
      catch { throw new Error(`missing or unreadable harm input file: ${arg}`); }
    }
  }
}

export const doneChecks = (record) => taskChecks(record).filter((x) => x.role === 'done').map((x) => x.command);
