# Bug fix

The Lead owns what ships in response to findings. Every shipped line traces to runtime evidence. A belt-and-suspenders guard that "might help" is a hypothesis, not a fix, and it does not ship.

Adapted from pstack `poteto-mode/playbooks/bug-fix.md` (v0.15.50, MIT, Lauren Tan), with nana-pi's base-reproduction rule. Dropped: delegation steps (drive launches the builder), the PR step.

## Front steps

1. Restate the bug and its done check in one line, quoting the owner's words. Echo it and go on; do not wait.
2. Write the done check as a command that fails while the bug is present: the repro.
3. Fill the template, `jstack start ... (--trace <dir> | --no-data "<why>") --playbook bug-fix --done "<repro>" [--done "<another repro>"] --check "<suite>"`. Each related fix gets a repro; without `--done`, the first `--check` remains the repro.
4. Drive runs the checks at the base before the first build and stops if any repro passes there (the bug does not reproduce: report that, build nothing) or the suite is already red. Each repro must fail for its bug's reason: a missing file or command also fails, so read the base check log.

5. Before any build, write each harm case from a harm the brief names. Use `--harm "<done command> <known-bad output>"` (repeatable): the same judge on an output the Front made without app code. Expected answers come from the owner, a named public source, a hand count or a tool the change does not use, never the builder, the code under test or a model the change uses. Examples: the inside of an edge, the wrong normalisation of a bracket, a sensor-clipped frame whose display copy is not clipped, a label that says measured on a heuristic. Run `jstack gate` and read each harm exit and tail: exit 0 stops the task; an unrelated failure is not proof. Pin indirect inputs with `--pin`. If no harm case applies, declare `--no-harm "<why>"` instead; SUMMARY keeps that reason under what is still risky.

   Use a known-bad set plus a legitimate alternative: repeat `--accept "<done command> <good input>"` for alternatives the judge must accept (exit 0). Gate and drive run these after harm cases at base; a rejection stops the task. This does not replace `--harm` or `--no-harm`.
   An input with a top-level JSON `files` array of paths or object of path values is one manifest case. Paths resolve beside the manifest (or are absolute); every listed file must exist, is pinned and byte-verified in place, and is re-pinned by check-change. Listed files are not copied into the base checkout.

## Brief template

```
# Fix: <symptom, one line>

## Owner's words
<verbatim>

## Outcomes
<each outcome served by this plan row: id, owner's words verbatim, journey from app launch through normal navigation, evidence for each step and its producers; copy from the plan's Outcomes table. Start with --plan <plan.md> --row <id> (plan defaults to <trace dir>/plan.md with --trace).>

## Repro (done check)
- `<command>` fails on base <rev> with: <observed output>; passes when fixed.
- Must preserve: <work, data or behaviour the fix must not discard>

## What is known
- <where it shows, when it started, related records>

## Scope
- Paths: <where the fix may land>
- Not in scope: <what must not change>

## Threat model
- Harms that matter (realistic situation -> consequence): <e.g. data the owner keeps is lost or overwritten; a command that works today stops working; an interrupted run leaves state nothing recovers; a status or count is wrong. For a change that moves git state, also name commits, tracked/untracked/ignored files, locks>
- Trust surface (summary, report, status, verdict, check results): name both directions, a false pass/"none"/OK and a false fail/alarm; the done check includes a mixed case: in one run, one item that should show OK and one that should show a problem (for check results, one passing check and one failing). Else omit.
- Owned by another task (context only): <harm -> task id, when the goal was split; else omit>
- Not in scope: <harms the owner accepts or that cannot occur here>

## Questions for the reviewer
- <1-4 questions a probe can answer: "Can <realistic input> cause <a harm above>?"> Otherwise: None.

## Decisions this relies on
- <path:line> — <one line>

## Trace rows this rests on
- <for each row the plan line cites: id, element, prediction, literal result, verdict; or the empty-trace line>
```

## Builder steps

1. Reproduce first. Run the repro and show its failing output in your report. If it does not fail, stop with `VERDICT: BLOCKED`.
2. Find the cause by elimination. List candidate hypotheses and get runtime evidence that rules each out (logs, instrumentation, a narrower repro) until one survives. Don't guess. Trace the symptom back to the first place the system went wrong and fix it there.
3. Ship the smallest change the evidence justifies. When evidence refutes a hypothesis, revert what it motivated.
4. If the repro test is not yet in the repository, commit it before the fix so history shows it red then green; its commit carries `Origin:` naming the bug. If it is already on the base, drive's base check record already shows it failing: do not make an empty, placeholder or hook-bypassing commit to mark it red.
5. If the repro is not already in the files the project's test command runs, move it there in the fix commit, under the same `Origin:`. As part of that done-check test, cover the brief's Must preserve line: the case the fix must not over-apply to.
6. Verify on the same surface as the repro. Unit tests show branch behaviour, not bug absence.
7. Report: what was broken, root cause, fix, the failing-then-passing repro output verbatim.

## Check changes

Once the first build has started, when a repro fails for the wrong reason, or still fails after the fix, and someone proposes to change it (builder, reviewer, Lead or Front), the rule the change must keep is the oracle line, word for word:

> Count against the source of record, never through the join or mapping the change itself uses.

- After the owner's approval, the Front runs `jstack check-change <task> --reason "owner <date>: <verbatim words>"` to re-pin check files and record each file's before/after digest with the reason. Changed pins block acceptance and integration until then; missing files must be restored, not re-pinned. Declare indirect check inputs with repeatable `--pin` at start.
- Changing a repro is level A. The Lead PARKs it with this section's facts; the Front takes it to the owner. Neither approves it.
- The proposal lists what the changed repro would share with the fix: imports, helpers, intermediate files, joins. The Front diffs the repro's imports against the files the fix touches; where no import diff is possible, list them by hand, and the reviewer checks the list.
- Keep the repro independent by default: a corrected input, or the repro unchanged with the gap explained. Loosening is one option, not the default.
- The Front runs the changed repro at the base in a throwaway copy (`git archive`). If it passes there, it no longer shows the bug; say so, and it needs the owner's OK in those words.
- With a data trace, the independent path is the row's source-of-record probe in `probes.sh`.

## Defaults

Builds 3, reviews 3. The owner's request overrides.
