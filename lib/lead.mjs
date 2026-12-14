// The Lead: a fresh, read-only call-maker run at each judgment stop. It holds no shell (Claude Code
// with only Read, Grep and Glob), reads the brief, the decision log and the stop's output, and ends
// with one DECISION line that the runner (drive) carries out. Calls are separated from hands in code:
// the Lead cannot edit, push, or raise a limit, because it has no tool that can.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import * as path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { event, git, listRuns, now, readCurrentCheck, readJsonl, readJsonTolerant, sha256 } from './store.mjs';
import { childEnv, promptText, render, safetyBlock } from './launch.mjs';
import { runWatched } from './watchdog.mjs';
import { taskBase } from './status.mjs';
import { checkFileOperands, doneChecks } from './task-checks.mjs';
import { redSuite, redSuiteText } from './checks.mjs';
import { checkGeneration } from './store.mjs';
import { readNotes, renderLeadNotes } from './continuity.mjs';
import { buildInfraCause } from './build-class.mjs';
import { IMAGE, TOTAL_IMAGE_BYTES, boundImage } from './image-bound.mjs';
import { leadText } from './playbooks.mjs';

export const LEAD_TOOLS = 'Read,Grep,Glob';
export const DEFAULT_LEAD = Object.freeze({ runtime: 'claude', model: 'opus' });
export const DECISIONS = Object.freeze(['BUILD', 'REVIEW', 'PARK', 'STOP']);
const claudeCommand = () => process.env.JSTACK_CLAUDE || 'claude';
const CAP = 40000;

// One launch shape for drive and the explicit doctor: auth, admission and tools cannot drift.
function leadLaunch({ record, cwd, prompt, systemFile }) {
  return {
    command: claudeCommand(), cwd, env: childEnv('lead', cwd), input: prompt,
    args: [
      '-p', '--model', (record?.lead ?? DEFAULT_LEAD).model,
      '--tools', LEAD_TOOLS, '--append-system-prompt-file', systemFile,
      ...[...new Set((record ? outsideCheckFiles(record) : []).map((f) => path.dirname(f)))].flatMap((d) => ['--add-dir', d]),
      '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--setting-sources', '',
    ],
  };
}

// E-1 diagnostics: only the sanitized last five lines, capped to 600 characters.
const leadReason = (text) => stripVTControlCharacters(text)
  .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
  .split('\n').map((line) => line.trim()).filter(Boolean).slice(-5).join('\n').slice(-600);

