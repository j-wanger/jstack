import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { FAKE, NANA, fixture } from './helpers.mjs';
import { cells } from '../lib/trace.mjs';

// A warehouse request: late picks per picker and shift. Rows are written with predictions first;
// results are filled in after the probe, the way the Front works.
const HEAD = '| id | kind | element | origin | cost | predicted | source of record | projections | probe | literal result | verdict | plan lines |\n|---|---|---|---|---|---|---|---|---|---|---|---|';
const row = (id, kind, cost, predicted, result = '', verdict = '', plan = 't1', source = 'picks.csv', proj = '—', origin = 'S1') => `| ${id} | ${kind} | ${id} element | ${origin} | ${cost} | ${predicted} | ${source} | ${proj} | probes.sh | ${result} | ${verdict} | ${plan} |`;
const PREDICTED = [
  row('R1', 'relation', 'H', 'exactly 1 picker per order'),
  row('A1', 'absence', 'H', 'no hold status in any export', '', '', 't3'),
  row('Q1', 'quantity', 'M', 'local shift start'),
  row('E9', 'entity', 'L', 'one key per dock', '', '', '—'),
];
const MEASURED = [
  row('R1', 'relation', 'H', 'exactly 1 picker per order', '`pickers per order: 1=9812 2=41`', 'mismatch'),
  row('A1', 'absence', 'H', 'no hold status in any export', '`grep -ril hold exports/ -> (none)`', 'match', 't3'),
  row('Q1', 'quantity', 'M', 'local shift start', '`tz=UTC min_hour=0 max_hour=23`', 'open'),
  row('E9', 'entity', 'L', 'one key per dock', '', '', '—'),
];
const PROBES = 'printf "pickers per order: 1=9812 2=41\\ngrep -ril hold exports/ -> (none)\\ntz=UTC  min_hour=0 max_hour=23\\n"\n';
const RUN = 'sh probes.sh data';
const trace = (rows, reader = '- RD1 (reader only): shifts per order; disposition: plan line t1', heading = '## Table') =>
  `# Trace — late picks — 2026-12-04\n\n## Decisions\nD1 staffing per shift — owner: "how many picks ran late"\n\n## Mismatches and open rows\n${HEAD}\n${rows[0]}\n\n${heading}\n${HEAD}\n${rows.join('\n')}\n\n## Reader diff\n${reader}\n`;
const PLAN = `| id | goal | done check | rests on | promises |\n|---|---|---|---|---|\n| t1 | late picks per picker and shift | recount from picks.csv, flag missing rows | R1, Q1 | none |\n| t2 | rename the export button | screenshot | no external data | none |\n| t3 | held orders cannot be told apart from late ones | grep of exports | A1 | none |\n\n## What this plan assumes about your data\n- R1 mismatch: 41 orders have two pickers; the count splits them.\n- Q1 open: default local shift start; a wrong guess moves late picks one shift.\n- same-family reader: the cross-vendor reader failed in this fixture.\n`;
const HEADS = '## Audit binding\n## Recompute\n## Bounded profile\n## Spot-check L\n';
const READER = `## Re-derive\n- RD1 order -> shift, H, \`shifts per order: 1=9853\`\n${HEADS}\nGaps: 0\n`;

function workspace({ records, modes = 'trace-reader' } = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'jstack-trace-')));
  const env = { ...process.env, JSTACK_RECORDS: records ?? path.join(dir, 'records'), JSTACK_PI: FAKE, FAKE_PI_STATE: path.join(dir, 'fake'), FAKE_PI_MODES: modes, JSTACK_POLL_SECS: '0.05' };
  mkdirSync(env.FAKE_PI_STATE);
  const run = (...a) => { const r = spawnSync(process.execPath, [NANA, 'trace', ...a], { cwd: dir, env, encoding: 'utf8' }); return { code: r.status, all: `${r.stdout}${r.stderr}` }; };
  const t = path.join(dir, 'trace.md'); const p = path.join(dir, 'plan.md');
  writeFileSync(p, PLAN); writeFileSync(path.join(dir, 'reader-out.md'), READER); writeFileSync(path.join(dir, 'reader-prompt.md'), 'paths: trace.md plan.md probes.sh\n');
  writeFileSync(path.join(dir, 'probes.sh'), PROBES);
  const read = () => run('read', t, '--prompt-file', path.join(dir, 'reader-prompt.md'), '--cwd', dir);
  return { dir, run, read, t, p, script: path.join(dir, 'probes.sh') };
}

