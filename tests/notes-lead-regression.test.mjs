// Origin: B2-1 review 002-review, builder/seat/legacy probes in jstack-repro/notes.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';
import { standingCall } from '../lib/lead.mjs';

for (const source of ['builder', 'seat']) {
  test(`${source} decision retains PARK but is still delivered to the next Lead`, { timeout: 180000 }, () => {
    const f = fixture(['build-bug', 'review-sendback'], { lead: ['park', 'park'] });
    f.nana('drive', 't1');
    assert.equal(f.leadCalls().length, 1);
    const text = `${source} says to reconsider`;
    assert.equal(f.nana('note', 't1', '--kind', 'decision', '--source', `${source} 2026-12-06`, text).code, 0);
    f.nana('drive', 't1');
    assert.equal(f.leadCalls().length, 1, 'non-owner decision must retain PARK');
    assert.equal(f.nana('note', 't1', '--kind', 'decision', '--source', 'owner 2026-12-06', 'Please reconsider').code, 0);
    f.nana('drive', 't1');
    assert.equal(f.leadCalls().length, 2, 'owner decision gets a fresh Lead');
    const prompt = f.leadCalls()[1].args[1];
    const line = prompt.split('\n').find((l) => l.includes(text));
    assert.match(line, /"kind":"decision"/);
    assert.ok(line.includes(`"source":"${source} 2026-12-06"`));
    assert.equal(prompt.split(text).length - 1, 1);
    f.nana('drive', 't1');
    assert.equal(f.leadCalls().length, 2, 'the owner decision refreshes only once');
  });
}

test('legacy PARK retains earlier decisions and refreshes only for a later owner decision', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'notes-legacy-'));
  const paths = { dir, notes: path.join(dir, 'notes.jsonl') };
  const last = { at: '2026-12-06T12:00:00.000Z', by: 'lead', tip: 'abc', stop: 'send-back', decision: 'PARK' };
  writeFileSync(path.join(dir, 'decisions.jsonl'), `${JSON.stringify(last)}\n`);
  assert.equal(standingCall(paths, last.tip, last.stop)?.decision, 'PARK', 'missing notes file retains PARK');
  const notes = [{ at: '2026-12-06T11:00:00.000Z', kind: 'decision', source: 'owner 2026-12-06', text: 'Earlier approval' }];
  const save = () => writeFileSync(paths.notes, notes.map((n) => JSON.stringify(n)).join('\n') + '\n');
  save();
  assert.equal(standingCall(paths, last.tip, last.stop)?.decision, 'PARK', 'earlier owner decision is not new input');
  for (const kind of ['observation', 'proposal', 'question']) {
    notes.push({ at: '2026-12-06T13:00:00.000Z', kind, source: 'owner 2026-12-06', text: 'Context only' });
  }
  for (const source of ['builder', 'seat']) {
    notes.push({ at: '2026-12-06T13:00:00.000Z', kind: 'decision', source, text: 'Non-owner decision' });
  }
  save();
  assert.equal(standingCall(paths, last.tip, last.stop)?.decision, 'PARK', 'later context and non-owner decisions retain PARK');
  notes.push({ at: '2026-12-06T13:00:00.000Z', kind: 'decision', source: 'owner 2026-12-06', text: 'New owner decision' });
  save();
  assert.equal(standingCall(paths, last.tip, last.stop), null, 'later owner decision requests a fresh Lead');
});
