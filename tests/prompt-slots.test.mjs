// Origin: S-1 (DESIGN.md section 3: a lint asserts every slot render() fills still exists in its template)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { SLOT } from '../lib/launch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const sources = ['lib', 'bin'].flatMap((d) => readdirSync(path.join(ROOT, d)).filter((f) => f.endsWith('.mjs')).map((f) => path.join(d, f)));

/** The property names of the object literal that starts at text[open] ('{'): top-level `KEY:` and shorthand `KEY`. */
function propertyNames(text, open, file) {
  const segments = [''], contexts = [];
  const keywords = new Set(['return', 'typeof', 'case', 'throw', 'else', 'do', 'in', 'of', 'new', 'delete', 'void', 'yield', 'await', 'instanceof']);
  let depth = 0, prev = '=', expression = true, pendingFunction = null;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (/\s/.test(c)) continue;
    // Keep the regex lexical goal across keywords, control heads and blocks.
    // Calls, parenthesised expressions, objects and ordinary values still divide.
    if (c === '/' && text[i + 1] !== '/' && text[i + 1] !== '*' && expression) {
      let end = i + 1, cls = false;
      for (; end < text.length; end++) {
        if (/[\r\n\u2028\u2029]/.test(text[end])) break;
        if (text[end] === '\\') { end++; continue; }
        if (text[end] === '[') cls = true;
        else if (text[end] === ']') cls = false;
        else if (text[end] === '/' && !cls) break;
      }
      if (end === text.length || text[end] !== '/') throw new Error(`${file}: cannot scan regex literal at ${i}`);
      i = end;
      while (/[a-z]/.test(text[i + 1] ?? '')) i++;
      prev = 'value'; expression = false;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      for (i += 2; i < text.length && text[i] !== '\n'; i++);
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      for (i += 2; i < text.length && !(text[i] === '*' && text[i + 1] === '/'); i++);
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      // Skip the string; a value's text is never a key.
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
      prev = 'value'; expression = false;
      continue;
    }
    if (/[\w$]/.test(c)) {
      const start = i;
      while (/[\w$]/.test(text[i + 1] ?? '')) i++;
      const word = text.slice(start, i + 1), member = prev === '.' || prev === '?.';
      if (word === 'function' && !member) pendingFunction = !['', 'statement', ';', 'export', 'default'].includes(prev) && !(prev === '{' && contexts.at(-1)?.block);
      expression = !member && keywords.has(word);
      prev = word === 'async' && (['', 'statement', ';', 'export', 'default'].includes(prev) || (prev === '{' && contexts.at(-1)?.block))
        ? 'statement' : word === 'await' && prev === 'for' ? 'for' : member ? 'value' : word;
      if (depth === 1) segments[segments.length - 1] += word;
      continue;
    }
    const pair = text.slice(i, i + 2);
    if (pair === '=>' || pair === '?.' || pair === '++' || pair === '--') {
      prev = pair; expression = pair === '=>';
      if (depth === 1) segments[segments.length - 1] += pair;
      i++; continue;
    }
    let next = c;
    if (c === '(') {
      contexts.push({ head: ['if', 'while', 'for', 'with', 'switch', 'catch'].includes(prev), fn: pendingFunction });
      pendingFunction = null; expression = true;
    } else if (c === ')') {
      const context = contexts.pop();
      next = context?.head ? 'statement' : context?.fn !== null && context?.fn !== undefined ? (context.fn ? 'function-expression' : 'function-statement') : ')';
      expression = !!context?.head;
    } else if (c === '{') {
      const block = ['', 'statement', ';', ')', '=>', 'else', 'do', 'try', 'catch', 'finally', 'function-expression', 'function-statement'].includes(prev)
        || (prev === '{' && contexts.at(-1)?.block)
        || (prev === ':' && (!contexts.length || contexts.at(-1)?.block));
      contexts.push({ block, value: prev === '=>' || prev === 'function-expression' });
      expression = true;
    } else if (c === '}') {
      const context = contexts.pop();
      expression = !!context?.block && !context.value;
      next = expression ? 'statement' : 'value';
    } else if (c === '[') {
      contexts.push({}); expression = true;
    } else if (c === ']') {
      contexts.pop(); expression = false;
    } else {
      expression = c !== '.';
    }
    prev = next;
    if ('{(['.includes(c)) { depth++; if (depth === 1) continue; }
    else if ('})]'.includes(c)) { depth--; if (depth === 0) break; }
    if (depth === 1 && c === ',') segments.push('');
    else if (depth === 1) segments[segments.length - 1] += c;
  }
  return segments.map((s) => (/^\s*([A-Za-z_$][\w$]*)\s*(?::|$)/.exec(s) ?? [])[1]).filter(Boolean);
}

test('every key a render() call fills has its {{KEY}} slot in the template', () => {
  const calls = sources.flatMap((rel) => {
    const text = readFileSync(path.join(ROOT, rel), 'utf8');
    return [...text.matchAll(/render\(\s*promptText\(\s*'([^']+)'\s*\)\s*,\s*\{/g)].map((m) => ({ rel, name: m[1], keys: propertyNames(text, m.index + m[0].length - 1, rel) }));
  });
  assert.ok(calls.length >= 2, `found the builder and reviewer render() calls: ${JSON.stringify(calls)}`);
  const missing = calls.flatMap(({ rel, name, keys }) => {
    const template = readFileSync(path.join(ROOT, 'prompts', name), 'utf8');
    const slots = new Set([...template.matchAll(SLOT)].map((m) => m[1]));
    return keys.filter((k) => !slots.has(k)).map((k) => `prompts/${name} has no {{${k}}} (filled in ${rel})`);
  });
  assert.deepEqual(missing, []);
});
