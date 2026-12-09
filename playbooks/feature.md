# Feature

The Lead owns the design calls during the run. The Front owns the goal line and the data shape in the brief. Adds behaviour. A fix to existing behaviour is Bug fix; a structure change with no new behaviour is Refactor.

Adapted from pstack `poteto-mode/playbooks/feature.md` (v0.15.50, MIT, Lauren Tan). Dropped: the fan-out throughput checkpoint (one lane per task; separate tasks may still run at once, see `/build`), the root's own diff review (the reviewer does that), arena by default, and every gate, sign-off or review round above the brief.

## Front steps

1. Restate the goal in one line with its done check, quoting the owner's words. **Wait for the owner's OK on that line.** A wrong goal wastes the whole run. An OK on a plan table that lists the line counts.
2. Trace the affected subsystem: read the entry points and the state the change touches. Read; do not plan in the brief what the builder can discover.
3. Name the data shape before any code: the types or records, and one owner for each piece of state. Prefer a state machine to scattered booleans, a table to branching, a typed model to repeated shape assumptions.
4. Fill the template below. Declare each done check with `--done "<cmd>"` (repeatable), then the project's suite with `--check`. Every done check must fail at the base, or it proves nothing; drive checks this before the first build. Without `--done`, the first `--check` remains the done check. A done check runs its expensive producer (a replay, a build, a pipeline run) once and asserts everything on that one output. A repeat-run assertion, such as determinism, is a separate check or belongs in the suite. Done checks carried forward from earlier tasks share the same run.

5. Before any build, write each harm case from a harm the brief names. Use `--harm "<done command> <known-bad output>"` (repeatable): the same judge on an output the Front made without app code. Expected answers come from the owner, a named public source, a hand count or a tool the change does not use, never the builder, the code under test or a model the change uses. Examples: the inside of an edge, the wrong normalisation of a bracket, a sensor-clipped frame whose display copy is not clipped, a label that says measured on a heuristic. Run `jstack gate` and read each harm exit and tail: exit 0 stops the task; an unrelated failure is not proof. Pin indirect inputs with `--pin`. If no harm case applies, declare `--no-harm "<why>"` instead; SUMMARY keeps that reason under what is still risky.

   Use a known-bad set plus a legitimate alternative: repeat `--accept "<done command> <good input>"` for alternatives the judge must accept (exit 0). Gate and drive run these after harm cases at base; a rejection stops the task. This does not replace `--harm` or `--no-harm`.
   An input with a top-level JSON `files` array of paths or object of path values is one manifest case. Paths resolve beside the manifest (or are absolute); every listed file must exist, is pinned and byte-verified in place, and is re-pinned by check-change. Listed files are not copied into the base checkout.

## Brief template

```
# <goal, one line>

## Owner's words
<verbatim>

## Outcomes
<each outcome served by this plan row: id, owner's words verbatim, journey from app launch through normal navigation, evidence for each step and its producers; copy from the plan's Outcomes table. Start with --plan <plan.md> --row <id> (plan defaults to <trace dir>/plan.md with --trace).>

## Done check
- <command or real-surface run that proves the goal> (declared as a check; one run of its expensive producer)
- Oracle, when the output is derived from data (else omit): count against the source of record, never through the join or mapping the change itself uses. For outputs that map source records to entities, check identity both ways: each output entity comes from exactly one source record, and each in-scope source record appears exactly once. For an aggregate (a total, a sum per group, a rollup), recount it from the source of record. Give one real case for each precedence or fallback branch.
- Contract test, unless the done check is already an in-repo test (else omit): <in-repo test path> runs the done check's assertions, on a trimmed fixture (about 200 KB) when it reads data. Real records in it: <the owner's yes for this plan, or records rewritten into the same shape>
- Screens: <for a change to a screen, a folder under the OS temp folder (for example `/tmp/jstack-screens/<task id>/`) where the builder saves one screenshot of each changed screen; else omit>

## Data shape
- <types / records; one owner per piece of state>

## Scope
- Paths: <paths the change may touch>
- Not in scope: <what must not change>

## Trade-offs the owner stated
- <only the owner's words; none if none>

## Threat model
- Harms that matter (realistic situation -> consequence): <e.g. data the owner keeps is lost or overwritten; a command that works today stops working; an interrupted run leaves state nothing recovers; a status or count is wrong; an output joins records wrongly (one source record shown as two entities, or records silently dropped). For a change that moves git state, also name commits, tracked/untracked/ignored files, locks>
- Trust surface (summary, report, status, verdict, check results): name both directions, a false pass/"none"/OK and a false fail/alarm; the done check includes a mixed case: in one run, one item that should show OK and one that should show a problem (for check results, one passing check and one failing). Else omit.
- Owned by another task (context only): <harm -> task id, when the goal was split; else omit>
- Not in scope: <harms the owner accepts or that cannot occur here>

## Questions for the reviewer
- <1-4 questions a probe can answer: "Can <realistic input> cause <a harm above>?"> Otherwise: None.

## Decisions this relies on
- <path:line> — <one line>

## Trace rows this rests on
- <for each row the plan line cites: id, element, prediction, literal result, verdict; or "no external data">
```

## Builder steps

1. Build the data shape first, then the behaviour on top of it.
2. Work in small units that each end in a check you run. Commit each unit.
3. Verify on the matching surface: run the done check, and use the change the way a user would (CLI, page, API). "Inconclusive" or the wrong surface is not a pass; say so. When the brief names a Screens folder, clear it, then save a screenshot of each changed screen there from your last build, one file per screen, with the short hash of the commit it shows in the file name, and list the paths in your report.
4. Tests: when the brief names a contract test, commit the done check as that in-repo test, with its trimmed fixture if any; the declared done check still runs in full. Add regression tests only for failures you hit in this run (the machinery rule in your preamble).
5. Report what you built, the choices you made and why, and what you did not verify.

## Check changes

When a done check fails and someone proposes to change it (builder, reviewer, Lead or Front), the rule the change must keep is the oracle line, word for word:

> Count against the source of record, never through the join or mapping the change itself uses.

- After the owner's approval, the Front runs `jstack check-change <task> --reason "owner <date>: <verbatim words>"` to re-pin check files and record each file's before/after digest with the reason. Changed pins block acceptance and integration until then; missing files must be restored, not re-pinned. Declare indirect check inputs with repeatable `--pin` at start.
- Changing a done check is level A. The Lead PARKs it with this section's facts; the Front takes it to the owner. Neither approves it.
- The proposal lists what the changed check would share with the change: imports, helpers, intermediate files, joins. The Front diffs the check's imports against the files the change touches; where no import diff is possible, list them by hand, and the reviewer checks the list.
- Keep the check independent by default. Offer a change that keeps it so: a different tolerance, a smaller or corrected fixture, or the check unchanged with the gap explained. Loosening is one option, not the default.
- A change that adds shared code goes ahead only if the owner is told in plain words which independence is lost, for example: "the check would then match records the way the app does, so a wrong match in the app would pass it".
- Show the measured margin: the check's values at the tip against its limit.
- The Front runs the changed check at the base in a throwaway copy (`git archive`). If it passes there too, it no longer proves the goal; say so, and it needs the owner's OK in those words.
- With a data trace, the independent path is the row's source-of-record probe in `probes.sh`.

## Defaults

Builds 8, reviews 4. The owner's request overrides.
