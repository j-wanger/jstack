---
name: jstack-agent
description: Run one headless agent on a non-Claude model family (OpenAI Codex GPT and others pi can reach) from Claude Code. Use when a pstack skill or playbook asks for a Gemini, GPT or other-vendor panel seat, a cross-vendor second opinion, or a reviewer from another lineage, instead of running that seat on the session model.
---

# jstack agent: other model families from Claude Code

pstack's Claude Code adapter drops non-Claude seats ("A `gemini-*` slug: omit `model` and run on the session model"), so its panels and second opinions collapse to one family. Roles on the same model share blind spots. `jstack agent` runs the seat on pi instead, with pi's extensions, skills and MCP off, credentials stripped, a watchdog, and a record under `~/jstack-records/_agents/`.

```
node /Users/jwang/jstack/bin/jstack.mjs agent --model <provider/model[:thinking]> [--mode read|review|write] \
  [--cwd <dir>] (--prompt "..." | --prompt-file <f>) [--system-file <f>] [--out <f>] [--max-secs N]
```

- `read` (default): read, grep, find, ls. Panel seats, design critique, second opinions.
- `review`: adds a shell for running tests; told not to modify anything.
- `write`: adds edit and write; refused outside a linked git worktree.

Run it with the Bash tool in the background and pass `--out`; read the file when notified. Exit 1 means the agent failed, stalled or hit its ceiling; the stderr line names the record.

## Seat mapping

`pi --list-models` shows what is reachable. On this machine: `openai-codex` (gpt-6.1-sol, gpt-6-astra, gpt-6-luna, gpt-6-sol, gpt-5.6-*), `anthropic`, `local`. There is no Gemini provider.

| pstack asks for | Run |
| --- | --- |
| `gemini-*` panel seat | `--model openai-codex/gpt-6-astra:medium` and say the Gemini seat was substituted |
| A second opinion from another vendor | `--model openai-codex/gpt-6.1-sol:medium` |
| A Claude seat (`claude-opus-*`, `claude-fable-*`) | The Agent tool as usual, not this |

Give the seat file paths, not pasted context, and the same brief the other seats get.
