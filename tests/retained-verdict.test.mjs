// Origin: a quoted verdict in a long blocked repair report hid the first line from the suite-red Lead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, run, leadPrompt, runsOf, T } from './s3a-fixture.mjs';

const verdict = 'VERDICT: BLOCKED';
const quoted = 'The previous builder said "VERDICT: BLOCKED" in its report.';
const filler = 'detail\n'.repeat(45);
const end = '\nCONCLUSION';
const cases = [
  ['quoted verdict in the last 40 lines', verdict + '\n' + filler + quoted + end],
  ['a cut line starts with the verdict', verdict + '\nprefix: ' + verdict + '\n' + 'x'.repeat(40000 - verdict.length - 1 - end.length) + end],
  ['an uncut verdict after blank lines', '\n\n' + verdict + end],
];

for (const [name, report] of cases) {
  test(`suite-red Lead receives the original verdict at the top (${name})`, T, async t => {
    const { f } = setup({ kind: 'notfixed' }, ['build-ok'], { lead: ['park'] });
    t.after(() => rmSync(f.root, { recursive: true, force: true }));
    const build = await run(f, 'build', 't1', '--wait');
    assert.equal(build.code, 0, build.all);
    assert.equal((await run(f, 'check', 't1')).code, 1);
    const blocked = join(f.root, 'blocked.mjs');
    writeFileSync(blocked, `#!${process.execPath}\nconsole.log(${JSON.stringify(report)});\n`, { mode: 0o755 });
    f.env.JSTACK_PI = blocked;
    const repair = await run(f, 'build', 't1', '--wait', '--message', 'Investigate the failing suite.');
    assert.equal(repair.code, 0, repair.all);
    const drive = await run(f, 'drive', 't1');
    assert.equal(drive.code, 1, drive.all);
    const prompt = leadPrompt(f, '001-suite-red');
    const file = join(f.taskDir, 'runs', runsOf(f, 'build').at(-1), 'report.md');
    assert.ok(prompt.includes(file), drive.all);
    const body = prompt.split(file + '\n')[1].split('\n## Stop output')[0].trim();
    assert.equal(body.split('\n')[0], verdict);
    assert.ok(body.endsWith(end));
    assert.ok(body.length < 42000);
    if (report.includes(quoted)) assert.ok(body.includes(quoted));
    if (report.length > 40000) assert.match(body, /earlier characters of these lines cut/);
    if (report.length < 40) assert.equal(body, report.trim());
  });
}