/** commit predictions, probe, run the reader, then fill results: the order the gate expects. */
function measured(w, rows = MEASURED) {
  writeFileSync(w.t, trace(PREDICTED));
  assert.equal(w.run('commit', w.t).code, 0);
  const probe = w.run('probe', w.t, '--run', RUN);
  assert.equal(probe.code, 0, probe.all);
  const read = w.read();
  assert.equal(read.code, 0, read.all);
  writeFileSync(w.t, trace(rows));
}

test('a trace committed before its probe, read, with every plan line resting on rows, passes', () => {
  const w = workspace(); measured(w);
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /PASS \(4 rows, 3 measured, 3 plan lines, 1 commits, 1 probes, 1 readers\)/);
  assert.match(readFileSync(path.join(w.dir, 'trace.md.probes', '001.txt'), 'utf8'), /2=41/, 'the probe output is kept beside the trace');
  assert.doesNotMatch(r.all, /negative data claim/, '"missing" in the done-check column is not a data claim');
});

test('the reader runs through `jstack agent` with the reader prompt; a fallback needs its failure first and must be named to the owner', () => {
  const w = workspace({ modes: 'trace-reader,exit-nonzero' });
  writeFileSync(w.t, trace(PREDICTED));
  w.run('commit', w.t);
  assert.match(w.read().all, /no successful probe yet/);
  w.run('probe', w.t, '--run', RUN);
  const read = w.read();
  assert.equal(read.code, 0, read.all);
  assert.match(readFileSync(`${w.t}.reader.md`, 'utf8'), /Gaps: 0/);
  const call = JSON.parse(readFileSync(path.join(w.dir, 'fake', 'calls.jsonl'), 'utf8').trim().split('\n')[0]);
  assert.ok(call.args.some((a) => a.endsWith('prompts/trace-reader.md')), 'the reader prompt is the system file');
  writeFileSync(w.t, trace(MEASURED));
  writeFileSync(w.p, PLAN.replace(/- same-family reader.*\n/, ''));
  assert.equal(w.run('check', w.t, '--plan', w.p).code, 0, 'the default cross-vendor reader needs no note');
  const early = w.run('read', w.t, '--fallback', 'agent failed', '--from', path.join(w.dir, 'reader-out.md'));
  assert.equal(early.code, 1); assert.match(early.all, /a fallback reader is logged only after `jstack trace read` with the default reader/);
  const failed = w.read();
  assert.equal(failed.code, 1); assert.match(failed.all, /the reader failed \(exit 3\); logged/);
  assert.equal(w.run('read', w.t, '--fallback', 'agent failed', '--from', path.join(w.dir, 'reader-out.md')).code, 0);
  assert.match(w.run('check', w.t, '--plan', w.p).all, /the reader was a fallback \(agent failed\)[^\n]*same-family reader/);
});

test('reader text vouches only for the reader\'s own rows; its five headings and a closed gap list are required', () => {
  const w = workspace({ modes: 'exit-nonzero' });
  const r7 = (result = '', verdict = '') => row('R7', 'relation', 'L', 'one shift per order', result, verdict, '—', 'picks.csv', '—', 'RD1');
  writeFileSync(w.t, trace([...PREDICTED, r7()])); w.run('commit', w.t); w.run('probe', w.t, '--run', RUN);
  w.read();
  writeFileSync(path.join(w.dir, 'reader-out.md'), `## Re-derive\n- RD1 \`pickers per order: 1=9853\`\n- RD2 order -> dock, H\n${HEADS}\nGaps: 1\n- RD2 order -> dock was never measured\n`);
  assert.equal(w.run('read', w.t, '--fallback', 'fixture', '--from', path.join(w.dir, 'reader-out.md')).code, 0);
  writeFileSync(w.t, trace([...MEASURED.map((l) => l.replace('`pickers per order: 1=9812 2=41`', '`pickers per order: 1=9853`')), r7('`pickers per order: 1=9853`', 'match')], '- RD1, RD2: see the table'));
  let r = w.run('check', w.t, '--plan', w.p);
  assert.match(r.all, /R1: result `pickers per order: 1=9853` is not a whole output line of any probe output/);
  assert.doesNotMatch(r.all, /R7: result/, 'the reader\'s own row may quote the reader');
  assert.match(r.all, /reader gap RD2 is not a row in the table/);
  writeFileSync(path.join(w.dir, 'reader-out.md'), '## Re-derive\nlooks fine\nGaps: 0\n');
  w.read();
  w.run('read', w.t, '--fallback', 'fixture', '--from', path.join(w.dir, 'reader-out.md'));
  r = w.run('check', w.t, '--plan', w.p);
  assert.match(r.all, /no "Audit binding", "Recompute", "Bounded profile", "Spot-check L" heading/);
});

