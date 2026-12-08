// Origin: A-0
// Done check for jstack A-0 (prose only, and labelled so: it reads the wording of the Front's rule,
// not behaviour; behaviour is measured in the next comparison run). Run from a jstack checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

const skill = readFileSync(path.join(process.cwd(), 'skills', 'build', 'SKILL.md'), 'utf8');
const section = (n) => { const i = skill.indexOf(`## ${n}.`); const j = skill.indexOf('\n## ', i + 1); return skill.slice(i, j < 0 ? undefined : j); };
const sentences = (t) => t.replace(/\n(?!\n)/g, ' ').split(/(?<=[.!?])\s+/);

test('section 3 says an open order or preference question never holds back an approved task that can start', () => {
  const s3 = section(3);
  const hit = sentences(s3).filter((x) => /question/i.test(x) && /\b(order|preference)/i.test(x) && /\b(never|not|no)\b[^.]*\b(hold|block|wait|delay|precondition)/i.test(x));
  assert.ok(hit.length >= 1, 'no sentence in section 3 says an ordering question never holds back an eligible approved task');
  assert.ok(sentences(s3).some((x) => /answer/i.test(x) && /(not yet started|unstarted|not started)/i.test(x)), 'section 3 does not say the answer reorders only tasks not yet started');
});

test('must preserve: start refuses until depends-on tasks have integrated', () => {
  assert.match(section(3), /depends-on tasks have integrated[^.]*refuses|refuses[^.]*depends-on/);
});

test('must preserve: no sentence makes waiting for an answer a precondition for starting an eligible approved task', () => {
  const bad = sentences(skill).filter((x) => /\bwait (for|on) (the owner|an answer|the answer)\b[^.]*\bbefore (you )?start/i.test(x));
  assert.deepEqual(bad, []);
});
