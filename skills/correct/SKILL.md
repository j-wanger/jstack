---
name: correct
description: Find the mistakes agents keep repeating in this repo and make each one impossible, at the highest level that works. Only the owner starts it, when a mistake class repeats.
disable-model-invocation: true
---

# /correct

Adapted from pstack `skills/correct` (v0.15.50, MIT, Lauren Tan). Changed: fixes that are code ship through `/build`.

The owner keeps correcting agents in this repo for the same mistakes. Change the repo so the next agent can't make them.

Assume every contributor is an agent that sees only the files it opened, copies the nearest example, and takes the shortest path that compiles. Design the repo so a change that looks right from one file is right for the whole repo.

## Find the mistake classes

Read recent commits, reverts, review files and Lead decisions under `~/jstack-records/<project>/`, agent instruction files, and comments that explain workarounds. Group the mistakes into classes. A class counts once it has happened twice.

## Fix each class at the highest level that works

1. **Eliminate it with architecture.** Give each piece of state one owner and each task one supported way. Hide internals so the wrong import fails. Replace hand-synced lists with one source of truth. Delete old ways and dead code an agent would copy.
2. **Enforce it with types** so the bad state can't be written. If bad code still compiles, add a lint or check whose error names the file, type or function to use instead. If the pattern is already common, fail only when a change adds more.
3. **Test the behaviour.** Fix or delete any test that still passes when the behaviour it checks breaks, or that fails when only the internals change.
4. **Write docs or agent rules last**, only for judgment calls. Nothing fails when an agent skips them.

## Fix and prove

Present the classes with evidence and the level you picked. On the owner's approval, each code fix ships as its own `/build` (refactor or bug-fix playbook), with the class evidence in the brief. Prove each new check fails on a real past mistake, and name that mistake in the commit's `Origin:` line. A docs-only fix you commit directly.

## Keep the rule table

Keep a table in the repo's agent instruction file (CLAUDE.md, or AGENTS.md if there is no CLAUDE.md) that pairs each rule with what enforces it. When the owner corrects an agent, add the rule. If the rule was already there and nothing enforces it, that's a repeat: fix it at the highest level. Drop a rule once its mistake can't happen.

**Reply:** each class with its evidence, the level you picked, and why a higher level didn't work.
