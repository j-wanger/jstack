import { readFileSync, realpathSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { playbookConfig } from './playbooks.mjs';

// Roles belong to entries, not command strings. Without explicit --done, only position zero
// is a done check, including in old records; a repeated command can still be a suite entry.
export const taskChecks = (record) => record.checks.map((command, index) => ({
  command,
  role: ((record.landChecks ?? []).includes(command) || (record.doneChecks ? record.doneChecks.includes(command) : index === 0)) ? 'done' : 'suite',
}));

// Quote removal for literal command words only. Never expand or execute shell text.
function literalWords(command) {
  const words = [];
  let word = '', quote = '', started = false, output = false;
  const finish = () => {
    if (!started) return;
    if (!output) words.push(word);
    word = '';
    started = output = false;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (!quote && /[ \t\n;&|()<>]/.test(ch)) {
      finish();
      // Read redirects name inputs. Write redirects name outputs, even if
      // the file appears on disk between the gate and the next check.
      if (ch === '>') {
        output = true;
        if (/[>|&]/.test(command[i + 1] ?? '')) i++;
      } else if (ch === '<' && command[i + 1] === '>') {
        i++; // A read/write descriptor is also an input.
      }
      continue;
    }
    if (!quote && !started && ch === '#') {
      const newline = command.indexOf('\n', i);
      if (newline === -1) break;
      i = newline;
      continue;
    }
    if (ch === quote) { quote = ''; continue; }
    if (!quote && (ch === "'" || ch === '"')) { started = true; quote = ch; continue; }
    if (ch === '\\' && quote !== "'" && i + 1 < command.length) {
      const next = command[i + 1];
      if (next === '\n') { i++; continue; }
      if (!quote || '"\\$`'.includes(next)) { started = true; word += next; i++; continue; }
    }
    started = true;
    word += ch;
  }
  if (!quote) finish();
  return words;
}

// Discovery and re-pin checks must agree even when a named file is absent.
// Keep literal paths in simple sh -c wrappers. Indirect inputs require --pin.
export function checkFileOperands(command) {
  const words = literalWords(command);
  return words.flatMap((word, i) => {
    const flags = words[i - 1] === '--' ? i - 2 : i - 1;
    const shell = flags > 0 && /(?:^|\/)(?:sh|bash|dash|ksh|zsh)$/.test(words[flags - 1]);
    return shell && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(words[flags]) ? literalWords(word) : [word];
  })
    .map(word => word.replace(/^--?[\w-]+=/, '').replace(/::.*$/s, ''))
    .filter(file => path.isAbsolute(file));
}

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
  if (playbook && playbook !== 'none' && playbookConfig(playbook).harm === 'required' && !harms.length && !noHarm?.trim()) throw new Error('start needs --harm "<cmd>" or --no-harm "<why>"');
}

// Documented syntax: <done command> <bad output>. Only the first non-option
// operand is an input; later arguments belong entirely to the judge.
export function harmInputOperands(done, harms, cwd) {
  const inputs = [];
  for (const command of harms) {
    const prefix = done.filter((d) => command.startsWith(`${d} `)).sort((a, b) => b.length - a.length)[0];
    if (!prefix) throw new Error('harm case must begin with a declared done-check command');
    const args = command.slice(prefix.length + 1).match(/(?:[^\s'"]|"[^"]*"|'[^']*')+/g) ?? [];
    const argument = args.map((arg) => arg.replace(/(['"])(.*?)\1/g, '$2')).find((arg) => !arg.startsWith('-'));
    if (argument === undefined || /^[a-z][a-z\d+.-]*:\/\//i.test(argument)) continue;
    inputs.push({ command, argument, path: path.resolve(cwd, argument) });
  }
  return inputs;
}

// Only the explicit top-level marker opts an input into manifest semantics.
export function manifestFiles(input) {
  let doc;
  try { doc = JSON.parse(readFileSync(input.path, 'utf8')); } catch { return null; }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Object.hasOwn(doc, 'files')) return null;
  const fail = (entry) => { throw new Error(`invalid manifest ${input.path} entry ${JSON.stringify(entry)}`); };
  if (!doc.files || typeof doc.files !== 'object') fail(doc.files);
  return Object.values(doc.files).map((entry) => {
    if (typeof entry !== 'string' || !entry.trim()) fail(entry);
    const file = path.resolve(path.dirname(input.path), entry);
    try {
      if (!statSync(file).isFile() || realpathSync(file) === realpathSync(input.path)) fail(entry);
    } catch { fail(entry); }
    return { argument: entry, path: file };
  });
}

export function validateHarmInputs(done, harms, cwd) {
  const inputs = harmInputOperands(done, harms, cwd);
  for (const input of inputs) {
    try { if (!statSync(input.path).isFile()) throw new Error('not a file'); }
    catch { throw new Error(`missing or unreadable harm input file: ${input.argument}`); }
    manifestFiles(input);
  }
  return inputs;
}

export const doneChecks = (record) => taskChecks(record).filter((x) => x.role === 'done').map((x) => x.command);
