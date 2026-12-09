// Origin: G-1a
// Done check for jstack G-1a: several unintegrated tasks may share one repository, gated by the plan's
// depends-on column. `plan check` reads depends-on; `start --row` refuses until every dependency row
// has a task whose landed tip is on the base, and refuses a second unintegrated task for the same plan
// and row; a torn task.json in the project crashes the look-up naming the file; a task branch is
// never a base; the Front's rule and its must-preserve test say so. Run from a jstack checkout root:
//   node --test --test-concurrency=4 <this file>
// Fixtures: tests/helpers.mjs (temp repos, fake pi, fake claude).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const { fixture } = await import(pathToFileURL(path.resolve(ROOT, 'tests/helpers.mjs')).href);
const BIN = path.resolve(ROOT, 'bin/jstack.mjs');
const PLAN = readFileSync(path.resolve(ROOT, 'tests/fixtures/outcomes/plan-complete.md'), 'utf8');
const T = { timeout: 240000 };
const NO_DATA = ['--no-data', 'the fixture change reads no surface it does not write'];
const NO_HARM = ['--no-harm', 'fixture tests existing behaviour, not judge sensitivity'];

function planCheck(text) {
  const dir = mkdtempSync(path.join(tmpdir(), 'g1a-plan-'));
  const plan = path.join(dir, 'plan.md');
  writeFileSync(plan, text);
  const r = spawnSync(process.execPath, [BIN, 'plan', 'check', plan, '--json'], { encoding: 'utf8' });
  let j = null;
  try { j = JSON.parse(r.stdout); } catch { /* below */ }
  assert.ok(j && Array.isArray(j.problems), `stage: plan check --json gave no problems list: ${r.stdout}${r.stderr}`);
  return j;
}
const kinds = (j) => j.problems.map((p) => p.kind).sort();
const planFile = (tag) => { const p = path.join(mkdtempSync(path.join(tmpdir(), `g1a-${tag}-`)), 'plan.md'); writeFileSync(p, PLAN); return p; };
// Nothing of a refused start may exist: no records directory, no task record, no worktree, no branch.
function nothingCreated(f, id) {
  assert.equal(existsSync(path.join(f.root, 'records', 'proj', id)), false, `a refused start left the records directory records/proj/${id}`);
  assert.equal(existsSync(path.join(f.root, 'records', 'proj', id, 'task.json')), false, `a refused start left records/proj/${id}/task.json`);
  assert.equal(existsSync(path.join(f.root, 'worktrees', 'proj', id)), false, `a refused start left a worktree for ${id}`);
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/jstack/${id}`], { cwd: f.repo }).status, 1, `a refused start left branch jstack/${id}`);
}

const BRIEF_P1 = '# Camera\n\n## Purpose\nAdd feature.txt.\n\n## Outcomes\n- O1: "Show live tips while I frame a shot." Journey: launch; camera; tip.\n- O4: "Later I want to plug in a Canon or Sony camera, so don\'t block that." Journey: one interface.\n';
const BRIEF_P2 = '# Editing\n\n## Purpose\nAdd t2/feature.txt.\n\n## Outcomes\n- O2: "Save my edits and let me reopen them later." Journey: launch; open a photo; edit; save; quit; relaunch; reopen.\n';

// t1 started for plan A row P1 (not landed), plus a helper that starts another task for a row.
function rowFixture() {
  const planA = planFile('planA');
  const f = fixture(['build-ok', 'review-land'], { extra: ['--plan', planA, '--row', 'P1'], brief: BRIEF_P1 });
  const briefs = { P1: path.join(f.root, 'brief-p1.md'), P2: path.join(f.root, 'brief-p2.md') };
  writeFileSync(briefs.P1, BRIEF_P1); writeFileSync(briefs.P2, BRIEF_P2);
  const startRow = (id, plan, row, ...extra) => f.nana('start', '--repo', f.repo, '--brief', briefs[row], '--id', id, ...NO_DATA, ...NO_HARM, '--check', 'test -f feature.txt', '--plan', plan, '--row', row, ...extra);
  return { f, planA, startRow };
}
// A hand-written task record (and optionally integrated.json) in the fixture's project.
function writeRecord(f, id, fields, integrated) {
  const dir = path.join(f.root, 'records', 'proj', id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'task.json'), JSON.stringify({ schema: 1, id, project: 'proj', base: 'main', branch: `jstack/${id}`, ...fields }));
  if (integrated) writeFileSync(path.join(dir, 'integrated.json'), JSON.stringify(integrated));
}

test('1. plan check reads depends-on: an unknown row is unknown-dependency, a loop is dependency-cycle (either header spelling)', () => {
  const unknown = PLAN.replace('| edit test | P1 |', '| edit test | P9 |');
  assert.notEqual(unknown, PLAN, 'stage: mutation did not apply');
  let j = planCheck(unknown);
  assert.deepEqual(kinds(j), ['unknown-dependency'], `P2 depends on a row that does not exist: ${JSON.stringify(j.problems)}`);
  assert.match(JSON.stringify(j.problems), /P9/, 'the problem names the unknown dependency');
  const cycle = PLAN.replace('| tips test | none |', '| tips test | P3 |');
  assert.notEqual(cycle, PLAN, 'stage: mutation did not apply');
  j = planCheck(cycle);
  assert.deepEqual(kinds(j), ['dependency-cycle'], `P1 -> P3 -> P2 -> P1: ${JSON.stringify(j.problems)}`);
  const hyphen = cycle.replace('| depends on |', '| depends-on |');
  assert.notEqual(hyphen, cycle, 'stage: header mutation did not apply');
  assert.deepEqual(kinds(planCheck(hyphen)), ['dependency-cycle'], 'the skill\'s `depends-on` header spelling is read too');
  const loop = j.problems.find((p) => p.kind === 'dependency-cycle');
  for (const id of ['P1', 'P2', 'P3']) assert.ok((loop.ids ?? []).includes(id), `dependency-cycle ids name ${id}: ${JSON.stringify(loop)}`);
  // Cells split on commas and whitespace; none, - or empty mean no dependency; a row depending on itself is a cycle.
  for (const [from, to, want, why] of [
    ['| style test | P2 |', '| style test | P1, P2 |', [], 'P3 depends on `P1, P2` (comma list)'],
    ['| style test | P2 |', '| style test | P1 P2 |', [], 'P3 depends on `P1 P2` (space list)'],
    ['| tips test | none |', '| tips test | - |', [], 'P1 depends on `-` (none)'],
    ['| tips test | none |', '| tips test |  |', [], 'P1 has an empty depends-on cell (none)'],
    ['| tips test | none |', '| tips test | P1 |', ['dependency-cycle'], 'P1 depends on itself'],
  ]) {
    const text = PLAN.replace(from, to);
    assert.notEqual(text, PLAN, `stage: mutation did not apply (${why})`);
    const r = planCheck(text);
    assert.deepEqual(kinds(r), want, `${why}: ${JSON.stringify(r.problems)}`);
  }
});

test('2. start --row refuses a row whose depends-on task has not landed on the new task\'s base (matched by repo, realpath of plan, and row), creates nothing, and records dependsOn once it has', T, () => {
  const { f, planA, startRow } = rowFixture();
  const planB = planFile('planB');
  // A landed P1 of plan A from another repository (same project name): it must not satisfy this repository's P2.
  const mainHead = f.g('rev-parse', 'refs/heads/main');
  writeRecord(f, 'other', { repo: '/elsewhere/proj', plan: planA, row: 'P1' }, { tip: mainHead, base: 'main', previousBaseHead: mainHead });
  const early = startRow('t2', planA, 'P2');
  assert.notEqual(early.code, 0, `P2 started while its dependency P1 (task t1) is started but not landed: ${early.all}`);
  assert.match(early.all, /P1/, 'the refusal names the dependency row');
  assert.match(early.all, /\bt1\b/, 'the refusal names the blocking task');
  nothingCreated(f, 't2');
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', `stage: t1 did not land: ${d.all}`);
  const landed = JSON.parse(readFileSync(path.join(f.taskDir, 'integrated.json'), 'utf8'));
  assert.ok(landed.tip && landed.previousBaseHead && landed.tip !== landed.previousBaseHead, `stage: integrated.json has no tip/previousBaseHead: ${JSON.stringify(landed)}`);
  const otherPlan = startRow('t2b', planB, 'P2');
  assert.notEqual(otherPlan.code, 0, `a P1 from another plan file does not satisfy this plan's P2: ${otherPlan.all}`);
  assert.match(otherPlan.all, /P1/);
  nothingCreated(f, 't2b');
  // "Ancestor of the base" means the new task's base, not the dependency's: develop does not contain t1's tip.
  f.g('branch', 'develop', landed.previousBaseHead);
  const dev = startRow('t2d', planA, 'P2', '--base', 'develop');
  assert.notEqual(dev.code, 0, `t1 landed on main but not on develop; a P2 task based on develop must be refused: ${dev.all}`);
  assert.match(dev.all, /P1/); assert.match(dev.all, /\bt1\b/);
  nothingCreated(f, 't2d');
  // integrated.json alone is not enough: t1's tip reverted out of main no longer satisfies P2.
  f.g('reset', '-q', '--hard', landed.previousBaseHead);
  const reverted = startRow('t2r', planA, 'P2');
  assert.notEqual(reverted.code, 0, `t1's tip is no longer on main, yet P2 started: ${reverted.all}`);
  assert.match(reverted.all, /P1/); assert.match(reverted.all, /\bt1\b/);
  nothingCreated(f, 't2r');
  f.g('reset', '-q', '--hard', landed.tip);
  // The plan is matched by realpath: the same file through a symlink satisfies the dependency.
  const link = path.join(f.root, 'planA-link.md');
  symlinkSync(planA, link);
  const ok = startRow('t2', link, 'P2');
  assert.equal(ok.code, 0, `P2 (plan A given through a symlink) must start once P1 has landed: ${ok.all}`);
  const rec = JSON.parse(readFileSync(path.join(f.root, 'records', 'proj', 't2', 'task.json'), 'utf8'));
  assert.deepEqual((rec.dependsOn ?? []).map((x) => [x.row, x.task, x.integratedTip]), [['P1', 't1', landed.tip]], `task.json dependsOn: ${JSON.stringify(rec.dependsOn)}`);
});

