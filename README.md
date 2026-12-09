# jstack

A build process, not an always-on agent: every run starts with the owner's `/build`.

Flow: build → merge moved base → checks → review → local land. Drive merges a moved base in the clean task worktree before checks and review (repairing a pending SEND-BACK first); an existing LAND review carries only when the tree is the computed merge. Conflicts stop for a fresh Lead with the conflicting paths; neither branch is changed.

```
/build <feature|bug-fix|refactor> <goal> [no-land] [builds=N] [reviews=N]
```

| Role | Who | Context | Holds a shell | Decides |
| --- | --- | --- | --- | --- |
| Owner | you | goal line (feature), parked calls, the report | yes | level A, limits, /reflect approvals |
| Front | your `/build` Claude Code session | request, entry record, brief | yes (under your eye) | restatement, playbook |
| Runner | `jstack drive` (code) | task and run records | n/a | only unambiguous steps |
| Builder | pi, `openai-codex/gpt-6.1-sol:medium` | preamble + playbook builder steps + brief + repo | yes, in its worktree | reversible implementation details |
| Reviewer | pi, `openai-codex/gpt-6-astra:medium` | brief + exact tip, not the builder's report | yes, disposable checkout | MUST/SHOULD/NOTE, LAND/SEND-BACK |
| Lead | fresh `claude -p --tools Read,Grep,Glob` per stop | brief + decision log + one stop | **no** | everything reversible inside the request |
| Reflector | `/reflect` in the /build session | transcript + run records | — | nothing; proposes, you approve |

## Flow

1. `/build` → the Front restates (feature waits for your OK), fills the playbook's brief template, and runs `jstack start --playbook ... (--trace <dir> | --no-data "<why>") --done "<done check>" [--done "<another done check>"] --check "<suite>"`. Batch related fixes to one code path in one `/build`, with a done check for each, one build and one independent review. Without `--done`, the first `--check` remains the done check, including for older task records. Before the first build, drive checks the base: every feature or bug-fix done check must fail, every refactor pin must pass, and the suite must pass (a red base is never handed to the builder). All declared commands run at base and tip, and all must pass at the tip. A command also supplied as `--check` retains its done-check role and runs once.
2. `jstack drive` builds, runs the declared checks at the exact tip (failures go straight back to the builder), and gets an independent review of the exact tip.
3. At each judgment stop the runner starts a fresh Lead. The stops are SEND-BACK, a builder that ends PARTIAL, BLOCKED or with no verdict, and a failed or stalled build. The Lead's last line is `BUILD`, `REVIEW`, `PARK` or `STOP`, and drive carries it out. A BUILD message replaces the review text. A REVIEW re-reviews the same tip along with the Lead's dispute. A PARK waits for `jstack answer`.
4. Accepted (LAND at the tip plus passing checks at the tip) → local fast-forward, unless `--no-land`. It never pushes.
5. Whenever `jstack drive` returns (landed, stopped, parked, or failed), it writes `<records>/<project>/<task>/SUMMARY.md`. `jstack report` refreshes it and prints its path (`--json` includes `summary`). The Front points you there in its five-line report, ending with `reflect?` when you corrected the run or it stopped without acceptance.

`jstack drive` exits **0** only when the task is integrated (including an already-integrated task), or accepted with `--no-land`. Every other end exits **1**: stops, Lead PARK/STOP or failure, base gate/conflict, exhausted budgets, no progress, step limit, timeout, and errors. Stop lines remain on stdout. A background notification with exit 1 does not by itself mean jstack crashed: read the stop line for the reason and next action. A timeout leaves any active run working.

`SUMMARY.md` is the one place to see the outcome, **What changed** (commits, files, builder summaries), **How it was checked** (declared commands, results, revision, duration, review probes and code-only answers, Lead calls), and **What is still risky** (review notes, set-aside MUSTs, builder omissions/questions, outside-builder commits, budget changes, and missing evidence). Historical reviews are labeled separately; computed-merge review coverage names the actual reviewed revision. Missing records never imply verification. The file is a view of records and git, never an input to acceptance or any runner decision. It lives outside check/review checkouts; a write failure is reported without replacing drive's stop message. Independent review and declared checks are unchanged.

