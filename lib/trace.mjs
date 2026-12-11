// The decision-to-data trace gate (build skill §1). Checks in code, so a skipped or after-the-fact
// trace blocks the plan instead of thinning it:
//   G1: every plan line rests on trace rows that exist, or says "no external data" (and no row says it
//       feeds that line); a negative data claim rests on an absence row; every measured row quotes
//       whole output lines that a logged probe of probes.sh (or, for the reader's own rows, the logged
//       reader) actually printed.
//   G2 (partial): an H row whose only source is a projection is not a match.
//   G3: each prediction was committed before the probe that measures it, and none changed or vanished
//       after; a row committed in a later round may not be a match when a probe had already printed its
//       quoted result before its commit. The log is mirrored, line for line, under the records root
//       when it is written, so a log deleted and rebuilt after the fact no longer matches its mirror.
//   G4 (reader): a `jstack trace read` entry after the probes, by the cross-vendor reader or by a
//       fallback logged only after that reader failed; its output is unchanged, has the five headings
//       and a "Gaps: <n>" line, and every RD row it names reaches the trace.
// The log is a hash-chained JSON-lines sidecar beside the trace (<trace>.jsonl); only `trace commit`,
// `trace probe` and `trace read` write it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { now, recordsRoot, sha256 } from './store.mjs';

export const NO_DATA = 'no external data';
export const ASSUMES = 'What this plan assumes about your data';
export const SAME_FAMILY = 'same-family reader';
export const DEFAULT_READER = 'openai-codex/gpt-6.1-sol:medium';
export const KINDS = ['entity', 'relation', 'quantity', 'absence', 'projection', 'effect', 'invariant', 'pre-mortem'];
export const READER_HEADINGS = ['Re-derive', 'Audit binding', 'Recompute', 'Bounded profile', 'Spot-check L'];
const ID = /\b[A-Z]{1,3}\d+[a-z]?\b/g;
const ROW_ID = new RegExp(`^${ID.source}$`);
const RD = /\bRD\d+\b/g;
const EMPTY = /^(|-|—|–|\?|n\/?a|tbd|todo|pending|none)$/i;
// A prediction may be "none" (an absence row, a duplicate count); only blanks and placeholders are missing.
const NO_PREDICTION = /^(|-|—|–|\?|n\/?a|tbd|todo|pending)$/i;
// Wording that says the data lacks something or cannot support something. Requirement wording ("show an
// error when the file is missing", "reject unknown flags") is not a data claim, so bare "missing" and
// "unknown" are not matched, and a line that rests on "no external data" alone is not checked.
const NEGATIVE = new RegExp([
  String.raw`\b(?:cannot|can't|can not|could not|couldn't)\s+(?:be\s+)?(?:told|tell|distinguish\w*|separat\w*|deriv\w*|know\w*|identif\w*|determin\w*|link\w*|join\w*|recover\w*|reconstruct\w*|comput\w*|count\w*|measur\w*|match\w*|found|find|trac\w*)`,
  String.raw`\bimpossible\b`,
  String.raw`\b(?:lacks?|lacking)\b`,
  String.raw`\bno\s+(?:[\w-]+\s+){0,2}(?:data|records?|fields?|columns?|flags?|status|source|history|way|keys?|timestamps?|ids?|values?)\b`,
  String.raw`\b(?:is|are|was|were)\s+(?:always\s+|often\s+|usually\s+)?(?:unknown|missing|absent|unavailable|unrecorded|untracked)\b`,
  String.raw`\b(?:is|are|was|were)(?:\s+not|n't)\s+(?:\w+\s+)?(?:recorded|stored|present|available|tracked|kept|logged|flagged|captured|included|exported|marked|distinguish\w*|derivable|known|possible|supported|listed|reported)\b`,
  String.raw`\b(?:does|do|did)(?:\s+not|n't)\s+(?:have|contain|record|exist|include|track|keep|log|support|distinguish|say|show|carry|store|capture|flag|mark|list)\b`,
  String.raw`\bnever\s+(?:\w+\s+)?(?:recorded|stored|logged|tracked|captured|flagged|exported|filled|set|populated)\b`,
  String.raw`\bwithout\s+(?:an?\s+|any\s+)?(?:[\w-]+\s+)?(?:fields?|columns?|records?|flags?|status|keys?|timestamps?|ids?)\b`,
  String.raw`\bnot\s+(?:in|part of)\s+the\s+(?:data|export|source|table|feed|file)\b`,
].join('|'), 'i');
// The only probe command the log vouches for: the trace's own probes.sh, with plain arguments.
const PROBE_RUN = /^\s*(?:sh|bash)\s+(?:\.\/)?probes\.sh(?:\s+[^;&|`<>$\n\\()]*)?$/;

export const logFile = (trace) => `${trace}.jsonl`;
export const readerFile = (trace) => `${trace}.reader.md`;
/** Each reader run keeps its own output: `<trace>.readers/NNN.md`. `readerFile` is a copy of the latest. */
export const readersDir = (trace) => `${trace}.readers`;
/** The text a log entry vouches for: its own output file, or, for a reader entry logged before outputs were
 *  numbered (out = the shared readerFile, which a later run overwrote), the agent record's output.md. */
function vouchedBody(dir, e) {
  const own = path.resolve(dir, e.out ?? e.output ?? '');
  const body = existsSync(own) ? readFileSync(own, 'utf8') : null;
  if (body !== null && sha256(body) === e.outputSha256) return body;
  if (e.type === 'reader' && e.agentDir && !String(e.out).includes('/')) {
    const kept = path.join(e.agentDir, 'output.md');
    const alt = existsSync(kept) ? readFileSync(kept, 'utf8') : null;
    if (alt !== null && sha256(alt) === e.outputSha256) return alt;
  }
  return null;
}
const scriptFile = (trace) => path.join(path.dirname(path.resolve(trace)), 'probes.sh');
/** The log's mirror under the records root, keyed by the trace's real path, written in step with the log. */
export const anchorFile = (trace) => path.join(recordsRoot(), '_trace-log', `${sha256(realpathSync(trace)).slice(0, 24)}.jsonl`);
const squash = (s) => s.replace(/\s+/g, ' ').trim();
const readOr = (f, d = '') => { try { return readFileSync(f, 'utf8'); } catch { return d; } };

/** Split one markdown table line into trimmed cells. `\|` and pipes inside a code span stay in the cell. */
export function cells(line) {
  const out = []; let cur = ''; let code = false;
  const s = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue; }
    if (c === '`') code = !code;
    if (c === '|' && !code) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

/** Every markdown table in the text: { header: [lowercased], rows: [{ cells, line }] }. */
export function tables(text) {
  const lines = text.split(/\r?\n/); const found = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].trim().startsWith('|') || !/^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) continue;
    const header = cells(lines[i]).map((h) => h.toLowerCase());
    const rows = [];
    let j = i + 2;
    for (; j < lines.length && lines[j].trim().startsWith('|'); j++) rows.push({ cells: cells(lines[j]), line: j + 1 });
    found.push({ header, rows, line: i + 1 });
    i = j - 1;
  }
  return found;
}

