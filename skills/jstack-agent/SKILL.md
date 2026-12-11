---
name: jstack-agent
description: Run one headless agent on a non-Claude model family (OpenAI Codex GPT and others pi can reach) from Claude Code. Use when a pstack skill or playbook asks for a Gemini, GPT or other-vendor panel seat, a cross-vendor second opinion, or a reviewer from another lineage, instead of running that seat on the session model.
---

# jstack agent

```
node /Users/jwang/jstack/bin/jstack.mjs agent --model <provider/model[:thinking]> [--mode read|review|write] \
  [--cwd <dir>] (--prompt "..." | --prompt-file <f>) [--system-file <f>] [--out <f>] [--max-secs N]
```
