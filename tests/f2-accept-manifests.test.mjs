// F-2 done check: a task declares, beside its known-bad harm inputs, legitimate alternatives the judge
// must ACCEPT (`--accept "<done command> <good input>"`). They run at the base gate with the harm cases;
// a judge that rejects one stops the task. Accept inputs are pinned like harm inputs, re-run after
// check-change, and shown in harm.json, status and SUMMARY. A JSON input with a top-level "files" key is a
// manifest: one input, whose listed files are pinned too. Run from the checkout root: node --test <file>
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const { fixture } = await import(pathToFileURL(path.join(process.cwd(), 'tests', 'helpers.mjs')).href);
const T = { timeout: 180000 };

// The Front's judge. No argument: judge the build (feature.txt present, no BUG). With an argument: judge
// that file, a JSON "render" {halo, soft}, or a manifest {"files": [...]} of such renders (paths relative
// to the manifest). STRICT also rejects a soft (feathered) edge: an over-strict judge.
const JUDGE = (strict) => `import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
const STRICT = ${strict};
const file = process.argv[2];
if (!file) {
  const ok = existsSync('feature.txt') && !/BUG/.test(readFileSync('feature.txt', 'utf8'));
  console.log(ok ? 'judge: build ok' : 'judge: no clean feature.txt'); process.exit(ok ? 0 : 1);
}
const doc = JSON.parse(readFileSync(file, 'utf8'));
const items = doc.files ? (Array.isArray(doc.files) ? doc.files : Object.values(doc.files)).map((f) => JSON.parse(readFileSync(path.resolve(path.dirname(file), f), 'utf8'))) : [doc];
for (const it of items) {
  if (it.halo > 0) { console.log('judge: halo ' + it.halo); process.exit(1); }
  if (STRICT && it.soft) { console.log('judge: soft edge rejected'); process.exit(1); }
}
console.log('judge: clean (' + items.length + ')'); process.exit(0);
`;
function judgeDir() {
  const d = realpathSync(mkdtempSync(path.join(tmpdir(), 'f2-judge-')));
  const w = (n, v) => { writeFileSync(path.join(d, n), typeof v === 'string' ? v : JSON.stringify(v)); return path.join(d, n); };
  const j = {
    dir: d, w,
    judge: w('judge.mjs', JUDGE(false)), strict: w('strict.mjs', JUDGE(true)),
    bad: w('bad.json', { halo: 3 }), good: w('good.json', { halo: 0, soft: true }),
  };
  mkdirSync(path.join(d, 'tiles'));
  j.t0 = w('tiles/t0.json', { halo: 0, soft: true }); j.t1 = w('tiles/t1.json', { halo: 0 });
  j.goodManifest = w('good-manifest.json', { files: ['tiles/t0.json', 'tiles/t1.json'] });
  j.b0 = w('tiles/b0.json', { halo: 0 }); j.b1 = w('tiles/b1.json', { halo: 5 });
  j.badManifest = w('bad-manifest.json', { files: { edit: 'tiles/b0.json', orig: 'tiles/b1.json' } });
  return j;
}
const done = (file) => `node ${file}`;
const start = (j, flags, judge = j.judge, modes = ['build-ok', 'review-land']) => fixture(modes, { extra: ['--done', done(judge), ...flags] });
const harmOf = (f) => JSON.parse(readFileSync(path.join(f.taskDir, 'harm.json'), 'utf8'));
// Every object in harm.json that records a run of this exact command.
const runsOf = (h, command) => { const found = []; JSON.stringify(h, (k, v) => { if (v && typeof v === 'object' && v.command === command && 'exit' in v) found.push(v); return v; }); return found; };
const pinned = (f) => JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8')).pins.map((p) => p.path);
const lastCheckChange = (f) => readFileSync(path.join(f.taskDir, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.kind === 'check-change').at(-1);

test('g1. a judge that rejects the bad input and accepts the legitimate one: gate passes, the accept case is recorded, drive lands', T, () => {
  const j = judgeDir();
  const accept = `${done(j.judge)} ${j.good}`;
  const f = start(j, ['--harm', `${done(j.judge)} ${j.bad}`, '--accept', accept]);
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 0, `gate passes:\n${g.all}`);
  assert.ok(g.all.includes(accept), `gate prints the accept case:\n${g.all}`);
  const gl = g.all.split('\n'); const at = gl.findIndex((l) => l.includes(accept));
  assert.match(gl.slice(at, at + 4).join('\n'), /judge: clean/, `gate prints the accept case's log tail after it:\n${g.all}`);
  const runs = runsOf(harmOf(f), accept);
  assert.equal(runs.length, 1, `harm.json records the accept case once: ${JSON.stringify(harmOf(f))}`);
  assert.equal(runs[0].exit, 0);
  const harmRuns = runsOf(harmOf(f), `${done(j.judge)} ${j.bad}`);
  assert.deepEqual(harmRuns.map((r) => r.exit), [1], `the harm case is still recorded once, beside the accept case: ${JSON.stringify(harmOf(f))}`);
  assert.ok(pinned(f).includes(j.good), `the accept input is pinned: ${pinned(f)}`);
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  assert.equal(f.status().state, 'integrated', d.all);
  const st = f.nana('status', 't1').out;
  assert.ok(st.includes(accept), `status shows the accept case:\n${st}`);
  const summary = readFileSync(path.join(f.taskDir, 'SUMMARY.md'), 'utf8');
  const line = summary.split('\n').find((l) => l.includes(j.good)) ?? '';
  assert.match(line, /accept/i, `SUMMARY lists the accept case as an accept case:\n${summary}`);
  assert.match(line, /exit 0/, `SUMMARY shows its exit:\n${summary}`);
});

