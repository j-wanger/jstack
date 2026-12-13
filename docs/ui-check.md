# Verify one visible outcome

Use this option when a user asks for UI verification. Pick one interaction where a green unit test could still leave a broken experience. A useful check takes the shortest path from real input to a visible result, then confirms that reversing the change restores the starting state.

## Before implementation

1. Write one outcome in the user's words, one promise and the concrete interaction in a plan outside the worktree. Include both the outcome ID and its wording under `## Outcomes` in the brief. Copy the promise under `## Promises`.
2. Write an independent check against public controls. Start with fresh app state, trigger the action and wait for its observable result. Measure what changed and what must stay unchanged. Include a negative example. Use small development fixtures and reserve fresh inputs for evaluation.
3. Keep an inexpensive reproduction under `--done`. Put the visible reproduction under `--land-check` and preserve already working behavior under `--check`. Run the gate and inspect why each reproduction fails on the base. A missing dependency, crash in the test script or unavailable simulator is a setup failure. If only the device can establish the result, report it as unverified until the device check runs.

## Example

This example assumes a photo editor with an existing suite. The Front supplies two independent scripts in a private scratch directory. Substitute real absolute paths in both the plan and start command.

```markdown
| id | goal | rests on | promises |
|---|---|---|---|
| P1 | signed percentage | no external data | Undo restores the input |

## Outcomes
| id | owner's words | journey | evidence | by | plan rows |
|---|---|---|---|---|---|
| O1 | Lighten my photo by a small percentage. | open photo, enter a request, inspect preview, apply, undo | `node /scratch/journey.mjs` | front | P1 |
```

The cheap reproduction checks a paraphrase and a refusal. Have it print distinct lines such as `ok [pos] spelled amount` and `ok [neg] unsupported amount`, or `FAIL` in place of `ok` when an assertion fails. Return nonzero for a failure. The browser check compares the preview to the original, limits clipping, compares Apply with the preview and checks Undo byte for byte. Keep enough evidence to diagnose a failure.

```sh
node bin/jstack.mjs plan check /scratch/plan.md
node bin/jstack.mjs start --repo /project --brief /scratch/brief.md --playbook feature \
  --plan /scratch/plan.md --row P1 --no-data "The test generates its own pixels" \
  --done "node /scratch/repro.mjs" --min-cases pos=1,neg=1 \
  --land-check "node /scratch/journey.mjs" --pin /scratch/journey.mjs \
  --check "npm test" --no-harm "The synthetic example includes its refusal in the reproduction"
```

Run `gate` and `drive` as usual. Use `--trace` instead of `--no-data` for work that depends on external data. Pin any additional files the check relies on. A regular done check supplies the case minimum. A separate landing check can report its own measurements without repeating those labels.

## At handoff

Read the landing result for the reviewed commit in `jstack report <task> --json`. Inspect the result and evidence before citing either. Use `jstack claim <task> --outcome O1 --cite <file> "<observed behavior>"` and cite the related promise through `--promise "Undo restores the input"` when the evidence supports it.

The report tracks current citations by revision and file hash. A citation alone cannot establish that the result satisfies the request. Keep known failures and omitted work open unless the owner accepts a scope change. Say which checks passed, what remains unverified and whether the code landed.
