// Origin: S-3b
// Done check for jstack S-3b, "Fix the contradictions that made work" (slim-specs/DESIGN.md section 3).
// 1. jstack-repro/ is not work: an untracked top-level jstack-repro/ does not make the task worktree
//    uncommitted and does not block checks, check reuse, the base merge or landing; the commit nudge is gone
//    (real dirt stops drive with no build). Tracked or staged changes under jstack-repro/ still count.
// 2. Cancel ends the drive: no Lead, no build, no review after it. A re-drive continues.
// 3. Every build counts against one cap (default 8 builds / 4 reviews). A build infrastructure failure
//    (upstream/model error in this run's evidence, exit 75, no-progress) ends the drive with a one-line cause
//    and no Lead; a re-drive re-runs that build (charged). Non-infrastructure build failures keep the Lead.
// 4. The two-failed-reviews stop stays, per drive; a re-drive or a hand-run `jstack review` runs one fresh
//    review at the same tip without a new commit. Images the next reviewer (and the Lead) are pointed at are
//    bounded by code: at most 1 MiB each and 8 MiB in all; oversized 8-bit RGB/RGBA PNGs are listed as
//    downscaled copies that keep their content; every other kept image candidate is named as omitted.
// 5. A passing check recorded after a build that failed without a commit or worktree change opens review.
// 6. (controls only) Replacement of a never-built row task stays, with its safety checks.
// Run from a jstack checkout root:  node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repo, fake pi, fake claude). A wrapper around fake pi adds the
// modes this file needs (it delegates every other mode, and the base of each custom mode, to fake pi).
// Concurrency: every fixture runs inside one of LANES lanes (a semaphore across the whole file), so at most
// LANES fixtures run at once whatever node:test schedules; each jstack call runs in its own process group.
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

const ROOT = process.cwd();
const { fixture, NANA, FAKE } = await import(pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href);
// Per-test timeout: generous, because a test may wait for a lane. Each jstack call has its own 150 s limit.
const T = { timeout: 900000 };
const LANES = 8;
const MiB = 1024 * 1024;
const PER_IMAGE = MiB;
const TOTAL_IMAGES = 8 * MiB;
const KEPT_IMAGE_LIMIT = 16 * MiB;

// ---- lanes, fixtures and teardown -------------------------------------------------------------
let busy = 0; const waiting = [];
async function lane(fn) {
  if (busy >= LANES) await new Promise((r) => waiting.push(r)); else busy++;
  try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else busy--; }
}
const each = (list, fn) => Promise.all(list.map((x) => lane(() => fn(x))));

const made = [];
const fixtures = [];
const tmp = (prefix) => { const d = realpathSync(mkdtempSync(path.join(tmpdir(), prefix))); made.push(d); return d; };
const argsOf = (pid) => spawnSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// Kill every process a fixture's records name (supervisors, builder/reviewer children, their recorded
// process groups, fake pi's grandchildren). A pid is killed only while its command line still belongs to
// this fixture (it names the fixture root, or is fake pi's `sleep` grandchild), so a reused pid is spared.
function teardown(f, { cancel = true } = {}) {
  if (cancel && existsSync(path.join(f.taskDir, 'run.lock'))) spawnSync(process.execPath, [NANA, 'cancel', 't1'], { env: f.env, timeout: 20000, stdio: 'ignore' });
  const pids = new Set(), groups = new Set();
  const runsDir = path.join(f.taskDir, 'runs');
  for (const n of existsSync(runsDir) ? readdirSync(runsDir) : []) {
    try {
      const r = JSON.parse(readFileSync(path.join(runsDir, n, 'run.json'), 'utf8'));
      for (const p of [r.supervisorPid, r.childPid]) if (p) pids.add(p);
      for (const g of [r.childPgid, ...(r.groups ?? []).map((x) => x.pgid)]) if (g) groups.add(g);
    } catch {}
  }
  for (const file of ['grandchild.pid', 'child.pid']) { try { pids.add(Number(readFileSync(path.join(f.state, file), 'utf8'))); } catch {} }
  const ours = (pid) => { const a = argsOf(pid); return a.includes(f.root) || /^sleep 100[01]$/.test(a); };
  for (const g of groups) if (ours(g)) { try { process.kill(-g, 'SIGKILL'); } catch {} }
  for (const p of pids) if (ours(p)) { try { process.kill(-p, 'SIGKILL'); } catch {} try { process.kill(p, 'SIGKILL'); } catch {} }
  return [...pids];
}
const live = new Set();
// One hook, in order: stop the CLI calls still running, then every fixture's runs, then remove directories.
after(() => {
  for (const pid of live) { try { process.kill(-pid, 'SIGKILL'); } catch {} }
  for (const f of fixtures) { try { teardown(f); } catch {} }
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

// ---- fake pi wrapper ----------------------------------------------------------------------------
// Custom mode -> fake-pi base mode; the wrapper consumes fake pi's counter by handing it a mode list
// whose entry n is the base mode, then adds its own effect.
const PI = path.join(tmp('s3b-pi-'), 'pi.mjs');
writeFileSync(PI, `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
const FAKE = ${JSON.stringify(FAKE)};
const state = process.env.FAKE_PI_STATE;
const counter = path.join(state, 'counter');
const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
const modes = (process.env.FAKE_PI_MODES || '').split(',');
const mode = modes[n] ?? modes.at(-1);
const CUSTOM = {
  'build-ok-repro': 'build-ok',      // commits feature.txt, leaves untracked jstack-repro/ evidence
  'build-ok-dirtyfile': 'build-ok',  // commits feature.txt, leaves the untracked file $S3B_DIRTY
  'upstream': 'empty',               // no commit; report "Model upstream failed", exit 3
  'refused75': 'empty',              // no commit; a neutral line, exit 75 (only the exit code says refusal)
  'model-access': 'empty',           // no commit; report first line "Error: unable to verify model access", exit 1
  'session-error': 'empty',          // no commit; this run's session gets an assistant errorMessage (upstream); neutral report; exit 1
  'crash': 'empty',                  // no commit; a stack-trace line, exit 1 (a real builder crash, not infrastructure)
  'prose-upstream': 'empty',         // no commit; "VERDICT: DONE" then a line that mentions an upstream failure; exit 3
  'tool-401': 'empty',               // no commit; this run's session gets a tool result saying 401 Unauthorized; "VERDICT: DONE"; exit 3
  'commit-crash': 'build-ok',        // commits feature.txt, then a stack-trace line, exit 1
  'review-shots': 'review-sendback', // copies $S3B_SHOTS/* into jstack-repro/ of the review checkout; SEND-BACK
};
const base = CUSTOM[mode];
const sub = [...modes];
while (sub.length <= n) sub.push(sub.at(-1));
if (base) sub[n] = base;
if (mode === 'review-shots') {
  mkdirSync('jstack-repro', { recursive: true });
  for (const f of readdirSync(process.env.S3B_SHOTS)) copyFileSync(path.join(process.env.S3B_SHOTS, f), path.join('jstack-repro', f));
}
const r = spawnSync(process.execPath, [FAKE, ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, FAKE_PI_MODES: sub.join(',') } });
const si = process.argv.indexOf('--session');
const session = si >= 0 ? process.argv[si + 1] : null;
const note = (message) => appendFileSync(session, JSON.stringify({ type: 'message', timestamp: new Date().toISOString(), message }) + '\\n');
if (mode === 'build-ok-repro') {
  mkdirSync('jstack-repro', { recursive: true });
  writeFileSync('jstack-repro/notes.md', 'probe notes\\n');
  writeFileSync('jstack-repro/probe.mjs', 'console.log(1)\\n');
}
if (mode === 'build-ok-dirtyfile') {
  mkdirSync(path.dirname(process.env.S3B_DIRTY), { recursive: true });
  writeFileSync(process.env.S3B_DIRTY, 'real work left uncommitted\\n');
}
if (mode === 'upstream') { console.log('Model upstream failed'); process.exit(3); }
if (mode === 'refused75') { console.log('job 41 not started'); process.exit(75); }
if (mode === 'model-access') { console.log('Error: unable to verify model access'); process.exit(1); }
if (mode === 'session-error') { note({ role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Model upstream failed: 503 from the provider' }); console.log('stopped'); process.exit(1); }
if (mode === 'crash') { console.log("TypeError: cannot read properties of undefined (reading 'x')"); process.exit(1); }
if (mode === 'prose-upstream') { console.log('VERDICT: DONE\\nthe fixture simulates a model upstream failure as expected'); process.exit(3); }
if (mode === 'tool-401') { note({ role: 'toolResult', content: [{ type: 'text', text: 'HTTP 401 Unauthorized: invalid api key (from the app under test)' }] }); console.log('VERDICT: DONE'); process.exit(3); }
if (mode === 'commit-crash') { console.log("TypeError: cannot read properties of undefined (reading 'x')"); process.exit(1); }
process.exit(r.status ?? 1);
`);
chmodSync(PI, 0o755);

// ---- async jstack calls -------------------------------------------------------------------------
// Each call is its own process group; one still running after 150 s is killed with its group and the
// call REJECTS with "infrastructure timeout" (never a behavioural message).
function run(f, ...args) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [NANA, ...args], { env: f.env, detached: true });
    live.add(p.pid);
    let out = '', err = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { process.kill(-p.pid, 'SIGKILL'); } catch {} }, 150000);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code, signal) => {
      clearTimeout(timer); live.delete(p.pid);
      if (timedOut) return reject(new Error(`infrastructure timeout: jstack ${args.join(' ')} did not exit within 150 s and was killed\n${out}${err}`.slice(0, 4000)));
      resolve({ code, signal, out, err, all: `${out}${err}` });
    });
  });
}
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(what, fn, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await nap(100); }
  throw new Error(`infrastructure timeout: ${what} not reached in ${ms} ms`);
}