test('g2. an over-strict judge that rejects the legitimate alternative: gate and drive stop, nothing is built', T, () => {
  const j = judgeDir();
  const accept = `${done(j.strict)} ${j.good}`;
  const f = start(j, ['--harm', `${done(j.strict)} ${j.bad}`, '--accept', accept], j.strict);
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 1, `gate stops:\n${g.all}`);
  assert.match(g.all, /rejects a legitimate alternative/i, `gate names the reason:\n${g.all}`);
  assert.ok(g.all.includes(accept), `the stop names the accept case:\n${g.all}`);
  assert.equal(runsOf(harmOf(f), accept)[0]?.exit, 1, 'harm.json records the rejection');
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.match(d.all, /drive: stopped[^\n]*rejects a legitimate alternative/i, d.all);
  assert.equal(f.calls().length, 0, 'nothing was built');
});

test('g3. accept cases alone (no harm case, no playbook) still run at the base: an over-strict judge stops drive', T, () => {
  const j = judgeDir();
  const f = start(j, ['--no-harm', 'only a legitimate alternative is declared', '--accept', `${done(j.strict)} ${j.good}`], j.strict);
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.match(d.all, /rejects a legitimate alternative/i, d.all);
  assert.equal(f.calls().length, 0, 'nothing was built');
});

test('g4. start validates accept cases like harm cases: declared done command and an existing input', T, () => {
  const j = judgeDir();
  assert.throws(() => start(j, ['--harm', `${done(j.judge)} ${j.bad}`, '--accept', `node /elsewhere/other.mjs ${j.good}`]), /declared done-check command/i);
  assert.throws(() => start(j, ['--harm', `${done(j.judge)} ${j.bad}`, '--accept', `${done(j.judge)} ${j.good}; exit 0`]), /declared done-check command|shell operator/i);
  const missing = path.join(j.dir, 'not-there.json');
  assert.throws(() => start(j, ['--harm', `${done(j.judge)} ${j.bad}`, '--accept', `${done(j.judge)} ${missing}`]), (e) => e.message.includes(missing) || e.message.includes('not-there.json'));
});

test('g5. an accept input changed without check-change stops drive naming it; after check-change it re-runs and the task lands', T, () => {
  const j = judgeDir();
  const f = start(j, ['--harm', `${done(j.judge)} ${j.bad}`, '--accept', `${done(j.judge)} ${j.good}`]);
  const first = f.nana('drive', 't1', '--no-land');
  assert.equal(f.status().state, 'accepted', first.all);
  writeFileSync(j.good, JSON.stringify({ halo: 0, soft: true, note: 'retouched' }));
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, `drive stops on an unpinned change:\n${d.all}`);
  assert.ok(d.all.includes(j.good), `the stop names the changed accept input:\n${d.all}`);
  assert.notEqual(f.status().state, 'integrated', d.all);
  assert.equal(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: retouched legitimate alternative').code, 0);
  assert.ok(lastCheckChange(f).files.some((x) => x.path === j.good && x.before !== x.after), 'check-change records the accept input before/after');
  const again = f.nana('drive', 't1');
  assert.equal(again.code, 0, again.all);
  assert.equal(f.status().state, 'integrated', again.all);
});

