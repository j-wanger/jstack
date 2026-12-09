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

## Suite triage stops

A suite failure at a tip is triaged once with a fresh base trial and one tip re-run. `suite-blocked` reports what one triage observed, not that the task is innocent: the base trial failed the tip's named tests once, or the tip passed once on a re-run (unnamed failures were not compared); report the named tests, both results, and the choices of a bug-fix task for the test or the owner's check-change. `jstack check-change` is the owner's act (level A): the Front runs it only with the owner's words, never to unblock a suite-blocked task itself. Never re-run checks to get a green record. Never use `jstack build --message` to chase a suite-blocked test: it does not unblock the task and edits code the task was not asked to touch. `triage-inconclusive` also means the base trial failed on other tests than the tip, or before any test ran (for example setup a fresh checkout lacks, such as Pods or a generated project): report both results; the base is not shown to be red. The base trial runs in a fresh checkout with `JSTACK_TASK=<task>-base`, so a suite command must provision its own inputs (dependencies, generated project) and its own simulator. Report the stop line's cause and drive again once it is fixed. A Lead PARK or STOP at a suite-red stop holds across drives until the owner answers with `jstack answer`; driving again does not release it, and `jstack build` is refused until then; `jstack build --message` is the owner's explicit override. Never raise a budget to chase a suite failure; read the triage first.

## 1. Restate

Parse: playbook (`feature`, `bug-fix`, `refactor`; if missing, pick one and say which), the goal in the owner's words, `no-land`, and any limits (`builds=N`, `reviews=N`).

Not every request is a run:
- A question with no code change: answer it here, read-only, with citations. Start nothing.
- Related fixes to one code path: keep them in one `/build`, with a done check for each fix, one build and one independent review.
- Unrelated changes, or a goal split into pieces: write a plan table and stop for the owner's go. One row per task: id, repository, the goal line, a one-line done-check statement (what the check counts or shows, and against what), depends-on (the tasks whose landed output it needs, or none), and rests on (the trace rows the line depends on, or `no external data`).
- When one repository's goal would chain, cut it along seams behind a contract row. The contract row lands first: shared types and protocols, stubs, fixtures, contract tests, and every project-file and target entry (for example the Xcode `.pbxproj`) for files later rows will create, unless the project uses synchronized folders or per-module packages. Later rows depend only on the rows whose landed output they need and should touch disjoint files.
- Contract-test fixtures: each feature task whose done check is not already an in-repo test commits it as one, with a trimmed fixture when it reads data. If a fixture would hold trimmed real records, ask once in the plan whether they may enter git history. Without a yes, the briefs say to use records rewritten into the same shape.
- Order: a change that makes checks, suites or runs cheaper goes first, or inside task 1, and the plan says so. Every later task pays the cheaper cost. If you choose another order, state why in the plan. The same holds for your own done checks: each runs its expensive producer once (see the playbook's step on done checks).
- Data trace, when a planned output is computed from, or makes a claim about, a surface the change does not write (files, databases, API responses, formats other tools write, logs, UI state the product reads): run it between your working table and the table you show (see Data trace below). Otherwise write one line in the goal line or plan: the trace is empty, and why. Name each output and what it reads; the brief carries the line, `jstack start --no-data "<why>"` records it, and the independent reviewer checks it. A refactor whose only output claim is "unchanged" has an empty trace; its pin compares old and new outputs on the same real inputs. For a bug fix or refactor that does meet the trigger, the trace passes before `jstack start` instead of before an owner OK.

Write one line: the goal and its done check, quoting the owner's words.
- Feature: **wait for the owner's OK on that line.** A wrong goal wastes the whole run. Changing a done-check statement after the OK is level A.
- Bug fix, refactor: echo the line and go on.
- Plan table, any playbook: one OK on the table is the OK for every line it lists. A task not in the approved table needs a new OK, except a bug-fix task you start for a post-land finding that contradicts an approved plan line or the owner's words.

### Outcomes and journeys

Every outcome the owner asks for becomes a row under `## Outcomes` in `plan.md`, including a one-task plan:

| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | <verbatim outcome> | <steps from app launch through normal navigation> | <evidence proving each step> | <who produces it> | <task row ids, comma-separated> |

Journey rules:
- Start from app launch through normal navigation, not a shortcut into the changed screen.
- Save, quit and reopen when the words imply keeping something.
- Use another input (a second photo or target) when the words imply reuse.
- Use full size and realistic sizes, not only thumbnails or tiny examples.
- Show both sides of an edge for anything spatial.
- Include an export or output step when the words imply one.
- Name at least one evidence producer per outcome other than the builder.

Add `## Not in this plan`: quote every request sentence exactly once in a bullet, `- "<sentence>" -> <ids, comma-separated>` (outcome or plan row ids), or `-> cut: <reason>`. Include constraints and later requests; do not silently lose them. A cut needs a reason. Request sentences are non-heading lines with list markers and markdown emphasis removed, split after `.`, `!` or `?` followed by a space; comparison ignores case, quotes, emphasis and whitespace differences.

Run `jstack plan check plan.md --request <request.md>` before showing the plan, and show its PASS line. The check is structural: it reports uncovered sentences, absent journeys/evidence, builder-only evidence, unknown references and non-verbatim outcomes; journey quality remains the reviewer's judgment. Keep the data trace check independent and run it too when applicable.

For each task, carry the row's outcomes verbatim (id and owner's words), with their journeys, into the brief's `## Outcomes`. Start it with `--plan <plan.md> --row <task row id>`; with `--trace <dir>`, the plan defaults to `<dir>/plan.md`. Row-aware start checks the plan, refuses missing outcomes in the brief, and records the row and outcomes in `task.json`. Without `--row`, existing start behaviour is unchanged.