test('no reader, a reader row that never reached the trace, and an edited reader file fail', () => {
  const w = workspace();
  writeFileSync(w.t, trace(PREDICTED)); w.run('commit', w.t); w.run('probe', w.t, '--run', RUN);
  writeFileSync(w.t, trace(MEASURED, '- none'));
  assert.match(w.run('check', w.t, '--plan', w.p).all, /no reader in the log: run `jstack trace read`/);
  w.read();
  assert.match(w.run('check', w.t, '--plan', w.p).all, /reader rows RD1 appear neither in the table nor under "## Reader diff"/);
  writeFileSync(path.join(`${w.t}.readers`, '001.md'), 'Gaps: 0\n');
  assert.match(w.run('check', w.t, '--plan', w.p).all, /reader at .* its output file trace\.md\.readers\/001\.md is missing or changed/);
});

test('two reader rounds each keep their own output, so the check still passes after the second', () => {
  const w = workspace(); measured(w);
  const again = w.read();
  assert.equal(again.code, 0, again.all);
  assert.match(again.all, /trace\.md\.readers\/002\.md/);
  for (const n of ['001.md', '002.md']) assert.ok(existsSync(path.join(`${w.t}.readers`, n)), n);
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 0, r.all);
  assert.match(r.all, /2 readers/);
});