function setup(modes, { lead = ['park'], checks, extra = [], env = {}, brief } = {}) {
  const f = fixture(modes, { lead, extra, ...(checks ? { checks } : {}), ...(brief ? { brief } : {}) });
  made.push(f.root); fixtures.push(f);
  Object.assign(f.env, { JSTACK_PI: PI }, env);
  return f;
}
const runNames = (f, kind) => (existsSync(path.join(f.taskDir, 'runs')) ? readdirSync(path.join(f.taskDir, 'runs')).filter((n) => new RegExp(`^\\d{3,}-${kind}$`).test(n)).sort() : []);
const builds = (f) => runNames(f, 'build');
const reviews = (f) => runNames(f, 'review');
const runJson = (f, run, file = 'run.json') => JSON.parse(readFileSync(path.join(f.taskDir, 'runs', run, file), 'utf8'));
const leadDirs = (f) => (existsSync(path.join(f.taskDir, 'lead')) ? readdirSync(path.join(f.taskDir, 'lead')).filter((n) => /^\d{3,}-/.test(n)).sort() : []);
const leadPrompt = (f, name) => readFileSync(path.join(f.taskDir, 'lead', name, 'prompt.md'), 'utf8');
const events = (f) => (existsSync(path.join(f.taskDir, 'events.jsonl')) ? readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const calls = (f) => f.calls();
const status = async (f) => JSON.parse((await run(f, 'status', 't1', '--json')).out);
const stopLines = (all) => all.split('\n').filter((l) => /^drive: stopped/.test(l));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const wgit = (f, ...a) => execFileSync('git', a, { cwd: f.worktree, env: f.env, encoding: 'utf8' });
const CONTINUE = /`jstack drive (proj\/)?t1`/;
const outcome = (f, run) => { try { return runJson(f, run, 'end.json').outcome; } catch { return 'no end.json'; } };

// ---- PNG: CRC32, encoder, decoder ---------------------------------------------------------------
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function noise(seed) { let x = (seed * 2654435761) >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x & 255; }; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
// Scanlines of 8-bit pixels (bpp bytes per pixel). filters: row y uses filter y % 5 (None, Sub, Up, Average, Paeth).
function scanlines(px, w, h, bpp, filters) {
  const stride = w * bpp, raw = Buffer.alloc(h * (stride + 1));
  for (let y = 0; y < h; y++) {
    const t = filters ? y % 5 : 0, o = y * (stride + 1), cur = y * stride, up = (y - 1) * stride;
    raw[o] = t;
    for (let i = 0; i < stride; i++) {
      const x = px[cur + i], a = i >= bpp ? px[cur + i - bpp] : 0, b = y ? px[up + i] : 0, c = y && i >= bpp ? px[up + i - bpp] : 0;
      raw[o + 1 + i] = (x - [0, a, b, (a + b) >> 1, paeth(a, b, c)][t]) & 255;
    }
  }
  return raw;
}
function encode(ihdrFields, raw, { level = 1, split = 65536, pre = [] } = {}) {
  const { w, h, depth = 8, color, interlace = 0 } = ihdrFields;
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = color; ihdr[12] = interlace;
  const z = deflateSync(raw, { level }), idats = [];
  for (let o = 0; o < z.length; o += split) idats.push(chunk('IDAT', z.subarray(o, o + split)));
  return Buffer.concat([SIG, chunk('IHDR', ihdr), ...pre, ...idats, chunk('IEND', Buffer.alloc(0))]);
}
// A gx x gy grid of distinct colours (and alpha levels), each cell with 6 bits of noise (it compresses badly,
// so a screenshot-sized image is over 1 MiB). Content is checkable after any resampling: cell means.
const cellBase = (k) => [(k % 4) * 64, (Math.floor(k / 4) % 4) * 64, ((k + Math.floor(k / 4) + 1) % 4) * 64, 32 + ((k * 3 + 1) % 4) * 48];
function gridPixels(w, h, ch, seed, gx, gy) {
  const r = noise(seed), px = Buffer.alloc(w * h * ch);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const base = cellBase(Math.floor((y * gy) / h) * gx + Math.floor((x * gx) / w));
    for (let c = 0; c < ch; c++) px[(y * w + x) * ch + c] = base[c] + (r() & 63);
  }
  return px;
}
function gridPng(w, h, ch, seed, { gx = 4, gy = 4, filters = true, level = 1, pre = [] } = {}) {
  return encode({ w, h, color: ch === 4 ? 6 : 2 }, scanlines(gridPixels(w, h, ch, seed, gx, gy), w, h, ch, filters), { level, pre });
}
// Full 8-bit noise, filter 0 (the 'many' set: a known size just under 1 MiB).
function noisePng(w, h, seed) { const r = noise(seed), px = Buffer.alloc(w * h * 3); for (let i = 0; i < px.length; i++) px[i] = r(); return encode({ w, h, color: 2 }, scanlines(px, w, h, 3, false)); }
function palettePng(w, h, seed) {
  const r = noise(seed), plte = Buffer.alloc(768); for (let i = 0; i < 768; i++) plte[i] = r();
  const raw = Buffer.alloc(h * (w + 1)); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = r();
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 3;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('PLTE', plte), chunk('IDAT', deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
function deepPng(w, h, seed) { const r = noise(seed), raw = Buffer.alloc(h * (1 + w * 6)); for (let y = 0; y < h; y++) for (let i = 1; i <= w * 6; i++) raw[y * (1 + w * 6) + i] = r(); return encode({ w, h, depth: 16, color: 2 }, raw); }
function interlacedPng(w, h, seed) {
  const r = noise(seed), parts = [];
  for (const [sx, sy, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]) {
    const pw = Math.ceil((w - sx) / dx), ph = Math.ceil((h - sy) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const b = Buffer.alloc(ph * (1 + pw * 3)); for (let y = 0; y < ph; y++) for (let i = 1; i <= pw * 3; i++) b[y * (1 + pw * 3) + i] = r();
    parts.push(b);
  }
  return encode({ w, h, color: 2, interlace: 1 }, Buffer.concat(parts));
}
function textChunk(bytes, seed) { const r = noise(seed), b = Buffer.alloc(bytes); b.write('Comment\0', 'latin1'); for (let i = 8; i < bytes; i++) b[i] = 32 + (r() % 95); return chunk('tEXt', b); }
function fakeJpeg(bytes, seed) { const r = noise(seed), b = Buffer.alloc(bytes); for (let i = 0; i < bytes; i++) b[i] = r(); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; b[bytes - 2] = 0xff; b[bytes - 1] = 0xd9; return b; }

// Strict decoder for the PNGs a bounded listing may contain: signature, IHDR first, every CRC, consecutive
// IDATs (any number), IEND last and at the end, 8-bit RGB or RGBA, non-interlaced, filter bytes 0-4 undone,
// exact data length. Returns { w, h, color, ch, px } or { error }.
function decodePng(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIG)) return { error: 'no PNG signature' };
  let off = 8, ihdr = null, end = false, idatState = 0; const idat = [];
  while (off < buf.length) {
    if (off + 12 > buf.length) return { error: 'truncated chunk header' };
    const len = buf.readUInt32BE(off), type = buf.toString('latin1', off + 4, off + 8);
    if (off + 12 + len > buf.length) return { error: `truncated ${type}` };
    if (crc32(buf.subarray(off + 4, off + 8 + len)) !== buf.readUInt32BE(off + 8 + len)) return { error: `bad CRC in ${type}` };
    const data = buf.subarray(off + 8, off + 8 + len);
    if (!ihdr && type !== 'IHDR') return { error: 'IHDR is not the first chunk' };
    if (type === 'IHDR') { if (ihdr || len !== 13) return { error: 'bad IHDR' }; ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], color: data[9], compression: data[10], filter: data[11], interlace: data[12] }; }
    else if (type === 'IDAT') { if (idatState === 2) return { error: 'IDAT chunks are not consecutive' }; idatState = 1; idat.push(data); }
    else if (idatState === 1) idatState = 2;
    off += 12 + len;
    if (type === 'IEND') { end = true; break; }
  }
  if (!end || off !== buf.length) return { error: 'IEND missing or not at the end' };
  if (!idat.length) return { error: 'no IDAT' };
  const { w, h, depth, color, interlace } = ihdr;
  if (!w || !h || depth !== 8 || ![2, 6].includes(color) || interlace !== 0 || ihdr.compression || ihdr.filter) return { error: `not an 8-bit non-interlaced RGB/RGBA PNG (depth ${depth}, colour type ${color}, interlace ${interlace})`, ihdr };
  let raw; try { raw = inflateSync(Buffer.concat(idat)); } catch (e) { return { error: `IDAT does not inflate: ${e.message}` }; }
  const ch = color === 6 ? 4 : 3, stride = w * ch;
  if (raw.length !== h * (stride + 1)) return { error: `inflated ${raw.length} bytes, expected ${h * (stride + 1)}` };
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const t = raw[y * (stride + 1)];
    if (t > 4) return { error: `filter byte ${t} on row ${y}` };
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? px[y * stride + i - ch] : 0, b = y ? px[(y - 1) * stride + i] : 0, c = y && i >= ch ? px[(y - 1) * stride + i - ch] : 0;
      px[y * stride + i] = (raw[y * (stride + 1) + 1 + i] + [0, a, b, (a + b) >> 1, paeth(a, b, c)][t]) & 255;
    }
  }
  return { w, h, color, ch, px };
}
// Mean RGBA of the inner 70% of each grid cell (missing alpha reads as 255).
function cellMeans(img, gx, gy) {
  const means = [];
  for (let j = 0; j < gy; j++) for (let i = 0; i < gx; i++) {
    const x0 = Math.floor(((i + 0.15) / gx) * img.w), x1 = Math.max(x0 + 1, Math.ceil(((i + 0.85) / gx) * img.w));
    const y0 = Math.floor(((j + 0.15) / gy) * img.h), y1 = Math.max(y0 + 1, Math.ceil(((j + 0.85) / gy) * img.h));
    const sum = [0, 0, 0, 0]; let n = 0;
    for (let y = y0; y < Math.min(y1, img.h); y++) for (let x = x0; x < Math.min(x1, img.w); x++) {
      const o = (y * img.w + x) * img.ch; for (let c = 0; c < 4; c++) sum[c] += c < img.ch ? img.px[o + c] : 255; n++;
    }
    means.push(sum.map((s) => s / n));
  }
  return means;
}
// Which filter types a fixture's scanlines use, and whether its data spans several IDAT chunks.
function rawShape(buf) {
  const idat = []; let off = 8, w = 0, h = 0, ch = 3;
  while (off < buf.length) { const len = buf.readUInt32BE(off), type = buf.toString('latin1', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len); if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ch = data[9] === 6 ? 4 : 3; } if (type === 'IDAT') idat.push(data); off += 12 + len; }
  const raw = inflateSync(Buffer.concat(idat)), types = new Set();
  for (let y = 0; y < h; y++) types.add(raw[y * (w * ch + 1)]);
  return { filters: [...types].sort(), idatChunks: idat.length > 1 };
}
const TOLERANCE = 12; // of 255, per channel, per cell mean
const isJpeg = (b) => b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b.at(-2) === 0xff && b.at(-1) === 0xd9;
const sha = (b) => createHash('sha256').update(b).digest('hex');