### Data trace

It traces each planned output back to the data it rests on, and measures that data before the owner sees the plan. Work in the scratchpad: `trace.md`, `probes.sh` and `plan.md` (the working table, with a one-row table for a single goal). `jstack start --trace <scratchpad>` copies them, with `trace.md.jsonl`, `trace.md.probes/`, `trace.md.readers/` and `trace.md.reader.md`, into `<records>/<project>/<task>/trace/` for every task the plan lists. Time limit: 45 minutes before the plan, unless the owner asked for a research session.

0. Orient and sketch. List the sources: location, size, rows, span, key paths. Read the entry record and the code the request touches. Write the working table, every line marked provisional. No profiling yet. Outside research only when the owner asked for it, and only to propose outputs; it is never a result for a row.
1. Decisions. For each working line: "The owner uses this to decide ___, by comparing ___", with the owner's words that justify it. Cut a line that supports no decision, or mark it reference-only. If the request asks what the data can support, each can or cannot is an absence row.
2. Output statements, in the form that fits the output:
   - A number or table per group: one sentence, "For each <unit>, over <time grain>, show <quantity> of <thing> relative to <other>, so the owner can decide <D>." Nouns become entities. Linking words (of, per, for each, against, with, in, the X of Y) become relations. A singular noun predicts one; a plural, many. This is grammar, not domain knowledge. Example: "for each branch, over a month, show loans returned late relative to all loans". "The borrower" of a loan predicts one, but a family card may put two people on one loan; a renewal may keep the loan id and add a row; an export in UTC moves the month boundary for late-evening returns; a helper that returns the first borrower row is a projection.
   - Anything else (a sync, a migration, a classifier, an alert rule, a screen fed by an API): its contract. Inputs: each source and the key it is read by. Fields: cardinality per key (exactly one, zero or one, many) and whether null is allowed. Invariants: what stays true after it runs. Effects: what it writes, deletes or sends, and whether a re-run repeats it. Each cardinality and invariant is a row; each effect is a row rated H. Start from a typed signature or schema when there is one: it is a claim the data may break. Example: "merge the old and new user tables into one, keeping each person's newest address" gives old user -> new user (predicted zero or one), new user -> old user (two old accounts can match one new one), which table's timestamp means "newest" (one may store local time), whether the match key is unique in each table, and whether a re-run of the merge inserts twice.
