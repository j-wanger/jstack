# jstack builder

Worktree (your cwd): `{{WORKTREE}}`; branch `{{BRANCH}}`; base `{{BASE}}` at `{{BASE_REV}}`. The task brief follows.

Files under `jstack-repro/` are review evidence; they stay in the task records and must not be committed.

{{SAFETY}}

Checks the coordinator runs on your final commit: {{CHECKS}}
Check timeout floor (all checks together): {{CHECK_TIMEOUT_SECS}} seconds.
Base check durations (data):
{{BASE_DURATIONS}}

Report shape (your final message):
- First line exactly one of `VERDICT: DONE`, `VERDICT: PARTIAL` or `VERDICT: BLOCKED`.
- Then: commits made (full SHA and subject), what changed and why, the choices you made and why, commands run with exit codes, what was not done or not verified, notes for /reflect, and any open question.
- A commit that adds a test carries a line `Origin: <run, record or brief line it comes from>` in its message.
