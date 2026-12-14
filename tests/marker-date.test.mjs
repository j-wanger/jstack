// Origin: historical H-1 review, marker-date.mjs. Only the marker timestamp varies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveStatus } from '../lib/status.mjs';

function marker(t) {
  const dir = mkdtempSync(join(tmpdir(), 'marker-date-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const paths = { superseded: join(dir, 'superseded.json'), events: join(dir, 'events.jsonl') };
  const record = { project: 'proj', id: 'old', baseRev: 'abc' };
  return {
    file: paths.superseded,
    status(at) {
      writeFileSync(paths.superseded, JSON.stringify({ by: 'proj/new', at, baseRev: record.baseRev }));
      return deriveStatus({ paths, record });
    },
  };
}

test('a supersession marker rejects nonexistent calendar dates and names the file', t => {
  const { file, status } = marker(t);
  for (const at of ['2025-02-29T12:00:00.000Z', '1900-02-29T10:15:00Z', '2024-02-30T00:00:00Z',
    '2026-04-31T11:02:00.123456Z', '2026-13-01T00:00:00Z', '2026-01-01T00:00:00+00:00']) {
    assert.throws(() => status(at), e => e.message.includes(`invalid superseded.json ${file}: at`), at);
  }
});

test('valid UTC marker dates preserve leap days, fractional seconds and end of day', t => {
  const { status } = marker(t);
  for (const at of ['2024-02-29T12:00:00.000Z', '2000-02-29T23:59:59Z', '2026-04-30T00:00:00.1Z',
    '2026-01-31T11:02:00.123456Z', '2026-12-31T24:00:00Z']) {
    assert.equal(status(at).state, 'superseded', at);
  }
});