Landing is serialised by `<records>/<project>/.land.lock`; a live holder is waited on, while a stale or unreadable lock stops with its path and pid (if readable): confirm no jstack integrate is running, then remove that file manually.

## Running drive in a container

The Lead needs sign-in in the environment of the shell launching drive. It runs
`claude -p ... --setting-sources ''`, so environment entries in the container's
`~/.claude/settings.json` are not read. Doctor does not read or copy credential files.
Drive still fails loudly at the first Lead stop; there is no automatic pre-flight.

Use the actual drive user and its checkout directory for **every** command below
(replace `runner`, `build-box`, `/workspace/jstack`, and `project/task`). The CLI
must be installed on that user's PATH. Do not rely on docker exec's default user.

If the launching shell already has the sign-in variables exported, pass them by
name, never by typing their values on a command line or printing them:

```sh
docker exec --user runner --workdir /workspace/jstack \
  -e ANTHROPIC_BASE_URL -e ANTHROPIC_AUTH_TOKEN build-box \
  jstack doctor lead project/task &&
docker exec -d --user runner --workdir /workspace/jstack \
  -e ANTHROPIC_BASE_URL -e ANTHROPIC_AUTH_TOKEN build-box \
  sh -c 'exec nohup jstack drive project/task >drive.log 2>&1 </dev/null'
```

Alternatively, the trials used a one-shot signed-in `claude -p` session **inside
the container**, as that same user, to launch drive detached. From that user's
signed-in Claude environment (not a bare docker exec with no sign-in):

```sh
claude -p --allowedTools Bash 'Run jstack doctor lead project/task. If it fails, report the failure and stop. If it passes, run nohup jstack drive project/task >drive.log 2>&1 </dev/null & and report the PID.'
```

The latter works because drive and its Lead inherit the one-shot session's sign-in
environment. It is not a way to obtain sign-in from an unsigned-in shell. Never
inspect settings or copy credential files to work around a failure; report it.

Run `jstack doctor lead <task>` before `jstack drive` in the same environment and
user. It launches one real Lead, requires a fresh echoed token, and prints the
binary, model and ANTHROPIC_* / CLAUDE_CODE_* variable **names only**. Without a
task it uses the default Lead model and a temporary cwd. Default timeout is 180
seconds (`--timeout-secs N`); failure exits 1 with sanitized last lines and no
retry. It writes no task records. Keep drive detached with output in `drive.log`;
read that file for the eventual stop reason.

## Level A: always the owner's

Changing the goal or done check; raising or loosening a limit, gate or permission; pushing to a shared remote; deploying or activating; writing, overwriting or deleting outside the worktree; spending money, creating accounts, or using stored credentials; messaging anyone outside the run; anything else that cannot be undone. Local land is not level A.

Review sits before land, not before push: nothing pushes, and push is level A. CI and a disclosure scan before push come with the first repo that has a remote.

## The machinery rule

A test, guard, gate, hook or refusal gets in only with an origin: a live failure, the request's done check, a level-A action the change itself performs, or your explicit words. Anything else becomes a note for `/reflect`. Removing a check is not a regression by default. It is held in three places: the Lead strikes suggestions without an origin; a commit that adds a test carries `Origin:`; `jstack report` counts test files added and deleted, and test-adding commits with and without `Origin:`. Move a point into code only once its prose is seen being skipped.

## Other model families

`jstack agent --model openai-codex/gpt-6-astra:medium --prompt-file q.md --out a.md` runs one headless pi agent (read, review or write mode). It fills pstack's Claude Code gap, where non-Claude panel seats fall back to the session model. See `skills/jstack-agent`.

`jstack trace commit|probe|read|check` is the data-trace gate the build skill runs before a plan reaches the owner (see `skills/build` §1 and `prompts/trace-reader.md`). `jstack start` takes `--trace <dir>`, refusing unless the check passes and then copying the trace into `<records>/<project>/<task>/trace/`, or `--no-data "<why>"`, which goes into the brief.

## Install

