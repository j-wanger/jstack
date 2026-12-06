#!/usr/bin/env node
// Fake builder for the B2-5 done check. Modes from B25_MODES (comma list, one per build, by a counter in B25_STATE).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
const args = process.argv.slice(2);
const session = args[args.indexOf('--session') + 1];
mkdirSync(path.dirname(session), { recursive: true });
const line = (o) => appendFileSync(session, `${JSON.stringify({ type: 'message', timestamp: new Date().toISOString(), ...o })}\n`);
line({ message: { role: 'system', sections: { preamble: 'fake' } } });
const counter = path.join(process.env.B25_STATE, 'b25-counter');
const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
writeFileSync(counter, String(n + 1));
const mode = process.env.B25_MODES.split(',')[n];
const g = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const commit = (file, text, msg) => { writeFileSync(file, text); g('add', '--', file); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
switch (mode) {
  case 'infra': // the model upstream fails before any work: like run 6b P7 builds 012/013
    line({ message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Model upstream failed' } });
    console.log('Model upstream failed'); process.exit(3);
  case 'partial': // commits, then makes no progress until the watchdog stops it
    commit('feature.txt', 'partial\n', 'partial work'); await sleep(120000); break;
  case 'repair': { const sha = commit('feature.txt', 'fixed\n', 'real repair'); console.log(`VERDICT: DONE\ncommit ${sha}`); break; }
  case 'ff-base-then-infra': // brings in base history only, then the model fails
    g('merge', '-q', '--ff-only', 'main');
    line({ message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Model upstream failed' } });
    console.log('Model upstream failed'); process.exit(3);
  case 'evidence': console.log('VERDICT: DONE\nRan the checks again; nothing to change.'); break;
}