test('3. a second unintegrated task for the same plan and row is refused; once one has landed, any landed match satisfies a dependency (not the first or last match)', T, () => {
  const { f, planA, startRow } = rowFixture();
  // Ids are chosen so the landed match t1 sorts between unintegrated ones (t0 < t1 < tz).
  const built = f.nana('build', 't1', '--wait');
  assert.equal(built.code, 0, `stage: t1 did not build: ${built.all}`);
  const twin = startRow('t0', planA, 'P1');
  assert.notEqual(twin.code, 0, `a second unintegrated task for plan A row P1 was started beside t1: ${twin.all}`);
  assert.match(twin.all, /\bt1\b/, 'the refusal names the unintegrated task for that row');
  nothingCreated(f, 't0');
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', `stage: t1 did not land: ${d.all}`);
  const again = startRow('t0', planA, 'P1');
  assert.equal(again.code, 0, `with t1 landed, no other task for P1 is unintegrated: ${again.all}`);
  writeRecord(f, 'tz', { repo: f.repo, plan: planA, row: 'P1' });
  const p2 = startRow('t2', planA, 'P2');
  assert.equal(p2.code, 0, `three tasks match P1 (t0 and tz not landed, t1 landed); the landed one satisfies P2: ${p2.all}`);
  const rec = JSON.parse(readFileSync(path.join(f.root, 'records', 'proj', 't2', 'task.json'), 'utf8'));
  assert.deepEqual((rec.dependsOn ?? []).map((x) => [x.row, x.task]), [['P1', 't1']], `dependsOn names the landed match: ${JSON.stringify(rec.dependsOn)}`);
});

