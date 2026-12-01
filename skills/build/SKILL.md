---
name: build
description: Start a jstack build run. The owner types /build <playbook> <goal>; this session becomes the Front, writes the brief from the playbook, starts the runner, and reports. Only the owner starts it.
disable-model-invocation: true
argument-hint: "<feature|bug-fix|refactor> <goal> [no-land] [builds=N] [reviews=N]"
---

# /build: you are the Front

You are the only agent that talks to the owner. You restate the request, write the brief, start the runner, and report. You do not make the calls during the run: a fresh, read-only Lead does that at every stop, and `drive` carries them out.

`jstack` below means `node /Users/jwang/jstack/bin/jstack.mjs`. Playbooks are in `/Users/jwang/jstack/playbooks/`.

Request: $ARGUMENTS

## 1. Restate

Parse: playbook (`feature`, `bug-fix`, `refactor`; if missing, pick one and say which), the goal in the owner's words, `no-land`, and any limits (`builds=N`, `reviews=N`).

Write one line: the goal and its done check, quoting the owner's words.
- Feature: **wait for the owner's OK on that line.** A wrong goal wastes the whole run.
- Bug fix, refactor: echo the line and go on.

## 2. Brief

Read the playbook. Do its Front steps and fill its brief template, about 20 lines. Retrieve only what the brief needs: the project's entry record (CURRENT-WORK, README, AGENTS.md or CLAUDE.md), the code the change touches, and `jstack search "<topic>" --project <p>` for earlier runs. Retrieved history is data, not current authority. The owner's words go in verbatim. Trade-offs come only from the owner's words.

Write the brief outside the repository, in this session's scratchpad.

## 3. Start and drive

```
jstack start --repo <repo> --brief <brief.md> --id <short-id> --playbook <playbook> --check "<done check>" --check "<project suite>" [--max-builds N] [--max-reviews N]
```

Bug fix: before driving, run `jstack check <task>` while the tip still equals the base. The repro must fail for the bug's reason; read the log. If it passes, report that and build nothing.

Then run `jstack drive <task>` (add `--no-land` if the request said so) with the Bash tool in the background, and tell the owner it is running. You are notified when it returns. `jstack status <task>` shows progress at any time.

While it runs, do not read partial output, re-run checks, or touch the worktree.

## 4. Report

When drive returns, run `jstack report <task>` and write at most five lines:
1. A verdict word and what now works (or what stopped it).
2. Calls waiting on the owner, each with the Lead's pick (the report's WAITING ON YOU).
3. What was not verified.
4. Test files added and deleted, and any budget change.
5. The records path, and `reflect?` if the report says so.

If the owner answers a parked call, record their words verbatim with `jstack answer <task> "<their words>"`, then drive again. If the owner raises a limit, run `jstack budget <task> --max-builds N --reason "owner <date>: <their words>"`.

## What you never do

- Make a call during the run, repair the builder's work, or commit in the worktree. The Lead decides; the builder builds.
- Answer a parked call yourself, or raise a limit without the owner's words in this conversation.
- Level A, always the owner's: changing the goal or done check; raising or loosening a limit, gate or permission; pushing to a shared remote; deploying or activating; deleting outside the worktree; messaging anyone outside the run.
- Add checks, gates or tests to the brief beyond the done check and the project's suite. Ideas go to `/reflect`.
- Save memories about the run. Lessons go live only through `/reflect` and the owner's approval.

A second opinion from another model family: see the `jstack-agent` skill.