test('g6. a check-change to a judge that rejects the legitimate alternative stops drive after acceptance', T, () => {
  const j = judgeDir();
  const accept = `${done(j.judge)} ${j.good}`;
  const f = start(j, ['--harm', `${done(j.judge)} ${j.bad}`, '--accept', accept]);
  const first = f.nana('drive', 't1', '--no-land');
  assert.equal(f.status().state, 'accepted', first.all);
  writeFileSync(j.judge, JUDGE(true));
  assert.equal(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: stricter edge rule').code, 0);
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, d.all);
  assert.match(d.all, /drive: stopped[^\n]*rejects a legitimate alternative/i, d.all);
  assert.notEqual(f.status().state, 'integrated', d.all);
  assert.equal(runsOf(harmOf(f), accept).at(-1)?.exit, 1, 'the re-run is recorded');
});

test('g7. harm manifest: its listed files are pinned; a changed listed file stops drive naming it; check-change re-pins it; a missing one refuses start', T, () => {
  const j = judgeDir();
  const f = start(j, ['--harm', `${done(j.judge)} ${j.badManifest}`]);
  for (const p of [j.badManifest, j.b0, j.b1]) assert.ok(pinned(f).includes(p), `pinned ${p}: ${pinned(f)}`);
  const first = f.nana('drive', 't1', '--no-land');
  assert.equal(f.status().state, 'accepted', first.all);
  writeFileSync(j.b1, JSON.stringify({ halo: 6 }));
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 1, `drive stops on a changed listed file:\n${d.all}`);
  assert.ok(d.all.includes(j.b1), `the stop names the listed file:\n${d.all}`);
  assert.notEqual(f.status().state, 'integrated', d.all);
  assert.equal(f.nana('check-change', 't1', '--reason', 'owner 2026-12-07: re-rendered tile').code, 0);
  assert.ok(lastCheckChange(f).files.some((x) => x.path === j.b1 && x.before !== x.after), 'check-change records the listed file before/after');
  const again = f.nana('drive', 't1');
  assert.equal(again.code, 0, again.all);
  const k = judgeDir();
  writeFileSync(k.badManifest, JSON.stringify({ files: ['tiles/b1.json', 'tiles/gone.json'] }));
  assert.throws(() => start(k, ['--harm', `${done(k.judge)} ${k.badManifest}`]), /gone\.json/);
});

test('g8. accept manifest: one accept case, its listed files pinned and judged; the over-strict judge rejects it', T, () => {
  const j = judgeDir();
  const accept = `${done(j.judge)} ${j.goodManifest}`;
  const f = start(j, ['--harm', `${done(j.judge)} ${j.bad}`, '--accept', accept]);
  for (const p of [j.goodManifest, j.t0, j.t1]) assert.ok(pinned(f).includes(p), `pinned ${p}: ${pinned(f)}`);
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 0, g.all);
  assert.equal(runsOf(harmOf(f), accept).length, 1, 'one accept case for the manifest');
  const s = judgeDir();
  const strict = start(s, ['--harm', `${done(s.strict)} ${s.bad}`, '--accept', `${done(s.strict)} ${s.goodManifest}`], s.strict);
  const sg = strict.nana('gate', 't1');
  assert.equal(sg.code, 1, sg.all);
  assert.match(sg.all, /rejects a legitimate alternative/i, sg.all);
});

