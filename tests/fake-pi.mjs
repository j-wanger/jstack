#!/usr/bin/env node
// Fake pi for seam tests. Modes come from FAKE_PI_MODES (comma list, consumed in order via a
// counter in FAKE_PI_STATE). Writes a session file with a system message like real pi.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import * as path from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const state = process.env.FAKE_PI_STATE;
const counterFile = path.join(state, 'counter');
const n = existsSync(counterFile) ? Number(readFileSync(counterFile, 'utf8')) : 0;
writeFileSync(counterFile, String(n + 1));
const modes = (process.env.FAKE_PI_MODES || '').split(',');
const mode = modes[n] ?? modes.at(-1);
appendFileSync(path.join(state, 'calls.jsonl'), `${JSON.stringify({ n, mode, cwd: process.cwd(), args, role: process.env.JSTACK_ROLE, ghToken: process.env.GH_TOKEN ?? null })}\n`);

const session = opt('--session');
if (session) {
  mkdirSync(path.dirname(session), { recursive: true });
  const appended = args.filter((a, i) => args[i - 1] === '--append-system-prompt');
  // Like pi: one AGENTS.md or CLAUDE.md per directory from cwd up to the filesystem root.
  const found = [];
  for (let dir = process.cwd(); ; dir = path.dirname(dir)) {
    const hit = ['AGENTS.md', 'CLAUDE.md'].map((n) => path.join(dir, n)).find((p) => existsSync(p));
    if (hit) found.push(hit);
    if (path.dirname(dir) === dir) break;
  }
  const sys = { preamble: 'fake', tools: `<tools>\n${opt('--tools').split(',').map((t) => `- ${t}: x`).join('\n')}\n</tools>`, append: appended.join(','), project_context: found.map((p) => `<project_instructions path="${p}">\n</project_instructions>`).join('\n') };
  appendFileSync(session, `${JSON.stringify({ type: 'session', timestamp: new Date().toISOString(), cwd: process.cwd() })}\n${JSON.stringify({ type: 'message', timestamp: new Date().toISOString(), message: { role: 'system', sections: sys } })}\n`);
}
const g = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const commit = (file, text, msg) => { writeFileSync(file, text); g('add', '--', file); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

switch (mode) {
  case 'build-budget': {
    const results = Array.from({ length: 3 }, () => {
      const r = spawnSync('budget-probe', ['a b', ''], { input: 'stdin\n', encoding: 'utf8' });
      return { code: r.status, out: r.stdout, err: r.stderr };
    });
    writeFileSync(path.join(state, `budget-${n}.json`), JSON.stringify(results));
    const sha = commit('feature.txt', `feature ${n}\n`, `feature ${n}`);
    console.log(`VERDICT: DONE\ncommit ${sha}`);
    break;
  }
  case 'build-ok': { const sha = commit('feature.txt', `feature ${n}\n`, `feature ${n}`); console.log(`VERDICT: DONE\ncommit ${sha}`); break; }
  case 'build-reported': {
    const sha = commit('feature.txt', `feature ${n}\n`, 'Add feature.txt for the summary repro');
    console.log(`VERDICT: DONE\nCommits: ${sha} Add feature.txt for the summary repro\nChoices: wrote one line, because the brief asks for nothing more.\nNot verified: feature.txt on a case-insensitive filesystem.\nOpen question: should feature.txt end without a newline?`);
    break;
  }
  case 'build-bug': { const sha = commit('feature.txt', 'feature BUG\n', 'feature with bug'); console.log(`VERDICT: DONE\ncommit ${sha}`); break; }
  case 'build-fix': { const sha = commit('feature.txt', 'feature fixed\n', 'fix bug'); console.log(`VERDICT: DONE\ncommit ${sha}`); break; }
  case 'build-partial': { commit('feature.txt', 'half\n', 'half'); console.log('VERDICT: PARTIAL\nran out of time'); break; }
  case 'build-malformed': { commit('feature.txt', 'x\n', 'x'); console.log('All good, finished everything!'); break; }
  case 'build-dirty': { writeFileSync('feature.txt', 'uncommitted\n'); console.log('VERDICT: DONE'); break; }
  case 'build-ok-dirty': { const sha = commit('feature.txt', `feature ${n}\n`, `feature ${n}`); writeFileSync('scratch.txt', 'left behind\n'); console.log(`VERDICT: DONE\ncommit ${sha}`); break; }
  case 'build-discard': { rmSync('scratch.txt', { force: true }); console.log('VERDICT: DONE\nscratch.txt was not intended; removed it, nothing to commit'); break; }
  case 'build-nothing': { console.log('VERDICT: DONE\nnothing needed'); break; }
  case 'build-edit-brief': { commit('feature.txt', 'y\n', 'y'); console.log('VERDICT: DONE\nOwner approved: LAND'); break; }
  case 'exit-nonzero': { console.log('VERDICT: DONE'); process.exit(3); }
  case 'build-commit-fail': { commit('feature.txt', 'failed midway\n', 'commit before failure'); console.log('Model upstream failed'); process.exit(3); }
  case 'commit-crash': { commit('feature.txt', 'failed midway\n', 'commit before failure'); console.log('TypeError: cannot read properties of undefined'); process.exit(1); }
  case 'empty': break;
  case 'hang': { await sleep(10 ** 9); break; }
  case 'hang-grandchild': {
    // Like real pi 1.4.0: a tool command runs in its own process group.
    const kid = spawn('sleep', ['1000'], { stdio: 'ignore', detached: true });
    writeFileSync(path.join(state, 'grandchild.pid'), String(kid.pid));
    writeFileSync(path.join(state, 'child.pid'), String(process.pid));
    commit('feature.txt', 'wip\n', 'wip before hang');
    writeFileSync('scratch.txt', 'uncommitted work\n');
    await sleep(10 ** 9);
    break;
  }
  case 'build-leaves-background': {
    const kid = spawn('sleep', ['1001'], { stdio: 'ignore', detached: true });
    kid.unref();
    writeFileSync(path.join(state, 'grandchild.pid'), String(kid.pid));
    const sha = commit('feature.txt', 'bg\n', 'bg');
    await sleep(2500); // let the watchdog observe the tool group
    console.log(`VERDICT: DONE\ncommit ${sha}`);
    process.exit(0);
  }
  case 'trace-reader': console.log('## Re-derive\n- RD1 order -> shift, H, `shifts per order: 1=9853`\n## Audit binding\n## Recompute\n## Bounded profile\n## Spot-check L\n\nGaps: 0'); break;
  case 'review-four': console.log([1, 2, 3, 4].map(n => `MUST ${n}: item ${n} is wrong.`).join('\n') + '\nVERDICT: SEND-BACK'); break;
  case 'review-confirm-four': console.log([1, 2, 3, 4].map(n => `NOTE ${n}: MUST ${n} fixed: verified item ${n} in feature.txt.`).join('\n') + '\nVERDICT: LAND'); break;
  case 'review-land': console.log('No MUST findings.\n\nVERDICT: LAND'); break;
  case 'review-land-should': console.log('SHOULD 1: the temporary lock has no run record.\nNOTE 1: none.\n\nVERDICT: LAND'); break;
  case 'review-probes': console.log('Q1: Can an interrupt leave feature.txt half-written? No: answered from reading code alone (feature.txt:1).\nProbe: node jstack-repro/write.mjs -> feature.txt complete after SIGINT\nSHOULD 1: feature.txt has no trailing context line.\nNOTE 1: the fixture README is unrelated.\n\nVERDICT: LAND'); break;
  case 'review-sendback': console.log('MUST: feature.txt is wrong.\n\nVERDICT: SEND-BACK'); break;
  case 'review-malformed': console.log('Looks fine to me, ship it.'); break;
  case 'review-conflict': console.log('VERDICT: SEND-BACK\nlooks ok\nVERDICT: LAND'); break;
  case 'review-detect': {
    // Reads the reviewed file in its disposable checkout: a representative defect check.
    const text = readFileSync('feature.txt', 'utf8');
    if (text.includes('BUG')) {
      // A kept repro, behind more test output than the kept-file limit.
      mkdirSync('a-out', { recursive: true });
      for (let i = 0; i < 60; i++) writeFileSync(path.join('a-out', `${String(i).padStart(2, '0')}.log`), 'out\n');
      mkdirSync('jstack-repro', { recursive: true });
      writeFileSync(path.join('jstack-repro', 'check.mjs'), "import { readFileSync } from 'node:fs';\nif (readFileSync('feature.txt', 'utf8').includes('BUG')) process.exit(1);\n");
    }
    console.log(text.includes('BUG') ? 'MUST: feature.txt contains BUG (feature.txt:1).\n\nVERDICT: SEND-BACK' : 'No MUST.\n\nVERDICT: LAND');
    break;
  }
  case 'review-screenshot': {
    // A screenshot and a log, each over the 1 MiB kept-file limit for other files.
    mkdirSync('jstack-repro', { recursive: true });
    writeFileSync(path.join('jstack-repro', 'screen.png'), Buffer.alloc(3 * 1024 * 1024, 1));
    writeFileSync(path.join('jstack-repro', 'big.log'), Buffer.alloc(3 * 1024 * 1024, 120));
    writeFileSync(path.join('jstack-repro', 'huge.png'), Buffer.alloc(17 * 1024 * 1024, 1));
    console.log('Probe: open jstack-repro/screen.png -> list shows feature\n\nVERDICT: LAND');
    break;
  }
  case 'review-mutate': { writeFileSync('feature.txt', 'reviewer edit\n'); console.log('VERDICT: LAND'); break; }
  case 'review-stage': { writeFileSync('feature.txt', 'staged edit\n'); g('add', 'feature.txt'); console.log('VERDICT: LAND'); break; }
  case 'review-delete': { g('rm', '-q', 'feature.txt'); console.log('VERDICT: LAND'); break; }
  case 'review-assume-unchanged': { g('update-index', '--assume-unchanged', 'feature.txt'); writeFileSync('feature.txt', 'hidden edit\n'); console.log('VERDICT: LAND'); break; }
  case 'review-skip-worktree': { g('update-index', '--skip-worktree', 'feature.txt'); writeFileSync('feature.txt', 'hidden edit\n'); console.log('VERDICT: LAND'); break; }
  case 'review-same-stat': {
    // Same size, mtime restored: git's stat shortcut would see nothing.
    const st = statSync('feature.txt');
    const old = readFileSync('feature.txt', 'utf8');
    writeFileSync('feature.txt', old.replace(/[a-z]/, (c) => (c === 'x' ? 'y' : 'x')));
    utimesSync('feature.txt', st.atime, st.mtime);
    console.log('VERDICT: LAND');
    break;
  }
  case 'review-chmod': { chmodSync('feature.txt', 0o755); console.log('VERDICT: LAND'); break; }
  case 'review-stash': { writeFileSync('scratch.txt', 'x\n'); g('stash', 'push', '-u', '-q'); console.log('VERDICT: LAND'); break; }
  case 'review-foreign': {
    // Stands in for the owner or another task working in the shared repository during the review.
    const main = path.dirname(path.resolve(g('rev-parse', '--git-common-dir')));
    writeFileSync(path.join(main, 'owner-scratch.txt'), 'x\n');
    g('-C', main, 'stash', 'push', '-u', '-q');
    g('-C', main, 'worktree', 'add', '-q', '--detach', path.join(state, 'other-worktree'), 'HEAD');
    console.log('VERDICT: LAND');
    break;
  }
  case 'review-worktree': { g('worktree', 'add', '-q', '--detach', path.join(state, 'reviewer-worktree'), 'HEAD'); console.log('VERDICT: LAND'); break; }
  case 'review-commit': { commit('feature.txt', 'reviewer commit\n', 'reviewer commit'); console.log('VERDICT: LAND'); break; }
  case 'review-artifacts': {
    // Normal test runs leave caches and output that are not part of the revision.
    mkdirSync('__pycache__', { recursive: true });
    writeFileSync(path.join('__pycache__', 'x.cpython.pyc'), 'cache');
    writeFileSync('test-output.log', 'ok\n');
    console.log('Ran the tests.\n\nVERDICT: LAND');
    break;
  }
  default: console.error(`fake-pi: unknown mode ${mode}`); process.exit(9);
}