/** Explicit, read-only sign-in probe. Child output stays in memory, never in records or scratch. */
export async function doctorLead(ctx, { timeoutSecs = 180 } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'jstack-doctor-'));
  const token = `JSTACK-DOCTOR-${randomBytes(16).toString('hex')}`;
  const systemFile = path.join(dir, 'lead-system.md');
  const cwd = ctx?.record.worktree ?? dir;
  let child;
  const killGroup = () => { if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } };
  const interrupted = (signal) => { killGroup(); rmSync(dir, { recursive: true, force: true }); process.exit(signal === 'SIGINT' ? 130 : 143); };
  const onInt = () => interrupted('SIGINT');
  const onTerm = () => interrupted('SIGTERM');
  try {
    writeFileSync(systemFile, promptText('lead.md'));
    const launch = leadLaunch({ record: ctx?.record, cwd, systemFile, prompt: render(promptText('doctor-lead.md'), { TOKEN: token }) });
    const names = Object.keys(launch.env).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_)/.test(k)).sort();
    // Keep short configuration words intact; credential-named values (at any length),
    // URLs and values of 8+ characters are sensitive. Only child text is redacted.
    const sanitize = (text) => stripVTControlCharacters(text).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '');
    const values = names.filter((k) => /TOKEN|SECRET|PASSWORD|AUTH|KEY/.test(k)
      || launch.env[k].length >= 8 || /:\/\//.test(launch.env[k]))
      .map((k) => sanitize(launch.env[k])).filter(Boolean).sort((a, b) => b.length - a.length);
    const safe = (text) => {
      text = sanitize(text);
      for (const value of values) text = text.split(value).join('[redacted]');
      return text;
    };
    const heading = `doctor lead: binary ${launch.command}; model ${(ctx?.record.lead ?? DEFAULT_LEAD).model}\n${names.join(', ') || '(no sign-in variables)'}${names.some((n) => n.startsWith('ANTHROPIC_')) ? '' : '\nno ANTHROPIC_ variables'}`;
    process.on('SIGINT', onInt);
    process.on('SIGTERM', onTerm);
    const result = await new Promise((resolve) => {
      let output = '', matched = false, carry = '', timedOut = false;
      const receive = (chunk) => {
        const text = chunk.toString();
        carry = (carry + text);
        if (carry.includes(token)) matched = true;
        carry = carry.slice(-token.length);
        output += text;
      };
      child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      // A Lead may exit (for example, on failed sign-in) without reading its prompt.
      child.stdin.on('error', () => {});
      child.stdin.end(launch.input);
      child.stdout.on('data', receive);
      child.stderr.on('data', receive);
      const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeoutSecs * 1000);
      child.on('error', (error) => { clearTimeout(timer); resolve({ ok: false, problem: `spawn error: ${error.message}`, output }); });
      child.on('close', (code) => {
        clearTimeout(timer);
        killGroup();
        resolve({ ok: code === 0 && matched && !timedOut, problem: timedOut ? `time limit (${timeoutSecs}s)` : code !== 0 ? `exit ${code}` : 'answer missing diagnostic token', output });
      });
    });
    return { ok: result.ok, text: `${heading}\n${result.ok ? 'PASS' : `FAIL: ${leadReason(result.problem)}\n${leadReason(safe(result.output))}\nThe Lead needs sign-in in the environment that launches drive (it runs claude -p with --setting-sources '', so settings files are not read). Run doctor and drive as the same user in the same environment; in a container pass the sign-in variables by name, for example \`docker exec --user DRIVE_USER -e ANTHROPIC_BASE_URL -e ANTHROPIC_AUTH_TOKEN CONTAINER jstack doctor lead ${ctx ? `${ctx.record.project}/${ctx.record.id}` : 'TASK'}\` (DRIVE_USER and CONTAINER are yours to fill). Never read or copy credential files; report this failure to the owner.`}` };
  } finally {
    killGroup();
    process.removeListener('SIGINT', onInt);
    process.removeListener('SIGTERM', onTerm);
    rmSync(dir, { recursive: true, force: true });
  }
}

export const decisionsFile = (paths) => path.join(paths.dir, 'decisions.jsonl');
export const readDecisions = (paths) => readJsonl(decisionsFile(paths));
const leadRoot = (paths) => path.join(paths.dir, 'lead');

function append(paths, entry) {
  const row = { at: now(), ...entry };
  appendFileSync(decisionsFile(paths), `${JSON.stringify(row)}\n`);
  return row;
}

const cap = (text, n = CAP) => (text.length > n ? `${text.slice(0, n)}\n[... ${text.length - n} more characters in the record file]` : text);
const readOr = (file, fallback = '') => { try { return readFileSync(file, 'utf8'); } catch { return fallback; } };

/** The reviewer's kept repro files, each with the checkout path its relative imports expect. */
export const keptFiles = (review) => {
  const listed = [], omitted = (review.end.evidenceSkipped ?? []).map((p) => `${p} (over the kept-file limit)`);
  let total = 0;
  for (const p of [...(review.end.evidence ?? [])].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))) {
    const abs = path.join(review.dir, 'evidence', p);
    if (!IMAGE.test(p)) { listed.push(`${abs} -> \`${p}\``); continue; }
    const b = boundImage(abs, path.join(review.dir, 'evidence-bounded', p));
    if (b.omitted) omitted.push(`${p} (${b.omitted})`);
    else if (total + b.bytes > TOTAL_IMAGE_BYTES) omitted.push(`${p} (over the 8 MiB total for images)`);
    else { total += b.bytes; listed.push(`${b.file} -> \`${p}\`${b.downscaled ? ' (downscaled copy)' : ''}`); }
  }
  return render(promptText('kept-files.md'), { LISTED: listed.join(', '), OMITTED: omitted.length ? render(promptText('kept-images-omitted.md'), { OMITTED: omitted.join(', ') }) : '' });
};

