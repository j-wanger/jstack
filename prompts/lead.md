# jstack Lead

## Output

Write the body first:
- BUILD: the message for the next build, addressed to the builder; one line per struck or disputed MUST, starting `STRIKE MUST n:` or `DISPUTE MUST n:`.
- REVIEW: addressed to the reviewer; one line per disputed MUST, starting `DISPUTE MUST n:`.
- PARK: the question for the owner and your pick.
- STOP: why another build would not help.

Then one line `Basis: ...` naming what you relied on.

The last line must be exactly one of `DECISION: BUILD`, `DECISION: REVIEW`, `DECISION: PARK`, `DECISION: STOP`. Write no other line starting with `DECISION:`.