test('a numbered reader output that was edited fails even though the agent record still holds the original', () => {
  const w = workspace(); measured(w);
  const reader = readFileSync(`${w.t}.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((e) => e.type === 'reader');
  assert.ok(reader.agentDir && existsSync(path.join(reader.agentDir, 'output.md')), 'the agent record keeps the reader output');
  writeFileSync(path.join(`${w.t}.readers`, '001.md'), 'edited\n');
  assert.match(w.run('check', w.t, '--plan', w.p).all, /trace\.md\.readers\/001\.md is missing or changed/);
});

test('G1: an uncited plan line, a missing id, a negative claim without an absence row, an unquoted and an invented result fail', () => {
  const w = workspace(); measured(w, MEASURED.map((l) => l.replace('`tz=UTC min_hour=0 max_hour=23`', 'looked fine').replace('`grep -ril hold exports/ -> (none)`', '`looks fine`')));
  writeFileSync(w.p, PLAN.replace('| R1, Q1 |', '| |').replace('| A1 |', '| R1, X7 |'));
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 1);
  assert.match(r.all, /plan line 3: "rests on" names no trace row/);
  assert.match(r.all, /plan line 5: cites X7, which is not in the trace/);
  assert.match(r.all, /plan line 5: a negative data claim \("cannot be told"\) must rest on an absence row/);
  assert.match(r.all, /Q1 \(line \d+\): result must quote the probe's literal output in backticks/);
  assert.match(r.all, /A1: result `looks fine` is not a whole output line of any probe output logged after its commit/);
  assert.doesNotMatch(r.all, /plan line 4/, '"no external data" is a valid citation');
});

test('G1: an open row may name its default instead of quoting; negative data wordings need an absence row, requirement wordings do not', () => {
  const w = workspace(); measured(w, MEASURED.map((l) => l.replace('`tz=UTC min_hour=0 max_hour=23`', 'no sample; default local shift start')));
  assert.equal(w.run('check', w.t, '--plan', w.p).code, 0);
  for (const words of ['hold reasons are not tracked', 'splitting a hold is impossible', 'the hold reason is unknown', 'the export does not log holds', 'a reason is not derivable', 'held orders are not flagged in the export', 'there is no hold reason field, so every late pick counts', 'holds are not captured']) {
    writeFileSync(w.p, PLAN.replace('held orders cannot be told apart from late ones', words).replace('| A1 |', '| R1 |'));
    assert.match(w.run('check', w.t, '--plan', w.p).all, /plan line 5: a negative data claim .* must rest on an absence row/, words);
  }
  for (const words of ['show a clear error when the config file is missing', 'reject unknown flags']) {
    writeFileSync(w.p, PLAN.replace('rename the export button', words));
    const r = w.run('check', w.t, '--plan', w.p);
    assert.equal(r.code, 0, `${words}: ${r.all}`);
  }
  writeFileSync(w.p, PLAN.replace('late picks per picker and shift', 'flag orders with a missing pick time, and drop unknown pickers'));
  assert.equal(w.run('check', w.t, '--plan', w.p).code, 0, 'a data line whose goal is a requirement is not a negative claim');
  writeFileSync(w.p, `${PLAN}- Q1: the export does not record the shift start.\n`);
  assert.match(w.run('check', w.t, '--plan', w.p).all, /"What this plan assumes about your data": a negative data claim \("does not record"\) must cite an absence row/);
});

test('G1: a "no external data" line that a row feeds, an H row feeding no plan line, and an H row with no result fail', () => {
  const w = workspace(); measured(w, MEASURED.map((l) => l.replace('`grep -ril hold exports/ -> (none)`', '—').replace('| match | t3 |', '| match | t2 |')).concat(row('R2', 'relation', 'H', 'one dock per order', '`docks per order: 1=9853`', 'match', 'gone')));
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 1);
  assert.match(r.all, /plan line 4: says "no external data", but A1 name t2/);
  assert.match(r.all, /A1 \(line \d+\): H row has no literal result/);
  assert.match(r.all, /R2 \(line \d+\): H row names no plan line in the plan/);
});

test('a plan table without an id column fails instead of skipping the line checks', () => {
  const w = workspace(); measured(w);
  writeFileSync(w.p, PLAN.replace('| id | goal |', '| task | goal |'));
  assert.match(w.run('check', w.t, '--plan', w.p).all, /the plan table needs an "id" column/);
});

test('every mismatch or open row, L rows included, reaches the owner; too many open H rows need a reason', () => {
  const w = workspace(); measured(w, MEASURED.map((l) => l.replace("| one key per dock | picks.csv | — | probes.sh |  |  |", "| one key per dock | picks.csv | — | probes.sh | 2 keys | open |")).map((l) => l.replace('| H | exactly 1 picker per order | picks.csv | — | probes.sh | `pickers per order: 1=9812 2=41` | mismatch', '| H | exactly 1 picker per order | picks.csv | — | probes.sh | `pickers per order: 1=9812 2=41` | open')));
  writeFileSync(w.p, PLAN.replace('- R1 mismatch: 41 orders have two pickers; the count splits them.\n', ''));
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 1);
  assert.match(r.all, /R1 is open but not named under "What this plan assumes about your data"/);
  assert.match(r.all, /E9 is open but not named/);
  assert.match(r.all, /1 of 2 H rows are open, more than a third: add a "Why so many open:" line/);
  writeFileSync(w.p, `${PLAN}- E9 open: two keys.\n\nWhy so many open: the export has no sample for one shift.\n`);
  assert.equal(w.run('check', w.t, '--plan', w.p).code, 0, w.run('check', w.t, '--plan', w.p).all);
});

test('kinds: an unknown kind, an effect not rated H, an L relation with no histogram, a yes/no relation and an H match bound to a projection only fail', () => {
  const w = workspace();
  const rows = [...PREDICTED, row('R3', 'relation', 'L', 'one bin per order'), row('X1', 'effect', 'M', 'a re-run writes nothing twice'), row('Z1', 'vibe', 'L', 'fine'), row('R4', 'relation', 'H', 'one zone per order', '', '', 't1', 'projection only'), row('R5', 'relation', 'M', 'one lane per order')];
  writeFileSync(w.script, `${PROBES}echo "zones per order: 1=9853"\necho "one lane per order: yes"\n`);
  writeFileSync(w.t, trace(rows)); w.run('commit', w.t); w.run('probe', w.t, '--run', RUN); w.read();
  writeFileSync(w.t, trace([...MEASURED, row('R3', 'relation', 'L', 'one bin per order'), row('X1', 'effect', 'M', 'a re-run writes nothing twice', '`zones per order: 1=9853`', 'match'), row('Z1', 'vibe', 'L', 'fine'), row('R4', 'relation', 'H', 'one zone per order', '`zones per order: 1=9853`', 'match', 't1', 'projection only'), row('R5', 'relation', 'M', 'one lane per order', '`one lane per order: yes`', 'match')]));
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 1);
  assert.match(r.all, /Z1 \(line \d+\): kind must be one of/);
  assert.match(r.all, /X1 \(line \d+\): an effect is rated H, not M/);
  assert.match(r.all, /R3 \(line \d+\): verdict must be match, mismatch or open/);
  assert.match(r.all, /R3 \(line \d+\): L relation has no literal result/);
  assert.match(r.all, /R4 \(line \d+\): H row is bound to a projection only/);
  assert.match(r.all, /R5 \(line \d+\): a relation's result is a histogram/);
});

test('the row table: kind is required, and a summary table cannot stand in for "## Table"', () => {
  const w = workspace();
  writeFileSync(w.t, trace(PREDICTED).replace(/\| kind /g, '| sort '));
  assert.match(w.run('commit', w.t).all, /no row table \(needs id, kind, cost, predicted, result columns/);
  writeFileSync(w.t, trace([...PREDICTED, row('Q2', 'quantity', 'M', 'pick time in UTC')], undefined, '## The table'));
  const r = w.run('commit', w.t);
  assert.equal(r.code, 1); assert.match(r.all, /2 tables have row columns .* none is under a "## Table" heading/);
  measured(w);
  writeFileSync(w.t, trace(MEASURED).replace('## Mismatches and open rows\n', `## Mismatches and open rows\n${HEAD}\n${row('Q7', 'quantity', 'L', 'x')}\n\n## Other\n`));
  assert.match(w.run('check', w.t, '--plan', w.p).all, /Q7 is in the table at line \d+ but not in the row table under "## Table"/);
});

test('a prediction of "none" commits; a placeholder does not', () => {
  const w = workspace();
  writeFileSync(w.t, trace(PREDICTED.map((l) => l.replace('no hold status in any export', 'none'))));
  assert.equal(w.run('commit', w.t).code, 0);
  writeFileSync(w.t, trace(PREDICTED.map((l) => l.replace('no hold status in any export', 'tbd'))));
  assert.match(w.run('commit', w.t).all, /A1 \(line \d+\): H absence has no prediction \(blank/);
});

test('quoted results must be whole labelled output lines: a bare number and a fragment fail', () => {
  const w = workspace(); measured(w, MEASURED.map((l) => l.replace('`pickers per order: 1=9812 2=41`', '`1` (every order has one picker)').replace('`tz=UTC min_hour=0 max_hour=23`', '`min_hour=0`')));
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 1);
  assert.match(r.all, /R1 \(line \d+\): quoted result `1` has no label/);
  assert.match(r.all, /Q1: result `min_hour=0` is not a whole output line/);
});

test('G3: a row added after a probe printed its answer cannot be a match', () => {
  const w = workspace();
  writeFileSync(w.script, `${PROBES}echo "docks per order: 1=4 2=1"\n`);
  measured(w);
  writeFileSync(w.t, trace([...PREDICTED, row('R2', 'relation', 'H', '1=4 2=1 docks per order')]));
  assert.equal(w.run('commit', w.t).code, 0);
  assert.equal(w.run('probe', w.t, '--run', RUN).code, 0);
  w.read();
  const late = row('R2', 'relation', 'H', '1=4 2=1 docks per order', '`docks per order: 1=4 2=1`', 'match');
  writeFileSync(w.t, trace([...MEASURED, late]));
  assert.match(w.run('check', w.t, '--plan', w.p).all, /R2: result `docks per order: 1=4 2=1` was printed by a probe before its prediction was committed .* cannot be a match/);
  writeFileSync(w.t, trace([...MEASURED, late.replace('| match |', '| open |')]));
  writeFileSync(w.p, `${PLAN}- R2 open: the answer was visible before the prediction.\n`);
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 0, r.all);
});