3. Elements. Collect entities (E), relations (R), quantities (Q) and absences (A). Add:
   - code-carried rows: for each piece of reused code, the multiplicity its shape implies (a singular return from a collection, a first match or `[0]`, a singular field name, a join on a non-key such as a name, a default that hides a missing value); two code sites that disagree about one relation are a row of their own;
   - time and identity: each quantity's unit, grain and boundary (time zone, cut-off); each entity's key in every source it is joined across;
   - pre-mortem (PM): "The owner opens this and says it is wrong. Which number is wrong, and what fact about the data caused it?" Each new fact is a row.
4. Bind and rate. Name each row's rawest source of record. A file or table the project's own code wrote is a projection (P): list it beside its source, or mark the row "projection only". No H row's source of record is a projection or the helper named in its origin; a row that is projection only is open and goes to the owner (`trace check` refuses it as a match). Rate by consequence, not confidence: H if an owner-visible number or a plan line's scope or shape would change; M if a secondary field or a fallback would; L if nothing the owner sees would.
5. Predict, commit, measure. Write the prediction for every H and M row, then run `jstack trace commit trace.md`. Put the probes in one re-runnable `probes.sh` that takes the data root as `$1` and reads nothing outside it, and run it with `jstack trace probe trace.md --run "sh probes.sh <scratch copy of the data>"`; it refuses while a prediction is uncommitted or changed. Never edit `trace.md.jsonl` or the kept outputs by hand: only `jstack trace commit|probe|read` write them, and the log is hash-chained. Probe read-only on a scratch copy of the data, yourself or through a read-only helper. Measure every H row and every M row that costs one query. A probe prints a distribution, never a yes or no:
   - entity: count, key uniqueness, coverage of the cohort the decision needs, unmatched by cohort;
   - relation: multiplicity both ways as a histogram (how many keys have 0, 1, 2, more), split by each outer grouping; every relation gets one, whatever its cost;
   - quantity: unit, grain, span, boundary rule, null share, range;
   - absence: the search, its scope, its result;
   - projection: the same histogram on the projection and on its source; any difference is a loss.
   Quote the output in the literal result cell, in backticks: whole output lines, with the label the probe prints. Where the population cannot be counted in full:
   - a live or paginated API: probe a stated frame, a saved snapshot of every page for one bounded scope. The result reads "frame: <scope>, N records, pages complete yes/no". A frame can show a mismatch, never a match for the whole API. Page completeness is its own row.
   - unstructured logs: the parser is a row. Its probe prints parse coverage and the unmatched lines grouped by shape. Rows on parsed fields cite it.
   - a vendor's behaviour (retry, rate limit, delete): the prediction is the vendor's stated contract, with its document. Run one reversible experiment if a sandbox exists; otherwise the row is open and shown to the owner.
6. Reconcile. Each row is match, mismatch or open. A mismatch changes the working table. Re-run steps 2-5 for new rows only, committing their predictions before probing them; at most two rounds. A row still unresolved is open, with a default and the cost of a wrong guess.

Stop when every H row, the reader's included, is match, mismatch with its effect on the plan, or open; every relation has a histogram; the last round found no new mismatch; and the reader's gaps are closed. If open rows exceed a third of H rows, tell the owner why. Past about 40 rows, measure the top 40 by cost and show the rest as open, together.

