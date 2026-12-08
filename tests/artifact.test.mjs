// Origin: F-1
// F-1 done check: `jstack artifact emit|decode`, the checked, sent-twice transport for pulling a file
// (a render, a capture) out of a test runner's stdout log. Format: docs/artifact-transport.md (spec v1,
// fixed in the brief). decode recovers each chunk from any intact copy, verifies the whole SHA-256,
// writes atomically, and on failure exits 2 naming what is missing and keeps a copy of the log.
// Run from the checkout root: node --test <this file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

const BIN = path.join(process.cwd(), 'bin', 'jstack.mjs');
const DOC = path.join(process.cwd(), 'docs', 'artifact-transport.md');
const T = { timeout: 120000 };
const tmp = () => realpathSync(mkdtempSync(path.join(tmpdir(), 'f1-artifact-')));
const jstack = (...a) => {
  const r = spawnSync(process.execPath, [BIN, ...a], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: 100000 });
  return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
};

// ---------- spec v1, written here independently of jstack's code ----------
const PREFIX = 'jstack-artifact/1';
const CHUNK = 225; // bytes per chunk -> 300 base64 characters
const sha = (b) => createHash('sha256').update(b).digest('hex');
const check = (body) => sha(body).slice(0, 16);
function specLines(buf, tag) {
  const n = Math.ceil(buf.length / CHUNK);
  const head = `${PREFIX} ${tag} head ${n} ${buf.length} ${sha(buf)}`;
  const once = [`${head} ${check(head)}`];
  for (let k = 0; k < n; k++) {
    const body = `${PREFIX} ${tag} ${k} ${buf.subarray(k * CHUNK, (k + 1) * CHUNK).toString('base64')}`;
    once.push(`${body} ${check(body)}`);
  }
  return [...once, ...once];
}
// Reference decoder (used only by the negative control, to show every scenario below is fair).
function refDecode(text, tag) {
  const marker = `${PREFIX} ${tag} `;
  const heads = new Set(); const parts = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const starts = [];
    for (let i = line.indexOf(`${PREFIX} `); i >= 0; i = line.indexOf(`${PREFIX} `, i + 1)) starts.push(i);
    for (const [j, s] of starts.entries()) {
      const cand = line.slice(s, starts[j + 1] ?? line.length).trimEnd();
      if (!cand.startsWith(marker)) continue;
      const cut = cand.lastIndexOf(' ');
      if (check(cand.slice(0, cut)) !== cand.slice(cut + 1)) continue;
      const f = cand.slice(marker.length, cut).split(' ');
      if (f[0] === 'head' && f.length === 4) heads.add(f.slice(1).join(' '));
      else if (f.length === 2 && /^(0|[1-9]\d*)$/.test(f[0])) parts.set(Number(f[0]), f[1]);
    }
  }
  if (heads.size !== 1) return { error: `headers ${heads.size}` };
  const [n, size, digest] = [...heads][0].split(' ');
  const missing = [...Array(Number(n)).keys()].filter((k) => !parts.has(k));
  if (missing.length) return { missing };
  const buf = Buffer.concat([...Array(Number(n)).keys()].map((k) => Buffer.from(parts.get(k), 'base64')));
  if (buf.length !== Number(size) || sha(buf) !== digest) return { error: 'sha' };
  return { buf };
}

// ---------- damage a test runner does to stdout ----------
const FOREIGN = '2026-12-07 02:41:07.311 xctest[4411:91234] XPC connection interrupted';
const splice = (line, at = 0.4) => `${line.slice(0, Math.floor(line.length * at))}${FOREIGN}\n${line.slice(Math.floor(line.length * at))}`;
const truncate = (line) => line.slice(0, Math.floor(line.length / 2));
const prefix = (line) => `[stdout] 2026-12-07T02:41:07Z Runner[77] ${line}`;
let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
// lines = specLines output: copy 1 is [0, n], copy 2 is [n + 1, 2n + 1]; header at 0 and n + 1.
const idx = (n) => ({ head1: 0, head2: n + 1, c1: (k) => 1 + k, c2: (k) => n + 2 + k });
const NOISE = ['Test Suite \'RenderJudge\' started at 2026-12-07 02:41:05.002', 'Test Case \'-[Judge testRender]\' started.', ''];
const asLog = (lines) => `${NOISE.join('\n')}\n${lines.join('\n')}\nTest Case '-[Judge testRender]' passed (2.113 seconds).\n`;