test('4. a torn task.json in the project crashes every --row look-up, naming the file; nothing is created', T, () => {
  const { f, planA, startRow } = rowFixture();
  const torn = path.join(f.root, 'records', 'proj', 'torn', 'task.json');
  mkdirSync(path.dirname(torn), { recursive: true });
  writeFileSync(torn, '{"schema": 1, "id": "torn", "repo": ');
  // Row P1 of a fresh plan has no dependency and no twin: the torn record is the only reason to refuse.
  const r = startRow('t2', planFile('planD'), 'P1');
  assert.notEqual(r.code, 0, `start --row went on past an unreadable task record: ${r.all}`);
  assert.ok(r.all.includes(torn), `the error names the torn file ${torn}: ${r.all}`);
  nothingCreated(f, 't2');
  const d = f.nana('drive', 't1');
  assert.equal(f.status().state, 'integrated', `stage: t1 did not land: ${d.all}`);
  const p2 = startRow('t3', planA, 'P2');
  assert.notEqual(p2.code, 0, `with P1 landed, start --row P2 still must not go on past an unreadable task record: ${p2.all}`);
  assert.ok(p2.all.includes(torn), `the error names the torn file ${torn}: ${p2.all}`);
  nothingCreated(f, 't3');
});

test('5. start refuses a task branch as base, explicit or through --repo <task worktree>, creating nothing', T, () => {
  const f = fixture(['build-ok']);
  const explicit = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't2', ...NO_DATA, ...NO_HARM, '--check', 'test -f feature.txt', '--base', 'jstack/t1');
  assert.notEqual(explicit.code, 0, `--base jstack/t1 was accepted: ${explicit.all}`);
  assert.match(explicit.all, /jstack\/t1/);
  nothingCreated(f, 't2');
  const implicit = f.nana('start', '--repo', f.worktree, '--brief', f.brief, '--id', 't3', ...NO_DATA, ...NO_HARM, '--check', 'test -f feature.txt');
  assert.notEqual(implicit.code, 0, `--repo <t1 worktree> silently based t3 on t1's branch: ${implicit.all}`);
  assert.match(implicit.all, /jstack\/t1/);
  nothingCreated(f, 't3');
  const real = f.nana('start', '--repo', f.worktree, '--brief', f.brief, '--id', 't4', ...NO_DATA, ...NO_HARM, '--check', 'test -f feature.txt', '--base', 'main');
  assert.equal(real.code, 0, `--repo <t1 worktree> with --base main names a real branch and must start: ${real.all}`);
});

