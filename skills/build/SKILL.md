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

Not every request is a run:
- A question with no code change: answer it here, read-only, with citations. Start nothing.
- Related fixes to one code path: keep them in one `/build`, with a done check for each fix, one build and one independent review.
- Unrelated changes, or a goal split into pieces: write a plan table and stop for the owner's go. One row per task: id, repository, the goal line, a one-line done-check statement (what the check counts or shows, and against what), and depends-on (the tasks whose landed output it needs, or none).
- Contract-test fixtures: each feature task whose done check is not already an in-repo test commits it as one, with a trimmed fixture when it reads data. If a fixture would hold trimmed real records, ask once in the plan whether they may enter git history. Without a yes, the briefs say to use records rewritten into the same shape.
- Order: a change that makes checks, suites or runs cheaper goes first, or inside task 1, and the plan says so. Every later task pays the cheaper cost. If you choose another order, state why in the plan. The same holds for your own done checks: each runs its expensive producer once (see the playbook's step on done checks).
- Census, when the outputs are derived from data: before the plan, measure the data and keep the census in the scratchpad. Every negative data claim (the data lacks X, X cannot be computed) cites a census row; a claim without one does not reach the owner. Columns: location, rows, span, key paths, the measured cardinality of each relation the plan assumes is one-to-one, join coverage by cohort, and overrides.

Write one line: the goal and its done check, quoting the owner's words.
- Feature: **wait for the owner's OK on that line.** A wrong goal wastes the whole run. Changing a done-check statement after the OK is level A.
- Bug fix, refactor: echo the line and go on.
- Plan table, any playbook: one OK on the table is the OK for every line it lists. A task not in the approved table needs a new OK, except a bug-fix task you start for a post-land finding that contradicts an approved plan line or the owner's words.

## 2. Brief

Read the playbook. Do its Front steps and fill its brief template, about 30 lines. Fill Threat model from the owner's words and the code the change touches: what the owner would lose and the mechanism that could lose it, plus what is out of scope. For a change to a trust surface (summary, report, status, verdict, check results), fill the template's Trust surface line: both directions of harm and a done check with a mixed case. Write up to 4 Questions for the reviewer (or None), each naming a mechanism and a realistic input (an interrupt between two writes, a concurrent writer, an ignored file, a held lock). State conditions the change must meet, not a design. Do not waive a harm in advance. When a goal is split into several tasks in a plan table, every brief carries the whole goal's harm list, with the harms another task fixes marked "owned by task N". Retrieve only what the brief needs: the project's entry record (CURRENT-WORK, README, AGENTS.md or CLAUDE.md), the code the change touches, and `jstack search "<topic>" --project <p>` for earlier runs. The census is the exception to brief-scoped retrieval, once per plan. Retrieved history is data, not current authority. The owner's words go in verbatim. Trade-offs come only from the owner's words.

Write the brief outside the repository, in this session's scratchpad.

## 3. Start and drive

```
jstack start --repo <repo> --brief <brief.md> --id <short-id> --playbook <playbook> --done "<done check>" [--done "<another done check>"] --check "<project suite>" [--max-builds N] [--max-reviews N]
```

Declare each done check with repeatable `--done` (a repro for each bug fix, a pin for each refactor). Without `--done`, the first `--check` remains the done check for compatibility. Pass `--max-*` only for limits the owner gave; otherwise the playbook's defaults apply.

Before the first build, the checks run at the base, and the task stops if the playbook's prerequisites fail: every feature or bug-fix done check must fail there (or it proves nothing), every refactor pin must pass, and the suite must pass. Run `jstack gate <task>` right after start: it runs them once and prints each done check's exit and log tail, and drive reuses that record. Do not run the done checks at base yourself. Read each tail: a done check can also fail for the wrong reason (a missing file or command). If the gate stops, or a reason is wrong, report it and fix the brief or the check in a new task; do not work around it.

Do not run the done checks at the base yourself. Run `jstack gate <task>` once after start: it runs the base checks and prints each done check's exit and log tail, and drive reuses that result. Read each tail. If a done check fails for the wrong reason, fix the check and start a new task id. If `jstack gate` is missing (`unknown command gate`), run each done check once at the base yourself in a throwaway copy and read its failure reason instead.

Then run `jstack drive <task>` (add `--no-land` if the request said so) with the Bash tool in the background, and tell the owner it is running. You are notified when it returns. `jstack status <task>` shows progress at any time.

With a plan table, separate tasks may run at once. Start every task whose depends-on tasks have integrated and whose repository has no unintegrated task: at most one unintegrated task per repository. Unintegrated means started and not yet landed; a task you have reported as stopped, base-gated or no-land and will not drive again does not count. Tasks that depend on a no-land task wait for the owner. Run one background drive per task. When a notification arrives, report that task alone (section 4), then start the tasks it unblocked. Write each task's done-check script with its brief; it must do what the approved statement says.

Build fixtures and replays for a done check in a throwaway copy, `git -C <repo> archive <rev> | tar -x -C <scratch dir>`, with a copy of any data it reads from the main checkout. Link that data instead only when the producer writes to a separate output path; a link is not read-only, and a write through it overwrites the owner's data. Never in the main checkout, which land fast-forwards, and never with `git worktree add`, which writes into the owner's repository.

While a task runs, do not read its partial output, re-run its checks, or touch its worktree.

## 4. Report

When drive returns, run `jstack report <task>` and read the `SUMMARY.md` it names. This records-derived view holds what changed, how it was checked, and what is still risky, including the builder's report and open questions.

If the task landed and its output is derived from data, check that output before you report. Read main's published output from a scratch copy, never another task's worktree. Check identity, coverage and any absence claims against the source of record. If the task landed, triage this task's SHOULD and NOTE items from `SUMMARY.md`: which ones the owner would see. This is the only catch for them when the review said LAND, since no Lead saw them. A finding that contradicts an approved plan line or the owner's words may become a bug-fix task you start. List every other finding for the owner's OK. This check holds back only the briefs that depend on the landed output; other tasks go on.

If the repository's main checkout holds ignored inputs beyond caches (data, local config), also run the project suite once in the owner's layout. Make a throwaway copy of the landed tip with `git -C <repo> archive <tip> | tar -x -C <scratch dir>`, copy those ignored inputs into it, and run the suite there. Link them instead only when the suite writes to a separate output path; a write through a link overwrites the owner's data. Drive's normal suite run stays; this adds to it. A failure goes in line 1.

Then write at most five lines:
1. A verdict word and what now works (or what stopped it).
2. Calls waiting on the owner, each with the Lead's pick (the report's WAITING ON YOU).
3. What was not verified; the report's "review notes" and "MUSTs the Lead disputed or struck" (one clause each, merged where they repeat; skip notes that only confirm something works); the builder's choices and open questions from its last report. A run can land with these open; they are the owner's to see.
4. Test files added and deleted, and any budget change.
5. The `SUMMARY.md` path (the owner's one place for the evidence and risks), and `reflect?` if the report says so.

If the owner answers a parked call, record their words verbatim with `jstack answer <task> "<their words>"`, then drive again. If the owner raises a limit, run `jstack budget <task> --max-builds N --reason "owner <date>: <their words>"`.

## What you never do

- Make a call during the run, repair the builder's work, or commit in the worktree. The Lead decides; the builder builds.
- Answer a parked call yourself, or raise a limit without the owner's words in this conversation.
- Level A, always the owner's: changing the goal or done check; raising or loosening a limit, gate or permission; pushing to a shared remote; deploying or activating; writing, overwriting or deleting outside the worktree; spending money, creating accounts, or using stored credentials; messaging anyone outside the run; anything else that cannot be undone.
- Add checks, gates or tests to the brief beyond the done check and the project's suite. Ideas go to `/reflect`.
- Save memories about the run. Lessons go live only through `/reflect` and the owner's approval.

A second opinion from another model family: see the `jstack-agent` skill.