Run the CLI with `node /Users/jwang/jstack/bin/jstack.mjs` (Node >= 22, pi 1.4 on PATH and logged in, `claude` on PATH). The skills (`build`, `reflect`, `correct`, `jstack-agent`) form a Claude Code plugin with a local marketplace in `.claude-plugin/`:

```
claude plugin marketplace add /Users/jwang/jstack
claude plugin install jstack@jstack-local
```

The plugin runs from a cached copy of the skills. After `/reflect` or `/correct` edits a skill, commit it and run `claude plugin update jstack@jstack-local`. Playbooks, prompts and the CLI are read from `/Users/jwang/jstack` directly and need no update.

## Artifacts from test logs

`jstack artifact emit <file> --tag T` sends a checked, sent-twice file transport; `jstack artifact decode <log> --tag T --out <file>` recovers intact chunks and verifies the whole SHA-256 before atomically publishing output. Transport failures exit 2 and keep a timestamped copy of the log. See [artifact transport spec and Python, Swift and Kotlin emitters](docs/artifact-transport.md) when writing a judge that pulls files out of a VM.

## Limits (stated, not solved)

- Limits are advisory. Any shell can run `jstack budget` or edit `task.json`; the report lists every budget event. The Lead cannot raise them because it has no shell. Build a sandbox before any task with a remote or push credentials.
- The Front, builder and reviewer hold shells; the level-A list binds them only in prose.
- Fresh Leads may decide inconsistently; the decision log (`decisions.jsonl`) shows it. Live Leads ran in run 6b and batch 2.
- Deliberate tampering is out of scope. A review counts if its checkout's HEAD is the reviewed commit and git sees no tracked change; focused's content hashing, index-flag, replace-object and grafts defences were removed (2026-12-01).
- Everything in nana-pi-focused's own limits below still applies: advisory isolation, evidence integrity is checked but not cryptographic, one runtime per role, no CI/push, and no parallel lanes inside one task (one builder per task). Several unintegrated tasks may share a repository, each in its own worktree (see `/build`). Start every plan-table task with `--plan <plan.md> --row <id>`: start gates depends-on rows on landed tips present on the new task's base and refuses a second unintegrated task for the same plan and row once the first has built. A stopped task still holds its row once it has a build; retry by driving that task again. A row task that never built, has no run lock and whose branch remains at base is superseded by a new start for its row. Without `--row`, these gates do not apply. A `jstack/*` branch cannot be a base. Tasks sharing a base land in turn; if land stops because the base moved, drive the task again.

### Check reuse and suite speed

Drive still checks the tip before acceptance and keeps independent review. Each declared command must have evidence for the current tree: a successful command may reuse a completed, problem-free record from this project and repository with the identical Git tree, exact command and child environment (ignoring only the shell, terminal and Claude Code session bookkeeping variables listed in lib/checks.mjs `ENV_BOOKKEEPING`). Matching is per command, not by list position: changing the check list never supplies evidence for a new command. Failures, timeouts, errors and interrupted records are not reused. One exception: drive reuses the base record `jstack gate` wrote, failures included, only while the worktree is clean at the base and the check list, check environment and the content of every outside file a check names by absolute path are unchanged. A passing suite command can be reused even when a separate done check failed (the expected negative control at base).

Reuse is deliberately disabled when either checkout has tracked symlinks, submodules, or any untracked/ignored contents (including installed dependencies or local config) other than untracked files in the top-level jstack-repro/ directory (review evidence). Those runs execute normally; Git's tree alone cannot vouch for their external inputs. Records name the source revision, record, tree and measured duration; `SUMMARY.md` labels reused results in “How it was checked”. Older records without this evidence are not reusable.

Builders receive the base check durations and run focused checks during work, then the full suite once before the final commit with a timeout above that measurement. Reviewers continue to use drive's passing tip evidence rather than re-running the suite. The seam suite uses four fixture-isolated workflow shards and faster observation polls, with the same assertions and hang/stall deadlines. Each fixture owns its records, worktrees and fake-agent counter; sharding does not share mutable state.

Records: `~/jstack-records/<project>/<task>/` (override `JSTACK_RECORDS`). Worktrees: `~/jstack-worktrees/` (override `JSTACK_WORKTREES`). `npm test` runs the fake-pi and fake-claude seam tests.