test('6. (prose only: reads the wording, not behaviour; the next comparison run measures concurrently unintegrated tasks per repository) the Front rule allows several unintegrated tasks per repository, gated by depends-on, and says how to cut one repository behind a contract row', () => {
  const skill = readFileSync(path.resolve(ROOT, 'skills/build/SKILL.md'), 'utf8');
  const section = (n) => { const i = skill.indexOf(`## ${n}.`); const j = skill.indexOf('\n## ', i + 1); return skill.slice(i, j < 0 ? undefined : j); };
  const old = /at most one unintegrated task per repository/;
  assert.ok(!old.test(section(3)), 'SKILL.md section 3 still serialises tasks per repository');
  assert.match(section(3), /several unintegrated tasks (may )?share a repository/i, 'section 3 says several unintegrated tasks may share a repository');
  assert.match(section(3), /depends-on tasks have integrated[^.]*refuses|refuses[^.]*depends-on/i, 'section 3 says start refuses a task whose depends-on tasks have not integrated');
  assert.match(section(3), /one row has at most one unintegrated task/i, 'section 3 says one row has at most one unintegrated task');
  assert.match(section(3), /every plan[- ]table task with `?--plan\b/i, 'section 3 says every plan-table task is started with --plan/--row');
  assert.ok(!/will not drive again does not count/i.test(section(3)), 'section 3 still says a stopped task does not count, which the row gate contradicts');
  assert.match(section(3), /stopped task still holds its row/i, 'section 3 says a stopped task still holds its row (retry by driving it again)');
  assert.match(section(3), /base moved[^.]*drive[^.]*again/i, 'section 3 says a land stopped by a moved base is driven again');
  assert.match(section(1), /contract row/i, 'section 1 says how to split one repository behind a contract row');
  assert.match(section(1), /\.pbxproj|project[- ]file/i, 'the contract row pre-creates project-file entries');
  const readme = readFileSync(path.resolve(ROOT, 'README.md'), 'utf8');
  assert.ok(!old.test(readme), 'README limits still state the per-repository rule');
  assert.match(readme, /several unintegrated tasks/i, 'README says several unintegrated tasks may share a repository');
  assert.match(readme, /depends-on/, 'README names the depends-on gate');
  const a0 = readFileSync(path.resolve(ROOT, 'tests/a0-ordering-rule.test.mjs'), 'utf8');
  assert.ok(!old.test(a0), 'the must-preserve test still pins the old rule');
  assert.match(a0, /assert\.match\(section\(3\),[^)]*depends-on/, 'the replacement must-preserve test pins the depends-on rule in section 3');
  for (const title of ['section 3 says an open order or preference question', 'no sentence makes waiting for an answer a precondition']) {
    assert.ok(a0.includes(title), `the other A-0 test "${title}..." is kept`);
  }
});

test('control (passes at base): plans without dependency problems pass; a task without --row starts beside an unintegrated task; a row with no dependencies starts beside a task directory with no task.json; --base <real branch> starts', T, () => {
  assert.deepEqual(planCheck(PLAN).problems, [], 'the complete plan (P2 after P1, P3 after P2) has no problems');
  const { f, planA, startRow } = rowFixture();
  const s = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't2', ...NO_DATA, ...NO_HARM, '--check', 'test -f feature.txt');
  assert.equal(s.code, 0, `a task without --row starts beside an unintegrated task: ${s.all}`);
  // A start interrupted before task.json leaves a directory that is not a task.
  mkdirSync(path.join(f.root, 'records', 'proj', 'half'), { recursive: true });
  writeFileSync(path.join(f.root, 'records', 'proj', 'half', 'brief.md'), '# half\n');
  const other = planFile('planC');
  const p1 = startRow('t3', other, 'P1');
  assert.equal(p1.code, 0, `row P1 of another plan has no dependencies and no unintegrated twin: ${p1.all}`);
  const b = f.nana('start', '--repo', f.repo, '--brief', f.brief, '--id', 't4', ...NO_DATA, ...NO_HARM, '--check', 'test -f feature.txt', '--base', 'main');
  assert.equal(b.code, 0, `--base main is a real branch: ${b.all}`);
  void planA;
});