// Origin: F-2, run 005-review MUST 1: empty and emptied manifests lost their identity.
for (const initiallyEmpty of [false, true]) test(`manifest ${initiallyEmpty ? 'empty at start' : 'emptied then refilled'} pins new members on check-change`, T, () => {
  const j = judgeDir();
  if (initiallyEmpty) j.w('good-manifest.json', { files: [] });
  const f = start(j, ['--no-harm', 'accept evidence only', '--accept', `${done(j.judge)} ${j.goodManifest}`]);
  const task = () => JSON.parse(readFileSync(path.join(f.taskDir, 'task.json'), 'utf8'));
  const manifest = () => task().harmInputs.find((input) => input.path === j.goodManifest);
  const change = () => {
    const result = f.nana('check-change', 't1', '--reason', 'owner: refresh manifest evidence');
    assert.equal(result.code, 0, result.all);
  };
  assert.equal(manifest().manifest, true, 'capture records manifest identity even for an empty list');
  if (!initiallyEmpty) {
    j.w('good-manifest.json', { files: [] });
    change();
    assert.equal(manifest().manifest, true, 'emptying keeps manifest identity');
    assert.deepEqual(manifest().files, []);
    assert.ok(pinned(f).includes(j.t0), 'removed members retain their pins');
  }
  const added = j.w('replacement.json', { halo: 0, soft: true });
  j.w('good-manifest.json', { files: ['replacement.json'] });
  change();
  assert.equal(manifest().manifest, true);
  assert.deepEqual(manifest().files.map((file) => file.path), [added]);
  assert.ok(pinned(f).includes(added), 'the new member is pinned');
  assert.ok(lastCheckChange(f).files.some((file) => file.path === added && file.before === null && file.after));
});

// Origin: F-2, run 002-review MUST 1: legacy plain inputs were reinterpreted as manifests.
test('legacy check-change preserves a stored plain input with an invalid files marker', T, () => {
  const j = judgeDir();
  const f = start(j, ['--harm', `${done(j.judge)} ${j.bad}`]);
  const taskFile = path.join(f.taskDir, 'task.json');
  const record = JSON.parse(readFileSync(taskFile, 'utf8'));
  const digest = () => createHash('sha256').update(readFileSync(j.bad)).digest('hex');
  // Model a pre-F-2 capture: only the input itself was recorded, regardless of its content.
  writeFileSync(j.bad, JSON.stringify({ files: 7, halo: 0 }));
  const input = record.harmInputs.find((input) => input.path === j.bad);
  assert.ok(!Object.hasOwn(input, 'files'));
  input.sha256 = digest();
  record.pins.find((pin) => pin.path === j.bad).sha256 = input.sha256;
  writeFileSync(taskFile, JSON.stringify(record));
  const beforePins = record.pins.map(({ path, source }) => ({ path, source }));
  const before = input.sha256;
  writeFileSync(j.bad, JSON.stringify({ files: 7, halo: 0, note: 'retouched' }));

  const change = f.nana('check-change', 't1', '--reason', 'owner: update legacy plain evidence');
  assert.equal(change.code, 0, change.all);
  const updated = JSON.parse(readFileSync(taskFile, 'utf8'));
  assert.deepEqual(updated.pins.map(({ path, source }) => ({ path, source })), beforePins);
  const updatedInput = updated.harmInputs.find((input) => input.path === j.bad);
  assert.ok(!Object.hasOwn(updatedInput, 'files'));
  assert.equal(updatedInput.sha256, digest());
  assert.equal(updated.pins.find((pin) => pin.path === j.bad).sha256, digest());
  assert.ok(lastCheckChange(f).files.some((file) => file.path === j.bad && file.before === before && file.after === digest()));
});

test('c1. negative control (passes at base): harm cases alone behave as today; a JSON input without "files" pins only itself', T, () => {
  const j = judgeDir();
  const f = start(j, ['--harm', `${done(j.judge)} ${j.bad}`]);
  const g = f.nana('gate', 't1');
  assert.equal(g.code, 0, g.all);
  assert.deepEqual(pinned(f).filter((p) => p.startsWith(j.dir)).sort(), [j.bad, j.judge].sort());
  const d = f.nana('drive', 't1');
  assert.equal(d.code, 0, d.all);
  const pass = start(j, ['--harm', `${done(j.judge)} ${j.good}`]);
  const pg = pass.nana('gate', 't1');
  assert.equal(pg.code, 1, pg.all);
  assert.match(pg.all, /cannot fail on harm/, pg.all);
  assert.ok(!existsSync(path.join(pass.taskDir, 'integrated.json')));
});