/**
 * Files named by absolute path in the done checks (or the given commands) that lie outside the
 * worktree. The Lead's cwd is the worktree, so it gets read access to each one's folder, and the
 * text inline as a fallback. `jstack gate` hashes them, since its record depends on their content.
 */
export function outsideCheckFiles(record, commands = doneChecks(record)) {
  const files = [];
  for (const command of commands) {
    for (const p of checkFileOperands(command)) {
      if (p.startsWith(`${record.worktree}${path.sep}`) || files.includes(p)) continue;
      try { if (statSync(p).isFile()) files.push(p); } catch {}
    }
  }
  return files;
}

/** A build's report as bounded data, separate from the stop output forwarded to builders. */
function buildReport(run) {
  const file = path.join(run.dir, 'report.md');
  const report = readOr(file).replace(/\s+$/, '');
  const lines = report.split('\n');
  const verdict = lines.find((line) => line.trim()) ?? '(empty report)';
  const tail = lines.slice(-40).join('\n');
  const cut = Math.max(0, tail.length - CAP);
  const kept = tail.slice(-CAP);
  // A quote or a cut line can repeat the verdict after the original first line was lost.
  const verdictKept = report.indexOf(verdict) >= report.length - kept.length;
  return `${file}\n${verdictKept ? '' : `${verdict.slice(0, 1000)}\n[...]\n`}${cut ? `[${cut} earlier characters of these lines cut; the full report is at the path above]\n` : ''}${kept}`;
}

/** Which judgment stop, if any, the current status is. Null means drive needs no call. */
export function stopFor(ctx, s, { payload = true } = {}) {
  if (s.state === 'base-moved') {
    const merge = git(ctx.record.repo, ['merge-tree', '--write-tree', s.tip, s.baseHead], { allowFail: true });
    if (merge.status === 1 && !payload) return { kind: 'base-conflict', run: `${s.tip}..${s.baseHead}` };
    if (merge.status === 1) return { kind: 'base-conflict', run: `${s.tip}..${s.baseHead}`, output: `Base merge conflict: ${ctx.record.base} at ${s.baseHead} conflicts with task tip ${s.tip}. No commit or worktree change was made. Conflicting paths and merge output:\n${merge.stdout}\n${merge.stderr}` };
    if (merge.status !== 0) throw new Error(`base merge could not be computed: ${merge.stderr}`);
  }
  const runs = listRuns(ctx.paths);
  const lastBuild = runs.filter((r) => r.name.endsWith('build')).at(-1);
  // A red suite check at the tip is a judgment stop, never an automatic repair.
  let red = ['changes-requested', 'unverified', 'failed'].includes(s.state) && !s.dirty?.length && s.acceptance?.review?.verdict !== 'SEND-BACK' ? redSuite(ctx, s.tip) : null;
  // A prior red check must not hide the diagnosis of a later failed build.
  const endedAt = Date.parse(lastBuild?.end?.endedAt ?? lastBuild?.end?.recoveredAt ?? '');
  if (red && s.state === 'failed' && !(Date.parse(red.records.at(-1).value.ranAt) > endedAt)) red = null;
  if (red && !payload) return { kind: 'suite-red', run: s.tip };
  if (red) {
    // Re-checks at this tip do not move the first red record past a BLOCKED repair.
    const since = lastBuild?.end && (lastBuild.end.endTip ?? lastBuild.run?.startTip) === s.tip
      && Date.parse(lastBuild.run?.createdAt ?? '') >= Date.parse(red.records[0].value.ranAt) ? lastBuild : null;
    return { kind: 'suite-red', run: s.tip, output: redSuiteText(red), report: since ? buildReport(since) : null };
  }
  if (s.state === 'changes-requested' && s.acceptance?.review?.verdict === 'SEND-BACK' && !s.next.startsWith('repair budget')) {
    const review = runs.find((r) => r.name === s.acceptance.review.run);
    if (!payload) return { kind: 'send-back', run: review.name };
    // Kept files go first: the stop output is capped, and the Lead forwards these paths verbatim.
    return { kind: 'send-back', run: review.name, output: ((review.end?.evidence?.length || review.end?.evidenceSkipped?.length) ? `${keptFiles(review)}\n\n` : '') + readOr(path.join(review.dir, 'review.md')), confirmationOf: review.run?.confirmationOf ?? null };
  }
  if (s.state === 'unverified' && lastBuild && lastBuild.end?.reportVerdict !== 'DONE') {
    if (!payload) return { kind: 'builder-stopped', run: lastBuild.name };
    return { kind: 'builder-stopped', run: lastBuild.name, output: readOr(path.join(lastBuild.dir, 'report.md')) };
  }
  if (s.state === 'failed' && lastBuild && lastBuild.end && lastBuild.end.outcome !== 'completed' && !buildInfraCause(lastBuild) && !s.next.includes('budget exhausted')) {
    if (!payload) return { kind: 'build-failed', run: lastBuild.name };
    const e = lastBuild.end;
    const facts = `Build ${lastBuild.name} outcome: ${e.outcome}${e.stalled ? ' (stalled)' : ''}${e.ceiling ? ' (wall-clock ceiling)' : ''}; exit ${e.exitCode ?? '?'}; uncommitted paths: ${s.dirty?.length ?? 0}.`;
    return { kind: 'build-failed', run: lastBuild.name, output: `${facts}\n\nBuilder output:\n${readOr(path.join(lastBuild.dir, 'report.md'))}` };
  }
  return null;
}