const scenarios = (buf, tag) => {
  const base = specLines(buf, tag);
  const n = (base.length - 2) / 2;
  const at = idx(n);
  const spliced = [...base];
  for (let k = 0; k < n; k += 3) spliced[at.c1(k)] = splice(spliced[at.c1(k)]);
  for (let k = 1; k < n; k += 3) spliced[at.c2(k)] = splice(spliced[at.c2(k)], 0.9);
  spliced[at.head1] = splice(spliced[at.head1], 0.5);
  const truncated = [...base];
  for (let k = 0; k < n; k += 2) truncated[at.c1(k)] = truncate(truncated[at.c1(k)]);
  for (let k = 1; k < n; k += 2) truncated[at.c2(k)] = truncate(truncated[at.c2(k)]);
  truncated[at.head2] = truncate(truncated[at.head2]);
  // Second pass first, each pass shuffled, some lines duplicated, every line behind a runner prefix,
  // and a foreign line between every few of ours.
  const copy1 = base.slice(0, n + 1), copy2 = base.slice(n + 1);
  const mixed = [];
  for (const [i, line] of [...shuffle(copy2), ...shuffle(copy1)].entries()) {
    mixed.push(prefix(line));
    if (i % 5 === 0) mixed.push(prefix(line));
    if (i % 4 === 0) mixed.push(FOREIGN);
  }
  return { base, n, at, spliced, truncated, mixed };
};
// Chunks 5 and 23 damaged in both copies; everything else intact.
function bothDamaged(buf, tag) {
  const { base, at } = scenarios(buf, tag);
  const lines = [...base];
  lines[at.c1(5)] = splice(lines[at.c1(5)]); lines[at.c2(5)] = truncate(lines[at.c2(5)]);
  lines[at.c1(23)] = truncate(lines[at.c1(23)]); lines[at.c2(23)] = splice(lines[at.c2(23)], 0.95);
  return lines;
}
const FILE_41 = () => { const b = randomBytes(CHUNK * 40 + 17); b[0] = 0; b[1] = 255; b[2] = 10; b[3] = 13; return b; }; // 41 chunks
const decodeOk = (dir, lines, tag, label) => {
  const log = path.join(dir, `${label}.log`); writeFileSync(log, asLog(lines));
  const out = path.join(dir, `${label}.bin`);
  const r = jstack('artifact', 'decode', log, '--tag', tag, '--out', out);
  assert.equal(r.code, 0, `${label}: decode succeeds:\n${r.all}`);
  return readFileSync(out);
};
// A failed decode: exit 2, no output, no temp file beside it, and a kept copy of the log it read.
function decodeFails(dir, lines, tag, label) {
  const log = path.join(dir, `${label}.log`); writeFileSync(log, typeof lines === 'string' ? lines : asLog(lines));
  const outDir = path.join(dir, `${label}-out`); spawnSync('mkdir', ['-p', outDir]);
  const out = path.join(outDir, 'render.png');
  const r = jstack('artifact', 'decode', log, '--tag', tag, '--out', out);
  assert.equal(r.code, 2, `${label}: a transport failure exits 2 (got ${r.code}):\n${r.all}`);
  assert.equal(existsSync(out), false, `${label}: no output file is written on failure`);
  const left = readdirSync(outDir);
  const kept = left.filter((n) => n.startsWith('render.png') && n.endsWith('.failed.log'));
  assert.deepEqual(left.filter((n) => !kept.includes(n)), [], `${label}: nothing else is left beside --out (no partial or temp file): ${left}`);
  assert.equal(kept.length, 1, `${label}: one kept copy of the failing log beside --out: ${left}`);
  assert.equal(readFileSync(path.join(outDir, kept[0]), 'utf8'), readFileSync(log, 'utf8'), `${label}: the kept copy is the log decode read`);
  assert.ok(r.all.includes(path.join(outDir, kept[0])), `${label}: the error names the kept log ${kept[0]}:\n${r.all}`);
  assert.ok(r.all.includes(tag), `${label}: the error names the tag:\n${r.all}`);
  return { r, out, outDir, log };
}

// ---------- tests ----------

