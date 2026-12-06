#!/usr/bin/env node
// Fake builder for the B2-2 done check. Behaviour from B22_MODE. Writes a session file like pi.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import * as path from 'node:path';
const args = process.argv.slice(2);
const session = args[args.indexOf('--session') + 1];
mkdirSync(path.dirname(session), { recursive: true });
const line = (o) => appendFileSync(session, `${JSON.stringify({ type: 'message', timestamp: new Date().toISOString(), ...o })}\n`);
line({ message: { role: 'system', sections: { preamble: 'fake' } } });
const g = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const commit = (file, text, msg) => { writeFileSync(file, text); g('add', '--', file); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const child = (secs) => new Promise((r) => { const k = spawn('sleep', [String(secs)], { stdio: 'ignore', detached: true }); writeFileSync(path.join(process.env.B22_STATE, 'child.pid'), String(k.pid)); k.on('exit', r); });
const done = (sha) => { console.log(`VERDICT: DONE\ncommit ${sha}`); process.exit(0); };
switch (process.env.B22_MODE) {
  case 'commits': { let sha; for (let i = 0; i < 10; i++) { sha = commit('feature.txt', `step ${i}\n`, `step ${i}`); await sleep(700); } done(sha); break; }
  case 'edits': { for (let i = 0; i < 10; i++) { writeFileSync('feature.txt', `draft ${i}\n`); await sleep(700); } done(commit('feature.txt', 'final\n', 'final')); break; }
  case 'busy': {
    commit('feature.txt', 'kept commit\n', 'kept commit');
    writeFileSync('scratch.txt', 'kept uncommitted\n');
    const end = Date.now() + 120000;
    while (Date.now() < end) { const t = Date.now() + 250; while (Date.now() < t) { /* burn CPU */ } line({ message: { role: 'assistant', content: [{ type: 'text', text: 'thinking...' }] } }); await sleep(50); }
    break;
  }
  case 'waiting-child': { await child(6); done(commit('feature.txt', 'after job\n', 'after job')); break; }
  case 'child-then-idle': { commit('feature.txt', 'before job\n', 'before job'); await child(1.5); await sleep(120000); break; }
  case 'child-outlives': { await child(120); break; }
}
