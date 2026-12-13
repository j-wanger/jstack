#!/usr/bin/env node
// Fake `claude -p` for Lead seam tests. Modes come from FAKE_LEAD_MODES (comma list, consumed in
// order via a counter in FAKE_PI_STATE). Records each call's args and cwd.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

const args = process.argv.slice(2);
const prompt = readFileSync(0, 'utf8');
const state = process.env.FAKE_PI_STATE;
const counterFile = path.join(state, 'lead-counter');
const n = existsSync(counterFile) ? Number(readFileSync(counterFile, 'utf8')) : 0;
writeFileSync(counterFile, String(n + 1));
const modes = (process.env.FAKE_LEAD_MODES || 'park').split(',');
const mode = modes[n] ?? modes.at(-1);
appendFileSync(path.join(state, 'lead-calls.jsonl'), `${JSON.stringify({ n, mode, cwd: process.cwd(), args, prompt, role: process.env.JSTACK_ROLE })}\n`);

const out = {
  'repair-four': [1, 2, 3, 4].map(n => `FIX MUST ${n}: repair item ${n}`).join('\n') + '\nBasis: brief.\nDECISION: BUILD',
  build: 'FIX: remove BUG from feature.txt (feature.txt:1).\nSTRIKE: the suggested regression suite has no origin under the machinery rule.\nBasis: brief acceptance; machinery rule.\nDECISION: BUILD',
  review: 'DISPUTE MUST 1: the input it needs cannot occur in this project.\nBasis: brief scope.\nDECISION: REVIEW',
  park: 'Question for the owner: may the change delete files outside the worktree?\nPick: no.\nBasis: level A (delete outside the worktree).\nDECISION: PARK',
  questions: 'Q1: Can an interrupt between the two writes leave feature.txt half-written?\nBasis: brief threat model.\nDECISION: REVIEW',
  garbage: 'Looks fine to me.',
}[mode];
console.log(out);