test('a1. emit prints exactly the spec v1 lines; each line is ASCII and under 512 bytes; binary and empty files round-trip', T, () => {
  const dir = tmp();
  const tag = 'T'.repeat(30) + '.render-01'; // 40 characters, the longest tag
  const all = Buffer.concat([Buffer.from([...Array(256).keys()]), randomBytes(300000)]);
  for (const [name, buf] of [['binary', all], ['empty', Buffer.alloc(0)], ['one', Buffer.from([0])]]) {
    const file = path.join(dir, `${name}.bin`); writeFileSync(file, buf);
    const e = jstack('artifact', 'emit', file, '--tag', tag);
    assert.equal(e.code, 0, `${name}: emit succeeds:\n${e.err}`);
    assert.equal(e.out, `${specLines(buf, tag).join('\n')}\n`, `${name}: emit output is exactly spec v1 (header + chunks, sent twice)`);
    for (const line of e.out.split('\n')) {
      assert.ok(Buffer.byteLength(`${line}\n`) < 512, `${name}: line under 512 bytes (${Buffer.byteLength(line)})`);
      assert.match(line, /^[\x20-\x7e]*$/, `${name}: printable ASCII only`);
    }
    assert.ok(decodeOk(dir, e.out.trimEnd().split('\n'), tag, `rt-${name}`).equals(buf), `${name}: decode returns the exact bytes`);
  }
  const bad = jstack('artifact', 'emit', path.join(dir, 'one.bin'), '--tag', 'bad tag!');
  assert.notEqual(bad.code, 0, `an invalid tag is refused:\n${bad.all}`);
});

test('a2. decode accepts lines from another emitter written from the spec, with other tags interleaved', T, () => {
  const dir = tmp();
  const a = FILE_41(), b = randomBytes(5000);
  const la = specLines(a, 'TILE0EDIT'), lb = specLines(b, 'TILE0ORIG');
  const lines = la.flatMap((l, i) => [l, lb[i]].filter(Boolean)).concat(lb.slice(la.length));
  assert.ok(decodeOk(dir, lines, 'TILE0EDIT', 'two-a').equals(a), 'the first artifact');
  assert.ok(decodeOk(dir, lines, 'TILE0ORIG', 'two-b').equals(b), 'the second artifact');
});

test('a3. foreign text spliced into lines (one copy of each chunk survives): decode recovers the file', T, () => {
  const dir = tmp(); const buf = FILE_41();
  assert.ok(decodeOk(dir, scenarios(buf, 'FIXTURE').spliced, 'FIXTURE', 'spliced').equals(buf));
});

test('a4. truncated lines (a different copy lost per chunk, one header lost): decode recovers the file', T, () => {
  const dir = tmp(); const buf = FILE_41();
  assert.ok(decodeOk(dir, scenarios(buf, 'FIXTURE').truncated, 'FIXTURE', 'truncated').equals(buf));
});

test('a5. passes reordered, lines shuffled and duplicated, a runner prefix before every line: decode recovers the file', T, () => {
  const dir = tmp(); const buf = FILE_41();
  assert.ok(decodeOk(dir, scenarios(buf, 'FIXTURE').mixed, 'FIXTURE', 'mixed').equals(buf));
});

test('a6. both copies of chunks 5 and 23 damaged: exit 2 naming 5 and 23, no output, log kept; a second failure keeps a second copy', T, () => {
  const dir = tmp(); const buf = FILE_41();
  const { r, out, outDir, log } = decodeFails(dir, bothDamaged(buf, 'FIXTURE'), 'FIXTURE', 'both');
  const line = r.all.split('\n').find((l) => /missing/i.test(l)) ?? '';
  assert.match(line, /\b5\b/, `the missing-chunk line names chunk 5:\n${r.all}`);
  assert.match(line, /\b23\b/, `the missing-chunk line names chunk 23:\n${r.all}`);
  // Only the missing ones: not a list of every chunk, not a collapsed range "5-23" (paths ignored).
  const words = line.split(/\s+/).filter((w) => !w.includes('/')).join(' ');
  assert.doesNotMatch(words, /\b(4|6|22|24)\b/, `the missing-chunk line names only chunks 5 and 23:\n${r.all}`);
  assert.doesNotMatch(words, /5\s*(-|–|\.\.|to)\s*23/, `5 and 23 are not a range:\n${r.all}`);
  // Run again into the same --out: the first kept log is not overwritten.
  const again = jstack('artifact', 'decode', log, '--tag', 'FIXTURE', '--out', out);
  assert.equal(again.code, 2, again.all);
  assert.equal(readdirSync(outDir).filter((n) => n.endsWith('.failed.log')).length, 2, `each failure keeps its own copy: ${readdirSync(outDir)}`);
});

