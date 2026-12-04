// Playbooks: versioned per type of work. The Front fills the brief from a playbook's template; the
// builder gets the playbook's "Builder steps" section. A playbook's version is its content hash plus
// the jstack commit, recorded in the task so a run says which playbook text it followed.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { git, sha256 } from './store.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIR = path.join(ROOT, 'playbooks');

export const playbookNames = () => readdirSync(DIR).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();

export function playbookRecord(name) {
  const file = path.join(DIR, `${name}.md`);
  if (!/^[a-z-]+$/.test(name) || !existsSync(file)) throw new Error(`unknown playbook ${JSON.stringify(name)}; known: ${playbookNames().join(', ')}`);
  const text = readFileSync(file, 'utf8');
  const rev = git(ROOT, ['rev-parse', 'HEAD'], { allowFail: true });
  const dirty = git(ROOT, ['status', '--porcelain', '--', `playbooks/${name}.md`], { allowFail: true });
  return { name, sha256: sha256(text), jstackRev: rev.status === 0 ? rev.stdout.trim() : null, uncommitted: dirty.status === 0 && dirty.stdout.trim() !== '', text };
}

/** The "## Builder steps" section of the recorded playbook text, or null. */
export function builderSteps(playbook) {
  if (!playbook?.text) return null;
  const m = /^## Builder steps\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(playbook.text);
  return m ? m[1].trim() : null;
}

/** The playbook's "Check changes" rule, which the builder sees with its steps: the agent that proposes a check change must see it. */
export function checkChanges(playbook) {
  if (!playbook?.text) return null;
  const m = /^## Check changes\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(playbook.text);
  return m ? m[1].trim() : null;
}

/** The playbook's stated limits ("Builds N, reviews M." under ## Defaults), applied unless the request sets its own. */
export function playbookLimits(playbook) {
  const m = /Builds\s+(\d+),\s*reviews\s+(\d+)/i.exec(playbook?.text ?? '');
  return m ? { builds: Number(m[1]), reviews: Number(m[2]) } : {};
}
