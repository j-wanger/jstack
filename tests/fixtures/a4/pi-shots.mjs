#!/usr/bin/env node
// Wraps the checkout's fake pi. For a review, first leaves three screenshots in jstack-repro/: one named with
// the reviewed revision's short hash (fresh), one with another hash (stale), one with no hash (unknown).
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
if (process.env.JSTACK_ROLE === 'reviewer') {
  const head = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
  mkdirSync('jstack-repro', { recursive: true });
  writeFileSync(`jstack-repro/edit-${head}.png`, 'png');
  writeFileSync('jstack-repro/edit-0badc0d.png', 'png');
  writeFileSync('jstack-repro/notes.png', 'png');
}
const r = spawnSync(process.execPath, [process.env.A4_FAKE, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
