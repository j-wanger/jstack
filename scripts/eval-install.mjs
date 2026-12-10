#!/usr/bin/env node
// Eval install for the ablation (DESIGN.md section 4): every tracked file except tests/ and docs/,
// with every comment character in lib/*.mjs and bin/*.mjs replaced by a space (comments are a text
// channel). Positions are kept, so a crash in an eval install points at the same line and column.
// usage: node scripts/eval-install.mjs <dest>   (dest must not exist or be empty)
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KEYWORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

/** Source with every comment character replaced by a space (line ends kept); strings, templates and regex literals untouched. */
function blankComments(src) {
  const out = src.split('');
  let i = 0;
  if (src.startsWith('#!')) i = src.indexOf('\n') < 0 ? src.length : src.indexOf('\n');
  const lineEnd = (c) => /[\r\n\u2028\u2029]/.test(c);
  const blank = (s, e) => { for (let k = s; k < e; k++) if (!lineEnd(out[k])) out[k] = ' '; };
  const skipString = (q) => { for (i++; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++; i++; };
  const skipTemplate = () => {
    for (i++; i < src.length && src[i] !== '`'; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '$' && src[i + 1] === '{') { i += 2; code(true); i--; }
    }
    i++;
  };
  const skipRegex = () => {
    let cls = false;
    for (i++; i < src.length; i++) {
      if (src[i] === '\\') { i++; continue; }
      if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false; else if (src[i] === '/' && !cls) break;
    }
    for (i++; /[a-z]/.test(src[i] ?? ''); i++);
  };
  function code(inBrace) {
    // Lexical goals, not just the previous character: a control head and a
    // statement block may be followed by a regex, unlike a call or an object.
    const contexts = [];
    let prev = inBrace ? '=' : '', expression = true, pendingFunction = null;
    while (i < src.length) {
      const c = src[i];
      if (/\s/.test(c)) { i++; continue; }
      if (c === '/' && src[i + 1] === '/') { const s = i; while (i < src.length && !lineEnd(src[i])) i++; blank(s, i); continue; }
      if (c === '/' && src[i + 1] === '*') { const s = i; i += 2; while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; blank(s, i); continue; }
      if (c === "'" || c === '"') { skipString(c); prev = 'value'; expression = false; continue; }
      if (c === '`') { skipTemplate(); prev = 'value'; expression = false; continue; }
      if (c === '/' && expression) { skipRegex(); prev = 'value'; expression = false; continue; }
      if (/[\w$]/.test(c)) {
        const s = i;
        while (i < src.length && /[\w$]/.test(src[i])) i++;
        const word = src.slice(s, i), member = prev === '.' || prev === '?.';
        if (word === 'function' && !member) pendingFunction = !['', 'statement', ';', 'export', 'default'].includes(prev) && !(prev === '{' && contexts.at(-1)?.block);
        expression = !member && KEYWORDS.has(word);
        prev = word === 'async' && (['', 'statement', ';', 'export', 'default'].includes(prev) || (prev === '{' && contexts.at(-1)?.block))
          ? 'statement' : word === 'await' && prev === 'for' ? 'for' : member ? 'value' : word;
        continue;
      }
      const pair = src.slice(i, i + 2);
      if (pair === '=>' || pair === '?.' || pair === '++' || pair === '--') {
        prev = pair; expression = pair === '=>'; i += 2; continue;
      }
      if (c === '(') {
        contexts.push({ token: c, head: ['if', 'while', 'for', 'with', 'switch', 'catch'].includes(prev), fn: pendingFunction });
        pendingFunction = null; expression = true;
      } else if (c === ')') {
        const context = contexts.pop();
        prev = context?.head ? 'statement' : context?.fn !== null && context?.fn !== undefined ? (context.fn ? 'function-expression' : 'function-statement') : ')';
        expression = !!context?.head; i++; continue;
      } else if (c === '{') {
        const block = ['', 'statement', ';', ')', '=>', 'else', 'do', 'try', 'catch', 'finally', 'function-expression', 'function-statement'].includes(prev)
          || (prev === '{' && contexts.at(-1)?.block)
          || (prev === ':' && (!contexts.length || contexts.at(-1)?.block));
        contexts.push({ token: c, block, value: prev === '=>' || prev === 'function-expression' });
        expression = true;
      } else if (c === '}') {
        if (inBrace && !contexts.length) { i++; return; }
        const context = contexts.pop();
        expression = !!context?.block && !context.value;
        prev = expression ? 'statement' : 'value'; i++; continue;
      } else if (c === '[') {
        contexts.push({ token: c }); expression = true;
      } else if (c === ']') {
        contexts.pop(); expression = false;
      } else {
        expression = c !== '.';
      }
      prev = c; i++;
    }
  }
  code(false);
  return out.join('');
}

function main(dest) {
  if (!dest) throw new Error('usage: node scripts/eval-install.mjs <dest>');
  if (existsSync(dest) && readdirSync(dest).length) throw new Error(`eval-install: ${dest} is not empty; give a new directory`);
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter((f) => f && !/^(tests|docs)\//.test(f));
  for (const rel of files) {
    const from = path.join(ROOT, rel);
    const to = path.join(dest, rel);
    mkdirSync(path.dirname(to), { recursive: true });
    const text = readFileSync(from);
    writeFileSync(to, /^(lib|bin)\/[^/]+\.mjs$/.test(rel) ? blankComments(text.toString('utf8')) : text);
    chmodSync(to, statSync(from).mode & 0o7777);
  }
  process.stdout.write(`eval-install: ${files.length} files -> ${dest}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try { main(process.argv[2] && path.resolve(process.argv[2])); }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exit(1); }
}
