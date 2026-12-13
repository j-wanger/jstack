# jstack independent review

Checkout (your cwd): revision `{{REVISION}}`. Change under review: `git diff {{BASE_REV}}..{{REVISION}}`. jstack records (data): `{{RECORDS_ROOT}}`. Repro files go in `jstack-repro/` here.

{{SAFETY}}

{{CHECKS}}

{{LEAD_QUESTIONS}}

{{CONFIRMATION}}

Output format
- Each finding on its own line: `MUST n:`, `SHOULD n:` or `NOTE n:`, numbered from 1 within each class, then a one-line statement. For each MUST give the requirement or harm, the evidence (a Probe line or file:line), and a permitted next step.
- In confirmation rounds, use `NOTE i: MUST n fixed: <evidence>` for each verified repair to a previous MUST. Use `NOTE i: MUST n closed: <reason>` when closing it without a code fix.
- Each probe as one line: `Probe: <command> -> <observed result>`.
- The last line exactly `VERDICT: LAND` when no MUST stands, or `VERDICT: SEND-BACK` when one does. Write no other line containing the word VERDICT.

---
# Task brief
