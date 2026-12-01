// `jstack agent`: one headless pi agent on any model family pi can reach (openai-codex, anthropic,
// local, ...). It fills the gap pstack's Claude Code adapter leaves: there a non-Claude panel seat
// "omits model and runs on the session model", so a second opinion from another family never
// happens. From nana-pi's pi-worker / pi-review, cut down to: admission flags, a tool list per mode,
// stripped credentials, the watchdog, and a record. No roster, no lane grammar.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { childEnv, parseModel, piArgs, piCommand } from './launch.mjs';
import { git, now, recordsRoot } from './store.mjs';
import { runWatched } from './watchdog.mjs';

export const AGENT_MODES = Object.freeze({
  read: 'read,grep,find,ls',              // panel seat, second opinion, design critique
  review: 'read,grep,find,ls,bash',       // can run tests; told not to modify
  write: 'read,grep,find,ls,bash,edit,write', // only inside a linked worktree
});

function linkedWorktree(cwd) {
  const r1 = git(cwd, ['rev-parse', '--absolute-git-dir'], { allowFail: true });
  const r2 = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { allowFail: true });
  return r1.status === 0 && r2.status === 0 && r1.stdout.trim() !== r2.stdout.trim();
}

export async function runAgent({ model, mode = 'read', cwd = process.cwd(), prompt, promptFile, systemFile, outFile, maxSecs = 1800, stallSecs = 300 }) {
  if (!model) throw new Error('agent needs --model provider/model[:thinking] (see `pi --list-models`)');
  const entry = parseModel(model);
  const tools = AGENT_MODES[mode];
  if (!tools) throw new Error(`--mode must be one of ${Object.keys(AGENT_MODES).join(', ')}`);
  const dirAbs = realpathSync(path.resolve(cwd));
  if (mode === 'write' && !linkedWorktree(dirAbs)) throw new Error(`--mode write runs only in a linked git worktree (its own branch), not in ${dirAbs}`);
  const text = promptFile ? readFileSync(path.resolve(promptFile), 'utf8') : prompt;
  if (!text?.trim()) throw new Error('agent needs --prompt "..." or --prompt-file <file>');
  if (systemFile && !existsSync(systemFile)) throw new Error(`--system-file ${systemFile} not found`);
  const stamp = now().replace(/[:.]/g, '-');
  const dir = path.join(recordsRoot(), '_agents', `${stamp}-${entry.model.replace(/[^A-Za-z0-9._-]/g, '_')}-${mode}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'prompt.md'), text);
  const modeNote = mode === 'read' ? 'You have read-only tools. Do not attempt to change anything.'
    : mode === 'review' ? 'You have read tools and a shell for running tests and inspection. Do not modify, stage, commit or push anything.'
      : `Work only inside ${dirAbs}. Commit on its branch. Do not push, publish, or contact anything outside the run.`;
  const instruction = `${modeNote}\n\n${text}`;
  const sessionFile = path.join(dir, 'session.jsonl');
  const promptFiles = systemFile ? [path.resolve(systemFile)] : [];
  const args = piArgs({ entry, tools, promptFiles, sessionFile, name: `jstack-agent-${stamp}`, instruction });
  writeFileSync(path.join(dir, 'run.json'), `${JSON.stringify({ startedAt: now(), entry, mode, tools, cwd: dirAbs, systemFile: systemFile ?? null }, null, 2)}\n`);
  const result = await runWatched({
    command: piCommand(), args, cwd: dirAbs, env: childEnv(`agent-${mode}`, dirAbs), outFile: path.join(dir, 'output.md'),
    activityFile: () => sessionFile, stallSecs, maxSecs, pollSecs: Number(process.env.JSTACK_POLL_SECS || 15),
  });
  const problem = result.ok ? null : result.stalled ? 'stalled' : result.ceiling ? `wall-clock ceiling ${maxSecs}s` : result.spawnError ?? `exit ${result.exitCode}${result.text.trim() ? '' : ', no output'}`;
  writeFileSync(path.join(dir, 'end.json'), `${JSON.stringify({ endedAt: now(), ok: result.ok, exitCode: result.exitCode ?? null, problem }, null, 2)}\n`);
  if (outFile) writeFileSync(path.resolve(outFile), result.text);
  return { ok: result.ok, text: result.text, problem, dir };
}
