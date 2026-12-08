// jstack-artifact/1: checked records, repeated twice; no partial artifact is published.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import * as path from 'node:path';

const PREFIX = 'jstack-artifact/1';
const CHUNK = 225;
const DECIMAL = /^(0|[1-9]\d*)$/;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const check = (body) => sha(body).slice(0, 16);

export function validateArtifactTag(tag) {
  if (typeof tag !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(tag)) {
    throw new Error('artifact tag must be 1-40 characters from [A-Za-z0-9._-]');
  }
}

export function emitArtifact(file, tag) {
  validateArtifactTag(tag);
  const bytes = readFileSync(file);
  const n = Math.ceil(bytes.length / CHUNK);
  const head = `${PREFIX} ${tag} head ${n} ${bytes.length} ${sha(bytes)}`;
  const send = (body) => {
    const line = Buffer.from(`${body} ${check(body)}\n`, 'ascii');
    // One syscall per line: neither buffered print nor multiple writes of one record.
    if (writeSync(1, line) !== line.length) throw new Error('short artifact stdout write');
  };
  for (let pass = 0; pass < 2; pass++) {
    send(head);
    for (let k = 0; k < n; k++) {
      send(`${PREFIX} ${tag} ${k} ${bytes.subarray(k * CHUNK, (k + 1) * CHUNK).toString('base64')}`);
    }
  }
}

export class ArtifactTransportError extends Error {
  constructor(message) { super(message); this.name = 'ArtifactTransportError'; }
}

function recover(bytes, tag) {
  const marker = `${PREFIX} ${tag} `;
  const start = `${PREFIX} `;
  const heads = new Map();
  const parts = new Map();
  let seen = false;
  let conflict = false;
  // Scan each line and each marker once, including multiple records spliced onto one line.
  for (const line of bytes.toString('utf8').split('\n')) {
    let at = line.indexOf(start);
    while (at !== -1) {
      const next = line.indexOf(start, at + start.length);
      const record = line.slice(at, next === -1 ? line.length : next).trimEnd();
      at = next;
      if (!record.startsWith(marker)) continue;
      seen = true;
      const cut = record.lastIndexOf(' ');
      const body = record.slice(0, cut);
      if (check(body) !== record.slice(cut + 1)) continue;
      const fields = body.slice(marker.length).split(' ');
      if (fields[0] === 'head' && fields.length === 4 &&
          DECIMAL.test(fields[1]) && DECIMAL.test(fields[2]) && /^[a-f0-9]{64}$/.test(fields[3]) &&
          Number.isSafeInteger(Number(fields[1])) && Number.isSafeInteger(Number(fields[2]))) {
        heads.set(fields.slice(1).join(' '), { n: Number(fields[1]), size: Number(fields[2]), digest: fields[3] });
      } else if (fields.length === 2 && DECIMAL.test(fields[0]) && Number.isSafeInteger(Number(fields[0]))) {
        const k = Number(fields[0]);
        const payload = fields[1];
        const part = Buffer.from(payload, 'base64');
        if (!part.length || part.length > CHUNK || part.toString('base64') !== payload) continue;
        if (parts.has(k) && !parts.get(k).equals(part)) conflict = true;
        else parts.set(k, part);
      }
    }
  }
  const fail = (reason) => { throw new ArtifactTransportError(reason); };
  if (!seen) fail('no line for the tag');
  if (!heads.size) fail('no intact header');
  if (heads.size !== 1) fail('different headers: tag emitted more than once with different content');
  const { n, size, digest } = heads.values().next().value;
  if (n !== Math.ceil(size / CHUNK)) fail('header size and chunk count mismatch');
  if (conflict) fail('different content for the same chunk: tag emitted more than once');
  for (const k of parts.keys()) if (k >= n) fail(`chunk index ${k} outside header chunk count ${n}`);
  const missing = [];
  const ordered = [];
  for (let k = 0; k < n; k++) {
    if (!parts.has(k)) missing.push(k);
    else ordered.push(parts.get(k));
  }
  if (missing.length) fail(`missing chunks: ${missing.join(', ')}`);
  if (ordered.some((part, k) => part.length !== Math.min(CHUNK, size - k * CHUNK))) fail('chunk size mismatch');
  const result = Buffer.concat(ordered);
  if (result.length !== size) fail(`size mismatch: expected ${size}, got ${result.length}`);
  if (sha(result) !== digest) fail('whole-file SHA-256 mismatch');
  return result;
}

function keepFailedLog(bytes, output) {
  const stem = `${path.resolve(output)}.${new Date().toISOString().replace(/[:.]/g, '-')}`;
  for (let i = 0; ; i++) {
    const kept = `${stem}${i ? `-${i}` : ''}.failed.log`;
    try { writeFileSync(kept, bytes, { flag: 'wx' }); return kept; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
}

export function decodeArtifact(log, tag, output) {
  validateArtifactTag(tag);
  // stat follows symlinks; device + inode also catches hard links and path aliases.
  const source = statSync(log, { bigint: true });
  const destination = statSync(output, { bigint: true, throwIfNoEntry: false });
  if (destination && source.dev === destination.dev && source.ino === destination.ino) {
    throw new Error(`artifact decode source log "${log}" and output "${output}" name the same file`);
  }
  const bytes = readFileSync(log);
  let result;
  try { result = recover(bytes, tag); }
  catch (error) {
    if (!(error instanceof ArtifactTransportError)) throw error;
    try {
      const kept = keepFailedLog(bytes, output);
      throw new ArtifactTransportError(`artifact ${tag}: ${error.message}; log kept at ${kept}`);
    } catch (keepError) {
      if (keepError instanceof ArtifactTransportError) throw keepError;
      throw new ArtifactTransportError(`artifact ${tag}: ${error.message}; failed to keep log beside ${path.resolve(output)}: ${keepError.message}`);
    }
  }
  const temp = path.join(path.dirname(path.resolve(output)), `.${path.basename(output)}.${randomUUID()}.tmp`);
  let owned = false;
  try {
    const fd = openSync(temp, 'wx');
    owned = true;
    try { writeFileSync(fd, result); } finally { closeSync(fd); }
    renameSync(temp, output);
    owned = false;
  } finally {
    if (owned) unlinkSync(temp);
  }
}
