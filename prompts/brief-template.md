# <Outcome in one line>

## Purpose
Why this is wanted and who uses the result. Quote the owner's words when they set the outcome.

## Acceptance
- Observable conditions that show it is done (behaviour, command and expected result).

## Boundaries
- What must not change; controlled actions that are NOT authorized (push, deploy, data mutation …).

## Threat model
- Harms that matter (realistic situation -> consequence): <e.g. data the owner keeps is lost or overwritten; a command that works today stops working; an interrupted run leaves state nothing recovers; a status or count is wrong. For a change that moves git state, also name commits, tracked/untracked/ignored files, locks>
- Trust surface (summary, report, status, verdict, check results): name both directions, a false pass/"none"/OK and a false fail/alarm; the done check includes a mixed case: in one run, one item that should show OK and one that should show a problem (for check results, one passing check and one failing). Else omit.
- Owned by another task (context only): <harm -> task id, when the goal was split; else omit>
- Not in scope: <harms the owner accepts or that cannot occur here>

## Questions for the reviewer
- <1-4 questions a probe can answer: "Can <realistic input> cause <a harm above>?"> Otherwise: None.

## Context
- Relevant decisions (with their source), files and constraints. Point to an existing spec instead of restating it.

## Open questions for the builder
- Only consequential ones, with the default the builder should take. Otherwise: None.
