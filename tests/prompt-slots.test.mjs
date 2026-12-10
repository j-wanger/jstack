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
function propertyNames(text, open) {
  const segments = [''];
  let depth = 0, prev = '';
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    // A slash after an operator or opener starts a regex literal: skip it, so a // inside it is not a comment.
    if (c === '/' && text[i + 1] !== '/' && text[i + 1] !== '*' && /[(,=:[!&|?{};]/.test(prev)) {
      for (let cls = false, j = i + 1; j < text.length; j++) {
        if (text[j] === '\\') { j++; continue; }
        if (text[j] === '[') cls = true; else if (text[j] === ']') cls = false; else if (text[j] === '/' && !cls) { i = j; break; }
      }
      prev = ')';
      continue;
    }
    if (!/\s/.test(c)) prev = c;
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
      continue;
    }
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
    return [...text.matchAll(/render\(\s*promptText\(\s*'([^']+)'\s*\)\s*,\s*\{/g)].map((m) => ({ rel, name: m[1], keys: propertyNames(text, m.index + m[0].length - 1) }));
  });
  assert.ok(calls.length >= 2, `found the builder and reviewer render() calls: ${JSON.stringify(calls)}`);
  const missing = calls.flatMap(({ rel, name, keys }) => {
    const template = readFileSync(path.join(ROOT, 'prompts', name), 'utf8');
    const slots = new Set([...template.matchAll(SLOT)].map((m) => m[1]));
    return keys.filter((k) => !slots.has(k)).map((k) => `prompts/${name} has no {{${k}}} (filled in ${rel})`);
  });
  assert.deepEqual(missing, []);
});
