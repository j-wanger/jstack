// Structural outcome/coverage checks. Journey depth remains a review judgment.
import { readFileSync } from 'node:fs';
import { planRows, section, tables } from './trace.mjs';

export const compareWords = (s) => s.replace(/[*_`"'“”‘’]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const ids = (s) => s.split(/[,;\s]+/).map((s) => s.replace(/[*`]/g, '')).filter(Boolean);
const builderProducer = (s) => /(?:^|[^\w-])builder\b/.test(s);
// A spaced dash introduces a description up to the next comma or semicolon.
// A possessive continuation describes the preceding builder's own work.
function producers(s) {
  const names = [];
  const text = s.toLowerCase().replace(/[*_`"“”]/g, '').replace(/\([^)]*\)/g, '');
  for (const item of text.split(/[,;]/)) {
    // Keep the description for builder detection, but "and" in a description
    // joins details about that producer, not two independent producers.
    const dash = item.search(/\s[-–—]\s/);
    const parts = (dash < 0 ? item : item.slice(0, dash)).split(/\band\b/);
    if (dash >= 0) parts[parts.length - 1] += item.slice(dash);
    for (const part of parts) {
      const name = part.trim();
      if (!name) continue;
      if (names.length && builderProducer(names.at(-1)) && /^(?:its|their|his|her)\s+/.test(name)) continue;
      names.push(name);
    }
  }
  return names;
}
const empty = (s) => /^(?:|[-—–?]|n\/?a|tbd|todo|pending|none)$/i.test(s.trim());

export function outcomes(text) {
  // Check every Outcomes section, including tables under its subheadings.
  let level = 0;
  const body = text.split(/\r?\n/).map((line) => {
    const heading = /^(#{1,6})\s*(.*)$/.exec(line);
    if (heading && (!level || heading[1].length <= level)) {
      level = /^Outcomes\b/i.test(heading[2]) ? heading[1].length : 0;
    }
    return level ? line : '';
  }).join('\n');
  const columns = ['id', "owner's words", 'journey', 'evidence', 'by', 'plan rows'];
  return tables(body).filter((t) => columns.every((c) => t.header.includes(c))).flatMap((t) =>
    t.rows.map((r) => Object.fromEntries(columns.map((c) => [c, r.cells[t.header.indexOf(c)] ?? '']))))
    .map((r) => ({ id: r.id.replace(/[*`]/g, ''), words: r["owner's words"], journey: r.journey, evidence: r.evidence, by: r.by, planRows: ids(r['plan rows']) }));
}

