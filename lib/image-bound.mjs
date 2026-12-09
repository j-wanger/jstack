// Bound the images an agent is pointed at: PNGs (8-bit RGB/RGBA, non-interlaced) over the per-image
// limit are downscaled with node:zlib only; anything else over it is omitted with a note.
import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';

export const PER_IMAGE_BYTES = 1024 * 1024;
export const TOTAL_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_PIXELS = 16 * 1024 * 1024;
export const IMAGE = /\.(png|jpe?g|gif|webp|heic)$/i;
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
// Node 22.0 has no zlib.crc32.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ b) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function decode(buf) {
  if (!buf.subarray(0, 8).equals(SIG)) return null;
  let off = 8, ihdr = null; const idat = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('latin1', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (off + 12 + len > buf.length || crc32(buf.subarray(off + 4, off + 8 + len)) !== buf.readUInt32BE(off + 8 + len)) return null;
    if (type === 'IHDR' && (off !== 8 || len !== 13)) return null;
    if (type === 'IHDR') ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], color: data[9], interlace: data[12] };
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (!ihdr || !ihdr.w || !ihdr.h || ihdr.w * ihdr.h > MAX_PIXELS || ihdr.depth !== 8 || ihdr.interlace || ![2, 6].includes(ihdr.color)) return null;
  const ch = ihdr.color === 6 ? 4 : 3, stride = ihdr.w * ch;
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * ihdr.h });
  if (!ihdr.w || !ihdr.h || raw.length !== (stride + 1) * ihdr.h) return null;
  const pix = Buffer.alloc(stride * ihdr.h);
  for (let y = 0; y < ihdr.h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride, up = row - stride;
    if (f > 4) return null;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i], a = i >= ch ? pix[row + i - ch] : 0, b = y ? pix[up + i] : 0, c = y && i >= ch ? pix[up + i - ch] : 0;
      let v;
      if (f === 0) v = x; else if (f === 1) v = x + a; else if (f === 2) v = x + b; else if (f === 3) v = x + ((a + b) >> 1);
      else { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      pix[row + i] = v & 255;
    }
  }
  return { w: ihdr.w, h: ihdr.h, ch, pix };
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
function encode({ w, h, ch, pix }) {
  const stride = w * ch, raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) pix.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = ch === 4 ? 6 : 2;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function shrink({ w, h, ch, pix }, longSide) {
  const scale = longSide / Math.max(w, h);
  const W = Math.max(1, Math.round(w * scale)), H = Math.max(1, Math.round(h * scale));
  const out = Buffer.alloc(W * H * ch);
  // Partition the entire source into boxes, including its last row and column (no crop).
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const x0 = Math.floor(x * w / W), x1 = Math.floor((x + 1) * w / W);
    const y0 = Math.floor(y * h / H), y1 = Math.floor((y + 1) * h / H);
    for (let c = 0; c < ch; c++) {
      let sum = 0;
      for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) sum += pix[(sy * w + sx) * ch + c];
      out[(y * W + x) * ch + c] = Math.round(sum / ((x1 - x0) * (y1 - y0)));
    }
  }
  return { w: W, h: H, ch, pix: out };
}

/** The file to show for an image: itself if small, a downscaled PNG copy at `out`, or { omitted }. */
export function boundImage(file, out) {
  let size, original;
  try {
    size = statSync(file).size;
    original = readFileSync(file);
  } catch (error) {
    // Preserve the filesystem cause and filename; drive adds this stop's continuation.
    error.keptImageOriginal = file;
    throw error;
  }
  if (size <= PER_IMAGE_BYTES) return { file, bytes: size };
  // Bound by pixels before any inflate, not by the compressed file's size.
  if (/\.png$/i.test(file) && original.length >= 24 && original.toString('latin1', 12, 16) === 'IHDR') {
    const w = original.readUInt32BE(16), h = original.readUInt32BE(20);
    if (w * h > MAX_PIXELS) return { omitted: `${w}x${h} pixels, over the ${MAX_PIXELS}-pixel limit` };
  }
  let img = null;
  try { if (/\.png$/i.test(file)) img = decode(original); }
  catch { return { omitted: `${size} bytes; invalid or unsupported PNG` }; }
  if (!img) return { omitted: `${size} bytes, over ${PER_IMAGE_BYTES} and not a PNG this code can downscale` };
  const L = Math.max(img.w, img.h), minimum = Math.min(400, L);
  for (let side = L; ; side = Math.max(minimum, Math.floor(side * 0.85))) {
    const png = encode(shrink(img, side));
    if (png.length <= PER_IMAGE_BYTES) {
      mkdirSync(path.dirname(out), { recursive: true });
      const temp = `${out}.${randomUUID()}.tmp`;
      writeFileSync(temp, png);
      renameSync(temp, out);
      return { file: out, bytes: png.length, downscaled: true };
    }
    if (side === minimum) break;
  }
  return { omitted: `${size} bytes; still over the limit after downscaling` };
}
