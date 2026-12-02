#!/usr/bin/env node
// Origin: owner request 2026-12-02: "jstack ... is too slow ... most of it re-running the same test suite over and
// over." Recorded: `npm test` took 143-184 s per run on this machine (check records of the base-merge and
// run-summary tasks). Done check for task suite-once: `npm test` passes within the limit (seconds, default 60).
import { spawn } from 'node:child_process';
const limit = Number(process.argv[2] ?? 60);
const started = Date.now();
const child = spawn('npm', ['test'], { stdio: 'inherit', detached: true });
const timer = setTimeout(() => { console.error(`suite-time: npm test still running after ${limit}s`); try { process.kill(-child.pid, 'SIGKILL'); } catch {} process.exit(1); }, limit * 1000);
child.on('close', (code) => {
  clearTimeout(timer);
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.error(`suite-time: npm test exit ${code} in ${secs}s (limit ${limit}s)`);
  process.exit(code === 0 ? 0 : 1);
});