// Screenshot sets a reviewer leaves in jstack-repro/. kind png8 = 8-bit RGB/RGBA non-interlaced PNG (must be
// listed, downscaled if over 1 MiB); other kinds over 1 MiB must be named as omitted.
const SETS = {
  big: () => ({
    'shotA.png': { bytes: gridPng(1200, 900, 3, 1), kind: 'png8' },                          // filters 0-4, split IDAT
    'shotB.png': { bytes: gridPng(1200, 900, 3, 2, { filters: false }), kind: 'png8' },      // filter 0 only
    'shotC.png': { bytes: gridPng(1000, 800, 4, 3), kind: 'png8' },                          // RGBA, alpha per cell
    'padA.png': { bytes: gridPng(300, 200, 4, 8, { pre: [textChunk(1200000, 9)] }), kind: 'png8' }, // small picture, large ancillary chunk
    'strip.png': { bytes: gridPng(7000, 60, 3, 10, { gx: 8, gy: 1 }), kind: 'png8', gx: 8, gy: 1 }, // very wide
    'shotD.png': { bytes: gridPng(2400, 2400, 3, 4, { level: 0 }), kind: 'over-kept-limit' }, // 17 MB: never copied
    'photoE.jpg': { bytes: fakeJpeg(3 * MiB, 5), kind: 'jpeg' },
    'palF.png': { bytes: palettePng(1300, 1000, 11), kind: 'palette' },
    'deepG.png': { bytes: deepPng(600, 400, 12), kind: '16-bit' },
    'lacedH.png': { bytes: interlacedPng(800, 600, 13), kind: 'interlaced' },
    'small1.png': { bytes: gridPng(100, 80, 3, 6), kind: 'png8' }, 'small2.png': { bytes: gridPng(120, 90, 4, 7), kind: 'png8' },
    'check.mjs': { bytes: Buffer.from("console.log('repro')\n") },
  }),
  many: () => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`m${String(i + 1).padStart(2, '0')}.png`, { bytes: noisePng(560, 560, 100 + i), kind: 'png8' }])),
  huge: () => ({ 'hugeX.png': { bytes: gridPng(2400, 2400, 3, 14, { level: 0 }), kind: 'over-kept-limit' } }),
  small: () => ({ 'small1.png': { bytes: gridPng(100, 80, 3, 6), kind: 'png8' }, 'small2.png': { bytes: gridPng(120, 90, 4, 7), kind: 'png8' }, 'check.mjs': { bytes: Buffer.from("console.log('repro')\n") } }),
};
const sets = {};
function shots(name) {
  if (!sets[name]) {
    const dir = tmp(`s3b-shots-${name}-`), meta = SETS[name]();
    for (const [file, m] of Object.entries(meta)) writeFileSync(path.join(dir, file), m.bytes);
    sets[name] = { dir, meta };
  }
  return sets[name];
}
const IMAGE = /\.(png|jpe?g|gif|webp|heic)$/i;
const srcMeans = new Map();
// Audit one prompt that points an agent at a review's kept files ("<abs path> -> `<checkout path>`").
// Returns the violations (empty = bounded). Rules (Contract 4):
// - a listed image exists, is <= 1 MiB; listed images total <= 8 MiB;
// - an original <= 1 MiB that is listed is byte-identical;
// - a listed original > 1 MiB must be a png8, listed as a strict 8-bit PNG of the same colour type, no larger
//   than the original, long side >= min(400, original long side), short side within 1 px of proportional,
//   every grid cell's mean RGBA within TOLERANCE of the original's;
// - an image that is not listed is named on a line containing its checkout path and "omitted";
// - mustList images are listed; mustOmit images are not; listedExactly pins the listed set.
function auditImages(text, set, { mustList = [], mustOmit = [], listedExactly = null } = {}) {
  const listed = new Map();
  for (const m of text.matchAll(/(\/\S+?) -> `([^`]+)`/g)) listed.set(m[2], m[1]);
  const v = []; let total = 0; const names = [];
  for (const name of Object.keys(set.meta).filter((n) => IMAGE.test(n)).sort()) {
    const rel = `jstack-repro/${name}`, meta = set.meta[name], orig = meta.bytes;
    const abs = listed.get(rel);
    if (!abs) {
      if (mustList.includes(name)) v.push(`not listed: ${rel}`);
      else if (!text.split('\n').some((l) => l.includes(rel) && /omitted/i.test(l))) v.push(`neither listed nor named as omitted: ${rel}`);
      continue;
    }
    names.push(name);
    if (mustOmit.includes(name)) { v.push(`listed, but a ${meta.kind} image must be omitted: ${rel}`); continue; }
    if (!existsSync(abs)) { v.push(`listed file missing: ${rel}`); continue; }
    const b = readFileSync(abs); total += b.length;
    if (b.length > PER_IMAGE) v.push(`over 1 MiB (${b.length} bytes): ${rel}`);
    if (orig.length <= PER_IMAGE) { if (sha(b) !== sha(orig)) v.push(`image of at most 1 MiB changed: ${rel}`); continue; }
    if (meta.kind !== 'png8') { v.push(`listed a ${meta.kind} image over 1 MiB: ${rel}`); continue; }
    const out = decodePng(b), src = decodePng(orig);
    if (out.error) { v.push(`listed copy is not a valid 8-bit RGB/RGBA PNG (${out.error}): ${rel}`); continue; }
    if (out.color !== src.color) v.push(`colour type ${src.color} became ${out.color}: ${rel}`);
    const [L, S, l, s] = src.w >= src.h ? [src.w, src.h, out.w, out.h] : [src.h, src.w, out.h, out.w];
    if (out.w > src.w || out.h > src.h || l < Math.min(400, L) || Math.abs(s - (S * l) / L) > 1) { v.push(`not a faithful downscale (${out.w}x${out.h} of ${src.w}x${src.h}): ${rel}`); continue; }
    const gx = meta.gx ?? 4, gy = meta.gy ?? 4;
    if (!srcMeans.has(orig)) srcMeans.set(orig, cellMeans(src, gx, gy));
    const want = srcMeans.get(orig), got = cellMeans(out, gx, gy);
    const bad = want.findIndex((m, k) => m.some((x, c) => Math.abs(x - got[k][c]) > TOLERANCE));
    if (bad >= 0) v.push(`content changed (cell ${bad}: RGBA means ${got[bad].map(Math.round)} vs ${want[bad].map(Math.round)}): ${rel}`);
  }
  if (total > TOTAL_IMAGES) v.push(`listed images total ${total} bytes, over 8 MiB`);
  if (listedExactly && JSON.stringify(names) !== JSON.stringify(listedExactly)) v.push(`listed ${names.join(',')}; expected ${listedExactly.join(',')}`);
  return v;
}

describe('S-3b', { concurrency: true }, () => {

test('F (fixture sanity). the generated images have the sizes and kinds the cases rely on', T, () => {
  const big = shots('big').meta, many = shots('many').meta, huge = shots('huge').meta;
  const size = (m, n) => m[n].bytes.length;
  assert.deepEqual({
    over1MiB: ['shotA.png', 'shotB.png', 'shotC.png', 'padA.png', 'strip.png', 'photoE.jpg', 'palF.png', 'deepG.png', 'lacedH.png'].filter((n) => size(big, n) <= PER_IMAGE),
    overKeptLimit: [size(big, 'shotD.png'), size(huge, 'hugeX.png')].filter((b) => b <= KEPT_IMAGE_LIMIT),
    small: ['small1.png', 'small2.png'].filter((n) => size(big, n) > 64 * 1024),
    // 8 fit in 8 MiB, 9 do not.
    many: Object.keys(many).filter((n) => !(size(many, n) > TOTAL_IMAGES / 9 && size(many, n) <= PER_IMAGE)),
    decodes: Object.entries(big).filter(([, m]) => m.kind === 'png8').filter(([, m]) => decodePng(m.bytes).error).map(([n]) => n),
    shotA: rawShape(big['shotA.png'].bytes),
  }, { over1MiB: [], overKeptLimit: [], small: [], many: [], decodes: [], shotA: { filters: [0, 1, 2, 3, 4], idatChunks: true } });
  assert.match(decodePng(big['palF.png'].bytes).error, /colour type 3/);
  assert.match(decodePng(big['deepG.png'].bytes).error, /depth 16/);
  assert.match(decodePng(big['lacedH.png'].bytes).error, /interlace 1/);
});

// ---- 1. jstack-repro/ is not work ---------------------------------------------------------------
test('1a. untracked jstack-repro/ evidence beside a committed build is not uncommitted work: no nudge; drive checks, merges base, reviews and lands (table: plain, base moved)', T, async () => {
  const rows = ['plain', 'base moved'];
  const got = await each(rows, async (name) => {
    const f = setup(['build-ok-repro', 'review-land', 'review-land']);
    if (name === 'base moved') {
      const b = await run(f, 'build', 't1', '--wait');
      assert.equal(b.code, 0, `stage: build: ${b.all}`);
      writeFileSync(path.join(f.repo, 'other.txt'), 'base work\n');
      execFileSync('git', ['add', 'other.txt'], { cwd: f.repo }); execFileSync('git', ['commit', '-q', '-m', 'base moves'], { cwd: f.repo, env: f.env });
    }
    const d = await run(f, 'drive', 't1');
    return { name, f, d, after: { builds: builds(f).length, nudges: builds(f).filter((b) => runJson(f, b).nudge).length, code: d.code } };
  });
  assert.deepEqual(got.map((g) => g.after), rows.map(() => ({ builds: 1, nudges: 0, code: 0 })), `untracked jstack-repro/ files are not work: no commit-nudge build, and drive finishes:\n${got.map((g) => `--- ${g.name}\n${g.d.all}`).join('\n')}`);
  for (const { name, f, d } of got) {
    assert.equal(d.code, 0, `${name}: ${d.all}`);
    assert.equal((await status(f)).state, 'integrated', name);
    assert.deepEqual(leadDirs(f), [], name);
    assert.equal(reviews(f).length, 1, name);
    if (name === 'base moved') assert.ok(events(f).some((e) => e.kind === 'base-merged'), 'drive merged the moved base with jstack-repro/ untracked');
    assert.ok(existsSync(path.join(f.worktree, 'jstack-repro', 'notes.md')), 'the evidence is left in place, not deleted');
    // In code, not by an ignore rule: Git still sees the path as untracked, and nothing landed adds an ignore file.
    assert.equal(git(f.worktree, 'check-ignore', '-q', 'jstack-repro/notes.md').status, 1, 'jstack-repro/ must not be made ignored (gitignore, info/exclude or core.excludesFile)');
    const landed = git(f.repo, 'ls-tree', '-r', '--name-only', 'main').stdout.split('\n');
    assert.ok(!landed.some((p) => p.startsWith('jstack-repro/') || p.endsWith('.gitignore')), `nothing under jstack-repro/ and no .gitignore landed: ${landed.join(', ')}`);
  }
});

test('1b. a check at a tip with untracked jstack-repro/ runs, is reusable, and a re-check at the same tip reuses it (defect 8)', T, () => lane(async () => {
  const f = setup(['build-ok-repro']);
  const b = await run(f, 'build', 't1', '--wait');
  assert.equal(b.code, 0, `stage: build: ${b.all}`);
  assert.ok(existsSync(path.join(f.worktree, 'jstack-repro', 'probe.mjs')), 'stage: the builder left jstack-repro/ untracked');
  const c1 = await run(f, 'check', 't1');
  assert.deepEqual({ code: c1.code, refused: /uncommitted/.test(c1.all) }, { code: 0, refused: false }, `a check is not refused for untracked jstack-repro/ files:\n${c1.all}`);
  const tip = git(f.worktree, 'rev-parse', 'HEAD').stdout.trim();
  const rec = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
  assert.equal(rec.pass, true);
  assert.equal(rec.tree, git(f.worktree, 'rev-parse', 'HEAD^{tree}').stdout.trim(), 'the record binds to the tip tree');
  assert.equal(rec.reusable, true, 'untracked jstack-repro/ does not make the record unreusable');
  const c2 = await run(f, 'check', 't1');
  assert.equal(c2.code, 0, c2.all);
  const rec2 = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
  assert.ok(rec2.results.length > 0 && rec2.results.every((r) => r.reusedFrom), 'the re-check at the same tip reuses the earlier record');
  assert.equal((await status(f)).state, 'ready-for-review');
}));

// Shared by 1c and C1a: real dirt left by a completed build.
const DIRT = ['scratch.txt', 'src/jstack-repro/x.txt', 'jstack-repro.txt', 'jstack-repro-old/x.txt'];
let dirtRuns = null;
const dirt = () => (dirtRuns ??= each(DIRT, async (rel) => {
  const f = setup(['build-ok-dirtyfile', 'build-nothing'], { env: { S3B_DIRTY: rel } });
  const d = await run(f, 'drive', 't1');
  const st = await status(f);
  const c = await run(f, 'check', 't1');
  return { rel, d, piCalls: calls(f).length, builds: builds(f).length, nudges: builds(f).filter((b) => runJson(f, b).nudge).length, code: d.code, state: st.state, listed: st.dirty.some((l) => l.includes(rel)), reviews: reviews(f).length, checks: events(f).filter((e) => e.kind === 'checks').length, checkRefused: c.code === 1 && /uncommitted/.test(c.all) };
}));

test('1c. real uncommitted work after a completed build stops drive with no commit-nudge build (the nudge is deleted)', T, async () => {
  const got = await dirt();
  assert.deepEqual(got.map(({ rel, builds: b, nudges, piCalls }) => ({ rel, builds: b, nudges, piCalls })), DIRT.map((rel) => ({ rel, builds: 1, nudges: 0, piCalls: 1 })), `no build is started for uncommitted work:\n${got.map((g) => `--- ${g.rel}\n${g.d.all}`).join('\n')}`);
});

test('1d. a check command that writes jstack-repro/ evidence is not "checks left changes in the worktree"', T, () => lane(async () => {
  const f = setup(['build-ok'], { checks: ['test -f feature.txt', 'mkdir -p jstack-repro && echo out > jstack-repro/check-out.txt'] });
  assert.equal((await run(f, 'build', 't1', '--wait')).code, 0, 'stage: build');
  const c = await run(f, 'check', 't1');
  const tip = git(f.worktree, 'rev-parse', 'HEAD').stdout.trim();
  const rec = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
  assert.deepEqual({ code: c.code, pass: rec.pass, leftChanges: (rec.problems ?? []).some((p) => /left changes/.test(p)) }, { code: 0, pass: true, leftChanges: false }, `jstack-repro/ written by a check is evidence, not a worktree change:\n${c.all}\n${JSON.stringify(rec.problems)}`);
}));

test('C1a (control). real uncommitted work still stops drive: an untracked source file, a nested or look-alike jstack-repro path', T, async () => {
  const got = await dirt();
  assert.deepEqual(got.map(({ rel, code, state, listed, reviews: r, checks, checkRefused }) => ({ rel, code, state, listed, reviews: r, checks, checkRefused })), DIRT.map((rel) => ({ rel, code: 1, state: 'uncommitted', listed: true, reviews: 0, checks: 0, checkRefused: true })));
});

test('C1b (control). check reuse is still refused for an ignored file, an empty unexpected directory, a tracked symlink and a submodule', T, async () => {
  const rows = {
    'ignored file': (f) => {
      writeFileSync(path.join(f.worktree, '.gitignore'), 'deps/\n'); wgit(f, 'add', '.gitignore'); wgit(f, 'commit', '-q', '-m', 'ignore deps');
      mkdirSync(path.join(f.worktree, 'deps')); writeFileSync(path.join(f.worktree, 'deps', 'lib.bin'), 'x');
    },
    'empty directory': (f) => { mkdirSync(path.join(f.worktree, 'emptydir')); },
    'tracked symlink': (f) => { symlinkSync('README.md', path.join(f.worktree, 'link')); wgit(f, 'add', 'link'); wgit(f, 'commit', '-q', '-m', 'link'); },
    'submodule': (f) => { wgit(f, 'update-index', '--add', '--cacheinfo', `160000,${wgit(f, 'rev-parse', 'HEAD').trim()},sub`); mkdirSync(path.join(f.worktree, 'sub')); wgit(f, 'commit', '-q', '-m', 'sub'); },
  };
  const got = await each(Object.keys(rows), async (name) => {
    const f = setup(['build-ok']);
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0, `stage: build (${name})`);
    rows[name](f);
    const c1 = await run(f, 'check', 't1');
    const c2 = await run(f, 'check', 't1');
    const tip = git(f.worktree, 'rev-parse', 'HEAD').stdout.trim();
    const rec = JSON.parse(readFileSync(path.join(f.taskDir, 'checks', `${tip}.json`), 'utf8'));
    return { name, codes: [c1.code, c2.code], reusable: rec.reusable, reused: rec.results.some((r) => r.reusedFrom) };
  });
  assert.deepEqual(got, Object.keys(rows).map((name) => ({ name, codes: [0, 0], reusable: false, reused: false })));
});

test('C1c (control). a reviewer\'s jstack-repro/ files are still kept as review evidence', T, () => lane(async () => {
  const f = setup(['build-bug', 'review-detect', 'build-fix', 'review-detect'], { lead: ['build'] });
  const d = await run(f, 'drive', 't1');
  const first = reviews(f)[0];
  const end = runJson(f, first, 'end.json');
  assert.ok(end.evidence.includes('jstack-repro/check.mjs'), `kept evidence: ${JSON.stringify(end.evidence)}`);
  assert.ok(existsSync(path.join(f.taskDir, 'runs', first, 'evidence', 'jstack-repro', 'check.mjs')));
  assert.equal(d.code, 0, d.all);
}));

test('C1d (control). tracked, staged or deleted paths under jstack-repro/ and a top-level jstack-repro symlink still count as uncommitted; committed jstack-repro/ is still refused', T, async () => {
  const commitT = (f) => { mkdirSync(path.join(f.worktree, 'jstack-repro'), { recursive: true }); writeFileSync(path.join(f.worktree, 'jstack-repro', 't.md'), 'one\n'); wgit(f, 'add', 'jstack-repro/t.md'); wgit(f, 'commit', '-q', '-m', 'evidence by hand'); };
  const rows = {
    'staged new file': (f) => { mkdirSync(path.join(f.worktree, 'jstack-repro')); writeFileSync(path.join(f.worktree, 'jstack-repro', 'new.md'), 'x\n'); wgit(f, 'add', 'jstack-repro/new.md'); return 'jstack-repro/new.md'; },
    'modified tracked file': (f) => { commitT(f); writeFileSync(path.join(f.worktree, 'jstack-repro', 't.md'), 'two\n'); return 'jstack-repro/t.md'; },
    'staged modification': (f) => { commitT(f); writeFileSync(path.join(f.worktree, 'jstack-repro', 't.md'), 'two\n'); wgit(f, 'add', 'jstack-repro/t.md'); return 'jstack-repro/t.md'; },
    'deleted tracked file': (f) => { commitT(f); unlinkSync(path.join(f.worktree, 'jstack-repro', 't.md')); return 'jstack-repro/t.md'; },
    'top-level symlink': (f) => { const out = tmp('s3b-link-'); writeFileSync(path.join(out, 'x.md'), 'x\n'); symlinkSync(out, path.join(f.worktree, 'jstack-repro')); return 'jstack-repro'; },
  };
  const got = await each(Object.keys(rows), async (name) => {
    const f = setup(['build-ok']);
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0, `stage: build (${name})`);
    const rel = rows[name](f);
    const st = await status(f);
    const c = await run(f, 'check', 't1');
    const r = await run(f, 'review', 't1');
    return { name, listed: st.dirty.some((l) => l.replace(/^\s*\S{1,2}\s+/, '') === rel), checkRefused: c.code !== 0 && /uncommitted/.test(c.all), reviewRefused: r.code !== 0 && /uncommitted/.test(r.all), reviews: reviews(f).length };
  });
  assert.deepEqual(got, Object.keys(rows).map((name) => ({ name, listed: true, checkRefused: true, reviewRefused: true, reviews: 0 })));
  await lane(async () => {
    const f = setup(['build-ok', 'review-land']);
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0, 'stage: build (committed)');
    commitT(f);
    const d = await run(f, 'drive', 't1');
    assert.deepEqual({ code: d.code, refused: stopLines(d.all).some((l) => /jstack-repro\/t\.md is review evidence/.test(l)), reviews: reviews(f).length }, { code: 1, refused: true, reviews: 0 }, d.all);
  });
});

// ---- 2. cancel ends the drive -------------------------------------------------------------------
const lastRunHasChild = (f, kind) => { const r = runNames(f, kind).at(-1); try { return r && !existsSync(path.join(f.taskDir, 'runs', r, 'end.json')) && runJson(f, r).childPid; } catch { return false; } };
test('2. cancel of the run a drive waits on ends that drive: no Lead, no build, no review; a re-drive continues (table: build, review)', T, async () => {
  const rows = [
    { name: 'build', modes: ['hang', 'build-ok', 'review-land'], kind: 'build', want: { leads: [], builds: 1, reviews: 0 } },
    { name: 'review', modes: ['build-ok', 'hang', 'review-land'], kind: 'review', want: { leads: [], builds: 1, reviews: 1 } },
  ];
  const got = await each(rows, async (row) => {
    const f = setup(row.modes, { lead: ['build'] });
    const drive = run(f, 'drive', 't1');
    await waitFor(`${row.name} running`, () => calls(f).some((c) => c.mode === 'hang') && lastRunHasChild(f, row.kind));
    const c = await run(f, 'cancel', 't1');
    const d = await drive;
    return { row, f, c, d, after: { leads: leadDirs(f), builds: builds(f).length, reviews: reviews(f).length } };
  });
  assert.deepEqual(got.map((g) => g.after), rows.map((r) => r.want), `after a cancel the drive takes no further step (no Lead call, no new build or review):\n${got.map((g) => `--- ${g.row.name}\n${g.d.all}`).join('\n')}`);
  for (const { row, f, c, d } of got) {
    assert.equal(c.code, 0, c.all);
    assert.equal(d.code, 1, d.all);
    const lines = stopLines(d.all);
    assert.equal(lines.length, 1, `one stop line (${row.name}):\n${d.all}`);
    assert.match(lines[0], /cancel/i);
    assert.match(lines[0], CONTINUE);
    const d2 = await run(f, 'drive', 't1');
    assert.equal(d2.code, 0, `re-drive after the cancel continues (${row.name}):\n${d2.all}`);
    assert.deepEqual(leadDirs(f), [], 're-drive re-runs the cancelled run without a Lead');
    assert.equal(builds(f).length, row.kind === 'review' ? 1 : 2);
  }
});

test('2b. cancel of a Lead-ordered repair build: no second Lead; the re-drive re-runs it with the Lead\'s instruction', T, () => lane(async () => {
  const f = setup(['build-partial', 'hang', 'build-fix', 'review-land'], { lead: ['build'] });
  const drive = run(f, 'drive', 't1');
  await waitFor('repair build running', () => builds(f).length === 2 && calls(f).some((c) => c.mode === 'hang') && lastRunHasChild(f, 'build'));
  const c = await run(f, 'cancel', 't1');
  const d = await drive;
  const lines = stopLines(d.all);
  assert.deepEqual({ leads: leadDirs(f), builds: builds(f).length, stop: lines.length === 1 && /cancel/i.test(lines[0]) && CONTINUE.test(lines[0]) }, { leads: ['001-builder-stopped'], builds: 2, stop: true }, `the cancelled repair ends the drive with a cancel stop line (no build-failed Lead, no repair-guard stop, no new build):\n${d.all}`);
  assert.equal(c.code, 0, c.all);
  assert.equal(d.code, 1, d.all);
  const d2 = await run(f, 'drive', 't1');
  assert.ok(builds(f).length >= 3, d2.all);
  assert.match(readFileSync(path.join(f.taskDir, 'runs', builds(f)[2], 'instruction.md'), 'utf8'), /FIX: remove BUG from feature\.txt/, 'the re-run carries the cancelled build\'s Lead instruction');
  assert.deepEqual(leadDirs(f), ['001-builder-stopped'], `no Lead on the re-drive:\n${d2.all}`);
  assert.equal(d2.code, 0, d2.all);
}));

test('C2 (control). jstack cancel without a drive still stops the build and keeps its commits', T, () => lane(async () => {
  const f = setup(['hang-grandchild']);
  const b = await run(f, 'build', 't1');
  assert.equal(b.code, 0, b.all);
  await waitFor('wip commit', () => existsSync(path.join(f.state, 'child.pid')) && git(f.worktree, 'log', '--format=%s').stdout.includes('wip before hang'));
  const c = await run(f, 'cancel', 't1');
  assert.equal(c.code, 0, c.all);
  assert.equal(runJson(f, '001-build', 'end.json').outcome, 'cancelled');
  assert.match(git(f.worktree, 'log', '--format=%s').stdout, /wip before hang/);
  assert.equal(existsSync(path.join(f.taskDir, 'run.lock')), false);
}));

// ---- 3. one cap; infrastructure failure ends the drive ------------------------------------------
test('3a. a build infrastructure failure ends the drive with a one-line cause and no Lead; a re-drive re-runs the build, charged (table)', T, async () => {
  const rows = [
    { name: 'upstream, no commit', mode: 'upstream', cause: /upstream/i },
    { name: 'upstream after a commit', mode: 'build-commit-fail', cause: /upstream/i },
    { name: 'build-service refusal, exit 75 (neutral text)', mode: 'refused75', cause: /\b75\b/ },
    { name: 'model access (report first line)', mode: 'model-access', cause: /model access/i },
    { name: 'upstream error in this run\'s session', mode: 'session-error', cause: /upstream/i },
    { name: 'no progress', mode: 'hang', cause: /no.progress/i, extra: ['--no-progress-secs', '2', '--command-wait-secs', '2'] },
  ];
  const got = await each(rows, async (row) => {
    const f = setup([row.mode, 'build-ok', 'review-land'], { lead: ['park'], extra: row.extra ?? [] });
    const d = await run(f, 'drive', 't1');
    return { row, f, d, after: { leads: leadDirs(f), builds: builds(f).length } };
  });
  assert.deepEqual(got.map((g) => g.after), rows.map(() => ({ leads: [], builds: 1 })), `an infrastructure failure goes to no Lead and no automatic re-run:\n${got.map((g) => `--- ${g.row.name}\n${g.d.all}`).join('\n')}`);
  for (const { row, f, d } of got) {
    assert.equal(d.code, 1, d.all);
    const lines = stopLines(d.all);
    assert.equal(lines.length, 1, `${row.name}: one stop line:\n${d.all}`);
    assert.match(lines[0], row.cause, `${row.name}: the stop line names the cause`);
    assert.match(lines[0], /001-build/, `${row.name}: the stop line names the build`);
    assert.match(lines[0], CONTINUE, `${row.name}: the stop line gives the continuation`);
    const d2 = await run(f, 'drive', 't1');
    assert.equal(d2.code, 0, `${row.name}: a re-drive re-runs the build and finishes:\n${d2.all}`);
    assert.deepEqual(leadDirs(f), [], `${row.name}: no Lead on the re-drive either`);
    assert.equal(builds(f).length, 2);
    assert.equal((await status(f)).budget.builds, '2/8', `${row.name}: both builds count against the default cap`);
    const text = (await run(f, 'status', 't1')).out, rep = (await run(f, 'report', 't1')).out;
    assert.match(rep, /budget used: builds 2\/8\b/, `${row.name}: the report counts both builds`);
    assert.doesNotMatch(`${text}\n${rep}`, /\bcharge\b/i, `${row.name}: no build class charges are shown`);
  }
});

test('3b. an infrastructure failure of a Lead-ordered repair build: no second Lead; the re-drive re-runs it with the same Lead instruction', T, () => lane(async () => {
  const f = setup(['build-partial', 'upstream', 'build-fix', 'review-land'], { lead: ['build'] });
  const d = await run(f, 'drive', 't1');
  const lines = stopLines(d.all);
  assert.deepEqual({ leads: leadDirs(f), stop: lines.length === 1 && /002-build/.test(lines[0]) && /upstream/i.test(lines[0]) && CONTINUE.test(lines[0]) },
    { leads: ['001-builder-stopped'], stop: true }, `the failed repair build ends the drive with its own cause (build, upstream, continuation), not a build-failed Lead or the repair guard:\n${d.all}`);
  assert.equal(d.code, 1, d.all);
  assert.equal(builds(f).length, 2);
  assert.match(leadPrompt(f, '001-builder-stopped'), /builds 1\/8/, 'the Lead sees the build count against the default cap of 8');
  const d2 = await run(f, 'drive', 't1');
  assert.equal(builds(f).length >= 3, true, d2.all);
  const rerun = readFileSync(path.join(f.taskDir, 'runs', builds(f)[2], 'instruction.md'), 'utf8');
  assert.match(rerun, /FIX: remove BUG from feature\.txt/, 'the re-run carries the Lead instruction of the failed build');
  assert.deepEqual(leadDirs(f), ['001-builder-stopped'], `no Lead on the re-drive:\n${d2.all}`);
  assert.equal(d2.code, 0, d2.all);
}));

test('3c. every build counts against the cap: infrastructure failures and evidence-only builds are charged', T, async () => {
  const rows = [
    { name: 'two upstream failures', max: 2, modes: ['upstream', 'upstream', 'build-nothing'] },
    { name: 'build, then two evidence-only builds', max: 3, modes: ['build-ok', 'build-nothing', 'build-nothing', 'build-nothing'] },
  ];
  const got = await each(rows, async (row) => {
    const f = setup(row.modes, { extra: ['--max-builds', String(row.max)] });
    for (let i = 0; i < row.max; i++) {
      await run(f, 'build', 't1', ...(i ? ['--message', 'gather the evidence again'] : []), '--wait');
      assert.ok(existsSync(path.join(f.taskDir, 'runs', builds(f)[i] ?? 'none', 'end.json')), `stage: build ${i + 1} ran and ended (${row.name})`);
    }
    const extra = await run(f, 'build', 't1', '--message', 'one more', '--wait');
    return { row, extra, after: { code: extra.code, refused: /budget exhausted/.test(extra.all), builds: (await status(f)).budget.builds } };
  });
  assert.deepEqual(got.map((g) => g.after), rows.map((r) => ({ code: 1, refused: true, builds: `${r.max}/${r.max}` })), `no build is free:\n${got.map((g) => `--- ${g.row.name}\n${g.extra.all}`).join('\n')}`);
});

test('3d. the default cap is 8 builds and 4 reviews, with or without a playbook', T, () => lane(async () => {
  const rows = [['no playbook', []], ['feature', ['--playbook', 'feature', '--done', 'test -f feature.txt']], ['bug-fix', ['--playbook', 'bug-fix', '--done', 'test -f feature.txt']]];
  const got = rows.map(([, extra]) => { const b = JSON.parse(readFileSync(path.join(setup([], { extra }).taskDir, 'task.json'), 'utf8')).budget; return { maxBuilds: b.maxBuilds, maxReviews: b.maxReviews }; });
  assert.deepEqual(got, rows.map(() => ({ maxBuilds: 8, maxReviews: 4 })), `rows: ${rows.map((r) => r[0]).join(', ')}`);
}));

test('3e. an infrastructure failure at a full cap: the re-drive stops with the cap, no Lead and no build', T, () => lane(async () => {
  const f = setup(['upstream', 'build-ok'], { extra: ['--max-builds', '1'] });
  const d = await run(f, 'drive', 't1');
  assert.deepEqual(leadDirs(f), [], `no Lead after the infrastructure failure:\n${d.all}`);
  assert.equal(d.code, 1);
  const d2 = await run(f, 'drive', 't1');
  assert.equal(d2.code, 1, d2.all);
  assert.deepEqual({ leads: leadDirs(f), builds: builds(f).length }, { leads: [], builds: 1 });
  assert.match(d2.all, /budget exhausted \(1\/1\)/);
  assert.match(d2.all, /jstack budget/, 'raising the cap is named as the owner\'s act');
}));

test('C3a (control). an explicit --max-builds / --max-reviews is kept', T, () => lane(async () => {
  const b = JSON.parse(readFileSync(path.join(setup([], { extra: ['--max-builds', '5', '--max-reviews', '2'] }).taskDir, 'task.json'), 'utf8')).budget;
  assert.deepEqual({ maxBuilds: b.maxBuilds, maxReviews: b.maxReviews }, { maxBuilds: 5, maxReviews: 2 });
}));

test('C3b (control). a build that fails for a non-infrastructure reason still goes to the build-failed Lead (table: evidence the predicate must not read)', T, async () => {
  const rows = {
    'exit 3, VERDICT: DONE': { modes: ['exit-nonzero'] },
    'a builder crash with no report (exit 1)': { modes: ['crash'] },
    'upstream words after a non-infrastructure first report line': { modes: ['prose-upstream'] },
    '401 in a tool result of this run': { modes: ['tool-401'] },
    'an earlier build\'s upstream error in the continued session': { modes: ['session-error', 'exit-nonzero'], before: true },
  };
  const got = await each(Object.keys(rows), async (name) => {
    const row = rows[name];
    const f = setup(row.modes, { lead: ['park'] });
    if (row.before) {
      await run(f, 'build', 't1', '--wait');
      await run(f, 'build', 't1', '--message', 'try again', '--wait');
      assert.equal(runJson(f, '002-build').sessionFile, runJson(f, '001-build').sessionFile, 'stage: build 2 continued build 1\'s session');
      assert.equal(outcome(f, '002-build'), 'failed', 'stage: build 2 failed');
    }
    const d = await run(f, 'drive', 't1');
    return { name, leads: leadDirs(f), code: d.code, park: /Lead decided PARK/.test(d.all) };
  });
  assert.deepEqual(got, Object.keys(rows).map((name) => ({ name, leads: ['001-build-failed'], code: 1, park: true })));
});

test('C3c (control). the cap still stops a runaway repair loop', T, () => lane(async () => {
  const f = setup(['build-ok', 'review-sendback', 'build-ok', 'review-sendback', 'build-ok'], { lead: ['build'], extra: ['--max-builds', '2'] });
  const d = await run(f, 'drive', 't1');
  assert.deepEqual({ code: d.code, builds: builds(f).length, reviews: reviews(f).length, leads: leadDirs(f) }, { code: 1, builds: 2, reviews: 2, leads: ['001-send-back'] }, d.all);
  assert.match(d.all, /repair budget exhausted/);
}));

// ---- 4. reviews ---------------------------------------------------------------------------------
test('4a. after the two-failed-reviews stop, each re-drive runs exactly one fresh review at the same tip, without a new commit', T, () => lane(async () => {
  const f = setup(['build-ok', 'exit-nonzero', 'exit-nonzero', 'exit-nonzero', 'review-land']);
  const d1 = await run(f, 'drive', 't1');
  assert.equal(reviews(f).length, 2, `stage: two failed reviews:\n${d1.all}`);
  assert.match(stopLines(d1.all).join('\n'), /did not complete twice in a row/, 'stage: the stop after two failed reviews');
  const tip = git(f.worktree, 'rev-parse', 'HEAD').stdout.trim();
  const d2 = await run(f, 'drive', 't1');
  assert.equal(reviews(f).length, 3, `a re-drive after the stop runs one fresh review at ${tip.slice(0, 12)}:\n${d2.all}`);
  assert.equal(runJson(f, reviews(f)[2]).revision, tip);
  assert.equal(d2.code, 1, d2.all);
  const l2 = stopLines(d2.all);
  assert.equal(l2.length, 1, d2.all);
  assert.match(l2[0], /did not complete/, 'the re-drive\'s failed review stops again at once (not a second review)');
  assert.match(l2[0], CONTINUE);
  const d3 = await run(f, 'drive', 't1');
  assert.equal(reviews(f).length, 4, d3.all);
  assert.equal(d3.code, 0, d3.all);
  assert.equal(builds(f).length, 1, 'no build was needed to get a new review');
  assert.equal(git(f.worktree, 'rev-parse', 'HEAD').stdout.trim(), tip);
}));

test('4c. after drive\'s two-failed-reviews stop, a hand-run `jstack review --wait` is admitted at the same tip', T, () => lane(async () => {
  const f = setup(['build-ok', 'exit-nonzero', 'exit-nonzero', 'review-land']);
  const d1 = await run(f, 'drive', 't1');
  assert.equal(reviews(f).length, 2, `stage: two failed reviews:\n${d1.all}`);
  const tip = git(f.worktree, 'rev-parse', 'HEAD').stdout.trim();
  const r = await run(f, 'review', 't1', '--wait');
  assert.deepEqual({ code: r.code, reviews: reviews(f).length }, { code: 0, reviews: 3 }, `the hand-run review is not refused:\n${r.all}`);
  assert.equal(runJson(f, reviews(f)[2]).revision, tip);
  assert.equal(runJson(f, reviews(f)[2], 'end.json').verdict, 'LAND');
  assert.equal(builds(f).length, 1);
}));

test('C4a (control). two failed reviews in a row still stop the drive, with no third review', T, () => lane(async () => {
  const f = setup(['build-ok', 'exit-nonzero', 'exit-nonzero', 'review-land']);
  const d = await run(f, 'drive', 't1');
  assert.deepEqual({ code: d.code, reviews: reviews(f).length, calls: calls(f).length }, { code: 1, reviews: 2, calls: 3 }, d.all);
  assert.match(stopLines(d.all).join('\n'), /did not complete twice in a row/);
}));

test('4b. images the next reviewer and the Lead are pointed at are bounded by code, keep their content, and the rest are named as omitted (table: big, many, huge only)', T, async () => {
  const rows = [
    { name: 'big', opts: { mustList: ['shotA.png', 'shotB.png', 'shotC.png', 'padA.png', 'strip.png', 'small1.png', 'small2.png'], mustOmit: ['shotD.png', 'photoE.jpg', 'palF.png', 'deepG.png', 'lacedH.png'] } },
    { name: 'many', opts: { listedExactly: ['m01.png', 'm02.png', 'm03.png', 'm04.png', 'm05.png', 'm06.png', 'm07.png', 'm08.png'] } },
    { name: 'huge', opts: { mustOmit: ['hugeX.png'] } },
  ];
  const got = await each(rows, async (row) => {
    const set = shots(row.name);
    const f = setup(['build-ok', 'review-shots', 'build-fix', 'review-land'], { lead: ['build'], env: { S3B_SHOTS: set.dir } });
    const d = await run(f, 'drive', 't1');
    const lead = leadDirs(f).find((n) => n.endsWith('send-back'));
    const confirm = reviews(f)[1];
    if (!lead || !confirm) throw new Error(`stage (${row.name}): no send-back Lead or no confirmation review:\n${d.all}`);
    const leadText = leadPrompt(f, lead), reviewText = readFileSync(path.join(f.taskDir, 'runs', confirm, 'review-prompt.md'), 'utf8');
    return { row, f, d, set, reviewText, audit: { lead: auditImages(leadText, set, row.opts), review: auditImages(reviewText, set, row.opts) } };
  });
  assert.deepEqual(got.map((g) => ({ row: g.row.name, ...g.audit })), rows.map((r) => ({ row: r.name, lead: [], review: [] })), 'kept images are bounded, faithful and accounted for before an agent is pointed at them');
  for (const { row, f, d, set, reviewText } of got) {
    assert.equal(d.code, 0, `${row.name}: ${d.all}`);
    if (row.name === 'big') assert.match(reviewText, /-> `jstack-repro\/check\.mjs`/, 'non-image kept files are listed as before');
    const first = reviews(f)[0];
    const changed = Object.entries(set.meta).filter(([, m]) => m.bytes.length <= KEPT_IMAGE_LIMIT)
      .filter(([n, m]) => { const p = path.join(f.taskDir, 'runs', first, 'evidence', 'jstack-repro', n); return !existsSync(p) || sha(readFileSync(p)) !== sha(m.bytes); }).map(([n]) => n);
    assert.deepEqual(changed, [], `${row.name}: every kept original stays byte-identical in the review record`);
  }
});

test('C4b (control). a review that kept only small images: the next prompts list them unchanged and omit nothing', T, () => lane(async () => {
  const set = shots('small');
  const f = setup(['build-ok', 'review-shots', 'build-fix', 'review-land'], { lead: ['build'], env: { S3B_SHOTS: set.dir } });
  const d = await run(f, 'drive', 't1');
  assert.equal(d.code, 0, d.all);
  const lead = leadPrompt(f, leadDirs(f).find((n) => n.endsWith('send-back')));
  const review = readFileSync(path.join(f.taskDir, 'runs', reviews(f)[1], 'review-prompt.md'), 'utf8');
  const opts = { mustList: ['small1.png', 'small2.png'] };
  assert.deepEqual({ lead: auditImages(lead, set, opts), review: auditImages(review, set, opts) }, { lead: [], review: [] });
  for (const text of [lead, review]) {
    assert.match(text, /-> `jstack-repro\/check\.mjs`/);
    assert.deepEqual(text.split('\n').filter((l) => l.includes('jstack-repro/') && /omitted/i.test(l)), [], 'no kept file is named as omitted');
  }
}));

// ---- 5. a passing re-check after a failed, commit-less build opens review ------------------------
const redCheck = (dir) => `test -f feature.txt && test ! -e ${dir}/red`;
test('5. after a build that failed without a commit, a passing check recorded later at the same tip opens review; drive reviews (defect 5; table: infrastructure, other failure)', T, async () => {
  const rows = ['upstream', 'exit-nonzero'];
  const got = await each(rows, async (mode) => {
    const dir = tmp('s3b-red-');
    const f = setup(['build-ok', mode, 'review-land'], { checks: [redCheck(dir)] });
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0, 'stage: build 1');
    await run(f, 'build', 't1', '--message', 'continue', '--wait');
    assert.equal(outcome(f, '002-build'), 'failed', `stage: build 2 failed (${mode})`);
    const c = await run(f, 'check', 't1');
    assert.equal(c.code, 0, `stage: the approved re-check passes: ${c.all}`);
    const st = await status(f);
    return { mode, f, state: st.state, next: st.next };
  });
  assert.deepEqual(got.map((g) => ({ mode: g.mode, state: g.state })), rows.map((mode) => ({ mode, state: 'ready-for-review' })), `a passing check after the commit-less failed build makes the tip reviewable:\n${got.map((g) => `${g.mode}: ${g.state} — ${g.next}`).join('\n')}`);
  for (const { mode, f } of got) {
    const d = await run(f, 'drive', 't1');
    assert.deepEqual({ code: d.code, leads: leadDirs(f), reviews: reviews(f).length, builds: builds(f).length }, { code: 0, leads: [], reviews: 1, builds: 2 }, `${mode}: ${d.all}`);
  }
});

test('C5 (control). without a passing check recorded after the failed build at its unchanged tip, the state stays failed', T, async () => {
  const rows = {
    'no re-check': async () => {},
    're-check fails': async (f, dir) => { writeFileSync(path.join(dir, 'red'), ''); assert.equal((await run(f, 'check', 't1')).code, 1); },
    'pass recorded before the failed build': async () => {},
    'failed build had committed': async (f) => { assert.equal((await run(f, 'check', 't1')).code, 0); },
  };
  const got = await each(Object.keys(rows), async (name) => {
    const dir = tmp('s3b-red-');
    const f = setup(['build-ok', name === 'failed build had committed' ? 'commit-crash' : 'upstream'], { checks: [redCheck(dir)] });
    assert.equal((await run(f, 'build', 't1', '--wait')).code, 0);
    if (name === 'pass recorded before the failed build') assert.equal((await run(f, 'check', 't1')).code, 0);
    await run(f, 'build', 't1', '--message', 'continue', '--wait');
    assert.equal(outcome(f, '002-build'), 'failed', `stage: build 2 failed (${name})`);
    await rows[name](f, dir);
    return [name, (await status(f)).state];
  });
  assert.deepEqual(Object.fromEntries(got), Object.fromEntries(Object.keys(rows).map((k) => [k, 'failed'])));
});

// ---- 6. row tasks (controls only) ---------------------------------------------------------------
const PLAN = `# Plan

| id | repository | goal line | done check | depends on | rests on | promises |
|---|---|---|---|---|---|---|
| A | /repo | a | a test | none | no external data | none |
| B | /repo | b | b test | none | no external data | none |
| C | /repo | c | c test | none | no external data | none |

## Outcomes

| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Do a. | launch; a | sh a | front | A |
| O2 | Do b. | launch; b | sh b | front | B |
| O3 | Do c. | launch; c | sh c | front | C |
`;
const rowBrief = (o, w) => `# Row\n\n## Purpose\nAdd feature.txt.\n\n## Outcomes\n- ${o}: "${w}" Journey: launch.\n`;
test('C6 (control). a never-built row task is replaced on its row; a built twin, or a never-built twin whose branch moved by hand, still refuses; a superseded task refuses work and a malformed marker throws naming its file', T, () => lane(async () => {
  const plan = path.join(tmp('s3b-plan-'), 'plan.md');
  writeFileSync(plan, PLAN);
  const f = setup(['build-ok'], { extra: ['--plan', plan, '--row', 'A'], brief: rowBrief('O1', 'Do a.') });
  const briefs = { A: ['O1', 'Do a.'], B: ['O2', 'Do b.'], C: ['O3', 'Do c.'] };
  for (const [row, [o, w]] of Object.entries(briefs)) writeFileSync(path.join(f.root, `${row}.md`), rowBrief(o, w));
  const start = (id, row) => run(f, 'start', '--playbook', 'none', '--repo', f.repo, '--brief', path.join(f.root, `${row}.md`), '--id', id, '--no-data', 'fixture', '--no-harm', 'fixture', '--check', 'test -f feature.txt', '--plan', plan, '--row', row);
  const s2 = await start('t2', 'A');
  assert.equal(s2.code, 0, s2.all);
  assert.match(s2.all, /supersedes proj\/t1 \(never built\)/);
  assert.equal(JSON.parse((await run(f, 'status', 'proj/t1', '--json')).out).state, 'superseded');
  const mutate = await run(f, 'build', 'proj/t1', '--message', 'x');
  assert.notEqual(mutate.code, 0, mutate.all);
  assert.match(mutate.all, /superseded by proj\/t2/);
  // A built twin refuses.
  assert.equal((await start('t3', 'B')).code, 0);
  assert.equal((await run(f, 'build', 'proj/t3', '--wait')).code, 0);
  const s4 = await start('t4', 'B');
  assert.equal(s4.code, 1, s4.all);
  assert.match(s4.all, /t3 .*has not landed/);
  // A never-built twin whose branch moved by hand refuses (its commits would be orphaned).
  assert.equal((await start('t5', 'C')).code, 0);
  const wt5 = path.join(f.root, 'worktrees', 'proj', 't5');
  writeFileSync(path.join(wt5, 'hand.txt'), 'owner work\n');
  execFileSync('git', ['add', 'hand.txt'], { cwd: wt5 }); execFileSync('git', ['commit', '-q', '-m', 'by hand'], { cwd: wt5, env: f.env });
  const s6 = await start('t6', 'C');
  assert.equal(s6.code, 1, s6.all);
  assert.match(s6.all, /t5 .*has not landed/);
  // A malformed marker is not read as "not superseded": it throws naming the file.
  const marker = path.join(f.taskDir, 'superseded.json');
  writeFileSync(marker, JSON.stringify({ by: 'proj/t2' }));
  const bad = await run(f, 'drive', 'proj/t1');
  assert.notEqual(bad.code, 0, bad.all);
  assert.ok(bad.all.includes(marker) && /invalid superseded\.json/.test(bad.all), bad.all);
}));

// ---- harness ------------------------------------------------------------------------------------
test('H (harness). teardown kills a fixture\'s detached supervisor and builder even without jstack cancel', T, () => lane(async () => {
  const f = setup(['hang']);
  assert.equal((await run(f, 'build', 't1')).code, 0);
  const pids = await waitFor('builder running', () => { try { const r = runJson(f, '001-build'); return r.childPid && r.supervisorPid ? [r.supervisorPid, r.childPid] : null; } catch { return null; } });
  assert.deepEqual(pids.map(alive), [true, true], 'stage: both alive');
  teardown(f, { cancel: false });
  await waitFor('processes gone', () => pids.every((p) => !alive(p)), 10000);
}));

});