export function requestSentences(text) {
  return text.split(/\r?\n/).filter((l) => l.trim() && !/^\s*#/.test(l))
    .flatMap((l) => {
      const line = l.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)?/, '').replace(/[*_`]/g, '').trim();
      const sentences = [];
      let start = 0;
      for (const m of line.matchAll(/(?<=[.!?])\s+|(?<=[.!?]["”'])\s+/g)) {
        // Only these abbreviations suppress a boundary, and only before a lowercase word.
        if (/(?:^|\W)(?:e\.g\.|i\.e\.|vs\.|etc\.)["”']?$/i.test(line.slice(0, m.index))
          && /^\p{Ll}/u.test(line.slice(m.index + m[0].length))) continue;
        sentences.push(line.slice(start, m.index));
        start = m.index + m[0].length;
      }
      sentences.push(line.slice(start));
      return sentences;
    }).filter(Boolean);
}

export function checkPlanText(text, request) {
  return validatePlan(text, planRows(text), outcomes(text), request);
}

function validatePlan(text, tasks, rows, request) {
  const problems = [];
  // References may name either kind. Reject ambiguity before a Map or find selects a winner.
  const seen = new Set();
  for (const [records, kind] of [[tasks, 'duplicate-plan-id'], [rows, 'duplicate-outcome-id']]) {
    for (const { id } of records) {
      if (!id) continue;
      if (seen.has(id)) problems.push({ kind, id });
      seen.add(id);
    }
  }
  if (problems.length) return { ok: false, problems };
  for (const r of tasks) if (!r.promises.trim()) problems.push({ kind: 'missing-promises', id: r.id });
  const planIds = new Set(tasks.map((r) => r.id).filter(Boolean));
  const graph = new Map(tasks.map((r) => [r.id, r.dependsOn]));
  for (const r of tasks) for (const dependency of r.dependsOn) {
    if (!planIds.has(dependency)) problems.push({ kind: 'unknown-dependency', id: r.id, dependency });
  }
  // Strongly connected components report each cycle once, including self-dependencies.
  const indices = new Map(); const low = new Map(); const stack = []; const active = new Set();
  let index = 0;
  const visit = (id) => {
    indices.set(id, index); low.set(id, index++); stack.push(id); active.add(id);
    for (const dependency of graph.get(id) ?? []) {
      if (!planIds.has(dependency)) continue;
      if (!indices.has(dependency)) {
        visit(dependency); low.set(id, Math.min(low.get(id), low.get(dependency)));
      } else if (active.has(dependency)) low.set(id, Math.min(low.get(id), indices.get(dependency)));
    }
    if (low.get(id) !== indices.get(id)) return;
    const component = [];
    let member;
    do { member = stack.pop(); active.delete(member); component.push(member); } while (member !== id);
    if (component.length > 1 || graph.get(id)?.includes(id)) problems.push({ kind: 'dependency-cycle', ids: component });
  };
  for (const id of planIds) if (!indices.has(id)) visit(id);
  const known = new Set([...planIds, ...rows.map((r) => r.id)].filter(Boolean));
  const unknown = (id) => { if (!known.has(id)) problems.push({ kind: 'unknown-id', id }); };
  if (!rows.length) problems.push({ kind: 'missing-outcomes' });
  const sentences = request === undefined ? null : requestSentences(request);
  const normalized = sentences?.map(compareWords);
  for (const r of rows) {
    if (!/^O\d+$/.test(r.id)) problems.push({ kind: 'malformed-outcome-id', id: r.id });
    if (!r.planRows.some((id) => planIds.has(id))) problems.push({ kind: 'no-plan-row', id: r.id });
    if (empty(r.journey)) problems.push({ kind: 'no-journey', id: r.id });
    if (empty(r.evidence)) problems.push({ kind: 'no-evidence', id: r.id });
    if (!producers(r.by).some((p) => !builderProducer(p) && !empty(p))) problems.push({ kind: 'no-independent-evidence', id: r.id });
    for (const id of r.planRows) unknown(id);
    if (normalized && !normalized.includes(compareWords(r.words))) problems.push({ kind: 'not-verbatim', id: r.id });
  }
  const covered = new Set();
  for (const line of (section(text, 'Not in this plan') ?? '').split(/\r?\n/)) {
    const m = /^\s*[-*+]\s+(.+?)\s*->\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const target = m[2];
    if (/^cut:/i.test(target)) {
      if (!empty(target.slice(4))) covered.add(compareWords(m[1]));
    } else {
      const named = ids(target);
      for (const id of named) unknown(id);
      // A broken reference is reported as unknown-id, rather than duplicating an uncovered error.
      if (named.length) covered.add(compareWords(m[1]));
    }
  }
  for (const sentence of sentences ?? []) if (!covered.has(compareWords(sentence))) problems.push({ kind: 'uncovered-sentence', text: sentence });
  return { ok: problems.length === 0, problems };
}

export function checkPlan(plan, request) {
  return checkPlanText(readFileSync(plan, 'utf8'), request ? readFileSync(request, 'utf8') : undefined);
}

function selectedRow(plan, row) {
  const text = readFileSync(plan, 'utf8');
  const tasks = planRows(text);
  const rows = outcomes(text);
  const checked = validatePlan(text, tasks, rows);
  if (!checked.ok) throw new Error(`plan check refused: ${checked.problems.map((p) => `${p.kind}${p.id ? ` ${p.id}` : ''}`).join('; ')}`);
  const task = tasks.find((r) => r.id === row);
  if (!task) throw new Error(`unknown plan row ${row}`);
  return { task, served: rows.filter((r) => r.planRows.includes(row)) };
}

// Resolve all three bindings against the same validated file contents.
export function bindPlanRow(plan, row, brief, cuts, reason) {
  const { task, served } = selectedRow(plan, row);
  return {
    servedOutcomes: bindOutcomes(served, brief),
    servedPromises: bindPromises(task, brief, cuts, reason),
    dependencies: task.dependsOn,
  };
}

export function rowPromises(plan, row, brief, cuts, reason) {
  return bindPromises(selectedRow(plan, row).task, brief, cuts, reason);
}

function bindPromises(task, brief, cuts = [], reason) {
  const promises = task.promises === 'none' ? [] : task.promises.split(';').map((p) => p.trim()).filter(Boolean);
  for (const cut of cuts) {
    if (!promises.some((p) => compareWords(p) === compareWords(cut))) throw new Error(`--cut names no promise of row ${task.id}: ${cut}`);
  }
  if (cuts.length && !/^owner\b/.test(reason ?? '')) throw new Error('--cut needs --reason "owner <date>: <words>"');
  const words = compareWords(bindingSection(brief, 'Promises'));
  const result = promises.map((text) => ({ text, cut: cuts.some((c) => compareWords(c) === compareWords(text)) }));
  const missing = result.filter((p) => !p.cut && !words.includes(compareWords(p.text)));
  if (missing.length) throw new Error(`start refused: brief is missing promises ${missing.map((p) => `"${p.text}"`).join(', ')}; include them in ## Promises or use --cut "<promise>" with --reason "owner <date>: <words>"`);
  return result.map((p) => p.cut ? { ...p, reason } : p);
}

export function rowOutcomes(plan, row, brief) {
  return bindOutcomes(selectedRow(plan, row).served, brief);
}

function bindOutcomes(served, brief) {
  const outcomeSection = bindingSection(brief, 'Outcomes');
  const words = compareWords(outcomeSection);
  const briefIds = new Set(outcomeSection.match(/\bO\d+\b/g) ?? []);
  const missing = served.filter((r) => !briefIds.has(r.id) || !words.includes(compareWords(r.words)));
  if (missing.length) throw new Error(`start refused: brief is missing outcomes ${missing.map((r) => r.id).join(', ')} (id and owner's words verbatim required)`);
  return served;
}

// Excluded subsections do not carry outcomes or promises.
function bindingSection(brief, name) {
  let excludedLevel = null;
  return (section(brief, name) ?? '').split(/\r?\n/).filter((line) => {
    const h = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
    if (h) {
      const level = h[1].length;
      if (excludedLevel !== null && level <= excludedLevel) excludedLevel = null;
      // Normalize only the heading. Apply the same spelling rules to the exclusion and its exception.
      const title = compareWords((h[2] ?? '').replace(/-/g, ' ')).replace(/^\d+[.)]\s+/, '');
      const binding = /\b(?:must|shall) not block\b/.test(title);
      if (excludedLevel === null && !binding && /^(?:not in scope|out of scope|not in this task)\b/.test(title)) excludedLevel = level;
    }
    return excludedLevel === null;
  }).join('\n');
}