/**
 * The latest Lead call this stop already got, if it parked or stopped and the owner has not answered
 * since (a new owner-sourced decision note also asks for a fresh call, not an automatic BUILD).
 * Only a base conflict depends on the base head; every other stop's output is fixed by the
 * tip, so a commit to the base (common while a run waits on the owner) does not dissolve the call.
 */
export function standingCall(paths, tip, kind, baseHead) {
  const log = readDecisions(paths);
  const last = log.at(-1);
  if (!last || last.by !== 'lead') return null;
  if (last.tip !== tip || last.stop !== kind) return null;
  if (kind === 'base-conflict' && (!last.baseHead || last.baseHead !== baseHead)) return null;
  if (last.decision !== 'PARK' && last.decision !== 'STOP') return null;
  const notes = readNotes(paths);
  const prior = last.record ? readJsonTolerant(path.join(paths.dir, last.record, 'run.json')) : null;
  // Release a hold when an owner answer arrived after the prompt's log snapshot.
  if (Number.isInteger(prior?.ownerDecisions) && log.filter((d) => d.by === 'owner').length > prior.ownerDecisions) return null;
  // Earlier snapshots included non-owner decisions, so they cannot be compared to this one.
  // Without an owner-only snapshot, only input recorded after the call counts as new.
  if (prior?.ownerDecisionNotesSha256
    ? prior.ownerDecisionNotesSha256 !== ownerDecisionNotesSha256(notes)
    : notes.some((n) => isOwnerDecision(n) && Date.parse(n.at) > Date.parse(last.at))) return null;
  return last;
}


/** A standing PARK/STOP at the red-suite stop of this tip, in the current check generation, while the tip is still red. */
export function heldSuite(ctx, tip, baseHead) {
  const call = standingCall(ctx.paths, tip, 'suite-red', baseHead);
  if (!call || (call.checkGeneration ?? null) !== checkGeneration(ctx.paths) || !redSuite(ctx, tip)) return null;
  return call;
}
export const suiteHoldText = (call, task, again = `jstack drive ${task}`) => `the Lead ${call.decision === 'PARK' ? 'parked' : 'stopped'} this run at suite-red; answer with \`jstack answer ${task} "..."\`, then \`${again}\``;

export function renderLog(paths, log = readDecisions(paths)) {
  if (!log.length) return promptText('lead-log-empty.md');
  return log.map((d, i) => {
    if (isScopeAnswer(d)) return render(promptText('lead-log-scope.md'), { N: i + 1, ENTRY: scopeLine(d) });
    if (d.by === 'owner') return render(promptText('lead-log-owner.md'), { N: i + 1, AT: d.at, TEXT: d.text });
    return render(promptText('lead-log-lead.md'), { N: i + 1, DECISION: d.decision, STOP: d.stop, TIP: String(d.tip).slice(0, 12), AT: d.at, BODY: d.body.split('\n').map((l) => `   ${l}`).join('\n') });
  }).join('\n');
}