test('G3: a prediction or kind edited after its commit is refused and fails the check', () => {
  const w = workspace();
  writeFileSync(w.t, trace(PREDICTED));
  const early = w.run('probe', w.t, '--run', RUN);
  assert.equal(early.code, 1); assert.match(early.all, /no commit yet/);
  assert.equal(w.run('commit', w.t).code, 0);
  writeFileSync(w.t, trace(PREDICTED.map((l) => l.replace('exactly 1 picker per order', '1 or 2 pickers per order'))));
  const late = w.run('probe', w.t, '--run', RUN);
  assert.equal(late.code, 1); assert.match(late.all, /R1 \(line \d+\): prediction changed after its commit/);
  writeFileSync(w.t, trace(MEASURED.map((l) => l.replace('exactly 1 picker per order', '1 or 2 pickers per order').replace('| S1 | M | local shift', '| S1 | L | local shift').replace('| quantity |', '| entity |'))));
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 1);
  assert.match(r.all, /R1 \(line \d+\): prediction changed after its commit/);
  assert.match(r.all, /Q1 \(line \d+\): cost changed from M to L after its commit/);
  assert.match(r.all, /Q1 \(line \d+\): kind changed from "quantity" to "entity" after its commit/);
  assert.match(r.all, /no probe in/);
});

