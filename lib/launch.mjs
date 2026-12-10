// pi launch arguments and context admission for builder and reviewer children.
//
// Admission (verified against installed pi 1.4.0 on this Mac, 2026-11-30): the global pi install
// carries only the pi-subagents package (no nana gate extension), so --no-extensions removes the
// ability to start subagents and nothing protective. Skills, prompt templates, themes and MCP
// servers are not needed by a builder or reviewer and are disabled. Project context files
// (AGENTS.md / CLAUDE.md in the worktree) are KEPT: they carry the project's real requirements.
// The effective loaded system-prompt sections are read back from the session file after each run
// (see sessionResources) so the record shows what was actually admitted, not what was intended.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { credentialStripEnv } from './credential-strip.mjs';

export const piCommand = () => process.env.JSTACK_PI || 'pi';
export const ADMISSION_FLAGS = Object.freeze(['--no-extensions', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-mcp']);
export const BUILDER_TOOLS = 'read,grep,find,ls,bash,edit,write';
export const REVIEWER_TOOLS = 'read,grep,find,ls,bash';
export const DEFAULT_BUILDER = Object.freeze({ provider: 'openai-codex', model: 'gpt-6.1-sol', thinking: 'medium' });
export const DEFAULT_REVIEWER = Object.freeze({ provider: 'openai-codex', model: 'gpt-6-astra', thinking: 'medium' });

// Tokens a child does not need for local build/review work. Advisory only: a shell can still
// reach keychains and stored logins; this is not containment.
const STRIPPED_ENV = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITLAB_TOKEN', 'NPM_TOKEN', 'CLOUDFLARE_API_TOKEN', 'CF_API_TOKEN', 'SSH_AUTH_SOCK'];

/** Parse "provider/model[:thinking]". */
export function parseModel(spec, fallback) {
  if (!spec) return { ...fallback };
  const m = /^([^/\s:]+)\/([^\s:]+)(?::(\w+))?$/.exec(spec);
  if (!m) throw new Error(`model must be provider/model[:thinking], got ${JSON.stringify(spec)}`);
  return { provider: m[1], model: m[2], thinking: m[3] ?? null };
}

export function childEnv(role, worktree, record = null) {
  const env = { ...process.env };
  for (const name of STRIPPED_ENV) delete env[name];
  delete env.CLAUDECODE;
  return { ...env, ...credentialStripEnv(env), JSTACK_ROLE: role, ...(record ? { JSTACK_TASK: record.id, JSTACK_PROJECT: record.project, JSTACK_WORKTREE: worktree } : {}), GIT_SSH_COMMAND: 'false', GIT_TERMINAL_PROMPT: '0' };
}

export const SLOT = /\{\{([A-Z_]+)\}\}/g;
export function render(template, values) {
  const slots = new Set([...template.matchAll(SLOT)].map((match) => match[1]));
  for (const key of Object.keys(values)) if (!slots.has(key)) throw new Error(`render: no slot for ${key}`);
  return template.replace(SLOT, (all, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`render: missing value for ${key}`);
    return String(values[key]);
  });
}
export const promptText = (name) => readFileSync(fileURLToPath(new URL(`../prompts/${name}`, import.meta.url)), 'utf8');
/** The invariant safety block every role prompt includes once (prompts/safety.md). */
export const safetyBlock = () => promptText('safety.md').trimEnd();

export function piArgs({ entry, tools, promptFiles, sessionFile, name, instruction }) {
  return [
    ...ADMISSION_FLAGS,
    '--provider', entry.provider, '--model', entry.model,
    ...(entry.thinking ? ['--thinking', entry.thinking] : []),
    '--tools', tools,
    '--session', sessionFile,
    '--name', name,
    ...promptFiles.flatMap((file) => ['--append-system-prompt', file]),
    '-p', instruction,
  ];
}

/** Read the admitted system prompt back from a pi session file: section sizes and context-file paths. */
export function sessionResources(sessionFile) {
  let text;
  try { text = readFileSync(sessionFile, 'utf8'); } catch { return { available: false, reason: 'no session file' }; }
  // A continued session can carry later system messages that replace or remove sections; replay
  // them all so the record shows the final effective prompt, not only the first launch's.
  const merged = {};
  let systemMessages = 0;
  for (const line of text.split('\n')) {
    let d; try { d = JSON.parse(line); } catch { continue; }
    if (d.type === 'message' && d.message?.role === 'system') {
      systemMessages++;
      for (const [key, value] of Object.entries(d.message.sections ?? {})) {
        if (value === null || value === undefined) delete merged[key]; else merged[key] = String(value);
      }
    }
  }
  if (!systemMessages) return { available: false, reason: 'no system message in session file' };
  const out = { available: true, systemMessages, sections: {}, contextFiles: [], tools: [] };
  for (const [key, s] of Object.entries(merged)) {
    out.sections[key] = s.length;
    for (const m of s.matchAll(/<project_instructions path="([^"]+)">/g)) out.contextFiles.push(m[1]);
    if (key === 'tools') for (const m of s.matchAll(/^- (\w+):/gm)) out.tools.push(m[1]);
  }
  return out;
}

/** Calls without a matching result are unknown effects, including every call in a message. */
export function unresolvedToolCalls(sessionFile) {
  let text;
  try { text = readFileSync(sessionFile, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return { available: false, calls: [], unreadableLines: 0 }; throw error; }
  const calls = [], results = new Set();
  let unreadableLines = 0;
  for (const line of text.split('\n').filter((l) => l.trim())) {
    let d; try { d = JSON.parse(line); } catch { unreadableLines++; continue; }
    const m = d.message ?? d;
    if (m.role === 'toolResult' && m.toolCallId) results.add(m.toolCallId);
    for (const c of Array.isArray(m.content) ? m.content : []) {
      if (c.type === 'toolCall') calls.push({ id: c.id, name: c.name, arguments: c.arguments });
      if (c.type === 'toolResult' && c.toolCallId) results.add(c.toolCallId);
    }
  }
  return { available: true, calls: calls.filter((c) => !c.id || !results.has(c.id)), unreadableLines };
}

/** Progress from the session file: message counts and the last entry time. */
export function sessionProgress(sessionFile) {
  let text;
  try { text = readFileSync(sessionFile, 'utf8'); } catch { return null; }
  let assistant = 0, tools = 0, last = null;
  for (const line of text.split('\n')) {
    let d; try { d = JSON.parse(line); } catch { continue; }
    if (d.timestamp) last = d.timestamp;
    if (d.type === 'message' && d.message?.role === 'assistant') assistant++;
    if (d.type === 'message' && d.message?.role === 'toolResult') tools++;
  }
  return { assistantMessages: assistant, toolResults: tools, lastActivity: last };
}