export function parseLead(text) {
  const lines = String(text ?? '').replace(/\s+$/, '').split(/\r?\n/);
  const last = lines.at(-1)?.trim() ?? '';
  const m = /^DECISION:\s*(BUILD|REVIEW|PARK|STOP)$/.exec(last);
  if (!m) return { decision: null, problem: 'the last line is not a DECISION line' };
  if (lines.slice(0, -1).some((l) => /^\s*DECISION:/.test(l))) return { decision: null, problem: 'more than one DECISION line' };
  return { decision: m[1], body: lines.slice(0, -1).join('\n').trim() };
}

function nextLeadDir(paths, kind) {
  let names = [];
  try { names = readdirSync(leadRoot(paths)).filter((n) => /^\d{3,}-/.test(n)).sort(); } catch {}
  const n = names.length ? Number(names.at(-1).split('-')[0]) + 1 : 1;
  return path.join(leadRoot(paths), `${String(n).padStart(3, '0')}-${kind}`);
}

// All notes reach the Lead, but only owner-sourced decisions can refresh a standing call.
const isOwnerDecision = (note) => note.kind === 'decision' && typeof note.source === 'string' && note.source.startsWith('owner');
const ownerDecisionNotesSha256 = (notes) => sha256(JSON.stringify(notes.filter(isOwnerDecision)));

/** Run one fresh Lead on a stop. Returns { decision, body, dir } or { decision: null, problem, reason, dir }. */
export async function runLead(ctx, stop, s) {
  const { record, paths } = ctx;
  const generation = checkGeneration(paths);
  const lead = record.lead ?? DEFAULT_LEAD;
  const dir = nextLeadDir(paths, stop.kind);
  mkdirSync(dir, { recursive: true });
  const diffBase = taskBase(record, s.tip);
  const diffstat = git(record.worktree, ['diff', '--stat', `${diffBase}..${s.tip}`], { allowFail: true }).stdout?.trim() ?? '';
  const checkFiles = outsideCheckFiles(record);
  const notes = readNotes(paths);
  const log = readDecisions(paths); // render and record the same snapshot
  ownerScope(paths, log);
  const prompt = render(promptText('lead-stop.md'), {
    SAFETY: safetyBlock(), STOP: stop.kind, RUN: stop.run, CONFIRMATION: stop.confirmationOf ? render(promptText('lead-confirmation-of.md'), { REVISION: stop.confirmationOf }) : '',
    TASK: `${record.project}/${record.id}`, WORKTREE: record.worktree, BASE: record.base, BASE_REV: record.baseRev, TIP: s.tip,
    BUILDS: s.budget?.builds ?? '?', REVIEWS: s.budget?.reviews ?? '?', CHECKS: record.checks.map((c) => `\`${c}\``).join(', '),
    CHECK_FILES: checkFiles.length ? render(promptText('lead-check-files.md'), { FILES: checkFiles.map((f) => `### ${f}\n\n\`\`\`\n${cap(readOr(f), 8000)}\n\`\`\``).join('\n') }) : '',
    BRIEF: readOr(paths.brief),
    PLAYBOOK: record.playbook?.text ? render(promptText('lead-playbook.md'), { NAME: record.playbook.name, TEXT: leadText(record.playbook) }) : '',
    LOG: renderLog(paths, log), NOTES: renderLeadNotes(notes),
    DIFF_FROM: diffBase.slice(0, 12), DIFF_TO: s.tip.slice(0, 12), DIFFSTAT: diffstat || '(none)',
    CHECK_RESULTS: cap(JSON.stringify(readCurrentCheck(paths, path.join(paths.checks, `${s.tip}.json`))?.results ?? [], null, 2)),
    REPORT: stop.report ? render(promptText('lead-report.md'), { REPORT: stop.report }) : '',
    OUTPUT: stop.kind === 'suite-red' ? stop.output : cap(stop.output || '(empty)'),
  });
  const promptFile = path.join(dir, 'prompt.md');
  writeFileSync(promptFile, prompt);
  const systemFile = path.join(dir, 'lead-system.md');
  writeFileSync(systemFile, promptText('lead.md'));
  const launch = leadLaunch({ record, cwd: record.worktree, prompt: render(promptText('lead-input.md'), { PROMPT: prompt }), systemFile });
  const run = { kind: 'lead', checkGeneration: generation, stop: stop.kind, stopRun: stop.run, tip: s.tip, entry: lead, tools: LEAD_TOOLS, startedAt: now(), promptSha256: sha256(prompt), ownerDecisionNotesSha256: ownerDecisionNotesSha256(notes), ownerDecisions: log.filter((d) => d.by === 'owner').length };
  writeFileSync(path.join(dir, 'run.json'), `${JSON.stringify(run, null, 2)}\n`);
  event(paths, 'lead-started', { dir: path.basename(dir), stop: stop.kind, tip: s.tip });
  const result = await runWatched({
    ...launch,
    outFile: path.join(dir, 'output.md'), stderrFile: path.join(dir, 'stderr.log'), stallSecs: 10 ** 6, pollSecs: Number(process.env.JSTACK_POLL_SECS || 15),
    maxSecs: Number(process.env.JSTACK_LEAD_SECS || 900),
  });
  const parsed = result.exitCode === 0 ? parseLead(result.text) : { decision: null, problem: `the Lead did not finish (${result.ceiling ? 'ceiling' : result.spawnError ?? `exit ${result.exitCode}`})` };
  const end = { endedAt: now(), exitCode: result.exitCode ?? null, ceiling: Boolean(result.ceiling), decision: parsed.decision, problem: parsed.problem ?? null };
  writeFileSync(path.join(dir, 'end.json'), `${JSON.stringify(end, null, 2)}\n`);
  if (parsed.decision) append(paths, { by: 'lead', stop: stop.kind, stopRun: stop.run, tip: s.tip, baseHead: s.baseHead, checkGeneration: generation, decision: parsed.decision, body: parsed.body, record: path.relative(paths.dir, dir) });
  event(paths, 'lead-ended', { dir: path.basename(dir), decision: parsed.decision, problem: parsed.problem ?? null });
  // Diagnostics belong only to the unusable result, never to Lead reasoning or the decision log.
  const reason = parsed.decision ? undefined : leadReason(`${result.text ?? ''}\n${readOr(path.join(dir, 'stderr.log'))}`);
  return { ...parsed, reason, dir };
}