`trace.md` holds, in order: `## Decisions` (D1 ... with the owner's quote), `## Outputs` (the sentences or contracts), `## Mismatches and open rows`, `## Table` (id | kind | element | origin | cost | predicted | source of record | projections | probe | literal result | verdict | plan lines; kind is entity, relation, quantity, absence, projection, effect, invariant or pre-mortem; origin is the sentence word, contract field, code file:line, pre-mortem or the reader's RD id; plan lines are the plan's ids), and `## Reader diff`.

The reader is part of the gate, not your choice. Once your rows are measured, run `jstack trace read trace.md --prompt-file <scratchpad>/reader-prompt.md --cwd <scratch copy of the data>`: a fresh read-only agent on another model family, with `prompts/trace-reader.md` as its system prompt, that has not seen your reasoning. It keeps each run's output as `trace.md.readers/NNN.md` (the latest also as `trace.md.reader.md`) and logs it. The prompt gives paths only: the owner's words, the working table, `trace.md`, the reused-code list and `probes.sh`; never your notes. If it fails, `trace read` logs the failure; only then use a fresh read-only subagent with the same prompt files, log its output with `jstack trace read trace.md --fallback "<why>" --from <its output>`, and write "same-family reader" under the assumptions. The reader's text vouches only for rows whose id or origin is its RD id; every other row quotes a probe. Add its missing rows (commit, probe), take its recomputed results, and write its diff under `## Reader diff`: rows only it found, its anomaly dispositions, the rows it recomputed and its grouping key. Where you and the reader disagree, the row goes to the owner as open, in the owner's words; never drop it.

Then run `jstack trace check trace.md --plan plan.md`. It fails on: a plan line whose rests-on cell names no existing row and does not say `no external data`, or says it while a row names that line; an H row that names no plan line; a negative data claim in a plan line that cites rows, or in a bullet of the closing section, not resting on an absence row; a measured row (H, M, or any relation) without a verdict, or whose quoted result no successful probe logged after its commit printed (an open row may name its default instead); a prediction not committed before the probe that measures it, or changed (prediction, kind or cost) or deleted after its commit; a later-round row rated match whose quoted result a probe printed before its commit; a log that no longer matches its mirror under the records root; an effect not rated H; an H match bound to a projection only; a broken log; a `probes.sh` changed since the last probe; no reader logged by `jstack trace read` after the probes, a reader output without its five headings and `Gaps: <n>` line, a reader gap that is not a table row, or a reader row that reached neither the table nor the reader diff; a fallback reader not named "same-family reader"; any mismatch or open row missing from the closing section; and open H rows above a third with no "Why so many open:" line. **Do not show the plan until it passes.** Show the PASS line with it. `jstack start --trace` runs the same check and refuses without a PASS. The message ends with "What this plan assumes about your data" (the same section closes `plan.md`): each mismatch and what it changed, then each open row with its default and the cost of a wrong guess. Match rows are reachable by id, not listed.

## 2. Brief

Read the playbook. Do its Front steps and fill its brief template, about 30 lines. Fill Threat model from the owner's words and the code the change touches: what the owner would lose and the mechanism that could lose it, plus what is out of scope. For a change to a trust surface (summary, report, status, verdict, check results), fill the template's Trust surface line: both directions of harm and a done check with a mixed case. Write up to 4 Questions for the reviewer (or None), each naming a mechanism and a realistic input (an interrupt between two writes, a concurrent writer, an ignored file, a held lock). State conditions the change must meet, not a design. Do not waive a harm in advance. When a goal is split into several tasks in a plan table, every brief carries the whole goal's harm list, with the harms another task fixes marked "owned by task N". Retrieve only what the brief needs: the project's entry record (CURRENT-WORK, README, AGENTS.md or CLAUDE.md), the code the change touches, and `jstack search "<topic>" --project <p>` for earlier runs. The data trace is the exception to brief-scoped retrieval, once per element: each brief copies the trace rows its plan line rests on, and a brief that adds an element the trace lacks measures it (commit, probe, check) before the build starts. With a trace, the done check computes expected values along each row's source-of-record path, not the change's own mapping, and the reviewer questions come from the mismatch and open rows. Retrieved history is data, not current authority. The owner's words go in verbatim. Trade-offs come only from the owner's words.

Write the brief outside the repository, in this session's scratchpad.

## 3. Start and drive

When writing a judge that pulls a render or other file out of a VM through a test log, use `jstack artifact emit|decode` and the reference emitter for the test's language in [docs/artifact-transport.md](/Users/jwang/jstack/docs/artifact-transport.md). Use a unique tag/output per run, capture the raw log, and decode before measuring the file. A decode exit 2 is a transport error, not a judge's fail (1); stop the judge on any nonzero decode exit and retain the timestamped failed log it names.

Before any build, the Front writes each harm case from a harm the brief names: run the same declared done-check judge on a known-bad output the Front made without app code. Declare repeatable `--harm "<done command> <bad output>"`; the literal done command must be followed by a space and an argument. Expected answers come from the owner, a named public source, a hand count, or a tool the change does not use—never the builder, the code under test, or a model the change uses. Examples: the inside of an edge; the wrong normalisation of a bracket; a sensor-clipped frame whose display copy is not clipped; a label that says measured on a heuristic.

Feature and bug-fix tasks require harm cases or `--no-harm "<why>"` (not both); refactors are exempt. Gate and drive run the harm cases at base before building: exit 0 stops the task because the judge cannot fail on that harm. Read every exit and log tail: a missing file or bad argument is not proof of sensitivity. SUMMARY and status show the evidence; a no-harm reason remains under what is still risky. Harm inputs are pinned like check files; declare indirect inputs with `--pin`.

Use a known-bad set plus a legitimate alternative: repeat `--accept "<done command> <good input>"` for cases the judge must accept (exit 0). These run after harm cases at base, even without a playbook; a rejection stops gate and drive. They do not replace the required `--harm` or `--no-harm` choice. Read each exit and tail; an interrupted or broken trial is not a verdict.

A JSON input with a top-level `files` array of non-empty paths or object of non-empty path values is one manifest case. Paths are relative to the manifest or absolute. Listed files must exist, cannot be directories or the manifest itself, and are pinned and byte-verified in place (never copied into the base checkout). Check-change records and re-pins both harm and accept inputs and their manifest files, invalidating base evidence for a fresh run.

```
jstack start --repo <repo> --brief <brief.md> (--trace <scratchpad> | --no-data "<why>") --id <short-id> --playbook <playbook> --done "<done check>" [--done "<another done check>"] --check "<project suite>" [--max-builds N] [--max-reviews N]
```

Pass `--trace` with the folder holding `trace.md` and `plan.md` when the plan has a data trace, or `--no-data` with the empty-trace line; start takes exactly one. Declare each done check with repeatable `--done` (a repro for each bug fix, a pin for each refactor). Without `--done`, the first `--check` remains the done check for compatibility. Pass `--max-*` only for limits the owner gave; otherwise the playbook's defaults apply.

Start hashes files outside the worktree named by done-check commands (literal absolute paths). Declare repeatable `--pin <file>` for every file a done check reads that its command does not name, including fixtures, injected tests, and indirectly imported helpers. Relative paths, environment-variable paths and globs are not discovered automatically: resolve their inputs and declare every file with `--pin`. Paths must exist at start; status lists every pin. A changed or missing pinned file blocks acceptance and integration. A check-file change needs the owner's words: after approval, run `jstack check-change <task> --reason "owner <date>: <verbatim words>"` to record before/after digests and re-pin. Never re-pin on your own authority; missing files must be restored first.

Before the first build, the checks run at the base, and the task stops if the playbook's prerequisites fail: every feature or bug-fix done check must fail there (or it proves nothing), every refactor pin must pass, and the suite must pass. Run `jstack gate <task>` right after start: it runs them once and prints each done check's exit and log tail, and drive reuses that record. Do not run the done checks at base yourself. Read each tail: a done check can also fail for the wrong reason (a missing file or command). If the gate stops, or a reason is wrong, report it and fix the brief or the check in a new task; do not work around it. Nothing was built yet, so the playbook's Check changes section (which applies once the first build has started) does not; a feature's changed done-check statement still needs the owner's OK. If `jstack gate` is missing (`unknown command gate`), run each done check once at the base yourself in a throwaway copy and read its failure reason instead.

Before a drive you launch in a container or other headless shell, explicitly run `jstack doctor lead <task>` as the drive user in the same environment. See README.md, “Running drive in a container”, for passing sign-in variables by name or launching detached from a one-shot signed-in Claude session. If doctor fails, report its failure to the owner instead of working around sign-in. Never read or copy credential files. This is a Front action, not a pre-flight inside start, gate or drive.

Then run `jstack drive <task>` (add `--no-land` if the request said so) with the Bash tool in the background, and tell the owner it is running. You are notified when it returns. Drive exits 0 only for an integrated task (including one already integrated), or acceptance under `--no-land`. Every other end exits 1, including Lead PARK/STOP or failure, base-gate or conflict stops, exhausted budgets, no progress, step limit, timeout, and errors. An exit-1 notification does not by itself mean jstack crashed: read the stdout stop line for the reason and next action, then report. A timeout leaves any active run working. `jstack status <task>` shows progress at any time.

With a plan table, separate tasks may run at once. Start every approved task whose depends-on tasks have integrated; `jstack start --plan/--row` refuses otherwise. Start every plan-table task with `--plan <plan.md> --row <id>`: a start without them skips both gates. Several unintegrated tasks may share a repository, each in its own worktree; one row has at most one unintegrated task. Unintegrated means no landed tip on the new task's base. A stopped task still holds its row: retry by driving that task again (after `jstack answer` when it parked); if it will never land, report that to the owner. Tasks that share a base land in turn: when a land stops because the base moved, drive that task again; drive merges the moved base and re-runs its checks. Tasks that depend on a no-land task wait for the owner. An open question about order or preference never holds back an approved task that is eligible to start under these dependency and repository rules: start it in the plan's order (or its stated default) and say so. The answer reorders only tasks not yet started; it does not pre-empt or restart a task already running. Run one background drive per task. When a notification arrives, report that task alone (section 4), then start the tasks it unblocked. Write each task's done-check script with its brief; it must do what the approved statement says.

When one task lands, drive merges the new base into the other tasks before their checks and review and re-runs their checks; a pending SEND-BACK is repaired first. A conflict stops for a Lead. Drive retries a lost land race up to 3 times per drive invocation, then stops for another drive. Check scripts that use a device, simulator or fixed port pick it from `$JSTACK_TASK`, keyed as `$JSTACK_PROJECT-$JSTACK_TASK` because task ids repeat across repositories, and write only inside `$JSTACK_WORKTREE`.

Build fixtures and replays for a done check in a throwaway copy, `git -C <repo> archive <rev> | tar -x -C <scratch dir>`, with a copy of any data it reads from the main checkout. Link that data instead only when the producer writes to a separate output path; a link is not read-only, and a write through it overwrites the owner's data. Never in the main checkout, which land fast-forwards, and never with `git worktree add`, which writes into the owner's repository.

While a task runs, do not read its partial output, re-run its checks, or touch its worktree.

## 4. Report

When drive returns, run `jstack report <task>` and read the `SUMMARY.md` it names. This records-derived view holds what changed, how it was checked, and what is still risky, including the builder's report and open questions.

If the task landed and its output is derived from data, check that output before you report. Read main's published output from a scratch copy, never another task's worktree. Re-run the probes on the landed output, logged, with `jstack trace probe trace.md --run "sh probes.sh <scratch copy of main's output>"`, for every output block the changed keys or relations reach. List those blocks from the output's structure (every block where a changed key appears) or from the code's call graph, not from the task's description; on a wide output, say which blocks you skipped. Flag any block whose histogram for a key differs from the source's histogram for the same key, even a block the task did not change: a customer id can feed both a report and an email list. If the task landed, triage this task's SHOULD and NOTE items from `SUMMARY.md`: which ones the owner would see. This is the only catch for them when the review said LAND, since no Lead saw them. A finding that contradicts an approved plan line or the owner's words may become a bug-fix task you start. List every other finding for the owner's OK. This check holds back only the briefs that depend on the landed output; other tasks go on.

If the repository's main checkout holds ignored inputs beyond caches (data, local config), also run the project suite once in the owner's layout. Make a throwaway copy of the landed tip with `git -C <repo> archive <tip> | tar -x -C <scratch dir>`, copy those ignored inputs into it, and run the suite there. Link them instead only when the suite writes to a separate output path; a write through a link overwrites the owner's data. Drive's normal suite run stays; this adds to it. A failure goes in line 1.

Before reporting, record each “it works” claim with `jstack claim <task> --outcome O<n> --cite <path> "<claim>"`. Cite the actual file or screenshot you looked at inside this task's records; SUMMARY.md is a view, not evidence. Re-read the rewritten SUMMARY and check for changed citations. Claims do not block acceptance or landing, and recording a citation does not establish that it supports the claim. An outcome with no recorded claim is reported as not verified.

Then write at most five lines:
1. A verdict word; list only recorded claims as what now works, each with its cited path (or say what stopped it).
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
