// Origin: Run 8 follow-up. Exercise the plan, done count and landing check as one task.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fixture } from './helpers.mjs';

test('a pinned interaction at the reviewed revision supports separate outcome and promise citations', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ui-outcome-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A small stand-in checks the wiring without a browser dependency or live agent.
  const check = path.join(dir, 'journey.mjs');
  writeFileSync(check, "import fs from 'node:fs'; if (!fs.existsSync('feature.txt')) process.exit(1); console.log('interaction passed');");
  const command = 'node ' + check;
  const plan = path.join(dir, 'plan.md');
  const doc = readFileSync(new URL('../docs/ui-check.md', import.meta.url), 'utf8');
  writeFileSync(plan, doc.split('```markdown\n')[1].split('```')[0].replaceAll('/scratch/journey.mjs', check));
  const promise = 'Undo restores the input';
  const brief = '# Editor\n## Outcomes\nO1 Lighten my photo by a small percentage.\n## Promises\n' + promise;
  const done = "echo 'ok [pos] example'; echo 'ok [neg] refusal'; test -f feature.txt";
  const f = fixture(['build-ok', 'review-land'], { checks: ['true'], brief, extra: [
    '--playbook','feature','--row','P1','--plan',plan,'--done',done,'--min-cases','pos=1,neg=1',
    '--land-check',command,'--pin',check,
  ] });
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const drive = f.nana('drive','t1');
  assert.equal(drive.code, 0, drive.all);
  const report = () => JSON.parse(f.nana('report','t1','--json').out);
  const before = report();
  assert.equal(before.integrated.tip, before.landChecks.revision);
  assert.equal(before.landChecks.pass, true);
  assert.deepEqual(before.needsCitation, { outcomes:['O1'], promises:[promise] });
  const evidence = before.landChecks.results[0];
  assert.equal(evidence.command, command);
  assert.ok(readFileSync(path.join(f.taskDir, 'SUMMARY.md'),'utf8').includes(evidence.log));
  for (const [flag, id] of [['--outcome','O1'],['--promise',promise]]) {
    const cite = f.nana('claim','t1',flag,id,'--cite',evidence.log,'Interaction passed in the fixture');
    assert.equal(cite.code, 0, cite.all);
  }
  assert.deepEqual(report().needsCitation, { outcomes:[], promises:[] });
});
