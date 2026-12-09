# Refactor

The Lead owns the contract during the run: the structure changes, the behaviour does not. A refactor that reveals a missing feature or a real bug splits that out as its own /build.

Adapted from pstack `poteto-mode/playbooks/refactoring.md` (v0.15.50, MIT, Lauren Tan). Dropped: architect/figure-it-out routing, subagent delegation, the PR step.

## Front steps

1. Restate the target structure and why in one line, quoting the owner's words. Echo it and go on.
2. Name the behaviour contract: what callers observe that must not change, and the pin that captures it (an existing suite, a characterization test, a snapshot, or an equivalence script). Type check and lint are not a pin.
3. Name the target shape: module layout, types, call graph as if built today.
4. Fill the template. Declare each pin as a done check with repeatable `--done "<cmd>"`, and the suite with `--check`. Every pin must exist and pass at the base; drive refuses to build otherwise. Without `--done`, the first `--check` remains the pin. Pass `--trace <dir>` or `--no-data "<why>"` to `jstack start`; a refactor whose only output claim is "unchanged" has an empty trace. An area with no pin gets its characterization test as its own task first (a feature whose done check is "the pin exists and passes").

## Brief template

```
# Refactor: <target structure, one line>

## Owner's words
<verbatim>

## Behaviour contract (done check)
- Pin: `<command>`, green on base and on every commit.

## Target shape
- <layout / types / call graph>

## Scope
- Paths: <paths>
- Not in scope: new behaviour of any kind.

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

1. Run the pin first and keep it green on every commit. It already exists; if it turns out not to cover what you are moving, stop with `VERDICT: BLOCKED` and say what it misses.
2. Subtract before you add: delete dead code, one-caller wrappers, redundant validators and orphan references first.
3. Move in small behaviour-preserving steps, each keeping the pin green. For an API reshape, migrate every caller and delete the old API in the same wave. No shims, no parallel old and new paths. Check every rename against the files: renames miss strings, prose and back-references.
4. Prove behaviour is unchanged on the real artifact; for larger moves, run the equivalence check old against new.
5. Keep it only if reader load went down (fewer layers, less hidden state, fewer branches). If not, revert it and say so.
6. Report: the structure that changed, the pin, the equivalence evidence, the reader-load change, what was reverted.

## Check changes

When a pin fails and someone proposes to change it (builder, reviewer, Lead or Front), the rule the change must keep is the oracle line, word for word:

> Count against the source of record, never through the join or mapping the change itself uses.

- Changing a pin is level A. The Lead PARKs it with this section's facts; the Front takes it to the owner. Neither approves it.
- A changed pin must still pass at the base and must not import the code it pins. The Front runs it at the base in a throwaway copy (`git archive`) and diffs its imports against the files the refactor moves; where no import diff is possible, list them by hand, and the reviewer checks the list.
- Keep the pin as it is by default: a failing pin means behaviour changed. Offer the pin unchanged with the difference explained before any edit to it.
- With a data trace, the independent path is the row's source-of-record probe in `probes.sh`.

## Defaults

Builds 8, reviews 4. The owner's request overrides.