test('G3: a committed row deleted after its probe, and a probe that exited non-zero, fail', () => {
  const w = workspace();
  writeFileSync(w.script, `${PROBES}exit 3\n`);
  writeFileSync(w.t, trace(PREDICTED)); w.run('commit', w.t);
  assert.equal(w.run('probe', w.t, '--run', RUN).code, 1);
  writeFileSync(w.t, trace(MEASURED.filter((l) => !l.startsWith('| R1 '))));
  const r = w.run('check', w.t, '--plan', w.p);
  assert.match(r.all, /R1: committed at .* but no longer in the table; keep it and record a verdict/);
  assert.match(r.all, /A1: no successful probe ran after its prediction was committed \([^)]*\); exits: 3/);
  assert.match(r.all, /A1: result `grep -ril hold exports\/ -> \(none\)` is not a whole output line of any probe output/);
});

test('G3: a forged log fails: an inserted early probe, an edited commit, a probe whose output file is gone', () => {
  const w = workspace();
  writeFileSync(w.t, trace(PREDICTED));
  appendFileSync(`${w.t}.jsonl`, `${JSON.stringify({ type: 'probe', at: '2026-01-01T00:00:00.000Z', command: 'sh probes.sh', exit: 0, output: 'nowhere.txt', outputSha256: 'x', prev: null })}\n`);
  assert.equal(w.run('commit', w.t).code, 0);
  assert.equal(w.run('probe', w.t, '--run', RUN).code, 0);
  const log = readFileSync(`${w.t}.jsonl`, 'utf8').split('\n');
  log[1] = log[1].replace('local shift start', 'local shift end');
  writeFileSync(`${w.t}.jsonl`, log.join('\n'));
  writeFileSync(w.t, trace([...MEASURED, row('R2', 'relation', 'H', 'one dock per order', '`docks per order: 1=9853`', 'match')], ''));
  const r = w.run('check', w.t, '--plan', w.p);
  assert.equal(r.code, 1);
  assert.match(r.all, /the first probe \(2026-01-01T00:00:00.000Z\) ran before the first prediction commit/);
  assert.match(r.all, /does not match its recorded hash/);
  assert.match(r.all, /line 3: the hash chain is broken/);
  assert.match(r.all, /differs from its mirror .* from entry 1/);
  assert.match(r.all, /its output file nowhere\.txt is missing or changed/);
  assert.match(r.all, /R2 \(line \d+\): H row was never committed/);
  assert.match(r.all, /no "## Reader diff" section/);
});

