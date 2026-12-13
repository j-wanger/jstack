# jstack

A build process for one change at a time. The owner types `/build <feature|bug-fix|refactor> <goal>` in a Claude
Code session; that session (the Front) writes a brief and runs `jstack drive`. A pi builder commits in its own
worktree, drive runs the declared checks at the exact tip, an independent pi reviewer reviews it, a fresh read-only
Lead (`claude -p`) makes each judgment call, and an accepted tip lands locally. Nothing is pushed.

## Install

Node >= 22, `pi` and `claude` on PATH and signed in.

```
claude plugin marketplace add /Users/jwang/jstack
claude plugin install jstack@jstack-local
```

When releasing a changed skill, bump the version in `.claude-plugin/plugin.json` and `package.json` together.
The installer can reuse a cached skill when the version stays the same. After committing, run
`claude plugin update jstack@jstack-local` and start a new Claude Code session. The CLI, prompts and
playbooks are read from the checkout.

## Use

```
node bin/jstack.mjs start --playbook feature --repo <repo> --brief <brief.md> --no-min-cases "<why>" --no-data "<why>" --no-harm "<why>" --done "<cmd>" --check "<suite>"
node bin/jstack.mjs gate <task>
node bin/jstack.mjs drive <task>
node bin/jstack.mjs report <task>
```

`jstack drive` exits 0 when the task landed (or was accepted with `--no-land`); otherwise its last stop line says
why and what to do next. `jstack report` prints the owner report and the path of `SUMMARY.md`.

`node bin/jstack.mjs --help` is the command reference. Records: `~/jstack-records/` (`JSTACK_RECORDS`);
worktrees: `~/jstack-worktrees/` (`JSTACK_WORKTREES`). `npm test` runs the seam tests with a fake pi and a fake Lead.

## Evidence and UI checks

For a visible change, ask for UI verification in the build request. The [one-outcome walkthrough](docs/ui-check.md) shows how to exercise real controls on a reviewed commit and keep the regular checks fast.

Case minimums count distinct labels within each kind. A failed assertion blocks a candidate even if its done command exits successfully. When both regular and landing checks are configured, the regular done checks supply the minimum. If only the landing phase has done checks, it supplies the minimum instead.

The owner report distinguishes requested repairs, disputes, waivers and reviewer confirmations. Historical citations remain visible. Only citations matching the current revision and file hash count toward coverage.
