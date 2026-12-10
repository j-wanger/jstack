// Playbooks: versioned per type of work. The Front fills the brief from a playbook's template; the
// builder gets the playbook's "Builder steps" section. A playbook's version is its content hash plus
// the jstack commit, recorded in the task so a run says which playbook text it followed.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as path from 'node:path';
import { git, sha256 } from './store.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIR = path.join(ROOT, 'playbooks');
const CONFIG = path.join(ROOT, 'lib', 'playbooks.json');

/** The machine fields of one playbook (lib/playbooks.json); prose stays in playbooks/<name>.md. */
export function playbookConfig(name) {
  const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
  if (!Object.hasOwn(config, name)) throw new Error(`playbook ${JSON.stringify(name)} has no entry in lib/playbooks.json`);
  return config[name];
}
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const sectionOf = (text, name) => (new RegExp(`^## ${literal(name)}\\s*\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(text) ?? [])[1]?.trim() ?? null;

export const playbookNames = () => readdirSync(DIR).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort();

export function playbookRecord(name) {
  const file = path.join(DIR, `${name}.md`);
  if (!/^[a-z-]+$/.test(name) || !existsSync(file)) throw new Error(`unknown playbook ${JSON.stringify(name)}; known: ${playbookNames().join(', ')}`);
  const text = readFileSync(file, 'utf8');
  const rev = git(ROOT, ['rev-parse', 'HEAD'], { allowFail: true });
  const dirty = git(ROOT, ['status', '--porcelain', '--', `playbooks/${name}.md`], { allowFail: true });
  return { name, sha256: sha256(text), jstackRev: rev.status === 0 ? rev.stdout.trim() : null, uncommitted: dirty.status === 0 && dirty.stdout.trim() !== '', text };
}

/** The sections the builder sees, in config order: [{ name, text }]; text is null where the playbook lacks one. */
export function builderSections(playbook) {
  if (!playbook?.text) return [];
  return playbookConfig(playbook.name).builderSections.map((name) => ({ name, text: sectionOf(playbook.text, name) }));
}

/** The playbook text the Lead reads: the configured span (Front steps up to Builder steps) dropped. */
export function leadText(playbook) {
  const [from, to] = playbookConfig(playbook.name).leadDrop;
  return playbook.text.replace(new RegExp(`^## ${literal(from)}[\\s\\S]*?(?=^## ${literal(to)})`, 'm'), '').trim();
}
