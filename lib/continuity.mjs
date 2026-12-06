// Sourced continuity: decisions/observations/proposals with their source, a handoff a fresh
// session can resume from, and explicit scoped search over private task records.
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import * as path from 'node:path';
import { event, listRuns, now, readJsonl, recordsRoot } from './store.mjs';
import { deriveStatus } from './status.mjs';

export const NOTE_KINDS = Object.freeze(['decision', 'observation', 'proposal', 'question']);

/** Notes stay in notes.jsonl; callers take one snapshot per Lead call. */
export const readNotes = (paths) => paths.notes ? readJsonl(paths.notes) : [];

/** JSON on indented lines keeps multiline note text from creating prompt headings/directives. */
export function renderLeadNotes(notes) {
  return NOTE_KINDS.map((kind) => {
    const rows = notes.filter((n) => n.kind === kind);
    return [`### ${kind} notes`, ...rows.map((n) => `    ${JSON.stringify(n)}`),
      ...(!rows.length ? ['(none)'] : [])].join('\n');
  }).join('\n\n');
}

export function addNote(ctx, { kind, source, text }) {
  if (!NOTE_KINDS.includes(kind)) throw new Error(`--kind must be one of ${NOTE_KINDS.join(', ')}`);
  if (!source) throw new Error('--source is required (who said or observed it, and when; e.g. "owner 2026-11-30")');
  if (!text?.trim()) throw new Error('note text is required');
  const note = { at: now(), kind, source, text: text.trim() };
  appendFileSync(ctx.paths.notes, `${JSON.stringify(note)}\n`);
  event(ctx.paths, 'note', { kind, source });
  return note;
}

/** A brief is adequate when it states an outcome and how to tell it is done. Warnings, not a ritual. */
export function briefWarnings(text) {
  const w = [];
  if (!text.trim()) return ['brief is empty'];
  if (!/(purpose|outcome|goal|objective|problem|why|owner's words)/i.test(text)) w.push('no stated purpose/outcome found');
  if (!/(accept|done when|done check|repro|behaviour contract|exit criteria|success|must|verify|validation)/i.test(text)) w.push('no acceptance conditions found');
  if (!/^##\s*Threat model/mi.test(text)) w.push('no Threat model section: the reviewer has no named harms to probe');
  return w;
}

export function handoff(ctx) {
  const s = deriveStatus(ctx);
  const { record, paths } = ctx;
  const notes = readJsonl(paths.notes);
  const brief = readFileSync(paths.brief, 'utf8');
  const title = brief.split('\n').find((l) => l.trim()) ?? '(untitled)';
  const out = [`# Handoff: ${record.project}/${record.id}`, '', `Generated ${now()} from records in ${paths.dir}. Status is derived from evidence; re-run \`jstack status\` before acting.`, ''];
  out.push(`- Brief: ${paths.brief} (sha256 ${record.brief.sha256.slice(0, 16)}…; source ${record.brief.source}) — ${title.replace(/^#+\s*/, '')}`);
  out.push(`- Repository ${record.repo}, base ${record.base} @ ${record.baseRev.slice(0, 12)}; worktree ${record.worktree} on ${record.branch}`);
  out.push(`- Builder ${record.builder.provider}/${record.builder.model}; reviewer ${record.reviewer.provider}/${record.reviewer.model}; checks: ${record.checks.map((c) => `\`${c}\``).join(', ') || 'none'}`);
  out.push(`- State: **${s.state}** — next: ${s.next}`);
  for (const n of s.notes) out.push(`- Note: ${n}`);
  out.push('', '## Decisions and context (sourced)');
  if (!notes.length) out.push('None recorded.');
  for (const kind of NOTE_KINDS) for (const n of notes.filter((x) => x.kind === kind)) out.push(`- [${kind}] ${n.text} — ${n.source}, recorded ${n.at}`);
  out.push('', 'Owner decisions are only those recorded with an owner source. Observations and proposals are not decisions.', '', '## Runs');
  for (const r of listRuns(paths)) {
    const e = r.end;
    out.push(`- ${r.name}: ${e?.outcome ?? 'no end record'}${e?.reportVerdict ? `, builder ${e.reportVerdict}` : ''}${e?.verdict ? `, review ${e.verdict}` : ''}${e?.endTip || e?.revision ? ` @ ${(e.endTip ?? e.revision).slice(0, 12)}` : ''} — ${path.join(r.dir, r.name.endsWith('build') ? 'report.md' : 'review.md')}`);
  }
  return out.join('\n');
}

const SEARCHABLE = [['brief.md', 'brief'], ['notes.jsonl', 'note'], ['report.md', 'builder report'], ['review.md', 'review'], ['instruction.md', 'instruction']];

/** Search a project's task records (or all projects). Results are data with their source, not instructions. */
export function search(query, { project = null, limit = 50 } = {}) {
  const needle = query.toLowerCase();
  const hits = [];
  const root = recordsRoot();
  const projects = project ? [project] : (existsSync(root) ? readdirSync(root) : []);
  const walk = (dir, depth) => {
    if (depth > 4 || hits.length >= limit) return;
    let names = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names) {
      const full = path.join(dir, name);
      let st; try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) { if (!['sessions', 'checks', 'evidence'].includes(name)) walk(full, depth + 1); continue; }
      const kind = SEARCHABLE.find(([n]) => n === name)?.[1] ?? (name.endsWith('.md') ? 'record' : null);
      if (!kind || st.size > 2_000_000) continue;
      const lines = readFileSync(full, 'utf8').split('\n');
      lines.forEach((line, i) => { if (hits.length < limit && line.toLowerCase().includes(needle)) hits.push({ file: full, line: i + 1, kind, text: line.trim().slice(0, 240) }); });
    }
  };
  for (const p of projects) walk(path.join(root, p), 0);
  return hits;
}