test('a7. other transport failures exit 2 with the reason: header lost in both copies, tag absent, two different artifacts under one tag, whole-file SHA-256 mismatch', T, () => {
  const dir = tmp(); const buf = FILE_41();
  const { base, at } = scenarios(buf, 'FIXTURE');
  const noHead = [...base]; noHead[at.head1] = truncate(noHead[at.head1]); noHead[at.head2] = splice(noHead[at.head2]);
  assert.match(decodeFails(dir, noHead, 'FIXTURE', 'nohead').r.all, /header/i);
  assert.match(decodeFails(dir, base, 'NOTHERE', 'absent').r.all, /NOTHERE/);
  const other = Buffer.from(buf); other[100] ^= 1;
  assert.match(decodeFails(dir, [...base, ...specLines(other, 'FIXTURE')], 'FIXTURE', 'twice').r.all, /more than once|different/i);
  // Every line carries a valid check, but the header's digest is not the file's.
  const body = `${PREFIX} FIXTURE head ${(base.length - 2) / 2} ${buf.length} ${sha(Buffer.from('not the file'))}`;
  const forged = base.map((l, i) => (i === at.head1 || i === at.head2 ? `${body} ${check(body)}` : l));
  assert.match(decodeFails(dir, forged, 'FIXTURE', 'sha').r.all, /SHA-?256/i);
});

// Regression origin: F-1 review 002, same-path decode destroyed its source log.
test('decode refuses output aliases of its source log without changing the log', T, () => {
  const dir = tmp();
  const log = path.join(dir, 'runner.log');
  const original = Buffer.from(asLog(specLines(Buffer.from('render bytes'), 'SAME')));
  writeFileSync(log, original);
  const symlink = path.join(dir, 'symlink.log');
  const hardlink = path.join(dir, 'hardlink.log');
  symlinkSync(log, symlink);
  linkSync(log, hardlink);
  const before = readdirSync(dir).sort();
  for (const output of [log, `${dir}/./runner.log`, symlink, hardlink]) {
    const r = jstack('artifact', 'decode', log, '--tag', 'SAME', '--out', output);
    assert.equal(r.code, 1, `source log alias must be a usage error: ${r.all}`);
    assert.ok(r.all.includes(log), `error names source: ${r.all}`);
    assert.ok(r.all.includes(output), `error names output: ${r.all}`);
    assert.deepEqual(readFileSync(log), original, 'source log is byte-identical');
    assert.deepEqual(readFileSync(output), original, 'alias is byte-identical');
    assert.deepEqual(readdirSync(dir).sort(), before, 'no output, temp or failed-log copy written');
  }
});

test('a8. docs/artifact-transport.md carries the spec and emitters; its Python emitter produces exactly the spec lines', T, (t) => {
  const doc = readFileSync(DOC, 'utf8');
  for (const needle of [PREFIX, '512', '225']) assert.ok(doc.includes(needle), `the spec names ${needle}`);
  for (const lang of ['python', 'swift', 'kotlin']) assert.match(doc, new RegExp('```' + lang + '\\n[\\s\\S]+?```'), `a ${lang} reference emitter`);
  if (spawnSync('python3', ['--version']).status !== 0) return t.skip('python3 not installed');
  const dir = tmp();
  const script = path.join(dir, 'emit.py'); writeFileSync(script, /```python\n([\s\S]+?)```/.exec(doc)[1]);
  const buf = FILE_41(); const file = path.join(dir, 'in.bin'); writeFileSync(file, buf);
  const p = spawnSync('python3', ['-I', script, file, 'PYEMIT'], { encoding: 'utf8', cwd: dir });
  assert.equal(p.status, 0, p.stderr);
  assert.equal(p.stdout, `${specLines(buf, 'PYEMIT').join('\n')}\n`, 'python3 emit.py <file> <tag> prints exactly the spec lines');
});

test('c0. negative control (passes at base): every scenario above is recoverable by the spec alone, and the both-damaged one is not', T, () => {
  const buf = FILE_41();
  const s = scenarios(buf, 'FIXTURE');
  for (const k of ['base', 'spliced', 'truncated', 'mixed']) {
    const r = refDecode(asLog(s[k]), 'FIXTURE');
    assert.ok(r.buf?.equals(buf), `${k}: ${JSON.stringify(r.error ?? r.missing)}`);
  }
  assert.deepEqual(refDecode(asLog(bothDamaged(buf, 'FIXTURE')), 'FIXTURE').missing, [5, 23]);
  for (const line of specLines(Buffer.alloc(9017, 255), 'T'.repeat(40))) assert.ok(Buffer.byteLength(`${line}\n`) < 512);
});