const col = (header, ...names) => header.findIndex((h) => names.some((n) => h === n || h.startsWith(`${n} `) || h.startsWith(`${n}(`)));

/** The text under a `## <name>` heading, up to the next heading of the same or higher level. */
export function section(text, name) {
  const m = new RegExp(`^(#{1,6})\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b.*$`, 'mi').exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  const end = new RegExp(`^#{1,${m[1].length}}\\s`, 'm').exec(rest);
  return (end ? rest.slice(0, end.index) : rest).trim();
}

const REQUIRED = ['id', 'kind', 'cost', 'predicted', 'result'];
/**
 * The trace's row table: the first table with id, kind, cost, predicted and result columns under the
 * "## Table" heading. Without that heading, the only such table. Throws when the choice is ambiguous,
 * so a summary table above the row table can never stand in for it. `rows.others` lists the other
 * qualifying tables (the mismatch summary), whose ids must all be in the row table.
 */
export function traceRows(text) {
  const heading = text.split(/\r?\n/).findIndex((l) => /^#{1,6}\s*Table\s*$/i.test(l.trim())) + 1;
  const qualifying = [];
  for (const t of tables(text)) {
    const c = { id: col(t.header, 'id'), kind: col(t.header, 'kind'), element: col(t.header, 'element'), origin: col(t.header, 'origin'), cost: col(t.header, 'cost'), predicted: col(t.header, 'predicted', 'prediction'), source: col(t.header, 'source of record', 'source'), projections: col(t.header, 'projections', 'projection'), probe: col(t.header, 'probe'), result: col(t.header, 'literal result', 'result'), verdict: col(t.header, 'verdict'), planLines: col(t.header, 'plan lines', 'plan line') };
    if (REQUIRED.some((k) => c[k] < 0)) continue;
    const rows = t.rows.map((r) => {
      const at = (k) => (c[k] >= 0 ? (r.cells[c[k]] ?? '') : '');
      return { id: at('id').replace(/[*`]/g, ''), kind: at('kind').toLowerCase(), element: at('element'), origin: at('origin'), cost: at('cost').replace(/[*`]/g, '').toUpperCase(), predicted: at('predicted'), source: at('source'), projections: at('projections'), probe: at('probe'), result: at('result'), verdict: at('verdict').replace(/[*`]/g, '').toLowerCase(), planLines: at('planLines'), line: r.line };
    });
    rows.columns = c; rows.line = t.line;
    qualifying.push(rows);
  }
  if (!qualifying.length) return null;
  let main;
  if (heading) {
    main = qualifying.find((q) => q.line > heading);
    if (!main) throw new Error(`no row table under "## Table" (line ${heading}); the table needs ${REQUIRED.join(', ')} columns`);
  } else if (qualifying.length === 1) main = qualifying[0];
  else throw new Error(`${qualifying.length} tables have row columns (lines ${qualifying.map((q) => q.line).join(', ')}) and none is under a "## Table" heading; put the row table under "## Table"`);
  main.others = qualifying.filter((q) => q !== main);
  return main;
}

const isAbsence = (row) => row.kind.startsWith('absence') || /^A\d/.test(row.id);
const isRelation = (row) => row.kind.startsWith('relation') || /^R\d/.test(row.id);
const weighted = (row) => row.cost === 'H' || row.cost === 'M';
const fromReader = (row) => /\bRD\d+\b/.test(`${row.id} ${row.origin}`);
/** Rows that must be predicted, committed and measured: H and M rows, and every relation whatever its cost. */
const measured = (row) => weighted(row) || isRelation(row);
// An open contract may name a default until a build can settle it; it claims no measured result.
const defaultOnly = (row) => {
  if (row.verdict !== 'open' || !/^default:/i.test(row.result.trim()) ||
      !/^none\s*\(contract\)$/i.test(row.probe.trim()) || /`[^`]+`/.test(row.result)) return false;
  // References are not measurements: B2-5, RD12 and run 6b may name a contract.
  // Any remaining numeral is a data count/measurement, not an unsettled default.
  const text = row.result.replace(/\b[A-Z]{1,3}\d+(?:-\d+)*[a-z]?\b/g, '').replace(/\brun\s+\d+[a-z]\b/gi, '');
  return !/\d/.test(text);
};

/** What a commit freezes: each measured row's kind, cost and prediction. */
export function predictions(rows) {
  return Object.fromEntries(rows.filter(measured).map((r) => [r.id, { kind: r.kind, cost: r.cost, predicted: r.predicted }]).sort(([a], [b]) => a.localeCompare(b)));
}
const hashOf = (preds) => sha256(JSON.stringify(preds));

function readTrace(trace) {
  if (!existsSync(trace)) throw new Error(`no trace file ${trace}`);
  const text = readFileSync(trace, 'utf8');
  const rows = traceRows(text);
  if (!rows) throw new Error(`${trace}: no row table (needs ${REQUIRED.join(', ')} columns, under "## Table")`);
  return { text, rows };
}

/** The log's raw lines and parsed entries. */
function readLog(trace) {
  const raw = readOr(logFile(trace)).split('\n').filter((l) => l.trim());
  const log = raw.map((l) => { try { return JSON.parse(l); } catch { return { malformed: l.slice(0, 200) }; } });
  return { raw, log };
}

/** Append one entry, chained to the previous line's hash, to the log and to its mirror. */
function append(trace, entry) {
  const { raw } = readLog(trace);
  const line = JSON.stringify({ ...entry, prev: raw.length ? sha256(raw.at(-1)) : null });
  appendFileSync(logFile(trace), `${line}\n`);
  const anchor = anchorFile(trace);
  mkdirSync(path.dirname(anchor), { recursive: true });
  appendFileSync(anchor, `${line}\n`);
  return JSON.parse(line);
}

/** Start the mirror of a trace copied with its log (`jstack start --trace`), from the copied log. */
export function seedAnchor(trace) {
  const anchor = anchorFile(trace);
  mkdirSync(path.dirname(anchor), { recursive: true });
  writeFileSync(anchor, readOr(logFile(trace)));
}

/** `trace commit`: freeze the measured rows' predictions before probing. Appends; a later round commits its new rows. */
export function commitTrace(trace) {
  const { rows } = readTrace(trace);
  const problems = rows.filter(measured).filter((r) => NO_PREDICTION.test(r.predicted.trim())).map((r) => `${r.id} (line ${r.line}): ${r.cost} ${r.kind || 'row'} has no prediction (blank, "-", "?", "n/a", "tbd" and "pending" count as none)`);
  for (const r of rows) if (!ROW_ID.test(r.id)) problems.push(`${r.id || '(blank)'} (line ${r.line}): row id must be 1-3 uppercase letters, digits, and optionally one lowercase letter (for example Q1 or RD21)`);
  if (problems.length) return { ok: false, problems };
  const preds = predictions(rows);
  return { ok: true, entry: append(trace, { type: 'commit', at: now(), sha256: hashOf(preds), predictions: preds }) };
}

/** The earliest committed prediction for each row id, from the log. */
function firstCommitted(log) {
  const first = new Map();
  log.forEach((e, index) => {
    if (e.type !== 'commit') return;
    for (const [id, p] of Object.entries(e.predictions ?? {})) if (!first.has(id)) first.set(id, { ...p, at: e.at, index });
  });
  return first;
}

/** G3 against the current table: rows never committed, rows whose prediction, kind or cost changed, committed rows dropped. */
function predictionProblems(rows, log) {
  const first = firstCommitted(log); const problems = [];
  for (const r of rows.filter((x) => measured(x) || first.has(x.id))) {
    const c = first.get(r.id);
    if (!c) { problems.push(`${r.id} (line ${r.line}): ${r.cost} row was never committed (run \`jstack trace commit\` before probing it)`); continue; }
    if (c.predicted !== r.predicted) problems.push(`${r.id} (line ${r.line}): prediction changed after its commit at ${c.at} (committed "${c.predicted}", now "${r.predicted}"); keep the prediction and record the verdict`);
    if (c.cost !== r.cost) problems.push(`${r.id} (line ${r.line}): cost changed from ${c.cost} to ${r.cost} after its commit at ${c.at}`);
    if (c.kind !== undefined && c.kind !== r.kind) problems.push(`${r.id} (line ${r.line}): kind changed from "${c.kind}" to "${r.kind}" after its commit at ${c.at}`);
  }
  const present = new Set(rows.map((r) => r.id));
  for (const [id, c] of first) if (!present.has(id)) problems.push(`${id}: committed at ${c.at} but no longer in the table; keep it and record a verdict`);
  return problems;
}

/** `trace probe`: run the trace's probes.sh only when every measured prediction is committed and unchanged; log time, script hash and output. */
export function probeTrace(trace, command) {
  const { rows } = readTrace(trace);
  const { log } = readLog(trace);
  if (!PROBE_RUN.test(command)) return { ok: false, problems: [`the probe command must run the trace's probes.sh with plain arguments, for example "sh probes.sh <data dir>", not "${command}"`] };
  const script = scriptFile(trace);
  if (!existsSync(script)) return { ok: false, problems: [`no probes.sh beside the trace (${script})`] };
  if (!log.some((e) => e.type === 'commit')) return { ok: false, problems: ['no commit yet: run `jstack trace commit` before the first probe'] };
  const problems = predictionProblems(rows, log);
  if (problems.length) return { ok: false, problems };
  const n = log.filter((e) => e.type === 'probe').length + 1;
  const outDir = `${trace}.probes`;
  mkdirSync(outDir, { recursive: true });
  const output = path.join(outDir, `${String(n).padStart(3, '0')}.txt`);
  const scriptSha256 = sha256(readFileSync(script));
  const at = now();
  const r = spawnSync('sh', ['-c', command], { cwd: path.dirname(path.resolve(trace)), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  writeFileSync(output, text);
  const entry = append(trace, { type: 'probe', at, endedAt: now(), command, scriptSha256, exit: r.status, output: path.relative(path.dirname(path.resolve(trace)), path.resolve(output)), outputSha256: sha256(text) });
  return { ok: r.status === 0, entry, text };
}

/** `trace read` preconditions: a successful probe to read. */
export function readerProblems(trace) {
  readTrace(trace);
  return readLog(trace).log.some((e) => e.type === 'probe' && e.exit === 0) ? [] : ['no successful probe yet: the reader reads measured rows'];
}
/** Log a failed reader run, so a fallback reader may follow it. */
export function logReaderFailure(trace, { model, agentDir, problem, maxSecs = null }) {
  return append(trace, { type: 'reader-failed', at: now(), model, agentDir, problem, maxSecs });
}
/** Log the reader's output: from `jstack agent`, or a fallback, which needs the default reader's failure logged after the last probe. */
export function logReader(trace, { text, model, agentDir = null, fallback = null }) {
  const problems = readerProblems(trace);
  if (problems.length) return { ok: false, problems };
  let after = null;
  if (fallback) {
    const { log } = readLog(trace);
    const lastProbe = log.findLastIndex((e) => e.type === 'probe' && e.exit === 0);
    after = log.findLastIndex((e, i) => i > lastProbe && e.type === 'reader-failed' && e.model === DEFAULT_READER && e.maxSecs == null);
    if (after < 0) return { ok: false, problems: [`a fallback reader is logged only after \`jstack trace read\` with the default reader (${DEFAULT_READER}, no --model, no --max-secs) failed after the last probe; run it first`] };
  }
  const n = readLog(trace).log.filter((e) => e.type === 'reader').length + 1;
  mkdirSync(readersDir(trace), { recursive: true });
  const out = path.join(readersDir(trace), `${String(n).padStart(3, '0')}.md`);
  writeFileSync(out, text);
  writeFileSync(readerFile(trace), text);
  const entry = append(trace, { type: 'reader', at: now(), model, fallback, afterFailure: fallback ? after : null, agentDir, out: path.relative(path.dirname(path.resolve(trace)), out), outputSha256: sha256(text) });
  return { ok: true, entry };
}

/** The plan's rows: every table with a "rests on" column. The claim is every cell but the rests-on cell. */
export function planRows(text) {
  const rows = [];
  for (const t of tables(text)) {
    const c = col(t.header, 'rests on');
    if (c < 0) continue;
    const id = col(t.header, 'id');
    const dependency = col(t.header, 'depends-on', 'depends on');
    const promise = t.header.indexOf('promises');
    const dependencies = (s) => /^(?:none|-|)$/i.test(s.trim()) ? [] : s.replace(/[*`]/g, '').split(/[,\s]+/).filter(Boolean);
    for (const r of t.rows) rows.push({ promises: promise >= 0 ? (r.cells[promise] ?? '') : '', dependsOn: dependencies(dependency >= 0 ? (r.cells[dependency] ?? '') : ''), id: id >= 0 ? (r.cells[id] ?? '').replace(/[*`]/g, '') : null, hasIdColumn: id >= 0, restsOn: r.cells[c] ?? '', claim: r.cells.filter((_, i) => i !== c && i !== id).join(' | '), line: r.line });
  }
  return rows;
}

const tokens = (s) => s.split(/[\s,;/]+/).map((x) => x.replace(/[*`]/g, '')).filter(Boolean);
const outLines = (body) => body.split(/\r?\n/).map(squash).filter(Boolean);
/** Does the quoted span equal one whole output line, or several consecutive ones joined by a space? */
function printed(lines, s) {
  for (let i = 0; i < lines.length; i++) {
    let acc = '';
    for (let j = i; j < lines.length; j++) {
      acc = acc ? `${acc} ${lines[j]}` : lines[j];
      if (acc === s) return true;
      if (acc.length >= s.length) break;
    }
  }
  return false;
}

/** `trace check`: G1, G2 (projection-only), G3 and the reader. Returns { ok, problems, warnings, counts }. */
export function checkTrace(trace, plan) {
  const { text, rows } = readTrace(trace);
  const dir = path.dirname(path.resolve(trace));
  const planText = readFileSync(plan, 'utf8');
  const assumes = section(planText, ASSUMES);
  const problems = []; const warnings = [];
  const ids = new Map();
  for (const r of rows) {
    if (!r.id) { problems.push(`trace line ${r.line}: row has no id`); continue; }
    if (ids.has(r.id)) problems.push(`trace line ${r.line}: duplicate id ${r.id}`);
    ids.set(r.id, r);
    if (!['H', 'M', 'L'].includes(r.cost)) problems.push(`${r.id} (line ${r.line}): cost must be H, M or L, not "${r.cost}"`);
    if (!KINDS.some((k) => r.kind.startsWith(k))) problems.push(`${r.id} (line ${r.line}): kind must be one of ${KINDS.join(', ')}, not "${r.kind}"`);
    if (r.kind.startsWith('effect') && r.cost !== 'H') problems.push(`${r.id} (line ${r.line}): an effect is rated H, not ${r.cost}`);
    if (!measured(r)) continue;
    if (!['match', 'mismatch', 'open'].includes(r.verdict)) problems.push(`${r.id} (line ${r.line}): verdict must be match, mismatch or open, not "${r.verdict}"`);
    if (EMPTY.test(r.result.trim())) problems.push(`${r.id} (line ${r.line}): ${r.cost} ${isRelation(r) ? 'relation' : 'row'} has no literal result`);
    else if (!/`[^`]+`/.test(r.result) && !(r.verdict === 'open' && /default/i.test(r.result))) problems.push(`${r.id} (line ${r.line}): result must quote the probe's literal output in backticks (an open row may name its default instead)`);
    for (const span of r.result.match(/`[^`]+`/g) ?? []) {
      if (!/[A-Za-z]/.test(span)) problems.push(`${r.id} (line ${r.line}): quoted result ${span} has no label; quote the whole output line, with the label the probe prints`);
      else if (isRelation(r) && (!/\d/.test(span) || /\b(yes|no|true|false)\W*`$/i.test(span))) problems.push(`${r.id} (line ${r.line}): a relation's result is a histogram (keys per multiplicity), not ${span}`);
    }
    // G2, the part code can see: a match whose only source is the project's own output proves nothing.
    if (r.cost === 'H' && r.verdict === 'match' && (/projection only/i.test(r.source) || (r.projections && !EMPTY.test(r.projections.trim()) && squash(r.projections) === squash(r.source)))) problems.push(`${r.id} (line ${r.line}): H row is bound to a projection only, so it cannot be a match; mark it open and show it to the owner`);
  }
  for (const other of rows.others ?? []) for (const r of other) if (r.id && !ids.has(r.id)) problems.push(`trace line ${r.line}: ${r.id} is in the table at line ${other.line} but not in the row table under "## Table"`);
  if (!rows.some(measured)) warnings.push('the trace has no measured row (H, M or relation); if a planned output reads data, rate its rows by consequence');

  // G3: an unbroken log, mirrored under the records root, each prediction committed before the probe that measures it.
  const { raw, log } = readLog(trace);
  raw.forEach((l, i) => { if (log[i].prev !== (i ? sha256(raw[i - 1]) : null)) problems.push(`${logFile(trace)} line ${i + 1}: the hash chain is broken; the log was edited by hand`); });
  const anchor = anchorFile(trace);
  if (raw.length) {
    if (!existsSync(anchor)) problems.push(`${logFile(trace)} has no mirror under the records root (${anchor}): the log was not written by \`jstack trace\` with this JSTACK_RECORDS`);
    else {
      const mirrored = readOr(anchor).split('\n').filter((l) => l.trim());
      const k = Array.from({ length: Math.max(raw.length, mirrored.length) }, (_, i) => i).find((i) => raw[i] !== mirrored[i]);
      if (k !== undefined) problems.push(`${logFile(trace)} differs from its mirror ${anchor} from entry ${k + 1} (log ${raw.length} entries, mirror ${mirrored.length}): the log was reset or rewritten`);
    }
  }
  const commits = log.filter((e) => e.type === 'commit');
  const probes = log.filter((e) => e.type === 'probe');
  const firstProbe = log.findIndex((e) => e.type === 'probe');
  if (!commits.length) problems.push(`no prediction commit in ${logFile(trace)}: run \`jstack trace commit\` before probing`);
  if (!probes.length && rows.some(measured)) problems.push(`no probe in ${logFile(trace)}: run the probe script with \`jstack trace probe\``);
  if (commits.length && probes.length && (firstProbe < log.indexOf(commits[0]) || probes[0].at < commits[0].at)) problems.push(`the first probe (${probes[0].at}) ran before the first prediction commit (${commits[0].at})`);
  for (const e of commits) if (e.sha256 !== hashOf(e.predictions ?? {})) problems.push(`the commit at ${e.at} does not match its recorded hash; the log was edited`);
  problems.push(...predictionProblems(rows, log));
  const lastOk = probes.filter((e) => e.exit === 0).at(-1);
  if (lastOk) {
    const script = scriptFile(trace);
    if (!existsSync(script)) problems.push(`probes.sh is missing beside the trace; the records keep the script that printed the results`);
    else if (sha256(readFileSync(script)) !== lastOk.scriptSha256) problems.push(`probes.sh changed since the last probe (${lastOk.at}); re-run it with \`jstack trace probe\` so the kept script is the one that printed the results`);
  }

  // Outputs the log vouches for: probe files (all of them, for what was visible when) and the reader file whose hash still matches.
  const outputs = []; // { index, type, ok, lines, spans }
  log.forEach((e, index) => {
    if (e.type !== 'probe' && e.type !== 'reader') return;
    const body = vouchedBody(dir, e);
    if (body === null) { problems.push(`${e.type} at ${e.at}: its output file ${e.out ?? e.output} is missing or changed since it was logged`); return; }
    outputs.push({ index, type: e.type, ok: e.type === 'reader' || e.exit === 0, lines: outLines(body), spans: (body.match(/`[^`\n]+`/g) ?? []).map((s) => squash(s.slice(1, -1))) });
  });
  const found = (o, s) => printed(o.lines, s) || (o.type === 'reader' && o.spans.includes(s));
  const first = firstCommitted(log);
  for (const r of rows.filter(measured)) {
    const c = first.get(r.id);
    if (!c) continue;
    const after = log.map((e, i) => ({ e, i })).filter(({ e, i }) => e.type === 'probe' && i > c.index);
    if (!defaultOnly(r) && probes.length && !after.some(({ e }) => e.exit === 0)) problems.push(`${r.id}: no successful probe ran after its prediction was committed (${c.at})${after.length ? `; exits: ${after.map(({ e }) => e.exit).join(', ')}` : ''}`);
    const lateRound = firstProbe >= 0 && c.index > firstProbe;
    for (const span of r.result.match(/`[^`]+`/g) ?? []) {
      const s = squash(span.slice(1, -1));
      // The reader's text vouches only for the reader's own rows; every planner row is vouched by a probe.
      if (!outputs.some((o) => o.ok && o.index > c.index && (o.type === 'probe' || fromReader(r)) && found(o, s))) problems.push(`${r.id}: result ${span} is not a whole output line of any ${fromReader(r) ? 'probe or reader output' : 'probe output'} logged after its commit`);
      else if (lateRound && r.verdict === 'match' && outputs.some((o) => o.type === 'probe' && o.index < c.index && printed(o.lines, s))) problems.push(`${r.id}: result ${span} was printed by a probe before its prediction was committed (${c.at}), so it cannot be a match; mark it open and show it to the owner`);
    }
  }

  // G4, the reader: launched through `jstack trace read`, after the rows were measured, finished, with every gap reaching the trace.
  const readers = log.map((e, i) => ({ e, i })).filter(({ e }) => e.type === 'reader');
  const reader = readers.at(-1);
  if (!section(text, 'Reader diff')) problems.push('the trace has no "## Reader diff" section, or it is empty');
  if (!reader) problems.push('no reader in the log: run `jstack trace read` once your rows are measured');
  else {
    if (reader.i < firstProbe || firstProbe < 0) problems.push(`the reader at ${reader.e.at} ran before any probe`);
    else if (lastOk && reader.i < log.indexOf(lastOk)) problems.push(`the reader at ${reader.e.at} ran before the last successful probe (${lastOk.at}); run \`jstack trace read\` again after the probes`);
    const body = vouchedBody(dir, reader.e) ?? '';
    const missingHeads = READER_HEADINGS.filter((h) => !new RegExp(`^#{1,6}\\s*(?:\\d+\\.\\s+)?${h}\\b`, 'mi').test(body));
    if (missingHeads.length) problems.push(`${reader.e.out}: no ${missingHeads.map((h) => `"${h}"`).join(', ')} heading; the reader did not do every step`);
    const gaps = [...body.matchAll(/^[ \t]*(?:Gaps:[ \t]*(\d+)[^\r\n]*|\*\*Gaps:[ \t]*(\d+)[^\r\n]*\*\*[^\r\n]*)$/gmi)].at(-1);
    const gapCount = gaps ? Number(gaps[1] ?? gaps[2]) : null;
    const tableRD = new Set(rows.flatMap((r) => [r.id, ...(r.origin.match(RD) ?? [])]));
    if (!gaps) problems.push(`${reader.e.out}: no "Gaps: <n>" line; the reader did not finish`);
    else if (gapCount > 0) {
      const listed = [...new Set(body.slice(gaps.index).match(RD) ?? [])];
      if (!listed.length) problems.push(`${reader.e.out}: the reader left ${gapCount} gaps open and names none by RD id; close them and run the reader again`);
      for (const id of listed) if (!tableRD.has(id)) problems.push(`reader gap ${id} is not a row in the table (id or origin); add it, measure it, and show it to the owner if it stays open`);
    }
    const known = new Set([...tableRD, ...(section(text, 'Reader diff')?.match(RD) ?? [])]);
    const missed = [...new Set(body.match(RD) ?? [])].filter((id) => !known.has(id));
    if (missed.length) problems.push(`reader rows ${missed.join(', ')} appear neither in the table nor under "## Reader diff"`);
    if ((reader.e.fallback || reader.e.model !== DEFAULT_READER) && !(assumes ?? '').toLowerCase().includes(SAME_FAMILY)) problems.push(`the reader was ${reader.e.fallback ? `a fallback (${reader.e.fallback})` : reader.e.model}, not ${DEFAULT_READER}: write "${SAME_FAMILY}" under "${ASSUMES}"`);
  }

  // G1: every plan line cites existing rows or says "no external data"; negative claims cite an absence row.
  const lines = planRows(planText);
  if (!lines.length) problems.push(`${plan}: no plan table with a "rests on" column`);
  if (lines.some((l) => !l.hasIdColumn)) problems.push(`${plan}: the plan table needs an "id" column, so trace rows can name the lines they feed`);
  const planIds = new Set(lines.map((l) => l.id).filter(Boolean));
  const absenceCited = (cited) => cited.some((id) => ids.has(id) && isAbsence(ids.get(id)));
  for (const l of lines) {
    const where = `plan line ${l.line}`;
    const cited = [...new Set(l.restsOn.match(ID) ?? [])];
    const noData = l.restsOn.toLowerCase().includes(NO_DATA);
    if (!cited.length && !noData) problems.push(`${where}: "rests on" names no trace row and does not say "${NO_DATA}"`);
    for (const id of cited) if (!ids.has(id)) problems.push(`${where}: cites ${id}, which is not in the trace`);
    if (cited.length && NEGATIVE.test(l.claim) && !absenceCited(cited)) problems.push(`${where}: a negative data claim ("${NEGATIVE.exec(l.claim)[0]}") must rest on an absence row`);
    if (noData && l.id) {
      const feeding = rows.filter((r) => tokens(r.planLines).includes(l.id)).map((r) => r.id);
      if (feeding.length) problems.push(`${where}: says "${NO_DATA}", but ${feeding.join(', ')} name ${l.id} in their plan lines`);
    }
  }
  for (const b of (assumes ?? '').split('\n').filter((x) => /^\s*[-*]\s/.test(x))) {
    if (NEGATIVE.test(b) && !absenceCited(b.match(ID) ?? [])) problems.push(`"${ASSUMES}": a negative data claim ("${NEGATIVE.exec(b)[0]}") must cite an absence row: ${b.trim().slice(0, 120)}`);
  }
  if (planIds.size && rows.columns.planLines >= 0) {
    for (const r of rows.filter((x) => x.cost === 'H')) if (!tokens(r.planLines).some((t) => planIds.has(t))) problems.push(`${r.id} (line ${r.line}): H row names no plan line in the plan ("${r.planLines}")`);
  } else if (planIds.size) problems.push(`${trace}: the table has no "plan lines" column`);

  // Every mismatch and open row reaches the owner, by id, in the closing section.
  const shown = rows.filter((r) => r.verdict === 'mismatch' || r.verdict === 'open');
  if (shown.length && !assumes) problems.push(`${plan}: no "${ASSUMES}" section, and ${shown.map((r) => r.id).join(', ')} must be shown to the owner`);
  else for (const r of shown) if (!(assumes.match(ID) ?? []).includes(r.id)) problems.push(`${r.id} is ${r.verdict} but not named under "${ASSUMES}"`);
  const hRows = rows.filter((r) => r.cost === 'H');
  const openH = hRows.filter((r) => r.verdict === 'open');
  if (openH.length * 3 > hRows.length && !/^\s*[-*]?\s*Why so many open:/mi.test(planText)) problems.push(`${openH.length} of ${hRows.length} H rows are open, more than a third: add a "Why so many open:" line to the plan`);

  return { ok: problems.length === 0, problems, warnings, counts: { rows: rows.length, weighted: rows.filter(measured).length, planLines: lines.length, commits: commits.length, probes: probes.length, readers: readers.length } };
}