// Only explicit scope answers change the brief. Hash the same ordered records
// that enter the prompt, excluding unrelated answers, notes and Lead calls.
export const isScopeAnswer = (d) => d.by === 'owner' && d.scope === true;
const scopeLine = ({ at, text }) => JSON.stringify({ at, text });
export function ownerScope(paths, log = readDecisions(paths)) {
  const entries = log.filter(isScopeAnswer).map(scopeLine);
  // A complete line can disappear without a parse error. Cross-check the two
  // existing task logs before a prior approval can be considered current.
  const receipts = readJsonl(paths.events).filter(e => e.kind === 'owner-answer' && e.scope === true);
  if (entries.length !== receipts.length || entries.some((line, i) => sha256(line) !== receipts[i].scopeSha256)) {
    throw new Error(`owner scope records disagree: check ${decisionsFile(paths)} and ${paths.events}`);
  }
  if (!entries.length) return null;
  const body = entries.map(line => `    ${line}`).join('\n');
  return { body, sha256: sha256(body) };
}

/** The owner answers a parked call (or overrides a Lead call). The next Lead reads it in the log. */
export function answer(ctx, text, { scope = false } = {}) {
  if (!text?.trim()) throw new Error('answer text is required');
  const flag = scope ? { scope: true } : {};
  const row = append(ctx.paths, { by: 'owner', text: text.trim(), ...flag });
  event(ctx.paths, 'owner-answer', scope ? { scope: true, scopeSha256: sha256(scopeLine(row)) } : {});
}

// A Lead response belongs to one review, even when another round used the same tip.
export function leadMessageFor(log, review) {
  return log.findLast(d => d.by === 'lead' && d.stop === 'send-back' && d.stopRun === review.name
    && d.tip === review.end.revision && ['BUILD', 'REVIEW'].includes(d.decision)) ?? null;
}