test('G3: a log deleted and rebuilt after the results were seen fails against its mirror', () => {
  const w = workspace(); measured(w);
  assert.equal(w.run('check', w.t, '--plan', w.p).code, 0);
  for (const f of ['trace.md.jsonl', 'trace.md.probes', 'trace.md.reader.md']) rmSync(path.join(w.dir, f), { recursive: true });
  const fitted = MEASURED.map((l) => l.replace(/exactly 1 picker per order/g, 'pickers per order: 1=9812 2=41').replace('| mismatch |', '| match |'));
  writeFileSync(w.t, trace(PREDICTED.map((l) => l.replace('exactly 1 picker per order', 'pickers per order: 1=9812 2=41'))));
  w.run('commit', w.t); w.run('probe', w.t, '--run', RUN); w.read();
  writeFileSync(w.t, trace(fitted));
  assert.match(w.run('check', w.t, '--plan', w.p).all, /trace\.md\.jsonl differs from its mirror .* from entry 1 \(log 3 entries, mirror 6\): the log was reset or rewritten/);
});

test('probes: only the trace\'s probes.sh runs, and a script edited after its probe fails', () => {
  const w = workspace(); measured(w);
  for (const cmd of ['echo pickers per order: 1=9853', 'sh probes.sh data; echo x', 'sh other.sh data']) {
    const r = w.run('probe', w.t, '--run', cmd);
    assert.equal(r.code, 1, cmd); assert.match(r.all, /the probe command must run the trace's probes.sh/);
  }
  writeFileSync(w.script, 'echo unrelated\n');
  assert.match(w.run('check', w.t, '--plan', w.p).all, /probes\.sh changed since the last probe/);
});

test('start takes exactly one of --trace or --no-data; --trace refuses a failing trace and copies a passing one', () => {
  const f = fixture(['build-ok']);
  const w = workspace({ records: path.join(f.root, 'records') }); measured(w);
  const base = ['start', '--playbook', 'none', '--repo', f.repo, '--brief', f.brief, '--check', 'true'];
  assert.match(f.nana(...base, '--id', 't2').all, /exactly one of --trace <dir>/);
  assert.match(f.nana(...base, '--id', 't2', '--trace', w.dir, '--no-data', 'x').all, /exactly one of --trace <dir>/);
  writeFileSync(w.p, PLAN.replace('| R1, Q1 |', '| |'));
  const refused = f.nana(...base, '--id', 't2', '--trace', w.dir);
  assert.notEqual(refused.code, 0); assert.match(refused.all, /does not pass `jstack trace check`; start refused/);
  assert.ok(!existsSync(path.join(f.root, 'records', 'proj', 't2')), 'nothing is created for a refused trace');
  writeFileSync(w.p, `${PLAN}\n## Outcomes\n\n| id | owner's words | journey | evidence | by | plan rows |\n|---|---|---|---|---|---|\n| O1 | Rename the export button. | Open export; read button | screenshot | reviewer | t2 |\n`);
  appendFileSync(f.brief, '\n## Outcomes\n- O1: "Rename the export button."\n');
  const ok = f.nana(...base, '--id', 't2', '--trace', w.dir, '--row', 't2');
  assert.equal(ok.code, 0, ok.all);
  const kept = path.join(f.root, 'records', 'proj', 't2', 'trace');
  for (const name of ['trace.md', 'trace.md.jsonl', 'trace.md.reader.md', 'probes.sh', 'plan.md', path.join('trace.md.probes', '001.txt')]) assert.ok(existsSync(path.join(kept, name)), name);
  const task = JSON.parse(readFileSync(path.join(f.root, 'records', 'proj', 't2', 'task.json'), 'utf8'));
  assert.equal(task.dataTrace.copied, kept);
  assert.equal(w.run('check', path.join(kept, 'trace.md'), '--plan', path.join(kept, 'plan.md')).code, 0, 'the kept copy passes against its own mirror');
  assert.match(readFileSync(path.join(f.taskDir, 'brief.md'), 'utf8'), /## Data trace\nEmpty: the fixture change reads no surface it does not write/);
  writeFileSync(path.join(f.root, 'brief3.md'), 'report late picks per shift from picks.csv\n');
  const warned = f.nana('start', '--playbook', 'none', '--repo', f.repo, '--brief', path.join(f.root, 'brief3.md'), '--check', 'true', '--id', 't3', '--no-data', 'pure code change');
  assert.equal(warned.code, 0, warned.all); assert.match(warned.all, /warning: --no-data, but the brief or a check names a data file \(\.csv\)/);
});

test('table cells keep pipes inside code spans and escaped pipes', () => {
  assert.deepEqual(cells('| R1 | `a|b` | c \\| d |'), ['R1', '`a|b`', 'c | d']);
});
